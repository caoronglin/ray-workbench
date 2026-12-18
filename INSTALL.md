# Obsidian Workbench (`v4.8.0`) 安装、配置与开发指南

> 主仓库：<https://github.com/caoronglin/ray-workbench>

---

## 一、快速安装（普通用户）

1. 将编译好的插件目录（或 Release 压缩包 `obsidian-workbench-v*.zip` 解压后）放入目标 Vault 的插件目录：
   ```text
   <你的库>/.obsidian/plugins/obsidian-workbench/
   ```
   最小运行仅需：`main.js`、`manifest.json`、`styles.css`；如需 Go WebAssembly 加速，可一并放入 `workbench.wasm` 与 `wasm_exec.js`。
2. 打开 Obsidian → **设置** → **第三方插件** → 关闭「安全模式」→ 点击刷新 → 启用 **Obsidian Workbench**。
3. 左侧功能区（Ribbon）出现工作台图标即安装成功；可通过快捷键或命令面板执行全部 **47 条声明式命令**。

> 已通过 `manifest.json`（`"isDesktopOnly": false`）开放移动端兼容性；依赖系统 CLI 的功能（Git、`python3`、`xelatex`/`typst`/`quarto`、原生 `sharp`）会在 `src/core/platform.ts` 中自动按桌面端能力门控，不会在移动端报错阻断主流程。

---

## 二、23 项独立功能开关与推荐预设

在 **设置 → Obsidian Workbench** 中，每个模块可独立开启/关闭（关闭后不注册命令与处理器，真正零后台开销）：

| 预设 | 说明 |
| --- | --- |
| **✍️ 极简写作** | 保留工作台、快速闪念、番茄钟、日记、自动格式化与学术基础，适合专注写作 |
| **🚀 全功能开启** | 一键开启除「隐私区」外的全部日常与高级科研协同模块 |

全部开关字段位于 `DEFAULT_SETTINGS.features`（`src/constants.ts`）：
- **工作流与时间**：`workbench`（工作台）、`dailyJournal`（日记）、`tasks`（任务中心）、`projects`（项目管理）、`goals`（年=月=周=日目标）、`pomodoro`（番茄钟）、`quickCapture`（快速闪念）
- **检索、数据与模板**：`ragSearch`（Hybrid RAG）、`bases`（多维表格）、`decision`（决策网关自动分类）
- **科研出版与代码**：`quartoExport`（Quarto 导出）、`academicTypeset`（Typst / LaTeX / TexLab）、`codeRunner`（代码块运行与 HTML 沙箱预览）
- **协同与工程运维**：`feishuSync`（飞书协同）、`gitPanel`（Git 面板）、`gitAdvanced`（Git Stash/Remote/冲突解决）、`quizEngine`（SM-2 自测）、`aiAssist`（AI 辅助与出题）、`vaultDoctor`（健康体检）、`autoFormat`（自动格式化）、`attachments`（附件与去重）、`imageTools`（图片转换）、`privacy`（隐私区隔离）

---

## 三、可选增强能力配置指南

| 能力 | 配置方式 | 未配置时的回退行为 |
| --- | --- | --- |
| **AVIF 高质量图片转码** | 在插件目录执行 `pnpm add sharp` 后重启 Obsidian | 自动回退 Canvas 转码（支持 WebP/JPEG/PNG，不含 AVIF） |
| **AI 语义向量检索 (RAG)** | 填写 SiliconFlow（或兼容 OpenAI Embeddings/Rerank 的端点）API Key | 自动降级为本地倒排索引加权 BM25 + 离线证据摘录 |
| **AI 辅助（Commit / 出题 / 拆解）** | 设置 AI Base URL（如 OpenAI / DeepSeek / 本机 Ollama）与模型名 | 仅相关 AI 按钮提示需配置 |
| **Jev / Clef 决策分类** | 本机网关 `http://127.0.0.1:3425/v1/systemone`（支持 Token 与模型选择） | 自动格式化与闪念归类跳过自动打标 |
| **Zotero 云端 + 本地文献** | 填写 Zotero `User/Group ID` 与 `API Key`；或启动 Zotero 桌面端（`127.0.0.1:23119`） | 无云端凭据时提示引导；本地未运行则只走云端 Web API v3 |
| **飞书全栈协同** | 填写应用 `App ID` / `App Secret`、可选群 Webhook（支持加签密钥）、默认同步目录与多维表格 Token | 可单独使用 Webhook 卡片通知；云文档 / Task v2 / OKR 提示补齐应用凭据 |
| **Quarto / Typst / LaTeX** | 本机安装 `quarto`、`typst`、`xelatex`、`texlab` 并确认可执行路径 | 导出与公式静态校验不阻塞，内置 JS LaTeX ↔ Typst 语法转换与 HTML 书本导出可用 |
| **Go WASM / `workbenchd` 引擎** | 编译 `workbench.wasm` 放于插件目录，或在设置「Go 混合加速引擎」填入 `http://127.0.0.1:27124` | 默认 `auto` 模式不可达时 1.2s 内触发断路器并无缝回退 TypeScript 实现 |
| **工作台天气卡片** | 填写 OpenWeather API Key 与城市名（如 `Yangling,CN`） | 自动隐藏天气组件，不阻塞工作台首屏渲染 |

