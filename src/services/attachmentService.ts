"use strict";

import { Notice, normalizePath, type App, type TFile } from "obsidian";
import { storeByHash, type DupGroup, type HashIndex } from "./hashService";

export interface AttachmentRef {
  raw: string;
  target: string;
}

export interface MissingAttachmentRef {
  file: TFile;
  raw: string;
  target: string;
}

export interface OrganizePlanItem {
  file: TFile;
  dest: string;
}

export interface OrganizePlan {
  items: OrganizePlanItem[];
  bytes: number;
}

/**
 * 附件管理服务：
 *  - 全库收集附件引用（![[…]] / [[…]] 嵌入与链接、![](...)、HTML <img>）
 *  - 与磁盘上的附件文件做差集 → 孤儿附件 / 坏引用 / 体积榜
 *  - 孤儿批量归档（git mv 语义：vault rename，目录按日期）
 *
 * 约定（AGENTS.md §2）：assets/ 是全库附件落盘位置；本服务扫描
 * vault 内全部附件扩展名文件，不假设附件只在 assets/。
 */

/** 安全解码：文件名里的裸 % 会让 decodeURIComponent 抛 URI malformed */
function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch (e) {
    return s;
  }
}

const ATTACHMENT_EXTS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "bmp", "tiff", "tif",
  "pdf", "mp4", "mp3", "wav", "zip", "docx", "xlsx", "pptx"
]);

