"use strict";

import { SearchComponent, type App, type TFile } from "obsidian";
import { groupByMap, isSafeObjectKey, mapWithConcurrency } from "../utils";
import { timeAsync } from "./debugService";

/**
 * 原生 Dataview 风格 DQL 查询引擎（参考 blacksmithgu/obsidian-dataview）：
 *   1. 支持行内字段解析：`Key:: Value`、`[key:: value]`、`(key:: value)`（防原型污染键过滤）
 *   2. 支持 DQL 语法：`TABLE [cols]`, `LIST [expr]`, `TASK`, `FROM "folder"|#tag`, `WHERE cond`, `SORT field [ASC|DESC]`, `LIMIT N`
 *   3. 性能优化：基于 `file.stat.mtime` 的增量内存缓存 + 8 路受控并发扫描，避免重复全库读取
 *   4. UI/UX：TABLE 视图支持顶部实时过滤与表头点击升降序排序
 */

export interface DqlColumn {
  expr: string;
  alias: string;
}

export interface DqlWhere {
  field: string;
  op: "=" | "!=" | ">" | "<" | ">=" | "<=" | "contains";
  value: string;
}

export interface DqlQuery {
  type: "TABLE" | "LIST" | "TASK";
  columns: DqlColumn[];
  fromFolder?: string;
  fromTag?: string;
  wheres: DqlWhere[];
  sort?: { field: string; desc: boolean };
  groupBy?: string;
  limit?: number;
}

export interface IndexedNoteRecord {
  file: {
    name: string;
    path: string;
    folder: string;
    size: number;
    ctime: number;
    mtime: number;
    tags: string[];
    link: string;
  };
  fields: Record<string, unknown>;
  tasks?: Array<{ text: string; completed: boolean; line: number; fields: Record<string, unknown> }>;
}

const MAX_RECORDS = 2000;
const recordCache = new Map<string, { mtime: number; record: IndexedNoteRecord }>();
let cacheHits = 0;
let cacheMisses = 0;

export function clearDataviewCache(): void {
  recordCache.clear();
  cacheHits = 0;
  cacheMisses = 0;
}

export function getDataviewCacheStats(): { size: number; hits: number; misses: number; hitRatePct: number } {
  const total = cacheHits + cacheMisses;
  return {
    size: recordCache.size,
    hits: cacheHits,
    misses: cacheMisses,
    hitRatePct: total ? Number(((cacheHits / total) * 100).toFixed(1)) : 0
  };
}

/** 解析行内字段：`Key:: Value`、`[key:: value]`、`(key:: value)`（跳过代码块与 frontmatter，防原型污染） */
export function parseInlineFields(content: string): Record<string, string> {
  const fields: Record<string, string> = Object.create(null);
  const lines = String(content || "").split(/\r?\n/);
  let inFence = false;
  let inFm = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && line.trim() === "---") {
      inFm = true;
      continue;
    }
    if (inFm) {
      if (line.trim() === "---") inFm = false;
      continue;
    }
    if (line.trim().startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    for (const m of line.matchAll(/[\[\(]([A-Za-z0-9_\-\u4e00-\u9fa5 ]+?)::\s*([^\]\)]+?)[\]\)]/g)) {
      const k = m[1].trim();
      const v = m[2].trim();
      if (isSafeObjectKey(k)) fields[k] = v;
    }
    const stripped = line.replace(/^[-*]\s+(\[[ xX]\]\s+)?/, "").trim();
    const whole = stripped.match(/^([A-Za-z0-9_\-\u4e00-\u9fa5* ]+?)::\s*(.+)$/);
    if (whole && !stripped.includes("[") && !stripped.includes("(")) {
      const k = whole[1].replace(/\*/g, "").trim();
      const v = whole[2].trim();
      if (isSafeObjectKey(k)) fields[k] = v;
    }
  }
  return { ...fields };
}

