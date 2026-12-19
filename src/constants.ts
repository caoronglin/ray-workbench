"use strict";

const VIEW_TYPE_WORKBENCH = "owb-workbench-view";
const VIEW_TYPE_GIT = "owb-git-view";
const VIEW_TYPE_QUIZ = "owb-quiz-view";
const VIEW_TYPE_RAG = "owb-rag-view";
const VIEW_TYPE_FEISHU = "owb-feishu-view";
const VIEW_TYPE_ACADEMIC = "owb-academic-view";

const DEFAULT_SETTINGS = {
  // ── 全模块功能开关（可按需随时启停，实时生效） ──
  features: {
    workbench: true,      // 个人知识工作台主视图
    gitPanel: true,       // Git 管理侧边栏与状态栏
    gitAdvanced: true,    // Git 高级区：Stash 暂存栈、远程仓库配置、冲突一键解决
    quickCapture: true,   // 快速闪念弹窗
    quizEngine: true,     // SM-2 互动自测视图
    pomodoro: true,       // 番茄钟计时器与每日专注统计
    vaultDoctor: true,    // Vault 健康体检
    aiAssist: false,      // AI 辅助（生成 Commit Message / 从笔记自动出题，配好接口后开启）
    dailyJournal: true,   // 日记中心：今日/昨日快捷、连续天数与历史列表
    tasks: true,          // 任务中心：全库任务聚合、新建与勾选
    projects: true,       // 项目管理：活跃项目面板与模板化新建
    privacy: false,       // 隐私区：搜索/链接全隐身 + Git 排除一键切换
    ragSearch: true,      // AI RAG 搜索：SiliconFlow embeddings + rerank
    decision: true,       // 决策模型接口（内部）：闪念归类等由它自动判断，无独立入口
    bases: true,          // 多维表格：.duowei / .base 发现与新建
    goals: true,          // 目标模式：年=月=周=日 层级 + 决策模型/LLM 拆解
    autoFormat: true,     // 自动格式化：frontmatter 规范化 + 决策模型打标签
    attachments: true,    // 附件管理：孤儿/坏引用/体积榜 + 批量归档
    imageTools: true,     // 图片工具：上传存档 + sharp/Canvas 格式转换与压缩
    quartoExport: true,   // Quarto 风格原生 PDF / 书本导出
    codeRunner: true,     // 代码块执行（支持 run-* 与标准代码块增强）
    academicTypeset: true, // Typst / LaTeX / TexLab 学术论文与公式排版
    feishuSync: true      // 飞书（Feishu/Lark）云文档双向同步、多维表格与消息卡片联动
  },

  // 工作台仪表盘
  openWorkbenchOnStart: false,
  onboardingDismissed: false,
  dailyFolder: "vault/日记",
  dailyDateFormat: "YYYY-MM-DD",
  projectFolder: "vault/项目",
  onlyDueTasks: false,
  forgottenDays: 30,
  quickLinks: [
    { label: "闪念收件箱", target: "inbox.md" },
    { label: "生信自测题库", target: "notes/bio/生信学习/生信自测题库.md" }
  ],

  // 工作台外观：每日壁纸 + 毛玻璃 + 热力日历
  wallpaperEnabled: true,
  wallpaperMode: "daily",
  wallpaperFormat: "webp",
  wallpaperCustomUrl: "",
  wallpaperDim: 0.42,
  glassEffect: true,
  glassBlur: 18,
  heatmapWeeks: 52,
  themePreset: "default",
  compactMode: false,
  customCss: "",

  // 今日诗词与天气
  showQuote: true,
  showWeather: true,
  weatherApiKey: "",
  weatherCity: "Yangling,CN",
  weatherUnits: "metric",

  // Zotero 原生 API
  zoteroApiKey: "",
  zoteroUserId: "",
  zoteroLibraryType: "user",
  zoteroImportFolder: "vault/文献笔记",
  zoteroUseLocalApi: true,
  zoteroCitationStyle: "author-year",

  // Obsidian Linter 规范化选项
  lintCjkSpace: true,
  lintBlockEmptyLines: true,
  lintDedupeYaml: true,
  templateAllowJs: false,
  goEngineMode: "auto",
  goDaemonUrl: "http://127.0.0.1:27124",
  goDaemonToken: "",

  // 多维表格
  basesFolder: "vault/工作台",

  // 决策模型接口
  decisionAutoClassify: true,
  decisionConfidenceFloor: 0.6,

  // 调试与性能
  debugPerf: false,

  // 代码块执行（参考 obsidian-execute-code，默认关闭总开关，须显式开启）
  codeExecEnabled: false,
  codeExecTimeoutSec: 20,
  pythonPath: "python3",
  codeExecStandardBlocks: true,
  codeExecPersistentSession: true,
  codeExecPersistTrust: true,
  codeExecTrustedNotes: [],

  // Quarto 风格 PDF / 书本导出
  quartoOutputFolder: "vault/导出",
  quartoDefaultEngine: "auto",
  quartoDefaultTheme: "academic",
  quartoPaperSize: "a4",
  quartoLatexBinary: "xelatex",
  typstBinary: "typst",
  texlabBinary: "texlab",

  // 文件浏览器整理
  explorerHideList: "assets,scripts,panel,muban,4-存档",
  explorerSeparatorAfter: "vault,notes,wiki,_posts",

  // 目标模式
  goalFolder: "vault/目标",

  // 任务中心
  tasksPath: "vault/任务.md",
  tasksScanLimit: 200,

  // 隐私区
  privacyFolder: "vault/隐私",

  // AI RAG 搜索（SiliconFlow）
  ragApiKey: "",
  ragBaseUrl: "https://api.siliconflow.cn",
  ragEmbedModel: "BAAI/bge-m3",
  ragRerankModel: "BAAI/bge-reranker-v2-m3",
  ragFolders: "notes,vault,wiki,_posts",
  ragChunkChars: 600,

  // Jev / Clef TypeSafe 决策
  decisionEndpoint: "http://127.0.0.1:3425/v1/systemone",
  decisionToken: "magpie",
  decisionModel: "vercel-jev/typesafe-ai/jev",

  // 快速闪念
  inboxPath: "inbox.md",
  captureInsertMode: "top",
  captureTimeFormat: "HH:mm",

  // Git 面板与同步
  gitBinary: "git",
  gitCommitTemplate: "vault backup: {{date}}",
  gitAutoSyncMinutes: 0,
  gitAutoPullOnStart: false,
  gitTimeoutMs: 30000,

  // 飞书（Feishu / Lark）开放平台与机器人集成
  feishuAppId: "",
  feishuAppSecret: "",
  feishuWebhookUrl: "",
  feishuWebhookSecret: "",
  feishuDefaultChatId: "",
  feishuSyncFolder: "vault/飞书文档",
  feishuBitableAppToken: "",
  feishuBitableTableId: "",
  feishuNotifyOnGitSync: false,

  // 番茄钟与专注统计
  pomodoroWorkMinutes: 25,
  pomodoroBreakMinutes: 5,
  pomodoroLongBreakMinutes: 15,
  pomodoroLongBreakInterval: 4,
  pomodoroDailyGoal: 8,
  pomodoroAutoStartBreak: false,
  pomodoroAutoStartWork: false,
  pomodoroSoundEnabled: true,
  pomodoroAmbientSound: "off",
  pomodoroStats: {},

  // AI 辅助
  aiBaseUrl: "https://api.openai.com/v1",
  aiApiKey: "",
  aiModel: "gpt-4o-mini",
  aiQuizCount: 5,

  // SM-2 互动答题引擎
  quizFolder: "notes",
  quizShuffleQuestions: false,
  quizShuffleOptions: false,
  quizWrongExportPath: "notes/bio/生信学习/错题复盘.md",
  quizExportFolder: "exports/quiz",
  quizStore: {
    version: 2,
    times: 0,
    best: null,
    totalScore: 0,
    totalCorrect: 0,
    totalQuestions: 0,
    history: [],
    mastery: {}
  }
};

export {
  VIEW_TYPE_WORKBENCH,
  VIEW_TYPE_GIT,
  VIEW_TYPE_QUIZ,
  VIEW_TYPE_RAG,
  VIEW_TYPE_FEISHU,
  VIEW_TYPE_ACADEMIC,
  DEFAULT_SETTINGS
};
