"use strict";

import { Modal, Notice, normalizePath, setIcon, type TFile } from "obsidian";
import { formatDate, formatDuration, shuffleArray } from "../utils";
import { parseMarkdownQuiz, updateMasterySM2, getDueOrWrongQuestions, formatWrongCalloutMarkdown, renderStandaloneQuizHtml, type QuizQuestion } from "../services/quizEngine";

interface QuizSession {
  mode: "all" | "flashcard" | "wrong";
  queue: QuizQuestion[];
  idx: number;
  correct: number;
  locked: boolean;
  flipped: boolean;
  finished: boolean;
  lastRight?: boolean;
  seconds?: number;
  selected: Set<string>;
  wrongItems: QuizQuestion[];
  optOrder: string[];
  startedAt: number;
}

/**
 * 原生 SM-2 互动自测视图：直接读取 Vault 内的 Markdown 题库，成绩与掌握度持久化在插件 data.json。
 */
class QuizModal extends Modal {
  plugin: any;
  selectedFilePath: string;
  parsed: { meta: { title: string; desc: string }; questions: QuizQuestion[] } | null;
  selectedTag: string;
  session: QuizSession | null;
  _onKeyDown: (evt: KeyboardEvent) => void;

  constructor(app: import("obsidian").App, plugin: any) {
    super(app);
    this.plugin = plugin;
    this.selectedFilePath = "";
    this.parsed = null;
    this.selectedTag = "全部";
    this.session = null;
    this._onKeyDown = this._handleKeyDown.bind(this);
  }


  async onOpen(): Promise<void> {
    this.modalEl.addClass("owb-submodal");
    document.addEventListener("keydown", this._onKeyDown);
    await this.render();
  }

  async onClose(): Promise<void> {
    document.removeEventListener("keydown", this._onKeyDown);
    this.contentEl.empty();
  }

  listQuizCandidateFiles(): TFile[] {
    const folder = (this.plugin.settings.quizFolder || "").replace(/^\/+|\/+$/g, "");
    const cfgDir = (this.app.vault && this.app.vault.configDir) || ".obsidian";
    const files = this.app.vault.getMarkdownFiles().filter(
      (f) => !f.path.startsWith("4-存档/") && !f.path.startsWith(cfgDir + "/")
    );
    const scoped = folder ? files.filter((f) => f.path.startsWith(folder + "/")) : files;
    return scoped.length ? scoped : files;
  }

