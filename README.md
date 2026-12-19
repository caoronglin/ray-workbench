<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-banner-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/images/hero-banner-light.svg">
    <img alt="Obsidian Workbench v4.8.0" src="docs/images/hero-banner-light.svg" width="100%">
  </picture>
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-v4.8.0-7c3aed?style=flat-square">
  <img alt="Engine" src="https://img.shields.io/badge/engine-TypeScript%20%2B%20Go%20Hybrid-059669?style=flat-square">
  <img alt="Platform" src="https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows%20%7C%20iOS%20%7C%20Android-2563eb?style=flat-square">
  <img alt="Go Deps" src="https://img.shields.io/badge/Go%20Stdlib-29%20Packages%20%C2%B7%200%20Deps-0ea5e9?style=flat-square">
  <img alt="License" src="https://img.shields.io/badge/license-MIT-475569?style=flat-square">
</p>

# Obsidian Workbench (`v4.8.0`)

一体化、模块化、严格按需懒加载的个人知识与学术工作台 Obsidian 插件（**TypeScript + Go Hybrid 双引擎**）。覆盖工作台仪表盘与**洞察镜**、Git 同步面板、Hybrid RAG / Omnisearch 倒排检索与溯源问答、原生 Dataview DQL 查询引擎、Templater 动态模板、Obsidian Linter 排版规范、SM-2 闪卡与**离线互动 HTML 题库导出**、Quarto PDF/书本导出、Typst & LaTeX 学术排版、ZotFlow 文献同步、安全代码块执行与 HTML 预览、飞书全栈协同（文档 / 多维表格 / Task v2 / OKR）、AES-256-GCM 笔记内容混淆加密、CRDT 跨端增量同步、SHA-256 附件去重与图片压缩转码。

> 安装配置与二次开发详细指引见 [INSTALL.md](INSTALL.md)，Go 原生引擎与 WASM 说明见 [go-engine/README.md](go-engine/README.md)。

---

## 界面预览（自动适配 GitHub 浅色 / 深色主题）

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/workbench-ui-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/images/workbench-ui-light.svg">
    <img alt="Obsidian Workbench UI Preview" src="docs/images/workbench-ui-light.svg" width="100%">
  </picture>
</p>

---

## 核心特性总览（23 个独立开关 · 不用就不启动）

所有模块均可在「设置 → Obsidian Workbench」独立启停（支持「极简写作」与「全功能开启」一键预设，且关键模块支持热切换无需重启）：

