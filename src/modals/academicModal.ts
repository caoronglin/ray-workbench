"use strict";

import { Modal, Notice, Setting, type App } from "obsidian";
import {
  FORMULA_SNIPPETS,
  createPaperProject,
  detectToolchain,
  latexMathToTypst,
  validateFormulasAndEnvs,
  checkBibReferences,
  runChktex,
  runLatexIndent
} from "../services/academicService";

export class AcademicModal extends Modal {
  plugin: any;
  activeTab: "formula" | "validate" | "project";
  syntaxMode: "latex" | "typst";
  converterInput: string;

  constructor(app: App, plugin: any, initialTab: "formula" | "validate" | "project" = "formula") {
    super(app);
    this.plugin = plugin;
    this.activeTab = initialTab;
    this.syntaxMode = "latex";
    this.converterInput = "\\frac{1}{N} \\sum_{i=1}^{N} (y_i - \\hat{y}_i)^2";
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("owb-academic-modal");
    this.titleEl.setText("学术排版工作台 · Typst / LaTeX / 公式助手");

    const tabs = contentEl.createDiv({ cls: "owb-tab-row" });
    const mkTab = (id: "formula" | "validate" | "project", label: string) => {
      const btn = tabs.createEl("button", {
        cls: this.activeTab === id ? "mod-cta owb-mini-btn" : "owb-mini-btn",
        text: label
      });
      btn.addEventListener("click", () => {
        this.activeTab = id;
        this.onOpen();
      });
    };
    mkTab("formula", "公式模板与互转");
    mkTab("validate", "公式静态校验");
    mkTab("project", "论文工程 & 工具链");

    const body = contentEl.createDiv({ cls: "owb-academic-body" });
    if (this.activeTab === "formula") this.renderFormulaTab(body);
    else if (this.activeTab === "validate") this.renderValidateTab(body);
    else this.renderProjectTab(body);
  }

  insertAtCursor(snippet: string): void {
    const leaf = this.app.workspace.getMostRecentLeaf();
    const editor = leaf && (leaf.view as any)?.editor;
    if (!editor) {
      navigator.clipboard?.writeText(snippet).catch(() => {});
      new Notice("当前未聚焦编辑器，已复制公式到剪贴板");
      return;
    }
    editor.replaceSelection(snippet + "\n");
    new Notice("已插入公式到当前光标处");
    this.close();
  }

  renderFormulaTab(body: HTMLElement): void {
    const bar = body.createDiv({ cls: "owb-pomo-actions" });
    bar.createSpan({ cls: "owb-muted", text: "插入语法：" });
    const latexBtn = bar.createEl("button", {
      cls: this.syntaxMode === "latex" ? "mod-cta owb-mini-btn" : "owb-mini-btn",
      text: "LaTeX ($ / $$)"
    });
    const typstBtn = bar.createEl("button", {
      cls: this.syntaxMode === "typst" ? "mod-cta owb-mini-btn" : "owb-mini-btn",
      text: "Typst ($ ... $)"
    });
    latexBtn.addEventListener("click", () => {
      this.syntaxMode = "latex";
      this.onOpen();
    });
    typstBtn.addEventListener("click", () => {
      this.syntaxMode = "typst";
      this.onOpen();
    });

    // 实时 LaTeX -> Typst 互转器
    const convBox = body.createDiv({ cls: "owb-conv-box" });
    convBox.createDiv({ cls: "owb-card-title", text: "LaTeX → Typst 数学语法即时转换" });
    const ta = convBox.createEl("textarea", { cls: "owb-conv-input" });
    ta.rows = 2;
    ta.value = this.converterInput;
    const outPre = convBox.createEl("pre", { cls: "owb-run-code" });
    outPre.setText(latexMathToTypst(this.converterInput));
    ta.addEventListener("input", () => {
      this.converterInput = ta.value;
      outPre.setText(latexMathToTypst(ta.value));
    });
    const convBtns = convBox.createDiv({ cls: "owb-pomo-actions" });
    convBtns.createEl("button", { cls: "owb-mini-btn", text: "插入 Typst 公式" }).addEventListener("click", () => {
      this.insertAtCursor(`$ ${latexMathToTypst(this.converterInput)} $`);
    });

    // 模板库
    for (const item of FORMULA_SNIPPETS) {
      const card = body.createDiv({ cls: "owb-snippet-card" });
      const head = card.createDiv({ cls: "owb-card-title-row" });
      head.createSpan({ text: `${item.category} · ${item.title}` });
      head.createEl("button", { cls: "owb-mini-btn mod-cta", text: "插入" }).addEventListener("click", () => {
        this.insertAtCursor(this.syntaxMode === "typst" ? item.typst : item.latex);
      });
      const pre = card.createEl("pre", { cls: "owb-run-code" });
      pre.setText(this.syntaxMode === "typst" ? item.typst : item.latex);
    }
  }

