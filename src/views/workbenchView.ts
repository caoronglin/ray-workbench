"use strict";

import { ItemView, Notice, normalizePath, setIcon, type TFile } from "obsidian";
import { VIEW_TYPE_WORKBENCH } from "../constants";
import { formatDate, getGreeting } from "../utils";
import { collectWorkbenchData, toggleTaskInFile, computeVaultInsights } from "../services/vaultStats";
import { listDailies, computeStreak, openDaily } from "../services/dailyService";
import { listProjects } from "../services/projectService";
import { buildHeatmap } from "../services/heatmapService";
import { wallpaperUrl, getQuote, quoteSnapshot, getWeather, weatherSnapshot } from "../services/dashboardWidgets";
import { listBases, createBase } from "../services/baseService";
import { tagStats, attachmentStats, writingStats } from "../services/statsService";
import { ATTACHMENT_EXTS } from "../services/attachmentService";
import { loadGoalTree, goalProgress } from "../services/goalService";

/**
 * 个人知识工作台（v3.4）：视觉重做 + 性能缓存 + 调试面板。
 *
 * 性能约定：
 *   - 热力日历按「日期 + 笔记数」缓存，60s 内重复 render 直接复用
 *   - 项目/日记/多维表在 render 内并行读取
 *   - 调试开关打开时，底部输出各阶段耗时（排查卡顿用）
 */
interface HeatCacheEntry {
  key: string;
  data: import("../services/heatmapService").HeatmapData;
  at: number;
}

/** 工作台对宿主插件的最小依赖面（结构化，宿主 Plugin 实现它） */
interface WorkbenchHost {
  settings: Record<string, any>;
  isFeatureEnabled(key: string): boolean;
  pomodoro: any;
  rag: any;
  openQuickCapture(): void;
  openTaskCenter(): void;
  openAttachmentModal(): void;
  openImageToolsModal(): void;
  openPomodoroFullscreen(): void;
  openDoctorModal(): void;
  openDailyNote(offset: number): void;
  createProjectInteractive(): void;
  activateGitView(): void;
  activateQuizView(): void;
  openYearGoals(): void;
  goalAiBreakdown(): Promise<void>;
  buildGraphNote(): Promise<void>;
  buildRagIndex(): Promise<void>;
  organizeAttachments(): void;
  addAttachmentInteractive(): void;
  openQuartoExportModal(mode?: "note" | "book"): void;
  openAcademicModal(tab?: "formula" | "validate" | "project"): void;
  activateRagView(): Promise<void>;
  activateFeishuView(): Promise<void>;
  activateAcademicView(): Promise<void>;
  openCommandPalette(): void;
  updatePomodoroStatusBar(): void;
  refreshWorkbenchViews(): void;
  _migrationApplied?: string[];
}

class WorkbenchView extends ItemView {
  plugin: WorkbenchHost;
  _wallpaperUrl: string;
  _wallpaperDayKey?: string;
  _heatCache: HeatCacheEntry | null;
  _dataCache: { at: number; data: import("../services/vaultStats").WorkbenchData } | null = null;
  _entered: boolean;
  _pomoTimer: number | null;
  _ambientEl?: HTMLElement;
  _statPrev?: Record<string, string>;
  _lastWritingWords?: number;
  _ragQuery?: string;
  _ragBusy?: boolean;
  _ragResults?: Array<{ chunk: { path: string; heading: string; text: string }; score: number }> | null;
  _ragError?: string;
  _ragProgressText?: string;

  constructor(leaf: import("obsidian").WorkspaceLeaf, plugin: WorkbenchHost) {
    super(leaf);
    this.plugin = plugin;
    this._wallpaperUrl = "";
    this._heatCache = null;
    this._entered = false;
    this._pomoTimer = null;
  }

  getViewType(): string {
    return VIEW_TYPE_WORKBENCH;
  }

  getDisplayText(): string {
    return "知识工作台";
  }

  getIcon(): string {
    return "layout-dashboard";
  }

  async onOpen(): Promise<void> {
    this._entered = false;
    await this.render();
  }

  async onClose(): Promise<void> {
    if (this._pomoTimer) {
      window.clearInterval(this._pomoTimer);
      this._pomoTimer = null;
    }
    this.contentEl.empty();
  }

  async openOrCreateDailyNote(): Promise<void> {
    await openDaily(this.app, this.plugin.settings, 0);
  }

  applyChrome(root: HTMLElement): void {
    const s = this.plugin.settings;
    root.classList.toggle("owb-glass", s.glassEffect !== false);
    root.classList.toggle("owb-wallpaper-on", s.wallpaperEnabled !== false);

    if (s.wallpaperEnabled === false) {
      this._wallpaperUrl = "";
      return;
    }
    const todayKey = formatDate(new Date(), "YYYY-MM-DD");
    if (!this._wallpaperUrl || this._wallpaperDayKey !== todayKey) {
      this._wallpaperUrl = wallpaperUrl(s);
      this._wallpaperDayKey = todayKey;
    }
    root.style.setProperty("--owb-wallpaper", `url("${this._wallpaperUrl}")`);
    const blur = typeof s.glassBlur === "number" ? s.glassBlur : 22;
    root.style.setProperty("--owb-glass-blur", `${blur}px`);
  }

  /** 热力日历：按天+规模缓存，避免每次 render 全量遍历 550+ 文件 */
  getHeat(perfOut?: Record<string, unknown>): import("../services/heatmapService").HeatmapData {
    const weeks = this.plugin.settings.heatmapWeeks || 52;
    const todayKey = formatDate(new Date(), "YYYY-MM-DD");
    let count = 0;
    try {
      count = this.app.vault.getMarkdownFiles().length;
    } catch {
      count = 0;
    }
    const key = `${todayKey}|${weeks}|${count}`;
    const now = Date.now();
    if (this._heatCache && this._heatCache.key === key && now - this._heatCache.at < 60000) {
      if (perfOut) perfOut.heatCache = "hit";
      return this._heatCache.data;
    }
    const t = Date.now();
    const data = buildHeatmap(this.app, { weeks, privacyFolder: this.plugin.settings.privacyFolder });
    if (perfOut) {
      perfOut.heatCache = this._heatCache ? "miss" : "cold";
      perfOut.heatMs = Date.now() - t;
    }
    this._heatCache = { key, data, at: now };
    return data;
  }

  invalidateHeat(): void {
    this._heatCache = null;
    this._dataCache = null;
  }

