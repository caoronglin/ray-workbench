"use strict";

import { Modal, setIcon, Notice, type App } from "obsidian";
import type { GitService } from "../services/gitService";

// ── BranchModal ──
class BranchModal extends Modal {
  onCreate: (name: string) => Promise<void> | void;

  constructor(app: App, onCreate: (name: string) => Promise<void> | void) {
    super(app);
    this.onCreate = onCreate;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("owb-modal");

    contentEl.createEl("h3", { text: "新建 Git 分支" });
    const input = contentEl.createEl("input", {
      cls: "owb-input",
      attr: { type: "text", placeholder: "例如：feat/notes-refactor" }
    });

    const actions = contentEl.createDiv({ cls: "owb-modal-actions" });
    const cancelBtn = actions.createEl("button", { text: "取消" });
    cancelBtn.addEventListener("click", () => this.close());

    const okBtn = actions.createEl("button", { cls: "mod-cta", text: "创建并切换" });
    const submit = async () => {
      const name = input.value.trim();
      if (!name) {
        new Notice("请输入分支名称");
        return;
      }
      okBtn.disabled = true;
      try {
        await this.onCreate(name);
        this.close();
      } catch (err) {
        new Notice((err as Error)?.message || String(err));
        okBtn.disabled = false;
      }
    };

    okBtn.addEventListener("click", submit);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") submit();
    });
    setTimeout(() => input.focus(), 20);
  }

  onClose() {
    this.contentEl.empty();
  }
}

export {
  BranchModal
};

// ── DiffModal ──
/**
 * Git Diff 语法高亮查看弹窗（按行安全渲染，零 innerHTML）。
 */
class DiffModal extends Modal {
  diffTitle: string;
  diffText: string;

  constructor(app: App, title: string, diffText: string) {
    super(app);
    this.diffTitle = title;
    this.diffText = diffText || "";
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("owb-diff-modal");

    contentEl.createEl("h3", { text: this.diffTitle });
    const pre = contentEl.createDiv({ cls: "owb-diff-container" });

    for (const line of this.diffText.split(/\r?\n/)) {
      let cls = "owb-diff-line";
      if (line.startsWith("+") && !line.startsWith("+++")) cls += " is-add";
      else if (line.startsWith("-") && !line.startsWith("---")) cls += " is-del";
      else if (line.startsWith("@@") || line.startsWith("diff --git")) cls += " is-hunk";
      pre.createDiv({ cls, text: line || " " });
    }
  }

  onClose() {
    this.contentEl.empty();
  }
}

export {
  DiffModal
};

// ── RemoteModal ──
/**
 * Git 远程仓库配置向导弹窗（查看/添加/修改/删除远程 URL + 绑定上游推送）。
 */
class RemoteModal extends Modal {
  gitService: GitService;
  currentBranch: string;
  onUpdated?: () => Promise<void> | void;

  constructor(app: App, gitService: GitService, currentBranch: string, onUpdated?: () => Promise<void> | void) {
    super(app);
    this.gitService = gitService;
    this.currentBranch = currentBranch || "main";
    this.onUpdated = onUpdated;
  }

  async onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("owb-modal");
    const headingEl = contentEl.createEl("h3", { cls: "owb-inline-icon" });
    setIcon(headingEl, "globe");
    headingEl.createSpan({ text: "Git 远程仓库配置" });

    const remotes = await this.gitService.listRemotes();
    const listWrap = contentEl.createDiv({ cls: "owb-remote-list" });
    if (!remotes.length) {
      listWrap.createDiv({ cls: "owb-muted", text: "暂未配置远程仓库（可在下方添加 origin）。" });
    } else {
      for (const r of remotes) {
        const row = listWrap.createDiv({ cls: "owb-remote-row" });
        row.createSpan({ cls: "owb-badge", text: r.name });
        row.createSpan({ cls: "owb-remote-url", text: r.url });
        const pushBtn = row.createEl("button", { cls: "owb-btn-sm", text: "绑定上游并推送" });
        pushBtn.addEventListener("click", async () => {
          pushBtn.disabled = true;
          try {
            await this.gitService.pushSetUpstream(r.name, this.currentBranch);
            new Notice(`已推送并绑定上游 ${r.name}/${this.currentBranch}`);
            if (this.onUpdated) await this.onUpdated();
          } catch (err) {
            new Notice((err as Error)?.message || String(err), 6000);
          } finally {
            pushBtn.disabled = false;
          }
        });
        const delBtn = row.createEl("button", { cls: "owb-btn-sm", text: "移除" });
        delBtn.addEventListener("click", async () => {
          try {
            await this.gitService.removeRemote(r.name);
            new Notice(`已移除远程 ${r.name}`);
            if (this.onUpdated) await this.onUpdated();
            await this.onOpen();
          } catch (err) {
            new Notice((err as Error)?.message || String(err));
          }
        });
      }
    }

    contentEl.createEl("h4", { text: "添加或更新远程仓库" });
    const nameInput = contentEl.createEl("input", {
      cls: "owb-input",
      attr: { type: "text", value: "origin", placeholder: "远程名（默认 origin）" }
    });
    const urlInput = contentEl.createEl("input", {
      cls: "owb-input",
      attr: {
        type: "text",
        style: "margin-top:8px",
        placeholder: "例如：git@github.com:user/vault.git 或 https://github.com/user/vault.git"
      }
    });

    const actions = contentEl.createDiv({ cls: "owb-modal-actions" });
    const closeBtn = actions.createEl("button", { text: "关闭" });
    closeBtn.addEventListener("click", () => this.close());

    const saveBtn = actions.createEl("button", { cls: "mod-cta", text: "保存远程配置" });
    saveBtn.addEventListener("click", async () => {
      const name = nameInput.value.trim() || "origin";
      const url = urlInput.value.trim();
      if (!url) {
        new Notice("请输入远程仓库 URL");
        return;
      }
      saveBtn.disabled = true;
      try {
        await this.gitService.setRemote(name, url);
        new Notice(`已保存远程 ${name}`);
        if (this.onUpdated) await this.onUpdated();
        await this.onOpen();
      } catch (err) {
        new Notice((err as Error)?.message || String(err));
      } finally {
        saveBtn.disabled = false;
      }
    });
  }

  onClose() {
    this.contentEl.empty();
  }
}

export {
  RemoteModal
};
