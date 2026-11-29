"use strict";

import { Notice } from "obsidian";

/**
 * 代码块执行与预览引擎（参考 twibiral/obsidian-execute-code 核心设计，原生实现）。
 *
 * 支持模式：
 *   1. 专用围栏：```run-js / ```run-python / ```run-sh / ```run-r / ```preview-html
 *   2. 标准围栏增强（设置开启 codeExecStandardBlocks 后）：自动为 ```js / ```javascript / ```python / ```py / ```bash / ```sh / ```r
 *      的预览视图挂载悬浮执行工具栏，同时完整保留 Obsidian 原生语法高亮。
 *
 * 核心特性：
 *   - 魔法变量替换：@vault_path / @note_path / @note_title / @date
 *   - JS 持久会话上下文（按笔记路径隔离，跨代码块共享变量，支持一键重置）
 *   - Python Matplotlib 自动捕获钩子：遇到 plt.show() 时自动转 Base64 PNG 内联渲染图表
 *   - 富媒体输出：文本 / Base64 图片 / 内联 SVG / 执行耗时统计 / 清除与复制输出
 *   - 安全设计：默认关闭，首次/每次执行均需二次确认，子进程带超时（20s）与输出上限（64KB）
 */

export const MAX_OUTPUT = 64 * 1024;

export interface MagicContext {
  vaultPath?: string;
  notePath?: string;
  noteTitle?: string;
}

export interface RunResult {
  ok: boolean;
  output: string;
  images?: string[];
  svgs?: string[];
  durationMs: number;
}

const STANDARD_LANG_MAP: Record<string, "js" | "python" | "shell" | "r"> = {
  js: "js",
  javascript: "js",
  "run-js": "js",
  py: "python",
  python: "python",
  "run-python": "python",
  sh: "shell",
  bash: "shell",
  shell: "shell",
  zsh: "shell",
  "run-sh": "shell",
  r: "r",
  "run-r": "r"
};

/** 按笔记路径维护 JS 持久会话变量池 */
const jsSessions = new Map<string, Record<string, unknown>>();
const trustedNotes = new Set<string>();
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

export function resetNoteSession(notePath: string): void {
  jsSessions.delete(notePath || "__global__");
}

export function loadTrustedNotes(list?: string[]): void {
  trustedNotes.clear();
  if (Array.isArray(list)) {
    for (const p of list) {
      if (typeof p === "string" && p.trim()) trustedNotes.add(p.trim());
    }
  }
}

export function exportTrustedNotes(): string[] {
  return [...trustedNotes];
}

export function clearAllCodeSessions(keepTrusted = false): void {
  jsSessions.clear();
  if (!keepTrusted) trustedNotes.clear();
}

/** 清理 SVG 中的 script、事件处理器与 javascript: URI，防止内联 SVG XSS */
export function sanitizeSvgText(svgText: string): string {
  return String(svgText || "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(?:xlink:)?href\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, "");
}

function appendSafeSvg(parent: HTMLElement, svgText: string): void {
  const safe = sanitizeSvgText(svgText);
  try {
    const doc = new DOMParser().parseFromString(safe, "image/svg+xml");
    const svgEl = doc.documentElement;
    if (svgEl && svgEl.nodeName.toLowerCase() === "svg") {
      parent.appendChild(document.importNode(svgEl, true));
      return;
    }
  } catch {
    /* fallback to text */
  }
  parent.createEl("pre", { text: safe });
}

function getNodeRequire(): NodeRequire | null {
  if (typeof window !== "undefined" && typeof (window as any).require === "function") {
    return (window as any).require;
  }
  if (typeof require === "function") return require;
  return null;
}

/** 替换魔法变量 */
export function expandMagicVariables(code: string, ctx: MagicContext = {}): string {
  const today = new Date().toISOString().slice(0, 10);
  const esc = (v: string) => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return String(code || "")
    .replace(/@vault_path/g, esc(ctx.vaultPath || ""))
    .replace(/@note_path/g, esc(ctx.notePath || ""))
    .replace(/@note_title/g, esc(ctx.noteTitle || ""))
    .replace(/@date/g, today);
}

/** 提取输出中的内联 Base64 图片和 SVG */
function extractRichMedia(rawText: string): { text: string; images: string[]; svgs: string[] } {
  const images: string[] = [];
  const svgs: string[] = [];
  const lines: string[] = [];

  let text = rawText.replace(/<svg[\s\S]*?<\/svg>/gi, (m) => {
    svgs.push(m);
    return "";
  });

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("data:image/") && trimmed.includes(";base64,")) {
      images.push(trimmed);
    } else if (trimmed.startsWith("__OWB_IMG__:")) {
      images.push(trimmed.slice("__OWB_IMG__:".length));
    } else {
      lines.push(line);
    }
  }

  return {
    text: lines.join("\n").trim(),
    images,
    svgs
  };
}

