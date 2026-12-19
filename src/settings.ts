"use strict";

import { PluginSettingTab, Setting, Notice, type App } from "obsidian";
import { VaultPathSuggest } from "./services/editorExtensions";

const FEATURE_META = [
  { key: "workbench", name: "个人知识工作台", desc: "首屏问候、今日行动勾选、今日输入/输出与沉睡笔记洞察" },
  { key: "gitPanel", name: "Git 管理面板与状态栏", desc: "右侧边栏分支切换、暂存/撤销/Diff、提交同步与历史记录" },
  { key: "gitAdvanced", name: "Git 高级功能（Stash / 远程 / 冲突）", desc: "启用 Stash 暂存栈、远程仓库配置向导与合并冲突一键保留本地/远程" },
  { key: "quickCapture", name: "快速闪念弹窗 (Quick Capture)", desc: "保留 YAML frontmatter 快速记入收件箱并支持快捷标签" },
  { key: "quizEngine", name: "SM-2 互动自测引擎", desc: "直接读取 Markdown 题库进行单选/多选/判断与间隔重复错题复习" },
  { key: "pomodoro", name: "番茄钟与每日专注统计", desc: "在状态栏与工作台显示番茄钟倒计时并统计每日完成番茄数" },
  { key: "vaultDoctor", name: "Vault 健康体检", desc: "巡检悬空 CSS、旧版错误快捷键与 Git 敏感凭证追踪风险" },
  { key: "aiAssist", name: "AI 辅助（提交摘要与自动出题）", desc: "调用 OpenAI 兼容接口（OpenAI / DeepSeek / Ollama）生成 Commit Message 与自测题库" },
  { key: "dailyJournal", name: "日记中心", desc: "今日/昨日日记快捷打开、连续天数统计与历史列表" },
  { key: "tasks", name: "任务中心", desc: "全库待办聚合、一键新建与勾选完成" },
  { key: "projects", name: "项目管理", desc: "工作台项目面板与模板化新建项目" },
  { key: "privacy", name: "隐私区（锁定后搜索/链接全隐身）", desc: "锁定：userIgnoreFilters 不索引 + Git 排除；解锁恢复。切换后需重载 Obsidian" },
  { key: "ragSearch", name: "AI RAG 搜索", desc: "SiliconFlow embeddings + rerank 全库语义检索（需 API Key）" },
  { key: "decision", name: "决策模型接口（内部，无独立入口）", desc: "闪念归类等功能内部调用本机 magpie 网关 /v1/systemone，不提供单独弹窗" },
  { key: "bases", name: "多维表格", desc: "工作台卡片列出 .duowei / .base，支持一键新建工作表" },
  { key: "goals", name: "目标模式（年/月/周/日）", desc: "单文件四层目标拆解与进度条，支持决策模型与 LLM 辅助拆解" },
  { key: "autoFormat", name: "自动格式化与 Linter", desc: "frontmatter 规范化、中英文留白、块前后空行与 YAML 数组去重" },
  { key: "attachments", name: "附件管理", desc: "孤儿附件、坏引用、体积榜，勾选批量归档到 4-存档" },
  { key: "imageTools", name: "图片工具", desc: "上传存档到 assets/<年-月>/，批量转 WebP/AVIF/JPEG 与压缩（sharp 优先，Canvas 兜底）" },
  { key: "quartoExport", name: "Quarto PDF / 书本导出", desc: "原生实现 Quarto 风格排版：单篇 PDF/HTML 与多章节书本（_quarto.yml）导出" },
  { key: "codeRunner", name: "代码块运行引擎", desc: "支持 run-* 与标准代码块（js/python/bash/r）就地运行、魔法变量与图表内联" },
  { key: "academicTypeset", name: "学术论文与公式排版 (Typst / LaTeX / TexLab)", desc: "Typst 编译预览、LaTeX 论文工程、TexLab 工具链检测、公式模板与静态闭合校验" },
  { key: "feishuSync", name: "飞书协同 (Feishu / Lark)", desc: "飞书云文档双向同步、多维表格拉取、Webhook/群聊卡片与工作台/Git 联动推送" }
];

class WorkbenchSettingTab extends PluginSettingTab {
  plugin: any;

  constructor(app: App, plugin: any) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const ver = this.plugin.manifest?.version || "4.8.0";
    containerEl.createEl("h2", { text: `Obsidian Workbench v${ver}` });

    // ── 实时搜索设置项 + 一键场景预设 ──
    const searchWrap = containerEl.createDiv({ cls: "owb-settings-search" });
    const searchInput = searchWrap.createEl("input", {
      cls: "owb-modal-input",
      attr: { type: "search", placeholder: "🔍 搜索设置项（例如：飞书、端口、PDF、CSS、番茄钟、闪卡…）" }
    });
    searchInput.addEventListener("input", () => {
      const q = searchInput.value.trim().toLowerCase();
      containerEl.querySelectorAll(".setting-item").forEach((el: Element) => {
        if (el.closest(".owb-settings-search")) return;
        const txt = (el.textContent || "").toLowerCase();
        const isHead = el.classList.contains("setting-item-heading");
        if (!q) {
          (el as HTMLElement).style.display = "";
        } else {
          (el as HTMLElement).style.display = !isHead && txt.includes(q) ? "" : "none";
        }
      });
    });

    new Setting(containerEl)
      .setName("一键场景预设")
      .setDesc("根据使用场景快速切换启用的功能模块，随时可再单独微调")
      .addButton((b) =>
        b.setButtonText("🎓 学术科研").onClick(async () => {
          Object.assign(this.plugin.settings.features, {
            workbench: true, academicTypeset: true, quartoExport: true, codeRunner: true,
            ragSearch: true, quizEngine: true, attachments: true, imageTools: true,
            gitPanel: true, pomodoro: true, dailyJournal: true, tasks: true,
            feishuSync: false, bases: false, privacy: false
          });
          await this.plugin.saveSettings();
          await this.plugin.applyFeatureState();
          new Notice("已切换至「学术科研」模式");
          this.display();
        })
      )
      .addButton((b) =>
        b.setButtonText("✍️ 极简写作").onClick(async () => {
          Object.assign(this.plugin.settings.features, {
            workbench: true, dailyJournal: true, quickCapture: true, tasks: true,
            pomodoro: true, autoFormat: true, quartoExport: true,
            gitPanel: false, ragSearch: false, feishuSync: false, codeRunner: false,
            academicTypeset: false, quizEngine: false, bases: false
          });
          await this.plugin.saveSettings();
          await this.plugin.applyFeatureState();
          new Notice("已切换至「极简写作」模式");
          this.display();
        })
      )
      .addButton((b) =>
        b.setButtonText("🚀 全功能开启").onClick(async () => {
          for (const k of Object.keys(this.plugin.settings.features)) {
            if (k !== "privacy") this.plugin.settings.features[k] = true;
          }
          await this.plugin.saveSettings();
          await this.plugin.applyFeatureState();
          new Notice("已开启全部常用功能模块");
          this.display();
        })
      );

