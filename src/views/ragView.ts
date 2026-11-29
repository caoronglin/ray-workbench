"use strict";

import { ItemView, MarkdownRenderer, Notice, SearchComponent, type TFile } from "obsidian";
import { VIEW_TYPE_RAG } from "../constants";
import { renderSubNav } from "./subNav";

export class RagView extends ItemView {
  plugin: any;
  query: string;
  busy: boolean;
  results: Array<{ chunk: { path: string; heading: string; text: string }; score: number }> | null;
  error: string;
  qaAnswer: string;

  constructor(leaf: import("obsidian").WorkspaceLeaf, plugin: any) {
    super(leaf);
    this.plugin = plugin;
    this.query = "";
    this.busy = false;
    this.results = null;
    this.error = "";
    this.qaAnswer = "";
  }

  getViewType(): string {
    return VIEW_TYPE_RAG;
  }

  getDisplayText(): string {
    return "语义检索";
  }

  getIcon(): string {
    return "search";
  }

  async onOpen(): Promise<void> {
    await this.render();
  }

  async onClose(): Promise<void> {
    this.contentEl.empty();
  }

  async render(): Promise<void> {
    const root = this.contentEl;
    root.empty();
    root.addClass("owb-subview");
    renderSubNav(root, this.plugin, "rag");

    if (!this.plugin.isFeatureEnabled("ragSearch")) {
      root.createDiv({ cls: "owb-empty", text: "AI RAG 语义检索模块已在设置中关闭。" });
      return;
    }

    const card = root.createDiv({ cls: "owb-card" });
    const head = card.createDiv({ cls: "owb-card-title-row" });
    head.createDiv({ cls: "owb-card-title", text: "全库语义检索与知识图谱" });
    head.createEl("button", { cls: "owb-mini-btn", text: "返回主工作台" }).addEventListener("click", () =>
      this.plugin.activateWorkbenchView()
    );

    const stat = this.plugin.rag?.indexStat?.() || { built: false, chunks: 0 };
    card.createDiv({
      cls: "owb-muted",
      text: stat.built ? `索引就绪：${stat.files} 篇笔记 / ${stat.chunks} 个向量块 (${stat.model})` : "索引尚未构建"
    });

    const bar = card.createDiv({ cls: "owb-rag-inline" });
    const searchComp = new SearchComponent(bar);
    searchComp.setPlaceholder('支持 "精确短语" -排除词 .md path:目录 或自然语言检索…');
    searchComp.setValue(this.query);
    searchComp.onChange((val) => { this.query = val; });
    const input = searchComp.inputEl;
    const doSearch = async () => {
      const q = input.value.trim();
      if (!q) return;
      this.query = q;
      this.busy = true;
      this.error = "";
    this.qaAnswer = "";
      await this.render();
      try {
        this.results = await this.plugin.rag.search(q, { topK: 30, topN: 10 });
      } catch (e) {
        this.error = (e as Error)?.message;
      } finally {
        this.busy = false;
        await this.render();
      }
    };
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") doSearch();
    });
    bar.createEl("button", { cls: "mod-cta", text: "语义搜索" }).addEventListener("click", doSearch);
    bar.createEl("button", { text: "✨ 溯源问答" }).addEventListener("click", async () => {
      const q = input.value.trim();
      if (!q) return;
      this.query = q;
      this.busy = true;
      this.error = "";
      this.qaAnswer = "";
      await this.render();
      try {
        const qa = await this.plugin.rag.askWithCitations(q, { topN: 6 });
        this.qaAnswer = qa.answer;
      } catch (e) {
        this.error = (e as Error)?.message;
      } finally {
        this.busy = false;
        await this.render();
      }
    });

    const acts = card.createDiv({ cls: "owb-pomo-actions" });
    acts.createEl("button", { cls: "owb-mini-btn", text: "构建/更新索引" }).addEventListener("click", async () => {
      await this.plugin.buildRagIndex();
      await this.render();
    });
    acts.createEl("button", { cls: "owb-mini-btn", text: "生成知识图谱笔记" }).addEventListener("click", () =>
      this.plugin.buildGraphNote()
    );

    if (this.busy) {
      root.createDiv({ cls: "owb-card owb-muted", text: "正在向量检索并重排…" });
      return;
    }
    if (this.error) {
      root.createDiv({ cls: "owb-card owb-run-status-err", text: this.error });
      return;
    }
    if (this.qaAnswer) {
      const ansCard = root.createDiv({ cls: "owb-card" });
      ansCard.createDiv({ cls: "owb-card-title", text: "✨ 知识库溯源回答" });
      const ansBody = ansCard.createDiv({ cls: "owb-rag-snippet markdown-rendered" });
      if (MarkdownRenderer && typeof MarkdownRenderer.render === "function") {
        await MarkdownRenderer.render(this.app, this.qaAnswer, ansBody, "", this);
      } else {
        ansBody.setText(this.qaAnswer);
      }
    }
    if (this.results) {
      if (!this.results.length) {
        root.createDiv({ cls: "owb-card owb-muted", text: "未找到匹配段落" });
        return;
      }
      for (const r of this.results) {
        const hit = root.createDiv({ cls: "owb-card owb-rag-hit" });
        const top = hit.createDiv({ cls: "owb-rag-hit-head" });
        top.createEl("a", {
          cls: "owb-link",
          text: `${r.chunk.path}${r.chunk.heading ? " · #" + r.chunk.heading : ""}`
        }).addEventListener("click", () => {
          const f = this.app.vault.getAbstractFileByPath(r.chunk.path);
          if (f && (f as TFile).extension) this.app.workspace.getLeaf(false).openFile(f as TFile);
        });
        top.createSpan({ cls: "owb-muted", text: `${Math.round(r.score * 100)}%` });
        hit.createDiv({ cls: "owb-rag-snippet", text: r.chunk.text });
      }
    }
  }
}
