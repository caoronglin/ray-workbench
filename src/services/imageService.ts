"use strict";

import { ensureVaultFolder } from "../utils";

import { normalizePath, Notice, type App, type TFile } from "obsidian";
import { storeByHash, type HashIndex } from "./hashService";

// AVIF 为默认输出格式（体积最小、Obsidian/Chromium 原生支持）
const DEFAULT_FORMAT = "avif";
const SUPPORTED_OUT = ["avif", "webp", "jpeg", "jpg", "png"];

let sharpModule: any; // undefined = 未探测, null = 不可用
let sharpError = "";
let pluginDir = ""; // 由 main.js 用 manifest.dir 注入（绝对路径）

/**
 * 注入插件绝对目录。Obsidian 的 require 解析基址不一定是插件目录，
 * 因此除常规 require 外，再用绝对路径兜底定位本地安装的 sharp。
 */
function setPluginDir(dir: string): void {
  pluginDir = String(dir || "");
  sharpModule = undefined; // 允许重探
}

function loadSharp(): any {
  if (sharpModule !== undefined) return sharpModule;
  const attempts: Array<() => any> = [];
  // 1) 常规解析（插件目录有 node_modules 时通常可命中）
  attempts.push(() => require("sharp"));
  // 2) 绝对路径兜底（必须是绝对路径，否则打包器会当相对模块解析并抛错）
  if (pluginDir && pluginDir.startsWith("/")) {
    attempts.push(() => {
      const nodePath = require("path") as typeof import("path");
      return require(nodePath.join(pluginDir, "node_modules", "sharp"));
    });
  }
  for (const attempt of attempts) {
    try {
      sharpModule = attempt();
      sharpError = "";
      return sharpModule;
    } catch (e) {
      sharpError = String((e && (e as Error).message) || e);
    }
  }
  sharpModule = null;
  return sharpModule;
}

function engineInfo(): {
  engine: "sharp" | "canvas";
  sharpVersion: string | null;
  libvips: string | null;
  formats: string[];
  error: string;
} {
  const sharp = loadSharp();
  return {
    engine: sharp ? "sharp" : "canvas",
    sharpVersion: sharp ? (sharp.versions ? sharp.versions.sharp : "unknown") : null,
    libvips: sharp && sharp.versions ? sharp.versions.vips : null,
    formats: sharp
      ? Object.keys(sharp.format || {}).filter((k) => sharp.format[k].output && sharp.format[k].output.buffer)
      : ["webp", "jpeg", "png"],
    error: sharpError
  };
}

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  avif: "image/avif",
  gif: "image/gif",
  bmp: "image/bmp",
  svg: "image/svg+xml"
};

function extOf(name: string): string {
  const i = String(name).lastIndexOf(".");
  return i < 0 ? "" : name.slice(i + 1).toLowerCase();
}

function baseOf(name: string): string {
  const i = String(name).lastIndexOf(".");
  return i < 0 ? name : name.slice(0, i);
}

/**
 * 归档目录：assets/<YYYY-MM>/（对齐 AGENTS.md「assets 是全库附件落盘位置」）
 */
