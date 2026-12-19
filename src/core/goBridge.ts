"use strict";

import type { App } from "obsidian";
import { requestJson } from "./registry";
import { getRuntimeCapabilities } from "./platform";
import { timeAsync } from "../services/debugService";

/**
 * 统一前后端通信与 Go 内核桥接层（v4.3.0）：
 *   1. 严格按需懒加载：未调用前零 WASM 初始化、零网络探测
 *   2. 三级自动降级门面 `callGoMethod`：Go WASM -> Go Daemon (X-OWB-Token + X-Request-Id) -> 原生 TS 回退
 *   3. 断路器（Circuit Breaker，30s 冷却）：Daemon 不可达时避免重复超时拖慢 UI
 *   4. In-Flight 请求去重：相同并发请求共享同一个 Promise，消除重复计算
 *   5. SSE 实时进度订阅 `subscribeGoEvents`：接收大库去重/体检/索引的实时进度推送
 */

export type GoEngineMode = "auto" | "wasm" | "daemon" | "ts-fallback";

export interface GoBridgeSettings {
  goEngineMode?: GoEngineMode;
  goDaemonUrl?: string;
  goDaemonToken?: string;
}

export interface GoEnvelope<T = any> {
  ok: boolean;
  reqId?: string;
  engine: "go-wasm" | "go-daemon" | "ts-fallback";
  durationMs?: number;
  data?: T;
  error?: { code: string; message: string } | null;
}

export interface GoWasmApi {
  version: string;
  bm25Search(query: string, chunksJSON: string, topK: number): string;
  runDql(source: string, recordsJSON: string): string;
  lintMarkdown(content: string): string;
  formatMarkdown(content: string): string;
  zoteroFormatCitation(itemJSON: string, style: string): string;
  sm2Next(stateJSON: string, grade: number): string;
  validateFormulas(content: string): string;
  latexToTypst(tex: string): string;
  quartoRenderHTML(markdown: string, optsJSON: string): string;
  renderTemplate(templateText: string, ctxJSON: string): string;
  feishuSignWebhook(tsSec: number, secret: string): string;
  buildWeeklyReview(notesJSON: string, sessions: number, minutes: number): string;
  auditAttachments(pathsJSON: string, bodiesJSON: string): string;
  planOrganizeAttachments(pathsJSON: string, targetDir?: string): string;
  findConvertPairs(pathsJSON: string): string;
  convertImageBase64(b64: string, optsJSON: string): string;
  buildKnowledgeGraph(notesJSON: string, maxEdges?: number): string;
  runVaultDoctor(notesJSON: string): string;
  buildDailyNote(folder?: string, offsetDays?: number): string;
  renderYearGoal(year?: number): string;
  togglePrivacyRule(gitignore: string, folder: string, hide: boolean): string;
  getEmbeddedAsset(name: string): string;
  getMemStats(): string;
  releaseMemory(): string;
}

let wasmInitPromise: Promise<GoWasmApi | null> | null = null;
let daemonCircuitOpenUntil = 0;
const DAEMON_COOLDOWN_MS = 30_000;
const inFlightRequests = new Map<string, Promise<any>>();

