"use strict";

import { Modal, setIcon, type App, type Plugin } from "obsidian";

/**
 * 全屏番茄钟沉浸驾驶舱：
 * - 大号环形进度（work 蓝 / break 绿 / longBreak 紫）
 * - 专注任务输入框 + 一键绑定当前打开笔记
 * - 快捷时长预设（15/25/45/50m）+ +5 分钟延时 + 短休/长休/跳过/重置
 * - 纯 Web Audio API 离线提示音与专注白噪音（雨声 / 深棕 / 低频氛围，零外部资源）
 * - 快捷键（Space 暂停/继续、B 推荐休息、R 重置、Esc 退出，输入法/文本框内自动放行）
 */
type AmbientMode = "off" | "rain" | "brown" | "cafe";

interface PomoPluginShape extends Plugin {
  pomodoro: {
    phase: string;
    running: boolean;
    remainingSeconds: number;
    currentTask: string;
    formatRemaining(): string;
    getProgress(): number;
    getPhaseLabel(): string;
    getTodayStats(): { sessions: number; minutes: number };
    getCycleInfo(): {
      currentRound: number;
      interval: number;
      dailyGoal: number;
      todaySessions: number;
      todayMinutes: number;
      goalProgress: number;
    };
    setTask(task: string): void;
    startWork(customMinutes?: number): void;
    togglePause(): void;
    startBreak(isLong?: boolean): void;
    startLongBreak(): void;
    startRecommendedBreak(): void;
    extendMinutes(delta?: number): boolean;
    skipPhase(): void;
    reset(): void;
  };
  settings: {
    pomodoroBreakMinutes?: number;
    pomodoroWorkMinutes?: number;
    pomodoroLongBreakMinutes?: number;
    pomodoroAmbientSound?: AmbientMode;
  };
  saveSettings?: () => Promise<void>;
  updatePomodoroStatusBar(): void;
  refreshWorkbenchViews(): void;
}

/**
 * 纯 Web Audio API 合成柔和双音提示钟声（无外链、自动释放资源）。
 */
function playPomodoroChime(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99]; // C5 - E5 - G5 柔和三和弦
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.09, now + idx * 0.14 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 0.55);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.6);
    });
    window.setTimeout(() => {
      ctx.close().catch(() => {});
    }, 1400);
  } catch {
    // 忽略无音频设备环境
  }
}

class AmbientNoisePlayer {
  private ctx: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  mode: AmbientMode = "off";

  start(mode: AmbientMode): void {
    this.stop();
    this.mode = mode;
    if (mode === "off") return;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const sampleRate = ctx.sampleRate;
      const length = sampleRate * 3; // 3 秒无缝循环缓冲
      const buffer = ctx.createBuffer(1, length, sampleRate);
      const data = buffer.getChannelData(0);

      let lastOut = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        if (mode === "brown") {
          lastOut = (lastOut + 0.02 * white) / 1.02;
          data[i] = lastOut * 3.0;
        } else if (mode === "cafe") {
          lastOut = (lastOut + 0.05 * white) / 1.05;
          data[i] = lastOut * 2.1 + Math.sin(i / 480) * 0.04;
        } else {
          // rain (pink-like soft rain)
          lastOut = 0.86 * lastOut + 0.14 * white;
          data[i] = lastOut * 1.8;
        }
      }

      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;

      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = mode === "rain" ? 1600 : mode === "cafe" ? 750 : 420;

      const gain = ctx.createGain();
      gain.gain.value = 0.055;

      src.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      src.start();

      this.ctx = ctx;
      this.source = src;
    } catch {
      this.stop();
    }
  }

  stop(): void {
    try {
      if (this.source) {
        this.source.stop();
        this.source.disconnect();
      }
      if (this.ctx) {
        this.ctx.close().catch(() => {});
      }
    } catch {
      // ignore
    }
    this.source = null;
    this.ctx = null;
    this.mode = "off";
  }
}

