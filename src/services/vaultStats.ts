"use strict";

import type { App, TFile } from "obsidian";
import { formatDate, startOfTodayMs } from "../utils";

const TASK_RE = /^(\s*[-*]\s*)\[([ xX])\]\s*(.+)$/;
const DUE_RE = /(?:📅|due::)\s*(\d{4}-\d{2}-\d{2})/;

export interface TaskEntry {
  file: TFile;
  line: number;
  text: string;
  dueDate: string | null;
}

export interface FileEntry {
  file: TFile;
  time: number;
}

export interface WorkbenchData {
  totalNotes: number;
  createdToday: FileEntry[];
  modifiedToday: FileEntry[];
  forgotten: Array<{ file: TFile; daysAgo: number; mtime: number }>;
  focusDistribution: Array<{ folder: string; count: number }>;
  pendingTasks: TaskEntry[];
}

export interface StatsSettings {
  projectFolder?: string;
  tasksPath?: string;
  dailyFolder?: string;
  goalFolder?: string;
  forgottenDays?: number;
  onlyDueTasks?: boolean;
  privacyFolder?: string;
}

/**
 * 原生 Vault 统计与聚合服务（不依赖 Dataview，读 MetadataCache 与 File stat）。
 */
let _vaultStatsCache: { fingerprint: string; ts: number; data: WorkbenchData } | null = null;
export function invalidateVaultStatsCache(): void { _vaultStatsCache = null; }

