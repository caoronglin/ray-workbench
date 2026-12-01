"use strict";

import { ItemView, Notice, setIcon } from "obsidian";
import { VIEW_TYPE_FEISHU } from "../constants";
import { renderSubNav } from "./subNav";
import {
  buildDailyBriefMarkdown,
  createFeishuTask,
  getTenantAccessToken,
  listFeishuOkrs,
  notifyFeishu,
  pullFeishuDocToVault,
  pushGoalProgressToFeishu,
  pushNoteToFeishuDoc,
  syncBitableToMarkdown,
  syncFeishuTasksToVault
} from "../services/feishuService";
import { collectWorkbenchData } from "../services/vaultStats";
import { goalProgress, loadGoalTree } from "../services/goalService";

export class FeishuView extends ItemView {
  plugin: any;
  docInput: string;
  bitableApp: string;
  bitableTable: string;
  busy: boolean;
  lastLog: string;

  constructor(leaf: import("obsidian").WorkspaceLeaf, plugin: any) {
    super(leaf);
    this.plugin = plugin;
    this.docInput = "";
    this.bitableApp = plugin.settings?.feishuBitableAppToken || "";
    this.bitableTable = plugin.settings?.feishuBitableTableId || "";
    this.busy = false;
    this.lastLog = "";
  }

  getViewType(): string {
    return VIEW_TYPE_FEISHU;
  }

  getDisplayText(): string {
    return "飞书协同";
  }

