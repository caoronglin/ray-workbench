"use strict";

import { formatDate, pad2 } from "../utils";

/**
 * 番茄钟状态机与每日专注统计服务（纯逻辑，独立可测）。
 * v4.8 升级：支持短休/长休循环、专注任务绑定、快捷预设时长、+5 分钟延时、跳过阶段、自动流转与 7 日专注统计。
 */
type Phase = "idle" | "work" | "break" | "longBreak";

interface PomoSettings {
  pomodoroWorkMinutes?: number;
  pomodoroBreakMinutes?: number;
  pomodoroLongBreakMinutes?: number;
  pomodoroLongBreakInterval?: number;
  pomodoroDailyGoal?: number;
  pomodoroAutoStartBreak?: boolean;
  pomodoroAutoStartWork?: boolean;
  pomodoroSoundEnabled?: boolean;
  pomodoroAmbientSound?: "off" | "rain" | "brown" | "cafe";
  pomodoroStats?: Record<string, { sessions?: number; minutes?: number }>;
}

type GetSettings = () => PomoSettings;
type OnComplete = (phase: Phase) => void;

class PomodoroService {
  getSettings: GetSettings;
  onComplete: OnComplete | null;
  phase: Phase;
  running: boolean;
  remainingSeconds: number;
  sessionTotalSeconds: number;
  currentTask: string;
  completedWorkCycles: number;
  lastCompletedMinutes: number;
  lastCompletedTask: string;

  constructor(getSettings: GetSettings, onComplete: OnComplete | null = null) {
    this.getSettings = getSettings;
    this.onComplete = onComplete;
    this.phase = "idle";
    this.running = false;
    const defaultMins = Math.max(1, Number(this.getSettings().pomodoroWorkMinutes) || 25);
    this.remainingSeconds = defaultMins * 60;
    this.sessionTotalSeconds = defaultMins * 60;
    this.currentTask = "";
    this.completedWorkCycles = 0;
    this.lastCompletedMinutes = defaultMins;
    this.lastCompletedTask = "";
  }

  private getWorkMinutes(customMinutes?: number): number {
    if (typeof customMinutes === "number" && Number.isFinite(customMinutes) && customMinutes >= 1) {
      return Math.round(customMinutes);
    }
    return Math.max(1, Number(this.getSettings().pomodoroWorkMinutes) || 25);
  }

  private getBreakMinutes(isLong = false): number {
    if (isLong) {
      return Math.max(1, Number(this.getSettings().pomodoroLongBreakMinutes) || 15);
    }
    return Math.max(1, Number(this.getSettings().pomodoroBreakMinutes) || 5);
  }

  private getLongBreakInterval(): number {
    return Math.max(2, Number(this.getSettings().pomodoroLongBreakInterval) || 4);
  }

  setTask(task: string): void {
    this.currentTask = String(task || "").trim().slice(0, 80);
  }

  startWork(customMinutes?: number): void {
    const mins = this.getWorkMinutes(customMinutes);
    this.phase = "work";
    this.sessionTotalSeconds = mins * 60;
    this.remainingSeconds = this.sessionTotalSeconds;
    this.running = true;
  }

  startBreak(isLong = false): void {
    const mins = this.getBreakMinutes(isLong);
    this.phase = isLong ? "longBreak" : "break";
    this.sessionTotalSeconds = mins * 60;
    this.remainingSeconds = this.sessionTotalSeconds;
    this.running = true;
  }

  startLongBreak(): void {
    this.startBreak(true);
  }

  shouldTakeLongBreak(): boolean {
    const interval = this.getLongBreakInterval();
    return this.completedWorkCycles > 0 && this.completedWorkCycles % interval === 0;
  }

  startRecommendedBreak(): void {
    this.startBreak(this.shouldTakeLongBreak());
  }

  togglePause(): void {
    if (this.phase === "idle") {
      this.startWork();
      return;
    }
    this.running = !this.running;
  }

  /**
   * 延长当前阶段时长（默认 +5 分钟），同时更新总时长以保持进度环准确。
   */
  extendMinutes(deltaMinutes = 5): boolean {
    if (this.phase === "idle") return false;
    const addSec = Math.max(1, Math.round(deltaMinutes)) * 60;
    this.remainingSeconds += addSec;
    this.sessionTotalSeconds += addSec;
    return true;
  }

  /**
   * 跳过当前未完成阶段（不记录未完成的专注番茄数）。
   */
  skipPhase(): void {
    const prev = this.phase;
    if (prev === "idle") return;
    if (prev === "work") {
      this.startRecommendedBreak();
      return;
    }
    this.reset();
  }

  reset(): void {
    this.phase = "idle";
    this.running = false;
    const mins = this.getWorkMinutes();
    this.sessionTotalSeconds = mins * 60;
    this.remainingSeconds = this.sessionTotalSeconds;
  }

