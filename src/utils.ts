"use strict";

/** 日期格式化：支持 YYYY / MM / DD / HH / mm / ss 的极简实现（不引外部库）。 */
export function formatDate(date: Date, fmt: string): string {
  const pad = (n: number, width = 2): string => String(n).padStart(width, "0");
  return fmt
    .replace(/YYYY/g, String(date.getFullYear()))
    .replace(/MM/g, pad(date.getMonth() + 1))
    .replace(/DD/g, pad(date.getDate()))
    .replace(/HH/g, pad(date.getHours()))
    .replace(/mm/g, pad(date.getMinutes()))
    .replace(/ss/g, pad(date.getSeconds()));
}

/** 日期加减天数（返回新 Date，不修改入参；供热力图、模板引擎等模块共用）。 */
export function addDays(base: Date, offsetDays: number): Date {
  const d = new Date(base.getTime());
  d.setDate(d.getDate() + (Number(offsetDays) || 0));
  return d;
}

export function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, "0");
}

/** 统一文件体积格式化（供附件管理、去重弹窗、统计面板共用）。 */
export function fmtSize(bytes: number): string {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** 递归确保 Vault 目录存在（供图片、隐私、Zotero、导出服务共用）。 */
export async function ensureVaultFolder(app: any, folderPath: string): Promise<void> {
  const clean = String(folderPath || "").replace(/^\/+|\/+$/g, "");
  if (!clean) return;
  const parts = clean.split("/").filter(Boolean);
  let cur = "";
  for (const part of parts) {
    cur = cur ? `${cur}/${part}` : part;
    if (!app.vault.getAbstractFileByPath(cur)) {
      try {
        await app.vault.createFolder(cur);
      } catch {
        /* 并发创建时目录已存在则忽略 */
      }
    }
  }
}

const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** 安全键名检查：防止原型污染（Dataview / 设置合并 / JSON 解析共用）。 */
export function isSafeObjectKey(key: string): boolean {
  return Boolean(key) && !UNSAFE_OBJECT_KEYS.has(key);
}

/** 安全 HTTP(S) URL 校验：拒绝 file://、javascript:、data: 等非预期协议。 */
export function assertSafeHttpUrl(rawUrl: string, label = "URL"): string {
  const trimmed = String(rawUrl || "").trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${label} 格式无效：${trimmed}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${label} 仅允许 http:// 或 https:// 协议，已拦截：${parsed.protocol}`);
  }
  return parsed.toString().replace(/\/+$/, "");
}

/** 按时段问候（供工作台 Hero 与状态栏共用）。 */
export function getGreeting(date: Date = new Date()): string {
  const h = date.getHours();
  if (h < 6) return "夜深了，注意休息";
  if (h < 12) return "早上好，开启专注的一天";
  if (h < 18) return "下午好，保持节奏";
  return "晚上好，适合复盘与沉淀";
}

/** 当天零点的时间戳（毫秒），供 vaultStats 判断「今日」。 */
export function startOfTodayMs(): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

