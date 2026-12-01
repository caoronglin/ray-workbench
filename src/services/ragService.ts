"use strict";

import type { App, DataAdapter, TFile } from "obsidian";
import type { PluginSettings } from "../types";

export type RagSettings = Partial<PluginSettings>;

export interface RagChunk {
  path: string;
  heading?: string;
  text: string;
  vec?: number[];
}

export type RagVectorChunk = RagChunk & { vec: number[] };

export interface RagSearchHit {
  chunk: RagChunk;
  index?: number;
  score: number;
  mode?: string;
}

export interface RagIndexData {
  version: number;
  model: string;
  dim: number;
  builtAt: string;
  fileMtimes: Record<string, number>;
  chunks: RagVectorChunk[];
}

interface ParsedSearchQuery {
  phrases: string[];
  excludes: string[];
  exts: string[];
  paths: string[];
  terms: string[];
  cleanQuery: string;
}

interface PostingEntry {
  idx: number;
  wtf: number;
}

interface InvertedIndex {
  N: number;
  postings: Map<string, PostingEntry[]>;
  bodyLens: Float64Array;
  avgLen: number;
}

/**
 * Hybrid AI RAG 搜索服务（SiliconFlow 向量 + Omnisearch 风格加权 BM25 + RRF 融合）：
 *   1. 优先使用 Obsidian requestUrl 绕过 CORS（在测试环境自动回退 fetch）
 *   2. 增量索引：基于 file.stat.mtime 跳过未修改文件
 *   3. Omnisearch 风格检索：支持 "精确短语"、-排除词、.扩展名/path: 过滤，以及文件名(3x)/标题(2x)/正文(1x)加权 BM25
 *   4. 混合检索：向量余弦相似度 Top-K + 加权 BM25 Top-K -> RRF 融合 -> Rerank 精排
 *   5. 离线降级：无 API Key 或无向量索引时，自动降级为纯本地加权 BM25 检索
 */

const INDEX_FILE = ".rag-index.json";
const SKIP_DIR_NAMES = new Set([
  ".obsidian", ".trash", ".trash-1000", "node_modules", "__pycache__",
  "4-存档", "muban", "panel"
]);

function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** 中英文混合分词器：英文/数字按词，中文按单字 + 相邻双字 bigram */
function tokenizeForBm25(text: string): string[] {
  const s = String(text || "").toLowerCase();
  const tokens: string[] = [];
  for (const m of s.matchAll(/[a-z0-9_@.-]+|[\u4e00-\u9fa5]+/g)) {
    const seg = m[0];
    if (/^[\u4e00-\u9fa5]+$/.test(seg)) {
      for (let i = 0; i < seg.length; i++) {
        tokens.push(seg[i]);
        if (i + 1 < seg.length) tokens.push(seg[i] + seg[i + 1]);
      }
    } else if (seg.length >= 1) {
      tokens.push(seg);
    }
  }
  return tokens;
}

/**
 * Omnisearch 风格查询解析器：
 *   - "exact phrase" -> phrases
 *   - -excludeTerm   -> excludes
 *   - .md / ext:pdf  -> exts
 *   - path:notes/    -> paths
 *   - 其余词         -> terms & cleanQuery
 */
function parseSearchQuery(rawQuery: string): ParsedSearchQuery {
  let rest = String(rawQuery || "").trim();
  const phrases: string[] = [];
  const excludes: string[] = [];
  const exts: string[] = [];
  const paths: string[] = [];

  rest = rest.replace(/"([^"]+)"/g, (_, p: string) => {
    const clean = p.trim().toLowerCase();
    if (clean) phrases.push(clean);
    return " ";
  });

  const rawParts = rest.split(/\s+/).filter(Boolean);
  const terms: string[] = [];
  for (const part of rawParts) {
    if (part.startsWith("-") && part.length > 1) {
      excludes.push(part.slice(1).toLowerCase());
    } else if (/^ext:[a-z0-9]+$/i.test(part)) {
      exts.push("." + part.slice(4).toLowerCase());
    } else if (/^\.[a-z0-9]{1,8}$/i.test(part)) {
      exts.push(part.toLowerCase());
    } else if (/^path:.+/i.test(part)) {
      paths.push(part.slice(5).toLowerCase());
    } else {
      terms.push(part);
    }
  }

  return {
    phrases,
    excludes,
    exts,
    paths,
    terms,
    cleanQuery: [...phrases, ...terms].join(" ").trim()
  };
}