| 领域 | 模块开关 (`features.*`) | 核心能力 |
| --- | --- | --- |
| **知识工作台与洞察镜** | `workbench`、`dailyJournal`、`tasks`、`projects`、`goals`、`pomodoro`、`quickCapture` | 仪表盘 Hero、52 周写作热力图、**洞察镜（Vault 活跃/沉睡笔记与待复习统计）**、每日壁纸/诗词/天气、日记中心、任务中心（自动排除 `4-存档/` 与隐私区并支持实时筛选）、模板化项目、年/月/周/日四层目标拆解、快速闪念（自动带入编辑器选区）、番茄钟（含全屏沉浸模式） |
| **Hybrid RAG & Omnisearch** | `ragSearch` | SiliconFlow / OpenAI 兼容向量 + **内存倒排索引加权 BM25**（文件名 3x / 标题 2x / 正文 1x）+ RRF 融合 + Rerank；支持 `"短语"` / `-排除词` / `.ext` / `path:` 语法、Go WAL 增量持久化索引、Web Worker 后台加速及带 `[[笔记#标题]]` 双链的**溯源问答** |
| **原生 Dataview & 多维表格** | `workbench`、`bases` | 懒加载 `owb-dataview` / `dql` 代码块处理器，支持 `Key:: Value` / `[k:: v]` / `(k:: v)` 行内字段、`TABLE`/`LIST`/`TASK`、`FROM`/`WHERE`/`SORT`/`GROUP BY`/`LIMIT`、`mtime` 增量缓存与一键导出静态 Markdown 表格；自动扫描并创建 `.duowei` / `.base` 多维表格视图 |
| **学术出版与 ZotFlow** | `quartoExport`、`academicTypeset`、`workbench` | Quarto 风格单篇与书本（`_quarto.yml`）导出 PDF/HTML/Typst/LaTeX（支持 `ieee` 等模板与自定义纸张尺寸）；`preview-typst` 实时预览与 CM6 实时公式校验 + `@citekey` 补全；Zotero Web API v3 + 本地端 `127.0.0.1:23119` 回退 + 5 种引用格式 |
| **代码块执行与预览** | `codeRunner` | `run-js` / `run-python` / `run-sh` / `run-r` 与标准代码块增强（复制 / 长代码折叠 / 持久 JS 会话 / Matplotlib 内联图 / SVG XSS 净化）；`preview-html` 严格 `sandbox=""` 隔离沙箱 + 桌面/平板/手机视口切换 |
| **Templater & Linter** | `workbench`、`autoFormat` | `<% tp.date.now() %>` / `<% tp.file.title %>` 与受安全门禁保护的 `<%* ... %>` 动态模板；中英文与数字自动留白（保护代码/公式/URL）、块前后补空行、YAML `tags`/`aliases` 去重、同日幂等格式化 |
| **飞书全栈协同** | `feishuSync` | 飞书开放平台双向联动：当前笔记推送为云文档、关联云文档回拉、多维表格（Bitable）转静态 Markdown 表格、Task v2 幂等同步、OKR 拉取与年度目标进度互动卡片推送、每日工作台简报与 Webhook 签名校验 |
| **Git、题库、安全与资产** | `gitPanel`、`gitAdvanced`、`quizEngine`、`aiAssist`、`vaultDoctor`、`privacy`、`decision`、`attachments`、`imageTools` | Git 侧边栏（Stash / Remote / 冲突解决 / 定时同步 / 自定义 `git` 路径与超时）；SM-2 四级闪卡、AI 自动出题与**单文件离线互动 HTML 题库导出**；Vault 体检与坏链诊断；隐私区排除与 **AES-256-GCM 笔记内容混淆加密**；CRDT 跨端增量补丁；SHA-256 附件去重与图片转码 |

### 随库附带的主题 CSS 片段与配置脚本（`examples/`）
- `examples/snippets/`：4 套主题自适应 Obsidian CSS 片段（`outliner-guides.css` 大纲引导线、`colorful-tags.css` 彩色标签、`code-block.css` 代码块美化、`readable-width.css` 舒适阅读行宽），放进 `.obsidian/snippets/` 即可启用。
- `examples/quiz-template.html`：独立离线互动刷题 HTML 模板（亦可通过插件内「导出互动 HTML 题库」一键生成）。
- `examples/setup/`：工作台初始化参考脚本与配置日志。

---

## 多平台下载与安装矩阵

每次推送 `v*.*.*` 标签或手动触发 `Release Multi-Platform Obsidian Plugin & Go Engine` 工作流，GitHub Actions 会自动交叉编译并发布以下全部平台包（附带 `SHA256SUMS.txt`）：