  async loadSelectedBank(filePath: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!file || (file as any).children) {
      this.parsed = null;
      return;
    }
    const tf = file as TFile;
    const text = await this.app.vault.cachedRead(tf);
    this.parsed = parseMarkdownQuiz(text, tf.basename);
  }

  async render(): Promise<void> {
    const root = this.contentEl;
    root.empty();
    root.addClass("owb-quiz-view");

    if (!this.plugin.isFeatureEnabled("quizEngine")) {
      root.createDiv({ cls: "owb-empty", text: "SM-2 知识自测模块已在设置中关闭。" });
      return;
    }

    const candidates = this.listQuizCandidateFiles();
    if (!this.selectedFilePath && candidates.length) {
      const preferred = candidates.find((f) => /quiz|自测|题库|flashcard|闪卡/i.test(f.path)) || candidates[0];
      this.selectedFilePath = preferred.path;
    }

    // 顶部题库选择栏
    const head = root.createDiv({ cls: "owb-quiz-head" });
    const quizHeadEl = head.createEl("h2", { cls: "owb-inline-icon" });
    setIcon(quizHeadEl, "flask-conical");
    quizHeadEl.createSpan({ text: "知识自测与 SM-2 错题复习" });

    const pickerRow = head.createDiv({ cls: "owb-quiz-picker" });
    const select = pickerRow.createEl("select", { cls: "owb-select" });
    for (const f of candidates) {
      const opt = select.createEl("option", { value: f.path, text: f.path });
      if (f.path === this.selectedFilePath) opt.selected = true;
    }
    select.addEventListener("change", async () => {
      this.selectedFilePath = select.value;
      this.session = null;
      this.selectedTag = "全部";
      await this.loadSelectedBank(this.selectedFilePath);
      this.renderStage(root);
    });

    const reloadBtn = pickerRow.createEl("button", { text: "重载题库" });
    reloadBtn.addEventListener("click", async () => {
      this.session = null;
      await this.loadSelectedBank(this.selectedFilePath);
      this.renderStage(root);
      new Notice("题库已重新加载");
    });

    if (this.selectedFilePath && !this.parsed) {
      await this.loadSelectedBank(this.selectedFilePath);
    }

    // 统计卡
    const store = this.plugin.settings.quizStore;
    const questions = (this.parsed && this.parsed.questions) || [];
    const dueCount = getDueOrWrongQuestions(questions, store).length;

    const statRow = root.createDiv({ cls: "owb-stat-row" });
    const addStat = (label: string, val: string) => {
      const s = statRow.createDiv({ cls: "owb-stat" });
      s.createDiv({ cls: "owb-stat-label", text: label });
      s.createDiv({ cls: "owb-stat-val", text: val });
    };
    addStat("累计答题", `${store.times} 次`);
    addStat("总正确率", store.totalQuestions ? `${Math.round((store.totalCorrect / store.totalQuestions) * 100)}%` : "-");
    addStat("待复习错题", `${dueCount} 题`);
    addStat("历史最高", store.best === null ? "-" : `${store.best} 分`);

    root.createDiv({ cls: "owb-quiz-stage" });
    this.renderStage(root);
  }

  renderStage(root: HTMLElement): void {
    const stage = root.querySelector(".owb-quiz-stage") as HTMLElement | null;
    if (!stage) return;
    stage.empty();

    if (!this.parsed || !this.parsed.questions.length) {
      stage.createDiv({
        cls: "owb-empty",
        text: "当前笔记未解析到题目。请使用 `## 题干` 与 `- [x] A. 正确选项` 格式编写 Markdown 题库。"
      });
      return;
    }

    if (!this.session) {
      this.renderIntro(stage);
    } else if (this.session.finished) {
      this.renderResult(stage);
    } else {
      this.renderQuestion(stage);
    }
  }

  renderIntro(stage: HTMLElement): void {
    const questions = this.parsed!.questions;
    const store = this.plugin.settings.quizStore;
    const allTags = ["全部", ...new Set(questions.flatMap((q) => q.tags))];
    const filtered = this.selectedTag === "全部" ? questions : questions.filter((q) => q.tags.includes(this.selectedTag));
    const dueList = getDueOrWrongQuestions(filtered, store);

    const card = stage.createDiv({ cls: "owb-card owb-quiz-center" });
    card.createEl("h3", { text: this.parsed!.meta.title });
    card.createEl("p", { cls: "owb-muted", text: this.parsed!.meta.desc });

    if (allTags.length > 1) {
      const tagBar = card.createDiv({ cls: "owb-tag-row" });
      for (const tag of allTags) {
        const chip = tagBar.createEl("button", {
          cls: `owb-chip ${this.selectedTag === tag ? "is-active" : ""}`,
          text: tag
        });
        chip.addEventListener("click", () => {
          this.selectedTag = tag;
          this.renderStage(this.contentEl);
        });
      }
    }

    const optsRow = card.createDiv({ cls: "owb-quiz-opts-row" });
    const mkToggle = (label: string, checked: boolean, onChange: (v: boolean) => void | Promise<void>) => {
      const lbl = optsRow.createEl("label", { cls: "owb-check-label" });
      const cb = lbl.createEl("input", { attr: { type: "checkbox" } });
      cb.checked = checked;
      cb.addEventListener("change", () => onChange(cb.checked));
      lbl.createSpan({ text: label });
    };
    mkToggle("题目乱序", this.plugin.settings.quizShuffleQuestions, async (v) => {
      this.plugin.settings.quizShuffleQuestions = v;
      await this.plugin.saveSettings();
    });
    mkToggle("选项乱序", this.plugin.settings.quizShuffleOptions, async (v) => {
      this.plugin.settings.quizShuffleOptions = v;
      await this.plugin.saveSettings();
    });

    const btns = card.createDiv({ cls: "owb-quiz-btn-row" });
    const startAll = btns.createEl("button", { cls: "mod-cta", text: `开始全部自测 (${filtered.length} 题)` });
    startAll.disabled = !filtered.length;
    startAll.addEventListener("click", () => this.startSession(filtered, "all"));

    const startFlash = btns.createEl("button", { cls: "owb-btn-icon" });
    setIcon(startFlash, "layers");
    startFlash.createSpan({ text: `闪卡翻面记忆 (${filtered.length} 张)` });
    startFlash.disabled = !filtered.length;
    startFlash.addEventListener("click", () => this.startSession(filtered, "flashcard"));

    const startDue = btns.createEl("button", { text: `仅练错题 / 到期复习 (${dueList.length} 题)` });
    startDue.disabled = !dueList.length;
    startDue.addEventListener("click", () => this.startSession(dueList, "wrong"));

    if (this.plugin.isFeatureEnabled("aiAssist")) {
      btns.createEl("button", { text: "✨ AI 从当前笔记出题" }).addEventListener("click", () =>
        this.plugin.openAIQuizModal()
      );
    }

    if (dueList.length) {
      const exportWrong = btns.createEl("button", { text: "导出错题复盘笔记" });
      exportWrong.addEventListener("click", () => this.exportWrongNote(dueList));
    }

    const exportHtmlBtn = btns.createEl("button", { cls: "owb-btn-icon" });
    setIcon(exportHtmlBtn, "file-code-2");
    exportHtmlBtn.createSpan({ text: "导出互动 HTML 题库" });
    exportHtmlBtn.disabled = !filtered.length;
    exportHtmlBtn.addEventListener("click", () => this.exportStandaloneHtml(filtered));
  }

  startSession(list: QuizQuestion[], mode: QuizSession["mode"]): void {
    const queue = this.plugin.settings.quizShuffleQuestions ? shuffleArray(list) : list.slice();
    this.session = {
      mode,
      queue,
      idx: 0,
      correct: 0,
      locked: false,
      flipped: false,
      finished: false,
      selected: new Set(),
      wrongItems: [],
      optOrder: [],
      startedAt: Date.now()
    };
    this.renderStage(this.contentEl);
  }

  renderQuestion(stage: HTMLElement): void {
    const sess = this.session!;
    const q = sess.queue[sess.idx];
    const total = sess.queue.length;
    if (sess.mode === "flashcard" || q.type === "flashcard") {
      this.renderFlashcard(stage, q, total);
      return;
    }
    const keys = Object.keys(q.options);
    if (!sess.optOrder.length) {
      sess.optOrder =
        this.plugin.settings.quizShuffleOptions && q.type !== "boolean" ? shuffleArray(keys) : keys;
    }

    const card = stage.createDiv({ cls: "owb-card" });
    const top = card.createDiv({ cls: "owb-quiz-qhead" });
    top.createSpan({ text: `第 ${sess.idx + 1} / ${total} 题` });
    const typeText = q.type === "multi" ? "多选" : q.type === "boolean" ? "判断" : "单选";
    top.createSpan({ cls: "owb-badge", text: typeText });

    const barTrack = card.createDiv({ cls: "owb-bar-track owb-quiz-progress" });
    const barFill = barTrack.createDiv({ cls: "owb-bar-fill" });
    barFill.style.width = `${Math.round(((sess.idx + (sess.locked ? 1 : 0)) / total) * 100)}%`;

    card.createEl("p", { cls: "owb-quiz-stem", text: q.stem });

    const optList = card.createDiv({ cls: "owb-quiz-options" });
    const dispMap: Record<string, string> = {};
    sess.optOrder.forEach((orig, i) => {
      const disp = String.fromCharCode(65 + i);
      dispMap[orig] = disp;
      const btn = optList.createEl("button", { cls: "owb-quiz-opt" });
      btn.createSpan({ cls: "owb-opt-key", text: disp });
      btn.createSpan({ text: q.options[orig] });

      if (sess.locked) {
        btn.addClass("is-locked");
        if (q.ansList.includes(orig)) btn.addClass("is-correct");
        else if (sess.selected.has(orig)) btn.addClass("is-wrong");
      } else if (sess.selected.has(orig)) {
        btn.addClass("is-selected");
      }

      btn.addEventListener("click", () => this.selectOption(orig));
    });

    if (q.type === "multi" && !sess.locked) {
      const submitRow = card.createDiv({ cls: "owb-modal-actions" });
      const submitBtn = submitRow.createEl("button", { cls: "mod-cta", text: "提交多选答案 (Enter)" });
      submitBtn.disabled = sess.selected.size === 0;
      submitBtn.addEventListener("click", () => this.finalizeCurrentQuestion());
    }

    if (sess.locked) {
      const right = sess.lastRight;
      const ansText = q.ansList.map((k) => dispMap[k] || k.toUpperCase()).join("、");
      const alert = card.createDiv({ cls: `owb-alert ${right ? "is-ok" : "is-err"}` });
      alert.createEl("strong", { text: right ? "✓ 回答正确" : `✕ 正确答案：${ansText}` });
      if (q.explain) {
        alert.createDiv({ text: q.explain });
      }
      const nextRow = card.createDiv({ cls: "owb-modal-actions" });
      const isLast = sess.idx === total - 1;
      const nextBtn = nextRow.createEl("button", {
        cls: "mod-cta",
        text: isLast ? "查看成绩 (Enter)" : "下一题 (Enter)"
      });
      nextBtn.addEventListener("click", () => this.nextQuestion());
    }
  }

  renderFlashcard(stage: HTMLElement, q: QuizQuestion, total: number): void {
    const sess = this.session!;
    const card = stage.createDiv({ cls: "owb-card owb-flashcard" });
    const top = card.createDiv({ cls: "owb-quiz-qhead" });
    top.createSpan({ text: `第 ${sess.idx + 1} / ${total} 张闪卡` });
    top.createSpan({ cls: "owb-badge", text: "闪卡记忆" });

    const barTrack = card.createDiv({ cls: "owb-bar-track owb-quiz-progress" });
    const barFill = barTrack.createDiv({ cls: "owb-bar-fill" });
    barFill.style.width = `${Math.round(((sess.idx + (sess.flipped ? 1 : 0)) / total) * 100)}%`;

    const front = card.createDiv({ cls: "owb-fc-front" });
    front.createEl("p", { cls: "owb-quiz-stem", text: q.stem });
    if (q.tags && q.tags.length) {
      front.createDiv({ cls: "owb-muted", text: q.tags.map((t) => "#" + t).join(" ") });
    }

    if (!sess.flipped) {
      const act = card.createDiv({ cls: "owb-modal-actions" });
      act.createEl("button", { cls: "mod-cta", text: "翻转查看答案 (Space)" }).addEventListener("click", () => {
        sess.flipped = true;
        this.renderStage(this.contentEl);
      });
    } else {
      const back = card.createDiv({ cls: "owb-fc-back" });
      back.createEl("strong", { text: "背面答案：" });
      back.createEl("pre", { cls: "owb-fc-answer", text: q.back || "(无背面答案)" });
      if (q.explain) back.createDiv({ cls: "owb-muted", text: "解析：" + q.explain });

      const rateRow = card.createDiv({ cls: "owb-quiz-btn-row owb-fc-rates" });
      const grades = [
        { g: 0, label: "1 忘记", cls: "owb-rate-again" },
        { g: 1, label: "2 模糊", cls: "owb-rate-hard" },
        { g: 2, label: "3 记得", cls: "mod-cta" },
        { g: 3, label: "4 轻松", cls: "owb-rate-easy" }
      ];
      for (const item of grades) {
        rateRow.createEl("button", { cls: item.cls, text: item.label }).addEventListener("click", () =>
          this.rateFlashcard(item.g)
        );
      }
    }
  }

  async rateFlashcard(grade: number): Promise<void> {
    if (!this.session) return;
    const q = this.session.queue[this.session.idx];
    const right = grade >= 2;
    if (right) this.session.correct += 1;
    else this.session.wrongItems.push(q);
    updateMasterySM2(this.plugin.settings.quizStore, q.id, grade);
    await this.plugin.saveSettings();
    this.session.flipped = false;
    await this.nextQuestion();
  }

  selectOption(origKey: string): void {
    if (!this.session || this.session.locked || this.session.finished) return;
    const q = this.session.queue[this.session.idx];
    if (q.type === "multi") {
      if (this.session.selected.has(origKey)) this.session.selected.delete(origKey);
      else this.session.selected.add(origKey);
      this.renderStage(this.contentEl);
      return;
    }
    this.session.selected = new Set([origKey]);
    this.finalizeCurrentQuestion();
  }

  async finalizeCurrentQuestion() {
    if (!this.session || this.session.locked) return;
    const q = this.session.queue[this.session.idx];
    const picked = [...this.session.selected].sort();
    const right = picked.length === q.ansList.length && picked.every((v, i) => v === q.ansList[i]);
    this.session.locked = true;
    this.session.lastRight = right;
    if (right) this.session.correct += 1;
    else this.session.wrongItems.push(q);

    updateMasterySM2(this.plugin.settings.quizStore, q.id, right);
    await this.plugin.saveSettings();
    this.renderStage(this.contentEl);
  }

  async nextQuestion() {
    if (!this.session) return;
    if (this.session.idx < this.session.queue.length - 1) {
      this.session.idx += 1;
      this.session.locked = false;
      this.session.selected = new Set();
      this.session.optOrder = [];
      this.renderStage(this.contentEl);
      return;
    }

    const total = this.session.queue.length;
    const seconds = Math.max(1, Math.round((Date.now() - this.session.startedAt) / 1000));
    const store = this.plugin.settings.quizStore;
    store.times += 1;
    store.totalScore += this.session.correct;
    store.totalCorrect += this.session.correct;
    store.totalQuestions += total;
    store.best = store.best === null ? this.session.correct : Math.max(store.best, this.session.correct);
    store.history.unshift({
      at: Date.now(),
      score: this.session.correct,
      total,
      seconds,
      mode: this.session.mode
    });
    store.history = store.history.slice(0, 30);
    await this.plugin.saveSettings();

    this.session.finished = true;
    this.session.seconds = seconds;
    await this.render();
  }

  renderResult(stage: HTMLElement): void {
    const sess = this.session!;
    const total = sess.queue.length;
    const pct = Math.round((sess.correct / total) * 100);
    const card = stage.createDiv({ cls: "owb-card owb-quiz-center" });
    card.createDiv({ cls: "owb-quiz-score", text: `${sess.correct} / ${total}` });
    card.createEl("p", {
      cls: "owb-muted",
      text: `正确率 ${pct}% · 用时 ${formatDuration(sess.seconds || 1)}`
    });

    const btns = card.createDiv({ cls: "owb-quiz-btn-row" });
    const again = btns.createEl("button", { cls: "mod-cta", text: "再答一次" });
    again.addEventListener("click", () => this.startSession(sess.queue, sess.mode));

    if (sess.wrongItems.length) {
      const retryW = btns.createEl("button", { text: `重练本次 ${sess.wrongItems.length} 道错题` });
      retryW.addEventListener("click", () => this.startSession(sess.wrongItems, "wrong"));

      const exportW = btns.createEl("button", { text: "写入错题复盘笔记" });
      exportW.addEventListener("click", () => this.exportWrongNote(sess.wrongItems));
    }

    const back = btns.createEl("button", { text: "返回题库首页" });
    back.addEventListener("click", () => {
      this.session = null;
      this.render();
    });
  }

  async exportWrongNote(wrongQuestions: QuizQuestion[]): Promise<void> {
    const targetPath = normalizePath(this.plugin.settings.quizWrongExportPath || "notes/错题复盘.md");
    const callout = formatWrongCalloutMarkdown(
      this.parsed!.meta.title,
      wrongQuestions,
      formatDate(new Date(), "YYYY-MM-DD")
    );
    const existing = this.app.vault.getAbstractFileByPath(targetPath);
    if (!existing || (existing as any).children) {
      const dir = targetPath.includes("/") ? targetPath.slice(0, targetPath.lastIndexOf("/")) : "";
      if (dir && !this.app.vault.getAbstractFileByPath(dir)) {
        await this.app.vault.createFolder(dir);
      }
      await this.app.vault.create(targetPath, `---\ntags: [quiz/review]\n---\n\n${callout}`);
    } else {
      await this.app.vault.process(existing as TFile, (c) => `${c.trimEnd()}\n\n${callout}`);
    }
    new Notice(`已写入 ${wrongQuestions.length} 道错题到 ${targetPath}`);
  }

  async exportStandaloneHtml(questions: QuizQuestion[]): Promise<void> {
    if (!questions.length) {
      new Notice("当前没有可导出的题目");
      return;
    }
    const meta = this.parsed?.meta || { title: "知识自测", desc: "离线单文件互动题库" };
    const safeName = String(meta.title || "quiz").replace(/[\\/:*?"<>|]/g, "-").trim() || "quiz";
    const baseDir = normalizePath(this.plugin.settings.quizExportFolder || "exports/quiz");
    const targetPath = normalizePath(`${baseDir}/${safeName}.html`);
    const html = renderStandaloneQuizHtml(questions, {
      title: meta.title,
      description: meta.desc
    });
    if (baseDir && !this.app.vault.getAbstractFileByPath(baseDir)) {
      const parts = baseDir.split("/");
      let acc = "";
      for (const part of parts) {
        acc = acc ? `${acc}/${part}` : part;
        if (!this.app.vault.getAbstractFileByPath(acc)) {
          await this.app.vault.createFolder(acc);
        }
      }
    }
    const existing = this.app.vault.getAbstractFileByPath(targetPath);
    if (existing && !(existing as any).children) {
      await this.app.vault.modify(existing as TFile, html);
    } else {
      await this.app.vault.create(targetPath, html);
    }
    new Notice(`已导出离线互动 HTML（${questions.length} 题）：${targetPath}`);
  }

  _handleKeyDown(evt: KeyboardEvent): void {
    if (!this.modalEl?.isConnected || !this.session || this.session.finished) return;
    const tag = (evt.target as HTMLElement | null)?.tagName;
    if (tag && ["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
    const q = this.session.queue[this.session.idx];
    if (this.session.mode === "flashcard" || q.type === "flashcard") {
      if (!this.session.flipped && (evt.key === " " || evt.code === "Space" || evt.key === "Enter")) {
        evt.preventDefault();
        this.session.flipped = true;
        this.renderStage(this.contentEl);
      } else if (this.session.flipped && evt.key >= "1" && evt.key <= "4") {
        evt.preventDefault();
        this.rateFlashcard(Number(evt.key) - 1);
      }
      return;
    }
    if (!this.session.locked) {
      let idx = -1;
      if (evt.key >= "1" && evt.key <= "9") idx = Number(evt.key) - 1;
      else if (/^[a-z]$/i.test(evt.key)) idx = evt.key.toLowerCase().charCodeAt(0) - 97;
      if (idx >= 0 && idx < this.session.optOrder.length) {
        evt.preventDefault();
        this.selectOption(this.session.optOrder[idx]);
      } else if (evt.key === "Enter" && q.type === "multi" && this.session.selected.size > 0) {
        evt.preventDefault();
        this.finalizeCurrentQuestion();
      }
    } else if (evt.key === "Enter") {
      evt.preventDefault();
      this.nextQuestion();
    }
  }
}

export {
  QuizModal
};
