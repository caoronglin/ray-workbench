"use strict";

import type { App, TFile } from "obsidian";
import { formatDate } from "../utils";

/**
 * 自动格式化与 Markdown Linter 服务（参考 platers/obsidian-linter）：
 *   1. Frontmatter 规范化（通过 FileManager.processFrontMatter 原子写入 + YAML 数组去重 + title/alias）
 *   2. 决策模型自动打领域标签
 *   3. 静态 Markdown Linter（标题跳级、行尾空白、连续多空行、未闭合代码块、标题/代码块空行、中英文空格）
 *   4. 安全格式化（保护 frontmatter、代码块、行内代码、数学公式与 URL 原样不动）
 */

export interface LintWarning {
  line: number;
  rule:
    | "heading-jump"
    | "trailing-spaces"
    | "excess-blank-lines"
    | "unclosed-fence"
    | "heading-blank-line"
    | "missing-cjk-space";
  message: string;
}

export interface FormatResult {
  changed: boolean;
  additions: string[];
  lintWarnings: LintWarning[];
  domain: string | null;
  confidence: number | null;
}

function splitFrontmatter(content: string): { fm: string | null; body: string } {
  if (!content.startsWith("---")) return { fm: null, body: content };
  const end = content.indexOf("\n---", 3);
  if (end < 0) return { fm: null, body: content };
  return { fm: content.slice(4, end), body: content.slice(end + 4) };
}

function parseFmKeys(fm: string): Set<string> {
  const keys = new Set<string>();
  for (const line of fm.split("\n")) {
    const m = line.match(/^([A-Za-z_][\w-]*):/);
    if (m) keys.add(m[1]);
  }
  return keys;
}