/** 执行 JS（支持持久会话上下文与 console 捕获） */
export async function runJs(
  code: string,
  opts: { sessionKey?: string; persistent?: boolean; magic?: MagicContext } = {}
): Promise<RunResult> {
  const t0 = Date.now();
  const expanded = expandMagicVariables(code, opts.magic);
  const logs: string[] = [];
  const capture = () => (...args: unknown[]) => {
    logs.push(
      args
        .map((a) => {
          if (typeof a === "string") return a;
          try {
            return JSON.stringify(a, null, 2);
          } catch {
            return String(a);
          }
        })
        .join(" ")
    );
  };
  const sandboxConsole = {
    log: capture(),
    info: capture(),
    warn: capture(),
    error: capture(),
    debug: capture()
  };

  const key = opts.sessionKey || "__global__";
  let sessionObj: Record<string, unknown> = {};
  if (opts.persistent !== false) {
    if (!jsSessions.has(key)) jsSessions.set(key, {});
    sessionObj = jsSessions.get(key)!;
  }

  try {
    const fn = new AsyncFunction(
      "console",
      "session",
      `with (session) {\n${expanded}\n}\n`
    );
    const ret = await fn(sandboxConsole, sessionObj);
    if (ret !== undefined) {
      logs.push("=> " + (typeof ret === "string" ? ret : JSON.stringify(ret)));
    }
    const media = extractRichMedia(logs.join("\n"));
    return {
      ok: true,
      output: media.text || (media.images.length || media.svgs.length ? "" : "(无输出)"),
      images: media.images,
      svgs: media.svgs,
      durationMs: Date.now() - t0
    };
  } catch (err) {
    const rawOut = (logs.length ? logs.join("\n") + "\n" : "") + "❌ " + ((err as Error)?.message || String(err));
    return {
      ok: false,
      output: rawOut,
      durationMs: Date.now() - t0
    };
  }
}

/** 为 Python 注入 matplotlib 无头导出钩子，把 plt.show() 转为内联 Base64 PNG */
function wrapPythonPlotHook(code: string): string {
  if (!/matplotlib|pyplot|\bplt\./.test(code)) return code;
  const prelude = [
    "import io as _owb_io, base64 as _owb_b64",
    "try:",
    "    import matplotlib as _owb_mpl",
    "    _owb_mpl.use('Agg')",
    "    import matplotlib.pyplot as _owb_plt",
    "    def _owb_show(*args, **kwargs):",
    "        for _num in _owb_plt.get_fignums():",
    "            _fig = _owb_plt.figure(_num)",
    "            _buf = _owb_io.BytesIO()",
    "            _fig.savefig(_buf, format='png', bbox_inches='tight', dpi=140)",
    "            _buf.seek(0)",
    "            print('__OWB_IMG__:data:image/png;base64,' + _owb_b64.b64encode(_buf.read()).decode('ascii'))",
    "        _owb_plt.close('all')",
    "    _owb_plt.show = _owb_show",
    "except Exception:",
    "    pass",
    ""
  ].join("\n");
  return prelude + code;
}