> `node_modules/` 与二进制依赖不纳入版本库，跨设备迁移插件时可利用设置页底部的 **「导出配置 (JSON)」**，导出文件会自动剔除所有 API Key、飞书密钥与令牌。

---

## 四、目录与文档规约

- **日记**：默认 `vault/日记/YYYY-MM-DD.md`
- **任务清单与目标**：默认 `vault/任务.md` 与 `<goalFolder>/<YYYY>.md`（默认 `vault/目标/`）；任务扫描自动忽略配置目录、`.trash/`、`4-存档/` 及已配置的隐私目录 `privacyFolder`
- **附件与归档**：SHA-256 内容寻址统一落盘至 `assets/<YY>/<MM>/<sha256前16位>.<ext>`；孤儿附件、重复副本与转码旧原件归档至 `4-存档/<日期>_*/` 并自动附带 `README.md` 清单

---

## 五、二次开发与工程验证

### 环境准备
- `Node.js >= 26.3.0`、`pnpm >= 9.0.0`（锁定 `pnpm@9.15.0`）、可选 `Go >= 1.27`

```bash
pnpm install                          # 安装 esbuild / typescript / sharp 等依赖
pnpm build                            # 单文件打包 main.js (63+ 模块)
./node_modules/.bin/tsc --noEmit      # 全量严格 TypeScript 校验（0 处 @ts-nocheck）
pnpm lint                             # 静态安全审计（禁 innerHTML/eval/en-dash/enum，校验 styles.css 大括号）
pnpm test                             # 运行 tests/plugin.test.mjs 全部 49 项单元测试
node --test scripts/verify-core.mjs   # 运行 13 项架构、安全与 Go 内核集成断言
pnpm test:ablation                    # 运行 8 项定量性能/精度消融实验
pnpm dist                             # 生产构建并同步输出至 dist/obsidian-workbench/
```

### 源码结构（共 64 个 TS 源码文件）

```text
.
├── manifest.json / package.json / tsconfig.json / versions.json
├── styles.css                         全局样式（暗亮主题与移动端适配）
├── src/
│   ├── main.ts                        插件主类、命令/视图协同与生命周期
│   ├── settings.ts                    设置面板（含脱敏导出/导入、VaultPathSuggest、FEATURE_META）
│   ├── constants.ts                   23 项功能开关与全部配置默认值
│   ├── types.ts / utils.ts            严格类型契约、安全 URL 校验、配置迁移与并发工具
│   ├── core/                          6 个底座模块：registry / commands / processors / workerBridge / goBridge / platform
│   ├── services/                      33 个领域服务（Zero @ts-nocheck）
│   ├── modals/                        13 个交互弹窗（Task / Dedupe / Attachment / ImageTools / Git / Academic / Zotero 等）
│   └── views/                         7 个视图模块（workbench / git / quiz / rag / feishu / academic / subNav）
├── go-engine/                         29 个纯标准库 Go 内部包 + cmd/wasm + cmd/workbenchd
├── scripts/                           lint-check.mjs / esbuild.config.mjs / verify-core.mjs / ablation-test.mjs
└── tests/                             plugin.test.mjs (49 测) / ts-loader.mjs / stubs/obsidian.js
```

### 数据与索引存储位置
- 插件配置：`.obsidian/plugins/obsidian-workbench/data.json`
- RAG 增量索引：`.obsidian/plugins/obsidian-workbench/.rag-index.json`（支持基于 `file.stat.mtime` 自动增量更新，可随时重建或清空）
- Go `workbenchd` WAL 索引：`.obsidian/plugins/obsidian-workbench/index.wal`
