"use strict";

import { requestUrl, type App, type TFile } from "obsidian";
import { normalizePath, Notice } from "obsidian";
import { assertSafeHttpUrl, ensureVaultFolder, formatDate } from "../utils";

/**
 * Zotero 服务（严格对齐 Zotero Web API v3 & Local API 官方文档）：
 *   https://www.zotero.org/support/dev/web_api/v3/basics
 *   1. 使用官方推荐请求头：Zotero-API-Version: 3 + Authorization: Bearer <key>（Local API 读请求免认证）
 *   2. 完整限流处理：响应头 Backoff 冷却 + 429/503 Retry-After 自动退避重试
 *   3. 增量同步：支持 ?since=<version> + If-Modified-Since-Version + 304 Not Modified + Zotero-Server-ID 分区
 *   4. 批量 BibTeX 导出自动按官方 50 itemKey 上限分批请求
 *   5. 多格式引用输出（Author-Year / Pandoc / Wikilink / Footnote / LaTeX）与结构化文献笔记
 */

export interface ZoteroSettings {
  zoteroApiKey?: string;
  zoteroUserId?: string;
  zoteroLibraryType?: string; // "user" | "group"
  zoteroUseLocalApi?: boolean;
  zoteroCitationStyle?: CitationStyle;
}

export type CitationStyle = "author-year" | "pandoc" | "wikilink" | "footnote" | "latex";

export interface ZoteroCreator {
  creatorType?: string;
  firstName?: string;
  lastName?: string;
  name?: string;
}

export interface ZoteroItem {
  key: string;
  version?: number;
  itemType?: string;
  title?: string;
  creators?: ZoteroCreator[];
  date?: string;
  abstractNote?: string;
  publicationTitle?: string;
  DOI?: string;
  url?: string;
  tags?: Array<{ tag?: string }>;
  raw?: Record<string, unknown>;
}

export interface ZoteroSearchResult {
  items: ZoteroItem[];
  total: number;
  source?: "cloud" | "local";
  lastModifiedVersion?: number;
  serverId?: string;
  notModified?: boolean;
}

const API_BASE = "https://api.zotero.org";
const LOCAL_API_BASE = "http://127.0.0.1:23119/api";
const PAGE = 50;
const MAX_ITEM_KEYS_PER_REQ = 50;

let cloudBackoffUntilMs = 0;

function readHeader(headers: Record<string, string>, name: string): string {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers || {})) {
    if (k.toLowerCase() === lower) return String(v ?? "");
  }
  return "";
}

function recordBackoffIfAny(headers: Record<string, string>): void {
  const sec = parseInt(readHeader(headers, "Backoff") || readHeader(headers, "Retry-After"), 10);
  if (Number.isFinite(sec) && sec > 0) {
    cloudBackoffUntilMs = Math.max(cloudBackoffUntilMs, Date.now() + sec * 1000);
  }
}

export function getZoteroBackoffRemainingMs(): number {
  return Math.max(0, cloudBackoffUntilMs - Date.now());
}

/** 库前缀：/users/12345 或 /groups/12345 */
export function libraryPrefix(settings: ZoteroSettings): string {
  const type = settings.zoteroLibraryType === "group" ? "groups" : "users";
  const id = String(settings.zoteroUserId || "").trim();
  return `/${type}/${id}`;
}

export function isCloudConfigured(settings: ZoteroSettings): boolean {
  return Boolean(String(settings.zoteroApiKey || "").trim() && String(settings.zoteroUserId || "").trim());
}

export function isConfigured(settings: ZoteroSettings): boolean {
  return isCloudConfigured(settings) || settings.zoteroUseLocalApi !== false;
}

export type ZoteroFetcher = (
  path: string,
  params: Record<string, string | number>,
  settings: ZoteroSettings,
  extraHeaders?: Record<string, string>
) => Promise<{ status: number; text: string; headers: Record<string, string> }>;