/** 执行子进程（Python / Shell / R） */
export async function runProcess(
  kind: "python" | "shell" | "r",
  code: string,
  opts: {
    cwd?: string;
    timeoutMs?: number;
    pythonPath?: string;
    shellPath?: string;
    magic?: MagicContext;
  } = {}
): Promise<RunResult> {
  const t0 = Date.now();
  const nodeRequire = getNodeRequire();
  if (!nodeRequire) {
    return { ok: false, output: "当前环境没有 Node require，无法执行子进程", durationMs: 0 };
  }
  const cp = nodeRequire("child_process") as typeof import("child_process");
  let expanded = expandMagicVariables(code, opts.magic);

  let bin = opts.shellPath || "/bin/bash";
  let args = ["-lc", expanded];
  if (kind === "python") {
    bin = opts.pythonPath || "python3";
    expanded = wrapPythonPlotHook(expanded);
    args = ["-c", expanded];
  } else if (kind === "r") {
    bin = "Rscript";
    args = ["-e", expanded];
  }

  return new Promise((resolve) => {
    let done = false;
    const child = cp.execFile(
      bin,
      args,
      {
        cwd: opts.cwd || undefined,
        timeout: opts.timeoutMs || 20000,
        maxBuffer: MAX_OUTPUT * 2,
        env: { ...process.env, PYTHONIOENCODING: "utf-8" }
      },
      (err, stdout, stderr) => {
        if (done) return;
        done = true;
        const durationMs = Date.now() - t0;
        const combined = [stdout, stderr].filter(Boolean).join("\n").slice(0, MAX_OUTPUT * 2);
        const media = extractRichMedia(combined);
        const textOut = media.text.slice(0, MAX_OUTPUT);
        if (err) {
          const msg = err.killed ? `执行超时（>${(opts.timeoutMs || 20000) / 1000}s）` : err.message;
          resolve({
            ok: false,
            output: (textOut ? textOut + "\n" : "") + "❌ " + msg,
            images: media.images,
            svgs: media.svgs,
            durationMs
          });
        } else {
          resolve({
            ok: true,
            output: textOut || (media.images.length || media.svgs.length ? "" : "(无输出)"),
            images: media.images,
            svgs: media.svgs,
            durationMs
          });
        }
      }
    );
    if (child && child.stdin) child.stdin.end();
  });
}

function renderOutputBox(outEl: HTMLElement, res: RunResult): void {
  outEl.style.display = "";
  outEl.empty();
  const meta = outEl.createDiv({ cls: "owb-run-meta" });
  meta.createSpan({
    cls: res.ok ? "owb-run-status-ok" : "owb-run-status-err",
    text: `${res.ok ? "✅ 成功" : "❌ 失败"} · ${res.durationMs}ms`
  });
  const rightMeta = meta.createDiv({ cls: "owb-run-meta-actions" });
  rightMeta.createSpan({ text: new Date().toLocaleTimeString() });
  const copyOutBtn = rightMeta.createEl("button", { cls: "owb-run-mini", text: "复制输出" });
  copyOutBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(res.output || "");
      new Notice("已复制输出");
    } catch {
      /* ignore */
    }
  });
  const clearBtn = rightMeta.createEl("button", { cls: "owb-run-mini", text: "清除" });
  clearBtn.addEventListener("click", () => {
    outEl.style.display = "none";
    outEl.empty();
  });

  if (res.output) {
    const body = outEl.createEl("pre", { cls: "owb-run-text" });
    body.setText(res.output);
  }
  if (res.images && res.images.length) {
    const mediaBox = outEl.createDiv({ cls: "owb-run-media" });
    for (const src of res.images) {
      const img = mediaBox.createEl("img", { cls: "owb-run-img" });
      img.src = src;
    }
  }
  if (res.svgs && res.svgs.length) {
    const svgBox = outEl.createDiv({ cls: "owb-run-media" });
    for (const svg of res.svgs) {
      const wrap = svgBox.createDiv({ cls: "owb-run-svg" });
      appendSafeSvg(wrap, svg);
    }
  }
}

async function executeCodeBlock(
  langKind: "js" | "python" | "shell" | "r",
  code: string,
  ctx: { app: any; plugin: any; sourcePath?: string }
): Promise<RunResult | null> {
  const s = ctx.plugin.settings || {};
  if (!s.codeExecEnabled) {
    new Notice("代码执行未启用：设置 → 代码块执行 → 允许运行代码块", 7000);
    return null;
  }
  const cwd = ctx.plugin.getVaultBasePath() || "";
  const noteKey = ctx.sourcePath || "__untitled__";
  const ok = trustedNotes.has(noteKey) ? true : await confirmRun(ctx.app, langKind, code, cwd, noteKey);
  if (!ok) return null;

  const magic: MagicContext = {
    vaultPath: cwd,
    notePath: ctx.sourcePath || "",
    noteTitle: ctx.sourcePath ? (ctx.sourcePath.split("/").pop() || "").replace(/\.md$/i, "") : ""
  };

  if (langKind === "js") {
    return await runJs(code, {
      sessionKey: ctx.sourcePath || "__global__",
      persistent: s.codeExecPersistentSession !== false,
      magic
    });
  }
  return runProcess(langKind, code, {
    cwd,
    timeoutMs: (s.codeExecTimeoutSec || 20) * 1000,
    pythonPath: s.pythonPath || "python3",
    magic
  });
}

