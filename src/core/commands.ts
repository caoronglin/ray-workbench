"use strict";

import { Notice } from "obsidian";
import { registerCommandSpecs, type CommandSpec, type LazyRequireFn } from "./registry";

/**
 * Core 命令路由层：集中声明全部 43 条命令，零功能删减，按模块 Feature Flag 门禁懒加载。
 */
export function registerAllCommands(plugin: any, lazyRequire: LazyRequireFn): void {
  const specs: CommandSpec[] = [
    {
      id: "go-engine-status",
      name: "Go 内核：检查 WASM / workbenchd 引擎状态",
      run: async () => {
        const { resolveGoEngine } = lazyRequire(() => require("./goBridge"), "goBridge");
        const resolved = await resolveGoEngine(plugin.app, plugin.settings, plugin.manifest?.id || "obsidian-workbench");
        if (!resolved) {
          new Notice("当前运行在 TS 回退模式（未检测到 workbench.wasm 或 workbenchd）", 6000);
        } else if (resolved.mode === "wasm") {
          new Notice(`Go WASM 内核已就绪 (${resolved.api.version})`, 5000);
        } else {
          new Notice(`Go 本地多核守护进程已连接：${resolved.url}`, 5000);
        }
      }
    },
    { id: "open-command-palette", name: "打开功能速览导航器 (Quick Switcher)", run: () => plugin.openCommandPalette() },
    {
      id: "open-fuzzy-omni-search",
      name: "全库速搜：FuzzySuggestModal 模糊检索笔记与功能",
      run: () => {
        const { QuickOmniModal } = lazyRequire(() => require("../modals/quickModals"), "quickOmniModal");
        new QuickOmniModal(plugin.app, plugin).open();
      }
    },
    { id: "open-workbench", name: "打开个人知识工作台", feature: "workbench", run: () => plugin.activateWorkbenchView() },
    {
      id: "generate-weekly-review",
      name: "周报：自动生成近 7 日知识与专注周报",
      feature: "workbench",
      run: async () => {
        const { generateWeeklyReviewNote } = lazyRequire(() => require("../services/weeklyReviewService"), "weeklyReviewService");
        await generateWeeklyReviewNote(plugin.app, plugin.settings);
      }
    },
    { id: "open-git-panel", name: "打开 Git 管理面板", feature: "gitPanel", run: () => plugin.activateGitView() },
    { id: "git-quick-sync", name: "Git 一键提交并同步", feature: "gitPanel", run: () => plugin.runGitQuickSync() },
    { id: "open-quiz-view", name: "打开 SM-2 知识自测", feature: "quizEngine", run: () => plugin.activateQuizView() },
    { id: "quick-capture", name: "快速闪念到收件箱", feature: "quickCapture", run: () => plugin.openQuickCapture() },
    {
      id: "pomodoro-toggle",
      name: "番茄钟：开始 / 暂停专注",
      feature: "pomodoro",
      run: () => {
        plugin.pomodoro.togglePause();
        plugin.updatePomodoroStatusBar();
        plugin.refreshWorkbenchViews();
      }
    },
    { id: "vault-doctor", name: "运行 Vault 健康体检", feature: "vaultDoctor", run: () => plugin.openDoctorModal() },
    { id: "ai-generate-quiz", name: "AI：从当前笔记自动生成自测题库", feature: "aiAssist", run: () => plugin.openAIQuizModal() },
    { id: "daily-today", name: "日记：打开今日日记", feature: "dailyJournal", run: () => plugin.openDailyNote(0) },
    { id: "daily-yesterday", name: "日记：打开昨日日记", feature: "dailyJournal", run: () => plugin.openDailyNote(-1) },
    { id: "pomodoro-fullscreen", name: "番茄钟：全屏沉浸倒计时", feature: "pomodoro", run: () => plugin.openPomodoroFullscreen() },
    {
      id: "pomodoro-long-break",
      name: "番茄钟：开始长休",
      feature: "pomodoro",
      run: () => {
        plugin.pomodoro.startLongBreak();
        plugin.updatePomodoroStatusBar();
        plugin.refreshWorkbenchViews();
      }
    },
    {
      id: "pomodoro-extend-5m",
      name: "番茄钟：当前阶段延时 5 分钟",
      feature: "pomodoro",
      run: () => {
        if (plugin.pomodoro.extendMinutes(5)) {
          plugin.updatePomodoroStatusBar();
          plugin.refreshWorkbenchViews();
        }
      }
    },
    { id: "open-task-center", name: "任务中心：查看全库待办", feature: "tasks", run: () => plugin.openTaskCenter() },
    { id: "create-project", name: "项目：新建项目（模板化）", feature: "projects", run: () => plugin.createProjectInteractive() },
    {
      id: "toggle-encrypt-note",
      name: "隐私加密：加密 / 解密当前笔记（AES-256-GCM 混淆落盘）",
      run: async () => {
        const { toggleEncryptActiveNote } = lazyRequire(() => require("../services/cryptoService"), "cryptoService");
        await toggleEncryptActiveNote(plugin.app);
      }
    },
    { id: "privacy-lock", name: "隐私区：锁定（搜索与链接全隐身 + Git 排除）", feature: "privacy", run: () => plugin.setPrivacy(true) },
    { id: "privacy-unlock", name: "隐私区：解锁（恢复索引与收录）", feature: "privacy", run: () => plugin.setPrivacy(false) },
    { id: "privacy-status", name: "隐私区：查看当前状态", feature: "privacy", run: () => plugin.showPrivacyStatus() },
    { id: "rag-build-index", name: "RAG：构建/增量更新语义索引", feature: "ragSearch", run: () => plugin.buildRagIndex() },
    { id: "build-knowledge-graph", name: "知识图谱：生成全库链接图谱笔记", feature: "ragSearch", run: () => plugin.buildGraphNote() },
    { id: "organize-attachments", name: "附件：整理散落附件到 assets/（先预览）", feature: "attachments", run: () => plugin.organizeAttachments() },
    { id: "cleanup-convert-pairs", name: "附件：清理转码残留（引用改到 AVIF/WebP，旧原件归档）", feature: "attachments", run: () => plugin.cleanupConvertPairsNow() },
    { id: "dedupe-attachments", name: "附件：SHA-256 去重（扫描重复内容并归档副本）", feature: "attachments", run: () => plugin.openDedupeModal() },
    { id: "add-attachment", name: "附件：上传并自动归档", feature: "attachments", run: () => plugin.addAttachmentInteractive() },
    { id: "bases-style", name: "多维表格：应用统一样式", feature: "bases", run: () => plugin.applyBasesStyle() },
    { id: "open-year-goals", name: "目标：打开年度目标（年=月=周=日）", feature: "goals", run: () => plugin.openYearGoals() },
    { id: "goal-ai-breakdown", name: "目标：AI 拆解当前目标到月/周/日", feature: "goals", run: () => plugin.goalAiBreakdown() },
    { id: "zotero-search", name: "Zotero：搜索并插入引用（官方 Web API）", feature: "workbench", run: () => plugin.openZoteroSearch() },
    {
      id: "debug-export-report",
      name: "Debug：复制性能与运行诊断报告到剪贴板",
      run: async () => {
        const { formatDebugReport } = lazyRequire(() => require("../services/debugService"), "debugService");
        const { getDataviewCacheStats } = lazyRequire(() => require("../services/dataviewService"), "dataviewService");
        const activeFeatures = Object.entries(plugin.settings.features || {})
          .filter(([, v]) => Boolean(v))
          .map(([k]) => k);
        const report = formatDebugReport({
          version: plugin.manifest?.version || "4.8.0",
          activeFeatures,
          cacheStats: { dataview: getDataviewCacheStats() }
        });
        try {
          await navigator.clipboard.writeText(report);
          new Notice("Debug 诊断报告已复制到剪贴板");
        } catch {
          new Notice("诊断报告生成完成（剪贴板不可用）");
        }
      }
    },
    {
      id: "templater-render-active",
      name: "模板引擎：渲染当前笔记中的 <% ... %> 动态标签",
      feature: "workbench",
      run: () => {
        const { renderActiveNoteTemplates } = lazyRequire(() => require("../services/templateService"), "templateService");
        renderActiveNoteTemplates(plugin.app, { allowJs: Boolean(plugin.settings.templateAllowJs) });
      }
    },
    { id: "format-note", name: "格式化：规范当前笔记（frontmatter + 决策模型打标签）", feature: "autoFormat", run: () => plugin.formatCurrentNote() },
    { id: "tidy-explorer", name: "文件浏览器：生成整理样式（隐藏目录 + 分隔线）", feature: "workbench", run: () => plugin.applyExplorerStyle() },
    { id: "open-attachment-manager", name: "附件管理：孤儿 / 坏引用 / 体积榜", feature: "attachments", run: () => plugin.openAttachmentModal() },
    { id: "open-feishu-view", name: "打开飞书协同弹窗", feature: "feishuSync", run: () => plugin.activateFeishuView() },
    { id: "feishu-push-current-note", name: "飞书：推送当前笔记到飞书云文档", feature: "feishuSync", run: () => plugin.pushCurrentNoteToFeishu() },
    { id: "feishu-send-daily-brief", name: "飞书：推送今日工作台简报卡片", feature: "feishuSync", run: () => plugin.sendDailyBriefToFeishu() },
    { id: "open-academic-view", name: "打开学术出版弹窗 (Typst / LaTeX)", feature: "academicTypeset", run: () => plugin.activateAcademicView() },
    { id: "open-rag-view", name: "打开语义检索弹窗 (RAG)", feature: "ragSearch", run: () => plugin.activateRagView() },
    { id: "open-image-tools", name: "图片工具：上传存档 / 格式转换 / 压缩", feature: "imageTools", run: () => plugin.openImageToolsModal() },
    { id: "quarto-export-note", name: "Quarto 导出：当前笔记渲染为 PDF / 出版级 HTML", feature: "quartoExport", run: () => plugin.openQuartoExportModal("note") },
    { id: "academic-formula-helper", name: "学术排版：公式助手 / LaTeX-Typst 转换 / 论文工程", feature: "academicTypeset", run: () => plugin.openAcademicModal("formula") },
    {
      id: "code-runner-run-all",
      name: "代码块：一键运行当前笔记全部代码块",
      feature: "codeRunner",
      run: () => {
        const { runAllInActiveNote } = lazyRequire(() => require("../services/codeRunner"), "codeRunner");
        runAllInActiveNote(plugin.app, plugin);
      }
    },
    { id: "academic-validate-formulas", name: "学术排版：检查当前笔记公式与环境闭合", feature: "academicTypeset", run: () => plugin.openAcademicModal("validate") },
    { id: "quarto-export-book", name: "Quarto 导出：当前目录打包为书本 (Book PDF / HTML)", feature: "quartoExport", run: () => plugin.openQuartoExportModal("book") }
  ];

  registerCommandSpecs(plugin, specs);
}
