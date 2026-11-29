"use strict";

import { Modal, setIcon, type App, type Plugin } from "obsidian";

/**
 * 全屏番茄钟：点击「开始专注」后进入沉浸倒计时。
 * - 大号环形进度（SVG stroke-dashoffset）
 * - 空格暂停/继续同步状态栏与工作台视图，Esc 退出
 */
interface PomoPluginShape extends Plugin {
  pomodoro: {
    phase: string;
    running: boolean;
    remainingSeconds: number;
    formatRemaining(): string;
    getTodayStats(): { sessions: number; minutes: number };
    togglePause(): void;
    startBreak(): void;
    reset(): void;
  };
  settings: { pomodoroBreakMinutes?: number; pomodoroWorkMinutes?: number };
  updatePomodoroStatusBar(): void;
  refreshWorkbenchViews(): void;
}

class PomodoroFullscreen extends Modal {
  plugin: PomoPluginShape;
  _raf: number | null;
  _lastPhase: string;
  _lastRunning: boolean | null;
  _keydown: ((ev: KeyboardEvent) => void) | null;
  clockEl!: HTMLElement;
  phaseEl!: HTMLElement;
  metaEl!: HTMLElement;
  mainBtn!: HTMLElement;

  constructor(app: App, plugin: PomoPluginShape) {
    super(app);
    this.plugin = plugin;
    this._raf = null;
    this._lastPhase = "";
    this._lastRunning = null;
    this._keydown = null;
  }

  onOpen() {
    const { contentEl, modalEl, containerEl } = this;
    contentEl.empty();
    contentEl.addClass("owb-fs-pomo");
    modalEl.addClass("owb-fs-modal");
    if (containerEl) containerEl.addClass("owb-fs-container");

    const wrap = contentEl.createDiv({ cls: "owb-fs-wrap" });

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
    fill.style.strokeDashoffset = "0";
    svg.appendChild(track);
    svg.appendChild(fill);
    ring.appendChild(svg);

    const center = ring.createDiv({ cls: "owb-fs-center" });
    this.clockEl = center.createDiv({ cls: "owb-fs-clock", text: "25:00" });
    this.phaseEl = center.createDiv({ cls: "owb-fs-phase", text: "准备专注" });

    this.metaEl = wrap.createDiv({ cls: "owb-fs-meta" });

    const actions = wrap.createDiv({ cls: "owb-fs-actions" });
    this.mainBtn = actions.createEl("button", { cls: "mod-cta owb-fs-btn" });
    this._renderMainBtn("play", "开始专注");
    this.mainBtn.addEventListener("click", () => this._toggleAndSync(c, r));

    const breakBtn = actions.createEl("button", { cls: "owb-fs-btn" });
    setIcon(breakBtn, "coffee");
    breakBtn.createSpan({ text: "短休" });
    breakBtn.addEventListener("click", () => {
      this.plugin.pomodoro.startBreak();
      this.plugin.updatePomodoroStatusBar();
      this.plugin.refreshWorkbenchViews();
      this._paint(c, r);
      this._pulse();
    });

    const resetBtn = actions.createEl("button", { cls: "owb-fs-btn" });
    setIcon(resetBtn, "rotate-ccw");
    resetBtn.createSpan({ text: "重置" });
    resetBtn.addEventListener("click", () => {
      this.plugin.pomodoro.reset();
      this.plugin.updatePomodoroStatusBar();
      this.plugin.refreshWorkbenchViews();
      this._paint(c, r);
      this._pulse();
    });

    const closeBtn = actions.createEl("button", { cls: "owb-fs-btn owb-fs-quiet" });
    setIcon(closeBtn, "minimize-2");
    closeBtn.createSpan({ text: "退出全屏" });
    closeBtn.addEventListener("click", () => this.close());

    this._keydown = (ev) => {
      if (ev.key === " " || ev.code === "Space") {
        ev.preventDefault();
        this._toggleAndSync(c, r);
      }
    };
    document.addEventListener("keydown", this._keydown);

    wrap.classList.add("owb-fs-enter");
    this._paint(c, r);
    this._raf = window.setInterval(() => this._paint(c, r), 500);
  }

  _renderMainBtn(iconName: string, label: string): void {
    this.mainBtn.empty();
    setIcon(this.mainBtn, iconName);
    this.mainBtn.createSpan({ text: label });
  }

  _toggleAndSync(circumference: number, r: number): void {
    this.plugin.pomodoro.togglePause();
    this.plugin.updatePomodoroStatusBar();
    this.plugin.refreshWorkbenchViews();
    this._paint(circumference, r);
    this._pulse();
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
    const mins =
      pomo.phase === "break"
        ? Math.max(1, Number(this.plugin.settings.pomodoroBreakMinutes) || 5)
        : Math.max(1, Number(this.plugin.settings.pomodoroWorkMinutes) || 25);
    const total = Math.max(1, mins * 60);
    const left = Math.max(0, pomo.remainingSeconds);
    const progress = Math.max(0, Math.min(1, 1 - left / total));

    this.clockEl.setText(pomo.formatRemaining());
    const label =
      pomo.phase === "idle" ? "准备专注" : pomo.phase === "work" ? (pomo.running ? "专注中" : "已暂停") : pomo.running ? "休息中" : "休息暂停";
    this.phaseEl.setText(label);

    const fill = this.contentEl.querySelector(".owb-fs-fill") as HTMLElement | null;
    if (fill) {
      fill.style.strokeDasharray = String(circumference);
      fill.style.strokeDashoffset = String(circumference * (1 - progress));
    }

    const today = pomo.getTodayStats();
    this.metaEl.setText(`今日 ${today.sessions} 个番茄 · ${today.minutes} 分钟 · 空格暂停 / Esc 退出`);

    if (this._lastRunning !== pomo.running || this._lastPhase !== pomo.phase) {
      const btnLabel = pomo.phase === "idle" ? "开始专注" : pomo.running ? "暂停" : "继续";
      const iconName = pomo.running ? "pause" : "play";
      this._renderMainBtn(iconName, btnLabel);
      this._lastRunning = pomo.running;
    }

    if (this._lastPhase && this._lastPhase !== pomo.phase) this._pulse();
    this._lastPhase = pomo.phase;
  }

  onClose() {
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
  PomodoroFullscreen
};
