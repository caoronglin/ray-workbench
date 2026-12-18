"use strict";

import { FuzzySuggestModal, setIcon, Modal, Notice, renderResults, type App, type FuzzyMatch, type TFile } from "obsidian";
import { diagnoseVault, ensureSafeGitignore } from "../services/doctorService";

// ── DoctorModal ──
class DoctorModal extends Modal {
  plugin: any;

  constructor(app: App, plugin: any) {
    super(app);
    this.plugin = plugin;
  }

  async onOpen(): Promise<void> {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("owb-modal");
    const headingEl = contentEl.createEl("h3", { cls: "owb-inline-icon" });
    setIcon(headingEl, "stethoscope");
    headingEl.createSpan({ text: "Vault 健康体检报告" });

    const basePath = this.plugin.getVaultBasePath();
    if (!basePath) {
      contentEl.createEl("p", { text: "无法获取本地 Vault 路径，跳过体检。" });
      return;
    }

    const listEl = contentEl.createDiv({ cls: "owb-doctor-list" });
    listEl.createEl("p", { cls: "owb-muted", text: "正在扫描配置与 Git 安全规则..." });

    const issues = await diagnoseVault(basePath, this.plugin.gitService);
    listEl.empty();

    if (!issues.length) {
      listEl.createDiv({
        cls: "owb-doctor-ok",
        text: "全部检查通过：无悬空 CSS、无错误快捷键格式、Git 敏感凭证已受保护。"
      });
      return;
    }

    for (const iss of issues) {
      const row = listEl.createDiv({ cls: `owb-doctor-item is-${iss.severity}` });
      row.createSpan({ cls: "owb-badge", text: iss.severity.toUpperCase() });
      row.createSpan({ cls: "owb-doctor-msg", text: iss.message });

      if (iss.code === "GITIGNORE_INCOMPLETE") {
        const fixBtn = row.createEl("button", { cls: "owb-btn-sm", text: "一键补全 .gitignore" });
        fixBtn.addEventListener("click", () => {
          const added = ensureSafeGitignore(basePath);
          new Notice(added ? "已写入推荐 .gitignore 保护规则" : "规则已存在");
          this.onOpen();
        });
      }
    }
  }

  onClose() {
    this.contentEl.empty();
  }
}

export {
  DoctorModal
};

// ── CommandPaletteModal ──
export interface PaletteAction {
  id: string;
  category: string;
  title: string;
  desc: string;
  run: () => void | Promise<void>;
}

/**
 * Workbench 全功能速览导航器（FuzzySuggestModal）：
 * 聚合所有子页面、弹窗与高频工作流，支持拼音/关键词模糊搜索直达。
 */
export class CommandPaletteModal extends FuzzySuggestModal<PaletteAction> {
  plugin: any;

  constructor(app: App, plugin: any) {
    super(app);
    this.plugin = plugin;
    this.setPlaceholder("搜索 Workbench 功能：日记、闪念、PDF导出、飞书、公式、番茄钟、Git…");
  }

