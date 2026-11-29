"use strict";

import type { App, TFile } from "obsidian";
import { normalizePath } from "obsidian";
import { buildTypstDocument, compileTypst, detectToolchain } from "./academicService";

const fs = require("fs") as typeof import("fs");
const path = require("path") as typeof import("path");
const { execFile } = require("child_process") as typeof import("child_process");
const { promisify } = require("util") as typeof import("util");
const execFileAsync = promisify(execFile);

/**
 * Quarto 风格原生文档与书本渲染引擎（参考 quarto-dev/quarto-cli 核心设计，零外部 quarto 依赖）。
 *
 * 核心能力：
 *  1. 解析单篇笔记 YAML frontmatter 与书本目录 `_quarto.yml`
 *  2. 原生转换 Quarto Callout (`::: {.callout-*}`) 与 Obsidian Callout (`> [!note]`)
 *  3. 自动章节编号 (`number-sections`) 与嵌套目录生成 (`toc`)
 *  4. 双引擎 PDF 渲染：
 *     - Chromium / Electron printToPDF（无需安装 LaTeX，出版级 CSS @page 排版）
 *     - LaTeX (`xelatex` / `pdflatex`) 编译（输出 .tex + .pdf）
 *  5. 支持单篇笔记导出（PDF / HTML）与多章节书本导出（Book PDF / Book HTML）
 */

export type QuartoTheme = "academic" | "minimal" | "book" | "ieee";
export type QuartoEngine = "auto" | "chromium" | "latex" | "typst";

export interface QuartoMeta {
  title: string;
  subtitle?: string;
  author?: string;
  date?: string;
  abstract?: string;
  toc: boolean;
  numberSections: boolean;
  theme: QuartoTheme;
  papersize: "a4" | "letter";
  chapters?: string[];
}

export interface BookChapter {
  title: string;
  path: string;
  content: string;
  isPreface?: boolean;
}

export interface ExportOptions {
  mode: "note" | "book";
  format: "pdf" | "html" | "typst" | "latex";
  engine?: QuartoEngine;
  theme?: QuartoTheme;
  papersize?: "a4" | "letter";
  toc?: boolean;
  numberSections?: boolean;
  title?: string;
  subtitle?: string;
  author?: string;
  date?: string;
  outputDir?: string;
  latexBinary?: string;
  typstBinary?: string;
  onProgress?: (msg: string) => void;
}

export interface ExportResult {
  ok: boolean;
  outputPath: string;
  intermediatePath?: string;
  engineUsed: string;
  chaptersCount: number;
  warnings: string[];
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/** 轻量 YAML 解析（覆盖 frontmatter 与 _quarto.yml 常用字段） */
export function parseSimpleYaml(yamlText: string): Record<string, any> {
  const result: Record<string, any> = {};
  const lines = String(yamlText || "").split(/\r?\n/);
  let currentSection: string | null = null;
  let currentListKey: string | null = null;

  for (const raw of lines) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const indent = raw.search(/\S/);
    const trimmed = raw.trim();

    // 列表项
    if (trimmed.startsWith("- ") && currentListKey) {
      const val = trimmed.slice(2).trim().replace(/^['"]|['"]$/g, "");
      if (currentSection && typeof result[currentSection] === "object") {
        if (!Array.isArray(result[currentSection][currentListKey])) {
          result[currentSection][currentListKey] = [];
        }
        result[currentSection][currentListKey].push(val);
      } else {
        if (!Array.isArray(result[currentListKey])) result[currentListKey] = [];
        result[currentListKey].push(val);
      }
      continue;
    }

    const colonIdx = trimmed.indexOf(":");
    if (colonIdx < 0) continue;
    const key = trimmed.slice(0, colonIdx).trim();
    const rawVal = trimmed.slice(colonIdx + 1).trim();

    if (indent === 0) {
      currentListKey = null;
      if (!rawVal) {
        currentSection = key;
        result[key] = result[key] || {};
      } else {
        currentSection = null;
        result[key] = parseScalar(rawVal);
      }
    } else if (currentSection) {
      if (!rawVal) {
        currentListKey = key;
        result[currentSection][key] = [];
      } else {
        currentListKey = null;
        result[currentSection][key] = parseScalar(rawVal);
      }
    }
  }
  return result;
}

function parseScalar(val: string): unknown {
  const clean = val.replace(/^['"]|['"]$/g, "");
  if (clean === "true") return true;
  if (clean === "false") return false;
  if (/^\d+(\.\d+)?$/.test(clean)) return Number(clean);
  if (val.startsWith("[") && val.endsWith("]")) {
    return val
      .slice(1, -1)
      .split(",")
      .map((s) => s.trim().replace(/^['"]|['"]$/g, ""))
      .filter(Boolean);
  }
  return clean;
}

export function extractFrontmatter(mdText: string): { meta: Record<string, any>; body: string } {
  const m = String(mdText || "").match(FRONTMATTER_RE);
  if (!m) return { meta: {}, body: mdText || "" };
  return {
    meta: parseSimpleYaml(m[1]),
    body: mdText.slice(m[0].length)
  };
}

function escapeHtml(s: string): string {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function slugify(text: string): string {
  return String(text || "")
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fa5\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-") || "sec";
}

interface TocEntry {
  level: number;
  number: string;
  title: string;
  id: string;
}

const CALLOUT_LABELS: Record<string, { label: string; color: string }> = {
  note: { label: "笔记 / Note", color: "#2563eb" },
  tip: { label: "提示 / Tip", color: "#16a34a" },
  important: { label: "重要 / Important", color: "#9333ea" },
  warning: { label: "警告 / Warning", color: "#d97706" },
  caution: { label: "注意 / Caution", color: "#dc2626" },
  info: { label: "信息 / Info", color: "#0284c7" },
  abstract: { label: "摘要 / Abstract", color: "#0d9488" },
  example: { label: "示例 / Example", color: "#4f46e5" }
};

/**
 * 原生 Markdown → Quarto 出版级 HTML 片段转换器
 * 支持：Quarto Callout (`::: {.callout-note}`)、Obsidian Callout (`> [!note]`)、
 * 代码块、表格、公式、Obsidian `![[img]]`、标题编号与目录收集。
 */
export function markdownToQuartoHtml(
  mdBody: string,
  opts: {
    vaultPath?: string;
    noteDir?: string;
    numberSections?: boolean;
    chapterIndex?: number;
    tocCollector?: TocEntry[];
  } = {}
): string {
  const lines = String(mdBody || "").split(/\r?\n/);
  const out: string[] = [];
  const counters = [0, 0, 0, 0, 0, 0];
  if (opts.chapterIndex != null && opts.chapterIndex > 0) {
    counters[0] = opts.chapterIndex;
  }

  let i = 0;

  const formatInline = (text: string): string => {
    let s = escapeHtml(text);
    // 保护行内公式 $...$
    const mathSlots: string[] = [];
    s = s.replace(/\$([^$\n]+)\$/g, (_, expr) => {
      const idx = mathSlots.length;
      mathSlots.push(`<span class="q-math-inline">\\(${expr}\\)</span>`);
      return `@@MATH_${idx}@@`;
    });
    // 行内代码
    s = s.replace(/`([^`\n]+)`/g, "<code>$1</code>");
    // Obsidian 图片嵌入 ![[file.png|500]]
    s = s.replace(/!\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, size) => {
      const imgSrc = resolveAssetSrc(target.trim(), opts.vaultPath, opts.noteDir);
      const widthAttr = size && /^\d+$/.test(size.trim()) ? ` style="max-width:${size.trim()}px"` : "";
      return `<figure class="q-figure"><img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(target)}"${widthAttr} /><figcaption>${escapeHtml(target.split("/").pop() || "")}</figcaption></figure>`;
    });
    // Obsidian 双链 [[page|alias]]
    s = s.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) => {
      return `<span class="q-wikilink">${alias || target}</span>`;
    });
    // 标准图片 ![alt](url)
    s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, url) => {
      const imgSrc = resolveAssetSrc(url.trim(), opts.vaultPath, opts.noteDir);
      return `<figure class="q-figure"><img src="${escapeHtml(imgSrc)}" alt="${alt}" />${alt ? `<figcaption>${alt}</figcaption>` : ""}</figure>`;
    });
    // 标准链接 [text](url)
    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
    // 粗体与斜体
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    // Quarto 交叉引用 @fig-xxx / @sec-xxx
    s = s.replace(/(^|\s)@((?:fig|tbl|sec|eq)-[\w-]+)/g, '$1<a class="q-xref" href="#$2">@$2</a>');
    // 还原行内公式
    s = s.replace(/@@MATH_(\d+)@@/g, (_, idx) => mathSlots[Number(idx)] || "");
    return s;
  };

