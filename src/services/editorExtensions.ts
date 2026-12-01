"use strict";

import {
  AbstractInputSuggest,
  EditorSuggest,
  TFolder,
  type TAbstractFile,
  type App,
  type Editor,
  type EditorPosition,
  type EditorSuggestContext,
  type EditorSuggestTriggerInfo,
  type TFile
} from "obsidian";

/** 延迟加载 academicService，避免在插件冷启动注册编辑器扩展时提前载入 600+ 行排版引擎 */
function getValidateFormulas(): ((content: string) => Array<{ line: number; message: string }>) | null {
  try {
    const mod = require("./academicService");
    return typeof mod.validateFormulasAndEnvs === "function" ? mod.validateFormulasAndEnvs : null;
  } catch {
    return null;
  }
}

/**
 * CodeMirror 6 实时公式报错高亮扩展（基于 Obsidian 运行时内置 @codemirror/view 与 @codemirror/state）。
 * 若在非完整桌面环境下缺少 CM6 模块，则安全返回空扩展数组，不影响插件加载。
 */
export function createMathDiagnosticExtension(isEnabled: () => boolean): unknown[] {
  try {
    const cmView = require("@codemirror/view");
    const cmState = require("@codemirror/state");
    const { ViewPlugin, Decoration } = cmView;
    const { RangeSetBuilder } = cmState;

    const buildDecorations = (view: any) => {
      const builder = new RangeSetBuilder();
      if (!isEnabled()) return builder.finish();
      const validate = getValidateFormulas();
      if (!validate) return builder.finish();
      const docText = view.state.doc.toString();
      const issues = validate(docText);
      if (!issues.length) return builder.finish();

      // 按行号去重并按文档偏移排序
      const byLine = new Map<number, string[]>();
      for (const is of issues) {
        if (!byLine.has(is.line)) byLine.set(is.line, []);
        byLine.get(is.line)!.push(is.message);
      }
      const sortedLines = [...byLine.keys()].sort((a, b) => a - b);
      for (const lineNo of sortedLines) {
        if (lineNo < 1 || lineNo > view.state.doc.lines) continue;
        const lineObj = view.state.doc.line(lineNo);
        if (lineObj.from >= lineObj.to) continue;
        const msg = byLine.get(lineNo)!.join("；");
        builder.add(
          lineObj.from,
          lineObj.to,
          Decoration.mark({
            class: "owb-math-error",
            attributes: { title: `⚠️ ${msg}` }
          })
        );
      }
      return builder.finish();
    };

    const plugin = ViewPlugin.fromClass(
      class {
        decorations: any;
        constructor(view: any) {
          this.decorations = buildDecorations(view);
        }
        update(update: any) {
          if (update.docChanged || update.viewportChanged) {
            this.decorations = buildDecorations(update.view);
          }
        }
      },
      { decorations: (v: any) => v.decorations }
    );

    return [plugin];
  } catch {
    return [];
  }
}

export interface BibEntry {
  key: string;
  title: string;
  author: string;
  year: string;
  sourcePath: string;
}

