"use strict";

import { Plugin, PluginSettingTab, Notice, Modal, type TFile } from "obsidian";
import {
  VIEW_TYPE_WORKBENCH,
  VIEW_TYPE_GIT,
  VIEW_TYPE_QUIZ,
  VIEW_TYPE_RAG,
  VIEW_TYPE_FEISHU,
  VIEW_TYPE_ACADEMIC,
  DEFAULT_SETTINGS
} from "./constants";
import { deepMergeDefaults, formatDate, migrateSettings } from "./utils";
import type { GitService } from "./services/gitService";
import type { PomodoroService } from "./services/pomodoroService";
import type { RagService } from "./services/ragService";

import { createLazyLoader, registerLazyViews, activateWorkspaceView } from "./core/registry";
import { registerAllCommands } from "./core/commands";
import { registerProcessorsAndMenus } from "./core/processors";
import { getRuntimeCapabilities } from "./core/platform";
const lazyRequire = createLazyLoader();

/** LLM 桥：OpenAI 兼容接口（按需加载 aiService） */
async function aiBridgeChat(messages: Array<{ role: string; content: string }>, settings: Record<string, any>): Promise<string> {
  const baseUrl = String((settings && settings.aiBaseUrl) || "").replace(/\/+$/, "");
  const model = String((settings && settings.aiModel) || "").trim();
  if (!baseUrl || !model) {
    throw new Error("请先在设置中配置 AI Base URL 与模型（OpenAI/DeepSeek/Ollama 均可）");
  }
  const { chatCompletion } = lazyRequire(() => require("./services/aiService"), "aiService");
  return chatCompletion(messages, settings, undefined);
}

/** 轻量设置页代理：仅当用户实际打开插件设置页时才加载 700+ 行的 settings.ts */
class LazyWorkbenchSettingTab extends PluginSettingTab {
  plugin: ObsidianWorkbenchPlugin;
  _delegate: any = null;

  constructor(app: import("obsidian").App, plugin: ObsidianWorkbenchPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    if (!this._delegate) {
      const { WorkbenchSettingTab } = lazyRequire(() => require("./settings"), "settings");
      this._delegate = new WorkbenchSettingTab(this.app, this.plugin);
    }
    this._delegate.containerEl = this.containerEl;
    this._delegate.display();
  }
}

class ObsidianWorkbenchPlugin extends Plugin {
  declare settings: typeof DEFAULT_SETTINGS & Record<string, unknown>;
  ribbonEls!: Record<string, HTMLElement | undefined>;
  gitStatusEl!: HTMLElement;
  pomoStatusEl!: HTMLElement;
  _gitService: GitService | null | undefined = undefined;
  _pomodoro: PomodoroService | null = null;
  _rag: RagService | null = null;
  _pluginDirInit = false;
  _autoSyncId: number | null = null;
  _refreshTimer: ReturnType<typeof setTimeout> | null = null;
  _migrationApplied?: string[];
  _lastActiveFile?: TFile | null = null;
  /** v4.8 起学术/飞书/检索/题库改为 Modal，这里跟踪已打开的弹窗以便刷新 */
  _subModals: Set<any> = new Set();

  /** 按需懒加载 GitService */
  get gitService(): GitService | null {
    if (this._gitService !== undefined) return this._gitService;
    if (getRuntimeCapabilities().isMobile) {
      this._gitService = null;
      return null;
    }
    const basePath = this.getVaultBasePath();
    if (!basePath) {
      this._gitService = null;
      return null;
    }
    const { GitService: GS } = lazyRequire(() => require("./services/gitService"), "gitService");
    this._gitService = new GS(basePath, {
      gitBinary: this.settings.gitBinary,
      timeoutMs: this.settings.gitTimeoutMs
    });
    return this._gitService ?? null;
  }

  /** 按需懒加载 PomodoroService */
  get pomodoro(): PomodoroService {
    if (this._pomodoro) return this._pomodoro;
    const { PomodoroService: PS } = lazyRequire(() => require("./services/pomodoroService"), "pomodoroService");
    this._pomodoro = new PS(
      () => this.settings,
      async (finishedPhase: string) => {
        await this.saveSettings();
        if (this.settings.pomodoroSoundEnabled !== false) {
          try {
            const { playPomodoroChime } = lazyRequire(() => require("./modals/pomodoroFullscreen"), "pomodoroFullscreen");
            playPomodoroChime();
          } catch {
            // 忽略无音频环境
          }
        }
        if (finishedPhase === "work") {
          const suggestLong = this._pomodoro?.shouldTakeLongBreak?.();
          new Notice(
            suggestLong
              ? "🍅 本轮循环已完成！建议开启一次长休放松一下"
              : "🍅 专注番茄完成！短休片刻吧",
            6500
          );
          await this.logPomodoroToDaily();
        } else if (finishedPhase === "longBreak") {
          new Notice("🌿 长休结束，精力已恢复，准备开启新一轮专注！", 6000);
        } else {
          new Notice("☕ 短休结束，准备开启下一轮专注", 6000);
        }
        this.updatePomodoroStatusBar();
        this.refreshWorkbenchViews();
      }
    );
    this._pomodoro!.reset();
    return this._pomodoro!;
  }

  /** 按需懒加载 RagService */
  get rag(): RagService {
    if (this._rag) return this._rag;
    const { RagService: RS } = lazyRequire(() => require("./services/ragService"), "ragService");
    this._rag = new RS(() => this.settings, this.app.vault.adapter, this.app.vault.configDir);
    return this._rag!;
  }