  /**
   * 每秒推进一次；倒计时归零时自动记录当日专注数据并触发回调。
   */
  tick(now: Date = new Date()): boolean {
    if (!this.running || this.phase === "idle") return false;
    this.remainingSeconds -= 1;
    if (this.remainingSeconds > 0) return false;

    const finishedPhase = this.phase;
    this.running = false;
    this.phase = "idle";

    const settings = this.getSettings();
    if (finishedPhase === "work") {
      const actualMins = Math.max(1, Math.round(this.sessionTotalSeconds / 60));
      const key = formatDate(now, "YYYY-MM-DD");
      if (!settings.pomodoroStats || typeof settings.pomodoroStats !== "object") {
        settings.pomodoroStats = {};
      }
      const rec = settings.pomodoroStats[key] || { sessions: 0, minutes: 0 };
      rec.sessions = rec.sessions ?? 0;
      rec.minutes = rec.minutes ?? 0;
      rec.sessions += 1;
      rec.minutes += actualMins;
      settings.pomodoroStats[key] = rec;

      this.completedWorkCycles += 1;
      this.lastCompletedMinutes = actualMins;
      this.lastCompletedTask = this.currentTask;
    }

    if (typeof this.onComplete === "function") {
      this.onComplete(finishedPhase);
    }

    // 仅在用户显式启用自动流转时自动衔接下一阶段（默认关闭以保持可控与测试兼容）
    if (finishedPhase === "work" && settings.pomodoroAutoStartBreak) {
      this.startRecommendedBreak();
    } else if ((finishedPhase === "break" || finishedPhase === "longBreak") && settings.pomodoroAutoStartWork) {
      this.startWork();
    }

    return true;
  }

  getProgress(): number {
    if (this.phase === "idle") return 0;
    const total = Math.max(1, this.sessionTotalSeconds);
    const left = Math.max(0, this.remainingSeconds);
    return Math.max(0, Math.min(1, 1 - left / total));
  }

  getTodayStats(now: Date = new Date()): { date: string; sessions: number; minutes: number } {
    const settings = this.getSettings();
    const key = formatDate(now, "YYYY-MM-DD");
    const rec = (settings.pomodoroStats && settings.pomodoroStats[key]) || { sessions: 0, minutes: 0 };
    return { date: key, sessions: rec.sessions || 0, minutes: rec.minutes || 0 };
  }

  getCycleInfo(now: Date = new Date()): {
    currentRound: number;
    interval: number;
    dailyGoal: number;
    todaySessions: number;
    todayMinutes: number;
    goalProgress: number;
  } {
    const settings = this.getSettings();
    const interval = this.getLongBreakInterval();
    const dailyGoal = Math.max(1, Number(settings.pomodoroDailyGoal) || 8);
    const today = this.getTodayStats(now);
    const mod = this.completedWorkCycles % interval;
    const currentRound = this.phase === "work" ? mod + 1 : mod === 0 && this.completedWorkCycles > 0 ? interval : mod + 1;
    return {
      currentRound,
      interval,
      dailyGoal,
      todaySessions: today.sessions,
      todayMinutes: today.minutes,
      goalProgress: Math.min(1, today.sessions / dailyGoal)
    };
  }

  getWeeklySummary(now: Date = new Date()): {
    totalSessions: number;
    totalMinutes: number;
    activeDays: number;
    streak: number;
  } {
    const stats = this.getSettings().pomodoroStats || {};
    let totalSessions = 0;
    let totalMinutes = 0;
    let activeDays = 0;
    for (let i = 0; i < 7; i++) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const rec = stats[formatDate(d, "YYYY-MM-DD")];
      if (rec && (rec.sessions || 0) > 0) {
        totalSessions += rec.sessions || 0;
        totalMinutes += rec.minutes || 0;
        activeDays += 1;
      }
    }
    let streak = 0;
    for (let i = 0; i < 365; i++) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const rec = stats[formatDate(d, "YYYY-MM-DD")];
      if (rec && (rec.sessions || 0) > 0) {
        streak += 1;
      } else if (i > 0) {
        break;
      }
    }
    return { totalSessions, totalMinutes, activeDays, streak };
  }

  formatRemaining(): string {
    const s = Math.max(0, this.remainingSeconds);
    return `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`;
  }

  getPhaseLabel(): string {
    if (this.phase === "idle") return "准备专注";
    if (this.phase === "work") return this.running ? "专注中" : "专注已暂停";
    if (this.phase === "longBreak") return this.running ? "长休中" : "长休暂停";
    return this.running ? "短休中" : "短休暂停";
  }

  getStatusBarText(): string {
    if (this.phase === "idle") {
      const today = this.getTodayStats();
      const goal = Math.max(0, Number(this.getSettings().pomodoroDailyGoal) || 0);
      return goal > 0 ? `🍅 ${today.sessions}/${goal}` : `🍅 ${today.sessions}`;
    }
    const icon = this.phase === "work" ? "🍅" : this.phase === "longBreak" ? "🌿" : "☕";
    const pauseFlag = this.running ? "" : " ⏸";
    const taskTag = this.phase === "work" && this.currentTask
      ? ` · ${this.currentTask.slice(0, 12)}${this.currentTask.length > 12 ? "…" : ""}`
      : "";
    return `${icon} ${this.formatRemaining()}${pauseFlag}${taskTag}`;
  }
}

export {
  PomodoroService
};
export type { Phase, PomoSettings };
