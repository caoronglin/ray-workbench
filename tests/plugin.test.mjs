import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Module from "node:module";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

// Obsidian runtime absent under Node: route require("obsidian") to a stub.
Module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "obsidian") {
      return {
        url: "file://" + path.join(rootDir, "tests/stubs/obsidian.js"),
        shortCircuit: true,
        format: "commonjs"
      };
    }
    return nextResolve(specifier, context);
  }
});

const { GitService } = require(path.join(rootDir, "src/services/gitService.ts"));
const {
  parseMarkdownQuiz,
  updateMasterySM2,
  getDueOrWrongQuestions,
  formatWrongCalloutMarkdown
} = require(path.join(rootDir, "src/services/quizEngine.ts"));
const { diagnoseVault, ensureSafeGitignore } = require(path.join(rootDir, "src/services/doctorService.ts"));
const { PomodoroService } = require(path.join(rootDir, "src/services/pomodoroService.ts"));
const { generateCommitMessage, generateQuizMarkdownFromNote } = require(path.join(rootDir, "src/services/aiService.ts"));
const { insertCaptureLine } = require(path.join(rootDir, "src/utils.ts"));

test("GitService end-to-end: Unicode paths, stash, remote config & conflict resolution", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "owb-git-v3-"));
  try {
    const git = new GitService(tmp);
    await git.initRepo();
    await git.exec(["config", "user.name", "Test User"]);
    await git.exec(["config", "user.email", "test@example.com"]);

    fs.mkdirSync(path.join(tmp, "notes"), { recursive: true });
    const noteRel = "notes/基因 组笔记.md";
    fs.writeFileSync(path.join(tmp, noteRel), "line1\n", "utf8");

    let st = await git.getStatus();
    assert.equal(st.unstaged[0].path, noteRel);

    await git.stageAll();
    await git.commit("init");

    // 测试 Stash 暂存与弹出
    fs.writeFileSync(path.join(tmp, noteRel), "wip change\n", "utf8");
    await git.stashPush("temp wip");
    let stashes = await git.listStashes();
    assert.equal(stashes.length, 1);
    assert.match(stashes[0].message, /temp wip/);
    await git.stashPop(stashes[0].ref);
    assert.equal(fs.readFileSync(path.join(tmp, noteRel), "utf8"), "wip change\n");
    await git.discardFile(noteRel, false);

    // 测试 Remote 增改删
    await git.setRemote("origin", "https://example.com/vault.git");
    let remotes = await git.listRemotes();
    assert.equal(remotes.length, 1);
    assert.equal(remotes[0].url, "https://example.com/vault.git");
    await git.setRemote("origin", "https://example.com/vault-new.git");
    remotes = await git.listRemotes();
    assert.equal(remotes[0].url, "https://example.com/vault-new.git");
    await git.removeRemote("origin");
    assert.equal((await git.listRemotes()).length, 0);

    // 测试真实合并冲突检测与 resolveConflict("theirs")
    const mainBranch = (await git.getStatus()).branch;
    await git.createBranch("side");
    fs.writeFileSync(path.join(tmp, noteRel), "side version\n", "utf8");
    await git.stageAll();
    await git.commit("side edit");

    await git.checkoutBranch(mainBranch);
    fs.writeFileSync(path.join(tmp, noteRel), "main version\n", "utf8");
    await git.stageAll();
    await git.commit("main edit");

    await assert.rejects(() => git.exec(["merge", "side"]));
    st = await git.getStatus();
    assert.equal(st.conflicts.length, 1);
    assert.equal(st.conflicts[0].path, noteRel);

    await git.resolveConflict(noteRel, "theirs");
    assert.equal(fs.readFileSync(path.join(tmp, noteRel), "utf8"), "side version\n");
    st = await git.getStatus();
    assert.equal(st.conflicts.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("PomodoroService countdown records daily focus stats accurately", () => {
  const settings = { pomodoroWorkMinutes: 1, pomodoroBreakMinutes: 1, pomodoroStats: {} };
  let completedPhase = null;
  const pomo = new PomodoroService(
    () => settings,
    (phase) => { completedPhase = phase; }
  );
  pomo.startWork();
  assert.equal(pomo.phase, "work");
  assert.equal(pomo.formatRemaining(), "01:00");

  const fixedDay = new Date(2026, 10, 20, 10, 0, 0);
  for (let i = 0; i < 60; i++) pomo.tick(fixedDay);

  assert.equal(completedPhase, "work");
  assert.equal(pomo.phase, "idle");
  const today = pomo.getTodayStats(fixedDay);
  assert.equal(today.sessions, 1);
  assert.equal(today.minutes, 1);
});

test("AIService formats commit message and generates valid Markdown quiz bank", async () => {
  const mockCommitClient = async () => ({
    choices: [{ message: { content: "`docs(notes): 更新玉米基因组笔记`" } }]
  });
  const msg = await generateCommitMessage(
    "diff --git a/a.md b/a.md\n+Zm00001d",
    { aiBaseUrl: "http://localhost:11434/v1", aiModel: "qwen2.5", aiApiKey: "" },
    mockCommitClient
  );
  assert.equal(msg, "docs(notes): 更新玉米基因组笔记");

  const mockQuizClient = async () => ({
    choices: [{
      message: {
        content: [
          "```markdown",
          "---",
          "title: 测试题库",
          "---",
          "## RNA-seq 中 padj 控制什么？",
          "- [ ] A. 均值",
          "- [x] B. FDR 错误发现率",
          "> 解析：多重检验校正。",
          "> 标签：RNA-seq",
          "```"
        ].join("\n")
      }
    }]
  });
  const md = await generateQuizMarkdownFromNote(
    "RNA-seq",
    "padj 控制 FDR",
    1,
    { aiBaseUrl: "http://localhost:11434/v1", aiModel: "qwen2.5", aiApiKey: "" },
    mockQuizClient
  );
  const parsed = parseMarkdownQuiz(md);
  assert.equal(parsed.questions.length, 1);
  assert.deepEqual(parsed.questions[0].ansList, ["b"]);
});

test("QuizEngine parses single/multi/boolean and updates SM-2 mastery", () => {
  const sample = fs.readFileSync(path.join(rootDir, "examples/sample-quiz-bank.md"), "utf8");
  const { meta, questions } = parseMarkdownQuiz(sample);
  assert.equal(questions.length, 3);
  const store = { mastery: {} };
  const now = 1_700_000_000_000;
  updateMasterySM2(store, questions[0].id, false, now);
  updateMasterySM2(store, questions[1].id, true, now);
  const due = getDueOrWrongQuestions(questions, store, now);
  assert.equal(due.length, 1);
  const callout = formatWrongCalloutMarkdown(meta.title, due, "2026-11-20");
  assert.match(callout, /> \[!warning\]/);
});

test("insertCaptureLine preserves YAML frontmatter & Doctor detects issues", async () => {
  const doc = "---\ntags: [inbox]\n---\n\n- 09:00 - old\n";
  assert.equal(
    insertCaptureLine(doc, "- 10:30 - new", "top"),
    "---\ntags: [inbox]\n---\n\n- 10:30 - new\n- 09:00 - old\n"
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "owb-doc-v3-"));
  try {
    const obs = path.join(tmp, ".obsidian");
    fs.mkdirSync(path.join(obs, "plugins", "unused"), { recursive: true });
    fs.writeFileSync(path.join(obs, "community-plugins.json"), "[]", "utf8");
    const git = new GitService(tmp);
    await git.initRepo();
    const issues = await diagnoseVault(tmp, git);
    assert.ok(issues.some((i) => i.code === "GITIGNORE_INCOMPLETE"));
    assert.equal(ensureSafeGitignore(tmp), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Bundled v3.0 main.js loads cleanly and exposes feature toggle APIs", () => {
  const origLoad = Module._load;
  Module._load = function (request) {
    if (request === "obsidian") {
      return {
        Plugin: class {},
        ItemView: class {},
        Modal: class {},
        PluginSettingTab: class {},
        Setting: class {},
        Notice: class {},
        normalizePath: (p) => p,
        setIcon: () => {},
        requestUrl: async () => ({ status: 200, json: {} })
      };
    }
    return origLoad.apply(this, arguments);
  };
  try {
    const bundlePath = path.join(rootDir, "main.js");
    delete require.cache[bundlePath];
    const bundleMod = require(bundlePath);
    const PluginClass = bundleMod.default || bundleMod;
    assert.equal(typeof PluginClass.prototype.isFeatureEnabled, "function");
    assert.equal(typeof PluginClass.prototype.applyFeatureState, "function");
    assert.equal(typeof PluginClass.prototype.openAIQuizModal, "function");
  } finally {
    Module._load = origLoad;
  }
});

test("v3.1 modules: export contract + cosine/streak sanity", () => {
  const { RagService, cosine } = require(path.join(rootDir, "src/services/ragService.ts"));
  const decision = require(path.join(rootDir, "src/services/decisionService.ts"));
  const daily = require(path.join(rootDir, "src/services/dailyService.ts"));
  const { listProjects, createProject, parseFrontmatter } = require(path.join(rootDir, "src/services/projectService.ts"));
  const privacy = require(path.join(rootDir, "src/services/privacyService.ts"));

  assert.equal(typeof RagService, "function");
  assert.equal(typeof cosine, "function");
  assert.equal(typeof decision.ask, "function");
  assert.equal(typeof decision.noteToState, "function");
  assert.equal(typeof daily.computeStreak, "function");
  assert.equal(typeof daily.openDaily, "function");
  assert.equal(typeof listProjects, "function");
  assert.equal(typeof createProject, "function");
  assert.equal(typeof privacy.setHidden, "function");
  assert.equal(typeof privacy.ensureFolder, "function");

  // cosine: 平行=1, 正交=0
  assert.ok(Math.abs(cosine([1, 0], [2, 0]) - 1) < 1e-9);
  assert.ok(Math.abs(cosine([1, 0], [0, 1])) < 1e-9);

  // normalizeAnswers: choice / score / noul 三形态归一
  const norm = decision.normalizeAnswers(
    { answers: { team: { choice: "billing", confidence: 0.9 }, q: { score: 7, confidence: 0.8 }, n: { noul: true, confidence: 0.7 } } },
    { team: "choice", q: "score", n: "noul" }
  );
  assert.equal(norm.answers.team.value, "billing");
  assert.equal(norm.answers.q.value, 7);
  assert.equal(norm.answers.n.value, true);
  assert.equal(norm.answers.team.confidence, 0.9);

  // streak: 昨日+今日=2, 今日缺失不打破昨日连击
  const now = new Date(2026, 10, 22);
  const s1 = daily.computeStreak([{ key: "2026-11-22" }, { key: "2026-11-21" }], now);
  assert.equal(s1.streak, 2);
  assert.equal(s1.includesToday, true);
  const s2 = daily.computeStreak([{ key: "2026-11-21" }], now);
  assert.equal(s2.streak, 1);
  assert.equal(s2.includesToday, false);

  // parseFrontmatter 容错
  const fm = parseFrontmatter('---\ntype: project\nstatus: "进行中"\ndue: 2026-12-01\n---\n# t');
  assert.equal(fm.type, "project");
  assert.equal(fm.status, "进行中");
  assert.equal(fm.due, "2026-12-01");

  // RagService: chunkText 切块含标题语境、围栏代码不切块标题
  const svc = new RagService(() => ({ ragBaseUrl: "https://api.siliconflow.cn" }), null);
  const sample = "# A\n\n" + "x".repeat(700) + "\n\n## B\n\n```md\n# fake\n```\n\ntail text here";
  const chunks = svc.chunkText(sample, 600);
  assert.ok(chunks.length >= 2);
  assert.equal(chunks[0].heading, "A");
  assert.ok(!chunks.some((c) => c.heading === "fake"));
});

test("v3.2 attachments: ref extraction + orphan/坏引用 detection", async () => {
  const { extractAttachmentRefs, auditVault } = require(path.join(rootDir, "src/services/attachmentService.ts"));

  // 四种引用形式
  const text = [
    "![[pic.png]]",
    "![[assets/2026-11/photo.webp|300]]",
    "![](../assets/old.jpg)",
    '<img src="assets/x.svg" width="40">',
    "![[notes/a.md]]",            // 非附件，忽略
    "![ext](https://e.com/a.png)", // 外链，忽略
    "```md",
    "![[inside-fence.png]]",       // 围栏内，忽略
    "```",
    "行内 `![[inline-code.png]]` 不算"
  ].join("\n");
  const refs = extractAttachmentRefs(text);
  const targets = refs.map((r) => r.target).sort();
  assert.deepEqual(targets, ["old.jpg", "photo.webp", "pic.png", "x.svg"]);

  // 全库审计：构造假 vault
  const files = [
    { path: "notes/a.md", extension: "md", name: "a.md", stat: { size: 10 } },
    { path: "assets/used.png", extension: "png", name: "used.png", stat: { size: 100 } },
    { path: "assets/orphan.png", extension: "png", name: "orphan.png", stat: { size: 900 } }
  ];
  const app = {
    vault: {
      getFiles: () => files,
      cachedRead: async (f) => (f.path === "notes/a.md" ? "![[used.png]]\n![[gone.png]]" : "")
    }
  };
  const report = await auditVault(app);
  assert.equal(report.attachments.length, 2);
  assert.equal(report.orphans.length, 1);
  assert.equal(report.orphans[0].name, "orphan.png");
  assert.equal(report.missingRefs.length, 1);
  assert.equal(report.missingRefs[0].target, "gone.png");
  assert.equal(report.orphanBytes, 900);
});

test("v3.2 images: engine detect + canvas fallback contract", async () => {
  const img = require(path.join(rootDir, "src/services/imageService.ts"));
  const info = img.engineInfo();
  assert.ok(["sharp", "canvas"].includes(info.engine));
  assert.equal(typeof img.saveImage, "function");
  assert.equal(typeof img.convertBuffer, "function");
  assert.equal(typeof img.assetDirFor, "function");

  // assets/<YYYY-MM> 命名
  const d = img.assetDirFor(new Date(2026, 10, 22));
  assert.equal(d, "assets/2026-11");

  // 无 sharp、无 document → 明确报错而不是静默失败
  if (info.engine === "canvas") {
    await assert.rejects(
      () => img.convertBuffer(new Uint8Array([1, 2, 3]), "png", { format: "webp" }),
      /Canvas|sharp/
    );
    // AVIF 在 canvas 下必须明确拒绝
    await assert.rejects(
      () => img.convertBuffer(new Uint8Array([1]), "png", { format: "avif" }),
      /AVIF|sharp|Canvas/
    );
  }
  // 不支持的目标格式一律拒绝
  await assert.rejects(
    () => img.convertBuffer(new Uint8Array([1]), "png", { format: "tiff" }),
    /不支持的目标格式/
  );
});

test("v3.3 heatmap: 日期网格对齐 / 分级 / streak / 排除规则", () => {
  const { buildHeatmap } = require(path.join(rootDir, "src/services/heatmapService.ts"));
  const now = new Date();
  const dayMs = 86400000;
  const files = [
    // 今天改过
    { path: "notes/a.md", name: "a.md", stat: { ctime: now.getTime() - 30 * dayMs, mtime: now.getTime() } },
    // 昨天新建
    { path: "notes/b.md", name: "b.md", stat: { ctime: now.getTime() - dayMs, mtime: now.getTime() - dayMs } },
    // 应被排除
    { path: "4-存档/2026-01-01/x.md", name: "x.md", stat: { ctime: now.getTime(), mtime: now.getTime() } },
    { path: ".obsidian/plugins/p/README.md", name: "README.md", stat: { ctime: now.getTime(), mtime: now.getTime() } }
  ];
  const app = { vault: { getMarkdownFiles: () => files } };
  const heat = buildHeatmap(app, { weeks: 13 });

  assert.equal(heat.weeks, 13);
  assert.equal(heat.grid.length, 13);
  assert.ok(heat.grid.every((col) => col.length === 7), "每列必须 7 天");
  assert.equal(heat.days.length, 91);

  // 口径：新建(ctime) 与 更新(mtime 且不同天) 各计 1
  // a.md = 30 天前创建(1) + 今天更新(1)，b.md = 昨天创建(1) => 3
  // 排除生效：4-存档/ 与 .obsidian/README.md 不计入
  assert.equal(heat.total, 3);
  assert.ok(heat.max >= 1);
  assert.ok(heat.streak >= 1);

  // 网格最后一天应是「本周周日」或之后，且未来日标记正确
  const lastDay = heat.grid[12][6];
  assert.ok(lastDay.date.getTime() >= now.getTime() - 8 * dayMs);
  const futureCells = heat.days.filter((d) => d.inFuture);
  assert.ok(futureCells.every((d) => d.date.getTime() > now.getTime()));

  // 分级不超过 4
  assert.ok(heat.days.every((d) => d.level >= 0 && d.level <= 4));
});

test("v3.3 wallpaper: bing.cnortles.top URL 构造与自定义覆盖", () => {
  const wp = require(path.join(rootDir, "src/services/dashboardWidgets.ts"));
  assert.equal(wp.wallpaperUrl({}), "https://bing.cnortles.top/api/daily");
  assert.equal(
    wp.wallpaperUrl({ wallpaperMode: "random" }),
    "https://bing.cnortles.top/api/random"
  );
  assert.equal(
    wp.wallpaperUrl({ wallpaperMode: "daily", wallpaperFormat: "jpeg" }),
    "https://bing.cnortles.top/api/daily?format=jpeg"
  );
  // 自定义直链完全覆盖
  assert.equal(
    wp.wallpaperUrl({ wallpaperCustomUrl: "https://e.com/a.avif" }),
    "https://e.com/a.avif"
  );
  // bust 附加时间戳
  assert.match(wp.wallpaperUrl({}, { bust: true }), /^https:\/\/bing\.cnortles\.top\/api\/daily\?t=\d+$/);
  assert.equal(wp.shouldRefresh("2026-11-21", "2026-11-22"), true);
  assert.equal(wp.shouldRefresh("2026-11-22", "2026-11-22"), false);
});

test("v3.3 image: AVIF 为默认输出格式", async () => {
  const img = require(path.join(rootDir, "src/services/imageService.ts"));
  assert.equal(img.DEFAULT_FORMAT, "avif");
  assert.equal(img.SUPPORTED_OUT[0], "avif");
});

test("v3.4 attachment: 裸 % 文件名不再抛 URI malformed", () => {
  const { extractAttachmentRefs } = require(path.join(rootDir, "src/services/attachmentService.ts"));
  // 真实踩坑：文件名含裸 % 时 decodeURIComponent 抛 URI malformed，整个扫描崩溃
  const text = [
    "![](assets/100%完成.png)",
    "![](assets/50%25done.png)",
    "![](assets/a%20b.jpg)",
    "![[裸%号.png]]"
  ].join("\n");
  const refs = extractAttachmentRefs(text);   // 不应抛异常
  const targets = refs.map((r) => r.target).sort();
  assert.deepEqual(targets, ["100%完成.png", "50%done.png", "a b.jpg", "裸%号.png"]);
});

test("v3.4 graph: 建图 / 社区检测 / Markdown 渲染", () => {
  const { buildGraph, renderGraphMarkdown, detectCommunities, shortName } = require(path.join(rootDir, "src/services/graphService.ts"));
  const mk = (p) => ({ path: p, basename: p.split("/").pop().replace(/\.md$/, "") });
  const files = [mk("a.md"), mk("b.md"), mk("c.md"), mk("d.md"), mk("isolated.md")];
  const resolved = {
    "a.md": { "b.md": 1, "c.md": 1 },
    "b.md": { "a.md": 1, "c.md": 1 },
    "c.md": { "a.md": 1, "b.md": 1, "d.md": 1 },
    "d.md": { "c.md": 1 }
  };
  const app = {
    vault: { getMarkdownFiles: () => files },
    metadataCache: { resolvedLinks: resolved }
  };
  const g = buildGraph(app, {});
  assert.equal(g.edgeCount, 4);            // a-b, a-c, b-c, c-d
  assert.equal(g.orphans.length, 1);
  assert.equal(g.orphans[0], "isolated.md");
  assert.equal(g.nodes[0], "c.md");        // 度最高
  assert.equal(g.degree.get("c.md"), 3);

  // 社区：a/b/c 应聚成一簇（d 挂在 c 上）
  const comms = detectCommunities(["a.md", "b.md", "c.md"], new Map([
    ["a.md", new Set(["b.md", "c.md"])],
    ["b.md", new Set(["a.md", "c.md"])],
    ["c.md", new Set(["a.md", "b.md"])]
  ]));
  assert.equal(comms.length, 1);
  assert.equal(comms[0].length, 3);

  const md = renderGraphMarkdown(app, g, { mermaidMax: 10 });
  assert.match(md, /```mermaid/);
  assert.match(md, /graph LR/);
  assert.match(md, /枢纽笔记/);
  assert.match(md, /孤立笔记/);
  assert.match(md, /isolated/);
});

test("v3.4 bases: 扫描 .duowei/.base 与模板合法性", () => {
  const base = require(path.join(rootDir, "src/services/baseService.ts"));
  const f = (p, ext) => ({ path: p, extension: ext, basename: p.split("/").pop().replace(/\.[^.]+$/, "") });
  const app = {
    vault: {
      getFiles: () => [
        f("vault/工作台/a.duowei", "duowei"),
        f("vault/工作台/b.base", "base"),
        f("4-存档/old.duowei", "duowei"),
        f("notes/x.md", "md")
      ]
    }
  };
  const list = base.listBases(app);
  assert.equal(list.length, 2);            // 归档被排除、md 不算
  assert.deepEqual(list.map((x) => x.kind).sort(), ["Bases", "Duowei"]);
  const tpl = JSON.parse(base.duoweiTemplate("测试"));
  assert.equal(tpl.name, "测试");
  assert.ok(Array.isArray(tpl.fields) && tpl.fields.length >= 2);
  assert.deepEqual(tpl.rows, []);
});

test("v3.4 sharp: 相对 manifest.dir 必须拼成绝对路径再 require", () => {
  const img = require(path.join(rootDir, "src/services/imageService.ts"));
  // 直接给相对目录：不应尝试 require（否则打包器会当相对模块解析并抛错）
  img.setPluginDir(".obsidian/plugins/obsidian-workbench");
  const info = img.engineInfo();
  assert.ok(["sharp", "canvas"].includes(info.engine));
  // 绝对目录：本地已装 sharp 时应能加载
  img.setPluginDir(rootDir);
  const info2 = img.engineInfo();
  if (info2.engine === "sharp") {
    assert.ok(info2.libvips);
  }
  assert.equal(typeof img.engineInfo().error, "string");
});

test("v3.4 codeRunner: JS 沙箱执行与错误捕获", async () => {
  const { runJs } = require(path.join(rootDir, "src/services/codeRunner.ts"));
  const ok = await runJs("console.log('hello'); return 1 + 1;");
  assert.equal(ok.ok, true);
  assert.match(ok.output, /hello/);
  assert.match(ok.output, /2/);

  const bad = await runJs("throw new Error('boom')");
  assert.equal(bad.ok, false);
  assert.match(bad.output, /boom/);

  // 不暴露 require/fetch
  const noReq = await runJs("return typeof require");
  assert.match(noReq.output, /undefined/);
});

test("v3.5 pomodoro: tick 递减与完成回调", () => {
  const { PomodoroService } = require(path.join(rootDir, "src/services/pomodoroService.ts"));
  const settings = { pomodoroWorkMinutes: 1, pomodoroBreakMinutes: 1, pomodoroStats: {} };
  let completed = null;
  const svc = new PomodoroService(() => settings, (p) => (completed = p));
  svc.startWork();
  assert.equal(svc.remainingSeconds, 60);
  assert.equal(svc.running, true);
  assert.equal(svc.formatRemaining(), "01:00");
  for (let i = 0; i < 59; i++) svc.tick();
  assert.equal(svc.formatRemaining(), "00:01");
  svc.tick();
  assert.equal(completed, "work");
  assert.equal(svc.running, false);
  const today = svc.getTodayStats();
  assert.equal(today.sessions, 1);
  assert.equal(today.minutes, 1);
});

test("v3.5 stats: 标签统计与附件聚合", () => {
  const { tagStats, attachmentStats, attachmentLocations } = require(path.join(rootDir, "src/services/statsService.ts"));
  const app = {
    metadataCache: { getTags: () => ({ "#project": 5, "#笔记/生信": 3, "#project": 5 }) },
    vault: {
      getFiles: () => [
        { path: "a.png", extension: "png", stat: { size: 100 } },
        { path: "assets/b.pdf", extension: "pdf", stat: { size: 300 } },
        { path: "x.md", extension: "md", stat: { size: 10 } }
      ]
    }
  };
  const t = tagStats(app, { limit: 5 });
  assert.equal(t.list[0].tag, "project");
  assert.equal(t.list[0].count, 5);
  assert.ok(t.distinct >= 2);

  const exts = new Set(["png", "pdf"]);
  const a = attachmentStats(app, exts);
  assert.equal(a.count, 2);
  assert.equal(a.totalBytes, 400);
  const loc = attachmentLocations(app, exts);
  assert.equal(loc.inAssets.length, 1);
  assert.equal(loc.loose.length, 1);
});

test("v3.5 bases style: 片段包含关键选择器", () => {
  const { BASE_STYLE_CSS } = require(path.join(rootDir, "src/services/baseService.ts"));
  assert.match(BASE_STYLE_CSS, /\.mt-command-bar/);
  assert.match(BASE_STYLE_CSS, /\.mt-gallery-card/);
  assert.ok(BASE_STYLE_CSS.length > 300);
});

test("v3.5 preview: 扩展名分类与原生/OFV 选择", () => {
  const m = require(path.join(rootDir, "src/modals/attachmentPreviewModal.ts"));
  assert.equal(m.kindOf("png"), "image");
  assert.equal(m.kindOf("pdf"), "pdf");
  assert.equal(m.kindOf("docx"), "office");
  assert.equal(m.kindOf("py"), "code");
  assert.equal(m.kindOf("weird"), "other");
  // 未安装 open-file-viewer 时不应抛错
  m.setPluginDir(rootDir);
  const ofv = m.loadOpenFileViewer();
  assert.ok(ofv === null || typeof ofv === "object");
});

test("v3.7 UI polish: 文案零 em-dash/en-dash + 动效 class 契约", () => {
  const fs2 = fs;
  const css = fs2.readFileSync(path.join(rootDir, "styles.css"), "utf8");
  const scan = (dir) => {
    let bad = [];
    const walk = (d) => {
      for (const e of fs2.readdirSync(d, { withFileTypes: true })) {
        const f = path.join(d, e.name);
        if (e.isDirectory()) walk(f);
        else if (e.name.endsWith(".js")) {
          const t = fs2.readFileSync(f, "utf8");
          // 只查字符串字面量行里的 em/en dash（排除注释与正则）
          for (const line of t.split("\n")) {
            const l = line.trim();
            if (l.startsWith("//") || l.startsWith("*") || l.startsWith("/*")) continue;
            if (l.includes("\u2014") || l.includes("\u2013")) bad.push(f.replace(rootDir, "") + ": " + l.slice(0, 60));
          }
        }
      }
    };
    walk(dir);
    return bad;
  };
  const bad = scan(path.join(rootDir, "src"));
  assert.deepEqual(bad, [], "UI 文案不应含 em-dash/en-dash");

  // 动效与无障碍规则存在
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /focus-visible/);
  assert.match(css, /@keyframes owb-rise/);
  assert.match(css, /\.owb-task-row\.done/);
  assert.match(css, /cursor: pointer/);
});

test("v3.8-A heatmap: .trash-1000/ 回收站文件不计入热力", () => {
  const { buildHeatmap } = require(path.join(rootDir, "src/services/heatmapService.ts"));
  const now = new Date();
  const files = [
    { path: "notes/good.md", name: "good.md", stat: { ctime: now.getTime(), mtime: now.getTime() } },
    { path: ".trash-1000/deleted.md", name: "deleted.md", stat: { ctime: now.getTime(), mtime: now.getTime() } },
    { path: ".trash/old.md", name: "old.md", stat: { ctime: now.getTime(), mtime: now.getTime() } }
  ];
  const heat = buildHeatmap({ vault: { getMarkdownFiles: () => files } }, { weeks: 13 });
  // 回收站(.trash 与 .trash-1000)都不算产出
  assert.equal(heat.total, 1);
});

test("v3.8-A quote/weather: render 不被网络阻塞(SWR 缓存读写)", async () => {
  const quote = require(path.join(rootDir, "src/services/dashboardWidgets.ts"));
  // fake storage：模拟 localStorage
  const store = new Map();
  const fakeStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
  assert.equal(typeof quote.quoteSnapshot, "function");
  // 无缓存时 snapshot 为 null（视图先渲染骨架）
  const snap = quote.quoteSnapshot(fakeStorage);
  assert.equal(snap, null);
  // 写入缓存后 snapshot 立即可用（离线也有内容）
  fakeStorage.setItem("owb-quote-cache", JSON.stringify({ key: "2026-11-24", data: { content: "旧诗", author: "A", origin: "B" } }));
  const snap2 = quote.quoteSnapshot(fakeStorage);
  assert.ok(snap2 && snap2.content === "旧诗");
  // getQuote 成功后应回写缓存（注入 fetcher，不发真网络）
  const data = await quote.getQuote(true, fakeStorage, async () => ({
    content: "新诗一句",
    author: "测试",
    origin: "测试集"
  }));
  assert.ok(data && data.content);
  const saved = JSON.parse(fakeStorage.getItem("owb-quote-cache"));
  assert.ok(saved && saved.data && saved.data.content);
  // 失败时不清空旧缓存（stale 保留）
  fakeStorage.setItem("owb-quote-cache", JSON.stringify({ key: "old", data: { content: "keep" } }));
  quote.saveQuoteSnapshot(fakeStorage, null); // 失败路径
  const kept = JSON.parse(fakeStorage.getItem("owb-quote-cache"));
  assert.equal(kept.data.content, "keep");
});

test("v3.10 hash: SHA-256 已知向量 + 路径规约 + storeByHash 去重复用", async () => {
  const hs = require(path.join(rootDir, "src/services/hashService.ts"));
  // 已知向量: sha256("abc")
  const abc = new TextEncoder().encode("abc");
  const h = await hs.sha256Hex(abc);
  assert.equal(h, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");

  // 路径规约: assets/<YY>/<MM>/<hash16>.<ext>
  const p = hs.hashPathFor(h, "png", new Date(2026, 10, 24));
  assert.equal(p, "assets/26/11/ba7816bf8f01cfea.png");

  // storeByHash: 同哈希第二次调用复用，不写盘
  const created = [];
  const app = {
    vault: {
      getAbstractFileByPath: (path) => (path === "assets/26/11/ba7816bf8f01cfea.png" ? created[0] : null),
      createFolder: async () => ({}),
      createBinary: async (path, buf) => {
        const f = { path, extension: "png", name: path.split("/").pop() };
        created.push(f);
        return f;
      }
    }
  };
  const idx = hs.emptyIndex();
  const r1 = await hs.storeByHash(app, abc, { ext: "png", date: new Date(2026, 10, 24), index: idx });
  assert.equal(r1.reused, false);
  const r2 = await hs.storeByHash(app, abc, { ext: "png", date: new Date(2026, 10, 24), index: idx });
  assert.equal(r2.reused, true);          // 索引命中
  assert.equal(created.length, 1);       // 只写了一次盘
  assert.equal(idx.entries[h].path, r1.path);

  // scanDuplicates: 同内容两份 → 一组，正本取引用多的
  const files = [
    { file: { path: "assets/a.png", name: "a.png", stat: { mtime: 10 } }, bytes: async () => abc },
    { file: { path: "notes/b.png", name: "b.png", stat: { mtime: 20 } }, bytes: async () => abc }
  ];
  const dup = await hs.scanDuplicates(files, (f) => (f.name === "a.png" ? 3 : 0));
  assert.equal(dup.groups.length, 1);
  assert.equal(dup.groups[0].keep.file.name, "a.png");
  assert.equal(dup.groups[0].dups.length, 1);
  assert.equal(dup.groups[0].dups[0].file.name, "b.png");
});

test("v3.12 goals: 四层解析 / 进度 / isoWeek / 拆解草案格式", async () => {
  const gs = require(path.join(rootDir, "src/services/goalService.ts"));
  const sample = [
    "---",
    "type: goal",
    "---",
    "# 2026 年目标",
    "## 🎯 年度目标",
    "- [ ] G1 生信技能树补全",
    "- [x] G2 组会汇报体系",
    "### 📆 月度拆解",
    "#### 2026-12",
    "- [ ] M1 BSA-seq 收尾（关联 → G1）",
    "##### 周任务",
    "###### W48 (11-24 ~ 11-30)",
    "- [x] W1 整理注释表（关联 → M1）",
    "###### 📅 日任务",
    "- [ ] 核对表达数据（关联 → W1）",
    "---",
    "## 🤖 AI 草稿（由决策模型+LLM 生成）",
    "- [ ] 某草案行（月 · project/P1）"
  ].join("\n");

  const tree = gs.parseGoalContent(sample);
  assert.equal(tree.yearGoals.length, 2);
  assert.equal(tree.yearGoals[0].ref, null);
  assert.equal(tree.yearGoals[1].done, true);
  assert.equal(tree.months.length, 1);
  assert.equal(tree.months[0].key, "2026-12");
  assert.equal(tree.months[0].tasks[0].ref, "G1");
  assert.equal(tree.months[0].tasks[0].done, false);
  assert.equal(tree.weeks.length, 1);
  assert.equal(tree.weeks[0].tasks[0].done, true);
  assert.equal(tree.weeks[0].tasks[0].ref, "M1");
  assert.equal(tree.dayTasks.length, 1);
  assert.equal(tree.dayTasks[0].ref, "W1");
  assert.equal(tree.draft.length, 1);

  const full = { file: null, year: 2026, ...tree };
  const pr = gs.goalProgress(full);
  assert.equal(pr.yearDone, 1);
  assert.equal(pr.yearTotal, 2);
  assert.equal(pr.monthTotal, 1);
  assert.equal(pr.weekDone, 1);
  assert.equal(pr.dayTotal, 1);

  // isoWeek 已知向量：2026-11-24 是周一，ISO 周与实现一致即可往返
  const w = gs.isoWeek(new Date(2026, 10, 24));
  assert.ok(w >= 47 && w <= 49, "ISO 周在合理区间");
  const mon = gs.monday(new Date(2026, 10, 25)); // 周三 → 周一应是 11-23? 实际 11-23 是周一
  assert.equal(mon.getDate(), 23);

  // aiBreakdown: 决策模型 + 假 LLM
  const res = await gs.aiBreakdown(
    async () => ({ answers: { domain: { value: "project", confidence: 0.9 }, priority: { value: "P0", confidence: 0.8 } } }),
    async () => "完成 GWAS 注释核对\n整理候选基因表格\n撰写方法小结\n多余的一行应被裁剪到 3 条",
    "完成 BSA-seq 项目",
    "month"
  );
  assert.equal(res.domain, "project");
  assert.equal(res.priority, "P0");
  assert.equal(res.lines.length, 3);
  assert.match(res.lines[0], /- \[ \] 完成 GWAS 注释核对/);
  assert.match(res.lines[0], /月 · project\/P0/);
});

test("v3.12 autoFormat: 补全 frontmatter + 决策模型打标签（只加不减）", async () => {
  const { formatNote } = require(path.join(rootDir, "src/services/autoFormatService.ts"));
  const file = {
    path: "notes/x.md",
    basename: "x",
    extension: "md",
    stat: { ctime: new Date("2026-06-01").getTime(), mtime: Date.now() }
  };
  let written = null;
  const app = { vault: { read: async () => "# 我的笔记\n\n这是正文，长度超过四十字符以确保触发领域判定与标签补全逻辑，内容涉及单细胞转录组分析。", modify: async (f, data) => (written = data) } };
  const decide = async () => ({ answers: { domain: { value: "study", confidence: 0.88 } } });

  const res = await formatNote(app, file, { decide });
  assert.equal(res.changed, true);
  assert.match(written, /^---\n/);
  assert.match(written, /title: 我的笔记/);
  assert.match(written, /created: 2026-06-01/);
  assert.match(written, /updated: \d{4}-\d{2}-\d{2}/);
  assert.match(written, /tags: \[领域\/study\]/);
  assert.equal(res.domain, "study");
  assert.equal(res.confidence, 0.88);
  // 正文保留
  assert.match(written, /# 我的笔记/);
});

test("v3.12 vaultStats: 任务来源含目标目录与任务清单，排除归档", async () => {
  const { collectWorkbenchData } = require(path.join(rootDir, "src/services/vaultStats.ts"));
  const mk = (path) => ({
    path, basename: path.split("/").pop(), extension: "md",
    stat: { ctime: 1, mtime: 1, size: 500 },
    // listItems 挂 metadataCache
  });
  const taskFile = mk("vault/任务.md");
  const goalFile = mk("vault/目标/2026.md");
  const projectFile = mk("vault/项目/p.md");
  const archived = mk("4-存档/old.md");
  const stray = mk("notes/游离任务.md"); // 不在三个来源里 → 不扫
  const files = [taskFile, goalFile, projectFile, archived, stray];
  const app = {
    vault: {
      getMarkdownFiles: () => files,
      cachedRead: async (f) => f === goalFile ? "###### 📅 日任务\n- [ ] 今日目标A\n" : "- [ ] 任务行\n",
    },
    metadataCache: {
      getFileCache: (f) => ({
        listItems: [{ task: " ", position: { start: { line: f === goalFile ? 1 : 0 } } }]
      })
    }
  };
  const data = await collectWorkbenchData(app, {
    projectFolder: "vault/项目",
    tasksPath: "vault/任务.md",
    dailyFolder: "vault/日记"
  });
  const paths = data.pendingTasks.map((t) => t.file.path).sort();
  // 归档与游离文件不进今日行动；任务清单/目标/项目三路都在
  assert.deepEqual(paths, ["vault/任务.md", "vault/目标/2026.md", "vault/项目/p.md"]);
});

test("v3.16 zotero: URL 构造 / 条目解析 / 引用 / 笔记生成 / 幂等导入", async () => {
  const zs = require(path.join(rootDir, "src/services/zoteroService.ts"));
  const settings = { zoteroApiKey: "KEY123", zoteroUserId: "4321", zoteroLibraryType: "user" };

  // 1) libraryPrefix
  assert.equal(zs.libraryPrefix(settings), "/users/4321");
  assert.equal(zs.libraryPrefix({ ...settings, zoteroLibraryType: "group" }), "/groups/4321");
  assert.equal(zs.isCloudConfigured(settings), true);
  assert.equal(zs.isCloudConfigured({ zoteroApiKey: "", zoteroUserId: "1" }), false);
  assert.equal(zs.isConfigured({ zoteroApiKey: "", zoteroUserId: "1", zoteroUseLocalApi: false }), false);

  // 2) searchItems: 注入 fetcher 验 URL 与解析
  const seen = [];
  const fakeFetcher = async (p, params, st) => {
    seen.push({ p, params, key: st.zoteroApiKey });
    return {
      status: 200,
      headers: { "Total-Results": "2" },
      text: JSON.stringify([
        {
          key: "AB12", version: 9,
          data: {
            itemType: "journalArticle",
            title: "A Chromosome-scale Genome of Soybean",
            creators: [
              { creatorType: "author", firstName: "A", lastName: "Zhang" },
              { creatorType: "author", firstName: "B", lastName: "Li" }
            ],
            date: "2026-05",
            abstractNote: "高质量基因组组装。",
            publicationTitle: "Nature Plants",
            DOI: "10.1038/x",
            url: "https://example.com",
            tags: [{ tag: "soybean" }, { tag: "genome assembly" }]
          }
        },
        {
          key: "CD34",
          data: { itemType: "book", title: "Bioinformatics", creators: [{ name: "统一作者" }], date: "2020" }
        }
      ])
    };
  };
  const res = await zs.searchItems("soybean", settings, { fetcher: fakeFetcher });
  assert.equal(res.total, 2);
  assert.equal(res.items.length, 2);
  assert.equal(seen[0].p, "/users/4321/items");
  assert.equal(seen[0].params.q, "soybean");
  assert.equal(seen[0].params.qmode, "everything");
  assert.equal(seen[0].params.format, "json");
  assert.equal(seen[0].params.limit, 50);
  assert.equal(seen[0].key, "KEY123");

  const it = res.items[0];
  assert.equal(it.key, "AB12");
  assert.equal(it.title, "A Chromosome-scale Genome of Soybean");
  assert.equal(it.DOI, "10.1038/x");

  // 3) 引用格式
  assert.equal(zs.extractYear("2026-05"), "2026");
  assert.equal(zs.extractYear("May 2020"), "2020");
  assert.equal(zs.firstAuthor(it.creators), "Zhang et al.");
  assert.equal(zs.toCitation(it), "Zhang et al. (2026)");
  assert.equal(zs.toCitation(res.items[1]), "统一作者 (2020)"); // 单作者无 et al.

  // 4) 笔记 Markdown：frontmatter 键齐全、标签规范化
  const md = zs.toNoteMarkdown(it);
  assert.match(md, /^---\n/);
  assert.match(md, /type: literature/);
  assert.match(md, /zotero-key: AB12/);
  assert.match(md, /authors: "Zhang, A and Li, B"/);
  assert.match(md, /year: 2026/);
  assert.match(md, /doi: 10\.1038\/x/);
  assert.match(md, /journal: "Nature Plants"/);
  assert.match(md, /tags: \[lit\/soybean, lit\/genome-assembly\]/);
  assert.match(md, /# A Chromosome-scale Genome of Soybean/);
  assert.match(md, /高质量基因组组装/);
  assert.match(md, /## 批注与阅读笔记/);

  // 5) 幂等导入（key 唯一）：同一 key 第二次为更新而非重复建
  const writes = [];
  const app = {
    vault: {
      getAbstractFileByPath: (p) => (writes.find((w) => w.path === p) ? { path: p, extension: "md" } : null),
      createFolder: async () => ({}),
      create: async (p, data) => { writes.push({ path: p, data, op: "create" }); return { path: p, extension: "md" }; },
      modify: async (f, data) => { writes.push({ path: f.path, data, op: "modify" }); return f; }
    }
  };
  const r1 = await zs.importItemAsNote(app, it, "vault/文献笔记");
  assert.equal(r1.created, true);
  assert.match(r1.file.path, /vault\/文献笔记\/AB12\.md$/);
  const r2 = await zs.importItemAsNote(app, it, "vault/文献笔记");
  assert.equal(r2.created, false);
  assert.equal(writes.filter((w) => w.op === "create").length, 1);
  assert.equal(writes.filter((w) => w.op === "modify").length, 1);

  // 6) BibTeX 导出 URL
  const seen2 = [];
  await zs.exportBibTeX(["AB12", "CD34"], settings, {
    fetcher: async (p, params) => { seen2.push({ p, params }); return { status: 200, text: "@article{...}", headers: {} }; }
  });
  assert.equal(seen2[0].p, "/users/4321/items");
  assert.equal(seen2[0].params.itemKey, "AB12,CD34");
  assert.equal(seen2[0].params.format, "bibtex");
});


// ── v3.17 Quarto PDF / 书本导出 & CodeRunner 增强测试 ──
const {
  parseSimpleYaml,
  extractFrontmatter,
  markdownToQuartoHtml,
  buildQuartoHtmlDocument,
  buildQuartoLatexDocument
} = require(path.join(rootDir, "src/services/quartoService.ts"));
const {
  expandMagicVariables,
  runJs,
  resetNoteSession
} = require(path.join(rootDir, "src/services/codeRunner.ts"));

test("quartoService: parses YAML, Callouts, numbered sections and generates Book HTML/LaTeX", () => {
  const yml = parseSimpleYaml(`
book:
  title: 知识工程手册
  author: 测试作者
  chapters:
    - index.md
    - ch1.md
`);
  assert.equal(yml.book.title, "知识工程手册");
  assert.deepEqual(yml.book.chapters, ["index.md", "ch1.md"]);

  const md = `---
title: 第一章
toc: true
---
# 引言

::: {.callout-note title="重要提示"}
这是 Quarto 原生 Callout 内容。
:::

> [!warning] 注意事项
> 这是 Obsidian Callout。
`;
  const { meta, body } = extractFrontmatter(md);
  assert.equal(meta.title, "第一章");
  const toc = [];
  const html = markdownToQuartoHtml(body, { numberSections: true, chapterIndex: 1, tocCollector: toc });
  assert.match(html, /q-callout-note/);
  assert.match(html, /q-callout-warning/);
  assert.match(html, /1 引言|q-sec-num/);
  assert.equal(toc.length, 1);

  const bookHtml = buildQuartoHtmlDocument(
    [
      { title: "前言", path: "index.md", content: "# 前言\n欢迎阅读。", isPreface: true },
      { title: "第一章", path: "ch1.md", content: "# 核心原理\n正文内容。" }
    ],
    { title: "知识工程手册", toc: true, numberSections: true, theme: "book", papersize: "a4" }
  );
  assert.match(bookHtml, /q-book-cover/);
  assert.match(bookHtml, /第 1 章/);

  const tex = buildQuartoLatexDocument(
    [{ title: "第一章", path: "ch1.md", content: "# 核心原理\n正文。" }],
    { title: "单篇", toc: true, numberSections: true, theme: "academic", papersize: "a4" }
  );
  assert.match(tex, /\\documentclass\[a4paper,11pt\]\{ctexart\}/);
  assert.match(tex, /\\section\{核心原理\}/);
});

test("codeRunner: expands magic variables, supports async/await and preserves persistent JS session per note", async () => {
  const expanded = expandMagicVariables('const p = "@vault_path/@note_title";', {
    vaultPath: "/tmp/vault",
    notePath: "notes/demo.md",
    noteTitle: "demo"
  });
  assert.equal(expanded, 'const p = "/tmp/vault/demo";');

  resetNoteSession("notes/demo.md");
  const r1 = await runJs("session.count = (session.count || 0) + 1; console.log(session.count);", {
    sessionKey: "notes/demo.md",
    persistent: true
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.output, "1");

  const r2 = await runJs("session.count += 2; return session.count;", {
    sessionKey: "notes/demo.md",
    persistent: true
  });
  assert.equal(r2.ok, true);
  assert.match(r2.output, /=> 3/);

  resetNoteSession("notes/demo.md");
  const r3 = await runJs("console.log(session.count === undefined);", {
    sessionKey: "notes/demo.md",
    persistent: true
  });
  assert.equal(r3.output, "true");
  const rAsync = await runJs("const v = await Promise.resolve(99); return v;", { sessionKey: "notes/demo.md" });
  assert.equal(rAsync.ok, true);
  assert.match(rAsync.output, /=> 99/);
});


// ── v3.18 Typst / LaTeX / 公式静态校验测试 ──
const {
  latexMathToTypst,
  validateFormulasAndEnvs,
  buildTypstDocument
} = require(path.join(rootDir, "src/services/academicService.ts"));

test("academicService: converts LaTeX math to Typst, validates formulas, and preserves LaTeX math in Quarto export", () => {
  const typMath = latexMathToTypst("\\frac{1}{N} \\sum_{i=1}^{N} \\alpha_i");
  assert.match(typMath, /\(1\) \/ \(N\)/);
  assert.match(typMath, /sum_\(i=1\)\^\(N\)/);
  assert.match(typMath, /alpha_i/);

  const goodMd = "行内 $a+b$ 与块级：\n$$\n\\begin{aligned}\nx &= 1\n\\end{aligned}\n$$\n";
  assert.equal(validateFormulasAndEnvs(goodMd).length, 0);

  const badMd = "未闭合 $x + 1\n\\begin{equation}\ny = 2\n";
  const issues = validateFormulasAndEnvs(badMd);
  assert.ok(issues.length >= 2);

  const typDoc = buildTypstDocument(
    [{ title: "论文", path: "paper.md", content: "# 引言\n\n公式：$\\frac{a}{b}$\n" }],
    { title: "测试论文", author: "Tester", toc: true, numberSections: true, twoColumn: true }
  );
  assert.match(typDoc, /#set heading\(numbering: "1.1"\)/);
  assert.match(typDoc, /columns\(2,/);
  assert.match(typDoc, /\$\(a\) \/ \(b\)\$/);

  const texWithMath = buildQuartoLatexDocument(
    [{ title: "论文", path: "paper.md", content: "# 引言\n\n公式 $x_1 + \\alpha$。\n\n$$\n\\frac{a}{b}\n$$\n" }],
    { title: "测试论文", toc: false, numberSections: true, theme: "ieee", papersize: "a4" }
  );
  assert.match(texWithMath, /twocolumn/);
  assert.match(texWithMath, /\$x_1 \+ \\alpha\$/);
  assert.match(texWithMath, /\\frac\{a\}\{b\}/);
});

const { checkBibReferences } = require(path.join(rootDir, "src/services/academicService.ts"));
test("academicService & quartoService: checks BibTeX refs and converts tables/lists/callouts to LaTeX & Typst", () => {
  const bib = "@article{k2026, title={Demo}, year={2026}}";
  const chk = checkBibReferences("引用 @k2026 和 \\cite{missingKey}。", bib);
  assert.deepEqual(chk.missing, ["missingKey"]);

  const md = "# 实验结果\n\n| 模型 | 准确率 |\n|---|---|\n| A | **95%** |\n\n- 第一项\n- 第二项\n";
  const tex = buildQuartoLatexDocument([{ title: "R", path: "r.md", content: md }], {
    title: "T", toc: false, numberSections: true, theme: "academic", papersize: "a4"
  });
  assert.match(tex, /\\toprule/);
  assert.match(tex, /\\textbf\{95\\%\}/);
  assert.match(tex, /\\begin\{itemize\}/);

  const typ = buildTypstDocument([{ title: "R", path: "r.md", content: md }], {
    title: "T", toc: false, numberSections: true
  });
  assert.match(typ, /#table\(/);
});


// ── v3.19 飞书协同集成测试 ──
const {
  signWebhookPayload,
  getTenantAccessToken,
  clearTokenCache,
  markdownToFeishuBlocks,
  extractFeishuDocToken,
  sendWebhookCard,
  buildDailyBriefMarkdown
} = require(path.join(rootDir, "src/services/feishuService.ts"));

test("feishuService: signs webhooks, caches tenant token, converts markdown to docx blocks and builds daily brief", async () => {
  const sig = signWebhookPayload("my-secret", 1700000000);
  assert.ok(sig.length > 20);

  clearTokenCache();
  let calls = 0;
  const mockReq = async () => {
    calls++;
    return { status: 200, json: { code: 0, tenant_access_token: "t-abc", expire: 7200 }, text: "" };
  };
  const t1 = await getTenantAccessToken({ feishuAppId: "cli_1", feishuAppSecret: "sec_1" }, mockReq);
  const t2 = await getTenantAccessToken({ feishuAppId: "cli_1", feishuAppSecret: "sec_1" }, mockReq);
  assert.equal(t1, "t-abc");
  assert.equal(t2, "t-abc");
  assert.equal(calls, 1);

  const blocks = markdownToFeishuBlocks("---\ntitle: demo\n---\n# 标题\n正文段落\n- 列表项\n> 引用\n```js\nconsole.log(1)\n```");
  assert.equal(blocks.length, 5);
  assert.equal(blocks[0].block_type, 3);
  assert.equal(blocks[4].block_type, 14);

  assert.equal(extractFeishuDocToken("https://my.feishu.cn/docx/DoxcnABC123xyz"), "DoxcnABC123xyz");

  let sentBody = null;
  await sendWebhookCard(
    { feishuWebhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/test", feishuWebhookSecret: "sec" },
    "测试标题",
    "内容",
    "blue",
    async (req) => {
      sentBody = JSON.parse(req.body);
      return { status: 200, json: { code: 0 }, text: "" };
    }
  );
  assert.equal(sentBody.msg_type, "interactive");
  assert.ok(sentBody.sign);

  const brief = buildDailyBriefMarkdown(
    {
      totalNotes: 120,
      createdToday: [{ file: { basename: "新笔记" } }],
      modifiedToday: [{ file: { basename: "日报" } }],
      pendingTasks: [{ text: "完成飞书对接", dueDate: "2026-11-27" }]
    },
    { sessions: 3, minutes: 75 }
  );
  assert.match(brief, /120 篇笔记/);
  assert.match(brief, /3 个番茄（75 分钟）/);
});


// ── v3.21 CM6 BibTeX 解析、RAG 增量构建与信任持久化测试 ──
const { parseBibEntries } = require(path.join(rootDir, "src/services/editorExtensions.ts"));
const { loadTrustedNotes, exportTrustedNotes } = require(path.join(rootDir, "src/services/codeRunner.ts"));
const { RagService } = require(path.join(rootDir, "src/services/ragService.ts"));

test("editorExtensions, codeRunner trust persistence & ragService mtime incremental build", async () => {
  const entries = parseBibEntries(`
@article{vaswani2017attention,
  title={Attention Is All You Need},
  author={Vaswani, Ashish and others},
  year={2017}
}
`);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].key, "vaswani2017attention");
  assert.equal(entries[0].year, "2017");

  loadTrustedNotes(["notes/a.md", "notes/b.md"]);
  assert.deepEqual(exportTrustedNotes().sort(), ["notes/a.md", "notes/b.md"]);

  // RAG 增量构建 mock 测试：第 1 篇未改 mtime 直接复用，第 2 篇 mtime 变更重新向量化
  let stored = JSON.stringify({
    version: 2,
    model: "BAAI/bge-m3",
    dim: 2,
    fileMtimes: { "notes/a.md": 100, "notes/b.md": 100 },
    chunks: [
      { path: "notes/a.md", heading: "A", text: "old A", vec: [1, 0] },
      { path: "notes/b.md", heading: "B", text: "old B", vec: [0, 1] }
    ]
  });
  const rag = new RagService(
    () => ({ ragApiKey: "k", ragEmbedModel: "BAAI/bge-m3", ragFolders: "notes" }),
    {
      read: async () => stored,
      write: async (_p, d) => { stored = d; }
    },
    ".obsidian"
  );
  let embedInputs = [];
  rag.embed = async (texts) => {
    embedInputs.push(...texts);
    return texts.map(() => [0.5, 0.5]);
  };
  const mockApp = {
    vault: {
      getMarkdownFiles: () => [
        { path: "notes/a.md", stat: { mtime: 100 } },
        { path: "notes/b.md", stat: { mtime: 200 } }
      ],
      cachedRead: async (f) => `# ${f.path}\n这是足够长的测试段落内容用于切分向量块。`
    }
  };
  const stat = await rag.buildIndex(mockApp, null);
  assert.equal(stat.skipped, 1);
  assert.equal(stat.updated, 1);
  assert.equal(embedInputs.length, 1);
});

const { listBases } = require(path.join(rootDir, "src/services/baseService.ts"));
const { buildHeatmap } = require(path.join(rootDir, "src/services/heatmapService.ts"));
const { countWords } = require(path.join(rootDir, "src/services/statsService.ts"));
const { ATTACHMENT_EXTS } = require(path.join(rootDir, "src/services/attachmentService.ts"));

test("v3.22 Core Modules Fixes: avif attachment ext, privacy exclusion in heatmap/bases & word counting", () => {
  assert.ok(ATTACHMENT_EXTS.has("avif"));
  assert.equal(countWords("你好世界 hello world!"), 6);

  const mockApp = {
    vault: {
      configDir: ".obsidian",
      getFiles: () => [
        { path: "vault/工作台/a.base", extension: "base" },
        { path: "vault/隐私/secret.duowei", extension: "duowei" }
      ],
      getMarkdownFiles: () => [
        { path: "notes/ok.md", name: "ok.md", stat: { ctime: Date.now(), mtime: Date.now() } },
        { path: "vault/隐私/hidden.md", name: "hidden.md", stat: { ctime: Date.now(), mtime: Date.now() } }
      ]
    }
  };
  const bases = listBases(mockApp, "", { privacyFolder: "vault/隐私" });
  assert.equal(bases.length, 1);
  assert.equal(bases[0].file.path, "vault/工作台/a.base");

  const heat = buildHeatmap(mockApp, { weeks: 4, privacyFolder: "vault/隐私" });
  assert.equal(heat.total, 1);
});


// ── v3.24 Hybrid RAG (BM25 + RRF + 离线降级) 单元测试 ──
const { tokenizeForBm25, bm25SearchChunks, reciprocalRankFusion } = require(path.join(rootDir, "src/services/ragService.ts"));

test("v3.24 Hybrid RAG: BM25 Chinese/English tokenization, RRF fusion & offline search fallback", async () => {
  const toks = tokenizeForBm25("Quarto 书本导出");
  assert.ok(toks.includes("quarto"));
  assert.ok(toks.includes("书本"));

  const chunks = [
    { path: "a.md", heading: "Intro", text: "普通向量笔记介绍", vec: [1, 0] },
    { path: "b.md", heading: "API", text: "使用 processFrontMatter 原子修改 YAML 属性", vec: [0, 1] }
  ];
  const bm = bm25SearchChunks("processFrontMatter 原子", chunks, 10);
  assert.equal(bm[0].chunk.path, "b.md");

  const rrf = reciprocalRankFusion([
    [{ chunk: chunks[0], score: 0.9 }, { chunk: chunks[1], score: 0.2 }],
    [{ chunk: chunks[1], score: 5.0 }]
  ]);
  assert.equal(rrf.length, 2);

  // 无 API Key 时离线降级为本地 BM25
  const ragOffline = new RagService(
    () => ({ ragApiKey: "", ragEmbedModel: "BAAI/bge-m3" }),
    { read: async () => JSON.stringify({ version: 2, model: "BAAI/bge-m3", chunks }) },
    ".obsidian"
  );
  const hits = await ragOffline.search("processFrontMatter", { topN: 5 });
  assert.equal(hits[0].chunk.path, "b.md");
  assert.equal(hits[0].mode, "bm25");
});


// ── v3.27 问答闪卡解析 & 4 档 SM-2 评分测试 ──
test("v3.27 Flashcards: parses ## Q/A & inline :: flashcards and updates 4-grade SM-2 intervals", () => {
  const md = `
## 什么是 SM-2 算法？
> 答案：SuperMemo 2 间隔重复记忆算法
> 标签：记忆, 算法
`;
  const parsed = parseMarkdownQuiz(md, "闪卡库");
  assert.equal(parsed.questions.length, 1);
  assert.equal(parsed.questions[0].type, "flashcard");
  assert.match(parsed.questions[0].back, /SuperMemo 2/);

  const inlineParsed = parseMarkdownQuiz("Obsidian :: 本地优先双链知识库\n", "行内闪卡");
  assert.equal(inlineParsed.questions.length, 1);
  assert.equal(inlineParsed.questions[0].type, "flashcard");

  const store = { mastery: {} };
  const mEasy = updateMasterySM2(store, parsed.questions[0].id, 3);
  assert.equal(mEasy.intervalDays, 3);
  const mAgain = updateMasterySM2(store, parsed.questions[0].id, 0);
  assert.equal(mAgain.intervalDays, 0);
  assert.equal(mAgain.streak, 0);
});


// ── v3.28 脱敏配置导出测试 ──
const { sanitizeSettingsForExport } = require(path.join(rootDir, "src/utils.ts"));

test("v3.28 Config Backup: strips all sensitive API keys and secrets on export", () => {
  const safe = sanitizeSettingsForExport({
    aiApiKey: "sk-secret",
    ragApiKey: "sf-secret",
    feishuAppSecret: "fs-secret",
    feishuWebhookUrl: "https://open.feishu.cn/hook/xxx",
    decisionToken: "tok",
    themePreset: "academic",
    compactMode: true
  });
  assert.equal(safe.aiApiKey, "");
  assert.equal(safe.ragApiKey, "");
  assert.equal(safe.feishuAppSecret, "");
  assert.equal(safe.feishuWebhookUrl, "");
  assert.equal(safe.decisionToken, "");
  assert.equal(safe.themePreset, "academic");
  assert.equal(safe.compactMode, true);
});


// ── v3.30 两阶段去重 & Markdown Linter/Formatter 测试 ──
const { scanDuplicates } = require(path.join(rootDir, "src/services/hashService.ts"));
const { lintMarkdownNote, cleanMarkdownWhitespace } = require(path.join(rootDir, "src/services/autoFormatService.ts"));

test("v3.30 Two-Phase Dedupe: skips unique-size files and prefers assets/ + higher refs", async () => {
  let readCalls = 0;
  const makeItem = (p, content) => {
    const buf = Buffer.from(content, "utf8");
    return {
      file: { path: p, name: p.split("/").pop(), stat: { size: buf.length, mtime: 100 } },
      bytes: async () => {
        readCalls++;
        return new Uint8Array(buf);
      }
    };
  };
  const items = [
    makeItem("unique.png", "unique-size-content-123456"),
    makeItem("loose/dup.png", "same-bytes"),
    makeItem("assets/26/11/dup.png", "same-bytes")
  ];
  const res = await scanDuplicates(items, () => 1);
  assert.equal(res.scanned, 3);
  assert.equal(res.skippedBySize, 1);
  assert.equal(res.hashed, 2);
  assert.equal(readCalls, 2);
  assert.equal(res.groups.length, 1);
  assert.equal(res.groups[0].keep.file.path, "assets/26/11/dup.png");
});

test("v3.30 Markdown Linter & Formatter: detects heading jumps/unclosed fence and preserves code blocks", () => {
  const md = "# Title\n\n### Jump   \n\n\n\n```js\nconst a = 1;   \n```\n";
  const warns = lintMarkdownNote(md);
  assert.ok(warns.some((w) => w.rule === "heading-jump"));
  assert.ok(warns.some((w) => w.rule === "trailing-spaces"));
  assert.ok(warns.some((w) => w.rule === "excess-blank-lines"));

  const cleaned = cleanMarkdownWhitespace(md);
  assert.equal(cleaned.changed, true);
  assert.ok(cleaned.text.includes("const a = 1;   "), "Must preserve trailing spaces inside code fences");
  assert.ok(!cleaned.text.includes("### Jump   "), "Must strip trailing spaces outside code fences");
  assert.ok(!cleaned.text.includes("\n\n\n\n"), "Must compress excessive blank lines");
});

// ── v4.5+ 深度优化回归测试 ──
function makeMockVault(initial = {}) {
  const files = new Map();
  const fileObjs = new Map();
  const folders = new Set();
  const register = (p, text) => {
    const clean = String(p).replace(/^\/+/, "");
    const parts = clean.split("/");
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join("/"));
    const name = parts[parts.length - 1];
    const dot = name.lastIndexOf(".");
    const obj = {
      path: clean,
      name,
      basename: dot > 0 ? name.slice(0, dot) : name,
      extension: dot > 0 ? name.slice(dot + 1) : "",
      stat: { size: Buffer.byteLength(text, "utf8"), ctime: Date.now(), mtime: Date.now() }
    };
    files.set(clean, text);
    fileObjs.set(clean, obj);
    return obj;
  };
  for (const [k, v] of Object.entries(initial)) register(k, v);
  const vault = {
    configDir: ".obsidian",
    getAbstractFileByPath(p) {
      const clean = String(p).replace(/^\/+/, "");
      if (fileObjs.has(clean)) return fileObjs.get(clean);
      if (folders.has(clean)) return { path: clean, children: [] };
      return null;
    },
    getMarkdownFiles() {
      return [...fileObjs.values()].filter((f) => f.extension === "md");
    },
    getFiles() {
      return [...fileObjs.values()];
    },
    async createFolder(p) {
      folders.add(String(p).replace(/^\/+/, ""));
    },
    async read(f) {
      return files.get(f.path) ?? "";
    },
    async cachedRead(f) {
      return files.get(f.path) ?? "";
    },
    async create(p, content) {
      return register(p, content);
    },
    async createBinary(p, buf) {
      const size = buf ? buf.byteLength || 0 : 0;
      const obj = register(p, "");
      obj.stat.size = size;
      return obj;
    },
    async modify(f, content) {
      files.set(f.path, content);
      f.stat.size = Buffer.byteLength(content, "utf8");
    },
    async process(f, fn) {
      const next = fn(files.get(f.path) ?? "");
      await vault.modify(f, next);
      return next;
    }
  };
  return { files, vault };
}

test("feishuService: Task v2 CRUD/sync idempotency, OKR list & goal progress card", async () => {
  const {
    listFeishuTasks,
    createFeishuTask,
    syncFeishuTasksToVault,
    listFeishuOkrs,
    pushGoalProgressToFeishu
  } = require(path.join(rootDir, "src/services/feishuService.ts"));
  const { files, vault } = makeMockVault({
    "vault/任务.md": "---\ntags: [tasks]\n---\n\n# 任务\n\n- [ ] 已有任务 <!-- feishu:guid-old -->\n"
  });
  const settings = {
    feishuAppId: "cli_test",
    feishuAppSecret: "sec_test",
    feishuWebhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/test",
    tasksPath: "vault/任务.md"
  };
  let webhookBody = null;
  const requester = async (req) => {
    if (req.url.includes("/auth/v3/tenant_access_token")) {
      return { status: 200, json: { code: 0, tenant_access_token: "tok-1" } };
    }
    if (req.url.includes("/task/v2/tasks") && req.method === "GET") {
      return {
        status: 200,
        json: {
          code: 0,
          data: {
            items: [
              { guid: "guid-old", summary: "已有任务", completed_at: "0" },
              { guid: "guid-new", summary: "补齐单测", completed_at: "0", due: { timestamp: String(new Date("2026-12-10T10:00:00Z").getTime()) } },
              { guid: "guid-done", summary: "已完成忽略", completed_at: "1733000000" }
            ]
          }
        }
      };
    }
    if (req.url.includes("/task/v2/tasks") && req.method === "POST") {
      const payload = JSON.parse(req.body);
      return { status: 200, json: { code: 0, data: { task: { guid: "guid-created", summary: payload.summary } } } };
    }
    if (req.url.includes("/okr/v1/users/me/okrs")) {
      return {
        status: 200,
        json: {
          code: 0,
          data: {
            okr_list: [{
              objective_list: [{
                id: "obj-1",
                content: "完成 v4.5 插件优化",
                progress_rate: { percent: 80 },
                kr_list: [{ content: "消除 @ts-nocheck", progress_rate: { percent: 100 } }]
              }]
            }]
          }
        }
      };
    }
    if (req.url.includes("/bot/v2/hook/")) {
      webhookBody = JSON.parse(req.body);
      return { status: 200, json: { code: 0 } };
    }
    return { status: 404, json: { code: 404 } };
  };

  const tasks = await listFeishuTasks(settings, requester);
  assert.equal(tasks.length, 3);
  assert.equal(tasks[1].dueDate, "2026-12-10");
  assert.equal(tasks[2].completed, true);

  const created = await createFeishuTask(settings, "提交 PR", "2026-12-12", requester);
  assert.equal(created.guid, "guid-created");

  const app = { vault };
  const firstSync = await syncFeishuTasksToVault(app, settings, requester);
  assert.equal(firstSync.added, 1);
  assert.ok(files.get("vault/任务.md").includes("补齐单测 📅 2026-12-10 <!-- feishu:guid-new -->"));
  const secondSync = await syncFeishuTasksToVault(app, settings, requester);
  assert.equal(secondSync.added, 0, "Repeat sync must be idempotent");

  const okrs = await listFeishuOkrs(settings, "me", requester);
  assert.equal(okrs.length, 1);
  assert.equal(okrs[0].keyResults[0].content, "消除 @ts-nocheck");

  await pushGoalProgressToFeishu(
    settings,
    2026,
    { yearDone: 1, yearTotal: 2, monthDone: 2, monthTotal: 4, weekDone: 3, weekTotal: 5, dayDone: 1, dayTotal: 3 },
    [{ text: "补齐回归测试" }],
    requester
  );
  assert.ok(webhookBody && webhookBody.card);
  const cardText = JSON.stringify(webhookBody.card);
  assert.ok(cardText.includes("目标进度同步 (2026)"));
  assert.ok(cardText.includes("补齐回归测试"));
});

test("autoFormatService: formatNote is idempotent on same-day repeat run and updates without processFrontMatter", async () => {
  const { formatNote } = require(path.join(rootDir, "src/services/autoFormatService.ts"));
  const { vault } = makeMockVault({
    "notes/format-test.md": "# 测试笔记\n\n中文English混合\n"
  });
  const file = vault.getAbstractFileByPath("notes/format-test.md");
  const app = { vault };
  const first = await formatNote(app, file, {});
  assert.equal(first.changed, true);
  const saved = await vault.read(file);
  assert.ok(saved.includes("中文 English 混合"));
  assert.ok(saved.includes("updated:"));

  const second = await formatNote(app, file, {});
  assert.equal(second.changed, false, "Same-day repeat formatNote on clean note must not report changes");
});

test("decisionService: validates URL scheme and surfaces HTTP error status", async () => {
  const { ask } = require(path.join(rootDir, "src/services/decisionService.ts"));
  await assert.rejects(
    () => ask({ message: "hi" }, {}, { decisionEndpoint: "file:///etc/passwd" }),
    /http:\/\/ 或 https:\/\//
  );
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    status: 503,
    text: async () => "{}"
  });
  try {
    await assert.rejects(
      () => ask({ message: "hi" }, {}, { decisionEndpoint: "http://127.0.0.1:3425/v1/systemone" }),
      /HTTP 503/
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("goalService: supports custom goalFolder and infers breakdown level by heading", async () => {
  const { goalFilePath, loadGoalTree, inferBreakdownLevel } = require(path.join(rootDir, "src/services/goalService.ts"));
  assert.equal(goalFilePath(2026, "/custom/goals/"), "custom/goals/2026.md");
  const sampleGoal = [
    "## 🎯 年度目标",
    "- [ ] G1 掌握分布式系统",
    "### 📆 月度拆解",
    "#### 2026-12",
    "- [ ] M1 完成 Raft 章节",
    "##### 周任务",
    "###### W49 (11-30 ~ 12-06)",
    "- [ ] W1 阅读论文并复现",
    "###### 📅 日任务",
    "- [ ] 今日编码 1 小时"
  ].join("\n");
  assert.equal(inferBreakdownLevel(sampleGoal, "G1 掌握分布式系统"), "month");
  assert.equal(inferBreakdownLevel(sampleGoal, "M1 完成 Raft 章节"), "week");
  assert.equal(inferBreakdownLevel(sampleGoal, "W1 阅读论文并复现"), "day");

  const { vault } = makeMockVault({ "custom/goals/2026.md": sampleGoal });
  const tree = await loadGoalTree({ vault }, 2026, "custom/goals");
  assert.ok(tree);
  assert.equal(tree.yearGoals.length, 1);
  assert.equal(tree.months[0].tasks.length, 1);
});

test("statsService: writingStats({ todayOnly: true }) avoids reading non-today notes", async () => {
  const { writingStats } = require(path.join(rootDir, "src/services/statsService.ts"));
  const readPaths = [];
  const now = Date.now();
  const yesterday = now - 3 * 86400 * 1000;
  const { vault } = makeMockVault({
    "notes/today.md": "今天写了二十个字 hello world",
    "notes/old.md": "昨天旧笔记不会被读取"
  });
  vault.getMarkdownFiles().forEach((f) => {
    f.stat.mtime = f.path === "notes/today.md" ? now : yesterday;
  });
  const origCachedRead = vault.cachedRead.bind(vault);
  vault.cachedRead = async (f) => {
    readPaths.push(f.path);
    return origCachedRead(f);
  };
  const st = await writingStats({ vault }, { todayOnly: true });
  assert.equal(st.todayNotes, 1);
  assert.ok(st.todayWords > 0);
  assert.deepEqual(readPaths, ["notes/today.md"]);
});

test("taskModal: scanAllTasks skips 4-存档/ and configured privacyFolder", async () => {
  const { scanAllTasks } = require(path.join(rootDir, "src/modals/taskModal.ts"));
  const { vault } = makeMockVault({
    "notes/work.md": "- [ ] 公开任务",
    "4-存档/old.md": "- [ ] 归档旧任务",
    "vault/私密/diary.md": "- [ ] 私密任务"
  });
  const rows = await scanAllTasks({ vault }, { privacyFolder: "vault/私密" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].text, "公开任务");
});

test("attachmentService: saveAttachment stores by SHA-256 and reuses duplicate blobs cleanly", async () => {
  const { saveAttachment } = require(path.join(rootDir, "src/services/attachmentService.ts"));
  const { vault } = makeMockVault({});
  const app = { vault };
  const payload = new TextEncoder().encode("identical-attachment-bytes");
  const idx = { version: 1, entries: {} };
  const first = await saveAttachment(app, payload, { name: "paper.pdf", date: new Date("2026-12-01"), index: idx });
  assert.equal(first.reused, false);
  const second = await saveAttachment(app, payload, { name: "paper-copy.pdf", date: new Date("2026-12-01"), index: idx });
  assert.equal(second.reused, true);
  assert.equal(second.path, first.path);
});

test("settings: FEATURE_META covers all DEFAULT_SETTINGS.features flags without hardcoded v3 title", () => {
  const { DEFAULT_SETTINGS } = require(path.join(rootDir, "src/constants.ts"));
  const { FEATURE_META } = require(path.join(rootDir, "src/settings.ts"));
  const metaKeys = new Set(FEATURE_META.map((m) => m.key));
  for (const key of Object.keys(DEFAULT_SETTINGS.features)) {
    assert.ok(metaKeys.has(key), `FEATURE_META missing toggle metadata for feature '${key}'`);
  }
  const src = fs.readFileSync(path.join(rootDir, "src/settings.ts"), "utf8");
  assert.equal(src.includes("Obsidian Workbench v3.30"), false);
});

test("v4.7 feature wiring: 命令/视图/处理器/URI 的 feature 引用全部合法且有守卫", () => {
  const { DEFAULT_SETTINGS } = require(path.join(rootDir, "src/constants.ts"));
  const flags = new Set(Object.keys(DEFAULT_SETTINGS.features));
  const read = (rel) => fs.readFileSync(path.join(rootDir, rel), "utf8");

  // 1) commands.ts 里每条 feature: "x" 都必须存在于 DEFAULT_SETTINGS.features
  const commandsSrc = read("src/core/commands.ts");
  const cmdFeatures = [...commandsSrc.matchAll(/feature:\s*"([a-zA-Z]+)"/g)].map((m) => m[1]);
  assert.ok(cmdFeatures.length > 30, "commands.ts 里应有大量带 feature 的命令");
  for (const f of cmdFeatures) assert.ok(flags.has(f), `命令引用了不存在的 feature: ${f}`);

  // 2) 全部 isFeatureEnabled("x") 的 x 必须是合法 flag（防拼写漂移静默失效）
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".ts")) files.push(p);
    }
  };
  walk(path.join(rootDir, "src"));
  for (const fp of files) {
    const t = fs.readFileSync(fp, "utf8");
    for (const m of t.matchAll(/isFeatureEnabled\("([a-zA-Z]+)"\)/g)) {
      assert.ok(flags.has(m[1]), `${path.relative(rootDir, fp)} 调用了不存在的 feature: ${m[1]}`);
    }
    for (const m of t.matchAll(/_guardCommand\("([a-zA-Z]+)"/g)) {
      assert.ok(flags.has(m[1]), `${path.relative(rootDir, fp)} _guardCommand 引用了不存在的 feature: ${m[1]}`);
    }
  }

  // 3) 每个视图 render 都要有对应的 feature 守卫（关闭开关后不是空白旧画面）
  const guards = {
    "src/views/workbenchView.ts": "workbench",
    "src/views/quizView.ts": "quizEngine",
    "src/views/ragView.ts": "ragSearch",
    "src/views/academicView.ts": "academicTypeset",
    "src/views/feishuView.ts": "feishuSync",
    "src/views/gitView.ts": "gitPanel",
  };
  for (const [file, flag] of Object.entries(guards)) {
    const t = read(file);
    assert.ok(
      t.includes(`isFeatureEnabled("${flag}")`),
      `${file} 缺少 feature 守卫: ${flag}`
    );
  }

  // 4) URI 路由：每个 route 都在 routeFeatures 里有映射（除 fallback），且 feature 名合法
  const proc = read("src/core/processors.ts");
  const rfBlock = proc.match(/const routeFeatures: Record<string, string> = \{([\s\S]*?)\};/);
  assert.ok(rfBlock, "processors.ts 缺少 routeFeatures 守卫映射");
  const rfKeys = new Set([...rfBlock[1].matchAll(/:\s*"([a-zA-Z]+)"/g)].map((m) => m[1]));
  for (const f of rfKeys) assert.ok(flags.has(f), `routeFeatures 引用了不存在的 feature: ${f}`);
  const routesBlock = proc.match(/const routes: Record<string, \(\) => unknown> = \{([\s\S]*?)\n    \};/);
  assert.ok(routesBlock, "未找到 routes 定义");
  const routeKeys = [...routesBlock[1].matchAll(/^\s{6}([a-z]+):/gm)].map((m) => m[1]);
  assert.ok(routeKeys.length >= 10);
  const missing = routeKeys.filter((k) => !rfBlock[1].includes(`${k}:`));
  assert.deepEqual(missing, [], `URI 路由缺少 feature 守卫: ${missing.join(",")}`);

  // 5) preview-html 处理器也要受 codeRunner 开关约束
  assert.match(proc, /registerMarkdownCodeBlockProcessor\("preview-html",[\s\S]{0,120}isFeatureEnabled\("codeRunner"\)/);

  // 6) applyFeatureState 要刷新子功能弹窗（v4.8 子页面改弹窗后走 refreshLinkedSubViews）
  const mainSrc = read("src/main.ts");
  const afs = mainSrc.slice(mainSrc.indexOf("async applyFeatureState"));
  assert.ok(afs.includes("refreshLinkedSubViews"), "applyFeatureState 应刷新子功能弹窗");

  // 7) v4.8：学术出版 / 飞书协同 / 语义检索 / 题库闪卡 从 ItemView 子页面改 Modal 弹窗
  for (const [file, cls] of [
    ["src/views/quizView.ts", "QuizModal"],
    ["src/views/ragView.ts", "RagModal"],
    ["src/views/academicView.ts", "AcademicModal"],
    ["src/views/feishuView.ts", "FeishuModal"],
  ]) {
    const t = read(file);
    assert.ok(t.includes(`class ${cls} extends Modal`), `${file} 应导出 ${cls} extends Modal`);
    assert.ok(!t.includes("extends ItemView"), `${file} 不该再有 ItemView 子页面`);
    assert.ok(!t.includes("renderSubNav"), `${file} 不该再渲染 subNav`);
  }
  // 老工作区的旧视图类型有兼容占位（打开时自动弹新弹窗），不会「找不到视图」
  assert.ok(mainSrc.includes("legacyRedirect") && mainSrc.includes("LegacyRedirectView"), "旧视图类型应有兼容占位");
  // 入口统一走弹窗：activateXxxView 用 _openSubModal
  assert.ok(mainSrc.includes("_openSubModal") && mainSrc.includes("new QuizModal") && mainSrc.includes("new FeishuModal"), "activate* 应打开 Modal");
});

test("v4.7 CommandPalette covers every feature (except internal decision / gitAdvanced)", () => {
  const { DEFAULT_SETTINGS } = require(path.join(rootDir, "src/constants.ts"));
  const flags = Object.keys(DEFAULT_SETTINGS.features);
  const qm = fs.readFileSync(path.join(rootDir, "src/modals/quickModals.ts"), "utf8");
  const featured = new Set([...qm.matchAll(/add\("([a-zA-Z]+)",/g)].map((m) => m[1]));
  const internal = new Set(["decision", "gitAdvanced"]); // 无独立入口/从属 gitPanel
  const missing = flags.filter((f) => !internal.has(f) && !featured.has(f));
  assert.deepEqual(missing, [], `CommandPalette 漏掉了这些 feature 的入口: ${missing.join(", ")}`);
  // 每个条目调用的 plugin 方法要么存在，要么是已知的 (async) 方法名
  const mainSrc = fs.readFileSync(path.join(rootDir, "src/main.ts"), "utf8");
  const calls = [...qm.matchAll(/=> p\.([a-zA-Z]+)\(/g)].map((m) => m[1]);
  const declared = new Set([...mainSrc.matchAll(/^\s{2}(?:async\s+)?([a-zA-Z]+)\(/gm)].map((m) => m[1]));
  const unknown = [...new Set(calls)].filter((c) => !declared.has(c) && c !== "isFeatureEnabled");
  assert.deepEqual(unknown, [], `palette 调用了 main.ts 不存在的方法: ${unknown.join(", ")}`);
});

test("v4.8 renderStandaloneQuizHtml uses real QuizQuestion shape (stem/options/ansList/back)", () => {
  const { parseMarkdownQuiz, renderStandaloneQuizHtml } = require(path.join(rootDir, "src/services/quizEngine.ts"));
  const md = [
    "## GSE 编号对应什么？",
    "- [ ] A. 单个样本",
    "- [x] B. 一组样本的完整实验",
    "> 解析：Series 是完整实验",
    "",
    "## 多选：哪些是工具？",
    "- [x] A. STARsolo",
    "- [x] B. Cell Ranger",
    "- [ ] C. Scanpy",
    "",
    "## 闪卡：中心法则",
    "> 答案：DNA→RNA→蛋白质"
  ].join("\n");
  const parsed = parseMarkdownQuiz(md, "quiz");
  assert.equal(parsed.questions.length, 3);
  const html = renderStandaloneQuizHtml(parsed.questions, { title: "t", description: "d" });
  assert.match(html, /GSE 编号对应什么/);
  assert.match(html, /"key":"A"/);
  assert.match(html, /"answers":\["B"\]/);
  assert.match(html, /"answers":\["A","B"\]/);
  // 闪卡：背面内容成为可点选项
  assert.match(html, /DNA→RNA→蛋白质/);
  // 构建完成且包含 doc
  assert.match(html, /<!DOCTYPE html>/);
});