function assetDirFor(date?: Date): string {
  const d = date || new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `assets/${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

async function ensureFolder(app: App, dirPath: string): Promise<void> {
  return ensureVaultFolder(app, dirPath);
}

/**
 * 上传/粘贴的图片存档：写入 assets/<YYYY-MM>/，可选转格式与重命名。
 */
async function saveImage(
  app: App,
  input: string | ArrayBuffer | ArrayBufferView | Blob,
  opts?: { name?: string; format?: string; dir?: string; date?: Date; maxWidth?: number; quality?: number; index?: HashIndex }
): Promise<{ file: TFile; path: string; engine: string; bytes: number; hash: string; reused: boolean }> {
  const o = opts || {};
  const name = o.name || `pasted-${Date.now()}.png`;
  const targetExt = String(o.format || DEFAULT_FORMAT).toLowerCase();
  const dir = o.dir || assetDirFor(o.date);
  await ensureFolder(app, dir);

  let bytes: Uint8Array;
  if (typeof input === "string") {
    const comma = input.indexOf(",");
    const b64 = comma >= 0 ? input.slice(comma + 1) : input;
    const bin = atob(b64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } else if (input instanceof ArrayBuffer) {
    bytes = new Uint8Array(input);
  } else if (ArrayBuffer.isView(input)) {
    bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  } else if (input && typeof (input as Blob).arrayBuffer === "function") {
    bytes = new Uint8Array(await (input as Blob).arrayBuffer());
  } else {
    throw new Error("无法识别的图片输入类型");
  }

  let outBytes = bytes;
  let outExt = extOf(name) || "png";
  let engine = "none";

  const needConvert = targetExt !== extOf(name);
  const needResize = Boolean(o.maxWidth && o.maxWidth > 0);
  const needQuality = typeof o.quality === "number";
  if (needConvert || needResize || needQuality) {
    const conv = await convertBuffer(bytes, outExt, {
      format: targetExt,
      quality: o.quality,
      maxWidth: o.maxWidth
    });
    outBytes = conv.bytes;
    outExt = conv.ext;
    engine = conv.engine;
  }

  const stored = await storeByHash(app, outBytes, {
    ext: outExt,
    date: o.date,
    index: o.index
  });
  if (stored.reused) {
    new Notice(`图片内容已存在，复用：${stored.path}`);
  }
  return {
    file: stored.file,
    path: stored.path,
    engine,
    bytes: outBytes.length,
    hash: stored.hash,
    reused: stored.reused
  };
}

/**
 * 单缓冲转换：sharp 可用走 sharp，否则 canvas。
 */
async function convertBuffer(
  bytes: Uint8Array,
  srcExt: string,
  opts?: { format?: string; quality?: number; maxWidth?: number }
): Promise<{ bytes: Uint8Array; ext: string; engine: "sharp" | "canvas" }> {
  const o = opts || {};
  const format = String(o.format || srcExt || "png").toLowerCase();
  if (!SUPPORTED_OUT.includes(format)) throw new Error(`不支持的目标格式：${format}`);
  const ext = format === "jpg" ? "jpeg" : format;
  const sharp = loadSharp();

  if (sharp) {
    let pipe = sharp(Buffer.from(bytes), { failOn: "none" });
    if (o.maxWidth) pipe = pipe.resize({ width: o.maxWidth, withoutEnlargement: true });
    if (format === "webp") pipe = pipe.webp({ quality: o.quality == null ? 82 : o.quality });
    else if (format === "avif") pipe = pipe.avif({ quality: o.quality == null ? 60 : o.quality });
    else if (ext === "jpeg") pipe = pipe.jpeg({ quality: o.quality == null ? 85 : o.quality, mozjpeg: true });
    else if (format === "png") pipe = pipe.png({ compressionLevel: 9 });
    const buf = await pipe.toBuffer();
    return { bytes: new Uint8Array(buf), ext: format === "jpeg" ? "jpg" : format, engine: "sharp" };
  }

  if (typeof document === "undefined") throw new Error("当前环境无 Canvas，也无法加载 sharp");
  if (format === "avif") {
    throw new Error(
      "AVIF 需要 sharp（Canvas 无法编码 AVIF）。请执行：cd .obsidian/plugins/obsidian-workbench && pnpm add sharp，然后重启 Obsidian"
    );
  }
  const blobBytes = new Uint8Array(bytes.byteLength);
  blobBytes.set(bytes);
  const blob = new Blob([blobBytes], { type: MIME[srcExt] || "image/png" });
  const bitmap = await createImageBitmap(blob);
  const scale = o.maxWidth && bitmap.width > o.maxWidth ? o.maxWidth / bitmap.width : 1;
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, w, h);
  if (bitmap.close) bitmap.close();
  const mime = format === "webp" ? "image/webp" : format === "png" ? "image/png" : "image/jpeg";
  const outBlob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("canvas.toBlob 失败"))), mime, o.quality == null ? 0.85 : (o.quality > 1 ? Math.min(1, o.quality / 100) : Math.max(0.05, o.quality)))
  );
  const arr = new Uint8Array(await outBlob.arrayBuffer());
  return { bytes: arr, engine: "canvas", ext: format === "jpeg" ? "jpg" : format };
}

/**
 * 批量转换库内图片。
 */
async function convertFiles(
  app: App,
  files: TFile[],
  opts?: { format?: string; quality?: number; maxWidth?: number; skipSameFormat?: boolean; replace?: boolean },
  onProgress?: (done: number, total: number, path: string) => void
): Promise<Array<Record<string, any>>> {
  const o = opts || {};
  const results: Array<Record<string, any>> = [];
  let done = 0;
  for (const f of files) {
    done += 1;
    if (onProgress) onProgress(done, files.length, f.path);
    try {
      const srcExt = extOf(f.name);
      if (o.skipSameFormat && srcExt === (o.format || "").toLowerCase()) {
        results.push({ file: f, skipped: true, reason: "已是目标格式" });
        continue;
      }
      if (srcExt === "svg" || srcExt === "gif") {
        results.push({ file: f, skipped: true, reason: "矢量/动图不转换" });
        continue;
      }
      const buf = await app.vault.readBinary(f);
      const conv = await convertBuffer(new Uint8Array(buf), srcExt, o);
      const dir = f.parent ? f.parent.path : "";
      const outName = `${baseOf(f.name)}.${conv.ext}`;
      let outPath = normalizePath(dir ? `${dir}/${outName}` : outName);
      if (app.vault.getAbstractFileByPath(outPath) && outPath !== f.path) {
        outPath = normalizePath(dir ? `${dir}/${baseOf(f.name)}-${Date.now()}.${conv.ext}` : `${baseOf(f.name)}-${Date.now()}.${conv.ext}`);
      }
      const sliceBuf = conv.bytes.buffer.slice(conv.bytes.byteOffset, conv.bytes.byteOffset + conv.bytes.byteLength) as ArrayBuffer;
      const created = await app.vault.createBinary(outPath, sliceBuf);
      if (o.replace && outPath !== f.path) {
        try {
          const mds = app.vault.getMarkdownFiles();
          for (const md of mds) {
            await app.vault.process(md, (raw) => {
              if (!raw.includes(f.path) && !raw.includes(f.name)) return raw;
              return raw.split(f.path).join(outPath).split(`[[${f.name}]]`).join(`[[${created.name}]]`);
            });
          }
        } catch { /* ignore rewrite error */ }
      }
      results.push({
        file: f,
        created,
        engine: conv.engine,
        from: buf.byteLength,
        to: conv.bytes.length,
        saved: buf.byteLength - conv.bytes.length
      });
    } catch (e) {
      results.push({ file: f, error: String((e && (e as Error).message) || e) });
    }
  }
  return results;
}

/**
 * 收集库内可转换的图片文件。
 */
function collectImages(app: App, folderPrefix?: string): TFile[] {
  const prefix = (folderPrefix || "").replace(/^\/+|\/+$/g, "");
  const cfgDir = (app && app.vault && app.vault.configDir) || ".obsidian";
  return app.vault.getFiles().filter((f) => {
    if (f.path.startsWith("4-存档/") || f.path.startsWith(cfgDir + "/")) return false;
    const e = f.extension.toLowerCase();
    if (!["png", "jpg", "jpeg", "webp", "avif", "bmp"].includes(e)) return false;
    if (prefix && !(f.path === prefix || f.path.startsWith(prefix + "/"))) return false;
    return true;
  });
}

export {
  DEFAULT_FORMAT,
  SUPPORTED_OUT,
  setPluginDir,
  loadSharp,
  engineInfo,
  assetDirFor,
  saveImage,
  convertBuffer,
  convertFiles,
  collectImages,
  extOf,
  baseOf
};
