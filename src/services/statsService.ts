"use strict";

import { startOfTodayMs, mapWithConcurrency } from "../utils";

/**
 * 标签、附件与写作统计（工作台卡片用）。
 */

export interface VaultFileLite {
  path: string;
  extension: string;
  stat?: { size?: number; ctime?: number; mtime?: number } | null;
}

export interface TagStat { tag: string; count: number }
export interface TagStatsResult {
  list: TagStat[];
  all: TagStat[];
  distinct: number;
  total: number;
  nested: number;
}

function tagStats(app: any, opts?: { limit?: number }): TagStatsResult {
  const o = opts || {};
  const counts = new Map<string, number>();
  let mc = null;
  try {
    mc = app.metadataCache && app.metadataCache.getTags ? app.metadataCache.getTags() : null;
  } catch {
    mc = null;
  }
  if (mc && typeof mc === "object") {
    for (const [tag, n] of Object.entries(mc)) {
      const t = String(tag).replace(/^#/, "");
      if (!t) continue;
      counts.set(t, (counts.get(t) || 0) + Number(n || 0));
    }
  }
  const list: TagStat[] = [...counts.entries()].map(([tag, count]) => ({ tag, count }));
  list.sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : 1));

  const total = list.reduce((s, x) => s + x.count, 0);
  const nested = list.filter((x) => x.tag.includes("/")).length;
  return {
    list: list.slice(0, o.limit || 12),
    all: list,
    distinct: list.length,
    total,
    nested
  };
}

/** 附件统计：按扩展名聚合体积与数量（排除归档与配置目录） */
function attachmentStats(
  app: { vault: { configDir?: string; getFiles(): Array<{ path: string; extension: string; stat?: { size?: number } | null }> } },
  attachmentExts: Set<string>
): { count: number; totalBytes: number; byExt: Array<{ ext: string; count: number; bytes: number }> } {
  const cfgDir = (app && app.vault && app.vault.configDir) || ".obsidian";
  let files: VaultFileLite[] = [];
  try {
    files = app.vault.getFiles();
  } catch {
    files = [];
  }
  const byExt = new Map<string, { ext: string; count: number; bytes: number }>();
  let totalBytes = 0;
  let count = 0;
  for (const f of files) {
    if (f.path.startsWith("4-存档/") || f.path.startsWith(cfgDir + "/")) continue;
    const ext = String(f.extension || "").toLowerCase();
    if (!attachmentExts.has(ext)) continue;
    const size = f.stat ? (f.stat.size ?? 0) : 0;
    const cur = byExt.get(ext) || { ext, count: 0, bytes: 0 };
    cur.count += 1;
    cur.bytes += size;
    byExt.set(ext, cur);
    totalBytes += size;
    count += 1;
  }
  const byExtList = [...byExt.values()].sort((a, b) => b.bytes - a.bytes);
  return { count, totalBytes, byExt: byExtList };
}

/** 附件位置分布 */
function attachmentLocations(
  app: { vault: { configDir?: string; getFiles(): Array<{ path: string; extension: string }> } },
  attachmentExts: Set<string>
): { inAssets: Array<{ path: string; extension: string }>; loose: Array<{ path: string; extension: string }> } {
  const cfgDir = (app && app.vault && app.vault.configDir) || ".obsidian";
  let files: VaultFileLite[] = [];
  try {
    files = app.vault.getFiles();
  } catch {
    files = [];
  }
  const inAssets = [];
  const loose = [];
  for (const f of files) {
    if (f.path.startsWith(cfgDir + "/")) continue;
    if (!attachmentExts.has(String(f.extension || "").toLowerCase())) continue;
    if (f.path.startsWith("assets/") || f.path.startsWith("4-存档/")) inAssets.push(f);
    else loose.push(f);
  }
  return { inAssets, loose };
}

/** 统计中文字符 + 英文单词数 */
export function countWords(text: string): number {
  const clean = String(text || "")
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "")
    .replace(/```[\s\S]*?```/g, "");
  const cjk = (clean.match(/[\u4e00-\u9fa5]/g) || []).length;
  const words = (clean.replace(/[\u4e00-\u9fa5]/g, " ").match(/[A-Za-z0-9_]+/g) || []).length;
  return cjk + words;
}

let _writingStatsCache: { fp: string; at: number; res: { todayWords: number; todayNotes: number; totalWords: number } } | null = null;

/** 写作统计：今日更新字数与全库活跃笔记总字数（todayOnly 时仅读今日修改文件，避免全库 I/O） */
async function writingStats(
  app: any,
  opts?: { privacyFolder?: string; todayOnly?: boolean }
): Promise<{ todayWords: number; todayNotes: number; totalWords: number }> {
  const todayMs = startOfTodayMs();
  const cfgDir = (app && app.vault && app.vault.configDir) || ".obsidian";
  const privacy = String((opts && opts.privacyFolder) || "").replace(/^\/+|\/+$/g, "");
  const todayOnly = Boolean(opts && opts.todayOnly);
  const files = app.vault.getMarkdownFiles ? app.vault.getMarkdownFiles() : [];

  let todayMaxMtime = 0;
  let todayFileCount = 0;
  const targets = files.filter((f: any) => {
    if (f.path.startsWith("4-存档/") || f.path.startsWith(cfgDir + "/")) return false;
    if (privacy && (f.path === privacy || f.path.startsWith(privacy + "/"))) return false;
    const mtime = f.stat ? f.stat.mtime || 0 : 0;
    if (mtime >= todayMs) {
      todayFileCount += 1;
      if (mtime > todayMaxMtime) todayMaxMtime = mtime;
      return true;
    }
    return !todayOnly && files.length <= 600;
  });

  const fp = `${todayOnly ? "1" : "0"}:${files.length}:${todayFileCount}:${todayMaxMtime}:${privacy}`;
  const now = Date.now();
  if (_writingStatsCache && _writingStatsCache.fp === fp && now - _writingStatsCache.at < 5000) {
    return _writingStatsCache.res;
  }

  let todayWords = 0;
  let todayNotes = 0;
  let totalWords = 0;

  await mapWithConcurrency(targets, 8, async (f: any) => {
    try {
      const txt = await app.vault.cachedRead(f);
      const w = countWords(txt);
      totalWords += w;
      const mtime = f.stat ? f.stat.mtime || 0 : 0;
      if (mtime >= todayMs) {
        todayWords += w;
        todayNotes += 1;
      }
    } catch {
      /* ignore */
    }
  });
  const res = { todayWords, todayNotes, totalWords };
  _writingStatsCache = { fp, at: now, res };
  return res;
}

export {
  tagStats,
  attachmentStats,
  attachmentLocations,
  writingStats
};
