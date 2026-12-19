"use strict";

const crypto = require("crypto") as typeof import("crypto");

export interface QuizQuestion {
  id: string;
  type: "single" | "multi" | "boolean" | "flashcard";
  stem: string;
  options: Record<string, string>;
  ansList: string[];
  back: string;
  explain: string;
  tags: string[];
}

export interface MasteryEntry {
  seen: number;
  wrong: number;
  streak: number;
  ease: number;
  intervalDays: number;
  dueAt: number;
}

export interface QuizStore {
  mastery?: Record<string, MasteryEntry>;
  [key: string]: unknown;
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const QUESTION_SPLIT_RE = /^##\s+/m;
const OPTION_RE = /^-\s*\[([ xX])\]\s*([A-Za-z])[\.\)、\s]+(.+)$/;
const META_LINE_RE = /^>\s*(解析|标签|题型|Explain|Tags|Type|答案|Answer)\s*[：:]\s*(.+)$/i;

function stableQuestionId(stem: string, optionsOrBack: string | Record<string, string>): string {
  const payload =
    typeof optionsOrBack === "string"
      ? optionsOrBack
      : Object.keys(optionsOrBack)
          .sort()
          .map((k) => `${k}:${optionsOrBack[k]}`)
          .join("|");
  const sig = `${stem}|${payload}`;
  return crypto.createHash("sha1").update(sig, "utf8").digest("hex").slice(0, 10);
}

/**
 * 解析 Obsidian Markdown 题库与闪卡笔记，返回 { meta, questions }。
 * 支持：
 *   1. 单选 / 多选 / 判断（## 题干 + - [x] A. ...）
 *   2. 问答闪卡（## 问题 + 正文/引用作为背面答案，或行内 `问题 :: 答案`）
 */