/** 解析 DQL 查询文本 */
export function parseDqlQuery(source: string): DqlQuery {
  const lines = String(source || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("//"));

  const query: DqlQuery = {
    type: "LIST",
    columns: [],
    wheres: []
  };

  for (const line of lines) {
    const upper = line.toUpperCase();
    if (upper.startsWith("TABLE")) {
      query.type = "TABLE";
      let rest = line.slice(5).trim();
      if (rest.toUpperCase().startsWith("WITHOUT ID ")) {
        rest = rest.slice(11).trim();
      }
      if (rest) {
        query.columns = rest.split(",").map((part) => {
          const m = part.trim().match(/^(.+?)\s+AS\s+["']?(.+?)["']?$/i);
          if (m) return { expr: m[1].trim(), alias: m[2].trim() };
          return { expr: part.trim(), alias: part.trim() };
        });
      }
    } else if (upper.startsWith("LIST")) {
      query.type = "LIST";
      const rest = line.slice(4).trim();
      if (rest) query.columns = [{ expr: rest, alias: rest }];
    } else if (upper.startsWith("TASK")) {
      query.type = "TASK";
    } else if (upper.startsWith("FROM")) {
      const rest = line.slice(4).trim();
      if (rest.startsWith("#")) {
        query.fromTag = rest.replace(/^#/, "").trim();
      } else {
        query.fromFolder = rest.replace(/^["']|["']$/g, "").replace(/^\/+|\/+$/g, "");
      }
    } else if (upper.startsWith("WHERE")) {
      const rest = line.slice(5).trim();
      const m = rest.match(/^([A-Za-z0-9_.\-\u4e00-\u9fa5]+)\s*(>=|<=|!=|=|>|<|contains)\s*(.+)$/i);
      if (m) {
        query.wheres.push({
          field: m[1].trim(),
          op: m[2].toLowerCase() as DqlWhere["op"],
          value: m[3].trim().replace(/^["']|["']$/g, "")
        });
      }
    } else if (upper.startsWith("SORT")) {
      const rest = line.slice(4).trim();
      const parts = rest.split(/\s+/);
      if (parts[0]) {
        query.sort = {
          field: parts[0],
          desc: (parts[1] || "").toUpperCase() === "DESC"
        };
      }
    } else if (upper.startsWith("GROUP BY")) {
      const g = line.slice(8).trim();
      if (g) query.groupBy = g;
    } else if (upper.startsWith("LIMIT")) {
      const n = parseInt(line.slice(5).trim(), 10);
      if (Number.isFinite(n) && n > 0) query.limit = Math.min(n, MAX_RECORDS);
    }
  }

  return query;
}

export function resolveFieldValue(record: IndexedNoteRecord, expr: string): unknown {
  const key = String(expr || "").trim();
  if (!isSafeObjectKey(key)) return "";
  if (key === "file.name") return record.file.name;
  if (key === "file.path") return record.file.path;
  if (key === "file.folder") return record.file.folder;
  if (key === "file.size") return record.file.size;
  if (key === "file.mtime") return record.file.mtime;
  if (key === "file.ctime") return record.file.ctime;
  if (key === "file.tags") return record.file.tags.join(", ");
  if (key === "file.link") return record.file.link;
  return Object.prototype.hasOwnProperty.call(record.fields, key) ? record.fields[key] : "";
}

function matchWhere(record: IndexedNoteRecord, w: DqlWhere): boolean {
  const rawVal = resolveFieldValue(record, w.field);
  const lhs = String(rawVal ?? "").trim();
  const rhs = w.value;
  if (w.op === "contains") {
    return lhs.toLowerCase().includes(rhs.toLowerCase());
  }
  const ln = Number(lhs);
  const rn = Number(rhs);
  const bothNum = lhs !== "" && rhs !== "" && Number.isFinite(ln) && Number.isFinite(rn);
  if (w.op === "=") return bothNum ? ln === rn : lhs.toLowerCase() === rhs.toLowerCase();
  if (w.op === "!=") return bothNum ? ln !== rn : lhs.toLowerCase() !== rhs.toLowerCase();
  if (w.op === ">") return bothNum ? ln > rn : lhs > rhs;
  if (w.op === "<") return bothNum ? ln < rn : lhs < rhs;
  if (w.op === ">=") return bothNum ? ln >= rn : lhs >= rhs;
  if (w.op === "<=") return bothNum ? ln <= rn : lhs <= rhs;
  return false;
}

/** 对记录集合执行纯函数 DQL 查询（可用于测试与视图渲染） */
export function executeDqlRecords(query: DqlQuery, records: IndexedNoteRecord[]): IndexedNoteRecord[] {
  let out = records.filter((r) => {
    if (query.fromFolder) {
      const f = query.fromFolder;
      if (r.file.folder !== f && !r.file.path.startsWith(f + "/")) return false;
    }
    if (query.fromTag) {
      const t = query.fromTag.toLowerCase();
      const hasTag = r.file.tags.some(
        (x) => x.replace(/^#/, "").toLowerCase() === t || x.replace(/^#/, "").toLowerCase().startsWith(t + "/")
      );
      if (!hasTag) return false;
    }
    for (const w of query.wheres) {
      if (!matchWhere(r, w)) return false;
    }
    return true;
  });

  if (query.sort) {
    const { field, desc } = query.sort;
    out = out.slice().sort((a, b) => {
      const va = resolveFieldValue(a, field);
      const vb = resolveFieldValue(b, field);
      const na = Number(va);
      const nb = Number(vb);
      let cmp = 0;
      if (va !== "" && vb !== "" && Number.isFinite(na) && Number.isFinite(nb)) {
        cmp = na - nb;
      } else {
        cmp = String(va ?? "").localeCompare(String(vb ?? ""));
      }
      return desc ? -cmp : cmp;
    });
  }

  const lim = query.limit && query.limit > 0 ? Math.min(query.limit, MAX_RECORDS) : MAX_RECORDS;
  return out.slice(0, lim);
}


/** 按字段对 DQL 记录分组（支持 GROUP BY） */
export function groupDqlRecords(
  records: IndexedNoteRecord[],
  groupField: string
): Array<{ key: string; rows: IndexedNoteRecord[] }> {
  const map = groupByMap(records, (r) => String(resolveFieldValue(r, groupField) ?? "").trim() || "（未分组）");
  return [...map.entries()].map(([key, rows]) => ({ key, rows }));
}

/** 将 DQL 查询结果序列化为静态 Markdown 表格（便于反向链接与 Git 归档） */
export function recordsToMarkdownTable(cols: DqlColumn[], records: IndexedNoteRecord[]): string {
  const esc = (v: unknown) => String(v ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  const header = "| " + cols.map((c) => esc(c.alias)).join(" | ") + " |";
  const sep = "| " + cols.map(() => "---").join(" | ") + " |";
  const rows = records.map((rec) =>
    "| " +
    cols
      .map((c, idx) => (idx === 0 ? `[[${rec.file.name}]]` : esc(resolveFieldValue(rec, c.expr))))
      .join(" | ") +
    " |"
  );
  return [header, sep, ...rows].join("\n") + "\n";
}

/** 从 Obsidian Vault 收集索引记录（mtime 增量缓存 + 8 路并发读取） */
export async function collectVaultRecords(app: App, needContent = true, useCache = true): Promise<IndexedNoteRecord[]> {
  const files = app.vault.getMarkdownFiles().slice(0, MAX_RECORDS);
  const activePaths = new Set<string>(files.map((f) => f.path));
  for (const cachedPath of recordCache.keys()) {
    if (!activePaths.has(cachedPath)) recordCache.delete(cachedPath);
  }

  return mapWithConcurrency(files, 8, async (file) => {
    const mtime = (file.stat && file.stat.mtime) || 0;
    if (useCache && needContent) {
      const cached = recordCache.get(file.path);
      if (cached && cached.mtime === mtime) {
        cacheHits += 1;
        return cached.record;
      }
      cacheMisses += 1;
    }

    const cache = app.metadataCache.getFileCache(file);
    const fm = (cache && cache.frontmatter) || {};
    const safeFm: Record<string, unknown> = {};
    for (const k of Object.keys(fm)) {
      if (isSafeObjectKey(k)) safeFm[k] = fm[k];
    }
    const cacheTags = cache && cache.tags ? cache.tags.map((t) => t.tag) : [];
    const fmTags = Array.isArray(safeFm.tags)
      ? safeFm.tags.map((t: unknown) => "#" + String(t).replace(/^#/, ""))
      : typeof safeFm.tags === "string"
        ? ["#" + safeFm.tags.replace(/^#/, "")]
        : [];
    const tags = Array.from(new Set([...cacheTags, ...fmTags]));

    let inline: Record<string, string> = {};
    const tasks: IndexedNoteRecord["tasks"] = [];
    if (needContent) {
      try {
        const text = await app.vault.cachedRead(file);
        inline = parseInlineFields(text);
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const tm = lines[i].match(/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/);
          if (tm) {
            tasks.push({
              text: tm[2].trim(),
              completed: tm[1].toLowerCase() === "x",
              line: i,
              fields: parseInlineFields(tm[2])
            });
          }
        }
      } catch {
        /* ignore unreadable file */
      }
    }
    const folder = file.parent ? file.parent.path : "";
    const record: IndexedNoteRecord = {
      file: {
        name: file.basename,
        path: file.path,
        folder: folder === "/" ? "" : folder,
        size: file.stat ? file.stat.size : 0,
        ctime: file.stat ? file.stat.ctime : 0,
        mtime,
        tags,
        link: `[[${file.basename}]]`
      },
      fields: { ...inline, ...safeFm },
      tasks
    };

    if (useCache && needContent) {
      recordCache.set(file.path, { mtime, record });
    }
    return record;
  });
}

/** 渲染 `owb-dataview` / `dql` 代码块（含实时搜索与表头排序交互） */
export async function renderDataviewBlock(source: string, el: HTMLElement, app: App): Promise<void> {
  el.empty();
  const wrap = el.createDiv({ cls: "owb-dv-wrap" });
  const query = parseDqlQuery(source);
  const matched = await timeAsync("dataview", `${query.type} 查询`, async () => {
    const records = await collectVaultRecords(app, true, true);
    return executeDqlRecords(query, records);
  });

  if (query.type === "TABLE") {
    const cols: DqlColumn[] = [{ expr: "file.name", alias: "文件" }, ...query.columns];
    let filterText = "";
    let sortCol: string | null = null;
    let sortDesc = false;

    const toolbar = wrap.createDiv({ cls: "owb-dv-toolbar" });
    const dvSearch = new SearchComponent(toolbar);
    dvSearch.setPlaceholder(`筛选 ${matched.length} 条记录…`);
    dvSearch.inputEl.addClass("owb-dv-filter");
    dvSearch.onChange((val) => {
      filterText = val;
      renderRows();
    });
    const countSpan = toolbar.createSpan({ cls: "owb-muted", text: `共 ${matched.length} 条` });
    const exportBtn = toolbar.createEl("button", { cls: "owb-run-btn", text: "📋 导出 MD" });
    exportBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(recordsToMarkdownTable(cols, matched));
        exportBtn.setText("✓ 已复制");
        setTimeout(() => exportBtn.setText("📋 导出 MD"), 1400);
      } catch { /* ignore */ }
    });

    const table = wrap.createEl("table", { cls: "owb-dv-table" });
    const theadRow = table.createEl("thead").createEl("tr");
    const tbody = table.createEl("tbody");

    const renderRows = () => {
      tbody.empty();
      const kw = filterText.trim().toLowerCase();
      let rows = kw
        ? matched.filter((rec) =>
            cols.some((c) => String(resolveFieldValue(rec, c.expr) ?? "").toLowerCase().includes(kw))
          )
        : matched;
      if (sortCol) {
        const sc = sortCol;
        rows = rows.slice().sort((a, b) => {
          const va = resolveFieldValue(a, sc);
          const vb = resolveFieldValue(b, sc);
          const na = Number(va);
          const nb = Number(vb);
          const cmp =
            va !== "" && vb !== "" && Number.isFinite(na) && Number.isFinite(nb)
              ? na - nb
              : String(va ?? "").localeCompare(String(vb ?? ""));
          return sortDesc ? -cmp : cmp;
        });
      }
      countSpan.setText(`显示 ${rows.length} / ${matched.length} 条`);
      for (const rec of rows) {
        const tr = tbody.createEl("tr");
        cols.forEach((c, idx) => {
          const td = tr.createEl("td");
          const val = resolveFieldValue(rec, c.expr);
          if (idx === 0) {
            const a = td.createEl("a", { cls: "owb-link", text: String(val) });
            a.addEventListener("click", (e) => {
              e.preventDefault();
              app.workspace.openLinkText(rec.file.path, "", false);
            });
          } else {
            td.setText(String(val ?? ""));
          }
        });
      }
    };

    for (const c of cols) {
      const th = theadRow.createEl("th", { cls: "owb-dv-sortable", text: c.alias });
      th.addEventListener("click", () => {
        if (sortCol === c.expr) sortDesc = !sortDesc;
        else {
          sortCol = c.expr;
          sortDesc = false;
        }
        renderRows();
      });
    }

    renderRows();
    if (!matched.length) wrap.createDiv({ cls: "owb-muted", text: "Dataview：无匹配记录" });
    return;
  }

  if (query.type === "TASK") {
    const ul = wrap.createEl("ul", { cls: "owb-dv-task-list" });
    let count = 0;
    for (const rec of matched) {
      for (const task of rec.tasks || []) {
        count++;
        const li = ul.createEl("li", { cls: "owb-dv-task-item" });
        const cb = li.createEl("input", { type: "checkbox" });
        cb.checked = task.completed;
        cb.addEventListener("change", async () => {
          const tf = app.vault.getAbstractFileByPath(rec.file.path) as TFile | null;
          if (!tf) return;
          await app.vault.process(tf, (raw) => {
            const arr = raw.split(/\r?\n/);
            if (arr[task.line]) {
              arr[task.line] = arr[task.line].replace(
                /^(\s*[-*]\s+\[)[ xX](\])/,
                `$1${cb.checked ? "x" : " "}$2`
              );
            }
            return arr.join("\n");
          });
        });
        li.createSpan({ text: " " + task.text + " " });
        const src = li.createEl("a", { cls: "owb-muted owb-link", text: `(${rec.file.name})` });
        src.addEventListener("click", (e) => {
          e.preventDefault();
          app.workspace.openLinkText(rec.file.path, "", false);
        });
      }
    }
    if (!count) wrap.createDiv({ cls: "owb-muted", text: "Dataview：无匹配任务" });
    return;
  }

  // LIST
  const ul = wrap.createEl("ul", { cls: "owb-dv-list" });
  for (const rec of matched) {
    const li = ul.createEl("li");
    const a = li.createEl("a", { cls: "owb-link", text: rec.file.name });
    a.addEventListener("click", (e) => {
      e.preventDefault();
      app.workspace.openLinkText(rec.file.path, "", false);
    });
    if (query.columns.length) {
      const extra = resolveFieldValue(rec, query.columns[0].expr);
      if (extra) li.createSpan({ cls: "owb-muted", text: `: ${String(extra)}` });
    }
  }
  if (!matched.length) wrap.createDiv({ cls: "owb-muted", text: "Dataview：无匹配笔记" });
}
