# Obsidian Workbench (`v4.8.0`)

> 主仓库（源码 / Issue / Release）：<https://github.com/caoronglin/ray-workbench>

一体化、模块化、严格按需懒加载的个人知识工作台 Obsidian 插件（**TypeScript + Go Hybrid 双引擎**）。覆盖工作台仪表盘、Git 同步面板、Hybrid RAG / Omnisearch 倒排检索与溯源问答、原生 Dataview DQL 查询引擎、Templater 动态模板、Obsidian Linter 排版规范、SM-2 闪卡/题库、Quarto PDF/书本导出、Typst & LaTeX 学术排版、ZotFlow 文献同步、安全代码块执行与 HTML 预览、飞书全栈协同（文档 / 多维表格 / Task v2 / OKR）、SHA-256 附件去重与图片压缩转码。

> 安装配置与二次开发详细指引见 [INSTALL.md](INSTALL.md)，Go 原生引擎与 WASM 说明见 [go-engine/README.md](go-engine/README.md)。

---

## 核心特性总览（23 个独立开关 · 不用就不启动）

所有模块均可在「设置 → Obsidian Workbench」独立启停（支持「极简写作」与「全功能开启」一键预设）：

| 领域 | 模块开关 (`features.*`) | 核心能力 |
| --- | --- | --- |
| **知识工作台与时间管理** | `workbench`、`dailyJournal`、`tasks`、`projects`、`goals`、`pomodoro`、`quickCapture` | 仪表盘 Hero、52 周写作热力图、每日壁纸/诗词/天气、日记中心、任务中心（自动排除 `4-存档/` 与隐私区并支持实时筛选）、模板化项目、年/月/周/日四层目标拆解（支持自定义目录与自动层级推断）、快速闪念、番茄钟（含全屏沉浸模式）及近 7 日知识与专注周报 |
| **Hybrid RAG & Omnisearch** | `ragSearch` | SiliconFlow / OpenAI 兼容向量 + **内存倒排索引加权 BM25**（文件名 3x / 标题 2x / 正文 1x）+ RRF 融合 + Rerank；支持 `"短语"` / `-排除词` / `.ext` / `path:` 语法、`mtime` 增量索引、Web Worker 后台加速及带 `[[笔记#标题]]` 双链的**溯源问答** |
| **原生 Dataview & 多维表格** | `workbench`、`bases` | 懒加载 `owb-dataview` / `dql` 代码块处理器，支持 `Key:: Value` / `[k:: v]` / `(k:: v)` 行内字段、`TABLE`/`LIST`/`TASK`、`FROM`/`WHERE`/`SORT`/`GROUP BY`/`LIMIT`、`mtime` 增量缓存、实时筛选排序及一键导出静态 Markdown 表格；自动扫描并创建 `.duowei` / `.base` 多维表格视图 |
| **学术出版与 ZotFlow** | `quartoExport`、`academicTypeset`、`workbench` | Quarto 风格单篇与书本（`_quarto.yml`）导出 PDF/HTML/Typst/LaTeX；`preview-typst` 实时预览与 CM6 实时公式校验 + `@citekey` 补全；Zotero Web API v3（`Zotero-API-Version: 3`、`Bearer` 认证、`Backoff`/429 重试、`?since=`/`304` 增量同步、50 条分批 BibTeX）+ 本地端 `127.0.0.1:23119` 回退 + 5 种引用格式 |
| **代码块执行与预览** | `codeRunner` | `run-js` / `run-python` / `run-sh` / `run-r` 与标准代码块增强（复制 / 长代码折叠 / 持久 JS 会话 / Matplotlib 内联图 / SVG XSS 净化）；`preview-html` 严格 `sandbox=""` 隔离沙箱 + 桌面/平板/手机视口切换 |
| **Templater & Linter** | `workbench`、`autoFormat` | `<% tp.date.now() %>` / `<% tp.file.title %>` 与受安全门禁保护的 `<%* ... %>` 动态模板；中英文与数字自动留白（保护代码/公式/URL）、块前后补空行、YAML `tags`/`aliases` 去重、同日幂等格式化 |
| **飞书全栈协同** | `feishuSync` | 飞书开放平台双向联动：当前笔记推送为云文档、关联云文档回拉、多维表格（Bitable）转静态 Markdown 表格、**Task v2 任务列表/创建/幂等同步到 Vault**、**OKR 拉取与年度目标进度互动卡片推送**、每日工作台简报与 Webhook 签名校验 |
| **Git、学习、安全与资产** | `gitPanel`、`gitAdvanced`、`quizEngine`、`aiAssist`、`vaultDoctor`、`privacy`、`decision`、`attachments`、`imageTools` | Git 侧边栏（Stash / Remote / 冲突解决 / 定时同步）；SM-2 四级闪卡与 AI 自动出题；Vault 体检与坏链诊断；隐私区搜索/Git 排除与 AES-256-GCM 笔记加密；Jev/Clef 决策分类；SHA-256 内容寻址附件去重与 `sharp`/Canvas 图片转码 |

---

## 代码架构（64 个严格 TS 源码文件 + 29 个 Go 内核包）

