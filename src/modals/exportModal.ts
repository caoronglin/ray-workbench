"use strict";

import { Modal, Notice, Setting, type App, type TFile } from "obsidian";
import { exportWithQuarto, type QuartoEngine, type QuartoTheme } from "../services/quartoService";
import { VaultPathSuggest } from "../services/editorExtensions";

export class QuartoExportModal extends Modal {
  plugin: any;
  initialMode: "note" | "book";
  sourcePath: string;
  mode: "note" | "book";
  format: "pdf" | "html" | "typst" | "latex";
  theme: QuartoTheme;
  engine: QuartoEngine;
  papersize: "a4" | "letter";
  toc: boolean;
  numberSections: boolean;
  titleOverride: string;
  authorOverride: string;
  busy: boolean;

  constructor(app: App, plugin: any, initialMode: "note" | "book" = "note") {
    super(app);
    this.plugin = plugin;
    this.initialMode = initialMode;
    this.mode = initialMode;
    this.format = "pdf";
    const s = plugin.settings || {};
    this.theme = (s.quartoDefaultTheme as QuartoTheme) || (initialMode === "book" ? "book" : "academic");
    this.engine = (s.quartoDefaultEngine as QuartoEngine) || "auto";
    this.papersize = s.quartoPaperSize === "letter" ? "letter" : "a4";
    this.toc = true;
    this.numberSections = initialMode === "book";
    this.titleOverride = "";
    this.authorOverride = "";
    this.busy = false;

    const activeFile: TFile | null = app.workspace.getActiveFile() || plugin._lastActiveFile || null;
    if (initialMode === "book") {
      this.sourcePath = activeFile && activeFile.parent ? activeFile.parent.path : s.projectFolder || "notes";
    } else {
      this.sourcePath = activeFile ? activeFile.path : "";
    }
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("owb-export-modal");

    this.titleEl.setText("Quarto 出版级 PDF / 书本导出");

    new Setting(contentEl)
      .setName("导出模式")
      .setDesc("单篇笔记适合文章与讲义；书本模式会聚合整个目录（支持 _quarto.yml）生成带封面与章节号的完整书籍")
      .addDropdown((d) => {
        d.addOption("note", "当前笔记（Article）");
        d.addOption("book", "目录合集（Book 书本）");
        d.setValue(this.mode);
        d.onChange((v) => {
          this.mode = v as "note" | "book";
          if (this.mode === "book") {
            const f = this.app.workspace.getActiveFile() || this.plugin._lastActiveFile || null;
            if (f && f.parent && this.sourcePath.endsWith(".md")) {
              this.sourcePath = f.parent.path;
            }
            this.theme = "book";
            this.numberSections = true;
          } else {
            const f = this.app.workspace.getActiveFile() || this.plugin._lastActiveFile || null;
            if (f) this.sourcePath = f.path;
          }
          this.onOpen();
        });
      });

    new Setting(contentEl)
      .setName(this.mode === "book" ? "书本源目录" : "笔记路径")
      .setDesc(this.mode === "book" ? "库内文件夹路径（若存在 _quarto.yml 将自动读取章节顺序）" : "库内 .md 文件路径")
      .addText((t) => {
        t
          .setPlaceholder(this.mode === "book" ? "notes/my-book" : "notes/article.md")
          .setValue(this.sourcePath)
          .onChange((v) => {
            this.sourcePath = v.trim();
          });
        new VaultPathSuggest(this.app, t.inputEl, this.mode === "book" ? "folder" : "markdown");
      });

    new Setting(contentEl)
      .setName("目标格式")
      .addDropdown((d) => {
        d.addOption("pdf", "PDF 文档 (.pdf)");
        d.addOption("html", "出版级网页 (.html)");
        d.addOption("typst", "Typst 论文源码 (.typ)");
        d.addOption("latex", "LaTeX 论文源码 (.tex)");
        d.setValue(this.format);
        d.onChange((v) => {
          this.format = v as "pdf" | "html" | "typst" | "latex";
        });
      });

    new Setting(contentEl)
      .setName("排版主题")
      .addDropdown((d) => {
        d.addOption("academic", "Academic（学术蓝 · 无衬线）");
        d.addOption("book", "Book（经典书籍 · 衬线体 + 独立封面）");
        d.addOption("ieee", "IEEE（双栏学术论文）");
        d.addOption("minimal", "Minimal（极简黑白）");
        d.setValue(this.theme);
        d.onChange((v) => {
          this.theme = v as QuartoTheme;
        });
      });

    new Setting(contentEl)
      .setName("PDF 渲染引擎")
      .setDesc("Chromium/Electron 无需安装 TeX；LaTeX 适合公式密集的学术排版")
      .addDropdown((d) => {
        d.addOption("auto", "自动选择（优先 Chromium/Electron）");
        d.addOption("chromium", "Chromium / Electron printToPDF");
        d.addOption("typst", "Typst CLI（现代极速排版）");
        d.addOption("latex", "LaTeX（xelatex / pdflatex）");
        d.setValue(this.engine);
        d.onChange((v) => {
          this.engine = v as QuartoEngine;
        });
      });

    new Setting(contentEl)
      .setName("纸张尺寸")
      .addDropdown((d) => {
        d.addOption("a4", "A4");
        d.addOption("letter", "Letter");
        d.setValue(this.papersize);
        d.onChange((v) => {
          this.papersize = v as "a4" | "letter";
        });
      });

    new Setting(contentEl)
      .setName("覆盖标题（可选）")
      .addText((t) =>
        t.setPlaceholder("留空则读取 frontmatter / _quarto.yml").setValue(this.titleOverride).onChange((v) => {
          this.titleOverride = v.trim();
        })
      );

    new Setting(contentEl)
      .setName("作者（可选）")
      .addText((t) =>
        t.setPlaceholder("留空则读取 frontmatter").setValue(this.authorOverride).onChange((v) => {
          this.authorOverride = v.trim();
        })
      );

    new Setting(contentEl)
      .setName("自动生成目录 (TOC)")
      .addToggle((t) =>
        t.setValue(this.toc).onChange((v) => {
          this.toc = v;
        })
      );

    new Setting(contentEl)
      .setName("章节自动编号 (number-sections)")
      .addToggle((t) =>
        t.setValue(this.numberSections).onChange((v) => {
          this.numberSections = v;
        })
      );

    const statusEl = contentEl.createDiv({ cls: "owb-export-status owb-muted" });
    const foot = contentEl.createDiv({ cls: "owb-run-confirm" });
    const exportBtn = foot.createEl("button", { cls: "mod-cta", text: "开始导出" });
    const cancelBtn = foot.createEl("button", { text: "关闭" });
    cancelBtn.addEventListener("click", () => this.close());

    exportBtn.addEventListener("click", async () => {
      if (this.busy) return;
      if (!this.sourcePath) {
        new Notice("请先指定要导出的笔记或书本目录");
        return;
      }
      const basePath = this.plugin.getVaultBasePath();
      if (!basePath) {
        new Notice("当前环境无法获取本地 Vault 路径（仅支持桌面端）");
        return;
      }
      this.busy = true;
      exportBtn.setAttr("disabled", "disabled");
      exportBtn.setText("导出中…");
      statusEl.setText("准备中…");

      try {
        const res = await exportWithQuarto(this.app, basePath, this.sourcePath, {
          mode: this.mode,
          format: this.format,
          engine: this.engine,
          theme: this.theme,
          papersize: this.papersize,
          toc: this.toc,
          numberSections: this.numberSections,
          title: this.titleOverride || undefined,
          author: this.authorOverride || undefined,
          outputDir: this.plugin.settings.quartoOutputFolder || "vault/导出",
          latexBinary: this.plugin.settings.quartoLatexBinary || undefined,
          typstBinary: this.plugin.settings.typstBinary || undefined,
          onProgress: (msg) => statusEl.setText(msg)
        });

        statusEl.empty();
        statusEl.createSpan({
          text: `✅ 导出成功（${res.chaptersCount} 章节 · 引擎: ${res.engineUsed}）：${res.outputPath}`
        });
        const openRow = contentEl.createDiv({ cls: "owb-pomo-actions" });
        openRow.createEl("button", { cls: "owb-mini-btn", text: "打开导出文件" }).addEventListener("click", () => {
          try {
            const { shell } = require("electron");
            shell.openPath(res.outputPath);
          } catch {
            new Notice("请前往目录查看：" + res.outputPath);
          }
        });
        openRow.createEl("button", { cls: "owb-mini-btn", text: "定位所在目录" }).addEventListener("click", () => {
          try {
            const { shell } = require("electron");
            shell.showItemInFolder(res.outputPath);
          } catch {
            new Notice(res.outputPath);
          }
        });
        new Notice(`Quarto 导出完成：${res.outputPath}`, 6000);
      } catch (err) {
        statusEl.setText(`❌ 导出失败：${(err as Error)?.message}`);
        new Notice(`导出失败：${(err as Error)?.message}`, 7000);
      } finally {
        this.busy = false;
        exportBtn.removeAttribute("disabled");
        exportBtn.setText("开始导出");
      }
    });
  }
}