function getFmScalar(fm: string | null, key: string): string | null {
  if (!fm) return null;
  const m = fm.match(new RegExp(`^${key}:\\s*(.+)$`, "m"));
  return m ? m[1].trim().replace(/^["']|["']$/g, "") : null;
}

function applyFrontmatterFallback(
  raw: string,
  updates: { title?: string; created?: string; updated?: string; tags?: string[] }
): string {
  const { fm, body } = splitFrontmatter(raw);
  const lines = fm ? fm.split(/\r?\n/).filter((l) => l.trim() !== "") : [];
  const hasKey = (k: string) => lines.some((l) => new RegExp(`^${k}:`).test(l));
  const setScalar = (k: string, v: string) => {
    const idx = lines.findIndex((l) => new RegExp(`^${k}:`).test(l));
    if (idx >= 0) lines[idx] = `${k}: ${v}`;
    else lines.push(`${k}: ${v}`);
  };
  if (updates.title && !hasKey("title")) lines.push(`title: ${updates.title}`);
  if (updates.created && !hasKey("created")) lines.push(`created: ${updates.created}`);
  if (updates.updated) setScalar("updated", updates.updated);
  if (updates.tags && updates.tags.length && !hasKey("tags")) {
    lines.push(`tags: [${updates.tags.join(", ")}]`);
  }
  const cleanBody = body.replace(/^\r?\n+/, "");
  return `---\n${lines.join("\n")}\n---\n\n${cleanBody}`;
}

/** 保护行内代码、数学公式、Markdown 链接后，对纯文本段执行中英文/数字间自动加空格 */
function addCjkSpaceInLine(line: string): string {
  const placeholders: string[] = [];
  const masked = line.replace(
    /(`[^`]+`|\$\$?[^$]+\$\$?|!?\[[^\]]*\]\([^)]+\)|https?:\/\/[^\s)]+)/g,
    (m) => {
      const idx = placeholders.length;
      placeholders.push(m);
      return `\u0000OWB${idx}\u0000`;
    }
  );
  const spaced = masked
    .replace(/([\u4e00-\u9fa5])([A-Za-z0-9])/g, "$1 $2")
    .replace(/([A-Za-z0-9])([\u4e00-\u9fa5])/g, "$1 $2");
  return spaced.replace(/\u0000OWB(\d+)\u0000/g, (_, idx) => placeholders[Number(idx)] || "");
}

/**
 * Obsidian Linter 规则：中英文与数字间自动留白（保护 frontmatter、代码块、公式与 URL）
 */
export function spaceBetweenCjkAndAscii(content: string): { text: string; changed: boolean } {
  const raw = String(content || "");
  const lines = raw.split(/\r?\n/);
  const out: string[] = [];
  let inFm = false;
  let inFence = false;
  let inMath = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && line.trim() === "---") {
      inFm = true;
      out.push(line);
      continue;
    }
    if (inFm) {
      if (line.trim() === "---") inFm = false;
      out.push(line);
      continue;
    }
    if (line.trim().startsWith("```")) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }
    if (line.trim() === "$$") {
      inMath = !inMath;
      out.push(line);
      continue;
    }
    if (inMath) {
      out.push(line);
      continue;
    }
    out.push(addCjkSpaceInLine(line));
  }

  const next = out.join("\n");
  return { text: next, changed: next !== raw };
}

/**
 * Obsidian Linter 规则：标题、代码块与 $$ 数学块前后自动补空行
 */
export function ensureEmptyLinesAroundBlocks(content: string): { text: string; changed: boolean } {
  const raw = String(content || "");
  const lines = raw.split(/\r?\n/);
  const out: string[] = [];
  let inFm = false;
  let inFence = false;
  let inMath = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (i === 0 && trimmed === "---") {
      inFm = true;
      out.push(line);
      continue;
    }
    if (inFm) {
      if (trimmed === "---") inFm = false;
      out.push(line);
      continue;
    }

    if (trimmed.startsWith("```")) {
      if (!inFence) {
        if (out.length && out[out.length - 1].trim() !== "") out.push("");
        inFence = true;
        out.push(line);
      } else {
        inFence = false;
        out.push(line);
        if (i + 1 < lines.length && lines[i + 1].trim() !== "") out.push("");
      }
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }

    if (trimmed === "$$") {
      if (!inMath) {
        if (out.length && out[out.length - 1].trim() !== "") out.push("");
        inMath = true;
        out.push(line);
      } else {
        inMath = false;
        out.push(line);
        if (i + 1 < lines.length && lines[i + 1].trim() !== "") out.push("");
      }
      continue;
    }
    if (inMath) {
      out.push(line);
      continue;
    }

    if (/^#{1,6}\s+/.test(line)) {
      if (out.length && out[out.length - 1].trim() !== "" && out[out.length - 1].trim() !== "---") {
        out.push("");
      }
      out.push(line);
      if (i + 1 < lines.length && lines[i + 1].trim() !== "" && !/^#{1,6}\s+/.test(lines[i + 1])) {
        out.push("");
      }
      continue;
    }

    out.push(line);
  }

  const next = out.join("\n");
  return { text: next, changed: next !== raw };
}

/** 静态 Markdown Linter（纯函数，便于测试与报告） */
export function lintMarkdownNote(content: string): LintWarning[] {
  const lines = String(content || "").split(/\r?\n/);
  const warnings: LintWarning[] = [];
  let inFm = false;
  let inFence = false;
  let fenceStart = -1;
  let prevHeadingLevel = 0;
  let blankRun = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;
    if (i === 0 && line.trim() === "---") {
      inFm = true;
      continue;
    }
    if (inFm) {
      if (line.trim() === "---") inFm = false;
      continue;
    }
    if (line.trim().startsWith("```")) {
      if (!inFence) {
        inFence = true;
        fenceStart = lineNo;
      } else {
        inFence = false;
        fenceStart = -1;
      }
      blankRun = 0;
      continue;
    }
    if (inFence) continue;

    if (!line.trim()) {
      blankRun += 1;
      if (blankRun === 3) {
        warnings.push({ line: lineNo, rule: "excess-blank-lines", message: `第 ${lineNo} 行存在 3 行以上连续空行` });
      }
      continue;
    }
    blankRun = 0;

    // 行尾多余空格（排除 Markdown 硬换行 2 空格）
    if (/[ \t]+$/.test(line) && !/[^ ]  $/.test(line)) {
      warnings.push({ line: lineNo, rule: "trailing-spaces", message: `第 ${lineNo} 行包含多余行尾空白` });
    }

    const hm = line.match(/^(#{1,6})\s+/);
    if (hm) {
      const lvl = hm[1].length;
      if (prevHeadingLevel > 0 && lvl > prevHeadingLevel + 1) {
        warnings.push({
          line: lineNo,
          rule: "heading-jump",
          message: `第 ${lineNo} 行标题跳级（从 H${prevHeadingLevel} 跳至 H${lvl}）`
        });
      }
      if (i > 0 && lines[i - 1].trim() !== "" && lines[i - 1].trim() !== "---") {
        warnings.push({
          line: lineNo,
          rule: "heading-blank-line",
          message: `第 ${lineNo} 行标题前建议保留空行`
        });
      }
      prevHeadingLevel = lvl;
    }

    if (addCjkSpaceInLine(line) !== line) {
      warnings.push({
        line: lineNo,
        rule: "missing-cjk-space",
        message: `第 ${lineNo} 行中英文/数字之间缺少空格`
      });
    }
  }

  if (inFence && fenceStart > 0) {
    warnings.push({ line: fenceStart, rule: "unclosed-fence", message: `第 ${fenceStart} 行开始的代码块未闭合` });
  }
  return warnings;
}

/** 安全空白格式化：保护代码块原样不动，清理多余行尾空白与 3+ 连续空行 */
export function cleanMarkdownWhitespace(content: string): { text: string; changed: boolean } {
  const raw = String(content || "");
  const lines = raw.split(/\r?\n/);
  const out: string[] = [];
  let inFence = false;
  let blankRun = 0;

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      inFence = !inFence;
      blankRun = 0;
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }
    if (!line.trim()) {
      blankRun += 1;
      if (blankRun <= 2) out.push("");
      continue;
    }
    blankRun = 0;
    const cleaned = /[^ ]  $/.test(line) ? line : line.replace(/[ \t]+$/, "");
    out.push(cleaned);
  }

  const next = out.join("\n").replace(/\n+$/, "\n");
  return { text: next, changed: next !== raw };
}