`src/` 已全面完成 TypeScript 严格模式迁移（`strict: true`、`noImplicitAny: true`、`erasableSyntaxOnly: true`，**0 处 `@ts-nocheck` 残留**）：

```mermaid
flowchart TB
  Main["src/main.ts (生命周期协调器 & 懒加载入口)"]
  Core["src/core/ (registry 懒加载与安全 HTTP · commands 47条命令 · processors 编辑器/代码块/菜单/11条URI路由 · workerBridge · goBridge · platform)"]
  Services["src/services/ (33个领域服务：RAG倒排 · Dataview · Quarto/Academic/Zotero · CodeRunner · Linter · Templater · Git · Feishu · Quiz · Goals · Stats · Crypto)"]
  UI["src/views/ (6大视图+subNav导航) & src/modals/ (13个聚合/专职弹窗)"]
  Go["go-engine/ (29个纯标准库Go包 -> workbench.wasm / workbenchd)"]
  Utils["src/utils.ts & src/constants.ts & src/types.ts (ES2024工具 · 23项功能开关默认值 · 全局类型契约)"]

  Main --> Core
  Core -.按需 lazyRequire.-> Services
  Core -.按需 lazyRequire.-> UI
  Core -.可选加速 / 自动回退TS.-> Go
  UI --> Services
  Services --> Utils
```

### 严格懒加载与安全基线
- **按需懒加载**：全部 6 个视图、13 个弹窗、设置面板及重型服务均通过 `src/core/registry.ts` 的 `createLazyLoader()` 在首次调用时加载；冷启动阶段不提前加载 `codeRunner`，不提前派生 `git` 子进程，普通无代码块笔记直接短路跳过后处理器。
- **纵深安全防护**：
  - 全库禁止 `innerHTML` / `outerHTML` / `eval()` / `dangerouslySetInnerHTML` / `window.prompt/alert/confirm`；
  - `preview-html` 默认零权限 `sandbox=""`，严禁 `allow-scripts` 与 `allow-same-origin` 同屏混用；SVG 输出经 `sanitizeSvgText()` 剥离脚本与危险事件；
  - 模板 `<%* ... %>` 默认关闭（`templateAllowJs: false`），非白名单表达式自动拦截并受超时与 `Object.freeze(tp)` 保护；
  - Dataview 与配置深度合并内置 `__proto__` / `constructor` / `prototype` 原型污染过滤；外部 AI / Decision / RAG HTTP 端点强制 `http:` / `https:` 协议白名单，导出配置自动剔除全部密钥字段。

---

## 常用语法与 URI 协议速查

### 1. Omnisearch / Hybrid RAG 检索语法
```text
"exact phrase" -draft .md path:notes/ transformer
```
- 无 API Key 时自动降级为纯本地倒排加权 BM25（大数据量下可由 Web Worker 后台索引）；配置 AI 端点后可在检索页点击 **「✨ 溯源问答」** 生成带可点击 `[[笔记#标题]]` 双链的综合回答。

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
- **Go（可选）**：`>= 1.27`（仅编译 WASM / `workbenchd` 原生守护进程时需要）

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
```

### 浏览器预览（真实视图渲染 → 截图）

想改 UI 但不想每次开 Obsidian 看效果时用这个：把 `obsidian` alias 到一个浏览器 shim，
直接在 Chromium/Playwright 里跑 **真实的 `WorkbenchView.render()`**（不是手写 HTML 假图）。

```bash
# 1) 构建预览产物（默认输出 /tmp/owb-preview）
node scripts/preview-workbench.mjs --out /tmp/owb-preview

# 2) 用 Playwright（python）打开截图；--light 可切亮色
python scripts/preview-shot.py /tmp/owb-preview /tmp/owb.png [--light]
```

- `tests/browser/obsidian-shim.mjs`：浏览器端 Obsidian API 最小 shim（ItemView / setIcon / Notice / DOM 助手）
- `tests/browser/preview-entry.ts`：预览入口，暴露真实 WorkbenchView
- 图标走 `lucide-static`（自动从 src 字符串里收集用到的图标名；缺失时退化为圆圈占位）
- 壁纸：把 `/api/daily` 抓到 `--out` 目录命名为 `wallpaper.webp` 即可离线显示
- 依赖：`playwright` python 包 + 系统 Chrome（`channel="chrome"`，无需下载浏览器）
- 脚本会打印 console errors 与结构度量（cards/icons/emptySlots），改 UI 后用它当冒烟门禁

---

## 全功能 Go Hybrid 内核（`go-engine/` · 29 个纯标准库包 · 0 外部依赖）

仓库内置完整 Go 引擎，支持编译为 **WebAssembly (`workbench.wasm`)** 直接挂载于 Obsidian 浏览器/移动端沙箱，或编译为 **原生多核服务/CLI (`workbenchd`)** 通过回环 HTTP + SSE 向插件提供加速（未启用或超时触发断路器时自动无缝回退 TS 实现）：

```bash
cd go-engine
make test   # 运行全部 Go 单元测试 (go test -v -race ./...)
make wasm   # 编译 ../workbench.wasm + ../wasm_exec.js 直接接入插件 UI
make cli    # 编译 ../bin/workbenchd 原生多核 CLI 与本地 HTTP 服务
```

---

## 许可证

MIT License