/** 渲染专用可执行代码块（run-js / run-python / run-sh / run-r） */
export function renderRunnableBlock(
  lang: string,
  code: string,
  container: HTMLElement,
  ctx: { app: any; plugin: any; sourcePath?: string }
): void {
  const kind = STANDARD_LANG_MAP[lang.toLowerCase()] || "shell";
  container.empty();
  container.addClass("owb-run-block");

  const head = container.createDiv({ cls: "owb-run-head" });
  head.createSpan({ cls: "owb-run-lang", text: lang });

  const btnGroup = head.createDiv({ cls: "owb-run-btns" });
  const runBtn = btnGroup.createEl("button", { cls: "owb-run-btn owb-run-primary", text: "▶ 运行" });
  if (kind === "js") {
    btnGroup.createEl("button", { cls: "owb-run-btn", text: "重置会话" }).addEventListener("click", () => {
      resetNoteSession(ctx.sourcePath || "__global__");
      new Notice("已重置当前笔记 JS 执行会话");
    });
  }
  const copyBtn = btnGroup.createEl("button", { cls: "owb-run-btn", text: "复制" });
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(code);
      new Notice("已复制代码");
    } catch (e) {
      new Notice("复制失败：" + (e as Error)?.message);
    }
  });

  const pre = container.createEl("pre", { cls: "owb-run-code" });
  pre.createEl("code", { text: code });

  const out = container.createDiv({ cls: "owb-run-out" });
  out.style.display = "none";

  runBtn.addEventListener("click", async () => {
    runBtn.setText("⏳ 运行中…");
    runBtn.setAttribute("disabled", "disabled");
    try {
      const res = await executeCodeBlock(kind, code, ctx);
      if (res) renderOutputBox(out, res);
    } finally {
      runBtn.setText("▶ 运行");
      runBtn.removeAttribute("disabled");
    }
  });
}

/**
 * 标准代码块增强（MarkdownPostProcessor）：
 * 保留 Obsidian 原生语法高亮，仅在 <pre><code> 外层附加悬浮运行按钮与输出容器。
 */
export function enhanceStandardCodeBlocks(
  el: HTMLElement,
  ctx: { app: any; plugin: any; sourcePath?: string }
): void {
  const s = ctx.plugin.settings || {};
  if (!s.codeExecEnabled || s.codeExecStandardBlocks === false) return;

  const pres = el.querySelectorAll("pre");
  pres.forEach((pre) => {
    if (pre.closest(".owb-run-block") || pre.dataset.owbEnhanced === "1") return;
    const codeEl = pre.querySelector("code");
    if (!codeEl) return;

    const cls = Array.from(codeEl.classList).find((c) => c.startsWith("language-"));
    const lang = cls ? cls.replace("language-", "").toLowerCase() : "";
    const kind = STANDARD_LANG_MAP[lang];
    if (!kind || lang.startsWith("run-")) return;

    pre.dataset.owbEnhanced = "1";
    const wrapper = document.createElement("div");
    wrapper.className = "owb-std-run-wrap";
    pre.parentNode?.insertBefore(wrapper, pre);
    wrapper.appendChild(pre);

    const toolbar = document.createElement("div");
    toolbar.className = "owb-std-run-bar";
    const runBtn = document.createElement("button");
    runBtn.className = "owb-run-btn owb-run-primary";
    runBtn.textContent = `▶ 运行 ${lang}`;
    toolbar.appendChild(runBtn);

    const copyBtn = document.createElement("button");
    copyBtn.className = "owb-run-btn";
    copyBtn.textContent = "📋 复制";
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(codeEl.textContent || "");
        copyBtn.textContent = "✓ 已复制";
        setTimeout(() => { copyBtn.textContent = "📋 复制"; }, 1400);
      } catch {
        new Notice("复制失败");
      }
    });
    toolbar.appendChild(copyBtn);

    const lineCount = (codeEl.textContent || "").split(/\r?\n/).length;
    if (lineCount > 18) {
      let folded = false;
      const foldBtn = document.createElement("button");
      foldBtn.className = "owb-run-btn";
      foldBtn.textContent = `折叠 (${lineCount}行)`;
      foldBtn.addEventListener("click", () => {
        folded = !folded;
        pre.classList.toggle("owb-code-folded", folded);
        foldBtn.textContent = folded ? `展开 (${lineCount}行)` : `折叠 (${lineCount}行)`;
      });
      toolbar.appendChild(foldBtn);
    }
    wrapper.appendChild(toolbar);

    const out = document.createElement("div");
    out.className = "owb-run-out";
    out.style.display = "none";
    wrapper.appendChild(out);

    runBtn.addEventListener("click", async () => {
      const rawCode = codeEl.textContent || "";
      runBtn.textContent = "⏳ 运行中…";
      runBtn.setAttribute("disabled", "disabled");
      try {
        const res = await executeCodeBlock(kind, rawCode, ctx);
        if (res) renderOutputBox(out, res);
      } finally {
        runBtn.textContent = `▶ 运行 ${lang}`;
        runBtn.removeAttribute("disabled");
      }
    });
  });
}