class PomodoroFullscreen extends Modal {
  plugin: PomoPluginShape;
  _raf: number | null;
  _lastPhase: string;
  _lastRunning: boolean | null;
  _keydown: ((ev: KeyboardEvent) => void) | null;
  _ambient: AmbientNoisePlayer;
  clockEl!: HTMLElement;
  phaseEl!: HTMLElement;
  cycleEl!: HTMLElement;
  metaEl!: HTMLElement;
  dotsEl!: HTMLElement;
  mainBtn!: HTMLElement;
  extendBtn!: HTMLButtonElement;
  skipBtn!: HTMLButtonElement;
  taskInput!: HTMLInputElement;

  constructor(app: App, plugin: PomoPluginShape) {
    super(app);
    this.plugin = plugin;
    this._raf = null;
    this._lastPhase = "";
    this._lastRunning = null;
    this._keydown = null;
    this._ambient = new AmbientNoisePlayer();
  }

  onOpen(): void {
    const { contentEl, modalEl, containerEl } = this;
    contentEl.empty();
    contentEl.addClass("owb-fs-pomo");
    modalEl.addClass("owb-fs-modal");
    if (containerEl) containerEl.addClass("owb-fs-container");

    const wrap = contentEl.createDiv({ cls: "owb-fs-wrap" });

    // ── 顶部：专注目标绑定条 ──
    const taskBar = wrap.createDiv({ cls: "owb-fs-task-bar" });
    this.taskInput = taskBar.createEl("input", {
      cls: "owb-fs-task-input",
      type: "text",
      placeholder: "输入本轮专注任务或笔记名（自动写入今日日记）..."
    });
    this.taskInput.value = this.plugin.pomodoro.currentTask || "";
    this.taskInput.addEventListener("input", () => {
      this.plugin.pomodoro.setTask(this.taskInput.value);
      this.plugin.updatePomodoroStatusBar();
    });

    const bindActiveBtn = taskBar.createEl("button", {
      cls: "owb-fs-chip",
      attr: { title: "绑定当前正在阅读/编辑的笔记标题" }
    });
    setIcon(bindActiveBtn, "file-text");
    bindActiveBtn.createSpan({ text: "当前笔记" });
    bindActiveBtn.addEventListener("click", () => {
      const activeFile = this.app.workspace.getActiveFile();
      if (activeFile) {
        this.taskInput.value = activeFile.basename;
        this.plugin.pomodoro.setTask(activeFile.basename);
        this.plugin.updatePomodoroStatusBar();
      }
    });

    // ── 核心环形进度表盘 ──
    const ring = wrap.createDiv({ cls: "owb-fs-ring" });
    const SVG = 320;
    const r = 142;
    const c = 2 * Math.PI * r;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", `0 0 ${SVG} ${SVG}`);
    svg.setAttribute("class", "owb-fs-svg");
    const track = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    track.setAttribute("cx", String(SVG / 2));
    track.setAttribute("cy", String(SVG / 2));
    track.setAttribute("r", String(r));
    track.setAttribute("class", "owb-fs-track");
    const fill = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    fill.setAttribute("cx", String(SVG / 2));
    fill.setAttribute("cy", String(SVG / 2));
    fill.setAttribute("r", String(r));
    fill.setAttribute("class", "owb-fs-fill");
    fill.style.strokeDasharray = String(c);
    fill.style.strokeDashoffset = String(c);
    svg.appendChild(track);
    svg.appendChild(fill);
    ring.appendChild(svg);

    const center = ring.createDiv({ cls: "owb-fs-center" });
    this.clockEl = center.createDiv({ cls: "owb-fs-clock", text: "25:00" });
    this.phaseEl = center.createDiv({ cls: "owb-fs-phase", text: "准备专注" });
    this.cycleEl = center.createDiv({ cls: "owb-fs-cycle", text: "第 1/4 轮" });

    // ── 今日目标进度点 + 统计 ──
    this.dotsEl = wrap.createDiv({ cls: "owb-fs-dots" });
    this.metaEl = wrap.createDiv({ cls: "owb-fs-meta" });

    // ── 快捷时长预设 + 白噪音选择 ──
    const presetRow = wrap.createDiv({ cls: "owb-fs-presets" });
    for (const mins of [15, 25, 45, 50]) {
      const chip = presetRow.createEl("button", { cls: "owb-fs-chip", text: `${mins}m` });
      chip.addEventListener("click", () => {
        this.plugin.pomodoro.startWork(mins);
        this._syncAll(c, r, true);
      });
    }

    const sep = presetRow.createSpan({ cls: "owb-fs-sep", text: "|" });
    sep.setAttribute("aria-hidden", "true");

    const ambientModes: Array<{ id: AmbientMode; label: string }> = [
      { id: "off", label: "静音" },
      { id: "rain", label: "雨声" },
      { id: "brown", label: "深棕" },
      { id: "cafe", label: "低频" }
    ];
    const ambientBtns: Array<{ id: AmbientMode; el: HTMLButtonElement }> = [];
    const currentAmbient: AmbientMode = this.plugin.settings.pomodoroAmbientSound || "off";
    const applyAmbient = (mode: AmbientMode, persist = true) => {
      this._ambient.start(mode);
      ambientBtns.forEach((b) => b.el.classList.toggle("is-active", b.id === mode));
      if (persist) {
        this.plugin.settings.pomodoroAmbientSound = mode;
        this.plugin.saveSettings?.().catch(() => {});
      }
    };
    for (const m of ambientModes) {
      const btn = presetRow.createEl("button", { cls: "owb-fs-chip", text: m.label });
      btn.addEventListener("click", () => applyAmbient(m.id, true));
      ambientBtns.push({ id: m.id, el: btn });
    }
    applyAmbient(currentAmbient, false);

    // ── 主控制栏 ──
    const actions = wrap.createDiv({ cls: "owb-fs-actions" });
    this.mainBtn = actions.createEl("button", { cls: "mod-cta owb-fs-btn" });
    this._renderMainBtn("play", "开始专注");
    this.mainBtn.addEventListener("click", () => this._toggleAndSync(c, r));

    this.extendBtn = actions.createEl("button", { cls: "owb-fs-btn" });
    setIcon(this.extendBtn, "plus-circle");
    this.extendBtn.createSpan({ text: "+5 分钟" });
    this.extendBtn.addEventListener("click", () => {
      if (this.plugin.pomodoro.extendMinutes(5)) {
        this._syncAll(c, r, true);
      }
    });

    const breakBtn = actions.createEl("button", { cls: "owb-fs-btn" });
    setIcon(breakBtn, "coffee");
    breakBtn.createSpan({ text: "短休" });
    breakBtn.addEventListener("click", () => {
      this.plugin.pomodoro.startBreak(false);
      this._syncAll(c, r, true);
    });

    const longBreakBtn = actions.createEl("button", { cls: "owb-fs-btn" });
    setIcon(longBreakBtn, "trees");
    longBreakBtn.createSpan({ text: "长休" });
    longBreakBtn.addEventListener("click", () => {
      this.plugin.pomodoro.startLongBreak();
      this._syncAll(c, r, true);
    });

    this.skipBtn = actions.createEl("button", { cls: "owb-fs-btn" });
    setIcon(this.skipBtn, "skip-forward");
    this.skipBtn.createSpan({ text: "跳过" });
    this.skipBtn.addEventListener("click", () => {
      this.plugin.pomodoro.skipPhase();
      this._syncAll(c, r, true);
    });

    const resetBtn = actions.createEl("button", { cls: "owb-fs-btn" });
    setIcon(resetBtn, "rotate-ccw");
    resetBtn.createSpan({ text: "重置" });
    resetBtn.addEventListener("click", () => {
      this.plugin.pomodoro.reset();
      this._syncAll(c, r, true);
    });

    const closeBtn = actions.createEl("button", { cls: "owb-fs-btn owb-fs-quiet" });
    setIcon(closeBtn, "minimize-2");
    closeBtn.createSpan({ text: "退出全屏" });
    closeBtn.addEventListener("click", () => this.close());

    this._keydown = (ev) => {
      const target = ev.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      if (ev.key === " " || ev.code === "Space") {
        ev.preventDefault();
        this._toggleAndSync(c, r);
      } else if (ev.key === "b" || ev.key === "B") {
        ev.preventDefault();
        this.plugin.pomodoro.startRecommendedBreak();
        this._syncAll(c, r, true);
      } else if (ev.key === "r" || ev.key === "R") {
        ev.preventDefault();
        this.plugin.pomodoro.reset();
        this._syncAll(c, r, true);
      }
    };
    document.addEventListener("keydown", this._keydown);

    wrap.classList.add("owb-fs-enter");
    this._paint(c, r);
    this._raf = window.setInterval(() => this._paint(c, r), 500);
  }

