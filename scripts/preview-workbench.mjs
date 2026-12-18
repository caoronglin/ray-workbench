#!/usr/bin/env node
/**
 * 浏览器预览构建：把真实 WorkbenchView 打包进一个可截图页面。
 *
 * 用法：node scripts/preview-workbench.mjs [--out /tmp/owb-preview]
 * 产物：<out>/index.html + preview.mjs + icons.mjs + wallpaper.*
 * 之后用 Playwright / Chrome 打开截图即可（见 scripts/preview-shot.py）。
 *
 * 为什么这么做：手写 HTML 会与真实渲染漂移；这里 alias "obsidian" 到
 * tests/browser/obsidian-shim.mjs，直接跑 WorkbenchView.render()。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const esbuild = require(path.join(rootDir, "node_modules", "esbuild"));

const args = process.argv.slice(2);
const outArgIdx = args.indexOf("--out");
const outDir = outArgIdx >= 0 ? args[outArgIdx + 1] : "/tmp/owb-preview";

function findLucideDir() {
  const cands = [
    path.join(rootDir, "node_modules", "lucide-static"),
    "/tmp/lucide-px/node_modules/lucide-static"
  ];
  for (const c of cands) {
    if (fs.existsSync(path.join(c, "icons"))) return c;
  }
  return null;
}

function collectIconNames() {
  const names = new Set();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".ts")) {
        const t = fs.readFileSync(p, "utf8");
        for (const m of t.matchAll(/setIcon\(\s*[^,]+,\s*["'`]([a-z0-9-]+)["'`]/g)) names.add(m[1]);
        for (const m of t.matchAll(/\bicon:\s*["'`]([a-z0-9-]+)["'`]/g)) names.add(m[1]);
        for (const m of t.matchAll(/\bctaIcon:\s*["'`]([a-z0-9-]+)["'`]/g)) names.add(m[1]);
      }
    }
  };
  walk(path.join(rootDir, "src"));
  return names;
}

function buildIconsModule() {
  const dir = findLucideDir();
  const wanted = new Set(collectIconNames());
  if (dir) {
    // mkBtn("任务", "list-checks", ...) 这类经变量传入的名字：直接用「src 字符串字面量 ∩ lucide 图标名」兜底
    const iconDir = path.join(dir, "icons");
    const names = new Set(fs.readdirSync(iconDir).filter((f) => f.endsWith(".svg")).map((f) => f.slice(0, -4)));
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith(".ts")) {
          const t = fs.readFileSync(p, "utf8");
          for (const m of t.matchAll(/["'`]([a-z0-9]+(?:-[a-z0-9]+)*)["'`]/g)) {
            if (names.has(m[1])) wanted.add(m[1]);
          }
        }
      }
    };
    walk(path.join(rootDir, "src"));
  }
  const map = {};
  if (dir) {
    for (const n of wanted) {
      const f = path.join(dir, "icons", `${n}.svg`);
      if (fs.existsSync(f)) map[n] = fs.readFileSync(f, "utf8").trim();
    }
  }
  return "export default " + JSON.stringify(map) + ";\n";
}

const PAGE = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<link rel="icon" href="data:,">
<title>Workbench preview</title>
<link rel="stylesheet" href="./obsidian-base.css">
<link rel="stylesheet" href="./styles.css">
</head>
<body class="theme-dark">
<div id="app"></div>
<script type="module" src="./page.mjs"></script>
</body>
</html>`;

const PAGE_JS = `
import icons from "./icons.mjs";
import "./preview.mjs";

globalThis.__OWB_ICONS = icons;

const now = Date.now();
const DAY = 86400000;
const pad = (n) => String(n).padStart(2, "0");
const ymd = (t) => { const d = new Date(t); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };

function mk(path, opts = {}) {
  const mtime = opts.mtime ?? now;
  const ctime = opts.ctime ?? mtime;
  const name = path.split("/").pop();
  return {
    path, name,
    basename: name.replace(/\\.[^.]+$/, ""),
    extension: name.includes(".") ? name.split(".").pop().toLowerCase() : "",
    stat: { ctime, mtime, size: opts.size ?? 1200 }
  };
}

const mdFiles = [];
const allFiles = [];
const contents = new Map();
const extraFolders = new Map();

// 1) dailies: 今天 + 最近几天（形成连续写作）
const dailyDates = [0, 1, 2, 4, 5, 7];
const dailyChildren = [];
for (const off of dailyDates) {
  const t = now - off * DAY;
  const f = mk("vault/日记/" + ymd(t) + ".md", { mtime: t, ctime: t });
  mdFiles.push(f);
  dailyChildren.push(f);
}
extraFolders.set("vault/日记", { path: "vault/日记", name: "日记", children: dailyChildren });

// 2) 任务文件：今日行动来源
const taskLines = [
  "# 任务", "",
  "- [ ] 整理 BSA-seq 关联区间候选基因注释 📅 " + ymd(now - DAY),
  "- [ ] 补写第 3 章实验报告的讨论部分",
  "- [ ] 核对 GWAS 峰与候选基因对应关系 📅 " + ymd(now),
  "- [ ] 复核 Jev 决策置信度阈值",
  "- [ ] 准备组会 PPT 的数据图",
  "- [ ] 回看昨天的闪念收件箱",
  ""
];
const taskFile = mk("vault/任务.md", { mtime: now, ctime: now });
contents.set(taskFile.path, taskLines.join("\\n"));
mdFiles.push(taskFile);

// 3) 项目：目录项目（同名主文件）
const projRoot = "vault/项目";
const projDirs = ["生信实验课程", "BSA-seq", "maize-ltr-ide", "大学物理"];
const projChildren = [];
for (const p of projDirs) {
  const main = mk(projRoot + "/" + p + "/" + p + ".md", { mtime: now - 3 * DAY });
  contents.set(main.path, "---\\ntype: project\\nstatus: " + (p === "大学物理" ? "暂停" : "进行中") + "\\npriority: " + (p === "BSA-seq" ? "高" : "普通") + "\\ndue: " + (p === "BSA-seq" ? ymd(now + 5 * DAY) : "") + "\\n---\\n# " + p + "\\n");
  mdFiles.push(main);
  projChildren.push({ path: projRoot + "/" + p, name: p, children: [main] });
}
const projFile = mk(projRoot + "/细胞生物学作业.md", { mtime: now - 9 * DAY });
contents.set(projFile.path, "---\\ntype: project\\nstatus: 已完成\\n---\\n# 细胞生物学作业\\n");
mdFiles.push(projFile);
projChildren.push(projFile);
extraFolders.set(projRoot, { path: projRoot, name: "项目", children: projChildren });

// 4) 目标文件
const goalYear = new Date(now).getFullYear();
const goalContent = [
  "---", "type: goal", "title: " + goalYear + " 年目标", "tags: [goal/year]", "---", "",
  "# " + goalYear + " 年目标", "",
  "## 🎯 年度目标",
  "- [x] G1 完成 BSA-seq 项目收尾",
  "- [ ] G2 搭建生信技能树补全",
  "- [ ] G3 完成 6 篇文献精读笔记", "",
  "### 📆 月度拆解",
  "#### " + ymd(now).slice(0, 7),
  "- [x] M1 关联区间注释",
  "- [ ] M2 补写实验报告讨论", "",
  "##### 周任务",
  "###### W50 (" + ymd(now - 2 * DAY) + " ~ " + ymd(now + 4 * DAY) + ")",
  "- [x] W1 整理候选基因表",
  "- [ ] W2 复核 GWAS 峰", "",
  "###### 📅 日任务",
  "- [ ] 核对表达数据（关联 → W1）",
  "- [ ] 写讨论段第一稿（关联 → W2）", ""
].join("\\n");
const goalFile = mk("vault/目标/" + goalYear + ".md", { mtime: now, ctime: now });
contents.set(goalFile.path, goalContent);
mdFiles.push(goalFile);
extraFolders.set("vault/目标", { path: "vault/目标", name: "目标", children: [goalFile] });

// 5) 大量普通笔记（数量、热力、今日输入/输出）
const roots = ["notes", "vault", "wiki", "_posts"];
let seed = 20261124;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
for (let i = 0; i < 520; i++) {
  const r = roots[i % roots.length];
  const sub = ["生信学习", "class-notes", "方法", "文献笔记", "系统与工具", "实验记录"][i % 6];
  const f = mk(r + "/" + sub + "/笔记-" + i + ".md", {
    mtime: now - Math.floor(rnd() * 180) * DAY,
    size: 600 + Math.floor(rnd() * 3000)
  });
  mdFiles.push(f);
}
// 今日新建 + 今日更新
for (let i = 0; i < 4; i++) {
  const f = mk("notes/生信学习/今日-" + i + ".md", { mtime: now - i * 3600000, ctime: now - i * 3600000 });
  mdFiles.push(f);
}
for (let i = 0; i < 3; i++) {
  const f = mk("vault/方法/今日更新-" + i + ".md", { mtime: now - (i + 1) * 1800000 });
  mdFiles.push(f);
}

allFiles.push(...mdFiles);
// 附件
for (const [p, ext] of [["assets/26/11/ab12cd34ef567890.png", "png"], ["assets/26/11/ffeeddccbbaa9988.avif", "avif"], ["assets/pasted-1.png", "png"], ["assets/bio.pdf", "pdf"]]) {
  allFiles.push({ path: p, name: p.split("/").pop(), basename: p.split("/").pop().split(".")[0], extension: ext, stat: { ctime: now, mtime: now, size: 420000 } });
}
// 多维表格
const base1 = { path: "vault/工作台/独立工作表.duowei", name: "独立工作表.duowei", basename: "独立工作表", extension: "duowei", stat: { ctime: now, mtime: now, size: 200 } };
const base2 = { path: "vault/工作台/实验管理.base", name: "实验管理.base", basename: "实验管理", extension: "base", stat: { ctime: now, mtime: now, size: 200 } };
allFiles.push(base1, base2);

const fileByPath = new Map(allFiles.map((f) => [f.path, f]));
for (const [k, v] of extraFolders) fileByPath.set(k, v);

const taskListItems = [];
taskLines.forEach((ln, i) => { if (ln.startsWith("- [ ]")) taskListItems.push({ task: " ", position: { start: { line: i } } }); });

const vault = {
  getMarkdownFiles: () => mdFiles,
  getFiles: () => allFiles,
  getAbstractFileByPath: (p) => fileByPath.get(p) || null,
  cachedRead: async (f) => contents.get(f.path) || "",
  read: async (f) => contents.get(f.path) || "",
  modify: async () => {},
  create: async (p, data) => { const f = mk(p, {}); fileByPath.set(p, f); return f; },
  createFolder: async () => ({}),
  createBinary: async () => ({}),
  process: async () => {},
  adapter: { basePath: "/vault", getResourcePath: (p) => p }
};

const metadataCache = {
  getFileCache: (f) => (f.path === taskFile.path ? { listItems: taskListItems } : { listItems: [] }),
  getTags: () => ({ "#yuque": 113, "#课程": 78, "#生信": 63, "#教材": 60, "#结构生物学": 52, "#文献精读": 32, "#信息系统管理工程师": 30, "#考证": 30 }),
  resolvedLinks: {}
};

const app = { vault, metadataCache, workspace: { getLeaf: () => ({ openFile: async () => {} }), getMostRecentLeaf: () => null, getLeavesOfType: () => [] } };

const settings = {
  wallpaperEnabled: true, wallpaperMode: "daily", wallpaperCustomUrl: "./wallpaper.webp",
  glassEffect: true, glassBlur: 22, showQuote: true, showWeather: true,
  dailyFolder: "vault/日记", projectFolder: "vault/项目", tasksPath: "vault/任务.md",
  goalFolder: "vault/目标", basesFolder: "vault/工作台", privacyFolder: "vault/隐私",
  forgottenDays: 30, heatmapWeeks: 52,
  importanceWeights: {},
  quickLinks: [{ label: "闪念收件箱", target: "inbox.md" }]
};

const noop = () => {};
const plugin = {
  settings,
  app,
  isFeatureEnabled: () => true,
  pomodoro: {
    phase: "work", running: true, remainingSeconds: 17 * 60 + 24,
    formatRemaining: () => "17:24",
    getTodayStats: () => ({ sessions: 3, minutes: 75 }),
    togglePause: noop, startBreak: noop, reset: noop
  },
  rag: { indexStat: () => ({ built: true, chunks: 318, files: 42, model: "BAAI/bge-m3" }) },
  openCommandPalette: noop, openYearGoals: noop, openTaskCenter: noop, openQuickCapture: noop,
  openAttachmentModal: noop, openImageToolsModal: noop, openPomodoroFullscreen: noop,
  activateGitView: noop, openDoctorModal: noop, activateAcademicView: noop, activateFeishuView: noop,
  activateRagView: noop, openQuartoExportModal: noop, openAcademicModal: noop, createProjectInteractive: noop,
  activateQuizView: noop, updatePomodoroStatusBar: noop, refreshWorkbenchViews: noop,
  goalAiBreakdown: async () => {}, buildGraphNote: async () => {}, buildRagIndex: async () => {},
  organizeAttachments: noop, addAttachmentInteractive: noop, openDailyNote: noop,
  previewAttachment: noop, openDedupeModal: noop, saveSettings: async () => {}, decide: async () => ({ answers: {} })
};

// 预置 SWR 快照（离线也能显示诗词/天气）
try {
  localStorage.setItem("owb-quote-cache", JSON.stringify({ key: "k", at: now, data: { content: "疏影横斜水清浅，暗香浮动月黄昏。", author: "林逋", origin: "山园小梅", category: "古诗" } }));
  localStorage.setItem("owb-weather-cache", JSON.stringify({ at: now, key: "", data: { city: "杨凌", temp: 9, feels: 7, humidity: 46, desc: "晴间多云", emoji: "🌤️", code: "02d" } }));
} catch (e) {}

const view = new window.OWB_PREVIEW.WorkbenchView({ app }, plugin);
document.getElementById("app").appendChild(view.contentEl);
await view.render();
window.__OWB_READY = true;
`;

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  // 1) bundle 真实视图（obsidian → browser shim）
  await esbuild.build({
    entryPoints: [path.join(rootDir, "tests/browser/preview-entry.ts")],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "chrome110",
    outfile: path.join(outDir, "preview.mjs"),
    alias: { obsidian: path.join(rootDir, "tests/browser/obsidian-shim.mjs") },
    logLevel: "warning",
    define: { "process.env.NODE_ENV": '"production"' }
  });
  fs.writeFileSync(path.join(outDir, "icons.mjs"), buildIconsModule());
  fs.writeFileSync(path.join(outDir, "page.mjs"), PAGE_JS);
  fs.writeFileSync(path.join(outDir, "index.html"), PAGE);
  fs.copyFileSync(path.join(rootDir, "styles.css"), path.join(outDir, "styles.css"));
  fs.writeFileSync(path.join(outDir, "obsidian-base.css"), BASE_CSS());
  console.log("preview built →", outDir);
}

/** 近似 Obsidian 深色主题变量的底座（没有它 CSS 里的 var(--background-primary) 全失效） */
function BASE_CSS() {
  return `:root {
  --background-primary: #1e1e1e;
  --background-secondary: #262626;
  --background-modifier-border: #3a3a3a;
  --background-modifier-hover: #333;
  --background-modifier-box-shadow: rgba(0, 0, 0, 0.3);
  --text-normal: #dadada;
  --text-muted: #9a9a9a;
  --text-faint: #666;
  --interactive-accent: #1677ff;
  --interactive-accent-hover: #3d8bff;
  --font-monospace: ui-monospace, SFMono-Regular, Menlo, monospace;
  --font-text: -apple-system, "Segoe UI", "Noto Sans CJK SC", sans-serif;
}
html, body { margin: 0; padding: 0; background: var(--background-primary); color: var(--text-normal);
  font-family: "HONOR Sans", -apple-system, "Segoe UI", "Noto Sans CJK SC", sans-serif; }
body.theme-dark { --background-primary: #1e1e1e; }
body.theme-light {
  --background-primary: #ffffff;
  --background-secondary: #f6f6f6;
  --background-modifier-border: #e0e0e0;
  --background-modifier-hover: #ececec;
  --text-normal: #222222;
  --text-muted: #666666;
  --text-faint: #999999;
}
button { font-family: inherit; cursor: pointer; border-radius: 6px; border: 1px solid var(--background-modifier-border);
  background: var(--background-secondary); color: var(--text-normal); padding: 4px 10px; font-size: 0.85em; }
button.mod-cta { background: var(--interactive-accent); border-color: var(--interactive-accent); color: #fff; }
button.mod-warning { background: #d4380d; border-color: #d4380d; color: #fff; }
input[type="checkbox"] { accent-color: var(--interactive-accent); }
svg.svg-icon { width: 16px; height: 16px; vertical-align: -3px; display: inline-block; }
.view-content { height: 100vh; overflow-y: auto; }
`;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
