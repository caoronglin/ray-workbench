"use strict";

import { Modal, setIcon, Notice, normalizePath, type App, type TFile } from "obsidian";
import { formatDate } from "../utils";
import { toggleTaskInFile } from "../services/vaultStats";

/**
 * 任务中心：全库未完成任务聚合 + 新建 + 勾选完成。
 * 勾选复用 vaultStats 的 toggleTaskInFile（原地改行，保持 frontmatter/列表上下文）。
 */

interface TaskRow {
  file: TFile;
  line: number;
  text: string;
  indent: number;
}

const MAX_SCAN = 300;

async function scanAllTasks(
  app: App,
  settings: { tasksScanFolders?: string; privacyFolder?: string }
): Promise<TaskRow[]> {
  const tasks: TaskRow[] = [];
  const files = app.vault.getMarkdownFiles();
  const folders = String(settings.tasksScanFolders || "").trim();
  const privacy = String(settings.privacyFolder || "").replace(/^\/+|\/+$/g, "");
  const cfgDir = ((app.vault as any).configDir || ".obsidian").replace(/^\/+|\/+$/g, "");

  for (const file of files) {
    const path = file.path;
    if (path.startsWith(cfgDir + "/") || path.startsWith(".trash/") || path.startsWith("4-存档/")) continue;
    if (privacy && (path === privacy || path.startsWith(privacy + "/"))) continue;
    if (folders) {
      const roots = folders.split(",").map((x) => x.trim()).filter(Boolean);
      if (roots.length && !roots.some((r) => path === r || path.startsWith(r + "/"))) continue;
    }
    let content;
    try {
      content = await app.vault.cachedRead(file);
    } catch (e) {
      continue;
    }
    let inFence = false;
    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.trim().startsWith("```")) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const m = line.match(/^(\s*)- \[ \] (.*)$/);
      if (m) {
        tasks.push({ file, line: i, text: m[2].trim(), indent: m[1].length });
        if (tasks.length >= MAX_SCAN) return tasks;
      }
    }
  }
  return tasks;
}

class TaskCenterModal extends Modal {
  plugin: import("obsidian").Plugin & {
    settings: { tasksPath?: string; privacyFolder?: string };
    refreshWorkbenchViews?: () => void;
  };
  filterText = "";

  constructor(app: App, plugin: TaskCenterModal["plugin"]) {
    super(app);
    this.plugin = plugin;
  }

  async onOpen() {
    await this.render();
  }

  async render() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("owb-task-modal");

    const headingEl = contentEl.createEl("h2", { cls: "owb-inline-icon" });
    setIcon(headingEl, "list-checks");
    headingEl.createSpan({ text: "任务中心" });

    // 新建行
    const addRow = contentEl.createDiv({ cls: "owb-task-add" });
    const input = addRow.createEl("input", {
      cls: "owb-rag-input",
      attr: { type: "text", placeholder: "新任务，回车保存到 " + (this.plugin.settings.tasksPath || "vault/任务.md") }
    });
    input.addEventListener("keydown", async (ev) => {
      if (ev.key !== "Enter") return;
      const text = input.value.trim();
      if (!text) return;
      try {
        await this.addTask(text);
        input.value = "";
        this.plugin.refreshWorkbenchViews?.();
        await this.render();
      } catch (err) {
        new Notice("写入失败：" + (err as Error)?.message);
      }
    });

    const filterRow = contentEl.createDiv({ cls: "owb-task-add" });
    const filterIn = filterRow.createEl("input", {
      cls: "owb-rag-input",
      attr: { type: "search", placeholder: "筛选任务关键字或目录…", value: this.filterText }
    });

    const tasks = await scanAllTasks(this.app, { privacyFolder: this.plugin.settings.privacyFolder });
    const count = contentEl.createDiv({
      cls: "owb-muted",
      text: tasks.length >= MAX_SCAN ? `仅显示前 ${MAX_SCAN} 条（全库更多）` : `全库未完成 ${tasks.length} 条`
    });
    const listWrap = contentEl.createDiv();

    const paintList = () => {
      listWrap.empty();
      const kw = this.filterText.trim().toLowerCase();
      const visible = kw
        ? tasks.filter((t) => t.text.toLowerCase().includes(kw) || t.file.path.toLowerCase().includes(kw))
        : tasks;
      count.setText(
        kw
          ? `筛选显示 ${visible.length} / ${tasks.length} 条`
          : tasks.length >= MAX_SCAN
            ? `仅显示前 ${MAX_SCAN} 条（全库更多）`
            : `全库未完成 ${tasks.length} 条`
      );
      if (!visible.length) {
        listWrap.createDiv({ cls: "owb-muted", text: kw ? "没有匹配该关键字的任务" : "🎉 没有待办任务" });
        return;
      }

      const groups = new Map<string, TaskRow[]>();
      for (const t of visible) {
        const g = t.file.parent ? t.file.parent.path || "(根目录)" : "(根目录)";
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g)!.push(t);
      }

      for (const [folder, list] of groups) {
        const section = listWrap.createDiv({ cls: "owb-task-group" });
        section.createDiv({
          cls: "owb-task-folder",
          text: `${folder} (${list.length})`
        });
        for (const t of list) {
          const row = section.createDiv({ cls: "owb-task-row" });
          row.style.paddingLeft = String(4 + Math.min(t.indent, 8) * 6) + "px";
          const cb = row.createEl("input", { attr: { type: "checkbox" } });
          cb.addEventListener("change", async () => {
            try {
              await toggleTaskInFile(this.app, t.file, t.line);
              new Notice("✓ 已完成：" + t.text.slice(0, 30));
              this.plugin.refreshWorkbenchViews?.();
              await this.render();
            } catch (err) {
              new Notice("更新失败：" + (err as Error)?.message);
              await this.render();
            }
          });
          const link = row.createEl("a", { cls: "owb-link", text: t.text.slice(0, 64) });
          link.addEventListener("click", () => this.app.workspace.getLeaf(false).openFile(t.file));
        }
      }
    };

    filterIn.addEventListener("input", () => {
      this.filterText = filterIn.value;
      paintList();
    });
    paintList();
  }

  async addTask(text: string): Promise<void> {
    const tasksPath = String(this.plugin.settings.tasksPath || "vault/任务.md");
    const target = normalizePath(tasksPath);
    let file = this.app.vault.getAbstractFileByPath(target);
    let existing: import("obsidian").TFile | null =
      file && (file as import("obsidian").TFile).extension === "md"
        ? (file as import("obsidian").TFile)
        : null;
    const line = `- [ ] ${text}`;
    if (!existing) {
      const folder = target.slice(0, target.lastIndexOf("/"));
      if (folder && !this.app.vault.getAbstractFileByPath(normalizePath(folder))) {
        await this.app.vault.createFolder(normalizePath(folder));
      }
      const today = formatDate(new Date(), "YYYY-MM-DD");
      await this.app.vault.create(
        target,
        `---\ntags: [tasks]\ncreated: ${today}\n---\n\n# 任务\n\n${line}\n`
      );
    } else {
      await this.app.vault.process(existing, (old: string) => {
        // 插在 frontmatter 之后 / 标题之后，无则置顶
        const lines = old.split("\n");
        let at = 0;
        if (lines[0] === "---") {
          const end = lines.indexOf("---", 1);
          if (end > 0) at = end + 1;
        }
        lines.splice(at, 0, line);
        return lines.join("\n");
      });
    }
    new Notice("已记录：" + text.slice(0, 30));
  }
}

export {
  TaskCenterModal,
  scanAllTasks
};