| 目标平台 / 架构 | 推荐下载包 | 内含内容 |
| --- | --- | --- |
| **Windows (x64)** | `obsidian-workbench-v4.8.0-windows-amd64.zip` | 插件本体 + `workbench.wasm` + `workbenchd.exe` + CSS 片段 |
| **Windows (ARM64)** | `obsidian-workbench-v4.8.0-windows-arm64.zip` | 插件本体 + `workbench.wasm` + `workbenchd.exe` + CSS 片段 |
| **macOS (Apple Silicon / M1-M4)** | `obsidian-workbench-v4.8.0-darwin-arm64.tar.gz` | 插件本体 + `workbench.wasm` + `workbenchd` + CSS 片段 |
| **macOS (Intel)** | `obsidian-workbench-v4.8.0-darwin-amd64.tar.gz` | 插件本体 + `workbench.wasm` + `workbenchd` + CSS 片段 |
| **Linux (x64)** | `obsidian-workbench-v4.8.0-linux-amd64.tar.gz` | 插件本体 + `workbench.wasm` + `workbenchd` + CSS 片段 |
| **Linux (ARM64)** | `obsidian-workbench-v4.8.0-linux-arm64.tar.gz` | 插件本体 + `workbench.wasm` + `workbenchd` + CSS 片段 |
| **iOS / Android 移动端** | `obsidian-workbench-v4.8.0-mobile-wasm.zip` | 轻量插件本体 + `workbench.wasm`（零原生进程依赖） |
| **通用插件包 / BRAT** | `obsidian-workbench-v4.8.0-plugin.zip` | 标准插件目录（Release 同时平铺 `main.js`/`manifest.json`/`styles.css`/`versions.json` 支持 BRAT 直接安装） |

> 解压对应平台的压缩包后，将其中的 `obsidian-workbench/` 目录复制到你的 Vault 的 `.obsidian/plugins/` 下并在 Obsidian 中启用即可；如需启用原生多核加速，运行目录内 `bin/workbenchd`（桌面端）或在设置中启用 WASM 引擎（全端通用）。

---

## 系统架构（64 个严格 TS 文件 + 29 个纯标准库 Go 包）

<p align="center">
  <img alt="Obsidian Workbench Dual-Engine Architecture" src="docs/images/architecture.svg" width="100%">
</p>

### 严格懒加载与纵深安全基线
- **按需懒加载**：全部 6 个视图、13 个弹窗、设置面板及重型服务均通过 `src/core/registry.ts` 的 `createLazyLoader()` 在首次调用时加载；冷启动阶段不提前加载 `codeRunner`，不提前派生 `git` 子进程，普通无代码块笔记直接短路跳过后处理器。
- **纵深安全防护**：
  - 全库禁止 `innerHTML` / `outerHTML` / `eval()` / `dangerouslySetInnerHTML` / `window.prompt/alert/confirm`；
  - `preview-html` 默认零权限 `sandbox=""`，严禁 `allow-scripts` 与 `allow-same-origin` 同屏混用；SVG 输出经 `sanitizeSvgText()` 剥离脚本与危险事件；
  - 模板 `<%* ... %>` 默认关闭（`templateAllowJs: false`），受超时与 `Object.freeze(tp)` 保护；
  - Dataview 与配置深度合并内置 `__proto__` / `constructor` / `prototype` 原型污染过滤；SSE 事件流使用常量时间 Token 校验；导出配置自动剔除全部密钥字段。

---

## 自动化 CI/CD 与多平台发布流水线

<p align="center">
  <img alt="Multi-Platform CI/CD Release Pipeline" src="docs/images/cicd-pipeline.svg" width="100%">
</p>

| 工作流文件 | 触发时机 | 职责 |
| --- | --- | --- |
| `.github/workflows/ci.yml` | Push `main` / PR / 手动触发 | Node 26 + pnpm 质检（lint / verify-core / 49 单元测试 / 8 消融实验 / tsc & esbuild）+ Linux/macOS/Windows 三端 `go vet`、`go test -race`、WASM 与原生 `workbenchd` 构建验证 |
| `.github/workflows/pr-automation.yml` | PR 开启/更新/合并 | Conventional Commits 标题校验、按目录自动打标（`go-engine` / `obsidian-ui` / `ci-cd` / `examples` / `docs`）、合并后自动打包 `main` 分支 Snapshot Zip |
| `.github/workflows/release.yml` | Push `v*.*.*` 标签 / 手动 Dispatch（支持 `prerelease` 与 `dry_run`） | 版本一致性校验 → 核心插件与 WASM 构建 → **6 桌面平台并行交叉编译矩阵**（`CGO_ENABLED=0`）→ 生成全部一体化包、移动端 WASM 包、BRAT 平铺文件与 `SHA256SUMS.txt` 并发布 GitHub Release |

