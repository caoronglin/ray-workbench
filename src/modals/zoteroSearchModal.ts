"use strict";

import { Modal, Notice, type App, type Plugin } from "obsidian";
import {
  searchItems,
  toCitation,
  formatCitation,
  exportBibTeX,
  isConfigured,
  type ZoteroItem,
  type CitationStyle
} from "../services/zoteroService";

/**
 * Zotero 搜索弹窗（ZotFlow 增强版）：
 *   Enter → 搜索（支持云 API + Zotero 桌面本地 API 回退）
 *   支持引用格式切换：Author-Year / Pandoc [@key] / Wikilink [[@key]] / Footnote [^key] / LaTeX \cite{key}
 *   「导入文献笔记」→ 生成含 citekey 的结构化 md
 *   「复制 BibTeX」→ 复制到剪贴板
 */
export class ZoteroSearchModal extends Modal {
  plugin: Plugin & {
    settings: Record<string, any>;
    saveSettings?: () => Promise<void>;
    decide(s: Record<string, unknown>, q: Record<string, unknown>): Promise<{ answers: Record<string, { value: unknown; confidence: number | null }> }>;
  };
  results: ZoteroItem[] | null;
  selected: ZoteroItem | null;
  busy: boolean;
  lastSource: string;

  constructor(app: App, plugin: ZoteroSearchModal["plugin"]) {
    super(app);
    this.plugin = plugin;
    this.results = null;
    this.selected = null;
    this.busy = false;
    this.lastSource = "";
  }

  async onOpen(): Promise<void> {
    this.render();
    setTimeout(() => {
      const input = this.contentEl.querySelector("input");
      if (input) input.focus();
    }, 30);
  }

  onClose(): void {
    this.contentEl.empty();
  }

  render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("owb-zot-modal");

    if (!isConfigured(this.plugin.settings)) {
      contentEl.createEl("h2", { text: "Zotero 搜索" });
      const box = contentEl.createDiv({ cls: "owb-empty-slot" });
      box.createSpan({ text: "未配置 API Key 或本地端点" });
      contentEl.createDiv({
        cls: "owb-muted",
        text: "可在「设置 → Zotero」填入 API Key 与用户 ID，或保持「本地 API 回退」开启并运行 Zotero 桌面客户端。"
      });
      return;
    }

