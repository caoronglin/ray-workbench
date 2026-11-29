"use strict";

/**
 * Web Worker 离屏计算引擎（严格按需懒加载，不用就不启动 Worker 线程）：
 *   - 将大库倒排索引构建与加权 BM25 检索彻底剥离出 Obsidian 主渲染线程，保证编辑与滚动 0 掉帧
 *   - 采用内联 Blob Worker，无需额外打包配置或外部脚本路径
 *   - 在不支持 Web Worker 的 Node 单测环境下自动优雅回退为主线程执行
 */

export interface WorkerChunk {
  path: string;
  heading?: string;
  text: string;
}

export interface WorkerSearchHit {
  chunk: WorkerChunk;
  index: number;
  score: number;
}

const WORKER_SCRIPT = `
let invIndex = null;
let cachedChunks = [];

function tokenize(text) {
  const s = String(text || "").toLowerCase();
  const tokens = [];
  for (const m of s.matchAll(/[a-z0-9_@.-]+|[\\u4e00-\\u9fa5]+/g)) {
    const seg = m[0];
    if (/^[\\u4e00-\\u9fa5]+$/.test(seg)) {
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

function buildIndex(chunks) {
  cachedChunks = chunks || [];
  const N = cachedChunks.length;
  const postings = new Map();
  const bodyLens = new Float64Array(N);
  let totalLen = 0;
  for (let i = 0; i < N; i++) {
    const c = cachedChunks[i];
    const base = String(c.path || "").split("/").pop()?.replace(/\\.[^.]+$/, "") || c.path || "";
    const bt = tokenize(c.text);
    const ht = tokenize(c.heading || "");
    const pt = tokenize(base);
    bodyLens[i] = Math.max(1, bt.length);
    totalLen += bt.length;
    const weighted = new Map();
    for (const t of bt) weighted.set(t, (weighted.get(t) || 0) + 1.0);
    for (const t of ht) weighted.set(t, (weighted.get(t) || 0) + 2.0);
    for (const t of pt) weighted.set(t, (weighted.get(t) || 0) + 3.0);
    for (const [term, wtf] of weighted.entries()) {
      let list = postings.get(term);
      if (!list) { list = []; postings.set(term, list); }
      list.push({ idx: i, wtf });
    }
  }
  invIndex = { N, postings, bodyLens, avgLen: totalLen / Math.max(1, N) };
  return { indexed: N, terms: postings.size };
}

function search(query, topK) {
  if (!invIndex || !invIndex.N) return [];
  const qTokens = tokenize(query);
  if (!qTokens.length) return [];
  const { N, postings, bodyLens, avgLen } = invIndex;
  const k1 = 1.5, b = 0.75;
  const scores = new Map();
  for (const qt of qTokens) {
    const list = postings.get(qt);
    if (!list) continue;
    const nq = list.length;
    const idf = Math.log(1 + (N - nq + 0.5) / (nq + 0.5));
    for (let j = 0; j < nq; j++) {
      const { idx, wtf } = list[j];
      const delta = idf * ((wtf * (k1 + 1)) / (wtf + k1 * (1 - b + (b * bodyLens[idx]) / Math.max(1, avgLen))));
      scores.set(idx, (scores.get(idx) || 0) + delta);
    }
  }
  const hits = [];
  for (const [idx, score] of scores.entries()) {
    if (score > 0) hits.push({ chunk: cachedChunks[idx], index: idx, score });
  }
  hits.sort((a, b2) => b2.score - a.score);
  return hits.slice(0, topK || 20);
}

self.onmessage = (ev) => {
  const { id, type, payload } = ev.data || {};
  try {
    if (type === "index") {
      self.postMessage({ id, ok: true, data: buildIndex(payload.chunks) });
    } else if (type === "search") {
      self.postMessage({ id, ok: true, data: search(payload.query, payload.topK) });
    } else {
      self.postMessage({ id, ok: false, error: "unknown worker message: " + type });
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
  }
};
`;

let workerInstance: Worker | null = null;
let workerUrl: string | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

function ensureWorker(): Worker | null {
  if (typeof Worker === "undefined" || typeof Blob === "undefined" || typeof URL === "undefined") {
    return null;
  }
  if (workerInstance) return workerInstance;
  const blob = new Blob([WORKER_SCRIPT], { type: "application/javascript" });
  workerUrl = URL.createObjectURL(blob);
  workerInstance = new Worker(workerUrl);
  workerInstance.onmessage = (ev) => {
    const { id, ok, data, error } = ev.data || {};
    const slot = pending.get(id);
    if (!slot) return;
    pending.delete(id);
    if (ok) slot.resolve(data);
    else slot.reject(new Error(error || "Worker error"));
  };
  workerInstance.onerror = (err) => {
    for (const [, slot] of pending) slot.reject(new Error(err.message || "Worker crashed"));
    pending.clear();
    terminateSearchWorker();
  };
  return workerInstance;
}

function callWorker<T>(type: string, payload: unknown, timeoutMs = 15000): Promise<T> {
  const w = ensureWorker();
  if (!w) return Promise.reject(new Error("Web Worker unavailable"));
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Worker ${type} 超时`));
    }, timeoutMs);
    pending.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); }
    });
    w.postMessage({ id, type, payload });
  });
}

/** 在离屏 Web Worker 中构建倒排索引（0 主线程阻塞） */
export async function indexChunksInWorker(chunks: WorkerChunk[]): Promise<{ indexed: number; terms: number } | null> {
  try {
    return await callWorker<{ indexed: number; terms: number }>("index", { chunks });
  } catch {
    return null;
  }
}

/** 在离屏 Web Worker 中执行加权 BM25 检索 */
export async function searchInWorker(query: string, topK = 20): Promise<WorkerSearchHit[] | null> {
  try {
    return await callWorker<WorkerSearchHit[]>("search", { query, topK });
  } catch {
    return null;
  }
}

/** 卸载插件或释放内存时终止 Worker 线程并回收 Blob URL */
export function terminateSearchWorker(): void {
  if (workerInstance) {
    workerInstance.terminate();
    workerInstance = null;
  }
  if (workerUrl && typeof URL !== "undefined") {
    URL.revokeObjectURL(workerUrl);
    workerUrl = null;
  }
  pending.clear();
}
