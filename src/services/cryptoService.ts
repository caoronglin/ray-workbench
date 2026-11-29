"use strict";

import { Modal, Notice, Setting, type App, type TFile } from "obsidian";

/**
 * Markdown 认证加密与混淆存储模块（AES-256-GCM + PBKDF2-HMAC-SHA256，210,000 次迭代）：
 *   - 落盘格式：YAML frontmatter 标注 `owb_encrypted: true` + ```owb-vault-cipher 密文块
 *   - 即使他人直接打开原始 .md 文件，也只能看到随机盐 + 认证密文，无法窥见任何明文
 *   - 与 Go 端 `go-engine/internal/vaultcrypto` 协议格式 100% 互通（版本 v1）
 *   - 严格按需懒加载：仅在调用加密/解密命令时加载
 */

const CIPHER_FENCE = "owb-vault-cipher";
const PBKDF2_ITERS = 210_000;
const CIPHER_BLOCK_RE = /```owb-vault-cipher\r?\n([\s\S]*?)\r?\n```/;

export interface CipherPayloadV1 {
  v: 1;
  alg: "AES-256-GCM";
  kdf: "PBKDF2-SHA256";
  iter: number;
  salt: string;  // base64 (16 bytes)
  nonce: string; // base64 (12 bytes)
  ct: string;    // base64 (ciphertext + 16-byte GCM auth tag)
}

function getSubtle(): SubtleCrypto {
  const c = (globalThis as any).crypto || require("node:crypto").webcrypto;
  if (!c || !c.subtle) throw new Error("当前运行环境不支持 WebCrypto SubtleCrypto");
  return c.subtle;
}

function getRandomBytes(len: number): Uint8Array {
  const buf = new Uint8Array(len);
  const c = (globalThis as any).crypto || require("node:crypto").webcrypto;
  c.getRandomValues(buf);
  return buf;
}