  _syncAll(circumference: number, r: number, pulse = false): void {
    this.plugin.updatePomodoroStatusBar();
    this.plugin.refreshWorkbenchViews();
    this._paint(circumference, r);
    if (pulse) this._pulse();
  }

  _renderMainBtn(iconName: string, label: string): void {
    this.mainBtn.empty();
    setIcon(this.mainBtn, iconName);
    this.mainBtn.createSpan({ text: label });
  }

  _toggleAndSync(circumference: number, r: number): void {
    this.plugin.pomodoro.togglePause();
    this._syncAll(circumference, r, true);
  }

  _pulse(): void {
    const el = this.contentEl.querySelector(".owb-fs-ring");
    if (!el) return;
    el.classList.remove("owb-fs-pulse");
    void (el as HTMLElement).offsetWidth;
    el.classList.add("owb-fs-pulse");
  }

  _paint(circumference: number, _r: number): void {
    const pomo = this.plugin.pomodoro;
    if (!pomo) return;
    const progress = pomo.getProgress();

    this.clockEl.setText(pomo.formatRemaining());
    this.phaseEl.setText(pomo.getPhaseLabel());

    const cycle = pomo.getCycleInfo();
    this.cycleEl.setText(`第 ${cycle.currentRound}/${cycle.interval} 轮`);

    const fill = this.contentEl.querySelector(".owb-fs-fill") as HTMLElement | null;
    if (fill) {
      fill.style.strokeDasharray = String(circumference);
      fill.style.strokeDashoffset = String(circumference * (1 - progress));
      fill.classList.toggle("is-break", pomo.phase === "break");
      fill.classList.toggle("is-long-break", pomo.phase === "longBreak");
    }

    // 今日目标点阵（最多渲染 12 个圆点，超出直接文字显示）
    const goalDots = Math.min(12, cycle.dailyGoal);
    this.dotsEl.empty();
    for (let i = 0; i < goalDots; i++) {
      this.dotsEl.createSpan({
        cls: i < cycle.todaySessions ? "owb-fs-dot is-done" : "owb-fs-dot"
      });
    }

    const active = pomo.phase !== "idle";
    this.extendBtn.disabled = !active;
    this.skipBtn.disabled = !active;

    this.metaEl.setText(
      `今日 ${cycle.todaySessions}/${cycle.dailyGoal} 🍅 · ${cycle.todayMinutes} 分钟 · 空格暂停 / B 休息 / R 重置 / Esc 退出`
    );

    if (this._lastRunning !== pomo.running || this._lastPhase !== pomo.phase) {
      const btnLabel = pomo.phase === "idle" ? "开始专注" : pomo.running ? "暂停" : "继续";
      const iconName = pomo.running ? "pause" : "play";
      this._renderMainBtn(iconName, btnLabel);
      this._lastRunning = pomo.running;
    }

    if (this._lastPhase && this._lastPhase !== pomo.phase) this._pulse();
    this._lastPhase = pomo.phase;
  }

  onClose(): void {
    this._ambient.stop();
    if (this._raf) {
      window.clearInterval(this._raf);
      this._raf = null;
    }
    if (this._keydown) {
      document.removeEventListener("keydown", this._keydown);
      this._keydown = null;
    }
    this.contentEl.empty();
  }
}

export {
  PomodoroFullscreen,
  playPomodoroChime
};