  renderStats(container: HTMLElement, data: import("../services/vaultStats").WorkbenchData, heat: import("../services/heatmapService").HeatmapData): void {
    const strip = container.createDiv({ cls: "owb-stat-strip" });
    strip.setAttribute("aria-live", "polite");
    const pomo = this.plugin.pomodoro ? this.plugin.pomodoro.getTodayStats() : { sessions: 0, minutes: 0 };
    const items = [
      { label: "知识库笔记", value: String(data.totalNotes) },
      { label: `${heat.weeks} 周内有产出`, value: String(heat.activeDays) + " 天" },
      { label: "当前连续更新", value: String(heat.streak) + " 天" },
      { label: "今日番茄", value: String(pomo.sessions) },
      { label: "今日写作", value: this._lastWritingWords != null ? `${this._lastWritingWords} 字` : "…" }
    ];
    this._statPrev = this._statPrev || {};
    for (const it of items) {
      const cell = strip.createDiv({ cls: "owb-stat" });
      const vEl = cell.createDiv({ cls: "owb-stat-value", text: it.value });
      // 数值变化时轻弹一下（transform 动画，不触发重排）
      const prev = this._statPrev[it.label];
      if (prev !== undefined && prev !== it.value) {
        vEl.addClass("pop");
      }
      this._statPrev[it.label] = it.value;
      cell.createDiv({ cls: "owb-stat-label", text: it.label });
      if (it.label === "今日写作") {
        writingStats(this.app, { privacyFolder: this.plugin.settings.privacyFolder, todayOnly: true }).then((ws) => {
          if (!vEl.isConnected) return;
          this._lastWritingWords = ws.todayWords;
          const nextTxt = `${ws.todayWords} 字`;
          if (vEl.textContent !== nextTxt) {
            vEl.setText(nextTxt);
            vEl.addClass("pop");
          }
        }).catch(() => {});
      }
    }
  }

  renderHeatmap(container: HTMLElement, heat: import("../services/heatmapService").HeatmapData): void {
    const card = container.createDiv({ cls: "owb-card owb-heat-card" });
    const head = card.createDiv({ cls: "owb-card-title-row" });
    // 结论式标题（smart-charts: 标题写结论不写主题）
    head.createDiv({
      cls: "owb-card-title",
      text: heat.streak > 0
        ? `已连续更新 ${heat.streak} 天 · 单日峰值 ${heat.max} 次`
        : `近 ${heat.weeks} 周有 ${heat.activeDays} 天在产出`
    });
    const heatSummary = head.createDiv({ cls: "owb-muted owb-heat-summary owb-meta-row" });
    heatSummary.createSpan({ text: `${heat.activeDays}/${heat.weeks * 7} 天` });
    heatSummary.createSpan({ text: `累计 ${heat.total} 次` });

    const cols = card.createDiv({ cls: "owb-heat-cols" });
    const body = cols.createDiv({ cls: "owb-heat-body" });

    const months = body.createDiv({ cls: "owb-heat-months" });
    const weeks = heat.grid.length;
    let lastMonth = -1;
    let lastPct = -999;
    heat.grid.forEach((week, w) => {
      const firstReal = week.find((d) => !d.inFuture) || week[0];
      const m = firstReal.date.getMonth();
      if (m === lastMonth) return;
      const pct = (w / weeks) * 100;
      lastMonth = m;
      if (pct - lastPct < 4.5) return;   // 百分比间距，缩放后仍不重叠
      lastPct = pct;
      const label = months.createSpan({ cls: "owb-heat-month", text: `${m + 1}月` });
      label.style.left = `${pct}%`;
    });

    const wrap = body.createDiv({ cls: "owb-heat-wrap" });
    const labels = wrap.createDiv({ cls: "owb-heat-weekdays" });
    for (const w of ["一", "", "三", "", "五", "", "日"]) labels.createDiv({ cls: "owb-heat-wd", text: w });

    const grid = wrap.createDiv({ cls: "owb-heat-grid" });
    for (const week of heat.grid) {
      const col = grid.createDiv({ cls: "owb-heat-col" });
      for (const day of week) {
        const cell = col.createDiv({
          cls: `owb-heat-cell owb-heat-l${day.level}${day.inFuture ? " owb-heat-future" : ""}`
        });
        const label = `${day.key} · ${day.count} 次更新`;
        cell.setAttribute("aria-label", label);
        cell.setAttribute("title", label);
        cell.addEventListener("click", async () => {
          const target = this.app.vault.getAbstractFileByPath(
            normalizePath(`${this.plugin.settings.dailyFolder}/${day.key}.md`)
          );
          if (target && (target as TFile).extension === "md") {
            await this.app.workspace.getLeaf(false).openFile(target as TFile);
          } else new Notice(`${day.key} · ${day.count} 次更新（当天没有日记）`);
        });
      }
    }

    // TAG 统计（放在热力卡右侧，一块空间两用）
    const tags = tagStats(this.app, { limit: 8 });
    const tagPanel = cols.createDiv({ cls: "owb-tag-panel" });
    const tagHead = tagPanel.createDiv({ cls: "owb-tag-head" });
    tagHead.createDiv({ cls: "owb-card-title", text: "标签统计" });
    const tagCounts = tagHead.createDiv({ cls: "owb-muted owb-meta-row" });
    tagCounts.createSpan({ text: `${tags.distinct} 个标签` });
    tagCounts.createSpan({ text: `${tags.total} 次引用` });
    if (!tags.list.length) {
      this.emptySlot(tagPanel, "还没有任何标签，给笔记加上第一个标签后会在这里看到统计", { icon: "tags", ctaLabel: "打开收件箱", ctaIcon: "inbox", onCta: () => this.plugin.openQuickCapture() });
    } else {
      const max = tags.list[0].count || 1;
      const list = tagPanel.createDiv({ cls: "owb-tag-list" });
      for (const t of tags.list) {
        const row = list.createDiv({ cls: "owb-tag-row" });
        const name = row.createSpan({ cls: "owb-tag-name", text: "#" + t.tag });
        name.setAttribute("title", `#${t.tag} · ${t.count} 次`);
        name.addEventListener("click", () => {
          const gs = (this.app as any).internalPlugins?.plugins?.["global-search"]?.instance;
          if (gs && typeof gs.openGlobalSearch === "function") {
            gs.openGlobalSearch(`tag:#${t.tag}`);
          } else if (this.plugin.isFeatureEnabled("ragSearch")) {
            this.plugin.activateRagView();
          } else {
            this.app.workspace.openLinkText("#" + t.tag, "", false);
          }
        });
        const track = row.createDiv({ cls: "owb-tag-track" });
        const fill = track.createDiv({ cls: "owb-tag-fill" });
        fill.style.width = Math.max(6, Math.round((t.count / max) * 100)) + "%";
        row.createSpan({ cls: "owb-muted owb-tag-count", text: String(t.count) });
      }
    }

    const legend = card.createDiv({ cls: "owb-heat-legend" });
    legend.createSpan({ cls: "owb-muted", text: "少" });
    for (let l = 0; l <= 4; l++) legend.createDiv({ cls: `owb-heat-cell owb-heat-l${l}` });
    legend.createSpan({ cls: "owb-muted", text: "多" });
  }

