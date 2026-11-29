# Obsidian Workbench Go (`v1.0.0`)

基于 **纯 Go 标准库（0 外部依赖）** 重写的 Obsidian Workbench 核心引擎，采用 **Dual Target（WebAssembly + 原生多核 CLI / 本地 HTTP 守护进程）+ 极薄 Obsidian JS 胶水层** 架构。

## 架构设计

```text
obsidian-workbench-go/
├── go.mod                        # Go 1.23+，零第三方依赖
├── Makefile                      # make wasm / make cli / make test
├── internal/
│   ├── rag/                      # Omnisearch 查询解析 + 倒排索引加权 BM25 (3x/2x/1x) + RRF 融合
│   ├── dataview/                 # 原生 DQL (TABLE/LIST/TASK/FROM/WHERE/SORT/GROUP BY/LIMIT) + 行内字段 + 静态 MD 导出
│   ├── linter/                   # 保护 frontmatter/代码/公式/URL 的中英文留白、块空行与静态检查
│   ├── zotero/                   # Zotero Web API v3 (Bearer/Version/Backoff/429/?since=/304) + Local API + 5 种引用格式
│   ├── dedupe/                   # 两阶段 Size 预筛 + Goroutine Worker Pool 并发 SHA-256 去重
│   └── quiz/                     # SM-2 四级记忆曲线 + 单行 `::` 闪卡解析
├── cmd/
│   ├── wasm/main.go              # 编译为 workbench.wasm，暴露 globalThis.owbGo
│   └── workbenchd/main.go        # 原生多核 CLI 与回环 HTTP 服务 (127.0.0.1:27124)
└── obsidian-bridge/
    ├── manifest.json             # Obsidian 插件清单（支持桌面端与移动端 WASM）
    └── main.js                   # ~115 行极薄懒加载宿主胶水（不用就不初始化 WASM）
```

## 构建与运行（需本机安装 Go 1.23+）

```bash
# 1. 运行全部 Go 单元测试（含竞态检测）
make test
# 或：go test -v -race ./...

# 2. 编译 WebAssembly 插件产物（输出 obsidian-bridge/workbench.wasm + wasm_exec.js）
make wasm

# 3. 编译原生多核 CLI / 本地守护进程（输出 bin/workbenchd）
make cli

# 4. 使用原生多核 Go CLI 扫描 Vault 重复附件或启动本地服务
./bin/workbenchd dedupe --vault /path/to/your/vault
./bin/workbenchd lint --file /path/to/note.md --fix
./bin/workbenchd serve --addr 127.0.0.1:27124 --vault /path/to/your/vault
```

## 安装到 Obsidian
运行 `make wasm` 后，将整个 `obsidian-bridge/` 目录复制到你的 Vault 的 `.obsidian/plugins/obsidian-workbench-go/` 下，重启并在社区插件列表中启用即可。