  getItems(): PaletteAction[] {
    const p = this.plugin;
    const items: PaletteAction[] = [];
    const add = (feature: string | null, category: string, id: string, title: string, desc: string, run: () => void | Promise<void>) => {
      if (feature && !p.isFeatureEnabled(feature)) return;
      items.push({ id, category, title, desc, run });
    };

    add("workbench", "工作台", "wb", "打开个人知识工作台", "仪表盘、热力日历、今日行动与写作字数", () => p.activateWorkbenchView());
    add("dailyJournal", "日记", "daily-0", "打开今日日记", "快速打开或创建今天的日记笔记", () => p.openDailyNote(0));
    add("dailyJournal", "日记", "daily-1", "打开昨日日记", "回顾昨天的记录与专注流水", () => p.openDailyNote(-1));
    add("quickCapture", "记录", "capture", "快速闪念 (Quick Capture)", "记录灵感并保留 frontmatter", () => p.openQuickCapture());
    add("tasks", "任务", "tasks", "打开任务中心", "聚合全库待办并新建任务", () => p.openTaskCenter());
    add("pomodoro", "专注", "pomo-fs", "番茄钟全屏沉浸模式", "大号环形倒计时（空格暂停 / Esc 退出）", () => p.openPomodoroFullscreen());

    add("quartoExport", "出版导出", "exp-note", "Quarto 导出当前笔记 (PDF / HTML / Typst / LaTeX)", "将当前笔记渲染为出版级文档", () => p.openQuartoExportModal("note"));
    add("quartoExport", "出版导出", "exp-book", "Quarto 导出目录书本 (Book PDF / HTML)", "按 _quarto.yml 或章节顺序打包成书", () => p.openQuartoExportModal("book"));
    add("academicTypeset", "学术排版", "acad-view", "打开学术出版弹窗", "实时公式校验、BibTeX 校验与论文工程", () => p.activateAcademicView());
    add("academicTypeset", "学术排版", "acad-formula", "学术公式模板与 LaTeX→Typst 互转", "插入 align / cases / 矩阵等公式", () => p.openAcademicModal("formula"));

    add("feishuSync", "飞书协同", "fs-view", "打开飞书协同弹窗", "双向云文档同步、多维表格与每日简报", () => p.activateFeishuView());
    add("feishuSync", "飞书协同", "fs-push", "飞书：推送当前笔记到云文档", "自动创建飞书 Docx 并回写 frontmatter", () => p.pushCurrentNoteToFeishu());
    add("feishuSync", "飞书协同", "fs-brief", "飞书：推送今日工作台简报", "聚合笔记产出、待办与番茄钟到飞书群", () => p.sendDailyBriefToFeishu());

    add("gitPanel", "版本控制", "git-view", "打开 Git 管理面板", "分支、Stash、Diff 与冲突解决", () => p.activateGitView());
    add("gitPanel", "版本控制", "git-sync", "Git 一键提交并同步", "自动暂存、提交并拉取/推送远端", () => p.runGitQuickSync());
    add("ragSearch", "检索图谱", "rag-view", "打开语义检索弹窗 (Hybrid RAG)", "BM25 + 向量 RRF 混合检索与知识图谱", () => p.activateRagView());
    add("quizEngine", "复习", "quiz-view", "打开 SM-2 知识自测", "间隔重复刷题与错题复盘", () => p.activateQuizView());

    add("goals", "目标", "goals-year", "打开年度目标（年=月=周=日）", "年度/月度/周/日四层目标与进度", () => p.openYearGoals());
    add("goals", "目标", "goals-breakdown", "目标 AI 拆解到月/周/日", "决策模型判领域 + LLM 生成拆解草案", () => p.goalAiBreakdown());
    add("projects", "项目", "proj-new", "新建项目（模板化）", "按项目模板创建并打开", () => p.createProjectInteractive());
    add("bases", "多维表格", "bases-style", "多维表格：应用统一样式", "统一 .duowei / .base 的外观", () => p.applyBasesStyle());
    add("autoFormat", "格式化", "fmt-note", "格式化当前笔记", "frontmatter 规范化 + 决策模型打标签", () => p.formatCurrentNote());
    add("aiAssist", "AI", "ai-quiz", "AI：从当前笔记生成自测题", "用 LLM 把笔记变成题库", () => p.openAIQuizModal());
    add("codeRunner", "代码", "code-run-all", "运行当前笔记全部代码块", "run-* 代码块依次执行", () => p.runAllCodeBlocks());
    add("privacy", "隐私", "privacy-lock", "隐私区：锁定", "搜索和链接全隐身 + Git 排除", () => p.setPrivacy(true));
    add("privacy", "隐私", "privacy-unlock", "隐私区：解锁", "恢复索引与收录", () => p.setPrivacy(false));
    add("privacy", "隐私", "privacy-status", "隐私区：查看状态", "当前锁定状态与文件数", () => p.showPrivacyStatus());

    add("attachments", "整理维护", "att-mgr", "附件管理：孤儿 / 坏引用 / 体积榜", "扫描全库附件并安全归档", () => p.openAttachmentModal());
    add("imageTools", "整理维护", "img-tools", "图片工具：上传 / 格式转换 / 压缩", "支持 AVIF/WebP 转换与 SHA-256 去重", () => p.openImageToolsModal());
    add("vaultDoctor", "整理维护", "doctor", "Vault 健康体检", "检查悬空 CSS、快捷键与凭证风险", () => p.openDoctorModal());
    add(null, "设置", "open-settings", "打开插件设置页", "配置各模块开关、API Key 与目录路径", () => {
      (this.app as any).setting?.open?.();
      (this.app as any).setting?.openTabById?.(p.manifest.id);
    });

    return items;
  }

