"use strict";

import type { App, TFile } from "obsidian";
import { normalizePath } from "obsidian";

const fs = require("fs") as typeof import("fs");
const path = require("path") as typeof import("path");
const { execFile, execFileSync } = require("child_process") as typeof import("child_process");
const { promisify } = require("util") as typeof import("util");
const execFileAsync = promisify(execFile);

/**
 * 学术论文写作、公式排版与 Typst / LaTeX / TexLab 集成服务。
 *
 * 核心能力：
 *  1. 工具链自动探测：typst / xelatex / pdflatex / lualatex / texlab / chktex / latexindent
 *  2. Markdown -> Typst (.typ) 原生转换与 Typst CLI 编译（PDF / SVG 预览）
 *  3. LaTeX 数学公式保护与论文级模板生成（支持单栏 ctexart / 双栏 IEEE / BibTeX）
 *  4. 零依赖公式与环境静态校验（检测未闭合的 $ / $$ / \begin{...}...\end{...}）
 *  5. 常用学术公式模板库 + LaTeX <-> Typst 数学语法快速互转
 */

export interface ToolchainStatus {
  typst: string | null;
  xelatex: string | null;
  pdflatex: string | null;
  lualatex: string | null;
  texlab: string | null;
  chktex: string | null;
  latexindent: string | null;
}

export interface FormulaIssue {
  line: number;
  kind: "unclosed-inline-math" | "unclosed-block-math" | "unmatched-env" | "unclosed-brace";
  message: string;
}

export interface FormulaSnippet {
  id: string;
  category: string;
  title: string;
  latex: string;
  typst: string;
}

export const FORMULA_SNIPPETS: FormulaSnippet[] = [
  {
    id: "align",
    category: "多行与对齐",
    title: "多行公式对齐 (align)",
    latex: "$$\n\\begin{aligned}\nf(x) &= (a + b)^2 \\\\\n     &= a^2 + 2ab + b^2\n\\end{aligned}\n$$",
    typst: "$\nf(x) &= (a + b)^2 \\\n     &= a^2 + 2a b + b^2\n$"
  },
  {
    id: "cases",
    category: "多行与对齐",
    title: "分段函数 (cases)",
    latex: "$$\nf(x) = \\begin{cases}\nx^2, & x \\ge 0 \\\\\n-x, & x < 0\n\\end{cases}\n$$",
    typst: "$\nf(x) = cases(\n  x^2 & \"if\" x >= 0,\n  -x  & \"if\" x < 0\n)\n$"
  },
  {
    id: "matrix",
    category: "矩阵与线性代数",
    title: "圆括号矩阵 (pmatrix)",
    latex: "$$\nA = \\begin{pmatrix}\na_{11} & a_{12} \\\\\na_{21} & a_{22}\n\\end{pmatrix}\n$$",
    typst: "$\nA = mat(\n  a_(11), a_(12);\n  a_(21), a_(22)\n)\n$"
  },
  {
    id: "integral",
    category: "微积分",
    title: "定积分与极限",
    latex: "$$\n\\int_{a}^{b} f(x)\\,dx = \\lim_{n \\to \\infty} \\sum_{i=1}^{n} f(x_i)\\Delta x\n$$",
    typst: "$\nintegral_a^b f(x) dif x = lim_(n -> oo) sum_(i=1)^n f(x_i) Delta x\n$"
  },
  {
    id: "partial",
    category: "微积分",
    title: "偏导数与梯度",
    latex: "$$\n\\nabla \\mathcal{L}(\\theta) = \\frac{\\partial \\mathcal{L}}{\\partial \\theta} = \\left[\\frac{\\partial \\mathcal{L}}{\\partial \\theta_1}, \\dots, \\frac{\\partial \\mathcal{L}}{\\partial \\theta_n}\\right]^\\top\n$$",
    typst: "$\nnabla cal(L)(theta) = (diff cal(L)) / (diff theta) = [(diff cal(L))/(diff theta_1), dots, (diff cal(L))/(diff theta_n)]^top\n$"
  },
  {
    id: "bayes",
    category: "概率与统计",
    title: "贝叶斯定理",
    latex: "$$\nP(A \\mid B) = \\frac{P(B \\mid A)\\,P(A)}{\\sum_i P(B \\mid A_i)\\,P(A_i)}\n$$",
    typst: "$\nP(A | B) = (P(B | A) P(A)) / (sum_i P(B | A_i) P(A_i))\n$"
  }
];

