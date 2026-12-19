"use strict";

import { Modal, setIcon, Notice, normalizePath, type App, type Plugin, type TFile } from "obsidian";
import { formatDate, insertCaptureLine } from "../utils";

let lastSavedTags: string[] = [];

/**
 * 快速闪念弹窗：
 *   - 自动捕获编辑器选中文本作为摘录
 *   - 支持切换目标：闪念收件箱 (inbox.md) 或今日日记
 *   - 记忆上次标签，支持 Ctrl/Cmd+Enter 保存关闭，Ctrl/Cmd+Shift+Enter 保存并继续记下一条
 */
class QuickCaptureModal extends Modal {
  plugin: Plugin & {
    settings: Record<string, any>;
    isFeatureEnabled(k: string): boolean;
    decide(s: Record<string, unknown>, q: Record<string, unknown>): Promise<{ answers: Record<string, { value: unknown; confidence: number | null }> }>;
    refreshWorkbenchViews(): void;
  };
  selectedTags: Set<string>;
  targetMode: "inbox" | "daily";
  initialText: string;

  constructor(app: App, plugin: QuickCaptureModal["plugin"], initialText = "") {
    super(app);
    this.plugin = plugin;
    this.selectedTags = new Set(lastSavedTags);
    this.targetMode = "inbox";
    this.initialText = initialText;
  }

  resolveTargetPath(): string {
    if (this.targetMode === "daily") {
      const folder = String(this.plugin.settings.dailyFolder || "vault/日记").replace(/^\/+|\/+$/g, "");
      const fmt = String(this.plugin.settings.dailyDateFormat || "YYYY-MM-DD");
      const name = formatDate(new Date(), fmt);
      return normalizePath(folder ? `${folder}/${name}.md` : `${name}.md`);
    }
    return normalizePath(String(this.plugin.settings.inboxPath || "inbox.md"));
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("owb-modal");

    const headingEl = contentEl.createEl("h3", { cls: "owb-inline-icon" });
    setIcon(headingEl, "zap");
    headingEl.createSpan({ text: "快速闪念" });

    // 目标切换（收件箱 / 今日日记）
    const targetRow = contentEl.createDiv({ cls: "owb-tag-row" });
    const inboxChip = targetRow.createEl("button", {
      cls: `owb-chip ${this.targetMode === "inbox" ? "is-active" : ""}`,
      text: "📥 闪念收件箱",
      attr: { type: "button" }
    });
    const dailyChip = targetRow.createEl("button", {
      cls: `owb-chip ${this.targetMode === "daily" ? "is-active" : ""}`,
      text: "📅 今日日记",
      attr: { type: "button" }
    });
    const targetHint = contentEl.createEl("p", {
      cls: "owb-muted",
      text: `写入目标：${this.resolveTargetPath()}`
    });
    const switchTarget = (mode: "inbox" | "daily") => {
      this.targetMode = mode;
      inboxChip.toggleClass("is-active", mode === "inbox");
      dailyChip.toggleClass("is-active", mode === "daily");
      targetHint.setText(`写入目标：${this.resolveTargetPath()}`);
    };
    inboxChip.addEventListener("click", () => switchTarget("inbox"));
    dailyChip.addEventListener("click", () => switchTarget("daily"));

    const textarea = contentEl.createEl("textarea", {
      cls: "owb-textarea",
      attr: {
        rows: "4",
        placeholder: "输入灵感、待办或摘录...（Ctrl/Cmd+Enter 保存，Ctrl/Cmd+Shift+Enter 连记下一条）"
      }
    });

    // 优先使用传入的选中文本，其次自动带入当前编辑器选中文本
    if (this.initialText && this.initialText.trim()) {
      textarea.value = this.initialText.trim();
    } else {
      try {
        const leaf = this.app.workspace.getMostRecentLeaf();
        const sel = (leaf?.view as any)?.editor?.getSelection?.();
        if (typeof sel === "string" && sel.trim()) {
          textarea.value = sel.trim();
        }
      } catch {
        /* ignore */
      }
    }

    const tagRow = contentEl.createDiv({ cls: "owb-tag-row" });
    for (const tag of ["#闪念", "#待整理", "#重要", "#灵感", "#待办"]) {
      const chip = tagRow.createEl("button", {
        cls: `owb-chip ${this.selectedTags.has(tag) ? "is-active" : ""}`,
        text: tag,
        attr: { type: "button" }
      });
      chip.addEventListener("click", () => {
        if (this.selectedTags.has(tag)) {
          this.selectedTags.delete(tag);
          chip.removeClass("is-active");
        } else {
          this.selectedTags.add(tag);
          chip.addClass("is-active");
        }
      });
    }

    const actions = contentEl.createDiv({ cls: "owb-modal-actions" });
    const cancelBtn = actions.createEl("button", { text: "取消" });
    cancelBtn.addEventListener("click", () => this.close());

    const nextBtn = actions.createEl("button", { text: "保存并继续" });
    const submitBtn = actions.createEl("button", { cls: "mod-cta", text: "保存并关闭" });

    const doSave = async (keepOpen: boolean) => {
      const raw = textarea.value.trim();
      if (!raw) {
        new Notice("请输入闪念内容");
        return;
      }
      submitBtn.disabled = true;
      nextBtn.disabled = true;
      try {
        lastSavedTags = [...this.selectedTags];
        await this.saveCapture(raw);
        new Notice(`已保存到 ${this.resolveTargetPath()}`);
        if (keepOpen) {
          textarea.value = "";
          submitBtn.disabled = false;
          nextBtn.disabled = false;
          textarea.focus();
        } else {
          this.close();
        }
      } catch (err) {
        new Notice(`保存失败：${(err as Error)?.message || err}`);
        submitBtn.disabled = false;
        nextBtn.disabled = false;
      }
    };

    submitBtn.addEventListener("click", () => doSave(false));
    nextBtn.addEventListener("click", () => doSave(true));
    textarea.addEventListener("keydown", (evt) => {
      if ((evt.ctrlKey || evt.metaKey) && evt.key === "Enter") {
        evt.preventDefault();
        doSave(evt.shiftKey);
      }
    });

    setTimeout(() => textarea.focus(), 20);
  }

