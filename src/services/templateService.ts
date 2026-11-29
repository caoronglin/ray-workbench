"use strict";

import { Notice, type App, type TFile } from "obsidian";
import { addDays, formatDate } from "../utils";
import { recordDebug } from "./debugService";

/**
 * 原生 Templater 风格动态模板引擎（参考 SilentVoid13/Templater）：
 *   1. 支持插值语法 `<% tp.date.now("YYYY-MM-DD") %>`、`<% tp.file.title %>`
 *   2. 支持 JS 执行块 `<%* let x = ...; tR += x; %>`（受 allowJs 安全门禁与超时保护控制）
 *   3. 内置冻结的 `tp.date`、`tp.file`、`tp.frontmatter` 只读上下文，防止原型/宿主篡改
 *   4. 支持就地渲染当前笔记中的模板标记
 */

export interface TemplateContextInput {
  file?: {
    title?: string;
    path?: string;
    folder?: string;
    ctime?: number;
    mtime?: number;
  };
  frontmatter?: Record<string, unknown>;
  now?: Date;
  allowJs?: boolean;
  timeoutMs?: number;
}

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const SAFE_EXPR_RE = /^tp\.(?:date\.(?:now|yesterday|tomorrow)\([^)]*\)|file\.(?:title|path\([^)]*\)|folder\([^)]*\)|creation_date\([^)]*\)|last_modified_date\([^)]*\))|frontmatter\.[A-Za-z0-9_$-]+)$/;

export function buildTpObject(ctx: TemplateContextInput = {}) {
  const nowDate = ctx.now instanceof Date ? ctx.now : new Date();
  const fileInfo = ctx.file || {};
  const filePath = String(fileInfo.path || "");
  const title = String(fileInfo.title || (filePath.split("/").pop() || "").replace(/\.md$/i, "") || "Untitled");
  const folder = String(
    fileInfo.folder !== undefined
      ? fileInfo.folder
      : filePath.includes("/")
        ? filePath.slice(0, filePath.lastIndexOf("/"))
        : ""
  );

  return Object.freeze({
    date: Object.freeze({
      now: (fmt = "YYYY-MM-DD", offsetDays = 0) => formatDate(addDays(nowDate, Number(offsetDays) || 0), fmt),
      yesterday: (fmt = "YYYY-MM-DD") => formatDate(addDays(nowDate, -1), fmt),
      tomorrow: (fmt = "YYYY-MM-DD") => formatDate(addDays(nowDate, 1), fmt)
    }),
    file: Object.freeze({
      title,
      path: (relative = false) => (relative ? filePath : filePath),
      folder: (_relative = false) => folder,
      creation_date: (fmt = "YYYY-MM-DD HH:mm") =>
        formatDate(fileInfo.ctime ? new Date(fileInfo.ctime) : nowDate, fmt),
      last_modified_date: (fmt = "YYYY-MM-DD HH:mm") =>
        formatDate(fileInfo.mtime ? new Date(fileInfo.mtime) : nowDate, fmt)
    }),
    frontmatter: Object.freeze({ ...(ctx.frontmatter || {}) })
  });
}

function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`模板执行超时（>${timeoutMs}ms）`)), timeoutMs);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
}

/** 渲染模板字符串：支持 `<% ... %>` 安全插值与受门禁保护的 `<%* ... %>` JS 执行块 */
export async function renderTemplate(templateText: string, ctx: TemplateContextInput = {}): Promise<string> {
  const tp = buildTpObject(ctx);
  const src = String(templateText || "");
  const allowJs = ctx.allowJs === true;
  const timeoutMs = Math.max(200, Math.min(ctx.timeoutMs || 5000, 15000));
  const tagRe = /<%(\*?)\s*([\s\S]*?)\s*%>/g;
  let out = "";
  let lastIdx = 0;

  for (const match of src.matchAll(tagRe)) {
    const idx = match.index ?? 0;
    out += src.slice(lastIdx, idx);
    lastIdx = idx + match[0].length;

    const isExec = match[1] === "*";
    const code = match[2].trim();
    if (isExec) {
      if (!allowJs) {
        recordDebug("warn", "template", "已拦截未授权的 <%* %> JS 模板执行块");
        throw new Error("安全拦截：<%* ... %> JS 模板执行块默认关闭，请先在设置中启用「允许模板 JS 执行」");
      }
      let tR = "";
      const fn = new AsyncFunction("tp", "tR", `"use strict";\n${code}\nreturn tR;`);
      const res = await runWithTimeout(fn(tp, tR), timeoutMs);
      if (res !== undefined && res !== null) out += String(res);
    } else {
      if (!allowJs && !SAFE_EXPR_RE.test(code)) {
        recordDebug("warn", "template", `已拦截非白名单插值表达式：${code.slice(0, 60)}`);
        throw new Error(`安全拦截：表达式 "${code}" 超出只读 tp.* 白名单（如需任意 JS 请先开启允许模板 JS 执行）`);
      }
      const fn = new AsyncFunction("tp", `"use strict"; return (${code});`);
      const val = await runWithTimeout(fn(tp), timeoutMs);
      out += val === undefined || val === null ? "" : String(val);
    }
  }

  out += src.slice(lastIdx);
  return out;
}

/** 渲染当前活动笔记中的所有 `<% ... %>` 动态模板标签 */
export async function renderActiveNoteTemplates(app: App, opts?: { allowJs?: boolean }): Promise<boolean> {
  const file: TFile | null = app.workspace.getActiveFile();
  if (!file || file.extension !== "md") {
    new Notice("请先打开一篇 Markdown 笔记");
    return false;
  }
  const cache = app.metadataCache.getFileCache(file);
  const raw = await app.vault.read(file);
  if (!/<%\*?[\s\S]*?%>/.test(raw)) {
    new Notice("当前笔记未包含 <% ... %> 动态模板标签");
    return false;
  }
  try {
    const rendered = await renderTemplate(raw, {
      file: {
        title: file.basename,
        path: file.path,
        folder: file.parent ? file.parent.path : "",
        ctime: file.stat?.ctime,
        mtime: file.stat?.mtime
      },
      frontmatter: (cache && cache.frontmatter) || {},
      allowJs: Boolean(opts && opts.allowJs)
    });
    await app.vault.process(file, () => rendered);
    new Notice(`已渲染模板变量：${file.basename}`);
    return true;
  } catch (err) {
    new Notice((err as Error)?.message || "模板渲染失败", 7000);
    return false;
  }
}
