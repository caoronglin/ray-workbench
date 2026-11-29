"use strict";

/**
 * 轻量级 Debug 与性能诊断服务（Ring Buffer，最多保留 120 条记录，零外部依赖）：
 *   1. 记录模块耗时（timeAsync）、缓存命中、异常堆栈与关键事件
 *   2. 支持一键导出脱敏后的 Markdown 诊断报告（供排障或提 Issue）
 *   3. 默认静默低开销，开启 settings.debugPerf 后同步输出 console.debug
 */

export type DebugLevel = "info" | "perf" | "warn" | "error";

export interface DebugEntry {
  ts: string;
  level: DebugLevel;
  scope: string;
  message: string;
  durationMs?: number;
  meta?: Record<string, unknown>;
}

const MAX_ENTRIES = 120;
const ringBuffer: DebugEntry[] = [];
let verboseConsole = false;

export function setDebugVerbose(enabled: boolean): void {
  verboseConsole = Boolean(enabled);
}

export function recordDebug(
  level: DebugLevel,
  scope: string,
  message: string,
  extra?: { durationMs?: number; meta?: Record<string, unknown> }
): DebugEntry {
  const entry: DebugEntry = {
    ts: new Date().toISOString(),
    level,
    scope: String(scope || "core"),
    message: String(message || ""),
    ...(extra && extra.durationMs !== undefined ? { durationMs: Number(extra.durationMs.toFixed(2)) } : {}),
    ...(extra && extra.meta ? { meta: extra.meta } : {})
  };
  ringBuffer.push(entry);
  if (ringBuffer.length > MAX_ENTRIES) {
    ringBuffer.splice(0, ringBuffer.length - MAX_ENTRIES);
  }
  if (verboseConsole && typeof console !== "undefined") {
    const fn = level === "error" ? console.error : level === "warn" ? console.warn : console.debug;
    fn(`[owb:${entry.scope}] ${entry.message}`, entry.durationMs !== undefined ? `${entry.durationMs}ms` : "", entry.meta || "");
  }
  return entry;
}

export async function timeAsync<T>(
  scope: string,
  label: string,
  task: () => Promise<T>,
  meta?: Record<string, unknown>
): Promise<T> {
  const t0 = Date.now();
  try {
    const res = await task();
    recordDebug("perf", scope, label, { durationMs: Date.now() - t0, meta });
    return res;
  } catch (err) {
    recordDebug("error", scope, `${label} 失败：${(err as Error)?.message || String(err)}`, {
      durationMs: Date.now() - t0,
      meta
    });
    throw err;
  }
}

export function getDebugEntries(limit = MAX_ENTRIES): DebugEntry[] {
  return ringBuffer.slice(-Math.max(1, limit));
}

export function clearDebugEntries(): void {
  ringBuffer.length = 0;
}

export function formatDebugReport(meta?: { version?: string; activeFeatures?: string[]; cacheStats?: Record<string, unknown> }): string {
  const entries = getDebugEntries(50);
  const lines = [
    "# Obsidian Workbench Debug 诊断报告",
    "",
    `- 生成时间：${new Date().toISOString()}`,
    ...(meta?.version ? [`- 插件版本：${meta.version}`] : []),
    ...(meta?.activeFeatures ? [`- 启用模块数：${meta.activeFeatures.length}`] : []),
    ...(meta?.cacheStats ? [`- 缓存状态：\`${JSON.stringify(meta.cacheStats)}\``] : []),
    `- 最近日志条数：${entries.length} / ${MAX_ENTRIES}`,
    "",
    "## 最近运行日志",
    "",
    "| 时间 | 级别 | 模块 | 耗时(ms) | 信息 |",
    "| --- | --- | --- | --- | --- |"
  ];
  for (const e of entries) {
    const msg = e.message.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
    lines.push(`| ${e.ts.slice(11, 23)} | ${e.level} | ${e.scope} | ${e.durationMs ?? "-"} | ${msg} |`);
  }
  return lines.join("\n") + "\n";
}