  /** 仅在首次使用图片或附件预览时才加载 sharp 目录绑定 */
  ensurePluginDirBound(): void {
    if (this._pluginDirInit) return;
    this._pluginDirInit = true;
    if (this.manifest && this.manifest.dir) {
      const dir = this.manifest.dir;
      const base = this.app?.vault?.adapter ? (this.app.vault.adapter as any).basePath || "" : "";
      const abs = dir.startsWith("/") ? dir : base ? `${base}/${dir}` : "";
      if (abs) {
        try {
          lazyRequire(() => require("./services/imageService"), "imageService").setPluginDir(abs);
        } catch {
          /* ignore */
        }
        try {
          lazyRequire(() => require("./modals/attachmentPreviewModal"), "attachmentPreviewModal").setPluginDir(abs);
        } catch {
          /* ignore */
        }
      }
    }
  }

  async onload(): Promise<void> {
    await this.loadSettings();

    // 1. 声明式懒加载注册全部 6 个视图（Core 层统一管理）
    registerLazyViews(this, [
      { type: VIEW_TYPE_WORKBENCH, create: (leaf) => new (lazyRequire(() => require("./views/workbenchView"), "workbenchView").WorkbenchView)(leaf, this) },
      { type: VIEW_TYPE_GIT, create: (leaf) => new (lazyRequire(() => require("./views/gitView"), "gitView").GitPanelView)(leaf, this) },
      // v4.8：学术出版 / 飞书协同 / 语义检索 / 题库闪卡 从子页面改为弹窗（Modal）。
      // 老工作区可能还存着这些视图类型的标签页，注册占位视图：打开即自动弹新弹窗并提示可关闭旧标签。
      { type: VIEW_TYPE_QUIZ, create: (leaf) => new (lazyRequire(() => require("./views/legacyRedirect"), "legacyRedirect").LegacyRedirectView)(leaf, this, VIEW_TYPE_QUIZ, "题库闪卡", () => this.activateQuizView()) },
      { type: VIEW_TYPE_RAG, create: (leaf) => new (lazyRequire(() => require("./views/legacyRedirect"), "legacyRedirect").LegacyRedirectView)(leaf, this, VIEW_TYPE_RAG, "语义检索", () => this.activateRagView()) },
      { type: VIEW_TYPE_FEISHU, create: (leaf) => new (lazyRequire(() => require("./views/legacyRedirect"), "legacyRedirect").LegacyRedirectView)(leaf, this, VIEW_TYPE_FEISHU, "飞书协同", () => this.activateFeishuView()) },
      { type: VIEW_TYPE_ACADEMIC, create: (leaf) => new (lazyRequire(() => require("./views/legacyRedirect"), "legacyRedirect").LegacyRedirectView)(leaf, this, VIEW_TYPE_ACADEMIC, "学术出版", () => this.activateAcademicView()) }
    ]);

    // Ribbon 图标（按模块开关动态显隐）
    this.ribbonEls = {
      workbench: this.addRibbonIcon("layout-dashboard", "打开知识工作台", () => this.activateWorkbenchView()),
      gitPanel: this.addRibbonIcon("git-branch", "打开 Git 管理面板", () => this.activateGitView()),
      quickCapture: this.addRibbonIcon("zap", "快速闪念", () => this.openQuickCapture()),
      feishuSync: this.addRibbonIcon("send", "打开飞书协同", () => this.activateFeishuView()),
      academicTypeset: this.addRibbonIcon("sigma", "打开学术出版", () => this.activateAcademicView())
    };

    // 2. 声明式命令路由与代码块/编辑器处理器注册（Core 层）
    registerAllCommands(this, lazyRequire);
    registerProcessorsAndMenus(this, lazyRequire);

    // 状态栏项
    this.gitStatusEl = this.addStatusBarItem();
    this.gitStatusEl.addClass("owb-status-bar");
    this.gitStatusEl.addEventListener("click", () => this.activateGitView());

    this.pomoStatusEl = this.addStatusBarItem();
    this.pomoStatusEl.addClass("owb-status-bar");
    this.pomoStatusEl.addEventListener("click", () => {
      if (!this.isFeatureEnabled("pomodoro")) return;
      this.pomodoro.togglePause();
      this.updatePomodoroStatusBar();
      this.refreshWorkbenchViews();
    });

    // 番茄钟每秒驱动（仅在已实例化且运行中时执行，未启动零开销）
    this.registerInterval(
      window.setInterval(() => {
        if (!this._pomodoro || !this.isFeatureEnabled("pomodoro") || !this._pomodoro.running) return;
        this._pomodoro.tick();
        this.updatePomodoroStatusBar();
      }, 1000)
    );

    this.addSettingTab(new LazyWorkbenchSettingTab(this.app, this));

    // 文件变化防抖刷新
    this._refreshTimer = null;
    const scheduleRefresh = (invalidateWb = false) => {
      if (lazyRequire.has("vaultStats")) {
        lazyRequire.get("vaultStats").invalidateVaultStatsCache?.();
      }
      if (invalidateWb) {
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WORKBENCH)) {
          (leaf.view as any)?.invalidateHeat?.();
        }
      }
      if (!this.isFeatureEnabled("gitPanel")) return;
      if (this._refreshTimer) clearTimeout(this._refreshTimer);
      this._refreshTimer = setTimeout(() => this.updateGitStatusBar(), 400);
    };
    this.registerEvent(this.app.vault.on("modify", () => scheduleRefresh(false)));
    this.registerEvent(this.app.vault.on("create", () => scheduleRefresh(true)));
    this.registerEvent(this.app.vault.on("delete", () => scheduleRefresh(true)));
    this.registerEvent(this.app.vault.on("rename", () => scheduleRefresh(true)));
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => {
        const f = this.app.workspace.getActiveFile();
        if (f && f.extension === "md") {
          this._lastActiveFile = f;
          this.refreshLinkedSubViews();
        }
      })
    );

    this.app.workspace.onLayoutReady(async () => {
      if (this.settings.customCss || (this.settings.themePreset && this.settings.themePreset !== "default") || this.settings.compactMode) {
        const { applyCustomCss } = lazyRequire(() => require("./services/themeCssService"), "themeCssService");
        applyCustomCss(this.settings.customCss || "", this.settings.themePreset || "default", Boolean(this.settings.compactMode));
      }
      await this.applyFeatureState();
      if (this.isFeatureEnabled("workbench") && this.settings.openWorkbenchOnStart) {
        await this.activateWorkbenchView();
      }
      if (this.isFeatureEnabled("gitPanel") && this.settings.gitAutoPullOnStart && this.gitService) {
        try {
          if (await this.gitService.isGitRepo()) {
            await this.gitService.pull();
            await this.updateGitStatusBar();
          }
        } catch (err) {
          new Notice(`启动自动拉取失败：${(err as Error)?.message}`, 5000);
        }
      }
    });
  }

  onunload() {
    if (this._refreshTimer) {
      clearTimeout(this._refreshTimer);
      this._refreshTimer = null;
    }
    if (this._autoSyncId) {
      window.clearInterval(this._autoSyncId);
      this._autoSyncId = null;
    }
    if (lazyRequire.has("codeRunner")) {
      const cr = lazyRequire.get("codeRunner");
      if (this.settings && this.settings.codeExecPersistTrust !== false) {
        this.settings.codeExecTrustedNotes = cr.exportTrustedNotes();
        this.saveSettings().catch(() => {});
      }
      cr.clearAllCodeSessions(false);
    }
    if (lazyRequire.has("feishuService")) {
      lazyRequire.get("feishuService").clearTokenCache();
    }
    if (lazyRequire.has("themeCssService")) {
      lazyRequire.get("themeCssService").clearCustomCss();
    }
    if (lazyRequire.has("workerBridge")) {
      lazyRequire.get("workerBridge").terminateSearchWorker();
    }
    lazyRequire.clear();
  }

  isFeatureEnabled(key: string): boolean {
    return Boolean(this.settings && this.settings.features && (this.settings.features as Record<string, boolean>)[key]);
  }

  _guardCommand(featureKey: string, checking: boolean, fn: () => unknown): boolean {
    if (!this.isFeatureEnabled(featureKey)) return false;
    if (!checking) fn();
    return true;
  }

  async applyFeatureState(): Promise<void> {
    if (this.ribbonEls) {
      for (const [key, el] of Object.entries(this.ribbonEls)) {
        if (el) el.style.display = this.isFeatureEnabled(key) ? "" : "none";
      }
    }
    if (!this.isFeatureEnabled("pomodoro") && this._pomodoro) {
      this._pomodoro.reset();
    }
    this.updatePomodoroStatusBar();
    if (this._gitService || this.app.workspace.getLeavesOfType(VIEW_TYPE_GIT).length > 0) {
      await this.updateGitStatusBar();
    } else if (this.gitStatusEl) {
      this.gitStatusEl.style.display = this.isFeatureEnabled("gitPanel") ? "" : "none";
      this.gitStatusEl.setText("🔀 Git");
    }
    this.resetAutoSyncTimer();
    this.refreshWorkbenchViews();
    this.refreshGitViews();
    // 子功能弹窗（题库 / 检索 / 飞书 / 学术）如果开着，也随开关变化重渲染
    this.refreshLinkedSubViews();
  }

  getVaultBasePath(): string | null {
    const adapter = this.app?.vault?.adapter;
    return adapter && typeof (adapter as any).basePath === "string" ? (adapter as any).basePath : null;
  }

  async loadSettings(): Promise<void> {
    const saved = await this.loadData();
    this.settings = migrateSettings(deepMergeDefaults(DEFAULT_SETTINGS, saved)) as ObsidianWorkbenchPlugin["settings"];
    const log = Array.isArray(this.settings._migrationLog) ? this.settings._migrationLog as string[] : [];
    delete this.settings._migrationLog;
    if (log.length) {
      await this.saveData(this.settings);
      this._migrationApplied = log;
      console.info("[workbench] 设置迁移:", log.join("; "));
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  resetAutoSyncTimer(): void {
    if (this._autoSyncId) {
      window.clearInterval(this._autoSyncId);
      this._autoSyncId = null;
    }
    const mins = Number(this.settings.gitAutoSyncMinutes) || 0;
    if (this.isFeatureEnabled("gitPanel") && mins > 0 && this.gitService) {
      this._autoSyncId = this.registerInterval(
        window.setInterval(() => this.runGitQuickSync(true), mins * 60 * 1000)
      );
    }
  }

  async logPomodoroToDaily(): Promise<void> {
    if (!this.isFeatureEnabled("dailyJournal")) return;
    try {
      const mins = this._pomodoro?.lastCompletedMinutes || Number(this.settings.pomodoroWorkMinutes) || 25;
      const task = (this._pomodoro?.lastCompletedTask || this._pomodoro?.currentTask || "").trim();
      const { openDaily } = lazyRequire(() => require("./services/dailyService"), "dailyService");
      const file = await openDaily(this.app, this.settings, 0);
      if (!file) return;
      const stamp = formatDate(new Date(), "HH:mm");
      const taskSuffix = task ? ` · ${task}` : "";
      const line = `- 🍅 ${stamp} 专注 ${mins} 分钟${taskSuffix}`;
      await this.app.vault.process(file, (content) => {
        if (content.includes(line)) return content;
        const idx = content.indexOf("## 📝 记录");
        if (idx >= 0) {
          const insertAt = idx + "## 📝 记录".length;
          return content.slice(0, insertAt) + "\n" + line + content.slice(insertAt);
        }
        return content.replace(/\s*$/, "") + "\n\n" + line + "\n";
      });
    } catch (e) {
      console.debug("[workbench] 番茄记录写入日记失败:", (e as Error)?.message);
    }
  }

  updatePomodoroStatusBar(): void {
    if (!this.pomoStatusEl) return;
    if (!this.isFeatureEnabled("pomodoro")) {
      this.pomoStatusEl.setText("");
      return;
    }
    if (!this._pomodoro) {
      const mins = Number(this.settings.pomodoroWorkMinutes) || 25;
      this.pomoStatusEl.setText(`🍅 ${String(mins).padStart(2, "0")}:00`);
      return;
    }
    this.pomoStatusEl.setText(this._pomodoro.getStatusBarText());
  }

  async updateGitStatusBar(): Promise<void> {
    if (!this.gitStatusEl) return;
    if (!this.isFeatureEnabled("gitPanel") || !this.gitService) {
      this.gitStatusEl.setText("");
      return;
    }
    try {
      const st = await this.gitService.getStatus();
      if (!st.isRepo) {
        this.gitStatusEl.setText("Git: 未初始化");
        return;
      }
      const dirty = st.conflicts.length + st.staged.length + st.unstaged.length;
      const syncPart = st.upstream ? ` ↑${st.ahead}↓${st.behind}` : "";
      const conflictFlag = st.conflicts.length ? ` !${st.conflicts.length}` : "";
      this.gitStatusEl.setText(`⎇ ${st.branch}${dirty ? ` *${dirty}` : ""}${conflictFlag}${syncPart}`);
    } catch {
      this.gitStatusEl.setText("Git: 不可用");
    }
  }

  async runGitQuickSync(silent: boolean = false): Promise<void> {
    if (!this.isFeatureEnabled("gitPanel") || !this.gitService) {
      if (!silent) new Notice("Git 模块未启用或当前环境不支持");
      return;
    }
    try {
      const st = await this.gitService.getStatus();
      if (!st.isRepo) {
        if (!silent) new Notice("当前 Vault 尚未初始化 Git 仓库");
        return;
      }
      if (st.conflicts.length) {
        new Notice("存在未解决的合并冲突，请先在 Git 面板处理", 6000);
        return;
      }
      if (st.staged.length || st.unstaged.length) {
        await this.gitService.stageAll();
        const tpl = this.settings.gitCommitTemplate || "vault backup: {{date}}";
        const msg = tpl.replace("{{date}}", formatDate(new Date(), "YYYY-MM-DD HH:mm"));
        await this.gitService.commit(msg);
      }
      if (st.upstream) {
        await this.gitService.pull();
        await this.gitService.push();
      }
      await this.updateGitStatusBar();
      this.refreshGitViews();
      if (!silent) new Notice("Git 同步完成");
      if (this.isFeatureEnabled("feishuSync") && this.settings.feishuNotifyOnGitSync) {
        const { notifyFeishu } = lazyRequire(() => require("./services/feishuService"), "feishuService");
        notifyFeishu(
          this.settings,
          "Obsidian Git 同步完成",
          `分支 **${st.branch}** 已完成提交与远端同步（涉及 ${st.staged.length + st.unstaged.length} 个变更文件）。`,
          "purple"
        ).catch(() => {});
      }
    } catch (err) {
      new Notice(`Git 同步失败：${(err as Error)?.message}`, 6000);
    }
  }

  async activateWorkbenchView(): Promise<void> {
    if (!this.isFeatureEnabled("workbench")) return;
    await activateWorkspaceView(this.app, VIEW_TYPE_WORKBENCH, "main");
  }

  async activateGitView(): Promise<void> {
    if (!this.isFeatureEnabled("gitPanel")) return;
    await activateWorkspaceView(this.app, VIEW_TYPE_GIT, "right");
  }

  /** 同一类弹窗已开着 → 不重复叠，重渲染并返回 true */
  _openSubModal(modal: any): void {
    for (const m of this._subModals) {
      if (m && m.constructor === modal.constructor && m.modalEl && m.modalEl.isConnected) {
        try {
          void Promise.resolve(m.render?.()).catch(() => {});
        } catch {
          /* ignore */
        }
        return;
      }
    }
    this._subModals.add(modal);
    const prevClose = typeof modal.onClose === "function" ? modal.onClose.bind(modal) : null;
    modal.onClose = () => {
      this._subModals.delete(modal);
      try {
        prevClose?.();
      } catch {
        /* ignore */
      }
    };
    modal.open();
  }

  async activateQuizView(initialFilePath: string = ""): Promise<void> {
    if (!this.isFeatureEnabled("quizEngine")) return;
    const { QuizModal } = lazyRequire(() => require("./views/quizView"), "quizView");
    if (initialFilePath) {
      for (const m of this._subModals) {
        if (m && m instanceof QuizModal && m.modalEl && m.modalEl.isConnected) {
          m.selectedFilePath = initialFilePath;
          m.session = null;
          void Promise.resolve(m.render?.()).catch(() => {});
          return;
        }
      }
    }
    const modal = new QuizModal(this.app, this);
    if (initialFilePath) modal.selectedFilePath = initialFilePath;
    this._openSubModal(modal);
  }

  openCommandPalette(): void {
    const { CommandPaletteModal } = lazyRequire(() => require("./modals/quickModals"), "commandPaletteModal");
    new CommandPaletteModal(this.app, this).open();
  }

  openQuickCapture(initialText: string = ""): void {
    if (!this.isFeatureEnabled("quickCapture")) return;
    const { QuickCaptureModal } = lazyRequire(() => require("./modals/quickCaptureModal"), "quickCaptureModal");
    new QuickCaptureModal(this.app, this, initialText).open();
  }

  openDoctorModal(): void {
    if (!this.isFeatureEnabled("vaultDoctor")) return;
    const { DoctorModal } = lazyRequire(() => require("./modals/quickModals"), "doctorModal");
    new DoctorModal(this.app, this).open();
  }

  openAIQuizModal(): void {
    if (!this.isFeatureEnabled("aiAssist")) return;
    const { AIQuizModal } = lazyRequire(() => require("./modals/aiQuizModal"), "aiQuizModal");
    new AIQuizModal(this.app, this).open();
  }

  /** 运行当前笔记里的全部 run-* 代码块（供功能速览导航调用）。 */
  async runAllCodeBlocks(): Promise<void> {
    if (!this.isFeatureEnabled("codeRunner")) return;
    const { runAllInActiveNote } = lazyRequire(() => require("./services/codeRunner"), "codeRunner");
    await runAllInActiveNote(this.app, this);
  }

  openDailyNote(offsetDays: number): void {
    if (!this.isFeatureEnabled("dailyJournal")) return;
    const { openDaily } = lazyRequire(() => require("./services/dailyService"), "dailyService");
    openDaily(this.app, this.settings, offsetDays).catch((err: Error) =>
      new Notice("日记打开失败：" + err?.message, 5000)
    );
  }

  async openYearGoals(): Promise<void> {
    const year = new Date().getFullYear();
    const goalService = lazyRequire(() => require("./services/goalService"), "goalService");
    const file = await goalService.ensureGoalFile(this.app, year, this.settings.goalFolder);
    await this.app.workspace.getLeaf(false).openFile(file);
    this.refreshWorkbenchViews();
  }

  async goalAiBreakdown(explicitLevel?: "month" | "week" | "day"): Promise<void> {
    try {
      const leaf = this.app.workspace.getMostRecentLeaf();
      const view = (leaf && leaf.view ? leaf.view : null) as
        | { file?: TFile; editor?: { somethingSelected?(): boolean; getSelection(): string } }
        | null;
      if (!view || !view.file) {
        new Notice("先打开目标文件（或包含目标行的笔记）");
        return;
      }
      let goalText = "";
      const editor = view.editor;
      if (editor && editor.somethingSelected && editor.somethingSelected()) {
        goalText = editor.getSelection().trim();
      }
      const content = await this.app.vault.read(view.file);
      if (!goalText) {
        const open = content.match(/^\s*[-*]\s*\[ \]\s*(.+)$/m);
        goalText = open ? open[1].replace(/（?关联\s*→\s*[A-Z]\d+）?/, "").trim() : "";
      }
      if (!goalText) {
        new Notice("没有可拆解的目标行（需要一条未勾选的任务行或选中文本）");
        return;
      }

      const year = new Date().getFullYear();
      const goalFolder = String(this.settings.goalFolder || "vault/目标");
      const goalService = lazyRequire(() => require("./services/goalService"), "goalService");
      const tree = await goalService.loadGoalTree(this.app, year, goalFolder);
      if (!tree) {
        new Notice(`目标文件不存在，将先创建 ${year} 年目标`);
        await this.openYearGoals();
        return;
      }

      const targetLevel = explicitLevel || goalService.inferBreakdownLevel(content, goalText);
      const levelLabel = targetLevel === "month" ? "月" : targetLevel === "week" ? "周" : "日";
      new Notice(`拆解中（${levelLabel}级）：决策模型判定领域 → LLM 生成草案…`, 6000);
      const res = await goalService.aiBreakdown(
        (state: Record<string, unknown>, questions: Record<string, unknown>) =>
          this.decide(state, questions as Record<string, { type?: string; instructions?: string; criteria?: unknown }>),
        (messages: Array<{ role: string; content: string }>) => aiBridgeChat(messages, this.settings),
        goalText,
        targetLevel
      );
      await goalService.appendDraft(this.app, tree, res.lines);
      new Notice(`已生成 ${res.lines.length} 条${levelLabel}级草案 → ${goalFolder}/${year}.md 的「AI 草稿」小节`, 8000);
      await this.app.workspace.getLeaf(false).openFile(tree.file);
    } catch (err) {
      new Notice("AI 拆解失败：" + (err as Error)?.message, 8000);
    }
  }

  async formatNoteFile(file: TFile): Promise<void> {
    if (!file || file.extension !== "md") {
      new Notice("先打开一篇 Markdown 笔记");
      return;
    }
    try {
      const { formatNote } = lazyRequire(() => require("./services/autoFormatService"), "autoFormatService");
      const res = await formatNote(this.app, file, {
        cjkSpace: this.settings.lintCjkSpace !== false,
        blockEmptyLines: this.settings.lintBlockEmptyLines !== false,
        dedupeYaml: this.settings.lintDedupeYaml !== false,
        decide: (state: Record<string, unknown>, questions: Record<string, unknown>) =>
          this.decide(state, questions as Record<string, { type?: string; instructions?: string; criteria?: unknown }>)
      });
      const warnMsg = res.lintWarnings && res.lintWarnings.length
        ? `\n⚠️ Lint 提醒 (${res.lintWarnings.length})：${res.lintWarnings.slice(0, 3).map((w: any) => w.message).join("；")}`
        : "";
      if (!res.changed) {
        new Notice(`frontmatter 与排版已完备，无需改动${warnMsg}`, 7000);
        return;
      }
      new Notice(`已规范化：\n${res.additions.join("\n")}${warnMsg}`, 8000);
    } catch (err) {
      new Notice("格式化失败：" + (err as Error)?.message, 8000);
    }
  }

  async formatCurrentNote(): Promise<void> {
    const leaf = this.app.workspace.getMostRecentLeaf();
    const view = (leaf && leaf.view ? leaf.view : null) as { file?: TFile } | null;
    const target = (view && view.file && view.file.extension === "md" ? view.file : null)
      || this.app.workspace.getActiveFile()
      || this._lastActiveFile;
    if (!target || target.extension !== "md") {
      new Notice("先打开一篇笔记");
      return;
    }
    await this.formatNoteFile(target);
  }

  openPomodoroFullscreen(): void {
    if (!this.isFeatureEnabled("pomodoro")) return;
    const { PomodoroFullscreen } = lazyRequire(() => require("./modals/pomodoroFullscreen"), "pomodoroFullscreen");
    new PomodoroFullscreen(this.app, this).open();
  }

  openTaskCenter(): void {
    if (!this.isFeatureEnabled("tasks")) return;
    const { TaskCenterModal } = lazyRequire(() => require("./modals/taskModal"), "taskModal");
    new TaskCenterModal(this.app, this).open();
  }

  async decide(
    state: Record<string, unknown>,
    questions: Record<string, { type?: string; instructions?: string; criteria?: unknown }>
  ): Promise<{ answers: Record<string, { type?: string; value: unknown; confidence: number | null; raw?: unknown }> }> {
    if (!this.isFeatureEnabled("decision")) throw new Error("决策接口未启用");
    const decisionService = lazyRequire(() => require("./services/decisionService"), "decisionService");
    const types: Record<string, string> = {};
    for (const k of Object.keys(questions || {})) types[k] = questions[k].type || "choice";
    return decisionService.ask(state, questions, this.settings, { questionTypes: types });
  }

  async cleanupConvertPairsNow() {
    if (!this.isFeatureEnabled("attachments")) return;
    try {
      const { cleanupConvertPairs } = lazyRequire(() => require("./services/attachmentService"), "attachmentService");
      const res = await cleanupConvertPairs(this.app);
      new Notice(
        res.pairs.length
          ? `转码清理：${res.pairs.length} 对，已归档 ${res.moved.length} 个旧原件，改写 ${res.touched} 篇笔记引用`
          : "没有转码残留（未发现同名的旧格式/新格式成对文件）",
        8000
      );
      this.refreshWorkbenchViews();
    } catch (err) {
      new Notice("转码清理失败：" + (err as Error)?.message, 8000);
    }
  }

  openDedupeModal(): void {
    if (!this.isFeatureEnabled("attachments")) return;
    const { DedupeModal } = lazyRequire(() => require("./modals/dedupeModal"), "dedupeModal");
    new DedupeModal(this.app, this).open();
  }

  previewAttachment(file: TFile): void {
    if (!file) return;
    this.ensurePluginDirBound();
    const { AttachmentPreviewModal } = lazyRequire(
      () => require("./modals/attachmentPreviewModal"),
      "attachmentPreviewModal"
    );
    new AttachmentPreviewModal(this.app, this, file).open();
  }

  addAttachmentInteractive() {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.addEventListener("change", async () => {
      const files = Array.from(input.files || []);
      if (!files.length) return;
      try {
        const { saveAttachment } = lazyRequire(() => require("./services/attachmentService"), "attachmentService");
        for (const f of files) {
          const res = await saveAttachment(this.app, f, { name: f.name });
          const leaf = this.app.workspace.getMostRecentLeaf();
          const ed = leaf && leaf.view ? (leaf.view as any).editor : null;
          if (ed) ed.replaceSelection(`![[${res.path}]]\n`);
        }
        new Notice(`已归档 ${files.length} 个附件到 assets/`);
        this.refreshWorkbenchViews();
      } catch (e) {
        new Notice("上传失败：" + (e as Error)?.message, 7000);
      }
    });
    input.click();
  }

  async organizeAttachments() {
    const { planOrganize, applyOrganize } = lazyRequire(() => require("./services/attachmentService"), "attachmentService");
    const plan = planOrganize(this.app);
    if (!plan.items.length) {
      new Notice("没有需要整理的附件，全部已在 assets/ 或归档区");
      return;
    }
    const modal = new Modal(this.app);
    modal.titleEl.setText("整理附件（预览，未改动任何文件）");
    const body = modal.contentEl;
    body.createEl("p", {
      text: `将把 ${plan.items.length} 个附件（合计 ${(plan.bytes / 1024 / 1024).toFixed(1)} MB）收进 assets/<年-月>/，并改写带路径的引用。`
    });
    const list = body.createEl("div", { cls: "owb-att-list" });
    for (const it of plan.items.slice(0, 40)) {
      const row = list.createDiv({ cls: "owb-att-row" });
      row.createSpan({ text: it.file.path });
      row.createSpan({ cls: "owb-muted", text: " → " + it.dest });
    }
    if (plan.items.length > 40) {
      list.createDiv({ cls: "owb-muted", text: `…还有 ${plan.items.length - 40} 个` });
    }
    const foot = body.createDiv({ cls: "owb-run-confirm" });
    foot.createEl("button", { cls: "mod-warning", text: "确认整理" }).addEventListener("click", async () => {
      modal.close();
      const res = await applyOrganize(this.app, plan);
      new Notice(
        `整理完成：移动 ${res.moved.length} 个，改写 ${res.touched} 篇笔记${res.failed.length ? `，失败 ${res.failed.length}` : ""}`,
        8000
      );
      this.refreshWorkbenchViews();
    });
    foot.createEl("button", { text: "取消" }).addEventListener("click", () => modal.close());
    modal.open();
  }

  async applyBasesStyle() {
    const { BASE_STYLE_CSS } = lazyRequire(() => require("./services/baseService"), "basesStyle");
    const cfg = this.app.vault.configDir || ".obsidian";
    try {
      await this.app.vault.adapter.write(`${cfg}/snippets/workbench-bases.css`, BASE_STYLE_CSS);
      const p = `${cfg}/appearance.json`;
      let appJson: { enabledCssSnippets?: string[] } = {};
      try {
        appJson = JSON.parse(await this.app.vault.adapter.read(p));
      } catch {
        appJson = {};
      }
      const list = Array.isArray(appJson.enabledCssSnippets) ? appJson.enabledCssSnippets : [];
      if (!list.includes("workbench-bases")) list.push("workbench-bases");
      appJson.enabledCssSnippets = list;
      await this.app.vault.adapter.write(p, JSON.stringify(appJson, null, 2));
      new Notice("多维表格样式已生成并启用：workbench-bases.css", 6000);
    } catch (e) {
      new Notice("生成失败：" + (e as Error)?.message, 7000);
    }
  }

  async buildGraphNote(): Promise<void> {
    try {
      const graphService = lazyRequire(() => require("./services/graphService"), "graphService");
      await graphService.writeGraphNote(this.app, { dir: "vault/系统与工具", privacyFolder: this.settings.privacyFolder });
    } catch (err) {
      new Notice("知识图谱生成失败：" + (err as Error)?.message, 8000);
    }
  }

  async applyExplorerStyle() {
    const s = this.settings;
    const hide = String(s.explorerHideList || "").split(",").map((x) => x.trim()).filter(Boolean);
    const seps = String(s.explorerSeparatorAfter || "").split(",").map((x) => x.trim()).filter(Boolean);
    const lines = [
      "/* 由 Obsidian Workbench 生成：文件浏览器整理 */",
      "",
      ":root {",
      "  --replete-custom-separators-vertical-padding: 6px;",
      "  --replete-custom-separators-left-margin: -12px;",
      "}",
      ""
    ];
    if (hide.length) {
      lines.push("/* 隐藏目录 */");
      lines.push(hide.map((h) => `.nav-folder:has([data-path="${h}"])`).join(", ") + " { display: none; }", "");
    }
    if (seps.length) {
      lines.push("/* 分隔线 */");
      lines.push(
        seps.map((x) => `.nav-folder:has([data-path="${x}"])::after`).join(", ") + " {",
        "  content: '';",
        "  display: block;",
        "  margin: var(--replete-custom-separators-vertical-padding) 0 var(--replete-custom-separators-vertical-padding) var(--replete-custom-separators-left-margin);",
        "  border-bottom: 1px solid var(--background-modifier-border);",
        "  pointer-events: none;",
        "}",
        ""
      );
    }
    const cfg = this.app.vault.configDir || ".obsidian";
    try {
      await this.app.vault.adapter.write(`${cfg}/snippets/workbench-explorer.css`, lines.join("\n"));
      const appJsonPath = `${cfg}/appearance.json`;
      let appJson: { enabledCssSnippets?: string[] } = {};
      try {
        appJson = JSON.parse(await this.app.vault.adapter.read(appJsonPath));
      } catch {
        appJson = {};
      }
      const list = Array.isArray(appJson.enabledCssSnippets) ? appJson.enabledCssSnippets : [];
      if (!list.includes("workbench-explorer")) list.push("workbench-explorer");
      appJson.enabledCssSnippets = list;
      await this.app.vault.adapter.write(appJsonPath, JSON.stringify(appJson, null, 2));
      new Notice(`文件浏览器样式已生成并启用：${cfg}/snippets/workbench-explorer.css`, 7000);
    } catch (err) {
      new Notice("生成失败：" + (err as Error)?.message, 8000);
    }
  }

  openZoteroSearch(): void {
    const { ZoteroSearchModal } = lazyRequire(() => require("./modals/zoteroSearchModal"), "zoteroSearchModal");
    new ZoteroSearchModal(this.app, this).open();
  }

  async zoteroImportAll(query: string): Promise<void> {
    try {
      const { searchItems, importItemAsNote } = lazyRequire(() => require("./services/zoteroService"), "zoteroService");
      const res = await searchItems(query, this.settings);
      const folder = String(this.settings.zoteroImportFolder || "vault/文献笔记");
      let n = 0;
      for (const item of res.items) {
        await importItemAsNote(this.app, item, folder);
        n += 1;
      }
      new Notice(`已导入 ${n} 篇文献笔记`, 6000);
    } catch (e) {
      new Notice("导入失败：" + (e as Error)?.message, 8000);
    }
  }

  openAttachmentModal(): void {
    if (!this.isFeatureEnabled("attachments")) return;
    const { AttachmentModal } = lazyRequire(() => require("./modals/attachmentModal"), "attachmentModal");
    new AttachmentModal(this.app, this).open();
  }

  openImageToolsModal(): void {
    if (!this.isFeatureEnabled("imageTools")) return;
    this.ensurePluginDirBound();
    const { ImageToolsModal } = lazyRequire(() => require("./modals/imageToolsModal"), "imageToolsModal");
    new ImageToolsModal(this.app, this).open();
  }

  openQuartoExportModal(mode: "note" | "book" = "note"): void {
    if (!this.isFeatureEnabled("quartoExport")) return;
    const { QuartoExportModal } = lazyRequire(() => require("./modals/exportModal"), "exportModal");
    new QuartoExportModal(this.app, this, mode).open();
  }

  openAcademicModal(tab: "formula" | "validate" | "project" = "formula"): void {
    if (!this.isFeatureEnabled("academicTypeset")) return;
    const { AcademicModal } = lazyRequire(() => require("./modals/academicModal"), "academicModal");
    new AcademicModal(this.app, this, tab).open();
  }

  createProjectInteractive(): void {
    if (!this.isFeatureEnabled("projects")) return;
    const modal = new Modal(this.app);
    modal.titleEl.setText("新建项目");
    let value = "";
    const input = modal.contentEl.createEl("input", {
      cls: "owb-modal-input",
      attr: { type: "text", placeholder: "输入项目名称（将在项目目录下创建 <名称>.md）" }
    });
    input.addEventListener("input", () => { value = input.value; });
    const submit = () => {
      const name = value.trim();
      if (!name) return;
      modal.close();
      const { createProject } = lazyRequire(() => require("./services/projectService"), "projectService");
      createProject(this.app, this.settings, name).catch((err: Error) =>
        new Notice("项目创建失败：" + err?.message, 6000)
      );
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
    const row = modal.contentEl.createDiv({ cls: "owb-run-confirm" });
    row.createEl("button", { cls: "mod-cta", text: "创建" }).addEventListener("click", submit);
    row.createEl("button", { text: "取消" }).addEventListener("click", () => modal.close());
    modal.open();
    input.focus();
  }

  async setPrivacy(hidden: boolean): Promise<void> {
    if (!this.isFeatureEnabled("privacy")) return;
    try {
      const privacyService = lazyRequire(() => require("./services/privacyService"), "privacyService");
      if (hidden) await privacyService.ensureFolder(this.app, this.settings);
      await privacyService.setHidden(this.app, this.settings, hidden);
    } catch (err) {
      new Notice("隐私区切换失败：" + (err as Error)?.message, 6000);
    }
  }

  async showPrivacyStatus(): Promise<void> {
    if (!this.isFeatureEnabled("privacy")) return;
    try {
      const privacyService = lazyRequire(() => require("./services/privacyService"), "privacyService");
      const st = await privacyService.status(this.app, this.settings);
      new Notice(
        `隐私区 ${st.folder}：${st.hidden ? "🔒 已锁定（搜索/链接不索引，Git 排除）" : "🔓 未锁定"} · ${st.fileCount} 个文件 · Git 排除：${st.gitExcluded ? "是" : "否"}`,
        8000
      );
    } catch (err) {
      new Notice("状态读取失败：" + (err as Error)?.message, 6000);
    }
  }

  async activateRagView(): Promise<void> {
    if (!this.isFeatureEnabled("ragSearch")) return;
    const { RagModal } = lazyRequire(() => require("./views/ragView"), "ragView");
    this._openSubModal(new RagModal(this.app, this));
  }

  async buildRagIndex(): Promise<void> {
    if (!this.isFeatureEnabled("ragSearch")) return;
    try {
      const stat: any = await this.rag.buildIndex(this.app, null, {});
      new Notice(`RAG 索引完成：${stat.files} 篇 / ${stat.chunks} 块（更新 ${stat.updated ?? stat.files} 篇，复用 ${stat.skipped ?? 0} 篇）`, 7000);
    } catch (err) {
      new Notice("索引构建失败：" + (err as Error)?.message, 8000);
    }
  }

  refreshWorkbenchViews(invalidate = false): void {
    if (invalidate && lazyRequire.has("vaultStats")) {
      lazyRequire.get("vaultStats").invalidateVaultStatsCache?.();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_WORKBENCH)) {
      const v = leaf.view as unknown as { invalidateHeat?: () => void; render?: () => Promise<void> | void };
      if (invalidate) v?.invalidateHeat?.();
      if (v && typeof v.render === "function") v.render();
    }
  }

  async activateFeishuView(): Promise<void> {
    if (!this.isFeatureEnabled("feishuSync")) return;
    const { FeishuModal } = lazyRequire(() => require("./views/feishuView"), "feishuView");
    this._openSubModal(new FeishuModal(this.app, this));
  }

  async activateAcademicView(): Promise<void> {
    if (!this.isFeatureEnabled("academicTypeset")) return;
    const { AcademicModal } = lazyRequire(() => require("./views/academicView"), "academicView");
    this._openSubModal(new AcademicModal(this.app, this));
  }

  async pushCurrentNoteToFeishu(): Promise<void> {
    const file = this.app.workspace.getActiveFile() || this._lastActiveFile;
    if (!file || file.extension !== "md") {
      new Notice("请先打开一篇 Markdown 笔记");
      return;
    }
    try {
      const { pushNoteToFeishuDoc } = lazyRequire(() => require("./services/feishuService"), "feishuService");
      const res = await pushNoteToFeishuDoc(this.app, file, this.settings);
      new Notice(`已推送至飞书云文档：${res.url}`, 7000);
      this.refreshLinkedSubViews();
    } catch (e) {
      new Notice("飞书推送失败：" + (e as Error)?.message, 7000);
    }
  }

  async sendDailyBriefToFeishu(): Promise<void> {
    try {
      const { collectWorkbenchData } = lazyRequire(() => require("./services/vaultStats"), "vaultStats");
      const { notifyFeishu, buildDailyBriefMarkdown } = lazyRequire(() => require("./services/feishuService"), "feishuService");
      const data = await collectWorkbenchData(this.app, this.settings);
      const pomo = this.pomodoro ? this.pomodoro.getTodayStats() : { sessions: 0, minutes: 0 };
      const md = buildDailyBriefMarkdown(data, pomo);
      await notifyFeishu(this.settings, "Obsidian 每日知识工作台简报", md, "green");
      new Notice("今日工作台简报已推送到飞书", 5000);
    } catch (e) {
      new Notice("简报推送失败：" + (e as Error)?.message, 7000);
    }
  }

  refreshLinkedSubViews(): void {
    for (const m of Array.from(this._subModals)) {
      if (!m) continue;
      // 已关闭的弹窗（modalEl 不在 DOM 里）从集合里清掉
      if (m.modalEl && m.modalEl.isConnected === false) {
        this._subModals.delete(m);
        continue;
      }
      try {
        if (typeof m.render === "function") void Promise.resolve(m.render()).catch(() => {});
      } catch {
        /* 单个弹窗重绘失败不影响其它 */
      }
    }
  }

  refreshGitViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_GIT)) {
      const v = leaf.view as unknown as { render?: () => Promise<void> | void };
      if (v && typeof v.render === "function") v.render();
    }
  }
}

export default ObsidianWorkbenchPlugin;