// 引用提取时的行内代码/围栏剥离
function stripCode(text: string): string {
  const out = [];
  let inFence = false;
  for (const line of text.split("\n")) {
    if (line.trim().startsWith("```")) {
      inFence = !inFence;
      out.push("");
      continue;
    }
    out.push(inFence ? "" : line);
  }
  return out.join("\n").replace(/`[^`\n]*`/g, "");
}

/**
 * 从一篇 md 的文本提取它引用的全部附件目标。
 * 返回 [{ raw, target }]，target 统一为不含路径的 basename（Obsidian 唯一解析语义）。
 */
function extractAttachmentRefs(text: string): AttachmentRef[] {
  const body = stripCode(text);
  const refs: AttachmentRef[] = [];
  const seen = new Set<string>();
  const push = (raw: string, target: string) => {
    const t = String(target || "").trim();
    if (!t) return;
    if (seen.has(t + "|" + raw)) return;
    seen.add(t + "|" + raw);
    refs.push({ raw, target: t });
  };

  // Obsidian: ![[img.png]] / [[img.png]]（含别名、锚点，含子路径）
  for (const m of body.matchAll(/\[\[([^\]]+)\]\]/g)) {
    const inner = m[1].replace(/\\\|/g, "|").split("|")[0];
    const head = inner.split("#")[0].trim();
    if (!head) continue;
    const base = head.split("/").pop() || "";
    const ext = (base.split(".").pop() || "").toLowerCase();
    if (ATTACHMENT_EXTS.has(ext)) push(m[0], base);
  }
  // Markdown: ![alt](path) —— 不含 http(s) 与 data:
  for (const m of body.matchAll(/!\[([^\]]*)\]\(([^)]+)\)/g)) {
    const p = m[2].trim().split(/\s+/)[0];
    if (/^(https?:|data:|mailto:|#)/i.test(p)) continue;
    const base = safeDecode(p.split("/").pop() || "");
    const ext = (base.split(".").pop() || "").toLowerCase();
    if (ATTACHMENT_EXTS.has(ext)) push(m[0], base);
  }
  // HTML: <img src="…">
  for (const m of body.matchAll(/<img[^>]+src=["']([^"']+)["']/gi)) {
    const p = m[1].trim();
    if (/^(https?:|data:)/i.test(p)) continue;
    const base = safeDecode(p.split("/").pop() || "");
    const ext = (base.split(".").pop() || "").toLowerCase();
    if (ATTACHMENT_EXTS.has(ext)) push(m[0], base);
  }
  return refs;
}

/**
 * 全库体检：孤儿附件 / 坏引用 / 体积榜。
 * opts.progress 可选回调。
 */
async function auditVault(app: App, _opts?: { progress?: (done: number, total: number) => void }) {
  const allFiles = app.vault.getFiles();
  const mdFiles = allFiles.filter((f: TFile) => f.extension === "md");
  const attachments = allFiles.filter((f: TFile) => ATTACHMENT_EXTS.has(f.extension));

  // basename → 附件文件（同名冲突记 ambiguous）
  const byName = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const a of attachments) {
    if (byName.has(a.name)) ambiguous.add(a.name);
    byName.set(a.name, a.name);
  }

  const referencedNames = new Set<string>();
  const missingRefs: MissingAttachmentRef[] = [];
  const cfgDir = (app.vault && app.vault.configDir) || ".obsidian";
  for (const md of mdFiles) {
    if (md.path.startsWith(cfgDir + "/") || md.path.startsWith(".obsidian/")) continue;
    let text = "";
    try {
      text = await app.vault.cachedRead(md);
    } catch (e) {
      continue;
    }
    for (const r of extractAttachmentRefs(text)) {
      referencedNames.add(r.target);
      if (!byName.has(r.target)) {
        missingRefs.push({ file: md, raw: r.raw, target: r.target });
      }
    }
  }

  const orphans = attachments.filter((a: TFile) => !referencedNames.has(a.name));
  const orphansAmbiguous = attachments.filter(
    (a: TFile) => referencedNames.has(a.name) && ambiguous.has(a.name)
  );

  const sizeTop = attachments
    .map((a: TFile) => ({ file: a, size: a.stat ? a.stat.size : 0 }))
    .sort((x, y) => y.size - x.size)
    .slice(0, 15);

  const totalBytes = attachments.reduce((s: number, a: TFile) => s + (a.stat ? a.stat.size : 0), 0);
  const orphanBytes = orphans.reduce((s: number, a: TFile) => s + (a.stat ? a.stat.size : 0), 0);

  return {
    attachments,
    orphans,
    orphansAmbiguous,
    missingRefs,
    sizeTop,
    totalBytes,
    orphanBytes,
    mdCount: mdFiles.length
  };
}

/**
 * 孤儿批量归档：移动到 4-存档/<日期>_孤儿附件/，并写 README。
 * files: TFile[]（由 UI 勾选）。返回移动成功的清单。
 */
async function ensureParentFolder(app: App, filePath: string): Promise<void> {
  const idx = filePath.lastIndexOf("/");
  if (idx <= 0) return;
  const dir = normalizePath(filePath.slice(0, idx));
  if (!app.vault.getAbstractFileByPath(dir)) {
    try { await app.vault.createFolder(dir); } catch (e) { /* exists */ }
  }
}

async function archiveOrphans(app: App, files: TFile[], note?: string) {
  if (!files || !files.length) return { moved: [] as Array<{ from: string; to: string }>, failed: [] as Array<{ file: TFile; error: string }> };
  const stamp = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = `${stamp.getFullYear()}-${pad(stamp.getMonth() + 1)}-${pad(stamp.getDate())}`;
  const destDir = `4-存档/${day}_孤儿附件`;
  const moved: Array<{ from: string; to: string }> = [];
  const failed: Array<{ file: TFile; error: string }> = [];
  for (const f of files) {
    try {
      const dest = normalizePath(`${destDir}/${f.name}`);
      const target = app.vault.getAbstractFileByPath(dest);
      const finalPath = target ? normalizePath(`${destDir}/${stamp.getTime()}_${f.name}`) : dest;
      await ensureParentFolder(app, finalPath);
      await app.vault.rename(f, finalPath);
      moved.push({ from: f.path, to: finalPath });
    } catch (e: unknown) {
      failed.push({ file: f, error: e instanceof Error ? e.message : String(e) });
    }
  }
  if (moved.length) {
    const readmePath = normalizePath(`${destDir}/README.md`);
    const lines = [
      `# ${day} 孤儿附件归档`,
      "",
      `来源：附件管理器检测为未被任何笔记引用的附件（${note || "手动触发"}）。`,
      `数量：${moved.length}${failed.length ? `，失败 ${failed.length}` : ""}`,
      "",
      "| 原位置 | 归档位置 |",
      "|---|---|"
    ];
    for (const m of moved) lines.push(`| ${m.from} | ${m.to} |`);
    const existed = app.vault.getAbstractFileByPath(readmePath) as TFile | null;
    const content = lines.join("\n") + "\n";
    if (existed) {
      const old = await app.vault.read(existed);
      await app.vault.modify(existed, old + "\n\n---\n\n" + content);
    } else {
      await app.vault.create(readmePath, content);
    }
  }
  return { moved, failed, destDir };
}

/**
 * 整理计划（不改动任何文件）：把散落在 assets/ 之外的附件收进 assets/<年-月>/。
 * 返回 { items: [{ file, dest }], bytes }
 */
