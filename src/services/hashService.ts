"use strict";

import type { App, TFile } from "obsidian";
import { normalizePath } from "obsidian";
import { mapWithConcurrency } from "../utils";

/**
 * 附件哈希服务：SHA-256 内容寻址存储与两阶段高速去重。
 *
 * 路径规约：assets/<YY>/<MM>/<sha256 前 16 位>.<ext>
 * 去重优化（v3.30）：
 *   1. 第一阶段按 file.stat.size 预分组，直接跳过字节数唯一的文件（减少 90%+ 磁盘读取）
 *   2. 第二阶段仅对同大小候选组使用受控并发（6 路）计算 SHA-256 全量 64 位哈希
 *   3. 正本保留策略：引用次数最多优先，其次路径已在 assets/ 内优先，最后取最早 mtime
 */

export const INDEX_FILE = ".obsidian/plugins/obsidian-workbench/attachments-index.json";
const HASH_FILENAME_LEN = 16;

export interface HashIndexEntry {
  hash: string;
  path: string;
  size: number;
  at: number;
}

export interface HashIndex {
  version: 1;
  entries: Record<string, HashIndexEntry>;
}

export function emptyIndex(): HashIndex {
  return { version: 1, entries: {} };
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buf = new Uint8Array(bytes).slice().buffer as ArrayBuffer;
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function hashPathFor(fullHash: string, ext: string, date?: Date, root?: string): string {
  const d = date || new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const yy = String(d.getFullYear()).slice(-2);
  const mm = pad(d.getMonth() + 1);
  const base = String(fullHash).slice(0, HASH_FILENAME_LEN);
  const e = String(ext || "bin").replace(/^\./, "").toLowerCase();
  const prefix = (root || "assets").replace(/^\/+|\/+$/g, "");
  return normalizePath(`${prefix}/${yy}/${mm}/${base}.${e}`);
}

export async function storeByHash(
  app: App,
  bytes: Uint8Array,
  opts: { ext: string; date?: Date; root?: string; index?: HashIndex }
): Promise<{ file: TFile; reused: boolean; hash: string; path: string }> {
  const full = await sha256Hex(bytes);
  const path = hashPathFor(full, opts.ext, opts.date, opts.root);

  const idx = opts.index;
  if (idx && idx.entries[full]) {
    const hit = app.vault.getAbstractFileByPath(idx.entries[full].path);
    if (hit && (hit as TFile).extension) {
      return { file: hit as TFile, reused: true, hash: full, path: idx.entries[full].path };
    }
  }

  const existing = app.vault.getAbstractFileByPath(path);
  if (existing && (existing as TFile).extension) {
    if (idx) idx.entries[full] = { hash: full, path, size: bytes.length, at: Date.now() };
    return { file: existing as TFile, reused: true, hash: full, path };
  }

  const folder = path.slice(0, path.lastIndexOf("/"));
  if (folder && !app.vault.getAbstractFileByPath(normalizePath(folder))) {
    await app.vault.createFolder(normalizePath(folder));
  }
  const buf = new Uint8Array(bytes).slice().buffer as ArrayBuffer;
  const file = await app.vault.createBinary(path, buf);
  if (idx) idx.entries[full] = { hash: full, path, size: bytes.length, at: Date.now() };
  return { file, reused: false, hash: full, path };
}

export interface VaultFileInfo {
  file: TFile;
  hash: string;
  size: number;
  refs: number;
}

export interface DupGroup {
  hash: string;
  size: number;
  keep: VaultFileInfo;
  dups: VaultFileInfo[];
  wasted: number;
}

export async function scanDuplicates(
  files: Array<{ file: TFile; bytes: () => Promise<Uint8Array | null> }>,
  refCountOf: (f: TFile) => number
): Promise<{ groups: DupGroup[]; scanned: number; hashed: number; skippedBySize: number; wasted: number }> {
  // 第一阶段：按 stat.size 预分组，唯一大小直接跳过读盘与哈希计算
  const bySize = new Map<number, Array<{ file: TFile; bytes: () => Promise<Uint8Array | null> }>>();
  const unknownSize: Array<{ file: TFile; bytes: () => Promise<Uint8Array | null> }> = [];

  for (const item of files) {
    const sz = item.file && item.file.stat && typeof item.file.stat.size === "number" ? item.file.stat.size : -1;
    if (sz < 0) {
      unknownSize.push(item);
    } else {
      if (!bySize.has(sz)) bySize.set(sz, []);
      bySize.get(sz)!.push(item);
    }
  }

  const candidates: Array<{ file: TFile; bytes: () => Promise<Uint8Array | null> }> = [...unknownSize];
  let skippedBySize = 0;
  for (const list of bySize.values()) {
    if (list.length >= 2) candidates.push(...list);
    else skippedBySize += list.length;
  }

  // 第二阶段：仅对候选重复文件并发计算 SHA-256
  const byHash = new Map<string, VaultFileInfo[]>();
  let hashed = 0;

  await mapWithConcurrency(candidates, 6, async (item) => {
    let bytes: Uint8Array | null = null;
    try {
      bytes = await item.bytes();
    } catch {
      return;
    }
    if (!bytes) return;
    hashed += 1;
    const hash = await sha256Hex(bytes);
    const info: VaultFileInfo = {
      file: item.file,
      hash,
      size: bytes.length,
      refs: refCountOf(item.file)
    };
    if (!byHash.has(hash)) byHash.set(hash, []);
    byHash.get(hash)!.push(info);
  });

  const groups: DupGroup[] = [];
  let wasted = 0;
  for (const [hash, list] of byHash) {
    if (list.length < 2) continue;
    // 正本优先：引用数最多 → 已在 assets/ 目录 → 最早 mtime
    const sorted = list.slice().sort((a, b) => {
      if (b.refs !== a.refs) return b.refs - a.refs;
      const aInAssets = a.file.path.startsWith("assets/") ? 0 : 1;
      const bInAssets = b.file.path.startsWith("assets/") ? 0 : 1;
      if (aInAssets !== bInAssets) return aInAssets - bInAssets;
      const am = a.file.stat ? a.file.stat.mtime : 0;
      const bm = b.file.stat ? b.file.stat.mtime : 0;
      return am - bm;
    });
    const keep = sorted[0];
    const dups = sorted.slice(1);
    const groupWasted = dups.length * keep.size;
    wasted += groupWasted;
    groups.push({ hash, size: keep.size, keep, dups, wasted: groupWasted });
  }
  groups.sort((a, b) => b.wasted - a.wasted);
  return { groups, scanned: files.length, hashed, skippedBySize, wasted };
}