/** Fisher-Yates 洗牌，返回新数组（不改变入参）。 */
export function shuffleArray<T>(list: readonly T[]): T[] {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function formatDuration(seconds: number): string {
  const s = Math.max(1, Math.round(seconds));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem ? `${m} 分 ${rem} 秒` : `${m} 分`;
}

/** 设置迁移：修掉历史 data.json 里与当前默认值冲突的旧字段。 */
export interface MigrationLoggable {
  dailyFolder?: string;
  projectFolder?: string;
  tasksPath?: string;
  privacyFolder?: string;
  quizWrongExportPath?: string;
  [key: string]: unknown;
}

export function migrateSettings(settings: MigrationLoggable): MigrationLoggable {
  const s = settings || ({} as MigrationLoggable);
  const log: string[] = [];

  if (s.dailyFolder === "diary" || s.dailyFolder === "") {
    s.dailyFolder = "vault/日记";
    log.push('dailyFolder: "diary" → "vault/日记"');
  }
  if (!s.projectFolder) {
    s.projectFolder = "vault/项目";
    log.push('projectFolder: "" → "vault/项目"');
  }
  if (!s.tasksPath) {
    s.tasksPath = "vault/任务.md";
    log.push('tasksPath → "vault/任务.md"');
  }
  if (!s.privacyFolder) {
    s.privacyFolder = "vault/隐私";
    log.push('privacyFolder → "vault/隐私"');
  }
  if (s.quizWrongExportPath === "notes/错题复盘.md") {
    s.quizWrongExportPath = "notes/bio/生信学习/错题复盘.md";
    log.push("quizWrongExportPath → notes/bio/生信学习/");
  }
  (s as Record<string, unknown>)._migrationLog = log;
  return s;
}

type UnknownRecord = Record<string, unknown>;

/**
 * 深合并默认值：嵌套对象递归合并，标量与数组以 saved 优先（过滤原型污染键）。
 * 与 migrateSettings 配合：先合并默认，再迁移历史值。
 */
export function deepMergeDefaults(defaults: UnknownRecord, saved: UnknownRecord | null | undefined): UnknownRecord {
  if (!saved || typeof saved !== "object") {
    return JSON.parse(JSON.stringify(defaults)) as UnknownRecord;
  }
  const out: UnknownRecord = Array.isArray(defaults) ? (defaults.slice() as unknown as UnknownRecord) : { ...defaults };
  for (const key of Object.keys(saved)) {
    if (!isSafeObjectKey(key)) continue;
    const sv = (saved as UnknownRecord)[key];
    const dv = (defaults as UnknownRecord)[key];
    if (
      dv && typeof dv === "object" && !Array.isArray(dv) &&
      sv && typeof sv === "object" && !Array.isArray(sv)
    ) {
      out[key] = deepMergeDefaults(dv as UnknownRecord, sv as UnknownRecord);
    } else if (sv !== undefined) {
      out[key] = sv;
    }
  }
  return out;
}

/**
 * 快速闪念插入（逐字节复刻 v3.0 行为，勿凭记忆改写）：
 * - 清洗换行、trim
 * - bottom：文末追加（保证一个换行结尾）
 * - top：frontmatter 后插空行 + 新行，原有正文保留
 */
export function insertCaptureLine(existingContent: string, line: string, mode: string = "top"): string {
  const cleanLine = String(line).replace(/\r?\n/g, " ").trim();
  if (!cleanLine) return existingContent;
  const content = existingContent || "";

  if (mode === "bottom") {
    const sep = content.endsWith("\n") || content.length === 0 ? "" : "\n";
    return `${content}${sep}${cleanLine}\n`;
  }

  const fmMatch = content.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  if (fmMatch) {
    const head = fmMatch[0];
    const rest = content.slice(head.length).replace(/^\r?\n+/, "");
    return `${head}\n${cleanLine}\n${rest}`;
  }
  return `${cleanLine}\n${content}`;
}

/** 受控并发执行器：大库文件扫描提速且避免一次性打开过多文件句柄。 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const limit = Math.max(1, Math.min(concurrency || 8, items.length || 1));
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: limit }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

const SENSITIVE_SETTING_KEYS = new Set([
  "aiApiKey",
  "ragApiKey",
  "zoteroApiKey",
  "weatherApiKey",
  "feishuAppSecret",
  "feishuWebhookSecret",
  "feishuWebhookUrl",
  "decisionToken",
  "goDaemonToken"
]);

/** 导出配置前自动脱敏所有密钥与私密令牌，避免跨设备同步或分享时泄露。 */
export function sanitizeSettingsForExport(settings: Record<string, unknown>): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(settings || {})) as Record<string, unknown>;
  for (const key of SENSITIVE_SETTING_KEYS) {
    if (key in copy) copy[key] = "";
  }
  delete copy._migrationLog;
  return copy;
}

export interface SimpleStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** 安全获取浏览器 localStorage（供天气、诗词等轻量快照服务共用）。 */
export function getBrowserStorage(): SimpleStorageLike | null {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** 读取带 JSON 解析保护的本地快照。 */
export function readJsonSnapshot<T>(key: string, storage?: SimpleStorageLike | null): T | null {
  const s = storage !== undefined ? storage : getBrowserStorage();
  if (!s) return null;
  try {
    const raw = s.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

/** 写入本地 JSON 快照（静默忽略配额/隐私模式异常）。 */
export function writeJsonSnapshot(key: string, data: unknown, storage?: SimpleStorageLike | null): void {
  const s = storage !== undefined ? storage : getBrowserStorage();
  if (!s || data === null || data === undefined) return;
  try {
    s.setItem(key, JSON.stringify(data));
  } catch {
    /* ignore storage quota error */
  }
}

/** ES2024 Map.groupBy 封装（在旧运行时自动回退兼容） */
export function groupByMap<T, K>(items: readonly T[], keySelector: (item: T, index: number) => K): Map<K, T[]> {
  if (typeof (Map as any).groupBy === "function") {
    return (Map as any).groupBy(items, keySelector) as Map<K, T[]>;
  }
  const map = new Map<K, T[]>();
  for (let i = 0; i < items.length; i++) {
    const k = keySelector(items[i], i);
    const list = map.get(k);
    if (list) list.push(items[i]);
    else map.set(k, [items[i]]);
  }
  return map;
}

/** ES2024 Promise.withResolvers 封装（在旧运行时自动回退兼容） */
export function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
} {
  if (typeof (Promise as any).withResolvers === "function") {
    return (Promise as any).withResolvers();
  }
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