function nextReqId(): string {
  return `owb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** 重置断路器（例如用户在设置页更新了 goDaemonUrl / Token 后调用） */
export function resetGoBridgeCircuit(): void {
  daemonCircuitOpenUntil = 0;
}

/** 按需懒加载插件目录下的 workbench.wasm + wasm_exec.js */
export async function loadGoWasm(app: App, pluginId = "obsidian-workbench"): Promise<GoWasmApi | null> {
  const g = globalThis as any;
  if (g.owbGo) return g.owbGo as GoWasmApi;
  if (wasmInitPromise) return wasmInitPromise;

  wasmInitPromise = (async () => {
    try {
      const adapter = app?.vault?.adapter as any;
      if (!adapter || typeof adapter.read !== "function" || typeof adapter.readBinary !== "function") {
        return null;
      }
      const dir = `${(app.vault as any).configDir || ".obsidian"}/plugins/${pluginId}`;
      const execPath = `${dir}/wasm_exec.js`;
      const wasmPath = `${dir}/workbench.wasm`;
      if (typeof adapter.exists === "function") {
        if (!(await adapter.exists(execPath)) || !(await adapter.exists(wasmPath))) {
          return null;
        }
      }
      const execCode = await adapter.read(execPath);
      if (typeof g.Go !== "function") {
        Function(execCode)();
      }
      const wasmBytes = await adapter.readBinary(wasmPath);
      const go = new g.Go();
      const { instance } = await WebAssembly.instantiate(wasmBytes, go.importObject);
      go.run(instance);
      return (g.owbGo as GoWasmApi) || null;
    } catch {
      return null;
    }
  })();
  return wasmInitPromise;
}

/** 探测原生多核 Go 守护进程（带 30s 断路器保护） */
export async function pingGoDaemon(
  settings: GoBridgeSettings,
  force = false
): Promise<{ ok: boolean; url: string; data?: any }> {
  const base = String(settings.goDaemonUrl || "http://127.0.0.1:27124").replace(/\/+$/, "");
  if (!force && Date.now() < daemonCircuitOpenUntil) {
    return { ok: false, url: base };
  }
  try {
    const res = await requestJson(`${base}/health`, {
      method: "GET",
      headers: { "X-Request-Id": nextReqId() },
      timeoutMs: 1200
    });
    if (res.ok) {
      daemonCircuitOpenUntil = 0;
      return { ok: true, url: base, data: res.data };
    }
  } catch {
    /* open circuit */
  }
  daemonCircuitOpenUntil = Date.now() + DAEMON_COOLDOWN_MS;
  return { ok: false, url: base };
}

/** 根据设置解析当前可用的 Go 内核状态 */
export async function resolveGoEngine(
  app: App,
  settings: GoBridgeSettings,
  pluginId = "obsidian-workbench"
): Promise<{ mode: "wasm"; api: GoWasmApi } | { mode: "daemon"; url: string } | null> {
  const mode = settings.goEngineMode || "auto";
  if (mode === "ts-fallback") return null;

  if (mode === "auto" || mode === "wasm") {
    const api = await loadGoWasm(app, pluginId);
    if (api) return { mode: "wasm", api };
    if (mode === "wasm") return null;
  }

  const caps = getRuntimeCapabilities();
  if (!caps.isMobile && (mode === "auto" || mode === "daemon")) {
    const health = await pingGoDaemon(settings);
    if (health.ok) return { mode: "daemon", url: health.url };
  }
  return null;
}

/**
 * 统一前后端 RPC 门面：
 *   - 自动执行 In-Flight 并发去重
 *   - 按 WASM -> Daemon (含 X-OWB-Token & X-Request-Id) -> TS Fallback 三级降级
 *   - 自动写入 Debug 耗时监控
 */
export async function callGoMethod<T>(opts: {
  app: App;
  settings: GoBridgeSettings;
  dedupeKey?: string;
  daemonPath?: string;
  daemonBody?: unknown;
  wasmCall?: (api: GoWasmApi) => T;
  fallback: () => Promise<T> | T;
}): Promise<GoEnvelope<T>> {
  const run = async (): Promise<GoEnvelope<T>> => {
    const reqId = nextReqId();
    const t0 = Date.now();
    return timeAsync("goBridge", opts.daemonPath || "wasm-rpc", async () => {
      const engine = await resolveGoEngine(opts.app, opts.settings);
      if (engine && engine.mode === "wasm" && opts.wasmCall) {
        const data = opts.wasmCall(engine.api);
        return { ok: true, reqId, engine: "go-wasm", durationMs: Date.now() - t0, data };
      }
      if (engine && engine.mode === "daemon" && opts.daemonPath) {
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          "X-Request-Id": reqId
        };
        if (opts.settings.goDaemonToken) {
          headers["X-OWB-Token"] = String(opts.settings.goDaemonToken).trim();
        }
        try {
          const res = await requestJson<GoEnvelope<T>>(`${engine.url}${opts.daemonPath}`, {
            method: opts.daemonBody !== undefined ? "POST" : "GET",
            headers,
            body: opts.daemonBody
          });
          if (res.ok && res.data) {
            return {
              ok: true,
              reqId,
              engine: "go-daemon",
              durationMs: Date.now() - t0,
              data: (res.data.data !== undefined ? res.data.data : res.data) as T
            };
          }
        } catch {
          daemonCircuitOpenUntil = Date.now() + DAEMON_COOLDOWN_MS;
        }
      }
      const data = await opts.fallback();
      return { ok: true, reqId, engine: "ts-fallback", durationMs: Date.now() - t0, data };
    });
  };

  if (!opts.dedupeKey) return run();
  const existing = inFlightRequests.get(opts.dedupeKey);
  if (existing) return existing as Promise<GoEnvelope<T>>;

  const p = run().finally(() => inFlightRequests.delete(opts.dedupeKey!));
  inFlightRequests.set(opts.dedupeKey, p);
  return p;
}

/** 订阅 Go Daemon 的 SSE 实时进度事件（返回关闭函数，视图卸载时自动断开） */
export function subscribeGoEvents(
  settings: GoBridgeSettings,
  onEvent: (evt: { type: string; ts: number; payload: unknown }) => void,
  onError?: (err: Event) => void
): () => void {
  if (typeof EventSource === "undefined") return () => {};
  const base = String(settings.goDaemonUrl || "http://127.0.0.1:27124").replace(/\/+$/, "");
  const token = String(settings.goDaemonToken || "").trim();
  const url = token ? `${base}/api/events?token=${encodeURIComponent(token)}` : `${base}/api/events`;
  const es = new EventSource(url);
  es.onmessage = (ev) => {
    try {
      onEvent(JSON.parse(ev.data));
    } catch {
      /* ignore malformed frame */
    }
  };
  if (onError) es.onerror = onError;
  return () => es.close();
}
