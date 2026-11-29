# Obsidian Workbench (`v4.5.0`)

一体化、模块化、严格按需懒加载的个人知识工作台 Obsidian 插件。覆盖工作台仪表盘、Git 同步、Hybrid RAG / Omnisearch 倒排检索与溯源问答、原生 Dataview DQL 查询引擎、Templater 动态模板、Obsidian Linter 排版规范、SM-2 闪卡/题库、Quarto PDF/书本导出、Typst & LaTeX 学术排版、ZotFlow 文献同步、安全代码块执行与 HTML 预览、飞书协同、附件去重与图片工具。

---

## 核心特性总览（23 个独立开关 · 零功能删减 · 不用就不启动）

| 领域 | 核心能力 |
| --- | --- |
| **知识工作台** | 仪表盘 Hero、写作热力图、每日壁纸/诗词/天气、日记中心、任务中心、项目模板、年/月/周/日目标拆解、快速闪念、番茄钟（含全屏模式）、近 7 日知识与专注周报 |
| **Hybrid RAG & Omnisearch** | SiliconFlow / OpenAI 兼容向量 + **内存倒排索引加权 BM25**（文件名 3x / 标题 2x / 正文 1x）+ RRF 融合 + Rerank；支持 `"短语"` / `-排除词` / `.ext` / `path:` 语法、`mtime` 增量索引与带 `[[笔记#标题]]` 双链的**溯源问答** |
| **原生 Dataview DQL** | 懒加载 `owb-dataview` / `dql` 代码块处理器，支持 `Key:: Value` / `[k:: v]` / `(k:: v)` 行内字段、`TABLE`/`LIST`/`TASK`、`FROM`/`WHERE`/`SORT`/`GROUP BY`/`LIMIT`、`mtime` 增量缓存、实时表格筛选排序与一键导出静态 Markdown 表格 |
| **学术出版与 ZotFlow** | Quarto 风格单篇与书本（`_quarto.yml`）导出 PDF/HTML/Typst/LaTeX；Typst 实时预览与 CM6 实时公式报错 + `@citekey` 补全；Zotero Web API v3（`Zotero-API-Version: 3`、`Bearer` 认证、`Backoff`/429 重试、`?since=`/`304` 增量同步、50 条分批 BibTeX 导出）+ 本地桌面端 `127.0.0.1:23119` 回退 + 5 种引用格式 |
| **代码块执行与预览** | `run-js` / `run-python` / `run-sh` / `run-r` 与标准代码块增强（复制/长代码折叠/持久 JS 会话/Matplotlib 内联图/SVG XSS 净化）；`preview-html` 严格 `sandbox=""` 隔离沙箱 + 桌面/平板/手机视口切换 + 源码折叠 |
| **Templater & Linter** | `<% tp.date.now() %>` / `<% tp.file.title %>` 与受安全门禁保护的 `<%* ... %>` 动态模板；中英文与数字自动留白（保护代码/公式/URL）、标题/代码块/数学块前后补空行、YAML `tags`/`aliases` 原子去重 |
| **学习与协同** | SM-2 4 级闪卡与题库自测（支持 AI 自动出题）、Git 侧边栏与定时同步、飞书云文档双向同步/多维表格/Webhook 卡片、隐私区隐藏、Mermaid 知识图谱、两阶段 SHA-256 附件去重、`sharp` 图片压缩转码、自定义 CSS 预设、Debug 环形诊断报告 |

---

## 代码架构（四层分层 · 68 → 60 个高内聚源码文件）

```mermaid
flowchart TB
  Main["src/main.ts (生命周期协调器 & 懒加载入口)"]
  Core["src/core/ (registry 懒加载缓存与安全 HTTP · commands 45条声明式命令 · processors 编辑器扩展/代码块/右键菜单/URI)"]
  Services["src/services/ (领域业务层：RAG倒排 · Dataview缓存 · Quarto/Academic/Zotero · CodeRunner · Linter · Templater · Git · Feishu · Quiz · WeeklyReview · DashboardWidgets)"]
  UI["src/views/ & src/modals/ (表现层：6个视图 · 聚合弹窗 gitModals / quickModals · 官方 SearchComponent & FuzzySuggestModal & MarkdownRenderer.render)"]
  Utils["src/utils.ts & src/constants.ts & src/types.ts (ES2024 Map.groupBy / Promise.withResolvers · 安全校验 · 公共工具)"]

  Main --> Core
  Core -.按需 lazyRequire.-> Services
  Core -.按需 lazyRequire.-> UI
  UI --> Services
  Services --> Utils
```