const _invertedIndexCache = new WeakMap<RagChunk[], InvertedIndex>();

/** 按 chunks 数组引用懒构建内存倒排索引（文件名 3.0x + 标题 2.0x + 正文 1.0x） */
function getOrBuildInvertedIndex(chunks: RagChunk[]): InvertedIndex {
  let inv = _invertedIndexCache.get(chunks);
  if (inv) return inv;

  const N = chunks.length;
  const postings = new Map<string, PostingEntry[]>();
  const bodyLens = new Float64Array(N);
  let totalLen = 0;

  for (let i = 0; i < N; i++) {
    const c = chunks[i];
    const base = String(c.path || "").split("/").pop()?.replace(/\.[^.]+$/, "") || c.path || "";
    const bt = tokenizeForBm25(c.text);
    const ht = tokenizeForBm25(c.heading || "");
    const pt = tokenizeForBm25(base);

    bodyLens[i] = Math.max(1, bt.length);
    totalLen += bt.length;

    const weighted = new Map<string, number>();
    for (const t of bt) weighted.set(t, (weighted.get(t) || 0) + 1.0);
    for (const t of ht) weighted.set(t, (weighted.get(t) || 0) + 2.0);
    for (const t of pt) weighted.set(t, (weighted.get(t) || 0) + 3.0);

    for (const [term, wtf] of weighted.entries()) {
      let list = postings.get(term);
      if (!list) {
        list = [];
        postings.set(term, list);
      }
      list.push({ idx: i, wtf });
    }
  }

  inv = { N, postings, bodyLens, avgLen: totalLen / Math.max(1, N) };
  _invertedIndexCache.set(chunks, inv);
  return inv;
}

/** 本地 Omnisearch 风格倒排索引加权 BM25 检索（O(posting_len) 加速，k1=1.5, b=0.75） */
function bm25SearchChunks(query: string, chunks: RagChunk[], topK = 30): Array<{ chunk: RagChunk; index: number; score: number }> {
  const parsed = parseSearchQuery(query);
  const effectiveQuery = parsed.cleanQuery || String(query || "").trim();
  const qTokens = tokenizeForBm25(effectiveQuery);
  if ((!qTokens.length && !parsed.phrases.length) || !chunks.length) return [];

  const inv = getOrBuildInvertedIndex(chunks);
  const { N, postings, bodyLens, avgLen } = inv;
  const k1 = 1.5;
  const b = 0.75;

  const scores = new Map<number, number>();
  for (const qt of qTokens) {
    const list = postings.get(qt);
    if (!list || !list.length) continue;
    const nq = list.length;
    const idf = Math.log(1 + (N - nq + 0.5) / (nq + 0.5));
    for (let j = 0; j < nq; j++) {
      const { idx, wtf } = list[j];
      const delta = idf * ((wtf * (k1 + 1)) / (wtf + k1 * (1 - b + (b * bodyLens[idx]) / Math.max(1, avgLen))));
      scores.set(idx, (scores.get(idx) || 0) + delta);
    }
  }

  const scored: Array<{ chunk: RagChunk; index: number; score: number }> = [];
  for (const [idx, baseScore] of scores.entries()) {
    const c = chunks[idx];
    const pathLower = String(c.path || "").toLowerCase();
    if (parsed.exts.length && !parsed.exts.some((ext) => pathLower.endsWith(ext))) continue;
    if (parsed.paths.length && !parsed.paths.some((p) => pathLower.includes(p))) continue;

    let fullLower: string | null = null;
    if (parsed.excludes.length || parsed.phrases.length) {
      fullLower = `${pathLower}\n${String(c.heading || "").toLowerCase()}\n${String(c.text || "").toLowerCase()}`;
    }
    if (parsed.excludes.length && fullLower !== null && parsed.excludes.some((ex) => fullLower!.includes(ex))) continue;

    let score = baseScore;
    if (parsed.phrases.length && fullLower !== null) {
      let ok = true;
      for (const phrase of parsed.phrases) {
        if (fullLower.includes(phrase)) score += 3.0;
        else { ok = false; break; }
      }
      if (!ok) continue;
    }

    if (score > 0) scored.push({ chunk: c, index: idx, score });
  }

  scored.sort((a, b2) => b2.score - a.score);
  return scored.slice(0, topK);
}