  while (i < lines.length) {
    const line = lines[i];

    // 1. 围栏代码块
    const fence = line.match(/^```(\S*)(.*)$/);
    if (fence) {
      const lang = fence[1] || "text";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // 跳过结束 ```
      if (lang === "mermaid") {
        out.push(`<div class="q-mermaid-box"><div class="q-code-lang">Mermaid 图表</div><pre class="q-code"><code>${escapeHtml(codeLines.join("\n"))}</code></pre></div>`);
      } else {
        out.push(`<div class="q-code-wrap"><div class="q-code-lang">${escapeHtml(lang)}</div><pre class="q-code"><code class="language-${escapeHtml(lang)}">${escapeHtml(codeLines.join("\n"))}</code></pre></div>`);
      }
      continue;
    }

    // 2. 块级数学公式 $$...$$
    if (line.trim().startsWith("$$")) {
      const mathLines: string[] = [];
      if (line.trim().length > 2 && line.trim().endsWith("$$")) {
        mathLines.push(line.trim().slice(2, -2));
        i++;
      } else {
        i++;
        while (i < lines.length && !lines[i].trim().endsWith("$$")) {
          mathLines.push(lines[i]);
          i++;
        }
        i++;
      }
      out.push(`<div class="q-math-block">\\[\n${escapeHtml(mathLines.join("\n"))}\n\\]</div>`);
      continue;
    }

    // 3. Quarto Callout: ::: {.callout-note title="..."}
    const qCallout = line.match(/^:::\s*\{\.callout-([a-zA-Z]+)(?:\s+title="([^"]*)")?.*\}\s*$/);
    if (qCallout) {
      const kind = qCallout[1].toLowerCase();
      const customTitle = qCallout[2];
      const inner: string[] = [];
      i++;
      while (i < lines.length && lines[i].trim() !== ":::") {
        inner.push(lines[i]);
        i++;
      }
      i++;
      const meta = CALLOUT_LABELS[kind] || CALLOUT_LABELS.note;
      const bodyHtml = markdownToQuartoHtml(inner.join("\n"), {
        vaultPath: opts.vaultPath,
        noteDir: opts.noteDir,
        numberSections: false
      });
      out.push(
        `<div class="q-callout q-callout-${kind}" style="--q-callout-color:${meta.color}">` +
        `<div class="q-callout-title">${escapeHtml(customTitle || meta.label)}</div>` +
        `<div class="q-callout-body">${bodyHtml}</div></div>`
      );
      continue;
    }

    // 4. Obsidian Callout / 引用块: > [!note] 标题
    if (line.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].startsWith(">")) {
        quoteLines.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      const first = quoteLines[0] || "";
      const obsCallout = first.match(/^\[!([a-zA-Z-]+)\][+-]?\s*(.*)$/);
      if (obsCallout) {
        const kind = obsCallout[1].toLowerCase();
        const meta = CALLOUT_LABELS[kind] || CALLOUT_LABELS.note;
        const title = obsCallout[2].trim() || meta.label;
        const bodyHtml = markdownToQuartoHtml(quoteLines.slice(1).join("\n"), {
          vaultPath: opts.vaultPath,
          noteDir: opts.noteDir,
          numberSections: false
        });
        out.push(
          `<div class="q-callout q-callout-${kind}" style="--q-callout-color:${meta.color}">` +
          `<div class="q-callout-title">${escapeHtml(title)}</div>` +
          `<div class="q-callout-body">${bodyHtml}</div></div>`
        );
      } else {
        const bodyHtml = markdownToQuartoHtml(quoteLines.join("\n"), {
          vaultPath: opts.vaultPath,
          noteDir: opts.noteDir,
          numberSections: false
        });
        out.push(`<blockquote class="q-blockquote">${bodyHtml}</blockquote>`);
      }
      continue;
    }

    // 5. 标题 # ... ######
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      let rawTitle = heading[2].trim();
      let explicitId = "";
      const idMatch = rawTitle.match(/\{#(sec-[\w-]+)\}\s*$/);
      if (idMatch) {
        explicitId = idMatch[1];
        rawTitle = rawTitle.slice(0, idMatch.index).trim();
      }
      let numStr = "";
      if (opts.numberSections) {
        if (opts.chapterIndex != null && level === 1) {
          counters[0] = opts.chapterIndex;
          for (let k = 1; k < 6; k++) counters[k] = 0;
        } else {
          counters[level - 1] += 1;
          for (let k = level; k < 6; k++) counters[k] = 0;
        }
        numStr = counters.slice(0, level).filter((n, idx) => idx === 0 ? n > 0 : true).join(".");
      }
      const id = explicitId || `sec-${slugify(rawTitle)}-${i}`;
      if (opts.tocCollector && level <= 3) {
        opts.tocCollector.push({ level, number: numStr, title: rawTitle, id });
      }
      const numHtml = numStr ? `<span class="q-sec-num">${numStr}</span> ` : "";
      out.push(`<h${level} id="${escapeHtml(id)}">${numHtml}${formatInline(rawTitle)}</h${level}>`);
      i++;
      continue;
    }

    // 6. 水平分割线
    if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(line)) {
      out.push("<hr />");
      i++;
      continue;
    }

    // 7. Markdown 表格
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|/.test(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2; // 跳过表头和分隔行
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      const th = headers.map((h) => `<th>${formatInline(h)}</th>`).join("");
      const trs = rows
        .map((r) => `<tr>${r.map((c) => `<td>${formatInline(c)}</td>`).join("")}</tr>`)
        .join("");
      out.push(`<table class="q-table"><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table>`);
      continue;
    }

    // 8. 列表（无序 / 有序 / 任务）
    if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const isOrdered = /^\s*\d+\.\s+/.test(line);
      const tag = isOrdered ? "ol" : "ul";
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i])) {
        const itemText = lines[i].replace(/^\s*([-*+]|\d+\.)\s+/, "");
        const task = itemText.match(/^\[([ xX])\]\s*(.*)$/);
        if (task) {
          const checked = task[1].toLowerCase() === "x";
          items.push(`<li class="q-task-item"><input type="checkbox" ${checked ? "checked" : ""} disabled /> ${formatInline(task[2])}</li>`);
        } else {
          items.push(`<li>${formatInline(itemText)}</li>`);
        }
        i++;
      }
      out.push(`<${tag} class="q-list">${items.join("")}</${tag}>`);
      continue;
    }

    // 9. 空行
    if (!line.trim()) {
      i++;
      continue;
    }

    // 10. 普通段落
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].startsWith("#") &&
      !lines[i].startsWith("```") &&
      !lines[i].startsWith(">") &&
      !lines[i].startsWith(":::") &&
      !/^\s*([-*+]|\d+\.)\s+/.test(lines[i])
    ) {
      para.push(lines[i].trim());
      i++;
    }
    if (para.length) {
      out.push(`<p>${formatInline(para.join(" "))}</p>`);
    }
  }

  return out.join("\n");
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function resolveAssetSrc(target: string, vaultPath?: string, noteDir?: string): string {
  if (/^(https?:|data:|file:)/i.test(target)) return target;
  if (!vaultPath) return target;
  const decoded = decodeURIComponentSafe(target);
  const candidates = [
    noteDir ? path.resolve(vaultPath, noteDir, decoded) : "",
    path.resolve(vaultPath, decoded),
    path.resolve(vaultPath, "assets", path.basename(decoded))
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return "file://" + c;
  }
  return target;
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** 主题 CSS 工厂（Academic / Minimal / Book） */
function buildQuartoCss(theme: QuartoTheme, papersize: "a4" | "letter"): string {
  const accent = theme === "book" ? "#7c2d12" : theme === "academic" ? "#1d4ed8" : "#111827";
  const fontBody =
    theme === "book"
      ? '"Source Serif 4", "Noto Serif SC", "Songti SC", Georgia, serif'
      : theme === "academic"
        ? '"Inter", "Noto Sans SC", "PingFang SC", sans-serif'
        : '"Inter", "PingFang SC", system-ui, sans-serif';

  return `
@page {
  size: ${papersize};
  margin: 22mm 20mm 22mm 20mm;
  @top-left { content: string(doc-title); font-size: 9pt; color: #6b7280; }
  @bottom-center { content: counter(page) " / " counter(pages); font-size: 9pt; color: #6b7280; }
}
@page :first {
  @top-left { content: none; }
}
* { box-sizing: border-box; }
body {
  font-family: ${fontBody};
  font-size: 10.8pt;
  line-height: 1.72;
  color: #1f2937;
  max-width: 820px;
  margin: 0 auto;
  padding: 28px 24px;
  background: #ffffff;
}
.q-cover {
  padding: 48px 0 36px;
  border-bottom: 2px solid ${accent};
  margin-bottom: 28px;
  string-set: doc-title attr(data-title);
}
.q-book-cover {
  page-break-after: always;
  min-height: 78vh;
  display: flex;
  flex-direction: column;
  justify-content: center;
  border-bottom: none;
  border-left: 6px solid ${accent};
  padding-left: 28px;
}
.q-title { font-size: 26pt; font-weight: 800; color: #0f172a; margin: 0 0 8px; line-height: 1.25; }
.q-subtitle { font-size: 13pt; color: #475569; margin: 0 0 18px; }
.q-meta { font-size: 10pt; color: #64748b; display: flex; gap: 18px; flex-wrap: wrap; }
.q-abstract { margin-top: 18px; padding: 12px 16px; background: #f8fafc; border-left: 3px solid ${accent}; font-size: 10pt; color: #334155; }
.q-toc {
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  padding: 16px 20px;
  margin-bottom: 28px;
  page-break-inside: avoid;
}
.q-toc-title { font-weight: 700; font-size: 11.5pt; margin-bottom: 10px; color: ${accent}; }
.q-toc ul { list-style: none; padding-left: 0; margin: 0; }
.q-toc li { margin: 4px 0; font-size: 10pt; }
.q-toc li.lvl-2 { padding-left: 16px; }
.q-toc li.lvl-3 { padding-left: 32px; color: #475569; }
.q-toc a { text-decoration: none; color: inherit; }
.q-chapter { page-break-before: always; }
.q-chapter:first-of-type { page-break-before: auto; }
.q-chapter-banner { font-size: 9.5pt; text-transform: uppercase; letter-spacing: 0.08em; color: ${accent}; font-weight: 700; margin-bottom: 4px; }
h1, h2, h3, h4 { color: #0f172a; page-break-after: avoid; margin-top: 1.5em; margin-bottom: 0.5em; }
h1 { font-size: 18pt; border-bottom: 1px solid #e2e8f0; padding-bottom: 6px; }
h2 { font-size: 14pt; }
h3 { font-size: 12pt; }
.q-sec-num { color: ${accent}; margin-right: 4px; }
p { margin: 0.65em 0; text-align: justify; }
.q-callout {
  border: 1px solid #e2e8f0;
  border-left: 4px solid var(--q-callout-color, ${accent});
  border-radius: 6px;
  margin: 14px 0;
  overflow: hidden;
  page-break-inside: avoid;
}
.q-callout-title {
  background: color-mix(in srgb, var(--q-callout-color, ${accent}) 10%, #ffffff);
  padding: 6px 12px;
  font-weight: 700;
  font-size: 10pt;
  color: var(--q-callout-color, ${accent});
}
.q-callout-body { padding: 8px 12px; font-size: 10pt; }
.q-blockquote { border-left: 3px solid #cbd5e1; margin: 12px 0; padding: 4px 14px; color: #475569; background: #f8fafc; }
.q-code-wrap { margin: 12px 0; border: 1px solid #e2e8f0; border-radius: 6px; overflow: hidden; page-break-inside: avoid; }
.q-code-lang { background: #f1f5f9; padding: 3px 10px; font-size: 8.5pt; color: #64748b; font-family: monospace; }
.q-code { margin: 0; padding: 10px 12px; background: #0f172a; color: #e2e8f0; font-size: 9pt; overflow-x: auto; font-family: "JetBrains Mono", "Fira Code", monospace; line-height: 1.5; }
code { font-family: "JetBrains Mono", "Fira Code", monospace; font-size: 0.9em; background: #f1f5f9; padding: 1px 4px; border-radius: 3px; }
.q-code code { background: transparent; padding: 0; color: inherit; }
.q-table { width: 100%; border-collapse: collapse; margin: 14px 0; font-size: 9.8pt; page-break-inside: avoid; }
.q-table th, .q-table td { border: 1px solid #cbd5e1; padding: 6px 10px; text-align: left; }
.q-table th { background: #f1f5f9; font-weight: 700; }
.q-figure { margin: 14px 0; text-align: center; page-break-inside: avoid; }
.q-figure img { max-width: 100%; height: auto; border-radius: 4px; }
.q-figure figcaption { font-size: 9pt; color: #64748b; margin-top: 4px; }
.q-math-block { margin: 12px 0; padding: 8px 12px; background: #f8fafc; border-radius: 6px; text-align: center; font-family: "Cambria Math", serif; }
.q-wikilink { color: ${accent}; border-bottom: 1px dashed ${accent}; }
.q-task-item { list-style: none; margin-left: -18px; }
@media print {
  body { padding: 0; max-width: none; }
}
`;
}

/** 组装完整出版级 HTML 文档（单篇或书本） */
export function buildQuartoHtmlDocument(
  chapters: BookChapter[],
  meta: QuartoMeta,
  vaultPath?: string
): string {
  const toc: TocEntry[] = [];
  const isBook = chapters.length > 1;
  const renderedChapters: string[] = [];

  chapters.forEach((ch, idx) => {
    const chNum = isBook && !ch.isPreface ? idx + (chapters[0]?.isPreface ? 0 : 1) : undefined;
    const noteDir = path.posix.dirname(ch.path);
    const html = markdownToQuartoHtml(ch.content, {
      vaultPath,
      noteDir: noteDir === "." ? "" : noteDir,
      numberSections: meta.numberSections,
      chapterIndex: chNum,
      tocCollector: toc
    });
    if (isBook) {
      const banner = ch.isPreface ? "前言 / Preface" : `第 ${chNum} 章`;
      renderedChapters.push(
        `<section class="q-chapter"><div class="q-chapter-banner">${banner}</div>${html}</section>`
      );
    } else {
      renderedChapters.push(`<main class="q-article">${html}</main>`);
    }
  });

  const tocHtml = meta.toc && toc.length
    ? `<nav class="q-toc"><div class="q-toc-title">目录 / Table of Contents</div><ul>${toc
        .map(
          (t) =>
            `<li class="lvl-${t.level}"><a href="#${escapeHtml(t.id)}">${t.number ? `<span>${t.number}</span> ` : ""}${escapeHtml(t.title)}</a></li>`
        )
        .join("")}</ul></nav>`
    : "";

  const coverHtml = `
<header class="q-cover ${isBook ? "q-book-cover" : ""}" data-title="${escapeHtml(meta.title)}">
  <h1 class="q-title">${escapeHtml(meta.title)}</h1>
  ${meta.subtitle ? `<p class="q-subtitle">${escapeHtml(meta.subtitle)}</p>` : ""}
  <div class="q-meta">
    ${meta.author ? `<span>作者：${escapeHtml(meta.author)}</span>` : ""}
    ${meta.date ? `<span>日期：${escapeHtml(meta.date)}</span>` : ""}
    ${isBook ? `<span>章节数：${chapters.length}</span>` : ""}
  </div>
  ${meta.abstract ? `<div class="q-abstract"><strong>摘要：</strong>${escapeHtml(meta.abstract)}</div>` : ""}
</header>`;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(meta.title)}</title>
  <style>${buildQuartoCss(meta.theme, meta.papersize)}</style>
</head>
<body>
  ${coverHtml}
  ${tocHtml}
  ${renderedChapters.join("\n")}
</body>
</html>`;
}

/** 将 Markdown 转为论文级 LaTeX 文档（支持公式保护、booktabs 表格、列表、图片、Callout 与双栏 IEEE） */
export function buildQuartoLatexDocument(chapters: BookChapter[], meta: QuartoMeta & { bibFile?: string }): string {
  const isBook = chapters.length > 1;
  const docClass = isBook ? "ctexbook" : "ctexart";
  const twoCol = meta.theme === "ieee" && !isBook;

  const escapeTex = (s: string) =>
    String(s || "")
      .replace(/\\/g, "\\textbackslash{}")
      .replace(/([&%$#_{}])/g, "\\$1")
      .replace(/~/g, "\\textasciitilde{}")
      .replace(/\^/g, "\\textasciicircum{}");

  const formatLineWithMath = (line: string): string => {
    const slots: string[] = [];
    const pushSlot = (rawTex: string) => {
      const idx = slots.length;
      slots.push(rawTex);
      return `OWBTOKEN${idx}END`;
    };
    let masked = String(line || "");
    // 1. 保护行内数学公式
    masked = masked.replace(/\$([^$\n]+)\$/g, (_, expr) => pushSlot(`$${expr}$`));
    // 2. 行内代码
    masked = masked.replace(/`([^`\n]+)`/g, (_, c) => pushSlot(`\\texttt{${escapeTex(c)}}`));
    // 3. 超链接 [text](url)
    masked = masked.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, txt, url) => pushSlot(`\\href{${url}}{${escapeTex(txt)}}`));
    // 4. 粗体与斜体
    masked = masked.replace(/\*\*([^*]+)\*\*/g, (_, t) => pushSlot(`\\textbf{${escapeTex(t)}}`));
    masked = masked.replace(/\*([^*]+)\*/g, (_, t) => pushSlot(`\\textit{${escapeTex(t)}}`));
    // 5. 引用 @citekey -> \cite{citekey}
    masked = masked.replace(/(^|\s)@([a-zA-Z][\w:-]*)/g, (_, pre, key) => pre + pushSlot(`\\cite{${key}}`));

    masked = escapeTex(masked);
    return masked.replace(/OWBTOKEN(\d+)END/g, (_, idx) => slots[Number(idx)] || "");
  };

  const convertBody = (md: string): string => {
    const lines = md.split(/\r?\n/);
    const res: string[] = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];

      // 代码块
      if (line.startsWith("```")) {
        i++;
        const code: string[] = [];
        while (i < lines.length && !lines[i].startsWith("```")) {
          code.push(lines[i]);
          i++;
        }
        i++;
        res.push("\\begin{verbatim}\n" + code.join("\n") + "\n\\end{verbatim}");
        continue;
      }

      // 块级公式
      if (line.trim().startsWith("$$")) {
        const mathLines: string[] = [];
        if (line.trim().length > 2 && line.trim().endsWith("$$")) {
          mathLines.push(line.trim().slice(2, -2));
          i++;
        } else {
          i++;
          while (i < lines.length && !lines[i].trim().endsWith("$$")) {
            mathLines.push(lines[i]);
            i++;
          }
          i++;
        }
        const inner = mathLines.join("\n").trim();
        if (inner.includes("\\begin{")) res.push(inner);
        else res.push("\\[\n" + inner + "\n\\]");
        continue;
      }

      // Quarto Callout ::: {.callout-*}
      const qCallout = line.match(/^:::\s*\{\.callout-([a-zA-Z]+)(?:\s+title="([^"]*)")?.*\}\s*$/);
      if (qCallout) {
        const title = qCallout[2] || qCallout[1].toUpperCase();
        const inner: string[] = [];
        i++;
        while (i < lines.length && lines[i].trim() !== ":::") {
          inner.push(lines[i]);
          i++;
        }
        i++;
        res.push(`\\begin{quote}\n\\textbf{${escapeTex(title)}}\\\\n${inner.map(formatLineWithMath).join("\\n")}\n\\end{quote}`);
        continue;
      }

      // 标题
      const h = line.match(/^(#{1,4})\s+(.+)$/);
      if (h) {
        const lvl = h[1].length;
        const title = escapeTex(h[2].trim());
        const cmd = isBook
          ? ["\\chapter", "\\section", "\\subsection", "\\subsubsection"][lvl - 1]
          : ["\\section", "\\subsection", "\\subsubsection", "\\paragraph"][lvl - 1];
        res.push(`${meta.numberSections ? cmd : cmd + "*"}{${title}}`);
        i++;
        continue;
      }

      // 水平分割线
      if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(line)) {
        res.push("\\par\\noindent\\rule{\\linewidth}{0.4pt}\\par");
        i++;
        continue;
      }

      // 图片 ![[file]] 或 ![alt](path)
      const imgObs = line.trim().match(/^!\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/);
      if (imgObs) {
        const target = imgObs[1].trim();
        res.push(`\\begin{figure}[htbp]\n\\centering\n\\includegraphics[width=0.85\\linewidth]{${target}}\n\\caption{${escapeTex(path.basename(target))}}\n\\end{figure}`);
        i++;
        continue;
      }
      const imgMd = line.trim().match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
      if (imgMd) {
        res.push(`\\begin{figure}[htbp]\n\\centering\n\\includegraphics[width=0.85\\linewidth]{${imgMd[2].trim()}}\n\\caption{${escapeTex(imgMd[1])}}\n\\end{figure}`);
        i++;
        continue;
      }

      // Markdown 表格 -> booktabs tabular
      if (line.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|/.test(lines[i + 1])) {
        const headers = splitTableRow(line);
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        const cols = "l".repeat(Math.max(1, headers.length));
        const headTex = headers.map(formatLineWithMath).join(" & ") + " \\\\";
        const bodyTex = rows.map((r) => r.map(formatLineWithMath).join(" & ") + " \\\\").join("\n");
        res.push(`\\begin{table}[htbp]\n\\centering\n\\begin{tabular}{${cols}}\n\\toprule\n${headTex}\n\\midrule\n${bodyTex}\n\\bottomrule\n\\end{tabular}\n\\end{table}`);
        continue;
      }

      // 列表
      if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
        const isOrd = /^\s*\d+\.\s+/.test(line);
        const env = isOrd ? "enumerate" : "itemize";
        const items: string[] = [];
        while (i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i])) {
          const itemTxt = lines[i].replace(/^\s*([-*+]|\d+\.)\s+/, "");
          items.push("  \\item " + formatLineWithMath(itemTxt));
          i++;
        }
        res.push(`\\begin{${env}}\n${items.join("\n")}\n\\end{${env}}`);
        continue;
      }

      // 引用 / Callout
      if (line.trim().startsWith(">")) {
        const qLines: string[] = [];
        while (i < lines.length && lines[i].trim().startsWith(">")) {
          qLines.push(lines[i].replace(/^>\s?/, ""));
          i++;
        }
        res.push("\\begin{quote}\n" + qLines.map(formatLineWithMath).join("\n") + "\n\\end{quote}");
        continue;
      }

      if (!line.trim()) {
        res.push("");
        i++;
        continue;
      }
      res.push(formatLineWithMath(line));
      i++;
    }
    return res.join("\n");
  };

  const body = chapters
    .map((ch) => (isBook ? `\\chapter{${escapeTex(ch.title)}}\n` : "") + convertBody(ch.content))
    .join("\n\n");

  const clsOpts = `${meta.papersize}paper,${twoCol ? "twocolumn," : ""}11pt`;
  const bibSection = meta.bibFile
    ? `\n\\bibliographystyle{plain}\n\\bibliography{${meta.bibFile.replace(/\.bib$/i, "")}}`
    : "";

  return `\\documentclass[${clsOpts}]{${docClass}}
\\usepackage{geometry}
\\geometry{margin=20mm}
\\usepackage{amsmath,amssymb,booktabs,graphicx,hyperref}
\\hypersetup{colorlinks=true,linkcolor=blue,urlcolor=blue}
\\title{${escapeTex(meta.title)}${meta.subtitle ? " \\\\ \\large " + escapeTex(meta.subtitle) : ""}}
\\author{${escapeTex(meta.author || "Obsidian Workbench")}}
\\date{${meta.date ? escapeTex(meta.date) : "\\today"}}

\\begin{document}
\\maketitle
${meta.abstract ? `\\begin{abstract}\n${formatLineWithMath(meta.abstract)}\n\\end{abstract}\n` : ""}
${meta.toc ? "\\tableofcontents\n\\newpage\n" : ""}
${body}${bibSection}
\\end{document}
`;
}