/** 从 .bib 文本解析条目（纯函数，便于测试） */
export function parseBibEntries(bibText: string, sourcePath = "refs.bib"): BibEntry[] {
  const entries: BibEntry[] = [];
  const raw = String(bibText || "");
  const entryRe = /@(\w+)\s*\{\s*([^,\s]+)\s*,([\s\S]*?)(?=\n@|\s*$)/g;
  for (const m of raw.matchAll(entryRe)) {
    const key = m[2].trim();
    const body = m[3] || "";
    const pick = (field: string): string => {
      const fm = body.match(new RegExp(`${field}\\s*=\\s*(?:\\{([^}]*)\\}|"([^"]*)")`, "i"));
      return fm ? (fm[1] || fm[2] || "").replace(/\s+/g, " ").trim() : "";
    };
    entries.push({
      key,
      title: pick("title"),
      author: pick("author"),
      year: pick("year"),
      sourcePath
    });
  }
  return entries;
}

/**
 * BibTeX @citekey 自动补全器（EditorSuggest）：
 * 在编辑器中输入 `@` 触发，自动扫描当前目录及全库 `.bib` 文件并提供候选列表。
 */
export class CiteKeySuggest extends EditorSuggest<BibEntry> {
  isEnabled: () => boolean;

  constructor(app: App, isEnabled: () => boolean) {
    super(app);
    this.isEnabled = isEnabled;
  }

  onTrigger(cursor: EditorPosition, editor: Editor): EditorSuggestTriggerInfo | null {
    if (!this.isEnabled()) return null;
    const line = editor.getLine(cursor.line).slice(0, cursor.ch);
    const m = line.match(/(?:^|\s)@([a-zA-Z0-9_:-]*)$/);
    if (!m) return null;
    return {
      start: { line: cursor.line, ch: cursor.ch - m[1].length - 1 },
      end: cursor,
      query: m[1]
    };
  }

  async getSuggestions(context: EditorSuggestContext): Promise<BibEntry[]> {
    const q = context.query.toLowerCase();
    const bibFiles = this.app.vault.getFiles().filter((f) => f.extension === "bib");
    const activeDir = context.file && context.file.parent ? context.file.parent.path : "";

    // 优先同目录的 .bib 文件
    bibFiles.sort((a, b) => {
      const aSame = activeDir && a.path.startsWith(activeDir + "/") ? 0 : 1;
      const bSame = activeDir && b.path.startsWith(activeDir + "/") ? 0 : 1;
      return aSame - bSame;
    });

    const allEntries: BibEntry[] = [];
    const seen = new Set<string>();
    for (const bf of bibFiles.slice(0, 10)) {
      try {
        const txt = await this.app.vault.cachedRead(bf as TFile);
        for (const e of parseBibEntries(txt, bf.path)) {
          if (seen.has(e.key)) continue;
          seen.add(e.key);
          if (
            !q ||
            e.key.toLowerCase().includes(q) ||
            e.title.toLowerCase().includes(q) ||
            e.author.toLowerCase().includes(q)
          ) {
            allEntries.push(e);
          }
        }
      } catch {
        /* ignore unreadable bib */
      }
    }
    return allEntries.slice(0, 20);
  }

  renderSuggestion(item: BibEntry, el: HTMLElement): void {
    el.createDiv({ cls: "owb-suggest-key", text: `@${item.key}` });
    const sub = [item.author, item.year, item.title].filter(Boolean).join(" · ");
    if (sub) el.createDiv({ cls: "owb-muted owb-suggest-sub", text: sub.slice(0, 90) });
  }

  selectSuggestion(item: BibEntry): void {
    if (!this.context) return;
    this.context.editor.replaceRange(`@${item.key}`, this.context.start, this.context.end);
  }
}


/**
 * 路径自动补全器（基于原生 AbstractInputSuggest）：
 * 用于设置页与导出弹窗的文件夹/笔记路径输入框。
 */
export class VaultPathSuggest extends AbstractInputSuggest<TAbstractFile> {
  inputEl: HTMLInputElement;
  mode: "folder" | "markdown" | "all";

  constructor(app: App, inputEl: HTMLInputElement, mode: "folder" | "markdown" | "all" = "all") {
    super(app, inputEl);
    this.inputEl = inputEl;
    this.mode = mode;
  }

  getSuggestions(query: string): TAbstractFile[] {
    const q = String(query || "").toLowerCase().trim();
    const all = this.app.vault.getAllLoadedFiles();
    const out: TAbstractFile[] = [];
    for (const f of all) {
      if (!f.path || f.path === "/") continue;
      const isFolder = f instanceof TFolder || Boolean((f as any).children);
      if (this.mode === "folder" && !isFolder) continue;
      if (this.mode === "markdown" && (isFolder || (f as TFile).extension !== "md")) continue;
      if (!q || f.path.toLowerCase().includes(q)) {
        out.push(f);
        if (out.length >= 25) break;
      }
    }
    return out;
  }

  renderSuggestion(item: TAbstractFile, el: HTMLElement): void {
    const isFolder = item instanceof TFolder || Boolean((item as any).children);
    el.createDiv({ text: (isFolder ? "📁 " : "📄 ") + item.path });
  }

  selectSuggestion(item: TAbstractFile): void {
    this.inputEl.value = item.path;
    this.inputEl.trigger("input");
    this.close();
  }
}