/** 默认实现：Obsidian requestUrl（绕 CORS），严格遵循 Zotero-API-Version: 3 + Authorization: Bearer + 429/503 重试。 */
export function defaultFetcher(baseUrl = API_BASE, isLocal = false): ZoteroFetcher {
  return async (path, params, settings, extraHeaders = {}) => {
    if (!isLocal) {
      const waitMs = getZoteroBackoffRemainingMs();
      if (waitMs > 0 && waitMs <= 15000) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
    const qs = Object.entries(params)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join("&");
    const safeBase = assertSafeHttpUrl(baseUrl, "Zotero API");
    const url = `${safeBase}${path}${qs ? "?" + qs : ""}`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Zotero-API-Version": "3",
      ...extraHeaders
    };
    if (isLocal) {
      headers["Zotero-Allowed-Request"] = "1";
    } else if (settings.zoteroApiKey) {
      headers["Authorization"] = `Bearer ${String(settings.zoteroApiKey).trim()}`;
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await requestUrl({ url, method: "GET", headers, throw: false });
      const resHeaders = (res.headers as Record<string, string>) || {};
      if (!isLocal) recordBackoffIfAny(resHeaders);
      if ((res.status === 429 || res.status === 503) && attempt === 0) {
        const retrySec = Math.min(10, parseInt(readHeader(resHeaders, "Retry-After"), 10) || 2);
        await new Promise((r) => setTimeout(r, retrySec * 1000));
        continue;
      }
      return { status: res.status, text: res.text, headers: resHeaders };
    }
    throw new Error("Zotero API 限流重试后仍失败");
  };
}

/** 单页条目解析：Zotero JSON → 精简 ZoteroItem */
export function parseItems(jsonText: string): ZoteroItem[] {
  const raw = JSON.parse(jsonText) as Array<Record<string, any>>;
  return (Array.isArray(raw) ? raw : []).map((r) => {
    const d = r.data || {};
    return {
      key: String(r.key || ""),
      version: r.version,
      itemType: d.itemType,
      title: d.title || d.name || "",
      creators: d.creators || [],
      date: d.date || "",
      abstractNote: d.abstractNote || "",
      publicationTitle: d.publicationTitle || "",
      DOI: d.DOI || "",
      url: d.url || "",
      tags: d.tags || [],
      raw: r
    };
  });
}

function buildSearchResult(
  res: { status: number; text: string; headers: Record<string, string> },
  source: "cloud" | "local"
): ZoteroSearchResult {
  const ver = parseInt(readHeader(res.headers, "Last-Modified-Version"), 10);
  const serverId = readHeader(res.headers, "Zotero-Server-ID") || undefined;
  if (res.status === 304) {
    return {
      items: [],
      total: 0,
      source,
      lastModifiedVersion: Number.isFinite(ver) ? ver : undefined,
      serverId,
      notModified: true
    };
  }
  const items = parseItems(res.text);
  const total = parseInt(readHeader(res.headers, "Total-Results") || "0", 10);
  return {
    items,
    total: Number.isFinite(total) ? total : items.length,
    source,
    lastModifiedVersion: Number.isFinite(ver) ? ver : undefined,
    serverId
  };
}

/** 搜索条目：优先云 API，若未配置或失败且开启本地 API 则自动回退 Zotero 桌面本地端点。 */
export async function searchItems(
  query: string,
  settings: ZoteroSettings,
  opts?: { itemType?: string; limit?: number; fetcher?: ZoteroFetcher }
): Promise<ZoteroSearchResult> {
  const params: Record<string, string | number> = {
    q: query,
    qmode: "everything",
    format: "json",
    limit: Math.min(opts && opts.limit ? opts.limit : PAGE, 100),
    itemType: (opts && opts.itemType) || "-attachment ||note"
  };

  if (opts && opts.fetcher) {
    const res = await opts.fetcher(`${libraryPrefix(settings)}/items`, params, settings);
    if (res.status !== 200 && res.status !== 304) throw new Error(`Zotero API ${res.status}`);
    return buildSearchResult(res, "cloud");
  }

  let cloudErr: Error | null = null;
  if (isCloudConfigured(settings)) {
    try {
      const res = await defaultFetcher(API_BASE, false)(`${libraryPrefix(settings)}/items`, params, settings);
      if (res.status !== 200 && res.status !== 304) throw new Error(`Zotero Cloud API ${res.status}`);
      return buildSearchResult(res, "cloud");
    } catch (e) {
      cloudErr = e as Error;
    }
  }

  if (settings.zoteroUseLocalApi !== false) {
    try {
      const localRes = await defaultFetcher(LOCAL_API_BASE, true)("/users/0/items", params, settings);
      if (localRes.status === 200 || localRes.status === 304) {
        return buildSearchResult(localRes, "local");
      }
    } catch (e) {
      if (cloudErr) throw cloudErr;
      throw new Error(
        `Zotero 本地端口 (127.0.0.1:23119) 与云 API 均不可达：${(e as Error)?.message || "请确认 Zotero 桌面端已打开或配置 API Key"}`
      );
    }
  }

  if (cloudErr) throw cloudErr;
  throw new Error("未配置：请填写 Zotero API Key 与用户 ID，或开启 Zotero 桌面端本地 API");
}