function probeBinary(names: string[]): string | null {
  const whichCmd = process.platform === "win32" ? "where" : "which";
  for (const name of names) {
    if (!name) continue;
    if (name.includes("/") || name.includes("\\")) {
      if (fs.existsSync(name)) return name;
      continue;
    }
    try {
      const out = execFileSync(whichCmd, [name], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      const first = String(out || "").split(/\r?\n/)[0]?.trim();
      if (first) return first;
    } catch {
      /* not found */
    }
  }
  return null;
}

/** 探测本机 Typst / LaTeX / TexLab 工具链 */
export function detectToolchain(custom: { typst?: string; texlab?: string; latex?: string } = {}): ToolchainStatus {
  return {
    typst: probeBinary([custom.typst || "", "typst", "/usr/local/bin/typst", "/opt/homebrew/bin/typst"]),
    xelatex: probeBinary([custom.latex || "", "xelatex", "/usr/bin/xelatex", "/Library/TeX/texbin/xelatex"]),
    pdflatex: probeBinary(["pdflatex", "/usr/bin/pdflatex", "/Library/TeX/texbin/pdflatex"]),
    lualatex: probeBinary(["lualatex", "/usr/bin/lualatex", "/Library/TeX/texbin/lualatex"]),
    texlab: probeBinary([custom.texlab || "", "texlab", "/usr/local/bin/texlab", "/opt/homebrew/bin/texlab"]),
    chktex: probeBinary(["chktex", "/usr/bin/chktex"]),
    latexindent: probeBinary(["latexindent", "/usr/bin/latexindent"])
  };
}

/**
 * 轻量级 LaTeX 数学片段 -> Typst 数学语法近似转换器
 */
export function latexMathToTypst(tex: string): string {
  let s = String(tex || "").trim();
  // \frac{a}{b} -> (a) / (b)
  for (let pass = 0; pass < 3; pass++) {
    s = s.replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "($1) / ($2)");
  }
  const replacements: Array<[RegExp, string]> = [
    [/\\begin\{aligned\}/g, ""],
    [/\\end\{aligned\}/g, ""],
    [/\\begin\{cases\}/g, "cases("],
    [/\\end\{cases\}/g, ")"],
    [/\\left\[/g, "["],
    [/\\right\]/g, "]"],
    [/\\left\(/g, "("],
    [/\\right\)/g, ")"],
    [/\\cdot/g, "dot"],
    [/\\times/g, "times"],
    [/\\pm/g, "plus.minus"],
    [/\\le(?![a-zA-Z])/g, "<="],
    [/\\ge(?![a-zA-Z])/g, ">="],
    [/\\neq/g, "!="],
    [/\\approx/g, "approx"],
    [/\\infty/g, "oo"],
    [/\\to(?![a-zA-Z])/g, "->"],
    [/\\rightarrow/g, "->"],
    [/\\Rightarrow/g, "=>"],
    [/\\partial/g, "diff"],
    [/\\nabla/g, "nabla"],
    [/\\sum/g, "sum"],
    [/\\prod/g, "product"],
    [/\\int(?![a-zA-Z])/g, "integral"],
    [/\\lim/g, "lim"],
    [/\\sqrt\{([^{}]+)\}/g, "sqrt($1)"],
    [/\\text\{([^{}]+)\}/g, '"$1"'],
    [/\\mathcal\{([^{}]+)\}/g, "cal($1)"],
    [/\\mathbb\{([^{}]+)\}/g, "bb($1)"],
    [/\\mathbf\{([^{}]+)\}/g, "bold($1)"],
    [/\\alpha/g, "alpha"],
    [/\\beta/g, "beta"],
    [/\\gamma/g, "gamma"],
    [/\\delta/g, "delta"],
    [/\\Delta/g, "Delta"],
    [/\\theta/g, "theta"],
    [/\\lambda/g, "lambda"],
    [/\\mu/g, "mu"],
    [/\\sigma/g, "sigma"],
    [/\\pi/g, "pi"],
    [/\\omega/g, "omega"],
    [/\\mid/g, "|"],
    [/\\,/g, " "],
    [/\\\\/g, "\\"],
    [/\_\{([^{}]+)\}/g, "_($1)"],
    [/\^\{([^{}]+)\}/g, "^($1)"]
  ];
  for (const [re, rep] of replacements) {
    s = s.replace(re, rep);
  }
  return s.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * 零依赖静态校验：检查当前笔记中的数学公式分隔符与 LaTeX \begin{...}...\end{...} 是否配对。
 */
export function validateFormulasAndEnvs(mdText: string): FormulaIssue[] {
  const lines = String(mdText || "").split(/\r?\n/);
  const issues: FormulaIssue[] = [];
  let inCodeFence = false;
  let blockMathStart: number | null = null;
  const envStack: Array<{ name: string; line: number }> = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;
    if (line.trim().startsWith("```")) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;

    // 块级公式 $$
    const trimmed = line.trim();
    if (trimmed === "$$") {
      if (blockMathStart === null) blockMathStart = lineNo;
      else blockMathStart = null;
      continue;
    }

    // 统计行内未转义 $（先剔除 $$）
    const noDouble = line.replace(/\$\$/g, "");
    let dollarCount = 0;
    for (let k = 0; k < noDouble.length; k++) {
      if (noDouble[k] === "$" && (k === 0 || noDouble[k - 1] !== "\\")) {
        dollarCount++;
      }
    }
    if (dollarCount % 2 !== 0 && blockMathStart === null) {
      issues.push({
        line: lineNo,
        kind: "unclosed-inline-math",
        message: `第 ${lineNo} 行存在未闭合的行内公式 '$'`
      });
    }

    // 检查 \begin{env} 与 \end{env}
    for (const m of line.matchAll(/\\(begin|end)\{([a-zA-Z0-9*]+)\}/g)) {
      const kind = m[1];
      const name = m[2];
      if (kind === "begin") {
        envStack.push({ name, line: lineNo });
      } else {
        const top = envStack.pop();
        if (!top) {
          issues.push({
            line: lineNo,
            kind: "unmatched-env",
            message: `第 ${lineNo} 行多余的 \\end{${name}}`
          });
        } else if (top.name !== name) {
          issues.push({
            line: lineNo,
            kind: "unmatched-env",
            message: `第 ${lineNo} 行 \\end{${name}} 与第 ${top.line} 行的 \\begin{${top.name}} 不匹配`
          });
        }
      }
    }
  }

  if (blockMathStart !== null) {
    issues.push({
      line: blockMathStart,
      kind: "unclosed-block-math",
      message: `第 ${blockMathStart} 行开始的块级公式 '$$' 未闭合`
    });
  }
  for (const rem of envStack) {
    issues.push({
      line: rem.line,
      kind: "unmatched-env",
      message: `第 ${rem.line} 行的 \\begin{${rem.name}} 缺少对应的 \\end{${rem.name}}`
    });
  }
  return issues;
}

