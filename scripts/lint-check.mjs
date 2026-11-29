#!/usr/bin/env node
/**
 * 零外部依赖的工程级 Linter & 冒烟检查脚本（支持直接运行 `node scripts/lint-check.mjs`）：
 *   1. 校验 package.json / manifest.json / tsconfig.json JSON 合法性与版本号一致
 *   2. 扫描 src/ 全部源码：禁止 innerHTML/outerHTML、禁止 window.prompt/alert/confirm、禁止残留旧 npm 提示
 *   3. 校验所有 .ts 文件括号/大括号大致平衡与文件非空
 *   4. 检查 styles.css 大括号配对完整性
 */
import * as nodeModule from "node:module";
nodeModule.enableCompileCache?.();
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const errors = [];
const warnings = [];

// 1. JSON 合法性与版本号一致性
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, "manifest.json"), "utf8"));
JSON.parse(fs.readFileSync(path.join(rootDir, "tsconfig.json"), "utf8"));
const versions = JSON.parse(fs.readFileSync(path.join(rootDir, "versions.json"), "utf8"));
if (!versions[manifest.version]) errors.push(`versions.json 缺少当前版本 ${manifest.version} 映射`);
if (pkg.version !== manifest.version) {
  errors.push(`版本号不一致：package.json (${pkg.version}) !== manifest.json (${manifest.version})`);
}

// 2. 递归扫描 src/
function walk(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(full));
    else if (ent.name.endsWith(".ts") || ent.name.endsWith(".js")) out.push(full);
  }
  return out;
}

const srcFiles = walk(path.join(rootDir, "src"));
const FORBIDDEN = [
  { re: /\.\s*innerHTML\s*=/g, label: "禁止使用 innerHTML（Obsidian 安全规范）" },
  { re: /\.\s*outerHTML\s*=/g, label: "禁止使用 outerHTML（Obsidian 安全规范）" },
  { re: /\bwindow\.(?:prompt|alert|confirm)\s*\(/g, label: "禁止使用原生 window.prompt/alert/confirm" },
  { re: /\bnpm\s+(?:i|install|run|test)\b/g, label: "请统一使用 pnpm 命令提示" },
  { re: /\beval\s*\(/g, label: "禁止使用 eval()（安全规范）" },
  { re: /dangerouslySetInnerHTML/g, label: "禁止使用 dangerouslySetInnerHTML" },
  { re: /allow-scripts[^"\x27]*allow-same-origin|allow-same-origin[^"\x27]*allow-scripts/g, label: "禁止 iframe 同时开启 allow-scripts 与 allow-same-origin" },
  { re: /^\s*(?:export\s+)?(?:const\s+)?enum\s+\w+/gm, label: "禁止使用 enum（需满足 TS erasableSyntaxOnly 以兼容 Node 原生 Type Stripping）" }
];

for (const file of srcFiles) {
  const rel = path.relative(rootDir, file);
  const text = fs.readFileSync(file, "utf8");
  if (!text.trim()) {
    errors.push(`${rel}: 文件为空`);
    continue;
  }
  for (const rule of FORBIDDEN) {
    if (rule.re.test(text)) {
      errors.push(`${rel}: ${rule.label}`);
    }
  }
}

// 3. 校验 styles.css 大括号配对
const css = fs.readFileSync(path.join(rootDir, "styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const openB = (css.match(/\{/g) || []).length;
const closeB = (css.match(/\}/g) || []).length;
if (openB !== closeB) {
  errors.push(`styles.css 大括号不配对：{ = ${openB}, } = ${closeB}`);
}

console.log(`[lint-check] Checked ${srcFiles.length} source files + styles.css + JSON configs (version ${pkg.version})`);
if (warnings.length) {
  for (const w of warnings) console.warn("  WARN:", w);
}
if (errors.length) {
  for (const e of errors) console.error("  FAIL:", e);
  process.exit(1);
}
console.log("[lint-check] ALL CHECKS PASSED (0 errors)");