/** 二次确认：展示语言、cwd、代码前 600 字 */
function confirmRun(app: any, lang: string, code: string, cwd: string, noteKey?: string): Promise<boolean> {
  return new Promise((resolve) => {
    const modal = new (require("obsidian").Modal)(app);
    modal.titleEl.setText("确认执行代码");
    const body = modal.contentEl;
    body.createEl("p", {
      text: `语言：${lang}　工作目录：${cwd || "(未知)"}`
    });
    body.createEl("p", {
      cls: "owb-muted",
      text: "代码将在本机执行，可读写文件。只运行你信任的内容。"
    });
    const pre = body.createEl("pre", { cls: "owb-run-code" });
    pre.setText(code.length > 600 ? code.slice(0, 600) + "\n…" : code);
    let trustThisNote = false;
    if (noteKey) {
      const trustRow = body.createDiv({ cls: "owb-pomo-actions" });
      const cb = trustRow.createEl("input", { attr: { type: "checkbox", id: "owb-trust-note" } });
      trustRow.createEl("label", { attr: { for: "owb-trust-note" }, text: "本次会话信任此笔记（后续执行不再重复弹窗）" });
      cb.addEventListener("change", () => { trustThisNote = cb.checked; });
    }
    const foot = body.createDiv({ cls: "owb-run-confirm" });
    let settled = false;
    const finish = (v: boolean) => {
      if (settled) return;
      settled = true;
      modal.close();
      resolve(v);
    };
    foot.createEl("button", { cls: "mod-warning", text: "执行" }).addEventListener("click", () => {
      if (trustThisNote && noteKey) trustedNotes.add(noteKey);
      finish(true);
    });
    foot.createEl("button", { text: "取消" }).addEventListener("click", () => finish(false));
    modal.onClose = () => {
      if (!settled) {
        settled = true;
        resolve(false);
      }
    };
    modal.open();
  });
}

/**
 * 增强版安全 HTML Code Preview：
 *   - 默认采用严格零权限沙箱 sandbox=""（彻底隔离宿主 DOM，杜绝 allow-same-origin 越权）
 *   - 支持桌面 (100%) / 平板 (768px) / 手机 (390px) 视口切换
 *   - 支持源码折叠预览与一键复制
 *   - 可按需切换为仅隔离脚本模式（sandbox="allow-scripts"，绝不与 allow-same-origin 混用）
 */