/**
 * Markdown -> Typst (.typ) 转换器（支持单篇学术论文与多章书本）。
 */
export function buildTypstDocument(
  chapters: Array<{ title: string; path: string; content: string; isPreface?: boolean }>,
  meta: {
    title: string;
    subtitle?: string;
    author?: string;
    date?: string;
    abstract?: string;
    toc?: boolean;
    numberSections?: boolean;
    papersize?: "a4" | "letter";
    twoColumn?: boolean;
    bibFile?: string;
  }
): string {
  const escTyp = (s: string) =>
    String(s || "")
      .replace(/\\/g, "\\\\")
      .replace(/#/g, "\\#")
      .replace(/\$/g, "\\$")
      .replace(/\*/g, "\\*")
      .replace(/_/g, "\\_")
      .replace(/</g, "\\<")
      .replace(/>/g, "\\>");

  const convertInline = (line: string): string => {
    const mathSlots: string[] = [];
    let s = line.replace(/\$([^$\n]+)\$/g, (_, expr) => {
      const idx = mathSlots.length;
      mathSlots.push(`$${latexMathToTypst(expr)}$`);
      return `@@TMATH_${idx}@@`;
    });
    s = s.replace(/`([^`\n]+)`/g, (_, code) => "`" + code + "`");
    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '#link("$2")[$1]');
    s = s.replace(/\*\*([^*]+)\*\*/g, "*$1*");
    s = s.replace(/(^|\s)@([\w:-]+)/g, "$1@$2");
    s = s.replace(/@@TMATH_(\d+)@@/g, (_, idx) => mathSlots[Number(idx)] || "");
    return s;
  };

  const convertBody = (md: string): string => {
    const lines = String(md || "").split(/\r?\n/);
    const out: string[] = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // 代码块
      const fence = line.match(/^```(\S*)/);
      if (fence) {
        const lang = fence[1] || "";
        const code: string[] = [];
        i++;
        while (i < lines.length && !lines[i].startsWith("```")) {
          code.push(lines[i]);
          i++;
        }
        i++;
        out.push("```" + lang + "\n" + code.join("\n") + "\n```");
        continue;
      }

      // 块级公式 $$...$$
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
        out.push("$\n" + latexMathToTypst(mathLines.join("\n")) + "\n$");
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
        out.push(`#block(\n  fill: luma(245),\n  inset: 10pt,\n  radius: 4pt,\n  stroke: (left: 3pt + rgb("#2563eb")),\n  [*${escTyp(title)}*\\\n${inner.map(convertInline).join("\\\n")}]\n)`);
        continue;
      }

      // 水平分割线
      if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(line)) {
        out.push("#line(length: 100%, stroke: 0.5pt + luma(200))");
        i++;
        continue;
      }

      // Markdown 表格 -> Typst #table
      if (line.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|/.test(lines[i + 1])) {
        const splitRow = (r: string) => r.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
        const headers = splitRow(line);
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
          rows.push(splitRow(lines[i]));
          i++;
        }
        const cols = Math.max(1, headers.length);
        const cells = [
          ...headers.map((hCell) => `[*${convertInline(hCell)}*]`),
          ...rows.flatMap((r) => r.map((cCell) => `[${convertInline(cCell)}]`))
        ];
        out.push(`#table(\n  columns: ${cols},\n  inset: 6pt,\n  ${cells.join(", ")}\n)`);
        continue;
      }

      // 标题
      const h = line.match(/^(#{1,6})\s+(.+)$/);
      if (h) {
        const eqs = "=".repeat(h[1].length);
        out.push(`${eqs} ${h[2].trim()}`);
        i++;
        continue;
      }

      // 图片 ![[file]] 或 ![alt](path)
      const imgObs = line.trim().match(/^!\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/);
      if (imgObs) {
        const target = imgObs[1].trim();
        out.push(`#figure(\n  image("${target.replace(/"/g, '\\"')}", width: 85%),\n  caption: [${escTyp(path.basename(target))}],\n)`);
        i++;
        continue;
      }
      const imgMd = line.trim().match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
      if (imgMd) {
        out.push(`#figure(\n  image("${imgMd[2].trim().replace(/"/g, '\\"')}", width: 85%),\n  caption: [${escTyp(imgMd[1])}],\n)`);
        i++;
        continue;
      }

      // 引用 / Callout
      if (line.startsWith(">")) {
        const qLines: string[] = [];
        while (i < lines.length && lines[i].startsWith(">")) {
          qLines.push(lines[i].replace(/^>\s?/, ""));
          i++;
        }
        out.push(`#block(\n  fill: luma(245),\n  inset: 10pt,\n  radius: 4pt,\n  stroke: (left: 3pt + rgb("#2563eb")),\n  [${qLines.map(convertInline).join("\\\n")}]\n)`);
        continue;
      }

      // 列表
      if (/^\s*[-*+]\s+/.test(line)) {
        out.push(line.replace(/^(\s*)[-*+]\s+/, "$1- "));
        i++;
        continue;
      }
      if (/^\s*\d+\.\s+/.test(line)) {
        out.push(line.replace(/^(\s*)\d+\.\s+/, "$1+ "));
        i++;
        continue;
      }

      if (!line.trim()) {
        out.push("");
        i++;
        continue;
      }

      out.push(convertInline(line));
      i++;
    }
    return out.join("\n");
  };

  const headerLines = [
    `#set page(paper: "${meta.papersize || "a4"}", margin: (x: 22mm, y: 22mm), numbering: "1 / 1")`,
    `#set text(font: ("Noto Serif CJK SC", "Source Han Serif SC", "PingFang SC", "Linux Libertine", "Georgia"), size: 10.5pt, lang: "zh")`,
    `#set par(justify: true, leading: 0.72em)`,
    meta.numberSections ? `#set heading(numbering: "1.1")` : "",
    "",
    `#align(center)[`,
    `  #text(size: 20pt, weight: "bold")[${escTyp(meta.title)}]`,
    meta.subtitle ? `  #v(4pt)\n  #text(size: 12pt, fill: luma(90))[${escTyp(meta.subtitle)}]` : "",
    meta.author ? `  #v(8pt)\n  #text(size: 10.5pt)[${escTyp(meta.author)}${meta.date ? " · " + escTyp(meta.date) : ""}]` : "",
    `]`,
    meta.abstract
      ? `\n#block(fill: luma(248), inset: 10pt, radius: 4pt, width: 100%)[*摘要：* ${escTyp(meta.abstract)}]`
      : "",
    meta.toc ? `\n#outline(title: "目录", indent: auto)\n#pagebreak(weak: true)` : "",
    meta.twoColumn ? `\n#show: rest => columns(2, gutter: 14pt, rest)` : ""
  ]
    .filter(Boolean)
    .join("\n");

  const isBook = chapters.length > 1;
  const body = chapters
    .map((ch, idx) => {
      const prefix = isBook ? `${idx > 0 ? "#pagebreak()\n" : ""}= ${ch.title}\n\n` : "";
      return prefix + convertBody(ch.content);
    })
    .join("\n\n");

  const bibBlock = meta.bibFile ? `\n\n#bibliography("${meta.bibFile}")` : "";
  return headerLines + "\n\n" + body + bibBlock + "\n";
}