### 严格懒加载与安全基线
- **不用就不启动**：所有重型服务、6 个视图、全部弹窗及设置页（`LazyWorkbenchSettingTab`）均通过 `src/core/registry.ts` 的 `createLazyLoader()` 在首次触发时加载；冷启动阶段不提前加载 `codeRunner`、不提前派生 `git status` 子进程、普通无代码笔记短路跳过后处理器。
- **纵深安全防护**：
  - 全库禁止 `innerHTML` / `outerHTML` / `eval()` / `dangerouslySetInnerHTML` / `window.prompt/alert/confirm`；
  - `preview-html` 默认零权限 `sandbox=""`，严禁 `allow-scripts` 与 `allow-same-origin` 同屏混用；SVG 输出经 `sanitizeSvgText()` 剥离 `<script>`、`on*` 事件与 `javascript:` URI；
  - 模板 `<%* ... %>` 默认关闭（`templateAllowJs: false`），非白名单表达式自动拦截并受 5s 超时与 `Object.freeze(tp)` 保护；
  - Dataview 与配置合并内置 `__proto__` / `constructor` / `prototype` 原型污染过滤；外部 HTTP 端点强制 `http:` / `https:` 协议白名单。

---

## 常用语法速查

### 1. Omnisearch / Hybrid RAG 检索语法
```text
"exact phrase" -draft .md path:notes/ transformer
```
- 无 API Key 时自动降级为纯本地倒排加权 BM25；配置 AI 端点后可在检索页点击 **「✨ 溯源问答」** 生成带可点击双链的综合回答。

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

---

## 环境要求与开发构建（Node.js 26.3 LTS + pnpm）

- **Node.js**：`>= 26.3.0`（LTS，原生支持 `module.enableCompileCache()` 与 Type Stripping）
- **TypeScript**：`ES2024` + `erasableSyntaxOnly: true`（零 `enum` / 运行时 `namespace`）
- **包管理器**：`pnpm >= 9.0.0`（`pnpm@9.15.0`）

```bash
# 1. 安装依赖
pnpm install

# 2. 开发构建 / 监听增量构建
pnpm build
pnpm build:watch

# 3. 生产压缩打包并同步至 dist/obsidian-workbench/
pnpm dist

# 4. 工程静态安全规范检查（零外部依赖，可直接运行）
pnpm lint
# 或：node scripts/lint-check.mjs

# 5. 运行 8 项定量消融实验（去重、Hybrid RAG、增量索引、模块隔离、Dataview 缓存、Omnisearch 加权、Linter 保护壳、倒排索引 BM25）
pnpm test:ablation
# 或：node scripts/ablation-test.mjs

# 6. 运行核心功能与架构回归测试（零外部依赖）
node --test scripts/verify-core.mjs
```

---

## 许可证

MIT License

---

## 全功能 Go 内核引擎（`go-engine/` · 25 个纯标准库业务包（100% 业务层 Go 覆盖 + `runtimekit` 内存池/GC/并发池 + `//go:embed` 静态嵌入） · 0 外部依赖）

本仓库内置完整 Go 引擎（`rag` / `dataview` / `linter` / `zotero` / `dedupe` / `quiz` / `academic` / `quarto` / `templater` / `feishu` / `gitops` / `stats` / `attachments` / `ai`），并通过 `src/core/goBridge.ts` 严格按需懒加载接入完整的 Obsidian UI（未编译 WASM 或未启动 `workbenchd` 时自动无缝回退 TS 实现）：

```bash
cd go-engine
make test   # 运行全部 Go 单元测试 (go test -v -race ./...)
make wasm   # 编译 ../workbench.wasm + ../wasm_exec.js 直接接入插件 UI
make cli    # 编译 ../bin/workbenchd 原生多核 CLI 与本地 HTTP 服务
```