  getIcon(): string {
    return "send";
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
    renderSubNav(root, this.plugin, "feishu");

    if (!this.plugin.isFeatureEnabled("feishuSync")) {
      root.createDiv({ cls: "owb-empty", text: "飞书协同模块已在设置中关闭。" });
      return;
    }

    const s = this.plugin.settings || {};
    const hasApp = Boolean(s.feishuAppId && s.feishuAppSecret);
    const hasWebhook = Boolean(s.feishuWebhookUrl);

    // 顶部状态栏
    const head = root.createDiv({ cls: "owb-card" });
    const titleRow = head.createDiv({ cls: "owb-card-title-row" });
    const titleWrap = titleRow.createDiv({ cls: "owb-card-title", text: "飞书协同工作台 (Feishu / Lark)" });
    setIcon(titleWrap.createSpan({ cls: "owb-sub-icon" }), "send");
    titleRow.createEl("button", { cls: "owb-mini-btn", text: "返回主工作台" }).addEventListener("click", () =>
      this.plugin.activateWorkbenchView()
    );

    const statusRow = head.createDiv({ cls: "owb-pomo-actions" });
    statusRow.createSpan({
      cls: "owb-muted",
      text: `自建应用：${hasApp ? "✅ 已配置" : "⚪ 未配置"} · Webhook：${hasWebhook ? "✅ 已配置" : "⚪ 未配置"}`
    });
    statusRow.createEl("button", { cls: "owb-mini-btn", text: "测试连接" }).addEventListener("click", async () => {
      const checks: string[] = [];
      if (hasApp) {
        try {
          await getTenantAccessToken(s);
          checks.push("自建应用 Token ✅");
        } catch (e) {
          checks.push("自建应用 ❌ " + (e as Error)?.message);
        }
      }
      if (hasWebhook) {
        try {
          await notifyFeishu(s, "Obsidian Workbench 连接测试", "飞书 Webhook 通道连通正常。", "blue");
          checks.push("Webhook 推送 ✅");
        } catch (e) {
          checks.push("Webhook ❌ " + (e as Error)?.message);
        }
      }
      this.lastLog = checks.length ? checks.join(" · ") : "请先在插件设置中填写飞书 App 或 Webhook";
      new Notice(this.lastLog, 6000);
      await this.render();
    });
    if (this.lastLog) {
      head.createDiv({ cls: "owb-export-status", text: this.lastLog });
    }

    // 1. 当前笔记联动：推送到飞书云文档 / 推送到飞书群
    const activeFile = this.app.workspace.getActiveFile() || this.plugin._lastActiveFile;
    const noteCard = root.createDiv({ cls: "owb-card" });
    noteCard.createDiv({ cls: "owb-card-title", text: "当前笔记联动" });
    if (!activeFile || activeFile.extension !== "md") {
      noteCard.createDiv({ cls: "owb-muted", text: "打开任意 Markdown 笔记后，可在此一键同步至飞书云文档或推送到飞书群。" });
    } else {
      const cache = this.app.metadataCache.getFileCache(activeFile);
      const docUrl = cache?.frontmatter?.feishu_url;
      noteCard.createEl("p", {
        text: `当前笔记：${activeFile.path}${docUrl ? `（已关联飞书文档）` : ""}`
      });
      const row = noteCard.createDiv({ cls: "owb-pomo-actions" });
      row.createEl("button", { cls: "mod-cta owb-mini-btn", text: "推送创建飞书云文档" }).addEventListener("click", async () => {
        if (this.busy) return;
        this.busy = true;
        try {
          const res = await pushNoteToFeishuDoc(this.app, activeFile, s);
          this.lastLog = `✅ 已同步《${activeFile.basename}》到飞书云文档（${res.blockCount} 块）：${res.url}`;
          new Notice("已推送至飞书云文档并回写 frontmatter");
          await this.render();
        } catch (e) {
          this.lastLog = `❌ 推送失败：${(e as Error)?.message}`;
          new Notice(this.lastLog, 6000);
          await this.render();
        } finally {
          this.busy = false;
        }
      });
      row.createEl("button", { cls: "owb-mini-btn", text: "发送笔记摘要到飞书群" }).addEventListener("click", async () => {
        try {
          const txt = await this.app.vault.cachedRead(activeFile);
          const preview = txt.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").slice(0, 500);
          await notifyFeishu(s, `笔记分享：${activeFile.basename}`, preview + (txt.length > 500 ? "\n…" : ""), "blue");
          this.lastLog = `✅ 已将《${activeFile.basename}》摘要卡片推送到飞书`;
          new Notice("已发送飞书卡片");
          await this.render();
        } catch (e) {
          new Notice("发送失败：" + (e as Error)?.message, 6000);
        }
      });
      if (docUrl) {
        row.createEl("a", { cls: "owb-mini-btn", text: "打开云文档", attr: { href: docUrl } });
      }
      const docId = cache?.frontmatter?.feishu_doc_id;
      if (docId) {
        row.createEl("button", { cls: "owb-mini-btn", text: "拉取关联云文档" }).addEventListener("click", async () => {
          if (this.busy) return;
          this.busy = true;
          try {
            const res = await pullFeishuDocToVault(this.app, String(docId), s);
            this.lastLog = `✅ 已同步关联文档《${res.title}》→ ${res.file.path}`;
            new Notice(`已拉取更新：${res.file.path}`);
            await this.render();
          } catch (e) {
            new Notice("拉取失败：" + (e as Error)?.message, 6000);
          } finally {
            this.busy = false;
          }
        });
      }
    }

    // 2. 工作台 & 番茄钟联动：一键推送每日知识简报
    const briefCard = root.createDiv({ cls: "owb-card" });
    briefCard.createDiv({ cls: "owb-card-title", text: "工作台联动 · 每日简报" });
    briefCard.createDiv({ cls: "owb-muted", text: "聚合工作台今日新建/更新笔记、待办任务与番茄钟专注统计，发送飞书互动卡片。" });
    const briefActs = briefCard.createDiv({ cls: "owb-pomo-actions" });
    briefActs.createEl("button", { cls: "mod-cta owb-mini-btn", text: "推送今日知识简报" }).addEventListener("click", async () => {
      try {
        const data = await collectWorkbenchData(this.app, s);
        const pomo = this.plugin.pomodoro ? this.plugin.pomodoro.getTodayStats() : { sessions: 0, minutes: 0 };
        const md = buildDailyBriefMarkdown(data, pomo);
        await notifyFeishu(s, "Obsidian 每日知识工作台简报", md, "green");
        this.lastLog = "✅ 已推送今日知识简报到飞书";
        new Notice("每日简报已推送到飞书");
        await this.render();
      } catch (e) {
        new Notice("简报推送失败：" + (e as Error)?.message, 6000);
      }
    });

    // 3. 从飞书云文档拉取到本地 Vault
    const pullCard = root.createDiv({ cls: "owb-card" });
    pullCard.createDiv({ cls: "owb-card-title", text: "拉取飞书云文档到本地" });
    const pullRow = pullCard.createDiv({ cls: "owb-rag-inline" });
    const docIn = pullRow.createEl("input", {
      attr: { type: "text", placeholder: "粘贴飞书云文档 URL 或 Document ID", value: this.docInput }
    });
    docIn.addEventListener("input", () => {
      this.docInput = docIn.value.trim();
    });
    pullRow.createEl("button", { cls: "mod-cta", text: "拉取保存" }).addEventListener("click", async () => {
      try {
        const res = await pullFeishuDocToVault(this.app, this.docInput, s);
        this.lastLog = `✅ 已拉取飞书文档《${res.title}》→ ${res.file.path}`;
        new Notice(`已保存：${res.file.path}`);
        await this.app.workspace.getLeaf(false).openFile(res.file);
        await this.render();
      } catch (e) {
        new Notice("拉取失败：" + (e as Error)?.message, 6000);
      }
    });

    // 4. 飞书多维表格同步
    const bitCard = root.createDiv({ cls: "owb-card" });
    bitCard.createDiv({ cls: "owb-card-title", text: "飞书多维表格 (Bitable) 同步" });
    const bitGrid = bitCard.createDiv({ cls: "owb-rag-inline" });
    const appIn = bitGrid.createEl("input", {
      attr: { type: "text", placeholder: "Bitable App Token", value: this.bitableApp }
    });
    const tblIn = bitGrid.createEl("input", {
      attr: { type: "text", placeholder: "Table ID", value: this.bitableTable }
    });
    appIn.addEventListener("input", () => {
      this.bitableApp = appIn.value.trim();
      if (this.plugin.settings) {
        this.plugin.settings.feishuBitableAppToken = this.bitableApp;
        this.plugin.saveSettings?.();
      }
    });
    tblIn.addEventListener("input", () => {
      this.bitableTable = tblIn.value.trim();
      if (this.plugin.settings) {
        this.plugin.settings.feishuBitableTableId = this.bitableTable;
        this.plugin.saveSettings?.();
      }
    });
    bitGrid.createEl("button", { cls: "mod-cta", text: "同步为 Markdown 表" }).addEventListener("click", async () => {
      try {
        const res = await syncBitableToMarkdown(this.app, this.bitableApp, this.bitableTable, s);
        this.lastLog = `✅ 已同步 ${res.rowCount} 条多维表格记录 → ${res.file.path}`;
        new Notice(`已同步 ${res.rowCount} 条记录`);
        await this.app.workspace.getLeaf(false).openFile(res.file);
        await this.render();
      } catch (e) {
        new Notice("同步失败：" + (e as Error)?.message, 6000);
      }
    });

    // 5. 飞书任务同步 (Task v2)
    const taskCard = root.createDiv({ cls: "owb-card" });
    taskCard.createDiv({ cls: "owb-card-title", text: "飞书任务管理联动 (Task v2)" });
    const taskRow = taskCard.createDiv({ cls: "owb-rag-inline" });
    const newTaskIn = taskRow.createEl("input", {
      attr: { type: "text", placeholder: "输入任务标题，一键创建到飞书任务…" }
    });
    taskRow.createEl("button", { cls: "mod-cta", text: "创建飞书任务" }).addEventListener("click", async () => {
      const title = newTaskIn.value.trim();
      if (!title) return;
      try {
        const res = await createFeishuTask(s, title);
        newTaskIn.value = "";
        this.lastLog = `✅ 已创建飞书任务：${res.summary}`;
        new Notice(this.lastLog);
        await this.render();
      } catch (e) {
        new Notice("创建飞书任务失败：" + (e as Error)?.message, 6000);
      }
    });
    taskRow.createEl("button", { text: "拉取飞书任务到本地" }).addEventListener("click", async () => {
      try {
        const res = await syncFeishuTasksToVault(this.app, s);
        this.lastLog = `✅ 飞书任务同步完成：共 ${res.total} 条未完成，新增 ${res.added} 条 → ${res.file.path}`;
        new Notice(this.lastLog, 6000);
        this.plugin.refreshWorkbenchViews?.();
        await this.render();
      } catch (e) {
        new Notice("同步飞书任务失败：" + (e as Error)?.message, 6000);
      }
    });

    // 6. 飞书 OKR 与年度目标联动
    const okrCard = root.createDiv({ cls: "owb-card" });
    okrCard.createDiv({ cls: "owb-card-title", text: "飞书 OKR 与年度目标联动" });
    okrCard.createDiv({
      cls: "owb-muted",
      text: "可将本地年=月=周=日目标进度推送至飞书，或拉取飞书 OKR。"
    });
    const okrActs = okrCard.createDiv({ cls: "owb-pomo-actions" });
    okrActs.createEl("button", { cls: "mod-cta owb-mini-btn", text: "推送年度目标进度卡片" }).addEventListener("click", async () => {
      try {
        const year = new Date().getFullYear();
        const tree = await loadGoalTree(this.app, year, s.goalFolder);
        if (!tree) {
          new Notice(`未找到 ${year} 年目标文件，请先创建年度目标`);
          return;
        }
        const pr = goalProgress(tree);
        await pushGoalProgressToFeishu(s, year, pr, tree.dayTasks.filter((t) => !t.done));
        this.lastLog = `✅ 已推送 ${year} 年度目标进度到飞书`;
        new Notice(this.lastLog);
        await this.render();
      } catch (e) {
        new Notice("目标进度推送失败：" + (e as Error)?.message, 6000);
      }
    });
    okrActs.createEl("button", { cls: "owb-mini-btn", text: "拉取飞书 OKR 概览" }).addEventListener("click", async () => {
      try {
        const okrs = await listFeishuOkrs(s);
        this.lastLog = okrs.length
          ? `✅ 已获取 ${okrs.length} 个飞书 Objective：${okrs.slice(0, 3).map((o) => `${o.title} (${o.progress}%)`).join("；")}`
          : "当前账号下暂无飞书 OKR 记录";
        new Notice(this.lastLog, 6000);
        await this.render();
      } catch (e) {
        new Notice("拉取飞书 OKR 失败：" + (e as Error)?.message, 6000);
      }
    });

    if (prevScroll > 0) requestAnimationFrame(() => { root.scrollTop = prevScroll; });
  }
}
