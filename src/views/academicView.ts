"use strict";

import { ItemView, Notice } from "obsidian";
import { VIEW_TYPE_ACADEMIC } from "../constants";
import { renderSubNav } from "./subNav";
import {
  FORMULA_SNIPPETS,
  checkBibReferences,
  createPaperProject,
  detectToolchain,
  latexMathToTypst,
  validateFormulasAndEnvs
} from "../services/academicService";

export class AcademicView extends ItemView {
  plugin: any;
  converterInput: string;

  constructor(leaf: import("obsidian").WorkspaceLeaf, plugin: any) {
    super(leaf);
    this.plugin = plugin;
    this.converterInput = "\\frac{1}{N} \\sum_{i=1}^{N} (y_i - \\hat{y}_i)^2";
  }

  getViewType(): string {
    return VIEW_TYPE_ACADEMIC;
  }

  getDisplayText(): string {
    return "学术出版";
  }

  getIcon(): string {
    return "sigma";
  }

  async onOpen(): Promise<void> {
    await this.render();
  }

  async onClose(): Promise<void> {
    this.contentEl.empty();
  }

  async render(): Promise<void> {
    const root = this.contentEl;
    const prevScroll = root.scrollTop;
    root.empty();
    root.addClass("owb-subview");
    renderSubNav(root, this.plugin, "academic");

    if (!this.plugin.isFeatureEnabled("academicTypeset")) {
      root.createDiv({ cls: "owb-empty", text: "学术论文与公式排版模块已在设置中关闭。" });
      return;
    }

    const s = this.plugin.settings || {};
    const tc = detectToolchain({ typst: s.typstBinary, texlab: s.texlabBinary, latex: s.quartoLatexBinary });

    // 顶部栏
    const head = root.createDiv({ cls: "owb-card" });
    const titleRow = head.createDiv({ cls: "owb-card-title-row" });
    titleRow.createDiv({ cls: "owb-card-title", text: "学术写作与出版子页面 · Typst / LaTeX / Quarto" });
    const navActs = titleRow.createDiv({ cls: "owb-pomo-actions" });
    navActs.createEl("button", { cls: "owb-mini-btn mod-cta", text: "导出当前笔记 PDF" }).addEventListener("click", () =>
      this.plugin.openQuartoExportModal("note")
    );
    navActs.createEl("button", { cls: "owb-mini-btn", text: "打包目录书本" }).addEventListener("click", () =>
      this.plugin.openQuartoExportModal("book")
    );
    navActs.createEl("button", { cls: "owb-mini-btn", text: "返回主工作台" }).addEventListener("click", () =>
      this.plugin.activateWorkbenchView()
    );
    head.createDiv({
      cls: "owb-muted",
      text: `Typst: ${tc.typst ? "✅" : "⚪"} · XeLaTeX: ${tc.xelatex ? "✅" : "⚪"} · pdfLaTeX: ${tc.pdflatex ? "✅" : "⚪"} · TexLab: ${tc.texlab ? "✅" : "⚪"}`
    });

    // 1. 当前笔记联动校验（公式闭合 + BibTeX 引用）
    const activeFile = this.app.workspace.getActiveFile() || this.plugin._lastActiveFile;
    const valCard = root.createDiv({ cls: "owb-card" });
    valCard.createDiv({ cls: "owb-card-title", text: "实时论文体检（当前笔记联动）" });
    if (!activeFile || activeFile.extension !== "md") {
      valCard.createDiv({ cls: "owb-muted", text: "打开一篇 Markdown 笔记即可自动检测公式闭合与 BibTeX 引用。" });
    } else {
      const content = await this.app.vault.cachedRead(activeFile);
      const issues = validateFormulasAndEnvs(content);
      valCard.createEl("p", {
        text: `笔记：${activeFile.path} · 公式校验：${issues.length ? `⚠️ ${issues.length} 处未闭合` : "✅ 全部闭合"}`
      });
      if (issues.length) {
        const ul = valCard.createEl("ul", { cls: "owb-list" });
        for (const it of issues.slice(0, 8)) ul.createEl("li", { text: it.message });
      }
      const dir = activeFile.parent ? activeFile.parent.path : "";
      const bibPath = dir ? `${dir}/refs.bib` : "refs.bib";
      const bibFile = this.app.vault.getAbstractFileByPath(bibPath);
      if (bibFile && !(bibFile as any).children) {
        const bibRes = checkBibReferences(content, await this.app.vault.cachedRead(bibFile as any));
        valCard.createDiv({
          cls: bibRes.missing.length ? "owb-run-status-err" : "owb-run-status-ok",
          text: bibRes.missing.length
            ? `⚠️ ${bibPath} 缺失引用：${bibRes.missing.join(", ")}`
            : `✅ ${bibPath} 引用完整（共引用 ${bibRes.used.length} 处）`
        });
      }
    }

    // 2. LaTeX -> Typst 数学转换与公式模板
    const convCard = root.createDiv({ cls: "owb-card" });
    convCard.createDiv({ cls: "owb-card-title", text: "LaTeX ↔ Typst 公式排版助手" });
    const ta = convCard.createEl("textarea", { cls: "owb-conv-input" });
    ta.rows = 2;
    ta.value = this.converterInput;
    const outPre = convCard.createEl("pre", { cls: "owb-run-code" });
    outPre.setText(latexMathToTypst(this.converterInput));
    ta.addEventListener("input", () => {
      this.converterInput = ta.value;
      outPre.setText(latexMathToTypst(ta.value));
    });

    const tplList = convCard.createDiv({ cls: "owb-pomo-actions" });
    for (const sn of FORMULA_SNIPPETS) {
      tplList.createEl("button", { cls: "owb-mini-btn", text: `复制 ${sn.title}` }).addEventListener("click", async () => {
        await navigator.clipboard?.writeText(sn.latex);
        new Notice(`已复制公式模板：${sn.title}`);
      });
    }

    // 3. 快速新建论文工程
    const projCard = root.createDiv({ cls: "owb-card" });
    projCard.createDiv({ cls: "owb-card-title", text: "一键生成论文工程骨架" });
    const acts = projCard.createDiv({ cls: "owb-pomo-actions" });
    acts.createEl("button", { cls: "owb-mini-btn mod-cta", text: "新建 Typst 论文工程" }).addEventListener("click", async () => {
      const f = await createPaperProject(this.app, "typst", `vault/论文/typst-${Date.now().toString().slice(-4)}`, "Typst 论文标题");
      await this.app.workspace.getLeaf(false).openFile(f);
      new Notice(`已创建：${f.path}`);
    });
    acts.createEl("button", { cls: "owb-mini-btn", text: "新建 LaTeX 论文工程" }).addEventListener("click", async () => {
      const f = await createPaperProject(this.app, "latex", `vault/论文/latex-${Date.now().toString().slice(-4)}`, "LaTeX 论文标题");
      await this.app.workspace.getLeaf(false).openFile(f);
      new Notice(`已创建：${f.path}`);
    });

    if (prevScroll > 0) requestAnimationFrame(() => { root.scrollTop = prevScroll; });
  }
}