async function classifyDomain(
  decide: (state: Record<string, unknown>, questions: Record<string, unknown>) => Promise<{ answers: Record<string, { value: unknown; confidence: number | null }> }>,
  text: string
): Promise<{ domain: string | null; confidence: number | null }> {
  try {
    const res = await decide(
      { message: text.slice(0, 3000) },
      {
        domain: {
          type: "choice",
          instructions: "这篇笔记属于哪个知识领域？只依据内容判断，犹豫时选 inbox。",
          criteria: {
            study: "课程学习与知识整理",
            project: "某个具体项目或实验的一部分",
            research: "文献阅读与科研探索",
            tooling: "环境配置与工具链",
            life: "生活事务",
            inbox: "信息混杂或内容过短"
          }
        }
      }
    );
    const a = res.answers.domain;
    if (!a || typeof a.value !== "string") return { domain: null, confidence: null };
    return { domain: a.value, confidence: a.confidence ?? null };
  } catch {
    return { domain: null, confidence: null };
  }
}

export async function formatNote(
  app: App,
  file: TFile,
  opts: {
    decide?: (state: Record<string, unknown>, questions: Record<string, unknown>) => Promise<{ answers: Record<string, { value: unknown; confidence: number | null }> }>;
    updateTimestamp?: boolean;
    cleanWhitespace?: boolean;
    cjkSpace?: boolean;
    blockEmptyLines?: boolean;
    dedupeYaml?: boolean;
  }
): Promise<FormatResult> {
  const content = await app.vault.read(file);
  const { fm, body } = splitFrontmatter(content);
  const patch: FormatResult = {
    changed: false,
    additions: [],
    lintWarnings: lintMarkdownNote(content),
    domain: null,
    confidence: null
  };
  const today = formatDate(new Date(), "YYYY-MM-DD");
  const keys = fm ? parseFmKeys(fm) : new Set<string>();

  const h1 = (body.match(/^#\s+(.+)$/m) || [null, null])[1];
  const titleVal = (h1 || file.basename).trim();
  const ctime = file.stat && file.stat.ctime ? formatDate(new Date(file.stat.ctime), "YYYY-MM-DD") : today;

  let needFmUpdate = false;
  if (!keys.has("title")) {
    patch.additions.push(`title: ${titleVal}`);
    needFmUpdate = true;
  }
  if (!keys.has("created")) {
    patch.additions.push(`created: ${ctime}`);
    needFmUpdate = true;
  }
  const existingUpdated = getFmScalar(fm, "updated");
  if (opts.updateTimestamp !== false && existingUpdated !== today) {
    patch.additions.push(`updated → ${today}`);
    needFmUpdate = true;
  }

  if (!keys.has("tags") && body.trim().length >= 40 && opts.decide) {
    const cls = await classifyDomain(opts.decide, body);
    patch.domain = cls.domain;
    patch.confidence = cls.confidence;
    if (cls.domain && cls.domain !== "inbox") {
      patch.additions.push(
        `tags: [领域/${cls.domain}]（置信度 ${cls.confidence !== null ? Math.round((cls.confidence || 0) * 100) + "%" : "n/a"}）`
      );
      needFmUpdate = true;
    }
  }

  // 1. 组合内容规范化管道（块空行 + 中英文空格 + 空白清理）
  const applyPipeline = (raw: string) => {
    let cur = raw;
    if (opts.blockEmptyLines !== false) cur = ensureEmptyLinesAroundBlocks(cur).text;
    if (opts.cjkSpace !== false) cur = spaceBetweenCjkAndAscii(cur).text;
    if (opts.cleanWhitespace !== false) cur = cleanMarkdownWhitespace(cur).text;
    return cur;
  };
  const nextBody = applyPipeline(content);
  if (nextBody !== content) {
    if (typeof app.vault.process === "function") {
      await app.vault.process(file, (raw) => applyPipeline(raw));
    } else if (typeof app.vault.modify === "function") {
      await app.vault.modify(file, nextBody);
    }
    patch.additions.push("已规范空白、块空行与中英文间距");
    patch.changed = true;
  }

  // 2. 原子写入 frontmatter + YAML 数组去重
  const hasYamlArrays = Boolean(fm && /^(?:tags|aliases):/m.test(fm));
  if (needFmUpdate || (opts.dedupeYaml !== false && hasYamlArrays)) {
    if (app.fileManager && typeof app.fileManager.processFrontMatter === "function") {
      await app.fileManager.processFrontMatter(file, (fmObj) => {
        if (!fmObj.title) fmObj.title = titleVal;
        if (!fmObj.created) fmObj.created = ctime;
        if (opts.updateTimestamp !== false && fmObj.updated !== today) fmObj.updated = today;
        if (patch.domain && patch.domain !== "inbox" && !fmObj.tags) {
          fmObj.tags = [`领域/${patch.domain}`];
        }
        if (opts.dedupeYaml !== false) {
          if (Array.isArray(fmObj.tags)) {
            fmObj.tags = Array.from(new Set(fmObj.tags.map((x: unknown) => String(x).trim()).filter(Boolean)));
          }
          if (Array.isArray(fmObj.aliases)) {
            fmObj.aliases = Array.from(new Set(fmObj.aliases.map((x: unknown) => String(x).trim()).filter(Boolean)));
          }
        }
      });
      patch.changed = true;
    } else if (needFmUpdate) {
      const fmUpdates = {
        title: !keys.has("title") ? titleVal : undefined,
        created: !keys.has("created") ? ctime : undefined,
        updated: opts.updateTimestamp !== false && existingUpdated !== today ? today : undefined,
        tags: patch.domain && patch.domain !== "inbox" && !keys.has("tags") ? [`领域/${patch.domain}`] : undefined
      };
      if (typeof app.vault.process === "function") {
        await app.vault.process(file, (raw) => applyFrontmatterFallback(raw, fmUpdates));
      } else if (typeof app.vault.modify === "function") {
        await app.vault.modify(file, applyFrontmatterFallback(nextBody, fmUpdates));
      }
      patch.changed = true;
    }
  }

  return patch;
}
