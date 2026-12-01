"use strict";

import type { Plugin, ViewCreator, WorkspaceLeaf } from "obsidian";
import { assertSafeHttpUrl } from "../utils";

/**
 * Core 基础设施：模块级懒加载缓存、声明式视图/命令注册与通用视图激活。
 * 附带 .has() / .get() / .clear() / .loadedKeys() 便于卸载期安全清理与“不用就不启动”测试校验。
 */
export interface LazyRequireFn {
  <T = any>(loader: () => T, key: string): T;
  has(key: string): boolean;
  get<T = any>(key: string): T | undefined;
  clear(): void;
  loadedKeys(): string[];
}

export function createLazyLoader(): LazyRequireFn {
  const cache = new Map<string, any>();
  const fn = function lazyRequire<T = any>(loader: () => T, key: string): T {
    if (cache.has(key)) return cache.get(key) as T;
    const mod = loader();
    cache.set(key, mod);
    return mod;
  } as LazyRequireFn;

  fn.has = (key: string) => cache.has(key);
  fn.get = <T = any>(key: string) => cache.get(key) as T | undefined;
  fn.clear = () => cache.clear();
  fn.loadedKeys = () => Array.from(cache.keys());
  return fn;
}

export function registerLazyViews(
  plugin: Plugin,
  specs: Array<{ type: string; create: ViewCreator }>
): void {
  for (const s of specs) {
    plugin.registerView(s.type, s.create);
  }
}

export interface CommandSpec {
  id: string;
  name: string;
  feature?: string;
  run: () => void | Promise<void>;
}

export function registerCommandSpecs(
  plugin: Plugin & { _guardCommand(featureKey: string, checking: boolean, fn: () => unknown): boolean },
  specs: CommandSpec[]
): void {
  for (const spec of specs) {
    if (spec.feature) {
      plugin.addCommand({
        id: spec.id,
        name: spec.name,
        checkCallback: (checking) => plugin._guardCommand(spec.feature!, checking, () => spec.run())
      });
    } else {
      plugin.addCommand({
        id: spec.id,
        name: spec.name,
        callback: () => spec.run()
      });
    }
  }
}

export async function activateWorkspaceView(
  app: Plugin["app"],
  viewType: string,
  placement: "main" | "right" = "main"
): Promise<WorkspaceLeaf | null> {
  const existing = app.workspace.getLeavesOfType(viewType);
  if (existing.length) {
    app.workspace.revealLeaf(existing[0]);
    return existing[0];
  }
  const leaf = placement === "right" ? app.workspace.getRightLeaf(false) : app.workspace.getLeaf(false);
  if (!leaf) return null;
  await leaf.setViewState({ type: viewType, active: true });
  app.workspace.revealLeaf(leaf);
  return leaf;
}


/**
 * Core 公共安全 HTTP JSON 客户端：
 *   1. 强制校验 http:// / https:// 协议（防 SSRF / 伪协议注入）
 *   2. 优先走 Obsidian requestUrl（自动绕过 CORS），单测环境无缝回退 fetch
 */
export async function requestJson<T = any>(
  url: string,
  opts: {
    method?: "GET" | "POST" | "PUT" | "DELETE";
    headers?: Record<string, string>;
    body?: unknown;
    timeoutMs?: number;
  } = {}
): Promise<{ ok: boolean; status: number; data: T }> {
  const safeUrl = assertSafeHttpUrl(url, "HTTP 请求");
  const method = opts.method || "GET";
  const headers = opts.headers || {};
  const body = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 0;

  const withTimeout = <R>(p: Promise<R>): Promise<R> => {
    if (!timeoutMs) return p;
    return new Promise<R>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`HTTP 请求超时 (${timeoutMs}ms)`)), timeoutMs);
      p.then(
        (v) => { clearTimeout(timer); resolve(v); },
        (e) => { clearTimeout(timer); reject(e); }
      );
    });
  };

  let reqUrlFn: ((req: any) => Promise<any>) | null = null;
  try {
    const obs = require("obsidian");
    if (obs && typeof obs.requestUrl === "function") reqUrlFn = obs.requestUrl;
  } catch {
    reqUrlFn = null;
  }

  if (reqUrlFn) {
    const res = await withTimeout(reqUrlFn({ url: safeUrl, method, headers, body, throw: false }));
    const data = (res.json ?? JSON.parse(res.text || "{}")) as T;
    return { ok: res.status >= 200 && res.status < 300, status: res.status, data };
  }

  const ctrl = timeoutMs && typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetch(safeUrl, { method, headers, body, signal: ctrl ? ctrl.signal : undefined });
    const data = (await res.json()) as T;
    return { ok: res.ok, status: res.status, data };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