export async function collectWorkbenchData(app: App, settings: StatsSettings): Promise<WorkbenchData> {
  const files = app.vault.getMarkdownFiles();
  const nowMs = Date.now();
  let maxMtime = 0;
  for (let i = 0; i < files.length; i++) {
    const mt = files[i].stat ? files[i].stat.mtime : 0;
    if (mt > maxMtime) maxMtime = mt;
  }
  const fp = `${files.length}:${maxMtime}:${settings.projectFolder || ""}:${settings.tasksPath || ""}:${settings.goalFolder || ""}:${settings.forgottenDays || 30}`;
  if (_vaultStatsCache && _vaultStatsCache.fingerprint === fp && nowMs - _vaultStatsCache.ts < 5000) {
    return _vaultStatsCache.data;
  }
  const todayMs = startOfTodayMs();
  const dayMs = 86400000;
  const forgottenThresholdMs = nowMs - (settings.forgottenDays || 30) * dayMs;
  const sevenDaysAgoMs = nowMs - 7 * dayMs;

  const createdToday: FileEntry[] = [];
  const modifiedToday: FileEntry[] = [];
  const forgotten: Array<{ file: TFile; daysAgo: number; mtime: number }> = [];
  const folderFocus = new Map<string, number>();
  const pendingTasks: TaskEntry[] = [];

  const projectPrefix = (settings.projectFolder || "").replace(/^\/+|\/+$/g, "");
  const privacyPrefix = (settings.privacyFolder || "").replace(/^\/+|\/+$/g, "");
  const cfgDir = ((app && app.vault && (app.vault as any).configDir) || ".obsidian").replace(/^\/+|\/+$/g, "");
  const tasksPath = (settings.tasksPath || "").replace(/^\/+|\/+$/g, "");
  const goalPrefix = (settings.goalFolder || "vault/目标").replace(/^\/+|\/+$/g, "");
  const d = new Date();
  const todayIso = formatDate(d, "YYYY-MM-DD");
  const dailyPrefix = (settings.dailyFolder || "").replace(/^\/+|\/+$/g, "");
  const todayDaily = dailyPrefix ? `${dailyPrefix}/${todayIso}.md` : `${todayIso}.md`;

  /** 任务来源：项目目录 / 任务清单 / 当日日记 / 目标目录 */
  const isTaskSource = (path: string): boolean => {
    if (path.startsWith("4-存档/")) return false;
    if (projectPrefix && path.startsWith(projectPrefix + "/")) return true;
    if (tasksPath && path === tasksPath) return true;
    if (todayDaily && path === todayDaily) return true;
    if (goalPrefix && path.startsWith(goalPrefix + "/")) return true;
    if (!projectPrefix) return true;
    return false;
  };

  for (const file of files) {
    if (file.path.startsWith(cfgDir + "/") || file.path.startsWith("4-存档/")) continue;
    if (privacyPrefix && (file.path === privacyPrefix || file.path.startsWith(privacyPrefix + "/"))) continue;
    const ctime = file.stat ? file.stat.ctime : 0;
    const mtime = file.stat ? file.stat.mtime : 0;
    const size = file.stat ? file.stat.size : 0;

    if (ctime >= todayMs) createdToday.push({ file, time: ctime });
    if (mtime >= todayMs) modifiedToday.push({ file, time: mtime });
    if (mtime > 0 && mtime <= forgottenThresholdMs && size >= 300) {
      forgotten.push({ file, daysAgo: Math.floor((nowMs - mtime) / dayMs), mtime });
    }
    if (mtime >= sevenDaysAgoMs) {
      const topFolder = file.path.includes("/") ? file.path.split("/")[0] : "根目录";
      folderFocus.set(topFolder, (folderFocus.get(topFolder) || 0) + 1);
    }

    if (pendingTasks.length < 60 && isTaskSource(file.path)) {
      const cache = app.metadataCache.getFileCache(file);
      const listItems = (cache && cache.listItems) || [];
      const hasOpenTask = listItems.some((item) => item.task === " ");
      if (hasOpenTask) {
        const content = await app.vault.cachedRead(file);
        const lines = content.split(/\r?\n/);
        for (const item of listItems) {
          if (item.task !== " ") continue;
          const lineIdx = item.position.start.line;
          const rawLine = lines[lineIdx] || "";
          const m = rawLine.match(TASK_RE);
          if (!m) continue;
          const text = m[3].trim();
          if (!text) continue;
          const dueMatch = text.match(DUE_RE);
          const dueDate = dueMatch ? dueMatch[1] : null;
          if (settings.onlyDueTasks && (!dueDate || dueDate > todayIso)) continue;
          pendingTasks.push({ file, line: lineIdx, text, dueDate });
          if (pendingTasks.length >= 60) break;
        }
      }
    }
  }

  // 排序：逾期 → 今日到期 → 无日期；同组内最近编辑的文件优先
  pendingTasks.sort((a, b) => {
    const rank = (t: TaskEntry): number => {
      if (t.dueDate && t.dueDate < todayIso) return 0;
      if (t.dueDate === todayIso) return 1;
      return 2;
    };
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    const am = a.file.stat ? a.file.stat.mtime : 0;
    const bm = b.file.stat ? b.file.stat.mtime : 0;
    return bm - am;
  });

  createdToday.sort((a, b) => b.time - a.time);
  modifiedToday.sort((a, b) => b.time - a.time);
  forgotten.sort((a, b) => a.mtime - b.mtime);

  const focusDistribution = [...folderFocus.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([folder, count]) => ({ folder, count }));

  const result: WorkbenchData = {
    totalNotes: files.length,
    createdToday: createdToday.slice(0, 10),
    modifiedToday: modifiedToday.slice(0, 10),
    forgotten: forgotten.slice(0, 8),
    focusDistribution,
    pendingTasks: pendingTasks.slice(0, 14)
  };
  _vaultStatsCache = { fingerprint: fp, ts: nowMs, data: result };
  return result;
}

/** 勾选/取消一行任务（原地改行，保持缩进）。 */
export async function toggleTaskInFile(app: App, file: TFile, line: number): Promise<void> {
  await app.vault.process(file, (content) => {
    const lines = content.split(/\r?\n/);
    const raw = lines[line];
    if (raw == null) throw new Error(`行 ${line + 1} 不存在（文件可能已被修改，请刷新）`);
    const m = raw.match(/^(\s*[-*]\s*)\[([ xX])\]/);
    if (!m) throw new Error("该行不是任务");
    const done = m[2] !== " ";
    lines[line] = raw.replace(/^(\s*[-*]\s*)\[([ xX])\]/, `$1[${done ? " " : "x"}]`);
    return lines.join("\n");
  });
}