/** 将检索命中的证据块组装为带 [[笔记#标题]] 溯源编号的问答上下文 */
function buildCitationContext(query: string, hits: RagSearchHit[]) {
  const citations = (hits || []).map((h, i) => {
    const base = String(h.chunk.path || "").replace(/\.md$/i, "");
    const wiki = h.chunk.heading ? `[[${base}#${h.chunk.heading}]]` : `[[${base}]]`;
    return { index: i + 1, wiki, path: h.chunk.path, heading: h.chunk.heading || "", snippet: String(h.chunk.text || "").slice(0, 420) };
  });
  const contextText = citations.map((c) => `[${c.index}] ${c.wiki}\n${c.snippet}`).join("\n\n");
  return {
    citations,
    messages: [
      {
        role: "system",
        content: "你是个人知识库问答助手。请严格基于给定证据块回答问题，并在结论后使用对应编号与双链（如 [1] [[笔记]]）标明出处；若证据不足请如实说明。"
      },
      {
        role: "user",
        content: `问题：${query}\n\n知识库证据：\n${contextText}`
      }
    ]
  };
}

/** RRF（Reciprocal Rank Fusion）倒数排名融合 */
function reciprocalRankFusion(rankedLists: RagSearchHit[][], k = 60): RagSearchHit[] {
  const scores = new Map<string, number>();
  const itemByKey = new Map<string, RagChunk>();
  for (const list of rankedLists) {
    list.forEach((item, rank) => {
      const key = `${item.chunk.path}::${item.chunk.heading || ""}::${item.chunk.text.slice(0, 60)}`;
      itemByKey.set(key, item.chunk);
      scores.set(key, (scores.get(key) || 0) + 1 / (k + rank + 1));
    });
  }
  return [...scores.entries()]
    .map(([key, rrfScore]) => ({ chunk: itemByKey.get(key)!, score: rrfScore }))
    .sort((a, b) => b.score - a.score);
}

/** 统一 POST JSON：优先 Obsidian requestUrl（绕 CORS），测试环境回退 fetch */
async function postJson(url: string, headers: Record<string, string>, bodyObj: unknown): Promise<{ ok: boolean; status: number; data: any }> {
  const body = JSON.stringify(bodyObj);
  let reqUrlFn: ((req: { url: string; method: string; headers: Record<string, string>; body: string; throw: boolean }) => Promise<{ status: number; json?: any; text?: string }>) | null = null;
  try {
    const obs = require("obsidian");
    if (obs && typeof obs.requestUrl === "function") reqUrlFn = obs.requestUrl;
  } catch {
    reqUrlFn = null;
  }
  if (reqUrlFn) {
    const res = await reqUrlFn({ url, method: "POST", headers, body, throw: false });
    const data = res.json ?? JSON.parse(res.text || "{}");
    return { ok: res.status >= 200 && res.status < 300, status: res.status, data };
  }
  const res = await fetch(url, { method: "POST", headers, body });
  const data = await res.json();
  return { ok: res.ok, status: res.status, data };
}

class RagService {
  getSettings: () => RagSettings;
  adapter: DataAdapter;
  configDir: string;
  index: RagIndexData | null;
  _workerChunksRef: RagChunk[] | null;

  constructor(getSettings: () => RagSettings, adapter: DataAdapter, configDir?: string) {
    this.getSettings = getSettings;
    this.adapter = adapter;
    this.configDir = configDir || ".obsidian";
    this.index = null;
    this._workerChunksRef = null;
  }