/** 查找本机可用的 Chromium 或 Chrome 可执行文件 */
export function findChromiumBinary(): string | null {
  const candidates = [
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

/** 查找本机可用 LaTeX 引擎 */
export function findLatexBinary(preferred?: string): string | null {
  const candidates = [preferred, "xelatex", "pdflatex", "/usr/bin/xelatex", "/usr/bin/pdflatex"].filter(Boolean) as string[];
  for (const bin of candidates) {
    if (bin.startsWith("/") && fs.existsSync(bin)) return bin;
    try {
      const which = process.platform === "win32" ? "where" : "which";
      const { execFileSync } = require("child_process");
      execFileSync(which, [bin], { stdio: "ignore" });
      return bin;
    } catch {
      /* continue */
    }
  }
  return null;
}

/** 收集书本章节：优先读取目录内的 _quarto.yml，否则按文件名自然排序 */
export async function collectBookChapters(app: App, folderPath: string): Promise<{ chapters: BookChapter[]; bookMeta: Partial<QuartoMeta> }> {
  const cleanFolder = normalizePath(folderPath.replace(/^\/+|\/+$/g, ""));
  const bookMeta: Partial<QuartoMeta> = {};

  // 尝试读取 _quarto.yml
  const ymlPath = normalizePath(cleanFolder ? `${cleanFolder}/_quarto.yml` : "_quarto.yml");
  const ymlFile = app.vault.getAbstractFileByPath(ymlPath);
  let orderedPaths: string[] = [];

  if (ymlFile && !(ymlFile as any).children) {
    const ymlText = await app.vault.read(ymlFile as TFile);
    const parsed = parseSimpleYaml(ymlText);
    const book = parsed.book || parsed;
    if (book.title) bookMeta.title = String(book.title);
    if (book.subtitle) bookMeta.subtitle = String(book.subtitle);
    if (book.author) bookMeta.author = String(book.author);
    if (book.date) bookMeta.date = String(book.date);
    if (Array.isArray(book.chapters)) {
      orderedPaths = book.chapters.map((p: string) =>
        normalizePath(cleanFolder ? `${cleanFolder}/${p}` : p)
      );
    }
  }

  const allMd = app.vault.getMarkdownFiles().filter((f) => {
    if (!cleanFolder) return !f.path.includes("/");
    return f.path.startsWith(cleanFolder + "/");
  });

  let files: TFile[] = [];
  if (orderedPaths.length) {
    const byPath = new Map(allMd.map((f) => [f.path, f]));
    for (const p of orderedPaths) {
      const hit = byPath.get(p);
      if (hit) files.push(hit);
    }
  } else {
    files = allMd.slice().sort((a, b) => {
      const aPre = /^(index|readme|preface|序言|前言)\.md$/i.test(a.name) ? 0 : 1;
      const bPre = /^(index|readme|preface|序言|前言)\.md$/i.test(b.name) ? 0 : 1;
      if (aPre !== bPre) return aPre - bPre;
      return a.path.localeCompare(b.path, "zh-CN", { numeric: true });
    });
  }

  const chapters: BookChapter[] = [];
  for (const f of files) {
    const raw = await app.vault.read(f);
    const { meta, body } = extractFrontmatter(raw);
    const isPreface = /^(index|readme|preface|序言|前言)\.md$/i.test(f.name);
    chapters.push({
      title: String(meta.title || f.basename),
      path: f.path,
      content: body,
      isPreface
    });
  }

  return { chapters, bookMeta };
}

/** 使用 Electron BrowserWindow 或 Chromium Headless 将 HTML 渲染为 PDF */
async function renderHtmlToPdf(htmlPath: string, pdfPath: string): Promise<string> {
  // 1) 优先尝试 Electron BrowserWindow.webContents.printToPDF（Obsidian 桌面端内置）
  try {
    const electron = require("electron");
    const BrowserWindow = electron.remote ? electron.remote.BrowserWindow : electron.BrowserWindow;
    if (BrowserWindow) {
      const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
      await win.loadFile(htmlPath);
      const data = await win.webContents.printToPDF({
        printBackground: true,
        preferCSSPageSize: true
      });
      fs.writeFileSync(pdfPath, data);
      win.destroy();
      return "electron-printToPDF";
    }
  } catch {
    /* 降级到系统 Chromium */
  }

  // 2) 降级：系统 Chromium / Chrome Headless
  const chrome = findChromiumBinary();
  if (!chrome) {
    throw new Error("未检测到 Electron printToPDF 或系统 Chromium，请改用 HTML 导出或安装 LaTeX/Chromium");
  }
  await execFileAsync(
    chrome,
    ["--headless=new", "--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage", `--print-to-pdf=${pdfPath}`, "file://" + htmlPath],
    { timeout: 45000 }
  );
  return "chromium-headless";
}

/**
 * 执行 Quarto 导出主流程（支持单篇笔记与多章书本）。
 */
export async function exportWithQuarto(
  app: App,
  vaultBasePath: string,
  sourcePath: string,
  options: ExportOptions
): Promise<ExportResult> {
  const warnings: string[] = [];
  const log = (m: string) => options.onProgress?.(m);

  let chapters: BookChapter[] = [];
  let baseMeta: Record<string, any> = {};

  if (options.mode === "book") {
    log("正在扫描书本章节与 _quarto.yml…");
    const collected = await collectBookChapters(app, sourcePath);
    chapters = collected.chapters;
    baseMeta = collected.bookMeta;
    if (!chapters.length) throw new Error(`目录 "${sourcePath}" 下没有可导出的 Markdown 章节`);
  } else {
    const file = app.vault.getAbstractFileByPath(normalizePath(sourcePath));
    if (!file || (file as any).children) throw new Error(`未找到笔记：${sourcePath}`);
    const raw = await app.vault.read(file as TFile);
    const parsed = extractFrontmatter(raw);
    baseMeta = parsed.meta;
    chapters = [
      {
        title: String(parsed.meta.title || (file as TFile).basename),
        path: (file as TFile).path,
        content: parsed.body
      }
    ];
  }

  const meta: QuartoMeta = {
    title: options.title || String(baseMeta.title || (options.mode === "book" ? path.basename(sourcePath) || "知识书本" : "未命名笔记")),
    subtitle: options.subtitle || (baseMeta.subtitle ? String(baseMeta.subtitle) : undefined),
    author: options.author || (baseMeta.author ? String(baseMeta.author) : undefined),
    date: options.date || (baseMeta.date ? String(baseMeta.date) : new Date().toISOString().slice(0, 10)),
    abstract: baseMeta.abstract ? String(baseMeta.abstract) : undefined,
    toc: options.toc ?? (baseMeta.toc !== false),
    numberSections: options.numberSections ?? Boolean(baseMeta["number-sections"] ?? (options.mode === "book")),
    theme: options.theme || (baseMeta.theme as QuartoTheme) || (options.mode === "book" ? "book" : "academic"),
    papersize: options.papersize || (baseMeta.papersize === "letter" ? "letter" : "a4")
  };

  const safeName = meta.title.replace(/[\\/:*?"<>|]/g, "_").trim() || "export";
  const outRoot = normalizePath(options.outputDir || "vault/导出");
  const targetDir = path.join(vaultBasePath, outRoot, safeName);
  fs.mkdirSync(targetDir, { recursive: true });

  const engine = options.engine || "auto";

  // Typst 源码导出 (.typ)
  if (options.format === "typst") {
    log("正在生成 Typst 论文/书本源码 (.typ)…");
    const typ = buildTypstDocument(chapters, {
      ...meta,
      twoColumn: meta.theme === "ieee" && chapters.length === 1
    });
    const typPath = path.join(targetDir, `${safeName}.typ`);
    fs.writeFileSync(typPath, typ, "utf8");
    return {
      ok: true,
      outputPath: typPath,
      engineUsed: "typst-source",
      chaptersCount: chapters.length,
      warnings
    };
  }

  // LaTeX 源码导出 (.tex)
  if (options.format === "latex") {
    log("正在生成 LaTeX 论文/书本源码 (.tex)…");
    const tex = buildQuartoLatexDocument(chapters, meta);
    const texPath = path.join(targetDir, `${safeName}.tex`);
    fs.writeFileSync(texPath, tex, "utf8");
    return {
      ok: true,
      outputPath: texPath,
      engineUsed: "latex-source",
      chaptersCount: chapters.length,
      warnings
    };
  }

  // Typst -> PDF
  if (engine === "typst") {
    const tc = detectToolchain({ typst: options.typstBinary });
    if (!tc.typst) throw new Error("未检测到本机 typst CLI，请先安装 typst 或改用 Chromium/LaTeX 引擎");
    log("正在生成 Typst 源码并编译 PDF…");
    const typ = buildTypstDocument(chapters, {
      ...meta,
      twoColumn: meta.theme === "ieee" && chapters.length === 1
    });
    const typPath = path.join(targetDir, `${safeName}.typ`);
    const pdfPath = path.join(targetDir, `${safeName}.pdf`);
    fs.writeFileSync(typPath, typ, "utf8");
    await compileTypst(tc.typst, typPath, pdfPath, vaultBasePath);
    return {
      ok: fs.existsSync(pdfPath),
      outputPath: pdfPath,
      intermediatePath: typPath,
      engineUsed: "typst",
      chaptersCount: chapters.length,
      warnings
    };
  }

  // HTML 导出
  if (options.format === "html") {
    log("正在生成 Quarto 出版级 HTML…");
    const html = buildQuartoHtmlDocument(chapters, meta, vaultBasePath);
    const htmlPath = path.join(targetDir, `${safeName}.html`);
    fs.writeFileSync(htmlPath, html, "utf8");
    return {
      ok: true,
      outputPath: htmlPath,
      engineUsed: "quarto-native-html",
      chaptersCount: chapters.length,
      warnings
    };
  }

  // PDF 导出：根据 engine 选择 LaTeX 或 Chromium
  const wantLatex = engine === "latex" || (engine === "auto" && !findChromiumBinary() && findLatexBinary(options.latexBinary));
  if (wantLatex) {
    const texBin = findLatexBinary(options.latexBinary);
    if (!texBin) throw new Error("未找到 xelatex / pdflatex，请切换 Chromium 引擎或安装 TeX Live");
    log(`正在生成 LaTeX 并调用 ${path.basename(texBin)} 编译…`);
    const tex = buildQuartoLatexDocument(chapters, meta);
    const texPath = path.join(targetDir, `${safeName}.tex`);
    const pdfPath = path.join(targetDir, `${safeName}.pdf`);
    fs.writeFileSync(texPath, tex, "utf8");
    await execFileAsync(texBin, ["-interaction=nonstopmode", "-output-directory", targetDir, texPath], {
      cwd: targetDir,
      timeout: 60000
    });
    if (meta.toc) {
      await execFileAsync(texBin, ["-interaction=nonstopmode", "-output-directory", targetDir, texPath], {
        cwd: targetDir,
        timeout: 60000
      }).catch(() => warnings.push("第二次目录编译未完全收敛"));
    }
    return {
      ok: fs.existsSync(pdfPath),
      outputPath: pdfPath,
      intermediatePath: texPath,
      engineUsed: path.basename(texBin),
      chaptersCount: chapters.length,
      warnings
    };
  }

  // 默认 Chromium / Electron printToPDF
  log("正在排版 HTML 并渲染 PDF…");
  const html = buildQuartoHtmlDocument(chapters, meta, vaultBasePath);
  const htmlPath = path.join(targetDir, `${safeName}.html`);
  const pdfPath = path.join(targetDir, `${safeName}.pdf`);
  fs.writeFileSync(htmlPath, html, "utf8");
  const engineUsed = await renderHtmlToPdf(htmlPath, pdfPath);

  return {
    ok: fs.existsSync(pdfPath),
    outputPath: pdfPath,
    intermediatePath: htmlPath,
    engineUsed,
    chaptersCount: chapters.length,
    warnings
  };
}