export function renderHtmlPreview(code: string, container: HTMLElement): void {
  container.empty();
  container.addClass("owb-preview-block");
  const head = container.createDiv({ cls: "owb-run-head owb-preview-head" });
  head.createSpan({ cls: "owb-run-lang", text: "preview-html" });

  const vpGroup = head.createDiv({ cls: "owb-preview-vp" });
  const stage = container.createDiv({ cls: "owb-preview-stage" });
  const frame = stage.createEl("iframe", { cls: "owb-preview-frame" });
  frame.setAttribute("sandbox", "");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.srcdoc = code;

  const viewports: Array<[string, string]> = [
    ["桌面", "100%"],
    ["平板", "768px"],
    ["手机", "390px"]
  ];
  viewports.forEach(([label, width], idx) => {
    const btn = vpGroup.createEl("button", {
      cls: idx === 0 ? "owb-run-btn is-active" : "owb-run-btn",
      text: label
    });
    btn.addEventListener("click", () => {
      vpGroup.querySelectorAll("button").forEach((b) => b.classList.remove("is-active"));
      btn.classList.add("is-active");
      frame.style.maxWidth = width;
    });
  });

  let scriptsOn = false;
  const scriptBtn = head.createEl("button", { cls: "owb-run-btn", text: "脚本: 关" });
  scriptBtn.addEventListener("click", () => {
    scriptsOn = !scriptsOn;
    frame.setAttribute("sandbox", scriptsOn ? "allow-scripts" : "");
    frame.srcdoc = code;
    scriptBtn.setText(scriptsOn ? "脚本: 隔离运行" : "脚本: 关");
  });

  const srcPre = container.createEl("pre", { cls: "owb-run-code owb-preview-src" });
  srcPre.setText(code);
  srcPre.style.display = "none";

  const srcBtn = head.createEl("button", { cls: "owb-run-btn", text: "源码" });
  srcBtn.addEventListener("click", () => {
    const show = srcPre.style.display === "none";
    srcPre.style.display = show ? "block" : "none";
    srcBtn.setText(show ? "隐藏源码" : "源码");
  });

  const copyBtn = head.createEl("button", { cls: "owb-run-btn", text: "📋 复制" });
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(code);
      copyBtn.setText("✓ 已复制");
      setTimeout(() => copyBtn.setText("📋 复制"), 1400);
    } catch {
      new Notice("复制失败");
    }
  });
}


/** 一键顺序运行当前笔记中所有可执行代码块 */
export async function runAllInActiveNote(app: any, plugin: any): Promise<void> {
  const s = plugin.settings || {};
  if (!s.codeExecEnabled) {
    new Notice("代码执行未启用：设置 → 调试与性能 → 允许代码块执行", 7000);
    return;
  }
  const file = app.workspace.getActiveFile();
  if (!file || file.extension !== "md") {
    new Notice("请先打开一篇 Markdown 笔记");
    return;
  }
  const text = await app.vault.read(file);
  const blocks: Array<{ kind: "js" | "python" | "shell" | "r"; code: string }> = [];
  for (const m of text.matchAll(/^```([a-zA-Z0-9_-]+)[^\n]*\r?\n([\s\S]*?)^```/gm)) {
    const lang = m[1].toLowerCase();
    const kind = STANDARD_LANG_MAP[lang];
    if (!kind) continue;
    if (!lang.startsWith("run-") && s.codeExecStandardBlocks === false) continue;
    blocks.push({ kind, code: m[2] });
  }
  if (!blocks.length) {
    new Notice("当前笔记中没有可执行代码块");
    return;
  }
  const cwd = plugin.getVaultBasePath() || "";
  const ok = trustedNotes.has(file.path)
    ? true
    : await confirmRun(app, `批量执行 ${blocks.length} 个代码块`, blocks.map((b, i) => `# [${i + 1}] ${b.kind}\n${b.code}`).join("\n\n"), cwd, file.path);
  if (!ok) return;

  let pass = 0;
  let fail = 0;
  const magic: MagicContext = { vaultPath: cwd, notePath: file.path, noteTitle: file.basename };
  for (const b of blocks) {
    const res = b.kind === "js"
      ? await runJs(b.code, { sessionKey: file.path, persistent: s.codeExecPersistentSession !== false, magic })
      : await runProcess(b.kind, b.code, { cwd, timeoutMs: (s.codeExecTimeoutSec || 20) * 1000, pythonPath: s.pythonPath || "python3", magic });
    if (res.ok) pass++;
    else fail++;
  }
  new Notice(`批量执行完成：成功 ${pass} 块${fail ? `，失败 ${fail} 块` : ""}`, 6000);
}