  async saveCapture(text: string): Promise<void> {
    const normPath = this.resolveTargetPath();
    const captureInsertMode = this.targetMode === "daily" ? "bottom" : String(this.plugin.settings.captureInsertMode || "top");
    const captureTimeFormat = String(this.plugin.settings.captureTimeFormat || "HH:mm");
    const stamp = formatDate(new Date(), captureTimeFormat || "HH:mm");
    const suffix = this.selectedTags.size ? ` ${[...this.selectedTags].join(" ")}` : "";
    const isTodo = this.selectedTags.has("#待办");
    const line = isTodo ? `- [ ] ${stamp} ${text}${suffix}` : `- ${stamp} - ${text}${suffix}`;

    const existingAbs = this.app.vault.getAbstractFileByPath(normPath);
    const existing = existingAbs && (existingAbs as TFile).extension === "md" ? (existingAbs as TFile) : null;
    if (!existing) {
      const parentDir = normPath.includes("/") ? normPath.slice(0, normPath.lastIndexOf("/")) : "";
      if (parentDir && !this.app.vault.getAbstractFileByPath(parentDir)) {
        await this.app.vault.createFolder(parentDir);
      }
      const initial =
        this.targetMode === "daily"
          ? `---\ntags: [daily]\n---\n\n# ${formatDate(new Date(), "YYYY-MM-DD")}\n\n## 📝 记录\n\n${line}\n`
          : `---\ntags: [inbox]\n---\n\n${line}\n`;
      await this.app.vault.create(normPath, initial);
    } else {
      await this.app.vault.process(existing, (content) => insertCaptureLine(content, line, captureInsertMode));
    }
    this.plugin.refreshWorkbenchViews();

    if (this.plugin.settings.decisionAutoClassify !== false && this.plugin.isFeatureEnabled("decision")) {
      this.classifyInBackground(text);
    }
  }

  async classifyInBackground(text: string): Promise<void> {
    try {
      const floor = Number(this.plugin.settings.decisionConfidenceFloor);
      const floorNum = Number.isFinite(floor) && floor > 0 ? floor : 0.6;
      const { answers } = await this.plugin.decide(
        { message: text },
        {
          area: {
            type: "choice",
            instructions: "这条闪念最该归入哪个知识区？",
            criteria: {
              study: "课程与学习笔记",
              project: "某个项目或实验的一部分",
              reference: "文献与参考资料",
              life: "生活事务，与知识库无关",
              inbox: "还没想清楚，先留在收件箱"
            }
          }
        }
      );
      const a = answers && answers.area;
      if (!a || a.confidence == null || a.confidence < floorNum) return;
      new Notice(`决策建议：归入「${a.value}」（置信度 ${(a.confidence * 100).toFixed(0)}%）`, 6000);
    } catch (e) {
      console.debug("[workbench] 决策归类跳过:", (e as Error)?.message);
    }
  }

  onClose() {
    this.contentEl.empty();
  }
}

export {
  QuickCaptureModal
};