/** 增量同步：通过 ?since=<version> 与 If-Modified-Since-Version 仅拉取变更文献（304 零传输跳过）。 */
export async function syncModifiedItems(
  settings: ZoteroSettings,
  opts: { sinceVersion?: number; limit?: number; fetcher?: ZoteroFetcher } = {}
): Promise<ZoteroSearchResult> {
  const since = Math.max(0, Number(opts.sinceVersion) || 0);
  const params: Record<string, string | number> = {
    format: "json",
    limit: Math.min(opts.limit || 100, 100),
    itemType: "-attachment ||note",
    ...(since > 0 ? { since } : {})
  };
  const extraHeaders: Record<string, string> = since > 0 ? { "If-Modified-Since-Version": String(since) } : {};

  if (opts.fetcher) {
    const res = await opts.fetcher(`${libraryPrefix(settings)}/items`, params, settings, extraHeaders);
    if (res.status !== 200 && res.status !== 304) throw new Error(`Zotero sync ${res.status}`);
    return buildSearchResult(res, "cloud");
  }
  if (isCloudConfigured(settings)) {
    const res = await defaultFetcher(API_BASE, false)(`${libraryPrefix(settings)}/items`, params, settings, extraHeaders);
    if (res.status === 200 || res.status === 304) return buildSearchResult(res, "cloud");
  }
  if (settings.zoteroUseLocalApi !== false) {
    const res = await defaultFetcher(LOCAL_API_BASE, true)("/users/0/items", params, settings, extraHeaders);
    if (res.status === 200 || res.status === 304) return buildSearchResult(res, "local");
  }
  throw new Error("Zotero 增量同步失败：请检查 API 配置或桌面端是否运行");
}

/** 取 BibTeX 导出：遵循官方文档上限（单次最多 50 个 itemKey，超出自动分批合并）。 */
export async function exportBibTeX(
  keys: string[],
  settings: ZoteroSettings,
  opts?: { fetcher?: ZoteroFetcher }
): Promise<string> {
  const cleanKeys = keys.map((k) => String(k || "").trim()).filter(Boolean);
  if (!cleanKeys.length) throw new Error("没有条目");

  const chunks: string[][] = [];
  for (let i = 0; i < cleanKeys.length; i += MAX_ITEM_KEYS_PER_REQ) {
    chunks.push(cleanKeys.slice(i, i + MAX_ITEM_KEYS_PER_REQ));
  }

  const parts: string[] = [];
  for (const batch of chunks) {
    const params = { itemKey: batch.join(","), format: "bibtex" };
    if (opts && opts.fetcher) {
      const res = await opts.fetcher(`${libraryPrefix(settings)}/items`, params, settings);
      if (res.status !== 200) throw new Error(`Zotero export ${res.status}`);
      parts.push(res.text);
      continue;
    }
    if (isCloudConfigured(settings)) {
      const res = await defaultFetcher(API_BASE, false)(`${libraryPrefix(settings)}/items`, params, settings);
      if (res.status === 200) {
        parts.push(res.text);
        continue;
      }
    }
    if (settings.zoteroUseLocalApi !== false) {
      const res = await defaultFetcher(LOCAL_API_BASE, true)("/users/0/items", params, settings);
      if (res.status === 200) {
        parts.push(res.text);
        continue;
      }
    }
    throw new Error("Zotero BibTeX 导出失败：请检查 API 配置或桌面端是否运行");
  }

  return parts.join("\n\n");
}

/** 年份提取：Zotero date 可能是 "2026-05" / "May 2026" / "2026" 等。 */
export function extractYear(date: string | undefined): string {
  const m = String(date || "").match(/(\d{4})/);
  return m ? m[1] : "";
}

/** 生成稳定 citekey（authorYear，如 zhang2026；缺省回退 item.key） */
export function buildCiteKey(item: ZoteroItem): string {
  const c = item.creators && item.creators[0];
  const rawName = (c && (c.lastName || c.name || c.firstName)) || "";
  const slug = rawName
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]/g, "")
    .slice(0, 16);
  const year = extractYear(item.date);
  if (slug && year) return `${slug}${year}`;
  if (slug) return `${slug}_${item.key}`;
  return item.key || "unknown";
}