function parseMarkdownQuiz(mdText: string, fallbackTitle = "知识自测"): { meta: { title: string; desc: string }; questions: QuizQuestion[] } {
  const meta = {
    title: fallbackTitle,
    desc: "原生 SM-2 间隔重复自测与闪卡引擎"
  };

  let body = mdText || "";
  const fm = body.match(FRONTMATTER_RE);
  if (fm) {
    for (const rawLine of fm[1].split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#") || !line.includes(":")) continue;
      const idx = line.indexOf(":");
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim().replace(/^['"]|['"]$/g, "");
      if (k === "title" && v) meta.title = v;
      if ((k === "desc" || k === "description") && v) meta.desc = v;
    }
    body = body.slice(fm[0].length);
  }

  const blocks = body.split(QUESTION_SPLIT_RE);
  const questions: QuizQuestion[] = [];

  for (let i = 1; i < blocks.length; i++) {
    const lines = blocks[i].trim().split(/\r?\n/);
    if (!lines.length) continue;
    const stem = lines[0].trim();
    const options: Record<string, string> = {};
    const answers: string[] = [];
    const explainParts: string[] = [];
    const backLines: string[] = [];
    const tags: string[] = [];
    let explicitType: string | null = null;

    for (let j = 1; j < lines.length; j++) {
      const raw = lines[j];
      const s = raw.trim();
      if (!s) continue;
      const om = s.match(OPTION_RE);
      if (om) {
        const key = om[2].toLowerCase();
        options[key] = om[3].trim();
        if (om[1].toLowerCase() === "x") answers.push(key);
        continue;
      }
      const mm = s.match(META_LINE_RE);
      if (mm) {
        const field = mm[1].toLowerCase();
        const val = mm[2].trim();
        if (field === "解析" || field === "explain") {
          explainParts.push(val);
        } else if (field === "答案" || field === "answer") {
          backLines.push(val);
        } else if (field === "标签" || field === "tags") {
          for (const t of val.split(/[,，\s]+/)) {
            if (t.trim()) tags.push(t.trim());
          }
        } else if (field === "题型" || field === "type") {
          explicitType = val.toLowerCase();
        }
        continue;
      }
      backLines.push(raw);
    }

    const optKeys = Object.keys(options);
    if (optKeys.length && answers.length) {
      let type: QuizQuestion["type"] = "single";
      if (explicitType === "single" || explicitType === "multi" || explicitType === "boolean") {
        type = explicitType;
      } else if (answers.length > 1) {
        type = "multi";
      } else if (optKeys.length === 2 && optKeys.includes("a") && optKeys.includes("b")) {
        type = "boolean";
      }

      questions.push({
        id: stableQuestionId(stem, options),
        type,
        stem,
        options,
        ansList: answers.slice().sort(),
        back: answers.map((k) => `${k.toUpperCase()}. ${options[k] || ""}`).join("；"),
        explain: explainParts.join(" "),
        tags
      });
    } else if (backLines.length && explicitType !== "none") {
      // 问答闪卡模式：没有选项但有正文或 > 答案：
      const back = backLines.join("\n").trim();
      if (back) {
        questions.push({
          id: stableQuestionId(stem, back),
          type: "flashcard",
          stem,
          options: {},
          ansList: [],
          back,
          explain: explainParts.join(" "),
          tags
        });
      }
    }
  }

  // 解析行内 `问题 :: 答案` 闪卡（仅当整篇没有 ## 题目块，或作为补充）
  if (!questions.length) {
    for (const rawLine of body.split(/\r?\n/)) {
      const m = rawLine.match(/^([^:\n]{2,}?)\s*::\s*(.+)$/);
      if (!m) continue;
      const stem = m[1].trim();
      const back = m[2].trim();
      if (!stem || !back || stem.startsWith("```")) continue;
      questions.push({
        id: stableQuestionId(stem, back),
        type: "flashcard",
        stem,
        options: {},
        ansList: [],
        back,
        explain: "",
        tags: ["闪卡"]
      });
    }
  }

  return { meta, questions };
}

/**
 * SM-2 间隔重复状态更新（纯函数）：
 * grade 支持：
 *   - boolean: true(记得) / false(忘记)
 *   - number:  0(忘记 Again) | 1(模糊 Hard) | 2(记得 Good) | 3(轻松 Easy)
 */
function updateMasterySM2(store: QuizStore, questionId: string, gradeOrCorrect: boolean | number, nowMs = Date.now()): MasteryEntry {
  if (!store.mastery) store.mastery = {};
  const prev = store.mastery[questionId] || {
    seen: 0,
    wrong: 0,
    streak: 0,
    ease: 2.5,
    intervalDays: 0,
    dueAt: 0
  };
  const grade =
    typeof gradeOrCorrect === "boolean"
      ? gradeOrCorrect
        ? 2
        : 0
      : Math.max(0, Math.min(3, Number(gradeOrCorrect)));

  const next = { ...prev, seen: prev.seen + 1 };
  if (grade === 0) {
    next.wrong += 1;
    next.streak = 0;
    next.intervalDays = 0;
    next.ease = Math.max(1.3, Number((next.ease - 0.2).toFixed(2)));
    next.dueAt = nowMs;
  } else if (grade === 1) {
    // 模糊 Hard：保持较低步长，微降 ease
    next.streak = Math.max(1, next.streak);
    next.intervalDays = Math.max(1, Math.round((next.intervalDays || 1) * 1.2));
    next.ease = Math.max(1.3, Number((next.ease - 0.05).toFixed(2)));
    next.dueAt = nowMs + next.intervalDays * 86400000;
  } else if (grade === 2) {
    // 记得 Good
    next.streak += 1;
    if (next.streak === 1) next.intervalDays = 1;
    else if (next.streak === 2) next.intervalDays = 3;
    else next.intervalDays = Math.max(1, Math.round(next.intervalDays * next.ease));
    next.ease = Math.min(3.0, Number((next.ease + 0.1).toFixed(2)));
    next.dueAt = nowMs + next.intervalDays * 86400000;
  } else {
    // 轻松 Easy
    next.streak += 1;
    if (next.streak === 1) next.intervalDays = 3;
    else if (next.streak === 2) next.intervalDays = 6;
    else next.intervalDays = Math.max(2, Math.round(next.intervalDays * next.ease * 1.3));
    next.ease = Math.min(3.2, Number((next.ease + 0.15).toFixed(2)));
    next.dueAt = nowMs + next.intervalDays * 86400000;
  }
  store.mastery[questionId] = next;
  return next;
}

function getDueOrWrongQuestions(questions: QuizQuestion[], store: QuizStore | null | undefined, nowMs = Date.now()): QuizQuestion[] {
  const mastery = (store && store.mastery) || {};
  return questions
    .filter((q) => {
      const m = mastery[q.id];
      return m && (m.streak === 0 || m.dueAt <= nowMs);
    })
    .sort((a, b) => {
      const ma = mastery[a.id] || { wrong: 0, dueAt: 0 };
      const mb = mastery[b.id] || { wrong: 0, dueAt: 0 };
      return mb.wrong - ma.wrong || ma.dueAt - mb.dueAt;
    });
}

function formatWrongCalloutMarkdown(title: string, wrongQuestions: QuizQuestion[], dateStr: string): string {
  const lines = [`> [!warning] ${title} · 错题复盘（${dateStr}）`];
  wrongQuestions.forEach((q, idx) => {
    const ansText =
      q.type === "flashcard"
        ? q.back
        : q.ansList.map((k) => `${k.toUpperCase()}. ${q.options[k] || ""}`).join("；");
    lines.push(`> ${idx + 1}. **${q.stem}**`);
    lines.push(`>    - 正确答案：${ansText}`);
    if (q.explain) lines.push(`>    - 解析：${q.explain}`);
  });
  return lines.join("\n") + "\n";
}

export {
  parseMarkdownQuiz,
  updateMasterySM2,
  getDueOrWrongQuestions,
  formatWrongCalloutMarkdown
};

function escapeHtmlAttr(v: string): string {
  return String(v || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function safeJsonForScript(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

/**
 * 将题库导出为零依赖、离线可用、支持亮/暗切换与 localStorage 持久化的互动 HTML 页面
 * （视觉令牌与交互模型整合自 obsidian-workbench-setup/output/quiz-template.html）。
 */
export function renderStandaloneQuizHtml(
  questions: QuizQuestion[],
  opts: { title?: string; description?: string } = {}
): string {
  const title = escapeHtmlAttr(opts.title || "知识自测 · Quiz");
  const desc = escapeHtmlAttr(opts.description || "零依赖单文件互动题库（记录保存于 localStorage，离线可用）");
  // 真实 QuizQuestion 形状：stem / options: Record<key, text> / ansList / back
  const normalized = questions.map((q, idx) => {
    const entries = Object.entries(q.options || {}).sort((a, b) => a[0].localeCompare(b[0]));
    const answers = (q.ansList || []).map((k) => String(k).toUpperCase());
    const isCard = q.type === "flashcard" || entries.length === 0;
    const options = entries.map(([k, text]) => ({ key: k.toUpperCase(), text: String(text) }));
    if (isCard) {
      // 闪卡没有选项：把背面内容当作唯一「选项」，点一下即显示答案
      options.push({ key: "A", text: q.back || "(无背面内容)" });
    }
    return {
      id: q.id || `q-${idx + 1}`,
      type: q.type,
      question: q.stem || "",
      options,
      answer: isCard ? "A" : answers[0] || "A",
      answers: isCard ? ["A"] : answers,
      explain: q.explain || ""
    };
  });
  const payload = safeJsonForScript(normalized);
  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="auto">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
:root{--primary:#1677ff;--success:#52c41a;--error:#ff4d4f;--text:rgba(0,0,0,.88);--text-2:rgba(0,0,0,.65);--border:#d9d9d9;--bg:#f5f5f5;--card:#fff;--radius:8px}
@media (prefers-color-scheme:dark){:root[data-theme="auto"]{--primary:#1668dc;--text:rgba(255,255,255,.88);--text-2:rgba(255,255,255,.65);--border:#424242;--bg:#141414;--card:#1f1f1f}}
:root[data-theme="dark"]{--primary:#1668dc;--text:rgba(255,255,255,.88);--text-2:rgba(255,255,255,.65);--border:#424242;--bg:#141414;--card:#1f1f1f}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;line-height:1.55}
.wrap{max-width:860px;margin:0 auto;padding:20px}
.head{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:16px}
.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:16px}
@media(max-width:640px){.stats{grid-template-columns:repeat(2,1fr)}}
.card{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);padding:16px;margin-bottom:12px}
.stat-v{font-size:22px;font-weight:600;margin-top:4px}.muted{color:var(--text-2);font-size:13px}
.opt{display:block;width:100%;text-align:left;padding:10px 12px;margin:6px 0;border:1px solid var(--border);border-radius:6px;background:var(--card);color:var(--text);cursor:pointer}
.opt.ok{border-color:var(--success)}.opt.bad{border-color:var(--error)}
.btn{padding:6px 14px;border:1px solid var(--border);border-radius:6px;background:var(--card);color:var(--text);cursor:pointer}
.btn-p{background:var(--primary);border-color:var(--primary);color:#fff}
</style>
</head>
<body>
<div class="wrap">
  <div class="head">
    <div><h2 style="margin:0">${title}</h2><div class="muted">${desc}</div></div>
    <button class="btn" id="themeBtn" type="button">切换亮/暗</button>
  </div>
  <div class="stats">
    <div class="card"><div class="muted">累计次数</div><div class="stat-v" id="sAttempts">0</div></div>
    <div class="card"><div class="muted">历史最高</div><div class="stat-v" id="sBest">0%</div></div>
    <div class="card"><div class="muted">平均得分</div><div class="stat-v" id="sAvg">0%</div></div>
    <div class="card"><div class="muted">题量</div><div class="stat-v" id="sCount">0</div></div>
  </div>
  <div class="card" id="quizBox"></div>
</div>
<script>
const QUESTIONS = ${payload};
const KEY = "owb_quiz_hist_" + location.pathname;
const loadHist = () => { try { return JSON.parse(localStorage.getItem(KEY) || "[]"); } catch { return []; } };
const saveHist = (h) => localStorage.setItem(KEY, JSON.stringify(h.slice(-20)));
function renderStats(){
  const h = loadHist();
  document.getElementById("sAttempts").textContent = String(h.length);
  document.getElementById("sCount").textContent = String(QUESTIONS.length);
  const best = h.length ? Math.max(...h.map(x => x.pct)) : 0;
  const avg = h.length ? Math.round(h.reduce((a,b) => a + b.pct, 0) / h.length) : 0;
  document.getElementById("sBest").textContent = best + "%";
  document.getElementById("sAvg").textContent = avg + "%";
}
let idx = 0, right = 0, answered = false;
function renderQ(){
  const box = document.getElementById("quizBox");
  if (!QUESTIONS.length) { box.textContent = "暂无题目"; return; }
  if (idx >= QUESTIONS.length) {
    const pct = Math.round((right / QUESTIONS.length) * 100);
    const h = loadHist(); h.push({ at: Date.now(), pct, right, total: QUESTIONS.length }); saveHist(h); renderStats();
    box.replaceChildren();
    const h3 = document.createElement("h3"); h3.textContent = "已完成：" + right + " / " + QUESTIONS.length + "（" + pct + "%）";
    const btn = document.createElement("button"); btn.className = "btn btn-p"; btn.textContent = "重新作答";
    btn.onclick = () => { idx = 0; right = 0; answered = false; renderQ(); };
    box.append(h3, btn); return;
  }
  const q = QUESTIONS[idx]; answered = false; box.replaceChildren();
  const meta = document.createElement("div"); meta.className = "muted"; meta.textContent = "第 " + (idx + 1) + " / " + QUESTIONS.length + " 题";
  const p = document.createElement("p"); p.style.fontWeight = "600"; p.textContent = q.question;
  const fb = document.createElement("div"); fb.className = "muted"; fb.style.marginTop = "8px";
  box.append(meta, p);
  q.options.forEach(o => {
    const b = document.createElement("button"); b.className = "opt"; b.textContent = o.key + ". " + o.text;
    b.onclick = () => {
      if (answered) return; answered = true;
      const ansList = Array.isArray(q.answers) && q.answers.length ? q.answers : [q.answer];
      const ok = ansList.includes(o.key);
      if (ok) { b.classList.add("ok"); right++; fb.textContent = "回答正确！" + (q.explain ? " " + q.explain : ""); }
      else { b.classList.add("bad"); fb.textContent = "正确答案：" + ansList.join(" / ") + (q.explain ? " · " + q.explain : ""); }
      const next = document.createElement("button"); next.className = "btn btn-p"; next.style.marginTop = "10px";
      next.textContent = idx + 1 >= QUESTIONS.length ? "查看结果" : "下一题";
      next.onclick = () => { idx++; renderQ(); };
      box.append(next);
    };
    box.append(b);
  });
  box.append(fb);
}
document.getElementById("themeBtn").onclick = () => {
  const cur = document.documentElement.getAttribute("data-theme");
  document.documentElement.setAttribute("data-theme", cur === "dark" ? "light" : "dark");
};
renderStats(); renderQ();
</script>
</body>
</html>`;
}