/** 调用系统 typst CLI 编译 .typ 为 .pdf 或 .svg */
export async function compileTypst(
  typstBin: string,
  typPath: string,
  outPath: string,
  rootDir?: string
): Promise<void> {
  const args = ["compile", typPath, outPath];
  if (rootDir) args.push("--root", rootDir);
  await execFileAsync(typstBin, args, { timeout: 45000 });
}

/** 渲染笔记内的 ```preview-typst 代码块（有本机 typst 时实时编译 SVG 内联预览） */
export async function renderTypstPreviewBlock(
  code: string,
  container: HTMLElement,
  plugin: any
): Promise<void> {
  container.empty();
  container.addClass("owb-run-block");
  const head = container.createDiv({ cls: "owb-run-head" });
  head.createSpan({ cls: "owb-run-lang", text: "typst" });
  const renderBtn = head.createEl("button", { cls: "owb-run-btn owb-run-primary", text: "编译预览" });
  const pre = container.createEl("pre", { cls: "owb-run-code" });
  pre.createEl("code", { text: code });
  const out = container.createDiv({ cls: "owb-run-out" });
  out.style.display = "none";

  renderBtn.addEventListener("click", async () => {
    const tc = detectToolchain({ typst: plugin?.settings?.typstBinary });
    if (!tc.typst) {
      out.style.display = "";
      out.setText("⚠️ 未检测到本机 typst CLI，请先安装 typst 并在设置中配置路径。");
      return;
    }
    const os = require("os") as typeof import("os");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "owb-typst-"));
    try {
      const typFile = path.join(tmpDir, "preview.typ");
      const svgFile = path.join(tmpDir, "preview-{p}.svg");
      const wrapped = `#set page(width: auto, height: auto, margin: 12pt)\n${code}`;
      fs.writeFileSync(typFile, wrapped, "utf8");
      await compileTypst(tc.typst, typFile, svgFile, plugin.getVaultBasePath?.() || tmpDir);
      const svgs = fs.readdirSync(tmpDir).filter((f) => f.endsWith(".svg")).sort();
      out.style.display = "";
      out.empty();
      const box = out.createDiv({ cls: "owb-run-media" });
      for (const f of svgs) {
        const svgWrap = box.createDiv({ cls: "owb-run-svg" });
        const svgRaw = fs.readFileSync(path.join(tmpDir, f), "utf8");
        try {
          const doc = new DOMParser().parseFromString(svgRaw, "image/svg+xml");
          if (doc.documentElement && doc.documentElement.nodeName.toLowerCase() === "svg") {
            svgWrap.appendChild(document.importNode(doc.documentElement, true));
          }
        } catch {
          svgWrap.createEl("pre", { text: svgRaw });
        }
      }
    } catch (err) {
      out.style.display = "";
      out.setText("❌ Typst 编译失败：" + ((err as Error)?.message || String(err)));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
}

/** 创建标准论文工程骨架（Typst 或 LaTeX，含 main 文件与 refs.bib） */
export async function createPaperProject(
  app: App,
  kind: "typst" | "latex",
  folderPath: string,
  title: string
): Promise<TFile> {
  const cleanDir = normalizePath(folderPath.replace(/^\/+|\/+$/g, ""));
  if (cleanDir && !app.vault.getAbstractFileByPath(cleanDir)) {
    await app.vault.createFolder(cleanDir);
  }
  const bibPath = normalizePath(`${cleanDir}/refs.bib`);
  if (!app.vault.getAbstractFileByPath(bibPath)) {
    await app.vault.create(
      bibPath,
      `@article{sample2026,\n  title={Sample Reference for ${title}},\n  author={Author, A.},\n  journal={Journal of Knowledge Engineering},\n  year={2026}\n}\n`
    );
  }

  if (kind === "typst") {
    const p = normalizePath(`${cleanDir}/paper.typ`);
    const content = buildTypstDocument(
      [
        {
          title,
          path: p,
          content: `# 引言\n\n在此撰写论文引言，可使用引用 @sample2026。\n\n## 核心公式\n\n$$\n\\mathcal{L}(\\theta) = \\frac{1}{N} \\sum_{i=1}^{N} (y_i - \\hat{y}_i)^2\n$$\n`
        }
      ],
      {
        title,
        author: "Author Name",
        abstract: "本文摘要……",
        toc: false,
        numberSections: true,
        twoColumn: false,
        bibFile: "refs.bib"
      }
    );
    return await app.vault.create(p, content);
  } else {
    const p = normalizePath(`${cleanDir}/paper.tex`);
    const content = `\\documentclass[a4paper,11pt]{ctexart}
\\usepackage{geometry}
\\geometry{margin=22mm}
\\usepackage{amsmath,amssymb,booktabs,graphicx,hyperref}

\\title{${title}}
\\author{Author Name}
\\date{\\today}

\\begin{document}
\\maketitle

\\begin{abstract}
在此撰写论文摘要。
\\end{abstract}

\\section{引言}
正文内容，支持公式与文献引用~\\cite{sample2026}。

\\begin{equation}
  \\mathcal{L}(\\theta) = \\frac{1}{N} \\sum_{i=1}^{N} (y_i - \\hat{y}_i)^2
\\end{equation}

\\bibliographystyle{plain}
\\bibliography{refs}
\\end{document}
`;
    return await app.vault.create(p, content);
  }
}


/** 提取 Markdown/LaTeX 中的引用 key (@citekey 或 \cite{key1,key2}) */
export function extractCiteKeys(text: string): string[] {
  const keys = new Set<string>();
  const noCode = String(text || "").replace(/```[\s\S]*?```/g, "");
  for (const m of noCode.matchAll(/\\cite[a-zA-Z]*\{([^}]+)\}/g)) {
    for (const k of m[1].split(",")) {
      const clean = k.trim();
      if (clean) keys.add(clean);
    }
  }
  for (const m of noCode.matchAll(/(^|\s)@([a-zA-Z][\w:-]*)/g)) {
    if (!/^(fig|tbl|sec|eq|vault_path|note_path|note_title|date)-?/.test(m[2])) {
      keys.add(m[2]);
    }
  }
  return [...keys];
}

/** 校验正文引用 key 是否在 .bib 内容中存在 */
export function checkBibReferences(text: string, bibContent: string): { used: string[]; defined: string[]; missing: string[] } {
  const used = extractCiteKeys(text);
  const defined = new Set<string>();
  for (const m of String(bibContent || "").matchAll(/@\w+\s*\{\s*([^,\s]+)\s*,/g)) {
    defined.add(m[1].trim());
  }
  const missing = used.filter((k) => !defined.has(k));
  return { used, defined: [...defined], missing };
}

/** 调用本机 ChkTeX 进行 LaTeX 静态语法检查 */
export async function runChktex(chktexBin: string, texFilePath: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync(chktexBin, ["-q", "-v0", texFilePath], { timeout: 15000 });
    return String(stdout || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  } catch (err: any) {
    const out = String((err && err.stdout) || "");
    if (out.trim()) return out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    throw err;
  }
}

/** 调用本机 latexindent 原地格式化 .tex 文件 */
export async function runLatexIndent(indentBin: string, texFilePath: string): Promise<void> {
  await execFileAsync(indentBin, ["-w", "-s", texFilePath], {
    cwd: path.dirname(texFilePath),
    timeout: 20000
  });
}