    const bar = contentEl.createDiv({ cls: "owb-rag-inline" });
    const input = bar.createEl("input", {
      attr: { type: "text", placeholder: "标题 / 作者 / 关键词，回车搜索 Zotero 库…" }
    });
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") this.doSearch((input as HTMLInputElement).value);
    });

    const styleSelect = bar.createEl("select", { cls: "dropdown" });
    const styles: Array<[CitationStyle, string]> = [
      ["author-year", "Author (Year)"],
      ["pandoc", "Pandoc [@key]"],
      ["wikilink", "Wikilink [[@key]]"],
      ["footnote", "Footnote [^key]"],
      ["latex", "LaTeX \\cite{key}"]
    ];
    const currentStyle = (this.plugin.settings.zoteroCitationStyle || "author-year") as CitationStyle;
    for (const [val, label] of styles) {
      const opt = styleSelect.createEl("option", { value: val, text: label });
      if (val === currentStyle) opt.selected = true;
    }
    styleSelect.addEventListener("change", async () => {
      this.plugin.settings.zoteroCitationStyle = styleSelect.value as CitationStyle;
      if (typeof this.plugin.saveSettings === "function") await this.plugin.saveSettings();
    });

    bar.createEl("button", { cls: "mod-cta", text: "搜索" }).addEventListener("click", () =>
      this.doSearch((input as HTMLInputElement).value)
    );

    if (this.lastSource) {
      contentEl.createDiv({
        cls: "owb-muted",
        text: `数据源：${this.lastSource === "local" ? "Zotero 桌面本地 API (127.0.0.1:23119)" : "Zotero Cloud Web API v3"}`
      });
    }

    if (this.busy) {
      const sk = contentEl.createDiv({ cls: "owb-skeleton-box" });
      for (let i = 0; i < 4; i++) sk.createDiv({ cls: "owb-skeleton-line", attr: { style: `width:${[96, 84, 90, 76][i]}%` } });
      return;
    }

    if (!this.results) return;

    if (!this.results.length) {
      this.slot(contentEl, "没有匹配的条目");
      return;
    }

    const list = contentEl.createDiv({ cls: "owb-att-body" });
    for (const item of this.results) {
      const row = list.createDiv({ cls: "owb-base-row" });
      const cite = row.createSpan({ cls: "owb-link owb-zot-cite", text: toCitation(item) });
      cite.addEventListener("click", () => {
        this.selected = item;
        this.insertCitation(item);
      });
      const t = row.createSpan({ cls: "owb-zot-title", text: (item.title || "").slice(0, 60) });
      t.addEventListener("click", () => {
        this.selected = item;
        this.render();
      });
      if (item.publicationTitle) {
        row.createSpan({ cls: "owb-muted", text: " · " + item.publicationTitle.slice(0, 24) });
      }
    }

    // 选中条目操作区
    if (this.selected) {
      const acts = contentEl.createDiv({ cls: "owb-att-foot" });
      acts.createEl("button", { cls: "mod-cta", text: "插入引用" }).addEventListener("click", () =>
        this.insertCitation(this.selected!)
      );
      acts.createEl("button", { text: "导入文献笔记" }).addEventListener("click", async () => {
        try {
          const { importItemAsNote } = await import("../services/zoteroService");
          const folder = String(this.plugin.settings.zoteroImportFolder || "vault/文献笔记");
          const res = await importItemAsNote(this.app, this.selected!, folder);
          this.app.workspace.getLeaf(false).openFile(res.file);
          this.close();
        } catch (e) {
          new Notice("导入失败：" + (e as Error)?.message, 7000);
        }
      });
      acts.createEl("button", { text: "复制 BibTeX" }).addEventListener("click", async () => {
        try {
          const bib = await exportBibTeX([this.selected!.key], this.plugin.settings);
          await navigator.clipboard.writeText(bib);
          new Notice("BibTeX 已复制到剪贴板");
        } catch (e) {
          new Notice("BibTeX 失败：" + (e as Error)?.message, 7000);
        }
      });
      if (this.selected.abstractNote) {
        const ab = contentEl.createDiv({ cls: "owb-zot-abstract" });
        ab.setText(this.selected.abstractNote.slice(0, 400) + (this.selected.abstractNote.length > 400 ? "…" : ""));
      }
    }
  }

  slot(container: HTMLElement, text: string): void {
    container.createDiv({ cls: "owb-empty-slot" }).createSpan({ text });
  }

  insertCitation(item: ZoteroItem): void {
    const leaf = this.app.workspace.getMostRecentLeaf();
    const ed = leaf && leaf.view
      ? (leaf.view as unknown as { editor?: { replaceSelection(t: string): void } }).editor
      : null;
    if (!ed) {
      new Notice("先打开一篇笔记再插入引用");
      return;
    }
    const style = (this.plugin.settings.zoteroCitationStyle || "author-year") as CitationStyle;
    const text = formatCitation(item, style);
    ed.replaceSelection(text);
    new Notice(`已插入引用：${text}`);
    this.close();
  }

  async doSearch(query: string): Promise<void> {
    const q = String(query || "").trim();
    if (!q) return;
    this.busy = true;
    this.render();
    try {
      const res = await searchItems(q, this.plugin.settings);
      this.results = res.items;
      this.lastSource = res.source || "";
      this.selected = null;
    } catch (e) {
      new Notice("搜索失败：" + (e as Error)?.message, 8000);
      this.results = [];
    }
    this.busy = false;
    this.render();
  }
}