function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(b64, "base64"));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveAesKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const subtle = getSubtle();
  const baseKey = await subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return subtle.deriveKey(
    { name: "PBKDF2", salt: salt as unknown as BufferSource, iterations, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

/** 判断笔记是否已是加密混淆状态 */
export function isEncryptedMarkdown(markdown: string): boolean {
  return CIPHER_BLOCK_RE.test(String(markdown || ""));
}

/** 将明文 Markdown 加密为混淆密文块格式 */
export async function encryptMarkdown(plaintext: string, passphrase: string, iter = PBKDF2_ITERS): Promise<string> {
  if (!passphrase || passphrase.length < 4) {
    throw new Error("加密口令长度至少需要 4 位");
  }
  const salt = getRandomBytes(16);
  const nonce = getRandomBytes(12);
  const key = await deriveAesKey(passphrase, salt, iter);
  const subtle = getSubtle();
  const ctBuf = await subtle.encrypt(
    { name: "AES-GCM", iv: nonce as unknown as BufferSource },
    key,
    new TextEncoder().encode(plaintext)
  );
  const payload: CipherPayloadV1 = {
    v: 1,
    alg: "AES-256-GCM",
    kdf: "PBKDF2-SHA256",
    iter,
    salt: toBase64(salt),
    nonce: toBase64(nonce),
    ct: toBase64(new Uint8Array(ctBuf))
  };
  const encoded = toBase64(new TextEncoder().encode(JSON.stringify(payload)));
  const wrapped = encoded.replace(/(.{72})/g, "$1\n").trim();
  return [
    "---",
    "owb_encrypted: true",
    "owb_cipher_version: 1",
    "---",
    "",
    "> 🔒 此笔记已通过 Obsidian Workbench AES-256-GCM 认证加密混淆。请执行「解密当前笔记」命令恢复明文。",
    "",
    `\`\`\`${CIPHER_FENCE}`,
    wrapped,
    "```",
    ""
  ].join("\n");
}

/** 将加密混淆的 Markdown 解密还原为原始明文 */
export async function decryptMarkdown(encryptedMd: string, passphrase: string): Promise<string> {
  const m = String(encryptedMd || "").match(CIPHER_BLOCK_RE);
  if (!m) throw new Error("当前文档不包含有效的 owb-vault-cipher 加密块");
  const compact = m[1].replace(/\s+/g, "");
  let payload: CipherPayloadV1;
  try {
    payload = JSON.parse(new TextDecoder().decode(fromBase64(compact))) as CipherPayloadV1;
  } catch {
    throw new Error("密文块格式损坏，无法解析");
  }
  if (payload.v !== 1 || payload.alg !== "AES-256-GCM") {
    throw new Error(`不支持的密文版本或算法：v${payload.v}`);
  }
  const salt = fromBase64(payload.salt);
  const nonce = fromBase64(payload.nonce);
  const ct = fromBase64(payload.ct);
  const key = await deriveAesKey(passphrase, salt, payload.iter || PBKDF2_ITERS);
  const subtle = getSubtle();
  try {
    const ptBuf = await subtle.decrypt(
      { name: "AES-GCM", iv: nonce as unknown as BufferSource },
      key,
      ct as unknown as BufferSource
    );
    return new TextDecoder().decode(ptBuf);
  } catch {
    throw new Error("解密失败：口令错误或密文已被篡改");
  }
}

/** 交互式口令输入弹窗（原生 Modal，绝不使用 window.prompt） */
function askPassphrase(app: App, title: string, confirmSecond = false): Promise<string | null> {
  return new Promise((resolve) => {
    let pass1 = "";
    let pass2 = "";
    let settled = false;
    const modal = new Modal(app);
    modal.titleEl.setText(title);
    const finish = (v: string | null) => {
      if (settled) return;
      settled = true;
      modal.close();
      resolve(v);
    };

    new Setting(modal.contentEl).setName("口令").addText((t) => {
      t.inputEl.type = "password";
      t.setPlaceholder("输入加密/解密口令（至少 4 位）").onChange((v) => { pass1 = v; });
    });
    if (confirmSecond) {
      new Setting(modal.contentEl).setName("确认口令").addText((t) => {
        t.inputEl.type = "password";
        t.setPlaceholder("再次输入以确认").onChange((v) => { pass2 = v; });
      });
    }
    new Setting(modal.contentEl)
      .addButton((b) =>
        b.setCta().setButtonText("确定").onClick(() => {
          if (pass1.length < 4) {
            new Notice("口令至少需要 4 位");
            return;
          }
          if (confirmSecond && pass1 !== pass2) {
            new Notice("两次输入的口令不一致");
            return;
          }
          finish(pass1);
        })
      )
      .addButton((b) => b.setButtonText("取消").onClick(() => finish(null)));

    modal.onClose = () => { if (!settled) { settled = true; resolve(null); } };
    modal.open();
  });
}

/** 一键加密或解密当前活动 Markdown 笔记（原子写入 vault.process） */
export async function toggleEncryptActiveNote(app: App): Promise<boolean> {
  const file: TFile | null = app.workspace.getActiveFile();
  if (!file || file.extension !== "md") {
    new Notice("请先打开一篇 Markdown 笔记");
    return false;
  }
  const raw = await app.vault.read(file);
  const encrypted = isEncryptedMarkdown(raw);
  const pass = await askPassphrase(app, encrypted ? `解密笔记：${file.basename}` : `加密混淆笔记：${file.basename}`, !encrypted);
  if (!pass) return false;

  try {
    const next = encrypted ? await decryptMarkdown(raw, pass) : await encryptMarkdown(raw, pass);
    await app.vault.process(file, () => next);
    new Notice(encrypted ? `🔓 已解密恢复明文：${file.basename}` : `🔒 已加密混淆落盘：${file.basename}`, 5000);
    return true;
  } catch (err) {
    new Notice((err as Error)?.message || "加解密失败", 6000);
    return false;
  }
}