  getItemText(item: PaletteAction): string {
    return `${item.category} ${item.title} ${item.desc}`;
  }

  renderSuggestion(match: import("obsidian").FuzzyMatch<PaletteAction>, el: HTMLElement): void {
    const item = match.item;
    const row = el.createDiv({ cls: "owb-palette-item" });
    row.createSpan({ cls: "owb-palette-cat", text: item.category });
    row.createSpan({ cls: "owb-palette-title", text: item.title });
    el.createDiv({ cls: "owb-muted owb-suggest-sub", text: item.desc });
  }

  onChooseItem(item: PaletteAction): void {
    item.run();
  }
}

// ── QuickOmniModal ──
/**
 * 基于 Obsidian 官方 FuzzySuggestModal + renderResults 的全库模糊速搜弹窗（严格按需懒加载）：
 *   - 遵循官方文档：https://docs.obsidian.md/Reference/TypeScript+API/FuzzySuggestModal
 *   - 同时检索 Vault 全部 Markdown 笔记与工作台快捷动作
 *   - 使用官方 renderResults 高亮模糊匹配字符
 */

export interface OmniItem {
  kind: "note" | "action";
  title: string;
  subtitle: string;
  file?: TFile;
  run?: () => void;
}

export class QuickOmniModal extends FuzzySuggestModal<OmniItem> {
  plugin: any;
  items: OmniItem[];

  constructor(app: App, plugin: any) {
    super(app);
    this.plugin = plugin;
    this.setPlaceholder("模糊搜索全库笔记或工作台快捷功能…");
    this.items = this.buildItems();
  }

  private buildItems(): OmniItem[] {
    const actions: OmniItem[] = [
      { kind: "action", title: "打开知识工作台", subtitle: "命令 · Workbench", run: () => this.plugin.activateWorkbenchView() },
      { kind: "action", title: "快速闪念记录", subtitle: "命令 · Quick Capture", run: () => this.plugin.openQuickCapture() },
      { kind: "action", title: "打开语义检索 (Hybrid RAG)", subtitle: "命令 · RAG / Omnisearch", run: () => this.plugin.activateRagView() },
      { kind: "action", title: "打开 SM-2 闪卡自测", subtitle: "命令 · Quiz", run: () => this.plugin.activateQuizView() },
      { kind: "action", title: "打开 Git 面板", subtitle: "命令 · Git", run: () => this.plugin.activateGitView() },
      { kind: "action", title: "Quarto 导出当前笔记", subtitle: "命令 · PDF / HTML", run: () => this.plugin.openQuartoExportModal("note") },
      { kind: "action", title: "ZotFlow 文献检索", subtitle: "命令 · Zotero", run: () => this.plugin.openZoteroSearch() },
      { kind: "action", title: "规范化当前笔记 (Linter)", subtitle: "命令 · AutoFormat", run: () => this.plugin.formatCurrentNote() }
    ];

    const notes: OmniItem[] = this.app.vault.getMarkdownFiles().map((f) => ({
      kind: "note",
      title: f.basename,
      subtitle: f.path,
      file: f
    }));

    return [...actions, ...notes];
  }

  getItems(): OmniItem[] {
    return this.items;
  }

  getItemText(item: OmniItem): string {
    return `${item.title} ${item.subtitle}`;
  }

  renderSuggestion(match: FuzzyMatch<OmniItem>, el: HTMLElement): void {
    const item = match.item;
    const row = el.createDiv({ cls: "owb-omni-row" });
    const titleEl = row.createDiv({ cls: "owb-omni-title" });
    titleEl.createSpan({ text: item.kind === "action" ? "⚡ " : "📄 " });
    const textSpan = titleEl.createSpan();
    if (typeof renderResults === "function") {
      renderResults(textSpan, item.title, match.match);
    } else {
      textSpan.setText(item.title);
    }
    row.createDiv({ cls: "owb-muted owb-omni-sub", text: item.subtitle });
  }

  onChooseItem(item: OmniItem): void {
    if (item.kind === "note" && item.file) {
      this.app.workspace.getLeaf(false).openFile(item.file);
    } else if (item.run) {
      item.run();
    }
  }
}