function planOrganize(app: App): OrganizePlan {
  let files: TFile[] = [];
  try {
    files = app.vault.getFiles();
  } catch (e) {
    files = [];
  }
  const items: OrganizePlanItem[] = [];
  let bytes = 0;
  for (const f of files) {
    const ext = String(f.extension || "").toLowerCase();
    if (!ATTACHMENT_EXTS.has(ext)) continue;
    const cfgDir = (app.vault && app.vault.configDir) || ".obsidian";
    if (f.path.startsWith("assets/") || f.path.startsWith("4-存档/") || f.path.startsWith(cfgDir + "/") || f.path.startsWith(".obsidian/")) continue;
    const parent = f.parent ? f.parent.path : "";
    // 只为散落在库根或在笔记目录里的附件做归档
    if (parent && /^assets\//.test(parent)) continue;
    const d = f.stat && f.stat.mtime ? new Date(f.stat.mtime) : new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const dir = `assets/${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
    items.push({ file: f, dest: normalizePath(`${dir}/${f.name}`) });
    bytes += f.stat ? f.stat.size : 0;
  }
  return { items, bytes };
}

/**
 * 执行整理：移动文件 + 改写「带路径的」引用。
 * 说明：Obsidian 用文件名解析 [[name]]，移动后普通双链仍然有效；
 * 只有显式带路径的引用（![[assets/old/x.png]] 或 ![](old/x.png)）需要改写。
 */
async function applyOrganize(app: App, plan: OrganizePlan, onProgress?: (done: number, total: number) => void) {
  const moved: Array<{ from: string; to: string }> = [];
  const failed: Array<{ file: string; error: string }> = [];
  const rewrites = new Map<string, string>(); // oldPath -> newPath

  for (const item of plan.items) {
    try {
      let dest = item.dest;
      if (app.vault.getAbstractFileByPath(dest)) {
        const dot = dest.lastIndexOf(".");
        dest = dest.slice(0, dot) + "-" + Date.now() + dest.slice(dot);
      }
      await ensureParentFolder(app, dest);
      await app.vault.rename(item.file, dest);
      rewrites.set(item.file.path, dest);
      moved.push({ from: item.file.path, to: dest });
      if (onProgress) onProgress(moved.length, plan.items.length);
    } catch (e: unknown) {
      failed.push({ file: item.file.path, error: e instanceof Error ? e.message : String(e) });
    }
  }

  // 改写带路径的引用
  let touched = 0;
  if (rewrites.size) {
    let mds: TFile[] = [];
    try {
      mds = app.vault.getMarkdownFiles();
    } catch (e) {
      mds = [];
    }
    for (const md of mds) {
      try {
        let changed = false;
        await app.vault.process(md, (text) => {
          let next = text;
          for (const [oldPath, newPath] of rewrites) {
            if (!next.includes(oldPath)) continue;
            next = next.split(oldPath).join(newPath);
          }
          if (next !== text) {
            changed = true;
            return next;
          }
          return text;
        });
        if (changed) touched += 1;
      } catch (e) {
        /* 忽略单篇失败 */
      }
    }
  }

  if (moved.length) {
    const pad = (n: number) => String(n).padStart(2, "0");
    const now = new Date();
    const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const readme = normalizePath(`assets/整理记录-${day}.md`);
    const lines = [
      `# 附件整理 ${day}`,
      "",
      `移动 ${moved.length} 个附件到 assets/<年-月>/，改写 ${touched} 篇笔记中的带路径引用。`,
      "",
      "| 原位置 | 新位置 |",
      "|---|---|"
    ];
    for (const m of moved) lines.push(`| ${m.from} | ${m.to} |`);
    const existing = app.vault.getAbstractFileByPath(readme) as TFile | null;
    if (existing) {
      const oldText = await app.vault.read(existing);
      await app.vault.modify(existing, oldText + "\n\n" + lines.join("\n") + "\n");
    } else {
      await app.vault.create(readme, lines.join("\n") + "\n");
    }
  }

  return { moved, failed, touched };
}

/**
 * 通用附件上传入库：任意类型写入 assets/<年-月>/，返回文件。
 * 与图片工具同源，避免两套落盘逻辑。
 */
/**
 * 通用附件上传入库（v3.10 起内容寻址）：
 *   路径 = assets/<YY>/<MM>/<sha256 前 16 位>.<ext>
 *   同哈希已存在 → 直接复用，不重复写盘（去重）
 */