/** 作者串：首个作者的姓 + et al.（多作者时）。 */
export function firstAuthor(creators: ZoteroCreator[] | undefined): string {
  if (!creators || !creators.length) return "佚名";
  const c = creators[0];
  const name = c.lastName || c.name || `${c.firstName || ""}`.trim() || "佚名";
  return creators.length > 1 ? `${name} et al.` : String(name);
}

/** 行内引用（默认 author-year）：Author et al. (2026) */
export function toCitation(item: ZoteroItem): string {
  const y = extractYear(item.date);
  return `${firstAuthor(item.creators)}${y ? ` (${y})` : ""}`;
}

/** ZotFlow 风格多格式引用生成 */
export function formatCitation(item: ZoteroItem, style: CitationStyle = "author-year"): string {
  const citeKey = buildCiteKey(item);
  switch (style) {
    case "pandoc":
      return `[@${citeKey}]`;
    case "wikilink":
      return `[[@${citeKey}]]`;
    case "footnote":
      return `[^${citeKey}]`;
    case "latex":
      return `\\cite{${citeKey}}`;
    case "author-year":
    default:
      return toCitation(item);
  }
}

/** 生成文献笔记的 Markdown（含 citekey frontmatter + 摘要 + 批注区 + 链接）。 */
export function toNoteMarkdown(item: ZoteroItem): string {
  const y = extractYear(item.date);
  const citekey = buildCiteKey(item);
  const authors = (item.creators || [])
    .map((c) => c.name || [c.lastName, c.firstName].filter(Boolean).join(", "))
    .filter(Boolean)
    .join(" and ");
  const tags = (item.tags || []).map((t) => (t.tag || "").replace(/\s+/g, "-")).filter(Boolean);
  const lines = [
    "---",
    "type: literature",
    `title: "${(item.title || "无标题").replace(/"/g, "'")}"`,
    `citekey: "${citekey}"`,
    `zotero-key: ${item.key}`,
    `authors: "${(authors || "佚名").replace(/"/g, "'")}"`,
    `year: ${y}`,
    ...(item.DOI ? [`doi: ${item.DOI}`] : []),
    ...(item.publicationTitle ? [`journal: "${item.publicationTitle.replace(/"/g, "'")}"`] : []),
    ...(tags.length ? [`tags: [${tags.map((t) => "lit/" + t).join(", ")}]`] : []),
    `created: ${formatDate(new Date(), "YYYY-MM-DD")}`,
    "---",
    "",
    `# ${item.title || "无标题"}`,
    "",
    `> ${toCitation(item)}${item.publicationTitle ? ` · *${item.publicationTitle}*` : ""} · Citekey: \`@${citekey}\``,
    "",
    "## 摘要与核心观点",
    "",
    (item.abstractNote || "（无摘要）") + "",
    "",
    "## 链接与来源",
    "",
    ...(item.url ? [`- [在线原文](${item.url})`] : []),
    ...(item.DOI ? [`- DOI: [${item.DOI}](https://doi.org/${item.DOI})`] : []),
    `- [Zotero 条目](https://www.zotero.org/groups/-/library/items/${item.key})`,
    "",
    "## 批注与阅读笔记",
    ""
  ];
  return lines.join("\n");
}

/** 导入为文献笔记：vault/文献笔记/<key>.md（key 唯一，天然幂等防重）。 */
export async function importItemAsNote(
  app: App,
  item: ZoteroItem,
  folder: string
): Promise<{ file: TFile; created: boolean }> {
  const dir = normalizePath(folder || "vault/文献笔记");
  await ensureVaultFolder(app, dir);
  const path = normalizePath(`${dir}/${item.key}.md`);
  const existing = app.vault.getAbstractFileByPath(path);
  const md = toNoteMarkdown(item);
  if (existing && (existing as TFile).extension === "md") {
    await app.vault.modify(existing as TFile, md);
    new Notice(`文献笔记已更新：${(item.title || "无标题").slice(0, 40)}`);
    return { file: existing as TFile, created: false };
  }
  const file = await app.vault.create(path, md);
  new Notice(`文献笔记已创建：${(item.title || "无标题").slice(0, 40)}`);
  return { file, created: true };
}
