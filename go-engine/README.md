# Obsidian Workbench Go Engine (`go-engine/`)

基于 **Go 1.27+ 纯标准库（0 外部依赖）** 构建的高性能双目标混合引擎：同一套核心算法既可编译为 **WebAssembly (`workbench.wasm`)** 直接在 Obsidian 客户端沙箱中懒加载运行，也可编译为 **原生多核守护进程 / CLI (`workbenchd`)** 为本地库提供大并发后台计算与持久化增量索引。

---

## 一、架构与模块清单（29 个 `internal/` 包）

```text
go-engine/
├── go.mod                         # Go 1.27+，零第三方依赖
├── Makefile                       # make test / make wasm / make cli / make clean
├── cmd/
│   ├── wasm/main.go               # WebAssembly 入口（v4.4.0-go-wasm，注册 globalThis.owbGo）
│   └── workbenchd/main.go         # 原生多核 CLI 与回环 HTTP 服务 (v4.4.0-go-daemon)
└── internal/                      # 29 个纯标准库内部包：
    ├── runtimekit/                # 内存软上限 (debug.SetMemoryLimit)、sync.Pool、ParallelMap、BoundedLRU、GC 释放
    ├── protocol/                  # 统一 JSON 信封、ConstantTimeCompare Token 鉴权、CORS、SSE EventBus
    ├── indexstore/                # WAL (Write-Ahead Log) 增量索引存储与 Compact 压缩
    ├── syncproto/                 # 基于 Lamport 时钟的 CRDT 增量同步协议 (/api/sync/push & pull)
    ├── vaultcrypto/               # PBKDF2 + AES-256-GCM 笔记加密与解密
    ├── rag/                       # Omnisearch 查询解析 + 倒排索引加权 BM25 (3x/2x/1x) + RRF 融合
    ├── dataview/                  # 原生 DQL (TABLE/LIST/TASK/FROM/WHERE/SORT/GROUP BY/LIMIT) 与静态 MD 导出
    ├── linter/                    # 保护 frontmatter/代码块/公式/URL 的中英文留白、块空行与静态检查
    ├── dedupe/                    # 两阶段 Size 预筛 + Goroutine Worker Pool 并发 SHA-256 去重
    ├── attachments/               # 附件引用提取、整理规划与转码残留配对清理
    ├── imaging/                   # 图像元数据探测、Base64 转换与压缩管线
    ├── graph/                     # 双向链接图谱构建、度统计与社区划分
    ├── doctor/                    # 全库健康体检与断链/大文件扫描
    ├── stats/                     # 写作热力统计与词频聚合
    ├── quarto/                    # Quarto _quarto.yml 与书本/单篇导出模型
    ├── academic/                  # LaTeX ↔ Typst 公式转换与环境配对校验
    ├── zotero/                    # Zotero Web API v3 & 本地 API 格式化映射
    ├── quiz/                      # SM-2 四级记忆曲线与单行 `::` 闪卡解析
    ├── templater/                 # 动态模板日期与安全表达式解析
    ├── feishu/                    # 飞书 Webhook 加签与文档块模型
    ├── gitops/                    # Git 状态与同步辅助
    ├── goals/                     # 四层目标（年/月/周/日）解析
    ├── privacy/                   # 隐私目录过滤与隐身判定
    ├── bases/                     # 多维表格 `.duowei` / `.base` 扫描与模板
    ├── ai/ / decision/            # OpenAI 兼容消息体与 Jev/Clef 决策辅助
    ├── scaffold/ / widgets/       # 脚手架与工作台小组件数据
    └── assets/                    # //go:embed static/* 内置静态模板与样式（bases.css / daily.md 等）
```

---

## 二、构建与单元测试

```bash
cd go-engine

# 1. 运行全部 Go 单元测试（启用竞态检测）
make test
# 等价于：go test -v -race ./...

# 2. 编译 WebAssembly 产物（输出 ../workbench.wasm 与 ../wasm_exec.js）
make wasm

# 3. 编译原生多核 CLI / HTTP 服务（输出 ../bin/workbenchd）
make cli
```

> Release 流水线（`.github/workflows/release.yml`）会自动交叉编译 `linux/darwin/windows (amd64/arm64)` 平台二进制随插件 zip 一同发布，并在根目录生成 `SHA256SUMS.txt`。

---

## 三、`workbenchd` CLI 与 HTTP 守护进程

### CLI 子命令
```bash
# 多核并发扫描全库重复附件
../bin/workbenchd dedupe --vault /path/to/your/vault --workers 8

# 静态检查并可选就地格式化单篇 Markdown
../bin/workbenchd lint --file /path/to/note.md --fix

# 启动本地回环 HTTP 守护进程（可选启用 Bearer Token 鉴权）
../bin/workbenchd serve --addr 127.0.0.1:27124 --vault /path/to/your/vault --token "your-secret"
```

### HTTP API 端点与安全机制
- 安全中间件（`internal/protocol`）：校验 `IsAllowedOrigin`（仅允许 `app://obsidian.md`、`capacitor://localhost` 及 `127.0.0.1` / `localhost`），可选 `Authorization: Bearer <token>` 常量时间比对，支持 `SIGINT/SIGTERM` 优雅停机。
- 端点列表：
  - `GET /health`：版本、Vault 路径与 `runtimekit.MemStatsSnapshot()`
  - `GET /api/events`：SSE 实时进度事件流（`EventBus` 推送）
  - `GET /api/runtime/stats` & `POST /api/runtime/gc`：内存状态查询与 `FreeOSMemory()` 手动释放
  - `POST /api/dedupe`：全库两阶段并发 SHA-256 重复扫描
  - `POST /api/rag/bm25`：倒排索引加权 BM25 检索
  - `POST /api/dataview/query`：DQL 解析与执行
  - `POST /api/attachments/plan`：附件整理与转码残余配对检测
  - `POST /api/image/convert`：图像格式处理
  - `POST /api/graph/build`：知识图谱构建
  - `POST /api/doctor/check`：库健康扫描
  - `POST /api/sync/push` & `GET /api/sync/pull?since=N`：CRDT 增量操作推拉
  - `POST /api/index/put` & `POST /api/index/compact`：WAL 增量索引写入与压缩
  - `POST /api/crypto/encrypt` & `POST /api/crypto/decrypt`：AES-256-GCM 加解密

---

## 四、前端 `goBridge.ts` 调度策略

Obsidian 插件主进程通过 `src/core/goBridge.ts` 与 Go 引擎联动，遵循以下原则：
1. **引擎选择**：设置中支持 `auto` / `wasm` / `daemon` / `off`；`auto` 模式下优先探测本地 WASM，其次带 `1200ms` 超时探测 `workbenchd` `/health`。
2. **断路器与并发去重**：`daemon` 连续异常触发 `30s` 熔断冷却（设置页「重新检测」按钮可调用 `resetGoBridgeCircuit()` 立即重置）；同参数调用在 `inFlightRequests` 中自动合并，不可达时 100% 无缝回退到 TypeScript 服务实现。