  async renderValidateTab(body: HTMLElement): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!file || file.extension !== "md") {
      body.createDiv({ cls: "owb-muted", text: "请先打开一篇 Markdown 笔记再运行公式校验。" });
      return;
    }
    const text = await this.app.vault.read(file);
    const issues = validateFormulasAndEnvs(text);
    body.createEl("p", {
      text: `当前笔记：${file.path} · 检查结果：${issues.length ? `发现 ${issues.length} 处问题` : "✅ 所有公式与环境均已正确闭合"}`
    });
    if (issues.length) {
      const ul = body.createEl("ul", { cls: "owb-list" });
      for (const is of issues) {
        ul.createEl("li", { text: `⚠️ ${is.message}` });
      }
    }

    // 检查同目录 refs.bib 参考文献一致性
    const dir = file.parent ? file.parent.path : "";
    const bibPath = dir ? `${dir}/refs.bib` : "refs.bib";
    const bibFile = this.app.vault.getAbstractFileByPath(bibPath);
    if (bibFile && !(bibFile as any).children) {
      const bibText = await this.app.vault.read(bibFile as any);
      const bibRes = checkBibReferences(text, bibText);
      const bibBox = body.createDiv({ cls: "owb-conv-box" });
      bibBox.createDiv({
        cls: "owb-card-title",
        text: `参考文献校验 (${bibPath}) · 引用 ${bibRes.used.length} 处 / 库内 ${bibRes.defined.length} 条`
      });
      if (bibRes.missing.length) {
        bibBox.createDiv({ cls: "owb-run-status-err", text: `⚠️ 缺失 BibTeX 条目：${bibRes.missing.join(", ")}` });
      } else {
        bibBox.createDiv({ cls: "owb-run-status-ok", text: "✅ 所有引用 key 均在 refs.bib 中定义" });
      }
    }

    // 若本机安装了 chktex / latexindent，提供工具链操作
    const s = this.plugin.settings || {};
    const tc = detectToolchain({ typst: s.typstBinary, texlab: s.texlabBinary, latex: s.quartoLatexBinary });
    const basePath = this.plugin.getVaultBasePath?.();
    if (basePath && (tc.chktex || tc.latexindent)) {
      const row = body.createDiv({ cls: "owb-pomo-actions" });
      const texFile = file.path.replace(/\.md$/i, ".tex");
      const absTex = require("path").join(basePath, texFile);
      if (tc.chktex && require("fs").existsSync(absTex)) {
        row.createEl("button", { cls: "owb-mini-btn", text: "运行 ChkTeX 检查" }).addEventListener("click", async () => {
          try {
            const warns = await runChktex(tc.chktex!, absTex);
            new Notice(warns.length ? `ChkTeX 发现 ${warns.length} 条提示` : "✅ ChkTeX 未发现问题", 6000);
          } catch (e) {
            new Notice("ChkTeX 失败：" + (e as Error)?.message);
          }
        });
      }
      if (tc.latexindent && require("fs").existsSync(absTex)) {
        row.createEl("button", { cls: "owb-mini-btn", text: "latexindent 格式化 .tex" }).addEventListener("click", async () => {
          try {
            await runLatexIndent(tc.latexindent!, absTex);
            new Notice("✅ 已格式化 " + texFile);
          } catch (e) {
            new Notice("格式化失败：" + (e as Error)?.message);
          }
        });
      }
    }
  }

  renderProjectTab(body: HTMLElement): void {
    const s = this.plugin.settings || {};
    const tc = detectToolchain({ typst: s.typstBinary, texlab: s.texlabBinary, latex: s.quartoLatexBinary });
    const rows: Array<[string, string | null, string]> = [
      ["Typst CLI", tc.typst, "用于 .typ 编译 PDF/SVG"],
      ["XeLaTeX", tc.xelatex, "推荐中文学术论文编译"],
      ["pdfLaTeX", tc.pdflatex, "英文/传统 LaTeX 编译"],
      ["LuaLaTeX", tc.lualatex, "现代字体与宏包编译"],
      ["TexLab LSP", tc.texlab, "LaTeX 语言服务与补全"],
      ["ChkTeX", tc.chktex, "LaTeX 静态语法检查"],
      ["latexindent", tc.latexindent, "LaTeX 代码格式化"]
    ];

    const table = body.createEl("table", { cls: "owb-tc-table" });
    const tbody = table.createEl("tbody");
    for (const [name, bin, desc] of rows) {
      const tr = tbody.createEl("tr");
      tr.createEl("td", { text: name });
      tr.createEl("td", { text: bin ? `✅ ${bin}` : "⚪ 未检测到" });
      tr.createEl("td", { cls: "owb-muted", text: desc });
    }

    let projFolder = "vault/论文/paper-demo";
    let projTitle = "学术论文标题";
    let projKind: "typst" | "latex" = tc.typst ? "typst" : "latex";

    new Setting(body)
      .setName("新建论文工程类型")
      .addDropdown((d) => {
        d.addOption("typst", "Typst 工程 (paper.typ + refs.bib)");
        d.addOption("latex", "LaTeX 工程 (paper.tex + refs.bib)");
        d.setValue(projKind);
        d.onChange((v) => {
          projKind = v as "typst" | "latex";
        });
      });

    new Setting(body)
      .setName("工程目录")
      .addText((t) =>
        t.setValue(projFolder).onChange((v) => {
          projFolder = v.trim();
        })
      );

    new Setting(body)
      .setName("论文标题")
      .addText((t) =>
        t.setValue(projTitle).onChange((v) => {
          projTitle = v.trim();
        })
      );

    const acts = body.createDiv({ cls: "owb-pomo-actions" });
    acts.createEl("button", { cls: "mod-cta", text: "生成论文工程" }).addEventListener("click", async () => {
      try {
        const f = await createPaperProject(this.app, projKind, projFolder, projTitle);
        new Notice(`已创建论文工程：${f.path}`);
        await this.app.workspace.getLeaf(false).openFile(f);
        this.close();
      } catch (e) {
        new Notice("创建失败：" + (e as Error)?.message);
      }
    });
    acts.createEl("button", { text: "打开 Quarto / Typst / LaTeX 导出" }).addEventListener("click", () => {
      this.close();
      this.plugin.openQuartoExportModal("note");
    });
  }
}
