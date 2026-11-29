"use strict";

import { Notice, normalizePath, type App, type TFile } from "obsidian";
import { addDays, ensureVaultFolder, formatDate } from "../utils";

/**
 * 近 7 日知识与专注周报生成服务（严格按需懒加载：仅在执行周报命令时加载）：
 *   1. 聚合近 7 天新建与修改的笔记（跳过 .obsidian / 存档 / 隐私目录）
 *   2. 聚合近 7 天番茄钟专注次数与总分钟数
 *   3. 统计高频写作目录分布
 *   4. 生成结构化 Markdown 周报笔记并自动打开
 */

export interface WeeklyReviewInput {
  now?: Date;
  notes: Array<{ path: string; basename: string; ctime: number; mtime: number }>;
  pomodoroStats?: Record<string, { sessions: number; minutes: number }>;
}

export interface WeeklyReviewSummary {
  startDate: string;
  endDate: string;
  createdCount: number;
  modifiedCount: number;
  pomoSessions: number;
  pomoMinutes: number;
  topFolders: Array<{ folder: string; count: number }>;
  markdown: string;
}

/** 纯函数周报聚合（便于单元测试与离线预览） */
export function buildWeeklyReviewSummary(input: WeeklyReviewInput): WeeklyReviewSummary {
  const now = input.now instanceof Date ? input.now : new Date();
  const start = addDays(now, -6);
  const startDate = formatDate(start, "YYYY-MM-DD");
  const endDate = formatDate(now, "YYYY-MM-DD");
  const cutoffMs = new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime();

  const created = input.notes.filter((n) => n.ctime >= cutoffMs);
  const modified = input.notes
    .filter((n) => n.mtime >= cutoffMs)
    .sort((a, b) => b.mtime - a.mtime);

  const folderMap = new Map<string, number>();
  for (const n of modified) {
    const top = n.path.includes("/") ? n.path.split("/")[0] : "根目录";
    folderMap.set(top, (folderMap.get(top) || 0) + 1);
  }
  const topFolders = [...folderMap.entries()]
    .map(([folder, count]) => ({ folder, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  let pomoSessions = 0;
  let pomoMinutes = 0;
  const stats = input.pomodoroStats || {};
  for (let i = 0; i < 7; i++) {
    const dayKey = formatDate(addDays(now, -i), "YYYY-MM-DD");
    const rec = stats[dayKey];
    if (rec) {
      pomoSessions += Number(rec.sessions) || 0;
      pomoMinutes += Number(rec.minutes) || 0;
    }
  }

  const lines = [
    "---",
    "type: weekly-review",
    `period: "${startDate} ~ ${endDate}"`,
    `created: ${endDate}`,
    `notes_created: ${created.length}`,
    `notes_modified: ${modified.length}`,
    `pomodoro_minutes: ${pomoMinutes}`,
    "---",
    "",
    `# 知识与专注周报（${startDate} ~ ${endDate}）`,
    "",
    "## 核心指标",
    "",
    `- 新建笔记：**${created.length}** 篇`,
    `- 活跃修改：**${modified.length}** 篇`,
    `- 番茄专注：**${pomoSessions}** 次（共 **${pomoMinutes}** 分钟）`,
    "",
    "## 活跃目录分布",
    "",
    ...(topFolders.length
      ? topFolders.map((f) => `- \`${f.folder}\`：${f.count} 篇`)
      : ["- 本周暂无活跃记录"]),
    "",
    "## 近期重点笔记（Top 15）",
    "",
    ...(modified.length
      ? modified.slice(0, 15).map((n) => `- [[${n.basename}]]（\`${n.path}\`）`)
      : ["- 本周暂无修改笔记"]),
    "",
    "## 本周复盘与下周计划",
    "",
    "- [ ] 整理本周核心沉淀并归档收件箱",
    "- [ ] 规划下周 3 个关键里程碑",
    ""
  ];

  return {
    startDate,
    endDate,
    createdCount: created.length,
    modifiedCount: modified.length,
    pomoSessions,
    pomoMinutes,
    topFolders,
    markdown: lines.join("\n")
  };
}

/** 扫描当前 Vault 并生成/更新周报笔记 */
export async function generateWeeklyReviewNote(app: App, settings: Record<string, any>): Promise<TFile> {
  const cfgDir = ((app.vault as any).configDir || ".obsidian").replace(/^\/+|\/+$/g, "");
  const privacy = String(settings.privacyFolder || "").replace(/^\/+|\/+$/g, "");
  const mdFiles = app.vault.getMarkdownFiles().filter((f) => {
    if (f.path.startsWith(cfgDir + "/") || f.path.startsWith("4-存档/")) return false;
    if (privacy && (f.path === privacy || f.path.startsWith(privacy + "/"))) return false;
    return true;
  });

  const summary = buildWeeklyReviewSummary({
    notes: mdFiles.map((f) => ({
      path: f.path,
      basename: f.basename,
      ctime: f.stat?.ctime || 0,
      mtime: f.stat?.mtime || 0
    })),
    pomodoroStats: settings.pomodoroStats || {}
  });

  const folder = normalizePath(`${settings.dailyFolder || "vault/日记"}/周报`);
  await ensureVaultFolder(app, folder);
  const filePath = normalizePath(`${folder}/周报-${summary.endDate}.md`);
  const existing = app.vault.getAbstractFileByPath(filePath);
  let file: TFile;
  if (existing && (existing as TFile).extension === "md") {
    await app.vault.modify(existing as TFile, summary.markdown);
    file = existing as TFile;
  } else {
    file = await app.vault.create(filePath, summary.markdown);
  }
  await app.workspace.getLeaf(false).openFile(file);
  new Notice(`周报已生成：${file.basename}（活跃 ${summary.modifiedCount} 篇，专注 ${summary.pomoMinutes} 分钟）`, 7000);
  return file;
}
