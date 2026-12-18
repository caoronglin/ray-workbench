"use strict";

import { ItemView, type WorkspaceLeaf } from "obsidian";

/**
 * 旧子页面视图类型的兼容占位（v4.8 起「学术出版 / 飞书协同 / 语义检索 / 题库闪卡」改为弹窗 Modal）。
 *
 * 用户工作区里可能还保存着这些旧视图类型（owb-quiz-view 等）的标签页；
 * 若不注册，Obsidian 会显示「找不到视图」。这里注册一个占位视图：
 *   - 打开时自动弹出对应功能的新弹窗
 *   - 页面上提示旧标签页可以关闭，并给一个「再次打开弹窗」按钮
 */
export class LegacyRedirectView extends ItemView {
  plugin: any;
  _viewType: string;
  _label: string;
  _opener: () => void;

  constructor(leaf: WorkspaceLeaf, plugin: any, viewType: string, label: string, opener: () => void) {
    super(leaf);
    this.plugin = plugin;
    this._viewType = viewType;
    this._label = label;
    this._opener = opener;
  }

  getViewType(): string {
    return this._viewType;
  }

  getDisplayText(): string {
    return this._label;
  }

  getIcon(): string {
    return "external-link";
  }

  async onOpen(): Promise<void> {
    try {
      this._opener();
    } catch {
      /* 弹窗打开失败不阻塞占位提示 */
    }
    const root = this.contentEl;
    root.empty();
    root.addClass("owb-subview");
    const card = root.createDiv({ cls: "owb-card" });
    card.createDiv({ cls: "owb-card-title", text: `「${this._label}」已改为弹窗` });
    card.createDiv({
      cls: "owb-muted",
      text: "弹窗已为你打开。这个旧子页面标签页可以关闭；之后可从工作台按钮或命令面板再次打开。"
    });
    card.createEl("button", { cls: "owb-mini-btn", text: "再次打开弹窗" }).addEventListener("click", () => this._opener());
  }

  async onClose(): Promise<void> {
    this.contentEl.empty();
  }
}
