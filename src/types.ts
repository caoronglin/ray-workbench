"use strict";

import type { TFile } from "obsidian";

export interface FeatureFlags {
  workbench: boolean;
  gitPanel: boolean;
  gitAdvanced: boolean;
  quickCapture: boolean;
  quizEngine: boolean;
  pomodoro: boolean;
  vaultDoctor: boolean;
  aiAssist: boolean;
  dailyJournal: boolean;
  tasks: boolean;
  projects: boolean;
  privacy: boolean;
  ragSearch: boolean;
  decision: boolean;
  bases: boolean;
  goals: boolean;
  autoFormat: boolean;
  attachments: boolean;
  imageTools: boolean;
  quartoExport: boolean;
  codeRunner: boolean;
  academicTypeset: boolean;
  feishuSync: boolean;
}

export interface QuickLinkItem {
  label: string;
  target: string;
}

export interface PluginSettings {
  features: FeatureFlags;
  openWorkbenchOnStart: boolean;
  onboardingDismissed?: boolean;
  dailyFolder: string;
  dailyDateFormat: string;
  projectFolder: string;
  onlyDueTasks: boolean;
  forgottenDays: number;
  quickLinks: QuickLinkItem[];

  wallpaperEnabled: boolean;
  wallpaperMode: "daily" | "random";
  wallpaperFormat: "webp" | "jpeg" | "original";
  wallpaperCustomUrl: string;
  wallpaperDim: number;
  glassEffect: boolean;
  glassBlur: number;
  heatmapWeeks: number;
  themePreset: "default" | "academic" | "neon-glass";
  compactMode: boolean;
  customCss: string;

  showQuote: boolean;
  showWeather: boolean;
  weatherApiKey: string;
  weatherCity: string;
  weatherUnits: string;

  zoteroApiKey: string;
  zoteroUserId: string;
  zoteroLibraryType: "user" | "group";
  zoteroImportFolder: string;
  zoteroUseLocalApi?: boolean;
  zoteroCitationStyle?: "author-year" | "pandoc" | "wikilink" | "footnote" | "latex";
  lintCjkSpace?: boolean;
  lintBlockEmptyLines?: boolean;
  lintDedupeYaml?: boolean;
  templateAllowJs?: boolean;
  goEngineMode?: "auto" | "wasm" | "daemon" | "ts-fallback";
  goDaemonUrl?: string;
  goDaemonToken?: string;

  basesFolder: string;
  decisionAutoClassify: boolean;
  decisionConfidenceFloor: number;
  debugPerf: boolean;

  // 代码块执行（参考 obsidian-execute-code）
  codeExecEnabled: boolean;
  codeExecTimeoutSec: number;
  pythonPath: string;
  codeExecStandardBlocks: boolean;
  codeExecPersistentSession: boolean;
  codeExecPersistTrust: boolean;
  codeExecTrustedNotes: string[];

  // Quarto 风格 PDF / 书本导出
  quartoOutputFolder: string;
  quartoDefaultEngine: "auto" | "chromium" | "latex";
  quartoDefaultTheme: "academic" | "minimal" | "book";
  quartoPaperSize: "a4" | "letter";
  quartoLatexBinary: string;
  typstBinary: string;
  texlabBinary: string;

  // 飞书集成
  feishuAppId: string;
  feishuAppSecret: string;
  feishuWebhookUrl: string;
  feishuWebhookSecret: string;
  feishuDefaultChatId: string;
  feishuSyncFolder: string;
  feishuBitableAppToken: string;
  feishuBitableTableId: string;
  feishuNotifyOnGitSync: boolean;

  explorerHideList: string;
  explorerSeparatorAfter: string;
  goalFolder: string;
  tasksPath: string;
  tasksScanLimit: number;
  privacyFolder: string;

  ragApiKey: string;
  ragBaseUrl: string;
  ragEmbedModel: string;
  ragRerankModel: string;
  ragFolders: string;
  ragChunkChars: number;

  decisionEndpoint: string;
  decisionToken: string;
  decisionModel: string;

  inboxPath: string;
  captureInsertMode: "top" | "bottom";
  captureTimeFormat: string;

  gitBinary: string;
  gitCommitTemplate: string;
  gitAutoSyncMinutes: number;
  gitAutoPullOnStart: boolean;
  gitTimeoutMs: number;

  pomodoroWorkMinutes: number;
  pomodoroBreakMinutes: number;
  pomodoroLongBreakMinutes: number;
  pomodoroLongBreakInterval: number;
  pomodoroDailyGoal: number;
  pomodoroAutoStartBreak: boolean;
  pomodoroAutoStartWork: boolean;
  pomodoroSoundEnabled: boolean;
  pomodoroAmbientSound: "off" | "rain" | "brown" | "cafe";
  pomodoroStats: Record<string, { sessions: number; minutes: number }>;

  aiBaseUrl: string;
  aiApiKey: string;
  aiModel: string;
  aiQuizCount: number;

  quizFolder: string;
  quizShuffleQuestions: boolean;
  quizShuffleOptions: boolean;
  quizWrongExportPath: string;
  quizExportFolder: string;
  quizStore: Record<string, unknown>;

  [key: string]: unknown;
}

export interface WorkbenchHost {
  settings: PluginSettings;
  isFeatureEnabled(key: string): boolean;
  pomodoro: any;
  rag: any;
  openQuickCapture(): void;
  openTaskCenter(): void;
  openAttachmentModal(): void;
  openImageToolsModal(): void;
  openPomodoroFullscreen(): void;
  openDoctorModal(): void;
  openDailyNote(offset: number): void;
  createProjectInteractive(): void;
  activateGitView(): void;
  activateQuizView(initialFilePath?: string): void;
  openYearGoals(): void;
  goalAiBreakdown(): Promise<void>;
  buildGraphNote(): Promise<void>;
  buildRagIndex(): Promise<void>;
  organizeAttachments(): void;
  addAttachmentInteractive(): void;
  openQuartoExportModal(mode?: "note" | "book"): void;
  openAcademicModal(tab?: "formula" | "validate" | "project"): void;
  activateRagView(): Promise<void>;
  activateFeishuView(): Promise<void>;
  activateAcademicView(): Promise<void>;
  openCommandPalette(): void;
  updatePomodoroStatusBar(): void;
  refreshWorkbenchViews(): void;
  _migrationApplied?: string[];
  _lastActiveFile?: TFile | null;
}
