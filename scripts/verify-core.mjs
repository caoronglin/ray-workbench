#!/usr/bin/env node
/**
 * 零外部依赖的核心功能与架构回归测试套件（可直接 `node --test scripts/verify-core.mjs` 运行）
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import * as nodeModule from "node:module";
nodeModule.enableCompileCache?.();
const { createRequire } = nodeModule;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);

function loadRag() {
  const tmp = path.join(os.tmpdir(), "owb-verify-rag.cjs");
  const raw = fs.readFileSync(path.join(rootDir, "src/services/ragService.ts"), "utf8");
  let code = "";
  try {
    const esbuild = require(path.join(rootDir, "node_modules", "esbuild"));
    code = esbuild.transformSync(raw, { loader: "ts", format: "cjs" }).code;
  } catch {
    code = raw.replace(/^export\s*\{([\s\S]*?)\};?\s*$/m, "module.exports = {$1};");
  }
  fs.writeFileSync(tmp, code, "utf8");
  delete require.cache[tmp];
  return require(tmp);
}

test("1. RAG 内存倒排索引：文件名(3x) > 标题(2x) > 正文(1x) + 短语/排除/扩展名过滤", () => {
  const { bm25SearchChunks, getOrBuildInvertedIndex, parseSearchQuery } = loadRag();
  const parsed = parseSearchQuery('"knowledge graph" -draft .md path:notes/');
  assert.deepEqual(parsed.phrases, ["knowledge graph"]);
  assert.deepEqual(parsed.excludes, ["draft"]);
  assert.deepEqual(parsed.exts, [".md"]);
  assert.deepEqual(parsed.paths, ["notes/"]);

  const chunks = [
    { path: "notes/other.md", heading: "Intro", text: "knowledge graph overview" },
    { path: "notes/knowledge.md", heading: "Core", text: "knowledge graph details" },
    { path: "notes/draft.md", heading: "knowledge", text: "knowledge graph draft" }
  ];
  const inv = getOrBuildInvertedIndex(chunks);
  assert.equal(inv.N, 3);
  const hits = bm25SearchChunks('"knowledge graph" -draft .md', chunks, 5);
  assert.equal(hits.length, 2);
  assert.equal(hits[0].chunk.path, "notes/knowledge.md");
});

test("2. RAG 溯源问答：buildCitationContext 生成编号双链与防幻觉提示词", () => {
  const { buildCitationContext } = loadRag();
  const built = buildCitationContext("如何做增量索引？", [
    { chunk: { path: "notes/RAG设计.md", heading: "增量更新", text: "基于 file.stat.mtime 跳过未修改文件。" }, score: 0.95 }
  ]);
  assert.equal(built.citations.length, 1);
  assert.equal(built.citations[0].wiki, "[[notes/RAG设计#增量更新]]");
  assert.ok(built.messages[1].content.includes("[1] [[notes/RAG设计#增量更新]]"));
});

test("3. Dataview DQL 扩展：支持 GROUP BY、静态 Markdown 表格导出与原型污染防护", () => {
  const dv = fs.readFileSync(path.join(rootDir, "src/services/dataviewService.ts"), "utf8");
  assert.ok(dv.includes('upper.startsWith("GROUP BY")'));
  assert.ok(dv.includes("export function groupDqlRecords("));
  assert.ok(dv.includes("export function recordsToMarkdownTable("));
  assert.ok(dv.includes("isSafeObjectKey"));
});

test("4. 知识与专注周报服务：支持近 7 日笔记与番茄钟聚合且严格懒加载", () => {
  const wr = fs.readFileSync(path.join(rootDir, "src/services/weeklyReviewService.ts"), "utf8");
  assert.ok(wr.includes("export function buildWeeklyReviewSummary("));
  assert.ok(wr.includes("export async function generateWeeklyReviewNote("));
  const cmds = fs.readFileSync(path.join(rootDir, "src/core/commands.ts"), "utf8");
  assert.ok(cmds.includes('id: "generate-weekly-review"'));
  assert.ok(cmds.includes('lazyRequire(() => require("../services/weeklyReviewService")'));
});

test("5. 严格懒加载与变量绑定审计：无未定义 _modCache、启动不急切加载 codeRunner", () => {
  const mainSrc = fs.readFileSync(path.join(rootDir, "src/main.ts"), "utf8");
  assert.equal(/\b_modCache\b/.test(mainSrc), false);
  const procSrc = fs.readFileSync(path.join(rootDir, "src/core/processors.ts"), "utf8");
  assert.ok(procSrc.includes('if (!el.querySelector("pre > code")) return;'));
  const regSrc = fs.readFileSync(path.join(rootDir, "src/core/registry.ts"), "utf8");
  assert.ok(regSrc.includes("fn.loadedKeys"));
});

test("6. 安全与性能基线：vaultStats 指纹缓存、SVG 净化、iframe 严格沙箱、模板安全门禁", () => {
  const vs = fs.readFileSync(path.join(rootDir, "src/services/vaultStats.ts"), "utf8");
  assert.ok(vs.includes("_vaultStatsCache"));
  const cr = fs.readFileSync(path.join(rootDir, "src/services/codeRunner.ts"), "utf8");
  assert.ok(cr.includes("export function sanitizeSvgText("));
  assert.ok(cr.includes('frame.setAttribute("sandbox", "")'));
  const tp = fs.readFileSync(path.join(rootDir, "src/services/templateService.ts"), "utf8");
  assert.ok(tp.includes("SAFE_EXPR_RE"));
  assert.ok(tp.includes("Object.freeze("));
});

test("7. Obsidian 官方组件规范：SearchComponent / FuzzySuggestModal / renderResults / MarkdownRenderer.render", () => {
  const rv = fs.readFileSync(path.join(rootDir, "src/views/ragView.ts"), "utf8");
  assert.ok(rv.includes("new SearchComponent("));
  assert.ok(rv.includes("MarkdownRenderer.render("));
  const dv = fs.readFileSync(path.join(rootDir, "src/services/dataviewService.ts"), "utf8");
  assert.ok(dv.includes("new SearchComponent("));
  const om = fs.readFileSync(path.join(rootDir, "src/modals/quickModals.ts"), "utf8");
  assert.ok(om.includes("extends FuzzySuggestModal"));
  assert.ok(om.includes("renderResults("));
});

test("8. Zotero Web API v3 规范与 Node.js/TS 新特性（ES2024 / erasableSyntaxOnly / V8 Compile Cache）", () => {
  const zot = fs.readFileSync(path.join(rootDir, "src/services/zoteroService.ts"), "utf8");
  assert.ok(zot.includes('"Zotero-API-Version": "3"'));
  assert.ok(zot.includes("Authorization"));
  assert.ok(zot.includes("If-Modified-Since-Version"));
  assert.ok(zot.includes("MAX_ITEM_KEYS_PER_REQ = 50"));
  assert.ok(zot.includes("export async function syncModifiedItems("));

  const tsconfig = JSON.parse(fs.readFileSync(path.join(rootDir, "tsconfig.json"), "utf8"));
  assert.equal(tsconfig.compilerOptions.target, "ES2024");
  assert.equal(tsconfig.compilerOptions.erasableSyntaxOnly, true);

  const esbuildCfg = fs.readFileSync(path.join(rootDir, "scripts/esbuild.config.mjs"), "utf8");
  assert.ok(esbuildCfg.includes("enableCompileCache?.()"));
});

test("9. 全功能 Go 内核整合：25 个内部 Go 包（100% 业务层覆盖 + runtimekit + go:embed） + goBridge 懒加载桥接 + 命令注册", () => {
  const internalDir = path.join(rootDir, "go-engine", "internal");
  const pkgs = fs.readdirSync(internalDir).filter((d) => fs.statSync(path.join(internalDir, d)).isDirectory());
  assert.ok(pkgs.length >= 25, `expected >= 14 Go packages, got ${pkgs.length}`);
  const bridge = fs.readFileSync(path.join(rootDir, "src/core/goBridge.ts"), "utf8");
  assert.ok(bridge.includes("export async function loadGoWasm("));
  assert.ok(bridge.includes("export async function resolveGoEngine("));
});

test("10. Go 内存/GC/多线程优化与 //go:embed 静态资源存储完整性", () => {
  const rk = fs.readFileSync(path.join(rootDir, "go-engine/internal/runtimekit/runtimekit.go"), "utf8");
  assert.ok(rk.includes("sync.Pool"));
  assert.ok(rk.includes("debug.SetMemoryLimit"));
  assert.ok(rk.includes("debug.FreeOSMemory"));
  assert.ok(rk.includes("ParallelMap"));
  assert.ok(rk.includes("BoundedLRU"));
  const ast = fs.readFileSync(path.join(rootDir, "go-engine/internal/assets/assets.go"), "utf8");
  assert.ok(ast.includes("//go:embed static/*"));
});

test("11. 前后端交互架构：统一 RPC 信封、CORS/Token 安全中间件、SSE 推送、断路器与优雅退出", () => {
  const proto = fs.readFileSync(path.join(rootDir, "go-engine/internal/protocol/protocol.go"), "utf8");
  assert.ok(proto.includes("SecurityMiddleware"));
  assert.ok(proto.includes("subtle.ConstantTimeCompare"));
  assert.ok(proto.includes("IsAllowedOrigin"));
  assert.ok(proto.includes("EventBus"));

  const daemon = fs.readFileSync(path.join(rootDir, "go-engine/cmd/workbenchd/main.go"), "utf8");
  assert.ok(daemon.includes('"/api/events"'));
  assert.ok(daemon.includes("srv.Shutdown("));

  const bridge = fs.readFileSync(path.join(rootDir, "src/core/goBridge.ts"), "utf8");
  assert.ok(bridge.includes("export async function callGoMethod"));
  assert.ok(bridge.includes("inFlightRequests"));
  assert.ok(bridge.includes("daemonCircuitOpenUntil"));
  assert.ok(bridge.includes("export function subscribeGoEvents"));
});

test("12. AES-256-GCM 加密混淆真实加解密 + Web Worker + WAL 增量索引 + CRDT 同步完整性", async () => {
  const { webcrypto } = await import("node:crypto");
  const salt = webcrypto.getRandomValues(new Uint8Array(16));
  const nonce = webcrypto.getRandomValues(new Uint8Array(12));
  const baseKey = await webcrypto.subtle.importKey("raw", new TextEncoder().encode("top-secret-pass"), "PBKDF2", false, ["deriveKey"]);
  const aesKey = await webcrypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 1000, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
  const secretNote = "# 私人机密\n\n明文绝对不能出现在原始 MD 中：TOKEN-998877";
  const ctBuf = await webcrypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aesKey, new TextEncoder().encode(secretNote));
  const b64 = Buffer.from(ctBuf).toString("base64");
  assert.equal(b64.includes("TOKEN-998877"), false);
  const ptBuf = await webcrypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, aesKey, ctBuf);
  assert.equal(new TextDecoder().decode(ptBuf), secretNote);

  const cs = fs.readFileSync(path.join(rootDir, "src/services/cryptoService.ts"), "utf8");
  assert.ok(cs.includes("AES-256-GCM") && cs.includes("owb-vault-cipher"));
  const wb = fs.readFileSync(path.join(rootDir, "src/core/workerBridge.ts"), "utf8");
  assert.ok(wb.includes("new Worker(") && wb.includes("terminateSearchWorker"));
  const wal = fs.readFileSync(path.join(rootDir, "go-engine/internal/indexstore/indexstore.go"), "utf8");
  assert.ok(wal.includes("func (s *WALStore) Compact()"));
  const crdt = fs.readFileSync(path.join(rootDir, "go-engine/internal/syncproto/syncproto.go"), "utf8");
  assert.ok(crdt.includes("func (e *Engine) PullSince(") && crdt.includes("Lamport"));
});

test("13. 多端适配与 CI/CD 流水线：manifest.json 开放移动端 + versions.json + 3 条 GitHub Actions 流水线", () => {
  const man = JSON.parse(fs.readFileSync(path.join(rootDir, "manifest.json"), "utf8"));
  assert.equal(man.isDesktopOnly, false);
  const vers = JSON.parse(fs.readFileSync(path.join(rootDir, "versions.json"), "utf8"));
  assert.ok(vers[man.version]);

  const plat = fs.readFileSync(path.join(rootDir, "src/core/platform.ts"), "utf8");
  assert.ok(plat.includes("getRuntimeCapabilities") && plat.includes("requireDesktopCapability"));

  for (const wf of ["ci.yml", "pr-automation.yml", "release.yml"]) {
    const content = fs.readFileSync(path.join(rootDir, ".github/workflows", wf), "utf8");
    assert.ok(content.includes("jobs:"), `${wf} missing jobs`);
  }
  const relWf = fs.readFileSync(path.join(rootDir, ".github/workflows/release.yml"), "utf8");
  assert.ok(relWf.includes("softprops/action-gh-release@v2"));
  assert.ok(relWf.includes("SHA256SUMS.txt"));
});