  /**
   * 空状态四要素（afrexai-ui-design-system）：
   * icon + 一句话说明 + 可选 CTA。绝不让用户看到一片空白的解释文。
   */
  emptySlot(container: HTMLElement, text: string, opts?: { icon?: string; ctaLabel?: string; ctaIcon?: string; onCta?: () => void }): HTMLElement {
    const o = opts || {};
    const slot = container.createDiv({ cls: "owb-empty-slot" });
    if (o.icon) {
      const ic = slot.createSpan({ cls: "owb-empty-icon" });
      setIcon(ic, o.icon);
    }
    slot.createSpan({ cls: "owb-empty-text", text });
    if (o.ctaLabel) {
      const btn = slot.createEl("button", { cls: "owb-mini-btn owb-empty-cta" });
      if (o.ctaIcon) setIcon(btn, o.ctaIcon);
      btn.createSpan({ text: o.ctaLabel });
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (typeof o.onCta === "function") o.onCta();
      });
    }
    return slot;
  }

  async render(): Promise<void> {
    const perf: { start: number; dataMs?: number; heatCache?: string; heatMs?: number; totalMs?: number } = { start: Date.now() };
    if (this._pomoTimer) {
      window.clearInterval(this._pomoTimer);
      this._pomoTimer = null;
    }
    const root = this.contentEl;
    const prevScrollTop = root.scrollTop;
    root.empty();
    root.addClass("owb-workbench-view");
    // 首次打开播放入场动画，之后 render 不重复播放（避免每次状态刷新都闪）
    if (!this._entered) {
      root.addClass("owb-enter");
      this._entered = true;
    } else {
      root.removeClass("owb-enter");
    }
    this.applyChrome(root);

    if (!this.plugin.isFeatureEnabled("workbench")) {
      this.emptySlot(root, "个人知识工作台已在插件设置中关闭");
      return;
    }

    // 并行读取三路数据
    const tData = Date.now();
    const nowMs = Date.now();
    const dataPromise = this._dataCache && nowMs - this._dataCache.at < 15000
      ? Promise.resolve(this._dataCache.data)
      : collectWorkbenchData(this.app, this.plugin.settings).then((d) => {
          this._dataCache = { at: Date.now(), data: d };
          return d;
        });
    const [data, dailies, projects, bases] = await Promise.all([
      dataPromise,
      listDailies(this.app, this.plugin.settings),
      this.plugin.isFeatureEnabled("projects") ? listProjects(this.app, this.plugin.settings) : Promise.resolve([]),
      this.plugin.isFeatureEnabled("bases") ? listBases(this.app, "", this.plugin.settings) : Promise.resolve([])
    ]);
    perf.dataMs = Date.now() - tData;

    const heat = this.getHeat(perf);
    const daily = computeStreak(dailies, new Date());
    const todayStr = formatDate(new Date(), "YYYY-MM-DD");

    // ── 首次上手极简引导条（点击「不再显示」即隐藏）──
    if (!this.plugin.settings.onboardingDismissed) {
      const guide = root.createDiv({ cls: "owb-card owb-onboarding" });
      const gh = guide.createDiv({ cls: "owb-card-title-row" });
      const gt = gh.createDiv({ cls: "owb-card-title owb-inline-icon" });
      setIcon(gt, "sparkles");
      gt.createSpan({ text: "欢迎使用 Obsidian Workbench" });
      gh.createEl("button", { cls: "owb-mini-btn", text: "不再显示" }).addEventListener("click", async () => {
        this.plugin.settings.onboardingDismissed = true;
        await (this.plugin as any).saveSettings?.();
        guide.remove();
      });
      guide.createDiv({
        cls: "owb-muted",
        text: "按需启用模块、一键搜索全部功能，或快速切换学术科研 / 极简写作场景。"
      });
      const ga = guide.createDiv({ cls: "owb-pomo-actions" });
      const bPalette = ga.createEl("button", { cls: "owb-mini-btn mod-cta owb-btn-icon" });
      setIcon(bPalette, "search");
      bPalette.createSpan({ text: "打开功能速览" });
      bPalette.addEventListener("click", () => this.plugin.openCommandPalette());
      const bSettings = ga.createEl("button", { cls: "owb-mini-btn owb-btn-icon" });
      setIcon(bSettings, "settings");
      bSettings.createSpan({ text: "场景预设与设置" });
      bSettings.addEventListener("click", () => {
        (this.app as any).setting?.open?.();
        (this.app as any).setting?.openTabById?.("obsidian-workbench");
      });
    }

    // ── Hero ──
    const hero = root.createDiv({ cls: "owb-hero" });
    const eyebrowEl = hero.createDiv({ cls: "owb-eyebrow" });
    eyebrowEl.createSpan({ cls: "owb-eyebrow-date", text: todayStr });
    eyebrowEl.createSpan({ text: getGreeting() });
    const dayMsgs = [
      "麟，今天先攻哪一题？",
      "麟，今天推进哪一件？",
      "麟，从哪件小事开始？",
      "麟，给今天留一条记录。",
      "麟，把最重要的事放在最前面。"
    ];
    const h = new Date().getHours();
    const dayIdx = Math.floor(h / 5) % dayMsgs.length;
    const dayMsg = h < 6 ? "夜深了，记完今天最后一笔就收工" : dayMsgs[dayIdx];
    hero.createEl("h2", { cls: "owb-greeting", text: dayMsg });

    // 诗词 + 天气（SWR：同步填上次快照，异步刷新，绝不阻塞渲染）
    const ambient = hero.createDiv({ cls: "owb-ambient" });
    this._ambientEl = ambient;
    const paintQuote = (q: { content: string; author?: string; origin?: string } | null) => {
      if (!q || !q.content) return;
      ambient.createDiv({ cls: "owb-quote" }).createSpan({ cls: "owb-quote-text", text: q.content });
      const meta = ambient.querySelector(".owb-quote");
      if (meta && (q.author || q.origin)) {
        meta.createSpan({ cls: "owb-muted", text: `　· ${q.author}${q.origin ? "《" + q.origin + "》" : ""}` });
      }
    };
    const paintWeather = (w: { emoji?: string; temp?: number; desc?: string; city?: string; humidity?: number; error?: string; missing?: boolean } | null) => {
      if (!w || w.missing) return;
      const chip = ambient.createDiv({ cls: "owb-weather" });
      if (w.error) {
        chip.createSpan({ cls: "owb-muted", text: "天气获取失败" });
        return;
      }
      chip.createSpan({ cls: "owb-weather-emoji", text: w.emoji });
      chip.createSpan({ cls: "owb-weather-temp", text: w.temp + "°C" });
      const wMeta = chip.createSpan({ cls: "owb-muted owb-meta-row" });
      wMeta.createSpan({ text: String(w.desc || "") });
      wMeta.createSpan({ text: String(w.city || "") });
      wMeta.createSpan({ text: `湿度 ${w.humidity}%` });
    };

    if (this.plugin.settings.showQuote !== false) {
      paintQuote(quoteSnapshot()); // stale 立即上屏
      getQuote().then((q) => {
        // 用户可能已切走/重渲染：容器不在当前 DOM 就放弃
        if (!this._ambientEl || !this._ambientEl.isConnected) return;
        if (q && q.content) {
          const old = this._ambientEl.querySelector(".owb-quote");
          if (old) old.remove();
          paintQuote(q);
        }
      });
    }
    if (this.plugin.settings.showWeather !== false) {
      paintWeather(weatherSnapshot());
      getWeather(this.plugin.settings).then((w) => {
        if (!this._ambientEl || !this._ambientEl.isConnected) return;
        if (w && !w.missing && !w.error) {
          const old = this._ambientEl.querySelector(".owb-weather");
          if (old) old.remove();
          paintWeather(w);
        }
      });
    }

    this.renderStats(hero, data, heat);

    const heroActions = hero.createDiv({ cls: "owb-hero-actions" });
    const mkBtn = (label: string, icon: string, primary: boolean, handler: () => void) => {
      const b = heroActions.createEl("button", { cls: primary ? "mod-cta owb-btn-icon" : "owb-btn-icon" });
      if (icon) setIcon(b, icon);
      b.createSpan({ text: label });
      b.addEventListener("click", handler);
    };
    mkBtn("今日日记", "calendar-days", true, () => this.openOrCreateDailyNote());
    mkBtn("功能速览", "compass", false, () => this.plugin.openCommandPalette());
    if (this.plugin.isFeatureEnabled("goals")) mkBtn("目标", "target", false, () => this.plugin.openYearGoals());
    if (this.plugin.isFeatureEnabled("tasks")) mkBtn("任务", "list-checks", false, () => this.plugin.openTaskCenter());
    if (this.plugin.isFeatureEnabled("quickCapture")) mkBtn("闪念", "zap", false, () => this.plugin.openQuickCapture());
    if (this.plugin.isFeatureEnabled("attachments")) mkBtn("附件", "paperclip", false, () => this.plugin.openAttachmentModal());
    if (this.plugin.isFeatureEnabled("imageTools")) mkBtn("图片", "image", false, () => this.plugin.openImageToolsModal());
    if (this.plugin.isFeatureEnabled("pomodoro")) mkBtn("全屏专注", "timer", false, () => this.plugin.openPomodoroFullscreen());
    if (this.plugin.isFeatureEnabled("gitPanel")) mkBtn("Git", "git-branch", false, () => this.plugin.activateGitView());
    if (this.plugin.isFeatureEnabled("vaultDoctor")) mkBtn("体检", "stethoscope", false, () => this.plugin.openDoctorModal());
    if (this.plugin.isFeatureEnabled("quartoExport")) mkBtn("导出 PDF", "book-open", false, () => this.plugin.openQuartoExportModal("note"));
    if (this.plugin.isFeatureEnabled("academicTypeset")) mkBtn("学术出版", "sigma", false, () => this.plugin.activateAcademicView());
    if (this.plugin.isFeatureEnabled("feishuSync")) mkBtn("飞书协同", "send", false, () => this.plugin.activateFeishuView());
    if (this.plugin.isFeatureEnabled("ragSearch")) mkBtn("语义检索", "search", false, () => this.plugin.activateRagView());

    // ── 热力 ──
    this.renderHeatmap(root, heat);

    // ── 番茄条（视图内每秒刷新：动态同步阶段、专注任务、目标进度与按钮）──
    if (this.plugin.isFeatureEnabled("pomodoro") && this.plugin.pomodoro) {
      const pomo = this.plugin.pomodoro;
      const bar = root.createDiv({ cls: "owb-pomo-bar" });
      const left = bar.createDiv({ cls: "owb-pomo-info" });
      const clockEl = left.createSpan({ cls: "owb-pomo-clock", text: pomo.formatRemaining() });
      const pMeta = left.createSpan({ cls: "owb-muted owb-meta-row" });
      const phaseSpan = pMeta.createSpan({ text: pomo.getPhaseLabel() });
      const goalSpan = pMeta.createSpan();
      const taskSpan = pMeta.createSpan({ cls: "owb-pomo-task-pill" });
      const progress = left.createDiv({ cls: "owb-pomo-progress" });
      const fill = progress.createDiv({ cls: "owb-pomo-progress-fill" });

      const right = bar.createDiv({ cls: "owb-pomo-actions" });
      const mainBtn = right.createEl("button", {
        cls: pomo.phase === "work" && pomo.running ? "" : "mod-cta",
        text: pomo.phase === "idle" ? "开始专注" : pomo.running ? "暂停" : "继续"
      });
      mainBtn.addEventListener("click", () => {
        const wasIdle = pomo.phase === "idle";
        pomo.togglePause();
        this.plugin.updatePomodoroStatusBar();
        this.render();
        // 从静止开始的一次点击，直接进全屏沉浸倒计时
        if (wasIdle) this.plugin.openPomodoroFullscreen();
      });
      const extendBtn = right.createEl("button", { text: "+5m", attr: { title: "当前阶段延时 5 分钟" } });
      extendBtn.addEventListener("click", () => {
        if (pomo.extendMinutes(5)) {
          this.plugin.updatePomodoroStatusBar();
          paint();
        }
      });
      right.createEl("button", { text: "全屏" }).addEventListener("click", () =>
        this.plugin.openPomodoroFullscreen()
      );
      right.createEl("button", { text: "短休" }).addEventListener("click", () => {
        pomo.startBreak(false);
        this.plugin.updatePomodoroStatusBar();
        this.render();
      });
      right.createEl("button", { text: "长休" }).addEventListener("click", () => {
        pomo.startLongBreak();
        this.plugin.updatePomodoroStatusBar();
        this.render();
      });
      right.createEl("button", { text: "重置" }).addEventListener("click", () => {
        pomo.reset();
        this.plugin.updatePomodoroStatusBar();
        this.render();
      });

      const paint = () => {
        const cycle = pomo.getCycleInfo();
        clockEl.setText(pomo.formatRemaining());
        phaseSpan.setText(pomo.getPhaseLabel());
        goalSpan.setText(`今日 ${cycle.todaySessions}/${cycle.dailyGoal} 🍅 · ${cycle.todayMinutes} 分钟`);
        if (pomo.currentTask) {
          taskSpan.setText(`🎯 ${pomo.currentTask}`);
          taskSpan.style.display = "";
        } else {
          taskSpan.setText("");
          taskSpan.style.display = "none";
        }
        const pct = Math.round(pomo.getProgress() * 100);
        fill.style.width = Math.max(0, Math.min(100, pct)) + "%";
        fill.classList.toggle("owb-pomo-progress-idle", pomo.phase === "idle");
        fill.classList.toggle("owb-pomo-progress-break", pomo.phase === "break" || pomo.phase === "longBreak");
        mainBtn.setText(pomo.phase === "idle" ? "开始专注" : pomo.running ? "暂停" : "继续");
        extendBtn.disabled = pomo.phase === "idle";
      };
      paint();
      this._pomoTimer = window.setInterval(paint, 1000);
    }

    // ── 主区 ──
    const mainGrid = root.createDiv({ cls: "owb-layout-main" });
    const leftCol = mainGrid.createDiv({ cls: "owb-layout-left" });

    const taskCard = leftCol.createDiv({ cls: "owb-card" });
    const taskHead = taskCard.createDiv({ cls: "owb-card-title-row" });
    taskHead.createDiv({ cls: "owb-card-title", text: `今日行动 · ${data.pendingTasks.length}` });
    if (this.plugin.isFeatureEnabled("tasks")) {
      taskHead.createEl("button", { cls: "owb-mini-btn", text: "全部" }).addEventListener("click", () =>
        this.plugin.openTaskCenter()
      );
      const quickRow = taskCard.createDiv({ cls: "owb-inline-task-add" });
      const qInput = quickRow.createEl("input", {
        attr: { type: "text", placeholder: "快速添加今日待办，回车落盘…" }
      });
      const submitTask = async () => {
        const val = qInput.value.trim();
        if (!val) return;
        const tPath = normalizePath(this.plugin.settings.tasksPath || "vault/任务.md");
        try {
          let f = this.app.vault.getAbstractFileByPath(tPath) as TFile | null;
          if (!f) {
            const dir = tPath.includes("/") ? tPath.slice(0, tPath.lastIndexOf("/")) : "";
            if (dir && !this.app.vault.getAbstractFileByPath(dir)) await this.app.vault.createFolder(dir);
            f = await this.app.vault.create(tPath, "# 待办任务\n\n");
          }
          const today = formatDate(new Date(), "YYYY-MM-DD");
          await this.app.vault.process(f, (raw) => `${raw.replace(/\s*$/, "")}\n- [ ] ${val} 📅 ${today}\n`);
          qInput.value = "";
          this.invalidateHeat();
          new Notice(`已添加到 ${tPath}`);
          await this.render();
        } catch (err) {
          new Notice("添加失败：" + (err as Error)?.message);
        }
      };
      qInput.addEventListener("keydown", (ev) => { if (ev.key === "Enter") submitTask(); });
      quickRow.createEl("button", { cls: "owb-mini-btn", text: "添加" }).addEventListener("click", submitTask);
    }
    if (!data.pendingTasks.length) {
      this.emptySlot(taskCard, "没有待办，享受这份安静", { icon: "check-circle-2", ctaLabel: "新建任务", ctaIcon: "plus", onCta: () => this.plugin.openTaskCenter() });
    } else {
      const list = taskCard.createDiv({ cls: "owb-task-list" });
      for (const t of data.pendingTasks.slice(0, 12)) {
        const row = list.createDiv({ cls: "owb-task-row" });
        row.createEl("input", { attr: { type: "checkbox" } }).addEventListener("change", async () => {
          row.addClass("done");   // 先划掉+绿色闪一下，再写盘
          try {
            await toggleTaskInFile(this.app, t.file, t.line);
            this.invalidateHeat();
            new Notice("已完成");
            await new Promise((r) => setTimeout(r, 360)); // 等动画播完再重排
            await this.render();
          } catch (err) {
            row.removeClass("done");
            new Notice(`更新失败：${(err as Error)?.message}`);
          }
        });
        // 截止日期：从正文里剥掉「📅 2026-12-17」，改成一个日期 chip（逾期红色、今日实心）
        const rawText = t.text || "";
        const dueMatch = rawText.match(/📅\s*(\d{4}-\d{2}-\d{2})/);
        const due = t.dueDate || (dueMatch ? dueMatch[1] : null);
        const cleanText = rawText.replace(/\s*📅\s*\d{4}-\d{2}-\d{2}\s*/g, " ").trim() || rawText;
        const a = row.createEl("a", { cls: "owb-link", text: cleanText });
        a.setAttribute("title", `${cleanText}\n${t.file.path}`);
        a.addEventListener("click", () => this.app.workspace.getLeaf(false).openFile(t.file));
        if (due) {
          const todayIso = formatDate(new Date(), "YYYY-MM-DD");
          const dueCls = due < todayIso ? "owb-task-due is-overdue" : due === todayIso ? "owb-task-due is-today" : "owb-task-due";
          const chip = row.createSpan({ cls: dueCls, text: due.slice(5) });
          chip.setAttribute("title", due < todayIso ? `逾期：${due}` : `截止 ${due}`);
        }
        // 任务↔项目联动：任务位于 vault/项目/<项目>/ 下时显示项目标签，点击跳项目主文件
        const projRoot = (this.plugin.settings.projectFolder || "").replace(/^\/+|\/+$/g, "");
        if (projRoot && t.file.path.startsWith(projRoot + "/")) {
          const seg = t.file.path.slice(projRoot.length + 1).split("/");
          if (seg.length > 1) {
            const chip = row.createSpan({ cls: "owb-task-proj", text: seg[0] });
            chip.addEventListener("click", async (ev) => {
              ev.stopPropagation();
              const hit = (await listProjects(this.app, this.plugin.settings)).find((p) => p.name === seg[0]);
              if (hit && hit.file) this.app.workspace.getLeaf(false).openFile(hit.file);
            });
          }
        }
      }
    }

    // 沉睡笔记
    const forgotCard = leftCol.createDiv({ cls: "owb-card" });
    forgotCard.createDiv({
      cls: "owb-card-title",
      text: `沉睡 ${this.plugin.settings.forgottenDays || 30} 天以上 · ${data.forgotten.length}`
    });
    if (!data.forgotten.length) {
      this.emptySlot(forgotCard, "全部笔记都在活跃维护", { icon: "sprout" });
    } else {
      const ul = forgotCard.createEl("ul", { cls: "owb-list" });
      for (const item of data.forgotten.slice(0, 5)) {
        const li = ul.createEl("li");
        li.createEl("a", { cls: "owb-link", text: item.file.basename }).addEventListener("click", () =>
          this.app.workspace.getLeaf(false).openFile(item.file)
        );
        li.createSpan({ cls: "owb-muted", text: ` · ${item.daysAgo} 天` });
      }
    }

    // 洞察镜（整合自 obsidian-workbench-setup）：近期热点、注意力分布与行动建议
    const insights = computeVaultInsights(
      this.app.vault.getMarkdownFiles().map((f) => ({ path: f.path, mtime: f.stat.mtime, basename: f.basename })),
      { recentDays: 7, staleDays: this.plugin.settings.forgottenDays || 30, limit: 5 }
    );
    const insightCard = leftCol.createDiv({ cls: "owb-card owb-insight-card" });
    const insightHead = insightCard.createDiv({ cls: "owb-card-title-row" });
    const insightTitle = insightHead.createDiv({ cls: "owb-card-title owb-inline-icon" });
    setIcon(insightTitle, "radar");
    insightTitle.createSpan({ text: "洞察镜" });
    insightHead.createSpan({ cls: "owb-muted", text: `${insights.totalNotes} 篇笔记` });

    const insightStats = insightCard.createDiv({ cls: "owb-insight-stats" });
    const mkPill = (label: string, val: string) => {
      const pill = insightStats.createDiv({ cls: "owb-insight-pill" });
      pill.createSpan({ cls: "owb-muted", text: label });
      pill.createSpan({ cls: "owb-insight-pill-val", text: val });
    };
    mkPill("近 7 日活跃", `${insights.recentHot.length}`);
    mkPill("沉睡待顾", `${insights.forgotten.length}`);
    if (insights.attentionByFolder.length) {
      mkPill("焦点目录", `${insights.attentionByFolder[0].folder} (${insights.attentionByFolder[0].pct}%)`);
    }

    if (insights.attentionByFolder.length) {
      const bars = insightCard.createDiv({ cls: "owb-insight-bars" });
      for (const row of insights.attentionByFolder.slice(0, 4)) {
        const line = bars.createDiv({ cls: "owb-insight-bar-row" });
        line.createSpan({ cls: "owb-insight-bar-label", text: row.folder });
        const track = line.createDiv({ cls: "owb-insight-bar-track" });
        const fill = track.createDiv({ cls: "owb-insight-bar-fill" });
        fill.style.width = `${Math.max(4, Math.min(100, row.pct))}%`;
        line.createSpan({ cls: "owb-muted owb-insight-bar-pct", text: `${row.pct}%` });
      }
    }

    if (insights.suggestions.length) {
      const tips = insightCard.createEl("ul", { cls: "owb-list owb-insight-tips" });
      for (const tip of insights.suggestions) {
        tips.createEl("li", { text: tip });
      }
    }

    // ── 右列 ──
    const sideCol = mainGrid.createDiv({ cls: "owb-layout-side" });

    if (this.plugin.isFeatureEnabled("projects")) {
      const projCard = sideCol.createDiv({ cls: "owb-card" });
      const ph = projCard.createDiv({ cls: "owb-card-title-row" });
      ph.createDiv({ cls: "owb-card-title", text: `项目 · ${projects.length}` });
      ph.createEl("button", { cls: "owb-mini-btn", text: "新建" }).addEventListener("click", () =>
        this.plugin.createProjectInteractive()
      );
      if (!projects.length) {
        this.emptySlot(projCard, `项目目录为空（${this.plugin.settings.projectFolder}）`, { icon: "folder-plus", ctaLabel: "新建第一个项目", ctaIcon: "plus", onCta: () => this.plugin.createProjectInteractive() });
      } else {
        const ul = projCard.createEl("ul", { cls: "owb-list" });
        for (const item of projects.slice(0, 6)) {
          const li = ul.createEl("li");
          const a = li.createEl("a", { cls: "owb-link", text: item.name + (item.kind === "dir" ? "/" : "") });
          if (item.file) a.addEventListener("click", () => this.app.workspace.getLeaf(false).openFile(item.file!));
          const bits = [item.status, item.due && "截止 " + item.due].filter(Boolean);
          if (bits.length) li.createSpan({ cls: "owb-muted", text: " · " + bits.join(" · ") });
        }
      }
    }

    if (this.plugin.isFeatureEnabled("dailyJournal")) {
      const dailyCard = sideCol.createDiv({ cls: "owb-card" });
      const dh = dailyCard.createDiv({ cls: "owb-card-title-row" });
      dh.createDiv({
        cls: "owb-card-title",
        text: `日记 · 连续 ${daily.streak} 天${daily.includesToday ? "（今日已写）" : ""}`
      });
      const acts = dh.createDiv({ cls: "owb-pomo-actions" });
      acts.createEl("button", { cls: "owb-mini-btn", text: "今日" }).addEventListener("click", () =>
        this.plugin.openDailyNote(0)
      );
      acts.createEl("button", { cls: "owb-mini-btn", text: "昨日" }).addEventListener("click", () =>
        this.plugin.openDailyNote(-1)
      );
      if (!dailies.length) {
        this.emptySlot(dailyCard, `还没有日记（${this.plugin.settings.dailyFolder}）`, { icon: "notebook-pen", ctaLabel: "写今日第一篇", ctaIcon: "pen-line", onCta: () => this.plugin.openDailyNote(0) });
      } else {
        const ul = dailyCard.createEl("ul", { cls: "owb-list" });
        for (const d of dailies.slice(0, 5)) {
          ul.createEl("li").createEl("a", { cls: "owb-link", text: d.key }).addEventListener("click", () =>
            this.app.workspace.getLeaf(false).openFile(d.file)
          );
        }
      }
    }

    // 目标卡（年=月=周=日）
    if (this.plugin.isFeatureEnabled("goals")) {
      const tree = await loadGoalTree(this.app, new Date().getFullYear(), this.plugin.settings.goalFolder);
      const goalCard = sideCol.createDiv({ cls: "owb-card" });
      const gh = goalCard.createDiv({ cls: "owb-card-title-row" });
      if (!tree) {
        gh.createDiv({ cls: "owb-card-title", text: "目标" });
        this.emptySlot(goalCard, "还没有年度目标文件", {
          icon: "target",
          ctaLabel: "创建年目标",
          ctaIcon: "plus",
          onCta: () => this.plugin.openYearGoals()
        });
      } else {
        const pr = goalProgress(tree);
        gh.createDiv({
          cls: "owb-card-title",
          text: pr.yearTotal
            ? `年目标 ${pr.yearDone}/${pr.yearTotal} · 本周 ${pr.weekDone}/${pr.weekTotal}`
            : "目标"
        });
        const openBtn = gh.createEl("button", { cls: "owb-mini-btn", text: "打开" });
        openBtn.addEventListener("click", () => this.app.workspace.getLeaf(false).openFile(tree.file));
        const aiBtn = gh.createEl("button", { cls: "owb-mini-btn", text: "AI 拆解" });
        aiBtn.addEventListener("click", () => this.plugin.goalAiBreakdown());

        // 三层进度条（年/月/周）
        const tiers = [
          { label: "年", done: pr.yearDone, total: pr.yearTotal },
          { label: "月", done: pr.monthDone, total: pr.monthTotal },
          { label: "周", done: pr.weekDone, total: pr.weekTotal }
        ];
        for (const t of tiers) {
          if (!t.total) continue;
          const row = goalCard.createDiv({ cls: "owb-goal-tier" });
          row.createSpan({ cls: "owb-goal-tier-label", text: t.label });
          const track = row.createDiv({ cls: "owb-goal-track" });
          const fill = track.createDiv({ cls: "owb-goal-fill" });
          fill.style.width = Math.round((t.done / t.total) * 100) + "%";
          row.createSpan({ cls: "owb-muted owb-goal-count", text: `${t.done}/${t.total}` });
        }

        // 今日目标日任务
        const todayTasks = tree.dayTasks.filter((t) => !t.done).slice(0, 4);
        if (todayTasks.length) {
          const list = goalCard.createDiv({ cls: "owb-task-list" });
          for (const t of todayTasks) {
            const row = list.createDiv({ cls: "owb-task-row" });
            const cb = row.createEl("input", { attr: { type: "checkbox" } });
            cb.addEventListener("change", async () => {
              try {
                await toggleTaskInFile(this.app, tree.file, t.line);
                this.invalidateHeat();
                await this.render();
              } catch (e) {
                new Notice("更新失败：" + (e as Error)?.message);
              }
            });
            const a = row.createEl("a", { cls: "owb-link", text: t.text.slice(0, 48) });
            a.addEventListener("click", () => this.app.workspace.getLeaf(false).openFile(tree.file));
          }
        }
      }
    }

    // 多维表格
    if (this.plugin.isFeatureEnabled("bases")) {
      const baseCard = leftCol.createDiv({ cls: "owb-card" });
      const bh = baseCard.createDiv({ cls: "owb-card-title-row" });
      bh.createDiv({ cls: "owb-card-title", text: `多维表格 · ${bases.length}` });
      bh.createEl("button", { cls: "owb-mini-btn", text: "新建" }).addEventListener("click", async () => {
        try {
          await createBase(this.app, "新建工作表", this.plugin.settings.basesFolder);
          this.render();
        } catch (e) {
          new Notice("创建失败：" + (e as Error)?.message);
        }
      });
      if (!bases.length) {
        this.emptySlot(baseCard, "还没有多维表格", { icon: "table-2", ctaLabel: "新建工作表", ctaIcon: "plus", onCta: async () => { await createBase(this.app, "新建工作表", this.plugin.settings.basesFolder); this.render(); } });
      } else {
        for (const b of bases.slice(0, 6)) {
          const row = baseCard.createDiv({ cls: "owb-base-row" });
          const a = row.createEl("a", { cls: "owb-link", text: b.file.basename });
          a.addEventListener("click", () => this.app.workspace.getLeaf(false).openFile(b.file));
          row.createSpan({ cls: "owb-base-kind", text: b.kind });
        }
      }
    }

    // 附件统计卡
    if (this.plugin.isFeatureEnabled("attachments")) {
      const att = attachmentStats(this.app, ATTACHMENT_EXTS);
      const card = sideCol.createDiv({ cls: "owb-card" });
      const h = card.createDiv({ cls: "owb-card-title-row" });
      h.createDiv({ cls: "owb-card-title", text: `附件 · ${att.count}` });
      const mb = att.totalBytes / 1024 / 1024;
      h.createDiv({ cls: "owb-muted", text: mb >= 1 ? mb.toFixed(1) + " MB" : Math.round(att.totalBytes / 1024) + " KB" });
      const top = att.byExt.slice(0, 4);
      if (!top.length) {
        this.emptySlot(card, "还没有附件");
      } else {
        const ul = card.createEl("ul", { cls: "owb-list" });
        for (const e of top) {
          const li = ul.createEl("li");
          li.createSpan({ text: "." + e.ext });
          li.createSpan({
            cls: "owb-muted",
            text: ` · ${e.count} 个 · ${(e.bytes / 1024 / 1024).toFixed(1)} MB`
          });
        }
      }
      const acts = card.createDiv({ cls: "owb-pomo-actions" });
      acts.createEl("button", { cls: "owb-mini-btn", text: "整理到 assets" }).addEventListener("click", () =>
        this.plugin.organizeAttachments()
      );
      acts.createEl("button", { cls: "owb-mini-btn", text: "上传附件" }).addEventListener("click", () =>
        this.plugin.addAttachmentInteractive()
      );
    }

    // ── RAG 卡片（原独立视图收进工作台）──
    if (this.plugin.isFeatureEnabled("ragSearch")) {
      await this.renderRagCard(sideCol);
    }

    // ── 次区 ──
    const subGrid = root.createDiv({ cls: "owb-layout-sub" });
    this.renderFileCard(subGrid, `今日输入 · ${data.createdToday.length}`, data.createdToday, "今天还没有新建笔记");
    this.renderFileCard(subGrid, `今日输出 · ${data.modifiedToday.length}`, data.modifiedToday, "今天还没有更新笔记");

    // ── 快捷入口 ──
    const links = this.plugin.settings.quickLinks || [];
    if (links.length) {
      const strip = root.createDiv({ cls: "owb-quick-links" });
      for (const item of links) {
        strip.createEl("button", { cls: "owb-chip", text: item.label }).addEventListener("click", async () => {
          const target = this.app.vault.getAbstractFileByPath(normalizePath(item.target));
          if (target && (target as TFile).extension) await this.app.workspace.getLeaf(false).openFile(target as TFile);
          else new Notice(`未找到：${item.target}`);
        });
      }
    }

    // ── 调试面板（设置里打开 debugPerf 才显示）──
    if (prevScrollTop > 0) {
      requestAnimationFrame(() => {
        root.scrollTop = prevScrollTop;
      });
    }
    if (this.plugin.settings.debugPerf) {
      perf.totalMs = Date.now() - perf.start;
      const bar = root.createDiv({ cls: "owb-debug-bar" });
      bar.createSpan({ text: `render ${perf.totalMs}ms` });
      bar.createSpan({ text: `data ${perf.dataMs}ms` });
      bar.createSpan({ text: `heat ${perf.heatCache}${perf.heatMs != null ? " " + perf.heatMs + "ms" : ""}` });
      bar.createSpan({ text: `notes ${data.totalNotes}` });
      bar.createSpan({ text: `tasks ${data.pendingTasks.length}` });
      bar.createSpan({ text: `bases ${bases.length}` });
      if (this.plugin._migrationApplied && this.plugin._migrationApplied.length) bar.createSpan({ text: "migrated settings" });
      bar.createEl("button", { cls: "owb-mini-btn", text: "清缓存重渲染" }).addEventListener("click", () => {
        this.invalidateHeat();
        this.render();
      });
    }
  }

  /** RAG 卡片：索引状态 + 内联语义检索 + 知识图谱生成 */
  async renderRagCard(container: HTMLElement): Promise<void> {
    const card = container.createDiv({ cls: "owb-card owb-rag-card" });
    const head = card.createDiv({ cls: "owb-card-title-row" });
    head.createDiv({ cls: "owb-card-title", text: "语义检索" });

    let stat: { built: boolean; chunks: number; files?: number; model?: string; stale?: boolean } = { built: false, chunks: 0 };
    try {
      stat = this.plugin.rag.indexStat();
    } catch {
      stat = { built: false, chunks: 0 };
    }
    head.createDiv({
      cls: "owb-muted",
      text: stat.built ? `${stat.files} 篇 / ${stat.chunks} 块` : "索引未构建"
    });

    const bar = card.createDiv({ cls: "owb-rag-inline" });
    const input = bar.createEl("input", {
      attr: { type: "text", placeholder: "问点什么，例如：BSA-seq 关联区间怎么筛", value: this._ragQuery || "" }
    });
    const go = async () => {
      const q = input.value.trim();
      if (!q) return;
      this._ragQuery = q;
      this._ragBusy = true;
      this._ragResults = null;
      this._ragError = "";
      await this.render();
      try {
        this._ragResults = await this.plugin.rag.search(q, { topK: 30, topN: 5 });
      } catch (err) {
        this._ragError = (err as Error)?.message;
      }
      this._ragBusy = false;
      await this.render();
    };
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") go();
    });
    bar.createEl("button", { cls: "mod-cta", text: "搜索" }).addEventListener("click", go);

    const acts = card.createDiv({ cls: "owb-pomo-actions" });
    acts.createEl("button", { cls: "owb-mini-btn", text: "构建索引" }).addEventListener("click", async () => {
      this._ragBusy = true;
      await this.render();
      try {
        await this.plugin.buildRagIndex();
      } finally {
        this._ragBusy = false;
        await this.render();
      }
    });
    acts.createEl("button", { cls: "owb-mini-btn", text: "生成知识图谱" }).addEventListener("click", async () => {
      await this.plugin.buildGraphNote();
      this.invalidateHeat();
    });

    if (this._ragBusy) {
      // afrexai: Skeleton > Spinner（展示结构，降低感知等待）
      const sk = card.createDiv({ cls: "owb-skeleton-box" });
      for (let i = 0; i < 3; i++) sk.createDiv({ cls: "owb-skeleton-line", attr: { style: `width:${[92, 78, 85][i]}%` } });
      sk.createDiv({ cls: "owb-muted", text: this._ragProgressText || "处理中…（构建索引分批调用 embeddings）" });
      return;
    }
    if (this._ragError) {
      this.emptySlot(card, this._ragError);
      return;
    }
    if (!this._ragResults) {
      if (stat.built) this.emptySlot(card, "输入问题回车，或先生成知识图谱看全库结构");
      else this.emptySlot(card, "先在设置里填 SiliconFlow Key，然后点「构建索引」");
      return;
    }
    if (!this._ragResults.length) {
      this.emptySlot(card, "没有匹配内容");
      return;
    }
    for (const r of this._ragResults) {
      const hit = card.createDiv({ cls: "owb-rag-hit" });
      const top = hit.createDiv({ cls: "owb-rag-hit-head" });
      top.createEl("a", {
        cls: "owb-link",
        text: (r.chunk.path.split("/").pop() || "").replace(/\.md$/, "")
      }).addEventListener("click", () => {
        const f = this.app.vault.getAbstractFileByPath(r.chunk.path);
        if (f && (f as TFile).extension) this.app.workspace.getLeaf(false).openFile(f as TFile);
      });
      top.createSpan({
        cls: "owb-muted",
        text: (r.chunk.heading ? " " + r.chunk.heading + " · " : " ") + Math.round(r.score * 100) + "%"
      });
      hit.createDiv({ cls: "owb-rag-snippet", text: r.chunk.text.slice(0, 160) + (r.chunk.text.length > 160 ? "…" : "") });
    }
  }

  renderFileCard(container: HTMLElement, title: string, list: Array<{ file: TFile }>, emptyText: string): void {
    const card = container.createDiv({ cls: "owb-card" });
    card.createDiv({ cls: "owb-card-title", text: title });
    // 去掉 README 与重复项：它们只说明"文件被同步过"，不代表今天做了什么
    const seen = new Set();
    const items = [];
    for (const item of list) {
      const name = item.file.basename;
      if (/^readme$/i.test(name) || /^index$/i.test(name)) continue;
      if (seen.has(name)) continue;
      seen.add(name);
      items.push(item);
    }
    if (!items.length) {
      this.emptySlot(card, emptyText);
      return;
    }
    const ul = card.createEl("ul", { cls: "owb-list" });
    for (const item of items.slice(0, 5)) {
      ul.createEl("li").createEl("a", { cls: "owb-link", text: item.file.basename }).addEventListener("click", () =>
        this.app.workspace.getLeaf(false).openFile(item.file)
      );
    }
  }
}

export {
  WorkbenchView
};
