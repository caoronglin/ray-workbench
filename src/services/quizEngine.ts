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