    // ── 零、配置备份与恢复（自动脱敏密钥） ──
    new Setting(containerEl).setName("配置备份与恢复").setHeading();
    new Setting(containerEl)
      .setName("导出 / 导入插件配置")
      .setDesc("导出时自动剔除所有 API Key、飞书密钥与令牌，可安全跨设备迁移")
      .addButton((b) =>
        b.setButtonText("导出配置 (JSON)").onClick(() => {
          const { sanitizeSettingsForExport } = require("./utils");
          const safe = sanitizeSettingsForExport(this.plugin.settings);
          const blob = new Blob([JSON.stringify(safe, null, 2)], { type: "application/json" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `obsidian-workbench-config-${new Date().toISOString().slice(0, 10)}.json`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          new Notice("已导出脱敏配置文件（不含 API Key 与密钥）");
        })
      )
      .addButton((b) =>
        b.setButtonText("导入配置").onClick(() => {
          const input = document.createElement("input");
          input.type = "file";
          input.accept = ".json,application/json";
          input.addEventListener("change", async () => {
            const f = input.files && input.files[0];
            if (!f) return;
            try {
              const parsed = JSON.parse(await f.text());
              const { deepMergeDefaults, migrateSettings } = require("./utils");
              const merged = migrateSettings(deepMergeDefaults(this.plugin.settings, parsed));
              delete merged._migrationLog;
              this.plugin.settings = merged;
              await this.plugin.saveSettings();
              await this.plugin.applyFeatureState();
              if (this.plugin.settings.customCss || this.plugin.settings.themePreset !== "default" || this.plugin.settings.compactMode) {
                require("./services/themeCssService").applyCustomCss(
                  this.plugin.settings.customCss || "",
                  this.plugin.settings.themePreset || "default",
                  Boolean(this.plugin.settings.compactMode)
                );
              }
              new Notice("✅ 配置已导入并即时生效");
              this.display();
            } catch (e) {
              new Notice("导入失败：" + (e as Error)?.message, 6000);
            }
          });
          input.click();
        })
      );

    // ── 一、全模块功能开关 ──
    new Setting(containerEl).setName("功能模块开关").setHeading();
    for (const item of FEATURE_META) {
      new Setting(containerEl)
        .setName(item.name)
        .setDesc(item.desc)
        .addToggle((t) =>
          t.setValue(this.plugin.isFeatureEnabled(item.key)).onChange(async (val) => {
            this.plugin.settings.features[item.key] = val;
            await this.plugin.saveSettings();
            await this.plugin.applyFeatureState();
            this.display(); // 实时展开/收起对应模块的详细设置项
          })
        );
    }

    // ── 二、工作台仪表盘 ──
    if (this.plugin.isFeatureEnabled("workbench")) {
      new Setting(containerEl).setName("个人知识工作台").setHeading();
      new Setting(containerEl)
        .setName("启动时自动打开工作台")
        .addToggle((t) =>
          t.setValue(this.plugin.settings.openWorkbenchOnStart).onChange(async (v) => {
            this.plugin.settings.openWorkbenchOnStart = v;
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("日记存放目录")
        .addText((t) => {
          new VaultPathSuggest(this.app, t.inputEl, "folder");
          t.setPlaceholder("vault/日记").setValue(this.plugin.settings.dailyFolder).onChange(async (v) => {
            this.plugin.settings.dailyFolder = v.trim();
            await this.plugin.saveSettings();
            this.plugin.refreshWorkbenchViews(true);
          });
        });
      new Setting(containerEl)
        .setName("项目任务扫描目录")
        .setDesc("留空扫描全库；填子目录（如 vault/项目）仅扫描该项目目录")
        .addText((t) => {
          new VaultPathSuggest(this.app, t.inputEl, "folder");
          t.setPlaceholder("vault/项目").setValue(this.plugin.settings.projectFolder).onChange(async (v) => {
            this.plugin.settings.projectFolder = v.trim();
            await this.plugin.saveSettings();
            this.plugin.refreshWorkbenchViews(true);
          });
        });
      // ── 外观：壁纸 / 毛玻璃 / 热力 ──
      new Setting(containerEl).setName("外观：每日壁纸与毛玻璃").setHeading();

      new Setting(containerEl)
        .setName("启用每日壁纸")
        .setDesc("来源 https://bing.cnortles.top/api/daily（每日一图）")
        .addToggle((t) =>
          t.setValue(this.plugin.settings.wallpaperEnabled !== false).onChange(async (v) => {
            this.plugin.settings.wallpaperEnabled = v;
            await this.plugin.saveSettings();
            this.plugin.refreshWorkbenchViews();
            this.display();
          })
        );

      if (this.plugin.settings.wallpaperEnabled !== false) {
        new Setting(containerEl)
          .setName("壁纸取图模式")
          .addDropdown((d) => {
            d.addOption("daily", "每日一图（/api/daily）");
            d.addOption("random", "随机图（/api/random）");
            d.setValue(this.plugin.settings.wallpaperMode || "daily");
            d.onChange(async (v) => {
              this.plugin.settings.wallpaperMode = v;
              await this.plugin.saveSettings();
              this.plugin.refreshWorkbenchViews();
            });
          });

        new Setting(containerEl)
          .setName("壁纸格式")
          .setDesc("daily 模式支持 webp / jpeg / original（原始 JPEG 体积大）")
          .addDropdown((d) => {
            for (const f of ["webp", "jpeg", "original"]) d.addOption(f, f);
            d.setValue(this.plugin.settings.wallpaperFormat || "webp");
            d.onChange(async (v) => {
              this.plugin.settings.wallpaperFormat = v;
              await this.plugin.saveSettings();
              this.plugin.refreshWorkbenchViews();
            });
          });

        new Setting(containerEl)
          .setName("自定义壁纸 URL")
          .setDesc("留空使用 bing.cnortles.top；填任意图片直链可覆盖")
          .addText((t) =>
            t.setPlaceholder("https://…/image.webp").setValue(this.plugin.settings.wallpaperCustomUrl || "").onChange(async (v) => {
              this.plugin.settings.wallpaperCustomUrl = v.trim();
              await this.plugin.saveSettings();
              this.plugin.refreshWorkbenchViews();
            })
          );

        new Setting(containerEl)
          .setName("壁纸压暗程度")
          .setDesc("0 = 原图，1 = 全黑。默认 0.42，保证毛玻璃上的文字可读")
          .addSlider((sl) =>
            sl.setLimits(0, 0.9, 0.02)
              .setValue(this.plugin.settings.wallpaperDim == null ? 0.42 : this.plugin.settings.wallpaperDim)
              .setDynamicTooltip()
              .onChange(async (v) => {
                this.plugin.settings.wallpaperDim = v;
                await this.plugin.saveSettings();
                this.plugin.refreshWorkbenchViews();
              })
          );
      }

      new Setting(containerEl)
        .setName("毛玻璃效果")
        .setDesc("卡片使用 backdrop-filter 模糊背景")
        .addToggle((t) =>
          t.setValue(this.plugin.settings.glassEffect !== false).onChange(async (v) => {
            this.plugin.settings.glassEffect = v;
            await this.plugin.saveSettings();
            this.plugin.refreshWorkbenchViews();
            this.display();
          })
        );

      if (this.plugin.settings.glassEffect !== false) {
        new Setting(containerEl)
          .setName("模糊半径")
          .addSlider((sl) =>
            sl.setLimits(4, 40, 2)
              .setValue(this.plugin.settings.glassBlur || 18)
              .setDynamicTooltip()
              .onChange(async (v) => {
                this.plugin.settings.glassBlur = v;
                await this.plugin.saveSettings();
                this.plugin.refreshWorkbenchViews();
              })
          );
      }


      new Setting(containerEl)
        .setName("主题预设皮肤")
        .setDesc("一键切换工作台与子页面视觉风格（实时生效）")
        .addDropdown((d) => {
          d.addOption("default", "默认自适应");
          d.addOption("academic", "学术极简 (Academic)");
          d.addOption("neon-glass", "极光毛玻璃 (Aurora Glass)");
          d.setValue(this.plugin.settings.themePreset || "default");
          d.onChange(async (v) => {
            this.plugin.settings.themePreset = v;
            await this.plugin.saveSettings();
            require("./services/themeCssService").applyCustomCss(
              this.plugin.settings.customCss || "",
              v,
              Boolean(this.plugin.settings.compactMode)
            );
          });
        });

      new Setting(containerEl)
        .setName("紧凑模式 (Compact Mode)")
        .setDesc("缩小卡片间距与内边距，适合笔记本小屏或侧边栏停靠")
        .addToggle((t) =>
          t.setValue(Boolean(this.plugin.settings.compactMode)).onChange(async (v) => {
            this.plugin.settings.compactMode = v;
            await this.plugin.saveSettings();
            require("./services/themeCssService").applyCustomCss(
              this.plugin.settings.customCss || "",
              this.plugin.settings.themePreset || "default",
              v
            );
          })
        );

      new Setting(containerEl)
        .setName("自定义 CSS 样式覆盖")
        .setDesc("支持直接覆盖 --owb-accent / --owb-radius / --owb-card-border 等变量，即时生效")
        .addTextArea((ta) => {
          ta.setPlaceholder("/* 例如：.owb-card { border-radius: 14px; } */")
            .setValue(this.plugin.settings.customCss || "")
            .onChange(async (v) => {
              this.plugin.settings.customCss = v;
              await this.plugin.saveSettings();
              require("./services/themeCssService").applyCustomCss(
                v,
                this.plugin.settings.themePreset || "default",
                Boolean(this.plugin.settings.compactMode)
              );
            });
          ta.inputEl.rows = 4;
          ta.inputEl.addClass("owb-css-textarea");
        })
        .addButton((b) =>
          b.setButtonText("导出 Snippet").onClick(async () => {
            const { exportCustomCssSnippet, CSS_PRESETS } = require("./services/themeCssService");
            const preset = CSS_PRESETS[this.plugin.settings.themePreset || "default"]?.css || "";
            const full = [preset, this.plugin.settings.customCss || ""].filter(Boolean).join("\n\n");
            await exportCustomCssSnippet(this.app, full);
          })
        );

      new Setting(containerEl)
        .setName("热力日历跨度")
        .addDropdown((d) => {
          for (const w of [13, 26, 52]) d.addOption(String(w), w + " 周");
          d.setValue(String(this.plugin.settings.heatmapWeeks || 52));
          d.onChange(async (v) => {
            this.plugin.settings.heatmapWeeks = Number(v);
            await this.plugin.saveSettings();
            this.plugin.refreshWorkbenchViews();
          });
        });

      new Setting(containerEl)
        .setName("仅显示今日到期任务")
        .addToggle((t) =>
          t.setValue(this.plugin.settings.onlyDueTasks).onChange(async (v) => {
            this.plugin.settings.onlyDueTasks = v;
            await this.plugin.saveSettings();
            this.plugin.refreshWorkbenchViews(true);
          })
        );
      new Setting(containerEl)
        .setName("沉睡笔记判定天数")
        .setDesc("超过该天数未修改的笔记将计入工作台「沉睡笔记」与「洞察镜」（默认 30 天）")
        .addText((t) =>
          t
            .setPlaceholder("30")
            .setValue(String(this.plugin.settings.forgottenDays ?? 30))
            .onChange(async (v) => {
              const n = Number.parseInt(v, 10);
              this.plugin.settings.forgottenDays = Number.isFinite(n) && n >= 1 ? Math.min(3650, n) : 30;
              await this.plugin.saveSettings();
              this.plugin.refreshWorkbenchViews(true);
            })
        );
    }

    // ── 三、快速闪念 ──
    if (this.plugin.isFeatureEnabled("quickCapture")) {
      new Setting(containerEl).setName("快速闪念").setHeading();
      new Setting(containerEl)
        .setName("闪念收件箱路径")
        .addText((t) => {
          new VaultPathSuggest(this.app, t.inputEl, "markdown");
          t.setPlaceholder("inbox.md").setValue(this.plugin.settings.inboxPath).onChange(async (v) => {
            this.plugin.settings.inboxPath = v.trim() || "inbox.md";
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName("写入位置")
        .addDropdown((d) =>
          d
            .addOption("top", "顶部（YAML Frontmatter 之后）")
            .addOption("bottom", "文末追加")
            .setValue(this.plugin.settings.captureInsertMode)
            .onChange(async (v) => {
              this.plugin.settings.captureInsertMode = v;
              await this.plugin.saveSettings();
            })
        );
    }

    // ── 四、Git 管理面板 ──
    if (this.plugin.isFeatureEnabled("gitPanel")) {
      new Setting(containerEl).setName("Git 面板与同步配置").setHeading();
      new Setting(containerEl)
        .setName("默认提交信息模板")
        .setDesc("留空提交时自动套用，支持 {{date}}")
        .addText((t) =>
          t
            .setPlaceholder("vault backup: {{date}}")
            .setValue(this.plugin.settings.gitCommitTemplate)
            .onChange(async (v) => {
              this.plugin.settings.gitCommitTemplate = v.trim() || "vault backup: {{date}}";
              await this.plugin.saveSettings();
            })
        );
      new Setting(containerEl)
        .setName("定时自动提交同步（分钟）")
        .setDesc("填 0 表示关闭")
        .addText((t) =>
          t.setValue(String(this.plugin.settings.gitAutoSyncMinutes)).onChange(async (v) => {
            this.plugin.settings.gitAutoSyncMinutes = Math.max(0, Number.parseInt(v, 10) || 0);
            await this.plugin.saveSettings();
            this.plugin.resetAutoSyncTimer();
          })
        );
      new Setting(containerEl)
        .setName("启动时自动 Pull")
        .addToggle((t) =>
          t.setValue(this.plugin.settings.gitAutoPullOnStart).onChange(async (v) => {
            this.plugin.settings.gitAutoPullOnStart = v;
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("Git 可执行文件路径")
        .setDesc("默认 git；若系统 PATH 未包含可填绝对路径（如 /usr/bin/git）")
        .addText((t) =>
          t
            .setPlaceholder("git")
            .setValue(this.plugin.settings.gitBinary || "git")
            .onChange(async (v) => {
              this.plugin.settings.gitBinary = v.trim() || "git";
              this.plugin._gitService = undefined;
              await this.plugin.saveSettings();
            })
        );
      new Setting(containerEl)
        .setName("Git 命令超时（毫秒）")
        .setDesc("默认 30000（30 秒），大型仓库或网络较慢时可适当调大")
        .addText((t) =>
          t
            .setPlaceholder("30000")
            .setValue(String(this.plugin.settings.gitTimeoutMs || 30000))
            .onChange(async (v) => {
              const ms = Number.parseInt(v, 10);
              this.plugin.settings.gitTimeoutMs = Number.isFinite(ms) && ms >= 3000 ? Math.min(300000, ms) : 30000;
              this.plugin._gitService = undefined;
              await this.plugin.saveSettings();
            })
        );
    }

    // ── 五、番茄钟 ──
    if (this.plugin.isFeatureEnabled("pomodoro")) {
      new Setting(containerEl).setName("番茄钟配置").setHeading();
      new Setting(containerEl)
        .setName("专注时长（分钟）")
        .addText((t) =>
          t.setValue(String(this.plugin.settings.pomodoroWorkMinutes)).onChange(async (v) => {
            this.plugin.settings.pomodoroWorkMinutes = Math.max(1, Number.parseInt(v, 10) || 25);
            await this.plugin.saveSettings();
            if (this.plugin.pomodoro && this.plugin.pomodoro.phase === "idle") {
              this.plugin.pomodoro.reset();
              this.plugin.updatePomodoroStatusBar();
            }
          })
        );
      new Setting(containerEl)
        .setName("短休时长（分钟）")
        .addText((t) =>
          t.setValue(String(this.plugin.settings.pomodoroBreakMinutes)).onChange(async (v) => {
            this.plugin.settings.pomodoroBreakMinutes = Math.max(1, Number.parseInt(v, 10) || 5);
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("长休时长（分钟）")
        .setDesc("每完成一轮番茄循环后建议开启的长休息时长")
        .addText((t) =>
          t.setValue(String(this.plugin.settings.pomodoroLongBreakMinutes ?? 15)).onChange(async (v) => {
            this.plugin.settings.pomodoroLongBreakMinutes = Math.max(1, Number.parseInt(v, 10) || 15);
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("长休间隔（轮次）")
        .setDesc("连续完成多少个专注番茄后推荐进入长休（默认 4 轮）")
        .addText((t) =>
          t.setValue(String(this.plugin.settings.pomodoroLongBreakInterval ?? 4)).onChange(async (v) => {
            this.plugin.settings.pomodoroLongBreakInterval = Math.max(2, Number.parseInt(v, 10) || 4);
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("每日番茄目标（个）")
        .setDesc("用于状态栏、工作台与全屏番茄钟的每日圆点进度展示")
        .addText((t) =>
          t.setValue(String(this.plugin.settings.pomodoroDailyGoal ?? 8)).onChange(async (v) => {
            this.plugin.settings.pomodoroDailyGoal = Math.max(1, Number.parseInt(v, 10) || 8);
            await this.plugin.saveSettings();
            this.plugin.updatePomodoroStatusBar();
          })
        );
      new Setting(containerEl)
        .setName("专注完成后自动开始休息")
        .setDesc("倒计时归零后自动衔接短休或长休，无需手动点击")
        .addToggle((t) =>
          t.setValue(Boolean(this.plugin.settings.pomodoroAutoStartBreak)).onChange(async (v) => {
            this.plugin.settings.pomodoroAutoStartBreak = v;
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("休息结束后自动开始下一轮专注")
        .addToggle((t) =>
          t.setValue(Boolean(this.plugin.settings.pomodoroAutoStartWork)).onChange(async (v) => {
            this.plugin.settings.pomodoroAutoStartWork = v;
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("阶段完成提示音")
        .setDesc("使用本地 Web Audio 合成柔和三和弦钟声，零外链依赖")
        .addToggle((t) =>
          t.setValue(this.plugin.settings.pomodoroSoundEnabled !== false).onChange(async (v) => {
            this.plugin.settings.pomodoroSoundEnabled = v;
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("全屏专注默认离线白噪音")
        .setDesc("进入全屏沉浸番茄钟时自动播放的纯本地合成氛围音")
        .addDropdown((d) =>
          d
            .addOption("off", "静音")
            .addOption("rain", "雨声粉噪")
            .addOption("brown", "深棕白噪")
            .addOption("cafe", "低频氛围")
            .setValue(this.plugin.settings.pomodoroAmbientSound || "off")
            .onChange(async (v) => {
              this.plugin.settings.pomodoroAmbientSound = v as "off" | "rain" | "brown" | "cafe";
              await this.plugin.saveSettings();
            })
        );
    }

    // ── 六、AI 辅助 ──
    if (this.plugin.isFeatureEnabled("aiAssist")) {
      new Setting(containerEl).setName("AI 辅助接口（OpenAI 兼容）").setHeading();
      new Setting(containerEl)
        .setName("服务商 / 本地端口预设")
        .setDesc("一键填入常用 API 地址与默认端口")
        .addDropdown((d) => {
          d.addOption("", "- 选择预设 -");
          d.addOption("https://api.openai.com/v1", "OpenAI (api.openai.com)");
          d.addOption("https://api.deepseek.com/v1", "DeepSeek (api.deepseek.com)");
          d.addOption("https://api.siliconflow.cn/v1", "SiliconFlow (api.siliconflow.cn)");
          d.addOption("http://127.0.0.1:11434/v1", "本地 Ollama (:11434)");
          d.addOption("http://127.0.0.1:1234/v1", "本地 LM Studio (:1234)");
          d.addOption("http://127.0.0.1:8000/v1", "本地 vLLM / OpenAI-API (:8000)");
          d.onChange(async (v) => {
            if (!v) return;
            this.plugin.settings.aiBaseUrl = v;
            await this.plugin.saveSettings();
            this.display();
          });
        });
      let aiBaseUrlInput: any = null;
      new Setting(containerEl)
        .setName("自定义本地端口")
        .setDesc("快速将本机服务端口设为 http://127.0.0.1:<端口>/v1（如 11434、8080、3000）")
        .addText((t) => {
          const m = String(this.plugin.settings.aiBaseUrl || "").match(/:(\d+)/);
          t.setPlaceholder("11434").setValue(m ? m[1] : "").onChange(async (portStr) => {
            const port = portStr.replace(/\D/g, "");
            if (!port) return;
            const cur = String(this.plugin.settings.aiBaseUrl || "").trim();
            if (/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?/i.test(cur)) {
              this.plugin.settings.aiBaseUrl = cur.replace(/(https?:\/\/[^/:]+)(?::\d+)?/i, `$1:${port}`);
            } else {
              this.plugin.settings.aiBaseUrl = `http://127.0.0.1:${port}/v1`;
            }
            aiBaseUrlInput?.setValue(this.plugin.settings.aiBaseUrl);
            await this.plugin.saveSettings();
          });
        })
        .addButton((b) =>
          b.setButtonText("测试连通性").onClick(async () => {
            try {
              const { chatCompletion } = require("./services/aiService");
              await chatCompletion([{ role: "user", content: "Reply OK" }], this.plugin.settings);
              new Notice("✅ AI 接口连通正常", 5000);
            } catch (e) {
              new Notice("❌ AI 接口测试失败：" + (e as Error)?.message, 7000);
            }
          })
        );
      new Setting(containerEl)
        .setName("API Base URL")
        .setDesc("支持 OpenAI、DeepSeek、SiliconFlow 或本地 Ollama（如 http://localhost:11434/v1）")
        .addText((t) => {
          aiBaseUrlInput = t;
          t
            .setPlaceholder("https://api.openai.com/v1")
            .setValue(this.plugin.settings.aiBaseUrl)
            .onChange(async (v) => {
              this.plugin.settings.aiBaseUrl = v.trim();
              await this.plugin.saveSettings();
            });
        });
      new Setting(containerEl)
        .setName("API Key")
        .setDesc("本地 Ollama 可留空；密钥仅保存在本地插件 data.json")
        .addText((t) => {
          t.inputEl.type = "password";
          t.setPlaceholder("sk-...").setValue(this.plugin.settings.aiApiKey).onChange(async (v) => {
            this.plugin.settings.aiApiKey = v.trim();
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName("模型名称")
        .addText((t) =>
          t.setPlaceholder("gpt-4o-mini").setValue(this.plugin.settings.aiModel).onChange(async (v) => {
            this.plugin.settings.aiModel = v.trim();
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("自动出题默认题数")
        .addText((t) =>
          t.setValue(String(this.plugin.settings.aiQuizCount)).onChange(async (v) => {
            this.plugin.settings.aiQuizCount = Math.max(1, Math.min(20, Number.parseInt(v, 10) || 5));
            await this.plugin.saveSettings();
          })
        );
    }

    // ── 七、互动自测 ──
    if (this.plugin.isFeatureEnabled("quizEngine")) {
      new Setting(containerEl).setName("SM-2 知识自测配置").setHeading();
      new Setting(containerEl)
        .setName("题库笔记目录")
        .addText((t) =>
          t.setPlaceholder("notes").setValue(this.plugin.settings.quizFolder).onChange(async (v) => {
            this.plugin.settings.quizFolder = v.trim();
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("错题复盘导出路径")
        .addText((t) =>
          t
            .setPlaceholder("notes/错题复盘.md")
            .setValue(this.plugin.settings.quizWrongExportPath)
            .onChange(async (v) => {
              this.plugin.settings.quizWrongExportPath = v.trim() || "notes/错题复盘.md";
              await this.plugin.saveSettings();
            })
        );
      new Setting(containerEl)
        .setName("互动 HTML 题库导出目录")
        .setDesc("一键导出离线可玩的单文件 HTML 题库存放目录（默认 exports/quiz）")
        .addText((t) => {
          new VaultPathSuggest(this.app, t.inputEl, "folder");
          t
            .setPlaceholder("exports/quiz")
            .setValue(this.plugin.settings.quizExportFolder || "exports/quiz")
            .onChange(async (v) => {
              this.plugin.settings.quizExportFolder = v.trim() || "exports/quiz";
              await this.plugin.saveSettings();
            });
        });
      new Setting(containerEl)
        .setName("重置答题记录")
        .addButton((b) =>
          b
            .setWarning()
            .setButtonText("清空记录")
            .onClick(async () => {
              this.plugin.settings.quizStore = {
                version: 2,
                times: 0,
                best: null,
                totalScore: 0,
                totalCorrect: 0,
                totalQuestions: 0,
                history: [],
                mastery: {}
              };
              await this.plugin.saveSettings();
              new Notice("答题记录已清空");
            })
        );
    }

    if (this.plugin.isFeatureEnabled("vaultDoctor")) {
      new Setting(containerEl).setName("Vault 健康体检").setHeading();
      new Setting(containerEl)
        .setName("立即运行健康体检")
        .addButton((b) => b.setButtonText("运行体检").onClick(() => this.plugin.openDoctorModal()));
    }

    // ── 八、日记中心 ──
    if (this.plugin.isFeatureEnabled("dailyJournal")) {
      new Setting(containerEl).setName("日记中心").setHeading();
      new Setting(containerEl)
        .setName("日期格式")
        .addText((t) =>
          t.setPlaceholder("YYYY-MM-DD").setValue(this.plugin.settings.dailyDateFormat).onChange(async (v) => {
            this.plugin.settings.dailyDateFormat = v.trim() || "YYYY-MM-DD";
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("立即打开")
        .addButton((b) => b.setButtonText("今日日记").onClick(() => this.plugin.openDailyNote(0)));
    }

    // ── 九、任务中心 ──
    if (this.plugin.isFeatureEnabled("tasks")) {
      new Setting(containerEl).setName("任务中心").setHeading();
      new Setting(containerEl)
        .setName("新任务落盘文件")
        .addText((t) => {
          new VaultPathSuggest(this.app, t.inputEl, "markdown");
          t.setPlaceholder("vault/任务.md").setValue(this.plugin.settings.tasksPath).onChange(async (v) => {
            this.plugin.settings.tasksPath = v.trim() || "vault/任务.md";
            await this.plugin.saveSettings();
            this.plugin.refreshWorkbenchViews(true);
          });
        });
      new Setting(containerEl)
        .setName("打开任务中心")
        .addButton((b) => b.setButtonText("查看全库待办").onClick(() => this.plugin.openTaskCenter()));
    }

    // ── 九点五、目标模式 ──
    if (this.plugin.isFeatureEnabled("goals")) {
      new Setting(containerEl).setName("目标模式（年=月=周=日）").setHeading();
      new Setting(containerEl)
        .setName("目标文档存放目录")
        .setDesc("年度目标文件（<YYYY>.md）存放目录，默认 vault/目标")
        .addText((t) => {
          new VaultPathSuggest(this.app, t.inputEl, "folder");
          t.setPlaceholder("vault/目标").setValue(this.plugin.settings.goalFolder || "vault/目标").onChange(async (v) => {
            this.plugin.settings.goalFolder = v.trim() || "vault/目标";
            await this.plugin.saveSettings();
            this.plugin.refreshWorkbenchViews();
          });
        });
      new Setting(containerEl)
        .setName("快速打开")
        .addButton((b) => b.setButtonText("打开年度目标").onClick(() => this.plugin.openYearGoals()))
        .addButton((b) => b.setButtonText("AI 拆解当前目标").onClick(() => this.plugin.goalAiBreakdown()));
    }

    // ── 十、项目管理 ──
    if (this.plugin.isFeatureEnabled("projects")) {
      new Setting(containerEl).setName("项目管理").setHeading();
      new Setting(containerEl)
        .setName("新建项目")
        .addButton((b) => b.setButtonText("模板化创建").onClick(() => this.plugin.createProjectInteractive()));
    }

    // ── 十一、隐私区 ──
    if (this.plugin.isFeatureEnabled("privacy")) {
      new Setting(containerEl).setName("隐私区").setHeading();
      new Setting(containerEl)
        .setName("隐私区目录")
        .setDesc("锁定后该目录不进搜索/反向链接/图谱，且被 Git 排除；需重载 Obsidian 生效")
        .addText((t) => {
          new VaultPathSuggest(this.app, t.inputEl, "folder");
          t.setPlaceholder("vault/隐私").setValue(this.plugin.settings.privacyFolder).onChange(async (v) => {
            this.plugin.settings.privacyFolder = v.trim();
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName("一键切换")
        .addButton((b) => b.setButtonText("🔒 锁定").onClick(() => this.plugin.setPrivacy(true)))
        .addButton((b) => b.setButtonText("🔓 解锁").onClick(() => this.plugin.setPrivacy(false)));
    }

    // ── 十二、AI RAG 搜索 ──
    if (this.plugin.isFeatureEnabled("ragSearch")) {
      new Setting(containerEl).setName("AI RAG 搜索（SiliconFlow）").setHeading();
      new Setting(containerEl)
        .setName("API Key")
        .setDesc("https://siliconflow.cn 控制台获取")
        .addText((t) => {
          t.inputEl.type = "password";
          t.setPlaceholder("sk-…").setValue(this.plugin.settings.ragApiKey).onChange(async (v) => {
            this.plugin.settings.ragApiKey = v.trim();
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName("嵌入模型 / 重排模型")
        .addText((t) =>
          t.setPlaceholder("BAAI/bge-m3").setValue(this.plugin.settings.ragEmbedModel).onChange(async (v) => {
            this.plugin.settings.ragEmbedModel = v.trim() || "BAAI/bge-m3";
            await this.plugin.saveSettings();
          })
        )
        .addText((t) =>
          t.setPlaceholder("BAAI/bge-reranker-v2-m3").setValue(this.plugin.settings.ragRerankModel).onChange(async (v) => {
            this.plugin.settings.ragRerankModel = v.trim() || "BAAI/bge-reranker-v2-m3";
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("扫描范围（逗号分隔）")
        .setDesc("留空扫全库（自动排除 .obsidian/.trash/4-存档/隐私区）")
        .addText((t) =>
          t.setPlaceholder("notes,vault,wiki,_posts").setValue(this.plugin.settings.ragFolders).onChange(async (v) => {
            this.plugin.settings.ragFolders = v.trim();
            await this.plugin.saveSettings();
          })
        );
      let ragBaseUrlInput: any = null;
      new Setting(containerEl)
        .setName("RAG Base URL")
        .setDesc("默认 https://api.siliconflow.cn；可填本地 Ollama/Xinference 或自定义代理地址")
        .addText((t) => {
          ragBaseUrlInput = t;
          t
            .setPlaceholder("https://api.siliconflow.cn")
            .setValue(this.plugin.settings.ragBaseUrl || "https://api.siliconflow.cn")
            .onChange(async (v) => {
              this.plugin.settings.ragBaseUrl = v.trim() || "https://api.siliconflow.cn";
              await this.plugin.saveSettings();
            });
        });
      new Setting(containerEl)
        .setName("RAG 本地服务端口（可选）")
        .setDesc("若使用本地 Ollama (:11434) 或 Xinference (:9997)，填端口可自动更新上方 RAG Base URL")
        .addText((t) => {
          const m = String(this.plugin.settings.ragBaseUrl || "").match(/:(\d+)/);
          t.setPlaceholder("如 11434 / 9997").setValue(m ? m[1] : "").onChange(async (portStr) => {
            const port = portStr.replace(/\D/g, "");
            if (!port) return;
            this.plugin.settings.ragBaseUrl = `http://127.0.0.1:${port}`;
            ragBaseUrlInput?.setValue(this.plugin.settings.ragBaseUrl);
            await this.plugin.saveSettings();
          });
        })
        .addButton((b) =>
          b.setButtonText("恢复 SiliconFlow 默认").onClick(async () => {
            this.plugin.settings.ragBaseUrl = "https://api.siliconflow.cn";
            ragBaseUrlInput?.setValue(this.plugin.settings.ragBaseUrl);
            await this.plugin.saveSettings();
            new Notice("已恢复 RAG Base URL 为 https://api.siliconflow.cn");
          })
        );
      new Setting(containerEl)
        .setName("RAG 分块长度（字符）")
        .setDesc("单块文本长度上限（默认 600，范围 200-2000）")
        .addText((t) =>
          t
            .setPlaceholder("600")
            .setValue(String(this.plugin.settings.ragChunkChars || 600))
            .onChange(async (v) => {
              const n = Number.parseInt(v, 10);
              this.plugin.settings.ragChunkChars = Number.isFinite(n) ? Math.max(200, Math.min(2000, n)) : 600;
              await this.plugin.saveSettings();
            })
        );
      new Setting(containerEl)
        .setName("索引管理")
        .addButton((b) => b.setButtonText("构建/更新索引").onClick(() => this.plugin.buildRagIndex()))
        .addButton((b) => b.setButtonText("打开工作台卡片").onClick(() => this.plugin.activateWorkbenchView()))
        .addButton((b) => b.setButtonText("生成知识图谱").onClick(() => this.plugin.buildGraphNote()));
    }

    // ── 十三、Jev/Clef 决策 ──
    if (this.plugin.isFeatureEnabled("decision")) {
      new Setting(containerEl).setName("Jev / Clef TypeSafe 决策").setHeading();
      let decisionEndpointInput: any = null;
      new Setting(containerEl)
        .setName("决策网关端口")
        .setDesc("快捷修改本机 magpie 网关端口（默认 3425）")
        .addText((t) => {
          const m = String(this.plugin.settings.decisionEndpoint || "").match(/:(\d+)/);
          t.setPlaceholder("3425").setValue(m ? m[1] : "3425").onChange(async (portStr) => {
            const port = portStr.replace(/\D/g, "");
            if (!port) return;
            this.plugin.settings.decisionEndpoint = `http://127.0.0.1:${port}/v1/systemone`;
            decisionEndpointInput?.setValue(this.plugin.settings.decisionEndpoint);
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName("网关端点")
        .addText((t) => {
          decisionEndpointInput = t;
          t.setPlaceholder("http://127.0.0.1:3425/v1/systemone").setValue(this.plugin.settings.decisionEndpoint).onChange(async (v) => {
            this.plugin.settings.decisionEndpoint = v.trim();
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName("模型")
        .setDesc("Jev：vercel-jev/typesafe-ai/jev · Clef（可读图）：vercel-jev/typesafe-ai/clef")
        .addText((t) =>
          t.setValue(this.plugin.settings.decisionModel).onChange(async (v) => {
            this.plugin.settings.decisionModel = v.trim() || "vercel-jev/typesafe-ai/jev";
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("令牌")
        .setDesc("网关信任本机回环，可保留默认")
        .addText((t) => {
          t.inputEl.type = "password";
          t.setValue(this.plugin.settings.decisionToken).onChange(async (v) => {
            this.plugin.settings.decisionToken = v.trim() || "magpie";
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName("闪念自动归类")
        .setDesc("快速闪念写入后，内部调用决策接口判断应归入哪个区，结果只做提示不自动移动")
        .addToggle((t) =>
          t.setValue(this.plugin.settings.decisionAutoClassify !== false).onChange(async (v) => {
            this.plugin.settings.decisionAutoClassify = v;
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("归类置信度下限")
        .setDesc("低于该值不提示（0-1）")
        .addSlider((sl) =>
          sl.setLimits(0, 1, 0.05)
            .setValue(this.plugin.settings.decisionConfidenceFloor == null ? 0.6 : this.plugin.settings.decisionConfidenceFloor)
            .setDynamicTooltip()
            .onChange(async (v) => {
              this.plugin.settings.decisionConfidenceFloor = v;
              await this.plugin.saveSettings();
            })
        );
    }

    // ── 十四、附件管理 ──
    if (this.plugin.isFeatureEnabled("attachments")) {
      new Setting(containerEl).setName("附件管理").setHeading();
      new Setting(containerEl)
        .setName("扫描全库附件")
        .setDesc("检测孤儿附件、坏引用与体积榜；归档是移动不是删除")
        .addButton((b) => b.setButtonText("打开附件管理器").onClick(() => this.plugin.openAttachmentModal()));
    }

    // ── 十四点四、诗词与天气 ──
    new Setting(containerEl).setName("今日诗词与天气").setHeading();
    new Setting(containerEl)
      .setName("显示今日诗词")
      .setDesc("数据源 jinrishici.com（无需 Key）")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.showQuote !== false).onChange(async (v) => {
          this.plugin.settings.showQuote = v;
          await this.plugin.saveSettings();
          this.plugin.refreshWorkbenchViews();
        })
      );
    new Setting(containerEl)
      .setName("显示天气")
      .setDesc("OpenWeather 当前天气，需要免费 API Key")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.showWeather !== false).onChange(async (v) => {
          this.plugin.settings.showWeather = v;
          await this.plugin.saveSettings();
          this.plugin.refreshWorkbenchViews();
          this.display();
        })
      );
    if (this.plugin.settings.showWeather !== false) {
      new Setting(containerEl)
        .setName("OpenWeather API Key")
        .setDesc("openweathermap.org 注册后获取，缓存 30 分钟")
        .addText((t) => {
          t.inputEl.type = "password";
          t.setPlaceholder("粘贴 Key").setValue(this.plugin.settings.weatherApiKey || "").onChange(async (v) => {
            this.plugin.settings.weatherApiKey = v.trim();
            await this.plugin.saveSettings();
            this.plugin.refreshWorkbenchViews();
          });
        });
      new Setting(containerEl)
        .setName("城市")
        .setDesc("OpenWeather 城市名，例如 Yangling,CN")
        .addText((t) =>
          t.setPlaceholder("Yangling,CN").setValue(this.plugin.settings.weatherCity || "").onChange(async (v) => {
            this.plugin.settings.weatherCity = v.trim() || "Yangling,CN";
            await this.plugin.saveSettings();
            this.plugin.refreshWorkbenchViews();
          })
        );
      new Setting(containerEl)
        .setName("温度单位")
        .addDropdown((d) => {
          d.addOption("metric", "摄氏度 (°C)");
          d.addOption("imperial", "华氏度 (°F)");
          d.setValue(this.plugin.settings.weatherUnits || "metric");
          d.onChange(async (v) => {
            this.plugin.settings.weatherUnits = v;
            await this.plugin.saveSettings();
            this.plugin.refreshWorkbenchViews();
          });
        });
    }

    // ── 十四点五、文件浏览器整理（分栏/隐藏/分隔线）──
    new Setting(containerEl).setName("文件浏览器整理").setHeading();
    containerEl.createDiv({
      cls: "setting-item-description",
      text: "生成 CSS 片段隐藏指定目录并在指定目录后画分隔线，自动启用。原理见论坛 topic/44108：.nav-folder:has([data-path=…])"
    });
    new Setting(containerEl)
      .setName("隐藏这些目录")
      .setDesc("逗号分隔，例如 assets,scripts,panel")
      .addText((t) =>
        t.setValue(this.plugin.settings.explorerHideList || "").onChange(async (v) => {
          this.plugin.settings.explorerHideList = v;
          await this.plugin.saveSettings();
        })
      );
    new Setting(containerEl)
      .setName("在这些目录后加分隔线")
      .setDesc("逗号分隔，例如 vault,notes,wiki")
      .addText((t) =>
        t.setValue(this.plugin.settings.explorerSeparatorAfter || "").onChange(async (v) => {
          this.plugin.settings.explorerSeparatorAfter = v;
          await this.plugin.saveSettings();
        })
      );
    new Setting(containerEl)
      .setName("应用到文件浏览器")
      .addButton((b) => b.setButtonText("生成并启用样式").onClick(() => this.plugin.applyExplorerStyle()));

    // ── 十四点六、多维表格 ──
    if (this.plugin.isFeatureEnabled("bases")) {
      new Setting(containerEl).setName("多维表格").setHeading();
      new Setting(containerEl)
        .setName("新建工作表目录")
        .addText((t) => {
          new VaultPathSuggest(this.app, t.inputEl, "folder");
          t.setValue(this.plugin.settings.basesFolder || "vault/工作台").onChange(async (v) => {
            this.plugin.settings.basesFolder = v.trim() || "vault/工作台";
            await this.plugin.saveSettings();
          });
        });
    }

    // ── 十四点七、Zotero 原生 API 与 Linter 扩展 ──
    new Setting(containerEl).setName("Zotero 原生 API 与 Linter 扩展").setHeading();
    new Setting(containerEl)
      .setName("Zotero API Key")
      .setDesc("zotero.org/settings/keys 生成（允许读取文库）")
      .addText((t) => {
        t.inputEl.type = "password";
        t.setPlaceholder("粘贴 Zotero API Key").setValue(this.plugin.settings.zoteroApiKey || "").onChange(async (v) => {
          this.plugin.settings.zoteroApiKey = v.trim();
          await this.plugin.saveSettings();
        });
      });
    new Setting(containerEl)
      .setName("Zotero 用户 / 群组 ID")
      .setDesc("zotero.org/settings/keys 页面上方的数字 ID")
      .addText((t) =>
        t.setPlaceholder("例如 1234567").setValue(this.plugin.settings.zoteroUserId || "").onChange(async (v) => {
          this.plugin.settings.zoteroUserId = v.trim();
          await this.plugin.saveSettings();
        })
      );
    new Setting(containerEl)
      .setName("Zotero 库类型")
      .addDropdown((d) => {
        d.addOption("user", "个人库 (users)");
        d.addOption("group", "群组库 (groups)");
        d.setValue(this.plugin.settings.zoteroLibraryType || "user");
        d.onChange(async (v) => {
          this.plugin.settings.zoteroLibraryType = v;
          await this.plugin.saveSettings();
        });
      });
    new Setting(containerEl)
      .setName("Zotero 文献笔记导入目录")
      .addText((t) => {
        new VaultPathSuggest(this.app, t.inputEl, "folder");
        t.setPlaceholder("vault/文献笔记").setValue(this.plugin.settings.zoteroImportFolder || "vault/文献笔记").onChange(async (v) => {
          this.plugin.settings.zoteroImportFolder = v.trim() || "vault/文献笔记";
          await this.plugin.saveSettings();
        });
      });
    new Setting(containerEl)
      .setName("默认行内引用格式")
      .addDropdown((d) => {
        d.addOption("author-year", "Author (Year)");
        d.addOption("pandoc", "Pandoc [@citekey]");
        d.addOption("wikilink", "Wikilink [[key|Author (Year)]]");
        d.addOption("footnote", "脚注 [^citekey]");
        d.addOption("latex", "LaTeX \\cite{citekey}");
        d.setValue(this.plugin.settings.zoteroCitationStyle || "author-year");
        d.onChange(async (v) => {
          this.plugin.settings.zoteroCitationStyle = v;
          await this.plugin.saveSettings();
        });
      });
    new Setting(containerEl)
      .setName("Zotero 桌面本地 API 回退")
      .setDesc("云端 API 未配置或不可达时，自动尝试 Zotero 桌面端 127.0.0.1:23119")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.zoteroUseLocalApi !== false).onChange(async (v) => {
          this.plugin.settings.zoteroUseLocalApi = v;
          await this.plugin.saveSettings();
        })
      );
    new Setting(containerEl)
      .setName("Linter：中英文与数字自动留白")
      .setDesc("格式化时自动在中英文、数字之间补充空格（跳过代码块、公式与 URL）")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.lintCjkSpace !== false).onChange(async (v) => {
          this.plugin.settings.lintCjkSpace = v;
          await this.plugin.saveSettings();
        })
      );
    new Setting(containerEl)
      .setName("Linter：标题/代码块/公式块前后空行")
      .setDesc("自动在标题、``` 代码围栏和 $$ 数学块前后补齐空行")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.lintBlockEmptyLines !== false).onChange(async (v) => {
          this.plugin.settings.lintBlockEmptyLines = v;
          await this.plugin.saveSettings();
        })
      );
    new Setting(containerEl)
      .setName("Linter：YAML 标签与别名自动去重")
      .setDesc("通过 processFrontMatter 原子清理重复的 tags / aliases")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.lintDedupeYaml !== false).onChange(async (v) => {
          this.plugin.settings.lintDedupeYaml = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("模板引擎：允许 <%* %> JS 执行块（高权限）")
      .setDesc("默认关闭以防不可信笔记执行脚本；仅在需要自定义模板 JS 逻辑时开启")
      .addToggle((t) =>
        t.setValue(Boolean(this.plugin.settings.templateAllowJs)).onChange(async (v) => {
          this.plugin.settings.templateAllowJs = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl).setName("Go 混合内核与调试性能").setHeading();
    new Setting(containerEl)
      .setName("Go 引擎调度模式")
      .setDesc("auto 优先尝试 workbench.wasm -> workbenchd -> 原生 TS 回退")
      .addDropdown((d) => {
        d.addOption("auto", "自动 (WASM -> Daemon -> TS)");
        d.addOption("wasm", "仅 Go WASM");
        d.addOption("daemon", "仅本地 workbenchd 守护进程");
        d.addOption("ts-fallback", "仅原生 TypeScript");
        d.setValue(this.plugin.settings.goEngineMode || "auto");
        d.onChange(async (v) => {
          this.plugin.settings.goEngineMode = v;
          await this.plugin.saveSettings();
          require("./core/goBridge").resetGoBridgeCircuit();
        });
      });
    new Setting(containerEl)
      .setName("Go Daemon 地址")
      .setDesc("本地 workbenchd HTTP 服务地址（默认 http://127.0.0.1:27124）")
      .addText((t) =>
        t.setPlaceholder("http://127.0.0.1:27124").setValue(this.plugin.settings.goDaemonUrl || "http://127.0.0.1:27124").onChange(async (v) => {
          this.plugin.settings.goDaemonUrl = v.trim() || "http://127.0.0.1:27124";
          await this.plugin.saveSettings();
          require("./core/goBridge").resetGoBridgeCircuit();
        })
      );
    new Setting(containerEl)
      .setName("Go Daemon 认证 Token（可选）")
      .setDesc("对应 workbenchd 的 -token / OWB_DAEMON_TOKEN")
      .addText((t) => {
        t.inputEl.type = "password";
        t.setPlaceholder("留空则不带 X-OWB-Token").setValue(this.plugin.settings.goDaemonToken || "").onChange(async (v) => {
          this.plugin.settings.goDaemonToken = v.trim();
          await this.plugin.saveSettings();
          require("./core/goBridge").resetGoBridgeCircuit();
        });
      })
      .addButton((b) =>
        b.setButtonText("检测内核状态").onClick(async () => {
          const bridge = require("./core/goBridge");
          bridge.resetGoBridgeCircuit();
          const resolved = await bridge.resolveGoEngine(this.app, this.plugin.settings, this.plugin.manifest?.id || "obsidian-workbench");
          if (!resolved) {
            new Notice("当前运行在 TS 回退模式（未检测到 workbench.wasm 或 workbenchd）", 6000);
          } else if (resolved.mode === "wasm") {
            new Notice(`Go WASM 内核已就绪 (${resolved.api.version})`, 5000);
          } else {
            new Notice(`Go 守护进程已连接：${resolved.url}`, 5000);
          }
        })
      );
    new Setting(containerEl)
      .setName("显示渲染耗时面板")
      .setDesc("工作台底部输出 render/data/heat 各阶段耗时与缓存命中情况")
      .addToggle((t) =>
        t.setValue(Boolean(this.plugin.settings.debugPerf)).onChange(async (v) => {
          this.plugin.settings.debugPerf = v;
          await this.plugin.saveSettings();
          this.plugin.refreshWorkbenchViews();
        })
      );
    new Setting(containerEl)
      .setName("允许代码块执行")
      .setDesc("run-js / run-python / run-sh 代码块的运行按钮。每次执行都会二次确认；默认关闭")
      .addToggle((t) =>
        t.setValue(Boolean(this.plugin.settings.codeExecEnabled)).onChange(async (v) => {
          this.plugin.settings.codeExecEnabled = v;
          await this.plugin.saveSettings();
          this.display();
        })
      );
    if (this.plugin.settings.codeExecEnabled) {
      new Setting(containerEl)
        .setName("执行超时（秒）")
        .addSlider((sl) =>
          sl.setLimits(5, 120, 5)
            .setValue(this.plugin.settings.codeExecTimeoutSec || 20)
            .setDynamicTooltip()
            .onChange(async (v) => {
              this.plugin.settings.codeExecTimeoutSec = v;
              await this.plugin.saveSettings();
            })
        );
      new Setting(containerEl)
        .setName("Python 解释器")
        .setDesc("留空默认 python3")
        .addText((t) =>
          t.setValue(this.plugin.settings.pythonPath || "python3").onChange(async (v) => {
            this.plugin.settings.pythonPath = v.trim() || "python3";
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("增强标准代码块（js / python / bash / r）")
        .setDesc("参考 obsidian-execute-code：保留原生语法高亮，在预览视图右上角挂载运行按钮与内联输出")
        .addToggle((t) =>
          t.setValue(this.plugin.settings.codeExecStandardBlocks !== false).onChange(async (v) => {
            this.plugin.settings.codeExecStandardBlocks = v;
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("JS 持久会话（跨代码块共享变量）")
        .setDesc("同一篇笔记内多个 JS 代码块共享 session 变量池，支持工具栏一键重置")
        .addToggle((t) =>
          t.setValue(this.plugin.settings.codeExecPersistentSession !== false).onChange(async (v) => {
            this.plugin.settings.codeExecPersistentSession = v;
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("持久化已信任笔记列表")
        .setDesc("退出时保存信任记录，下次打开无需重复确认已信任的笔记")
        .addToggle((t) =>
          t.setValue(this.plugin.settings.codeExecPersistTrust !== false).onChange(async (v) => {
            this.plugin.settings.codeExecPersistTrust = v;
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("清空已信任笔记列表")
        .addButton((b) =>
          b.setButtonText("立即清空").onClick(async () => {
            require("./services/codeRunner").loadTrustedNotes([]);
            this.plugin.settings.codeExecTrustedNotes = [];
            await this.plugin.saveSettings();
            new Notice("已清空受信任笔记列表");
          })
        );
    }

    // ── 十四点八、Quarto PDF / 书本导出 ──
    if (this.plugin.isFeatureEnabled("quartoExport")) {
      new Setting(containerEl).setName("Quarto PDF / 书本导出").setHeading();
      new Setting(containerEl)
        .setName("导出输出目录")
        .setDesc("PDF / HTML / LaTeX 产物存放目录（默认 vault/导出）")
        .addText((t) => {
          new VaultPathSuggest(this.app, t.inputEl, "folder");
          t.setValue(this.plugin.settings.quartoOutputFolder || "vault/导出").onChange(async (v) => {
            this.plugin.settings.quartoOutputFolder = v.trim() || "vault/导出";
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName("默认 PDF 引擎")
        .addDropdown((d) => {
          d.addOption("auto", "自动（优先 Chromium / Electron）");
          d.addOption("chromium", "Chromium / Electron printToPDF");
          d.addOption("latex", "LaTeX (xelatex / pdflatex)");
          d.setValue(this.plugin.settings.quartoDefaultEngine || "auto");
          d.onChange(async (v) => {
            this.plugin.settings.quartoDefaultEngine = v;
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName("默认排版主题")
        .addDropdown((d) => {
          d.addOption("academic", "Academic（学术）");
          d.addOption("book", "Book（经典书籍）");
          d.addOption("ieee", "IEEE（双栏论文）");
          d.addOption("minimal", "Minimal（极简）");
          d.setValue(this.plugin.settings.quartoDefaultTheme || "academic");
          d.onChange(async (v) => {
            this.plugin.settings.quartoDefaultTheme = v;
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName("默认纸张尺寸")
        .addDropdown((d) => {
          d.addOption("a4", "A4 (210 × 297 mm)");
          d.addOption("letter", "US Letter (8.5 × 11 in)");
          d.setValue(this.plugin.settings.quartoPaperSize || "a4");
          d.onChange(async (v) => {
            this.plugin.settings.quartoPaperSize = v;
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName("LaTeX 编译器路径")
        .setDesc("仅在选择 LaTeX 引擎时使用，默认 xelatex")
        .addText((t) =>
          t.setValue(this.plugin.settings.quartoLatexBinary || "xelatex").onChange(async (v) => {
            this.plugin.settings.quartoLatexBinary = v.trim() || "xelatex";
            await this.plugin.saveSettings();
          })
        );
    }
    new Setting(containerEl)
      .setName("清空热力缓存并重渲染")
      .addButton((b) =>
        b.setButtonText("立即重算").onClick(() => {
          for (const leaf of this.app.workspace.getLeavesOfType("owb-workbench-view")) {
            (leaf.view as any)?.invalidateHeat?.();
          }
          this.plugin.refreshWorkbenchViews();
          new Notice("缓存已清空");
        })
      );


    // ── 十四点九、学术论文与公式排版（Typst / LaTeX / TexLab） ──
    if (this.plugin.isFeatureEnabled("academicTypeset")) {
      new Setting(containerEl).setName("学术论文与公式排版（Typst / LaTeX / TexLab）").setHeading();
      new Setting(containerEl)
        .setName("Typst 可执行文件路径")
        .setDesc("默认 typst，用于编译 .typ 论文与 preview-typst 预览块")
        .addText((t) =>
          t.setValue(this.plugin.settings.typstBinary || "typst").onChange(async (v) => {
            this.plugin.settings.typstBinary = v.trim() || "typst";
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("TexLab 可执行文件路径")
        .setDesc("默认 texlab，用于 LaTeX 语言服务与环境检测")
        .addText((t) =>
          t.setValue(this.plugin.settings.texlabBinary || "texlab").onChange(async (v) => {
            this.plugin.settings.texlabBinary = v.trim() || "texlab";
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("打开学术排版工作台")
        .setDesc("公式模板、LaTeX→Typst 转换、公式静态校验与论文工程向导")
        .addButton((b) =>
          b.setButtonText("打开工作台").onClick(() => this.plugin.openAcademicModal("formula"))
        );
    }


    // ── 十五点五、飞书协同配置（Feishu / Lark） ──
    if (this.plugin.isFeatureEnabled("feishuSync")) {
      new Setting(containerEl).setName("飞书协同（Feishu / Lark）").setHeading();
      new Setting(containerEl)
        .setName("自建应用 App ID")
        .setDesc("用于云文档 (Docx)、多维表格 (Bitable) 与群消息 API")
        .addText((t) =>
          t.setPlaceholder("cli_xxxxxxxx").setValue(this.plugin.settings.feishuAppId || "").onChange(async (v) => {
            this.plugin.settings.feishuAppId = v.trim();
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("自建应用 App Secret")
        .addText((t) => {
          t.inputEl.type = "password";
          t.setPlaceholder("••••••••").setValue(this.plugin.settings.feishuAppSecret || "").onChange(async (v) => {
            this.plugin.settings.feishuAppSecret = v.trim();
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName("自定义机器人 Webhook URL")
        .setDesc("零应用审批快速推送工作台简报与 Git 摘要")
        .addText((t) =>
          t.setPlaceholder("https://open.feishu.cn/open-apis/bot/v2/hook/…").setValue(this.plugin.settings.feishuWebhookUrl || "").onChange(async (v) => {
            this.plugin.settings.feishuWebhookUrl = v.trim();
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("Webhook 签名密钥（可选）")
        .addText((t) => {
          t.inputEl.type = "password";
          t.setPlaceholder("留空则不签名").setValue(this.plugin.settings.feishuWebhookSecret || "").onChange(async (v) => {
            this.plugin.settings.feishuWebhookSecret = v.trim();
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName("默认推送群聊 Chat ID")
        .addText((t) =>
          t.setPlaceholder("oc_xxxxxxxx").setValue(this.plugin.settings.feishuDefaultChatId || "").onChange(async (v) => {
            this.plugin.settings.feishuDefaultChatId = v.trim();
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("默认多维表格 App Token / Table ID")
        .setDesc("用于飞书协同子页面预填 Bitable 同步目标")
        .addText((t) =>
          t.setPlaceholder("App Token").setValue(this.plugin.settings.feishuBitableAppToken || "").onChange(async (v) => {
            this.plugin.settings.feishuBitableAppToken = v.trim();
            await this.plugin.saveSettings();
          })
        )
        .addText((t) =>
          t.setPlaceholder("Table ID").setValue(this.plugin.settings.feishuBitableTableId || "").onChange(async (v) => {
            this.plugin.settings.feishuBitableTableId = v.trim();
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("飞书文档本地同步目录")
        .addText((t) => {
          new VaultPathSuggest(this.app, t.inputEl, "folder");
          t.setValue(this.plugin.settings.feishuSyncFolder || "vault/飞书文档").onChange(async (v) => {
            this.plugin.settings.feishuSyncFolder = v.trim() || "vault/飞书文档";
            await this.plugin.saveSettings();
          });
        });
      new Setting(containerEl)
        .setName("Git 同步完成后自动推送飞书摘要")
        .addToggle((t) =>
          t.setValue(Boolean(this.plugin.settings.feishuNotifyOnGitSync)).onChange(async (v) => {
            this.plugin.settings.feishuNotifyOnGitSync = v;
            await this.plugin.saveSettings();
          })
        );
    }

    // ── 十五、图片工具 ──
    if (this.plugin.isFeatureEnabled("imageTools")) {
      new Setting(containerEl).setName("图片工具").setHeading();
      this.plugin.ensurePluginDirBound?.();
      const info = require("./services/imageService").engineInfo();
      new Setting(containerEl)
        .setName("转换引擎")
        .setDesc(
          info.engine === "sharp"
            ? "sharp（libvips " + (info.libvips || "?") + "）· 支持 AVIF 与高质量重采样"
            : "Canvas 兜底（webp/jpeg/png）。要启用 AVIF 与更快转换：在插件目录执行 pnpm add sharp 后重启 Obsidian" +
              (info.error ? " · 原因：" + String(info.error).slice(0, 100) : "")
        )
        .addButton((b) => b.setButtonText("打开图片工具").onClick(() => this.plugin.openImageToolsModal()));
    }
  }
}

export {
  FEATURE_META,
  WorkbenchSettingTab
};