  base(): string {
    const s = this.getSettings();
    const raw = String(s.ragBaseUrl || "https://api.siliconflow.cn").trim();
    if (!/^https?:\/\//i.test(raw)) throw new Error("RAG Base URL 仅允许 http:// 或 https:// 协议");
    return raw.replace(/\/+$/, "");
  }

  authHeaders(): Record<string, string> {
    const key = String(this.getSettings().ragApiKey || "").trim();
    if (!key) throw new Error("请先在插件设置中填写 SiliconFlow API Key");
    return { Authorization: "Bearer " + key, "Content-Type": "application/json" };
  }

  async embed(texts: string[]): Promise<number[][]> {
    const s = this.getSettings();
    const res = await postJson(this.base() + "/v1/embeddings", this.authHeaders(), {
      model: s.ragEmbedModel || "BAAI/bge-m3",
      input: texts
    });
    if (!res.ok) {
      throw new Error("embeddings 失败：" + ((res.data && (res.data.message || res.data.error)) || res.status));
    }
    const rows = ((res.data.data || []) as Array<{ index: number; embedding: number[] }>).slice().sort((a, b) => a.index - b.index);
    return rows.map((r) => r.embedding);
  }

  async rerank(query: string, documents: string[]): Promise<Array<{ index: number; score: number }>> {
    const s = this.getSettings();
    const res = await postJson(this.base() + "/v1/rerank", this.authHeaders(), {
      model: s.ragRerankModel || "BAAI/bge-reranker-v2-m3",
      query,
      documents,
      top_n: documents.length,
      return_documents: false
    });
    if (!res.ok) {
      throw new Error("rerank 失败：" + ((res.data && (res.data.message || res.data.error)) || res.status));
    }
    return ((res.data.results || []) as Array<{ index: number; relevance_score: number }>).map((r) => ({ index: r.index, score: r.relevance_score }));
  }

  chunkText(text: string, maxChars?: number): Array<{ heading: string; text: string }> {
    const limit = maxChars || 600;
    const lines = text.split("\n");
    const chunks: Array<{ heading: string; text: string }> = [];
    let heading = "";
    let buf: string[] = [];

    const flush = () => {
      const joined = buf.join("\n").trim();
      if (joined.length >= 12) chunks.push({ heading, text: joined });
      buf = [];
    };

    let inFence = false;
    for (const line of lines) {
      if (line.trim().startsWith("```")) inFence = !inFence;
      const stripped = line.trim();
      if (!inFence && /^#{1,4}\s+/.test(line)) {
        flush();
        heading = stripped.replace(/^#{1,4}\s+/, "");
        buf.push(line);
        continue;
      }
      buf.push(line);
      if (buf.join("\n").length >= limit) flush();
    }
    flush();
    return chunks;
  }

  scanRoots(_app: App, settings: RagSettings): string[] {
    const raw = String(settings.ragFolders || "notes,vault,wiki,_posts");
    return raw.split(",").map((x) => x.trim()).filter(Boolean);
  }

  shouldIndex(path: string, roots: string[], privacyFolder: string): boolean {
    if (privacyFolder && (path + "/").startsWith(privacyFolder + "/")) return false;
    if (path.startsWith(this.configDir + "/") || path.startsWith(".obsidian/") || path.startsWith(".trash/")) return false;
    for (const d of SKIP_DIR_NAMES) {
      if (path === d || path.startsWith(d + "/")) return false;
    }
    if (!roots.length) return true;
    return roots.some((r) => path === r || path.startsWith(r + "/"));
  }

  async loadIndex(): Promise<RagIndexData | null> {
    if (this.index) return this.index;
    try {
      const raw = await this.adapter.read(`${this.configDir}/plugins/obsidian-workbench/${INDEX_FILE}`);
      this.index = JSON.parse(raw) as RagIndexData;
    } catch {
      this.index = null;
    }
    return this.index;
  }

  indexStat() {
    const s = this.getSettings();
    if (!this.index) return { built: false, chunks: 0 };
    return {
      built: true,
      chunks: this.index.chunks.length,
      model: this.index.model,
      files: new Set(this.index.chunks.map((c) => c.path)).size,
      stale: this.index.model !== (s.ragEmbedModel || "BAAI/bge-m3")
    };
  }

  async buildIndex(app: App, onProgress?: ((done: number, total: number, msg: string) => void) | null, opts?: { forceFull?: boolean }) {
    const s = this.getSettings();
    if (!String(s.ragApiKey || "").trim()) throw new Error("请先在插件设置中填写 SiliconFlow API Key");
    const embedModel = s.ragEmbedModel || "BAAI/bge-m3";
    const forceFull = Boolean(opts && opts.forceFull);
    const roots = this.scanRoots(app, s);
    const privacyFolder = (s.privacyFolder || "").replace(/^\/+|\/+$/g, "");
    const files = app.vault.getMarkdownFiles().filter((f: TFile) => this.shouldIndex(f.path, roots, privacyFolder));

    const report = (done: number, total: number, msg: string) => {
      if (onProgress) onProgress(done, total, msg);
    };

    const existing = forceFull ? null : await this.loadIndex();
    const canIncremental = Boolean(
      existing &&
      existing.model === embedModel &&
      existing.fileMtimes &&
      Array.isArray(existing.chunks)
    );

    const oldMtimes: Record<string, number> = canIncremental && existing ? existing.fileMtimes : {};
    const oldChunksByPath = new Map<string, RagVectorChunk[]>();
    if (canIncremental && existing) {
      for (const c of existing.chunks) {
        if (!oldChunksByPath.has(c.path)) oldChunksByPath.set(c.path, []);
        oldChunksByPath.get(c.path)!.push(c);
      }
    }

    const retainedVectors: RagVectorChunk[] = [];
    const changedFiles: TFile[] = [];
    const nextMtimes: Record<string, number> = {};
    let skipped = 0;

    for (const file of files) {
      const mtime = (file.stat && file.stat.mtime) || 0;
      nextMtimes[file.path] = mtime;
      if (canIncremental && oldMtimes[file.path] === mtime && oldChunksByPath.has(file.path)) {
        retainedVectors.push(...oldChunksByPath.get(file.path)!);
        skipped += 1;
      } else {
        changedFiles.push(file);
      }
    }

    const removed = canIncremental
      ? Object.keys(oldMtimes).filter((p) => !(p in nextMtimes)).length
      : 0;

    report(0, changedFiles.length, `扫描 ${files.length} 篇：复用 ${skipped} 篇，待更新 ${changedFiles.length} 篇`);

    const chunks: RagChunk[] = [];
    let processed = 0;
    const BATCH = 16;
    for (const file of changedFiles) {
      let content = "";
      try {
        content = await app.vault.cachedRead(file);
      } catch {
        processed += 1;
        continue;
      }
      for (const c of this.chunkText(content, s.ragChunkChars || 600)) {
        chunks.push({ path: file.path, heading: c.heading, text: c.text });
      }
      processed += 1;
      if (processed % 40 === 0) report(processed, changedFiles.length, "已读取 " + processed + "/" + changedFiles.length);
    }

    const newVectors: RagVectorChunk[] = [];
    if (chunks.length) {
      report(0, chunks.length, "开始增量向量化（共 " + chunks.length + " 块）…");
      for (let i = 0; i < chunks.length; i += BATCH) {
        const part = chunks.slice(i, i + BATCH);
        const vecs = await this.embed(part.map((c) => (c.heading ? "【" + c.heading + "】\n" : "") + c.text));
        for (let j = 0; j < part.length; j++) {
          newVectors.push({ path: part[j].path, heading: part[j].heading, text: part[j].text, vec: vecs[j] });
        }
        report(i + part.length, chunks.length, "向量化 " + Math.min(i + part.length, chunks.length) + "/" + chunks.length);
      }
    }

    const allVectors = retainedVectors.concat(newVectors);
    this.index = {
      version: 2,
      model: embedModel,
      dim: allVectors.length ? allVectors[0].vec.length : (existing && existing.dim) || 0,
      builtAt: new Date().toISOString(),
      fileMtimes: nextMtimes,
      chunks: allVectors
    };
    await this.adapter.write(
      `${this.configDir}/plugins/obsidian-workbench/${INDEX_FILE}`,
      JSON.stringify(this.index)
    );
    return {
      ...this.indexStat(),
      updated: changedFiles.length,
      skipped,
      removed
    };
  }

  /**
   * 混合查询：
   *   - 有索引 + 有 Key：向量 Top-K + 加权 BM25 Top-K -> RRF 融合 -> Rerank 精排
   *   - 有索引但无 Key（或离线模式）：纯本地 Omnisearch 风格加权 BM25 检索
   */
  async search(query: string, opts?: { topK?: number; topN?: number; localOnly?: boolean }): Promise<Array<{ chunk: RagChunk; score: number; mode: string }>> {
    const s = this.getSettings();
    const index = await this.loadIndex();
    if (!index || !index.chunks.length) throw new Error("索引为空，请先构建 RAG 索引");

    const topK = (opts && opts.topK) || 30;
    const topN = (opts && opts.topN) || 8;
    const parsed = parseSearchQuery(query);
    let bm25Hits: Array<{ chunk: RagChunk; index: number; score: number }> | null = null;
    const canOffloadWorker =
      typeof Worker !== "undefined" &&
      index.chunks.length >= 200 &&
      !parsed.phrases.length &&
      !parsed.excludes.length &&
      !parsed.exts.length &&
      !parsed.paths.length;
    if (canOffloadWorker) {
      try {
        const wb = require("../core/workerBridge");
        if (this._workerChunksRef !== index.chunks) {
          const ok = await wb.indexChunksInWorker(
            index.chunks.map((c) => ({ path: c.path, heading: c.heading, text: c.text }))
          );
          if (ok) this._workerChunksRef = index.chunks;
        }
        if (this._workerChunksRef === index.chunks) {
          const wHits = await wb.searchInWorker(parsed.cleanQuery || query, topK);
          if (Array.isArray(wHits)) {
            bm25Hits = wHits.map((h: { index: number; chunk: RagChunk; score: number }) => ({
              chunk: index.chunks[h.index] || h.chunk,
              index: h.index,
              score: h.score
            }));
          }
        }
      } catch {
        bm25Hits = null;
      }
    }
    if (!bm25Hits) {
      bm25Hits = bm25SearchChunks(query, index.chunks, topK);
    }

    // 离线 / 无 Key 降级：直接返回加权 BM25 词法结果
    if (!String(s.ragApiKey || "").trim() || (opts && opts.localOnly)) {
      return bm25Hits.slice(0, topN).map((x) => ({
        chunk: x.chunk,
        score: Math.min(1, x.score / Math.max(1, bm25Hits[0]?.score || 1)),
        mode: "bm25"
      }));
    }

    if (index.model !== (s.ragEmbedModel || "BAAI/bge-m3")) {
      throw new Error("索引与当前嵌入模型不一致，请重建索引");
    }

    const embedQuery = parsed.cleanQuery || query;
    const qvec = (await this.embed([embedQuery]))[0];
    const vecHits: RagSearchHit[] = index.chunks
      .filter((c) => {
        const p = String(c.path || "").toLowerCase();
        if (parsed.exts.length && !parsed.exts.some((ext) => p.endsWith(ext))) return false;
        if (parsed.paths.length && !parsed.paths.some((sub) => p.includes(sub))) return false;
        if (parsed.excludes.length && parsed.excludes.some((ex) => `${p}\n${c.text}`.toLowerCase().includes(ex))) return false;
        return true;
      })
      .map((c) => ({ chunk: c, score: cosine(qvec, c.vec || []) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);

    // RRF 融合向量与 BM25
    const fused = reciprocalRankFusion([vecHits, bm25Hits], 60).slice(0, topK);

    let order: Array<{ chunk: RagChunk; score: number; mode: string }>;
    try {
      const rr = await this.rerank(
        embedQuery,
        fused.map((x) => (x.chunk.heading ? "【" + x.chunk.heading + "】" : "") + x.chunk.text.slice(0, 1000))
      );
      order = rr.map((r) => ({ chunk: fused[r.index].chunk, score: r.score, mode: "hybrid+rerank" }));
    } catch {
      order = fused.slice(0, topN).map((x) => ({ chunk: x.chunk, score: x.score, mode: "hybrid-rrf" }));
    }
    return order.slice(0, topN);
  }

  /** RAG 溯源问答：Hybrid 检索证据 + 可选 LLM 合成（无 AI Key 自动降级为结构化证据摘要） */
  async askWithCitations(query: string, opts?: { topN?: number; localOnly?: boolean }) {
    const hits = await this.search(query, { topK: 24, topN: (opts && opts.topN) || 6, localOnly: opts && opts.localOnly });
    const built = buildCitationContext(query, hits);
    const s = this.getSettings();
    if (!hits.length) {
      return { answer: "知识库中未找到与该问题相关的笔记片段。", citations: [], mode: "empty" };
    }
    const aiBase = String(s.aiBaseUrl || "").trim();
    const aiModel = String(s.aiModel || "").trim();
    if (aiBase && aiModel && (s.aiApiKey || aiBase.includes("127.0.0.1") || aiBase.includes("localhost"))) {
      try {
        const { chatCompletion } = require("./aiService");
        const answer = await chatCompletion(built.messages, s, undefined);
        return { answer, citations: built.citations, mode: "rag+llm" };
      } catch {
        /* fallback to structured extractive summary */
      }
    }
    const fallback = built.citations
      .map((c) => `- [${c.index}] ${c.wiki}：${c.snippet.replace(/\r?\n/g, " ").slice(0, 140)}…`)
      .join("\n");
    return { answer: `（离线证据摘录模式）共召回 ${built.citations.length} 条相关来源：\n${fallback}`, citations: built.citations, mode: "extractive" };
  }

  async clearIndex() {
    this.index = null;
    try {
      await this.adapter.remove(`${this.configDir}/plugins/obsidian-workbench/${INDEX_FILE}`);
    } catch {
      /* absent is fine */
    }
    return true;
  }
}

export {
  RagService,
  cosine,
  tokenizeForBm25,
  parseSearchQuery,
  getOrBuildInvertedIndex,
  bm25SearchChunks,
  buildCitationContext,
  reciprocalRankFusion
};