---

## 常用语法与 URI 协议速查

### 1. Omnisearch / Hybrid RAG 检索语法
```text
"exact phrase" -draft .md path:notes/ transformer
```
- 无 API Key 时自动降级为纯本地倒排加权 BM25（大数据量下可由 Web Worker 或 Go 引擎后台索引）；配置 AI 端点后可在检索页点击 **「✨ 溯源问答」** 生成带可点击 `[[笔记#标题]]` 双链的综合回答。

### 2. 原生 Dataview DQL 代码块
````markdown
```owb-dataview
TABLE rating AS "评分", status AS "状态"
FROM "books"
WHERE rating > 8
SORT rating DESC
GROUP BY status
LIMIT 20
```
````

### 3. Templater 动态模板标签
```markdown
# <% tp.file.title %> (<% tp.date.now("YYYY-MM-DD") %>)
昨日回顾：[[<% tp.date.yesterday("YYYY-MM-DD") %>]]
```

### 4. Obsidian URI 快捷协议（`obsidian://workbench?action=...`）

| `action` 参数 | 触发动作 | `action` 参数 | 触发动作 |
| --- | --- | --- | --- |
| `workbench`（默认） | 打开知识工作台视图 | `quiz` | 打开 SM-2 自测视图 |
| `capture` | 打开快速闪念弹窗 | `git` | 打开 Git 管理面板 |
| `daily` | 打开/创建今日日记 | `tasks` | 打开全库任务中心 |
| `feishu` | 打开飞书协同弹窗 | `goals` | 打开年度目标笔记 |
| `academic` | 打开学术排版弹窗 | `zotero` | 打开 Zotero 文献检索 |
| `rag` | 打开语义检索弹窗 | `pomodoro` | 进入全屏沉浸番茄钟 |

---

## 环境要求、开发构建与质量门禁

- **Node.js**：`>= 26.3.0`（支持 `module.enableCompileCache()` 与 Type Stripping）
- **TypeScript**：`ES2024` + `strict: true` + `noImplicitAny: true` + `erasableSyntaxOnly: true`
- **包管理器**：`pnpm >= 9.0.0`（`pnpm@9.15.0`）
- **Go（可选）**：`>= 1.27`（仅编译 WASM / `workbenchd` 原生守护进程时需要，与 `go-engine/go.mod` 自动对齐）

```bash
# 1. 安装依赖
pnpm install

# 2. 开发构建 / 监听增量构建
pnpm build
pnpm build:watch

# 3. TypeScript 严格类型检查与静态安全审计
./node_modules/.bin/tsc --noEmit
pnpm lint            # 或 node scripts/lint-check.mjs
pnpm build:check     # 同时校验 lint + esbuild + tsc --noEmit

# 4. 运行单元测试、核心回归测试与 8 项定量消融实验
pnpm test                           # 49 项单元测试
node --test scripts/verify-core.mjs # 13 项架构与安全基线检查
pnpm test:ablation                  # 8 项性能与准确度消融实验

# 5. 生产压缩打包并同步至 dist/obsidian-workbench/
pnpm dist

# 6. 编译 Go Hybrid 引擎（WASM + 原生守护进程）
cd go-engine
make test   # go test -v -race ./...
make wasm   # 编译 ../workbench.wasm + ../wasm_exec.js
make cli    # 编译 ../bin/workbenchd
```

### 浏览器预览（真实视图渲染 → 截图）

修改 UI 时无需反复重启 Obsidian，可将 `obsidian` alias 到浏览器 shim，直接在 Chromium/Playwright 中渲染真实 `WorkbenchView.render()` 并导出截图：

```bash
node scripts/preview-workbench.mjs --out /tmp/owb-preview
python scripts/preview-shot.py /tmp/owb-preview /tmp/owb.png [--light]
```

---

## 许可证

MIT License
