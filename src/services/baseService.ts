"use strict";

import { normalizePath, Notice } from "obsidian";

/**
 * 多维表格（Bases / duowei-table）支持：
 *   - 扫描库内 .base 与 .duowei 文件（自动排除归档区、配置目录与隐私区）
 *   - 新建 .duowei（优先使用设置项 basesFolder）
 */

const BASE_EXTS = ["base", "duowei"];

const KIND_LABEL: Record<string, string> = {
  base: "Bases",
  duowei: "Duowei"
};

const DEFAULT_FOLDER = "vault/工作台";

function listBases(app: any, folderPrefix?: string, settings?: { privacyFolder?: string }) {
  const prefix = String(folderPrefix || "").replace(/^\/+|\/+$/g, "");
  const privacy = String((settings && settings.privacyFolder) || "").replace(/^\/+|\/+$/g, "");
  const cfgDir = (app && app.vault && app.vault.configDir) || ".obsidian";
  let files: any[] = [];
  try {
    files = app.vault.getFiles();
  } catch {
    return [];
  }
  return files
    .filter((f) => BASE_EXTS.includes(String(f.extension || "").toLowerCase()))
    .filter((f) => !prefix || f.path === prefix || f.path.startsWith(prefix + "/"))
    .filter((f) => !f.path.startsWith("4-存档/") && !f.path.startsWith(cfgDir + "/"))
    .filter((f) => !privacy || !(f.path === privacy || f.path.startsWith(privacy + "/")))
    .map((f) => ({
      file: f,
      kind: KIND_LABEL[String(f.extension).toLowerCase()] || f.extension,
      ext: String(f.extension).toLowerCase()
    }))
    .sort((a, b) => (a.file.path < b.file.path ? -1 : 1));
}

function duoweiTemplate(title: string) {
  return (
    JSON.stringify(
      {
        version: 1,
        name: title || "新建工作表",
        views: [{ type: "table", name: "表格" }],
        fields: [
          { id: "title", name: "名称", type: "text" },
          { id: "status", name: "状态", type: "select", options: ["待开始", "进行中", "已完成"] }
        ],
        rows: []
      },
      null,
      2
    ) + "\n"
  );
}

async function createBase(app: any, name: string, folder?: string) {
  const title = String(name || "新建工作表").trim() || "新建工作表";
  const dir = normalizePath(String(folder || DEFAULT_FOLDER).replace(/^\/+|\/+$/g, "") || DEFAULT_FOLDER);
  if (!app.vault.getAbstractFileByPath(dir)) {
    try {
      await app.vault.createFolder(dir);
    } catch {
      /* 已存在 */
    }
  }
  let path = normalizePath(`${dir}/${title}.duowei`);
  if (app.vault.getAbstractFileByPath(path)) {
    path = normalizePath(`${dir}/${title}-${Date.now()}.duowei`);
  }
  const file = await app.vault.create(path, duoweiTemplate(title));
  new Notice(`已创建多维表格：${path}`);
  await app.workspace.getLeaf(false).openFile(file);
  return file;
}

export {
  BASE_EXTS,
  listBases,
  createBase,
  duoweiTemplate,
  DEFAULT_FOLDER
};


// ── Multi-dimensional Base Styles ──
// @ts-nocheck -- 渐进迁移: 语法已迁 TS, 类型化排入后续批次

/**
 * 多维表格（duowei-table / Bases）统一样式。
 * 目标：把 .mt-* 组件的默认外观对齐工作台的 Ant Design 风格——
 * 更轻的分隔线、更稳定的行高、表头吸顶、按钮不抢戏。
 * 由「多维表格：应用统一样式」命令写入 .obsidian/snippets/workbench-bases.css。
 */
const BASE_STYLE_CSS = `/* 由 Obsidian Workbench 生成：多维表格统一外观 */

/* 命令栏：扁平化，去掉重阴影 */
.mt-command-bar {
  gap: 6px;
  padding: 6px 10px;
  border-radius: 10px;
  background: var(--background-secondary);
  border: 1px solid var(--background-modifier-border);
  box-shadow: none;
}

.mt-command-button {
  border-radius: 7px;
  font-size: 0.82em;
  padding: 3px 9px;
  border: 1px solid transparent;
  background: transparent;
  box-shadow: none;
}

.mt-command-button:hover {
  background: var(--background-modifier-hover);
  border-color: var(--background-modifier-border);
}

/* 表头：吸顶 + 细分隔线 */
.mt-table thead th,
.mt-table__header {
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--background-secondary);
  font-weight: 600;
  font-size: 0.82em;
  letter-spacing: 0.01em;
  border-bottom: 1px solid var(--background-modifier-border);
}

/* 行：等距、hover 轻高亮，去掉斑马纹的脏感 */
.mt-table tbody tr,
.mt-row {
  border-bottom: 1px solid color-mix(in srgb, var(--background-modifier-border) 60%, transparent);
}

.mt-table tbody tr:hover,
.mt-row:hover {
  background: var(--background-modifier-hover);
}

.mt-table td,
.mt-cell {
  padding: 6px 10px;
  font-size: 0.86em;
  vertical-align: middle;
}

/* 单元格编辑器 */
.mt-cell-editor {
  border-radius: 7px;
  border: 1px solid var(--interactive-accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--interactive-accent) 22%, transparent);
}

/* 看板与画廊卡片：统一圆角 + 轻阴影 */
.mt-kanban-card,
.mt-gallery-card {
  border-radius: 10px;
  border: 1px solid var(--background-modifier-border);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18);
  background: var(--background-primary);
  transition: transform 0.12s ease, box-shadow 0.12s ease;
}

.mt-kanban-card:hover,
.mt-gallery-card:hover {
  transform: translateY(-1px);
  box-shadow: 0 6px 18px -8px rgba(0, 0, 0, 0.45);
}

.mt-gallery-card__cover { border-radius: 8px 8px 0 0; }

/* 徽章与计数 */
.mt-command-button__badge {
  border-radius: 999px;
  font-size: 0.68em;
  padding: 0 5px;
  background: color-mix(in srgb, var(--interactive-accent) 18%, transparent);
  color: var(--text-normal);
}
`;

export {
  BASE_STYLE_CSS
};
