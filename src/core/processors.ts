"use strict";

import { Notice, TFolder, TFile as ObsidianTFile } from "obsidian";
import type { LazyRequireFn } from "./registry";

/**
 * Core 处理器与交互入口层：
 *   1. CodeMirror 6 编辑器扩展与 @citekey 补全
 *   2. Markdown 代码块处理器（run-* / preview-html / preview-typst / owb-dataview / dql）
 *   3. 文件树右键菜单（file-menu）、编辑器右键菜单（editor-menu）与 obsidian://workbench URI 路由
 */
export function registerProcessorsAndMenus(plugin: any, lazyRequire: LazyRequireFn): void {
  // 1. CodeMirror 6 实时公式校验 + BibTeX 补全
  if (plugin.isFeatureEnabled("academicTypeset")) {
    const { createMathDiagnosticExtension, CiteKeySuggest } = lazyRequire(
      () => require("../services/editorExtensions"),
      "editorExtensions"
    );
    plugin.registerEditorExtension(createMathDiagnosticExtension(() => plugin.isFeatureEnabled("academicTypeset")));
    plugin.registerEditorSuggest(new CiteKeySuggest(plugin.app, () => plugin.isFeatureEnabled("academicTypeset")));
  }

  // 2. 代码块执行与标准块增强（真正按需：首次渲染代码块时才加载 codeRunner 并同步信任列表）
  if (plugin.isFeatureEnabled("codeRunner")) {
    let trustLoaded = false;
    const getCodeRunner = () => {
      const mod = lazyRequire(() => require("../services/codeRunner"), "codeRunner");
      if (!trustLoaded && plugin.settings.codeExecPersistTrust !== false) {
        trustLoaded = true;
        mod.loadTrustedNotes(plugin.settings.codeExecTrustedNotes);
      }
      return mod;
    };
    for (const lang of ["run-js", "run-python", "run-sh", "run-r"]) {
      plugin.registerMarkdownCodeBlockProcessor(lang, (source: string, el: HTMLElement, ctx: any) => {
        if (!plugin.isFeatureEnabled("codeRunner")) return;
        getCodeRunner().renderRunnableBlock(lang, source, el, { app: plugin.app, plugin, sourcePath: ctx.sourcePath });
      });
    }
    plugin.registerMarkdownPostProcessor((el: HTMLElement, ctx: any) => {
      if (!plugin.isFeatureEnabled("codeRunner") || !plugin.settings.codeExecEnabled) return;
      if (!el.querySelector("pre > code")) return;
      getCodeRunner().enhanceStandardCodeBlocks(el, { app: plugin.app, plugin, sourcePath: ctx.sourcePath });
    });
  }

  plugin.registerMarkdownCodeBlockProcessor("preview-html", (source: string, el: HTMLElement) => {
    if (!plugin.isFeatureEnabled("codeRunner")) return;
    const { renderHtmlPreview } = lazyRequire(() => require("../services/codeRunner"), "codeRunner");
    renderHtmlPreview(source, el);
  });

  for (const dvLang of ["owb-dataview", "dql"]) {
    plugin.registerMarkdownCodeBlockProcessor(dvLang, (source: string, el: HTMLElement) => {
      if (!plugin.isFeatureEnabled("workbench")) return;
      const { renderDataviewBlock } = lazyRequire(() => require("../services/dataviewService"), "dataviewService");
      renderDataviewBlock(source, el, plugin.app);
    });
  }

  plugin.registerMarkdownCodeBlockProcessor("preview-typst", (source: string, el: HTMLElement) => {
    if (!plugin.isFeatureEnabled("academicTypeset")) return;
    const { renderTypstPreviewBlock } = lazyRequire(() => require("../services/academicService"), "academicService");
    renderTypstPreviewBlock(source, el, plugin);
  });

  // 3. 文件树右键菜单（file-menu）
  plugin.registerEvent(
    plugin.app.workspace.on("file-menu", (menu: any, file: any) => {
      if (file instanceof TFolder && plugin.isFeatureEnabled("quartoExport")) {
        menu.addItem((item: any) =>
          item
            .setTitle("Quarto：将此目录导出为书本 (PDF/HTML)")
            .setIcon("book-open")
            .onClick(() => {
              const { QuartoExportModal } = lazyRequire(() => require("../modals/exportModal"), "exportModal");
              const modal = new QuartoExportModal(plugin.app, plugin, "book");
              modal.sourcePath = file.path;
              modal.open();
            })
        );
      }
      if (file instanceof ObsidianTFile && file.extension === "md") {
        if (plugin.isFeatureEnabled("quartoExport")) {
          menu.addItem((item: any) =>
            item
              .setTitle("Quarto：导出此笔记为 PDF / HTML")
              .setIcon("file-text")
              .onClick(() => {
                const { QuartoExportModal } = lazyRequire(() => require("../modals/exportModal"), "exportModal");
                const modal = new QuartoExportModal(plugin.app, plugin, "note");
                modal.sourcePath = file.path;
                modal.open();
              })
          );
        }
        if (plugin.isFeatureEnabled("feishuSync")) {
          menu.addItem((item: any) =>
            item
              .setTitle("飞书：推送此笔记到云文档")
              .setIcon("send")
              .onClick(async () => {
                try {
                  const { pushNoteToFeishuDoc } = lazyRequire(() => require("../services/feishuService"), "feishuService");
                  const res = await pushNoteToFeishuDoc(plugin.app, file, plugin.settings);
                  new Notice(`已推送至飞书云文档：${res.url}`, 6000);
                } catch (e) {
                  new Notice("推送失败：" + (e as Error)?.message, 6000);
                }
              })
          );
        }
        if (plugin.isFeatureEnabled("autoFormat")) {
          menu.addItem((item: any) =>
            item
              .setTitle("Workbench：规范化 frontmatter 与标签")
              .setIcon("sparkles")
              .onClick(async () => {
                if (typeof plugin.formatNoteFile === "function") {
                  await plugin.formatNoteFile(file);
                } else {
                  const { formatNote } = lazyRequire(() => require("../services/autoFormatService"), "autoFormatService");
                  await formatNote(plugin.app, file, {
                    cjkSpace: plugin.settings.lintCjkSpace !== false,
                    blockEmptyLines: plugin.settings.lintBlockEmptyLines !== false,
                    dedupeYaml: plugin.settings.lintDedupeYaml !== false,
                    decide: (st: Record<string, unknown>, q: Record<string, unknown>) => plugin.decide(st, q)
                  });
                  new Notice(`已规范化：${file.basename}`);
                }
              })
          );
        }
      }
    })
  );

  // 4. 编辑器右键菜单（editor-menu）
  plugin.registerEvent(
    plugin.app.workspace.on("editor-menu", (menu: any, editor: any) => {
      if (plugin.isFeatureEnabled("academicTypeset")) {
        menu.addItem((item: any) =>
          item
            .setTitle("学术排版：插入公式模板 / 校验")
            .setIcon("sigma")
            .onClick(() => plugin.openAcademicModal("formula"))
        );
      }
      const sel = editor.getSelection();
      if (sel && sel.trim() && plugin.isFeatureEnabled("quickCapture")) {
        menu.addItem((item: any) =>
          item
            .setTitle("闪念：将选中文本记入收件箱")
            .setIcon("zap")
            .onClick(() => plugin.openQuickCapture())
        );
      }
    })
  );

  // 5. Obsidian URI 协议路由（obsidian://workbench?action=...）
  plugin.registerObsidianProtocolHandler("workbench", async (params: Record<string, string>) => {
    const act = String(params.action || "workbench").toLowerCase();
    const routes: Record<string, () => unknown> = {
      capture: () => plugin.openQuickCapture(),
      daily: () => plugin.openDailyNote(0),
      feishu: () => plugin.activateFeishuView(),
      academic: () => plugin.activateAcademicView(),
      rag: () => plugin.activateRagView(),
      pomodoro: () => plugin.openPomodoroFullscreen(),
      quiz: () => plugin.activateQuizView(),
      git: () => plugin.activateGitView(),
      tasks: () => plugin.openTaskCenter(),
      goals: () => plugin.openYearGoals(),
      zotero: () => plugin.openZoteroSearch()
    };
    // URI 入口同样走 feature 门禁：模块关闭时给出提示，而不是点了没反应
    const routeFeatures: Record<string, string> = {
      capture: "quickCapture", daily: "dailyJournal", feishu: "feishuSync",
      academic: "academicTypeset", rag: "ragSearch", pomodoro: "pomodoro",
      quiz: "quizEngine", git: "gitPanel", tasks: "tasks", goals: "goals",
      zotero: "workbench"
    };
    const reqFeature = routeFeatures[act];
    if (reqFeature && !plugin.isFeatureEnabled(reqFeature)) {
      new Notice(`该模块已在设置中关闭：${reqFeature}`);
      return;
    }
    await (routes[act] ? routes[act]() : plugin.activateWorkbenchView());
  });
}