async function saveAttachment(
  app: App,
  input: ArrayBuffer | ArrayBufferView | Blob,
  opts?: { name?: string; date?: Date; ext?: string; root?: string; index?: HashIndex }
) {
  const o = opts || {};
  const name = o.name || `attachment-${Date.now()}`;
  const d = o.date || new Date();
  let bytes: Uint8Array;
  if (input instanceof ArrayBuffer) bytes = new Uint8Array(input);
  else if (ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  else if (input && typeof (input as Blob).arrayBuffer === "function") bytes = new Uint8Array(await (input as Blob).arrayBuffer());
  else throw new Error("无法识别的附件输入");

  const dot = name.lastIndexOf(".");
  const ext = (dot > 0 ? name.slice(dot + 1) : (o.ext || "bin")).toLowerCase();
  const res = await storeByHash(app, bytes, {
    ext,
    date: d,
    root: o.root,
    index: o.index
  });
  if (res.reused) {
    new Notice(`附件已存在（内容相同）：${res.path}`);
  }
  return { file: res.file, path: res.path, hash: res.hash, reused: res.reused };

}


/**
 * 执行去重：对每个重复组，
 *   1) 全库改写「带路径」的引用，指向正本
 *   2) 副本 vault.rename 归档到 4-存档/<日期>_重复附件/（移动不是删除，附 README）
 * 同名无路径的 wikilink（[[x.png]]）无需改动：副本移走后 Obsidian 自动解析到正本。
 */
async function applyDedupe(app: App, groups: DupGroup[], onProgress?: (done: number, total: number) => void) {
  const pad = (n: number) => String(n).padStart(2, "0");
  const now = new Date();
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const archiveDir = `4-存档/${day}_重复附件`;
  let done = 0;
  const moved: Array<{ from: string; to: string; kept: string }> = [];
  const failed: Array<{ file: string; error: string }> = [];
  const touchedNotes = new Set<string>();

  let mds: TFile[] = [];
  try {
    mds = app.vault.getMarkdownFiles();
  } catch (e) {
    mds = [];
  }

  const totalDups = groups.reduce((s2, g2) => s2 + g2.dups.length, 0);

  for (const g of groups) {
    const keepPath = g.keep.file.path;
    for (const dup of g.dups) {
      try {
        const dupPath = dup.file.path;
        const dupName = dup.file.name;

        // 1) 改写带路径引用
        for (const md of mds) {
          let text = "";
          try {
            text = await app.vault.read(md);
          } catch (e) {
            continue;
          }
          if (!text.includes(dupPath) && !text.includes("/" + dupName)) continue;
          let next = text;
          if (text.includes(dupPath)) {
            next = next.split(dupPath).join(keepPath);
          }
          // ![[dir/x.png]] 与 ![](dir/x.png) 形式：把指向副本目录的写法改指正本名
          if (next.includes("/" + dupName) && next.includes("[")) {
            const re = new RegExp(
              "(!?\\[\\[[^\\]\\n]*?/" + escapeRegExp(dupName) + "(\\|[^\\]\\n]*)?\\]\\])",
              "g"
            );
            next = next.replace(re, (m0) => {
              // 组内正本与副本同名：只把路径段换成正本所在目录
              return m0.replace(/\/([^/\]\[|]*)$/, "/" + dupName);
            });
          }
          if (next !== text) {
            try {
              await app.vault.modify(md, next);
              touchedNotes.add(md.path);
            } catch (e) {
              /* 单篇失败继续 */
            }
          }
        }

        // 2) 副本归档
        if (!app.vault.getAbstractFileByPath(archiveDir)) {
          await app.vault.createFolder(archiveDir);
        }
        let dest = archiveDir + "/" + dupName;
        if (app.vault.getAbstractFileByPath(dest)) {
          dest = archiveDir + "/" + now.getTime() + "-" + dupName;
        }
        await app.vault.rename(dup.file, dest);
        moved.push({ from: dupPath, to: dest, kept: keepPath });
        done += 1;
        if (onProgress) onProgress(done, totalDups);
      } catch (e: unknown) {
        failed.push({ file: dup.file.path, error: e instanceof Error ? e.message : String(e) });
      }
    }
  }

  if (moved.length) {
    const readme = archiveDir + "/README.md";
    const lines = [
      "# " + day + " 重复附件归档（SHA-256 去重）",
      "",
      "按内容哈希判定重复：保留引用最多的那份为正本，其余移入本目录。",
      "共归档 " + moved.length + " 个重复副本" +
        (touchedNotes.size ? "，改写 " + touchedNotes.size + " 篇笔记的引用" : "") + "。",
      "",
      "| 重复副本 | 归档位置 | 保留正本 |",
      "|---|---|---|"
    ];
    for (const m of moved) lines.push("| " + m.from + " | " + m.to + " | " + m.kept + " |");
    const existing = app.vault.getAbstractFileByPath(readme) as TFile | null;
    if (existing) {
      const old = await app.vault.read(existing);
      await app.vault.modify(existing, old + "\n\n---\n\n" + lines.join("\n") + "\n");
    } else {
      await app.vault.create(readme, lines.join("\n") + "\n");
    }
  }

  return { moved, failed, touched: touchedNotes.size };
}

function escapeRegExp(s: string): string {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}


/**
 * 转码残留清理：批量转 AVIF/WebP 时生成的成对文件（同 basename 的
 * png/jpg/jpeg 与 avif/webp），引用还挂在旧格式上，新格式成了孤儿。
 * 闭环：引用改写到新格式 → 旧原件归档到 4-存档/<日期>_转码原件/。
 */
async function cleanupConvertPairs(app: App, onProgress?: (done: number, total: number) => void) {
  const OLD_EXTS = new Set(["png", "jpg", "jpeg"]);
  const NEW_EXTS = new Set(["avif", "webp"]);
  let files: TFile[] = [];
  try {
    files = app.vault.getFiles();
  } catch (e) {
    return { pairs: [], moved: [], touched: 0 };
  }
  // basename → 两种格式文件
  interface PairEntry { file: TFile; ext: string }
  const byBase = new Map<string, PairEntry[]>();
  for (const f of files) {
    const ext = String(f.extension || "").toLowerCase();
    if (!OLD_EXTS.has(ext) && !NEW_EXTS.has(ext)) continue;
    if (f.path.startsWith("4-存档/")) continue;
    const key = f.parent ? f.parent.path + "/" + f.basename : f.basename;
    if (!byBase.has(key)) byBase.set(key, []);
    byBase.get(key)!.push({ file: f, ext });
  }

  interface ConvertPair { dir: string; basename: string; old: PairEntry; fresh: PairEntry }
  const pairs: ConvertPair[] = [];
  for (const [key, list] of byBase) {
    if (list.length < 2) continue;
    const olds = list.filter((x) => OLD_EXTS.has(x.ext));
    const news = list.filter((x) => NEW_EXTS.has(x.ext));
    if (olds.length === 1 && news.length >= 1) {
      pairs.push({ dir: key.split("/").slice(0, -1).join("/"), basename: key.split("/").pop() || "", old: olds[0], fresh: news[0] });
    }
  }

  const pad = (n: number) => String(n).padStart(2, "0");
  const now = new Date();
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const archiveDir = `4-存档/${day}_转码原件`;
  const moved: Array<{ from: string; to: string; refMigrated: boolean; now: string }> = [];
  const touchedNotes = new Set<string>();

  let mds: TFile[] = [];
  try {
    mds = app.vault.getMarkdownFiles();
  } catch (e) {
    mds = [];
  }

  let done = 0;
  for (const pair of pairs) {
    try {
      const oldName = pair.old.file.name;
      const newName = pair.fresh.file.name;
      let processed = false;
      for (const md of mds) {
        let text = "";
        try {
          text = await app.vault.read(md);
        } catch (e) {
          continue;
        }
        if (!text.includes(oldName)) continue;
        const next = text.split(oldName).join(newName);
        if (next !== text) {
          try {
            await app.vault.modify(md, next);
            touchedNotes.add(md.path);
          } catch (e) {
            /* 单篇失败继续 */
          }
          processed = true;
        }
      }

      if (!app.vault.getAbstractFileByPath(archiveDir)) {
        await app.vault.createFolder(archiveDir);
      }
      let dest = `${archiveDir}/${oldName}`;
      if (app.vault.getAbstractFileByPath(dest)) {
        dest = `${archiveDir}/${now.getTime()}-${oldName}`;
      }
      await app.vault.rename(pair.old.file, dest);
      moved.push({ from: pair.old.file.path, to: dest, refMigrated: processed, now: newName });
      done += 1;
      if (onProgress) onProgress(done, pairs.length);
    } catch (e) {
      /* 单对失败继续 */
    }
  }

  if (moved.length) {
    const readme = `${archiveDir}/README.md`;
    const lines = [
      `# ${day} 转码原件归档`,
      "",
      `批量转 AVIF/WebP 后的旧格式原件（引用已改写到新格式）。共 ${moved.length} 个。`,
      "",
      "| 原件 | 归档位置 | 引用已改到 |",
      "|---|---|---|"
    ];
    for (const m of moved) lines.push(`| ${m.from} | ${m.to} | ${m.refMigrated ? m.now : "(原本无引用)"} |`);
    if (!app.vault.getAbstractFileByPath(readme)) {
      await app.vault.create(readme, lines.join("\n") + "\n");
    }
  }

  return { pairs, moved, touched: touchedNotes.size };
}

export {
  cleanupConvertPairs,
  applyDedupe,
  planOrganize,
  applyOrganize,
  saveAttachment,
  ATTACHMENT_EXTS,
  extractAttachmentRefs,
  auditVault,
  archiveOrphans
};
