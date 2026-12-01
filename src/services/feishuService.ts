"use strict";

import { normalizePath, requestUrl, type App, type TFile } from "obsidian";
import { formatDate } from "../utils";

const crypto = require("crypto") as typeof import("crypto");

/**
 * 飞书（Feishu / Lark）开放平台与自定义机器人集成服务。
 *
 * 支持能力：
 *  1. 自建应用 tenant_access_token 自动获取与缓存刷新
 *  2. 自定义机器人 Webhook（支持 HMAC-SHA256 签名校验）与互动卡片消息推送
 *  3. 笔记 <-> 飞书云文档 (Docx v1) 双向同步，并在笔记 frontmatter 回写 feishu_doc_id / feishu_url
 *  4. 飞书多维表格 (Bitable) 记录拉取并生成本地 Markdown 表格
 *  5. 与工作台/番茄钟/Git 联动：一键推送每日知识简报与 Git 同步摘要卡片
 */

const FEISHU_API = "https://open.feishu.cn/open-apis";

export interface FeishuSettings {
  feishuAppId?: string;
  feishuAppSecret?: string;
  feishuWebhookUrl?: string;
  feishuWebhookSecret?: string;
  feishuDefaultChatId?: string;
  feishuSyncFolder?: string;
  feishuBitableAppToken?: string;
  feishuBitableTableId?: string;
}

export type FeishuRequester = (req: {
  url: string;
  method: "GET" | "POST" | "PUT" | "PATCH";
  headers?: Record<string, string>;
  body?: string;
}) => Promise<{ status: number; json: any; text: string }>;

export function defaultRequester(): FeishuRequester {
  return async (req) => {
    const res = await requestUrl({
      url: req.url,
      method: req.method,
      headers: req.headers,
      body: req.body,
      throw: false
    });
    let json: any = null;
    try {
      json = res.json ?? JSON.parse(res.text || "{}");
    } catch {
      json = null;
    }
    return { status: res.status, json, text: res.text || "" };
  };
}

let cachedToken: { appId: string; token: string; expiresAt: number } | null = null;

export function clearTokenCache(): void {
  cachedToken = null;
}

/** 计算飞书自定义机器人 Webhook 签名：Base64(HMAC-SHA256("", timestamp + "\n" + secret)) */
export function signWebhookPayload(secret: string, timestampSec: number | string): string {
  const stringToSign = `${timestampSec}\n${secret}`;
  return crypto.createHmac("sha256", stringToSign).digest("base64");
}

/** 获取飞书自建应用 tenant_access_token（带缓存，提前 5 分钟刷新） */
export async function getTenantAccessToken(
  settings: FeishuSettings,
  requester: FeishuRequester = defaultRequester()
): Promise<string> {
  const appId = String(settings.feishuAppId || "").trim();
  const appSecret = String(settings.feishuAppSecret || "").trim();
  if (!appId || !appSecret) {
    throw new Error("请先在设置中配置飞书 App ID 与 App Secret");
  }
  const now = Date.now();
  if (cachedToken && cachedToken.appId === appId && cachedToken.expiresAt - now > 300_000) {
    return cachedToken.token;
  }
  const res = await requester({
    url: `${FEISHU_API}/auth/v3/tenant_access_token/internal`,
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret })
  });
  const data = res.json || {};
  if (res.status >= 400 || data.code !== 0 || !data.tenant_access_token) {
    throw new Error(`获取飞书 Token 失败：${data.msg || res.status}`);
  }
  const expireSec = Number(data.expire) || 7200;
  cachedToken = {
    appId,
    token: data.tenant_access_token,
    expiresAt: now + expireSec * 1000
  };
  return cachedToken.token;
}

/** 构建飞书互动卡片 JSON */
export function buildInteractiveCard(
  title: string,
  markdownContent: string,
  template: "blue" | "green" | "orange" | "purple" = "blue"
): Record<string, unknown> {
  return {
    config: { wide_screen_mode: true },
    header: {
      template,
      title: { tag: "plain_text", content: title }
    },
    elements: [
      {
        tag: "markdown",
        content: markdownContent
      },
      {
        tag: "note",
        elements: [{ tag: "plain_text", content: `来自 Obsidian Workbench · ${formatDate(new Date(), "YYYY-MM-DD HH:mm")}` }]
      }
    ]
  };
}

/** 通过自定义机器人 Webhook 发送互动卡片 */
export async function sendWebhookCard(
  settings: FeishuSettings,
  title: string,
  markdownContent: string,
  template: "blue" | "green" | "orange" | "purple" = "blue",
  requester: FeishuRequester = defaultRequester()
): Promise<void> {
  const url = String(settings.feishuWebhookUrl || "").trim();
  if (!url) throw new Error("请先在设置中填写飞书机器人 Webhook URL");

  const payload: Record<string, unknown> = {
    msg_type: "interactive",
    card: buildInteractiveCard(title, markdownContent, template)
  };

  const secret = String(settings.feishuWebhookSecret || "").trim();
  if (secret) {
    const ts = Math.floor(Date.now() / 1000);
    payload.timestamp = String(ts);
    payload.sign = signWebhookPayload(secret, ts);
  }

  const res = await requester({
    url,
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(payload)
  });
  const data = res.json || {};
  if (res.status >= 400 || (data.code !== undefined && data.code !== 0 && data.StatusCode !== 0)) {
    throw new Error(`飞书 Webhook 推送失败：${data.msg || data.StatusMessage || res.status}`);
  }
}

/** 通过自建应用向指定群聊发送互动卡片 */
export async function sendAppCard(
  settings: FeishuSettings,
  chatId: string,
  title: string,
  markdownContent: string,
  template: "blue" | "green" | "orange" | "purple" = "blue",
  requester: FeishuRequester = defaultRequester()
): Promise<string> {
  const target = String(chatId || settings.feishuDefaultChatId || "").trim();
  if (!target) throw new Error("请提供飞书群聊 chat_id（或在设置中配置默认 Chat ID）");
  const token = await getTenantAccessToken(settings, requester);
  const res = await requester({
    url: `${FEISHU_API}/im/v1/messages?receive_id_type=chat_id`,
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8"
    },
    body: JSON.stringify({
      receive_id: target,
      msg_type: "interactive",
      content: JSON.stringify(buildInteractiveCard(title, markdownContent, template))
    })
  });
  const data = res.json || {};
  if (res.status >= 400 || data.code !== 0) {
    throw new Error(`飞书群消息发送失败：${data.msg || res.status}`);
  }
  return data.data?.message_id || "";
}

/** 统一推送入口：优先使用 Webhook，若未配置则回退自建应用群消息 */
export async function notifyFeishu(
  settings: FeishuSettings,
  title: string,
  markdownContent: string,
  template: "blue" | "green" | "orange" | "purple" = "blue",
  requester: FeishuRequester = defaultRequester()
): Promise<string> {
  if (String(settings.feishuWebhookUrl || "").trim()) {
    await sendWebhookCard(settings, title, markdownContent, template, requester);
    return "webhook";
  }
  if (String(settings.feishuAppId || "").trim() && String(settings.feishuDefaultChatId || "").trim()) {
    await sendAppCard(settings, settings.feishuDefaultChatId!, title, markdownContent, template, requester);
    return "app_im";
  }
  throw new Error("未配置飞书 Webhook 或自建应用默认群聊 ID");
}

/** 将 Markdown 正文转换为飞书 Docx v1 Block 节点数组 */
export function markdownToFeishuBlocks(mdText: string): Array<Record<string, unknown>> {
  const body = String(mdText || "").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const lines = body.split(/\r?\n/);
  const blocks: Array<Record<string, unknown>> = [];

  const textBlock = (blockType: number, key: string, content: string, extra?: Record<string, unknown>) => ({
    block_type: blockType,
    [key]: {
      elements: [{ text_run: { content } }],
      ...(extra || {})
    }
  });

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // 代码块 -> block_type 14 (code)
    if (line.startsWith("```")) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      blocks.push(textBlock(14, "code", codeLines.join("\n")));
      continue;
    }

    // 标题 #..###### -> block_type 3..8 (heading1..heading6)
    const h = line.match(/^(#{1,6})\s+(.+)$/);
    if (h) {
      const lvl = h[1].length;
      blocks.push(textBlock(2 + lvl, `heading${lvl}`, h[2].trim()));
      i++;
      continue;
    }

    // 无序列表 -> block_type 12 (bullet)
    if (/^\s*[-*+]\s+/.test(line)) {
      blocks.push(textBlock(12, "bullet", line.replace(/^\s*[-*+]\s+/, "")));
      i++;
      continue;
    }

    // 有序列表 -> block_type 13 (ordered)
    if (/^\s*\d+\.\s+/.test(line)) {
      blocks.push(textBlock(13, "ordered", line.replace(/^\s*\d+\.\s+/, "")));
      i++;
      continue;
    }

    // 引用 -> block_type 15 (quote)
    if (line.startsWith(">")) {
      blocks.push(textBlock(15, "quote", line.replace(/^>\s?/, "")));
      i++;
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    // 普通文本段落 -> block_type 2 (text)
    blocks.push(textBlock(2, "text", line));
    i++;
  }

  return blocks;
}

/** 将 Obsidian 笔记推送创建为飞书云文档，并在 frontmatter 回写 feishu_doc_id / feishu_url */
export async function pushNoteToFeishuDoc(
  app: App,
  file: TFile,
  settings: FeishuSettings,
  requester: FeishuRequester = defaultRequester()
): Promise<{ documentId: string; url: string; blockCount: number }> {
  const token = await getTenantAccessToken(settings, requester);
  const content = await app.vault.read(file);

  // 1. 创建文档
  const createRes = await requester({
    url: `${FEISHU_API}/docx/v1/documents`,
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8"
    },
    body: JSON.stringify({ title: file.basename })
  });
  const createData = createRes.json || {};
  if (createRes.status >= 400 || createData.code !== 0 || !createData.data?.document?.document_id) {
    throw new Error(`创建飞书文档失败：${createData.msg || createRes.status}`);
  }
  const docId: string = createData.data.document.document_id;
  const docUrl = `https://feishu.cn/docx/${docId}`;

  // 2. 分批写入 Blocks（飞书单次限制 50 个子块）
  const blocks = markdownToFeishuBlocks(content);
  for (let i = 0; i < blocks.length; i += 40) {
    const chunk = blocks.slice(i, i + 40);
    const blkRes = await requester({
      url: `${FEISHU_API}/docx/v1/documents/${docId}/blocks/${docId}/children`,
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=utf-8"
      },
      body: JSON.stringify({ children: chunk })
    });
    const blkData = blkRes.json || {};
    if (blkRes.status >= 400 || blkData.code !== 0) {
      throw new Error(`写入飞书文档内容失败：${blkData.msg || blkRes.status}`);
    }
  }

  // 3. 原子回写 frontmatter 关联
  if (app.fileManager && typeof app.fileManager.processFrontMatter === "function") {
    await app.fileManager.processFrontMatter(file, (fm) => {
      fm.feishu_doc_id = docId;
      fm.feishu_url = docUrl;
    });
  } else {
    await app.vault.process(file, (raw) => {
      const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
      if (fmMatch) {
        const fmLines = fmMatch[1]
          .split(/\r?\n/)
          .filter((l) => !l.startsWith("feishu_doc_id:") && !l.startsWith("feishu_url:"));
        fmLines.push(`feishu_doc_id: ${docId}`, `feishu_url: ${docUrl}`);
        return `---\n${fmLines.join("\n")}\n---\n` + raw.slice(fmMatch[0].length);
      }
      return `---\nfeishu_doc_id: ${docId}\nfeishu_url: ${docUrl}\n---\n\n` + raw;
    });
  }

  return { documentId: docId, url: docUrl, blockCount: blocks.length };
}

/** 从 URL 或 ID 提取飞书 Docx Token */
export function extractFeishuDocToken(input: string): string {
  const s = String(input || "").trim();
  const m = s.match(/\/(?:docx|docs|wiki)\/([a-zA-Z0-9]+)/);
  return m ? m[1] : s;
}

/** 从飞书云文档拉取正文并保存为本地 Markdown 笔记 */
export async function pullFeishuDocToVault(
  app: App,
  docInput: string,
  settings: FeishuSettings,
  requester: FeishuRequester = defaultRequester()
): Promise<{ file: TFile; title: string }> {
  const docId = extractFeishuDocToken(docInput);
  if (!docId) throw new Error("请输入有效的飞书云文档链接或 Document ID");
  const token = await getTenantAccessToken(settings, requester);

  const metaRes = await requester({
    url: `${FEISHU_API}/docx/v1/documents/${docId}`,
    method: "GET",
    headers: { Authorization: `Bearer ${token}` }
  });
  const metaData = metaRes.json || {};
  if (metaRes.status >= 400 || metaData.code !== 0) {
    throw new Error(`获取飞书文档元信息失败：${metaData.msg || metaRes.status}`);
  }
  const title = String(metaData.data?.document?.title || docId).replace(/[\\/:*?"<>|]/g, "_");

  const rawRes = await requester({
    url: `${FEISHU_API}/docx/v1/documents/${docId}/raw_content`,
    method: "GET",
    headers: { Authorization: `Bearer ${token}` }
  });
  const rawData = rawRes.json || {};
  if (rawRes.status >= 400 || rawData.code !== 0) {
    throw new Error(`拉取飞书文档正文失败：${rawData.msg || rawRes.status}`);
  }

  const folder = normalizePath(settings.feishuSyncFolder || "vault/飞书文档");
  if (folder && !app.vault.getAbstractFileByPath(folder)) {
    await app.vault.createFolder(folder);
  }
  const targetPath = normalizePath(`${folder}/${title}.md`);
  const mdContent = [
    "---",
    `title: ${title}`,
    `feishu_doc_id: ${docId}`,
    `feishu_url: https://feishu.cn/docx/${docId}`,
    `synced_at: ${formatDate(new Date(), "YYYY-MM-DD HH:mm")}`,
    "---",
    "",
    `# ${title}`,
    "",
    String(rawData.data?.content || "")
  ].join("\n");

  const existing = app.vault.getAbstractFileByPath(targetPath);
  let file: TFile;
  if (existing && !(existing as any).children) {
    await app.vault.modify(existing as TFile, mdContent);
    file = existing as TFile;
  } else {
    file = await app.vault.create(targetPath, mdContent);
  }
  return { file, title };
}

/** 拉取飞书多维表格 (Bitable) 记录并同步为本地 Markdown 表格笔记 */
export async function syncBitableToMarkdown(
  app: App,
  appToken: string,
  tableId: string,
  settings: FeishuSettings,
  requester: FeishuRequester = defaultRequester()
): Promise<{ file: TFile; rowCount: number }> {
  const cleanApp = String(appToken || settings.feishuBitableAppToken || "").trim();
  const cleanTable = String(tableId || settings.feishuBitableTableId || "").trim();
  if (!cleanApp || !cleanTable) throw new Error("请填写多维表格 App Token 与 Table ID");

  const token = await getTenantAccessToken(settings, requester);
  const res = await requester({
    url: `${FEISHU_API}/bitable/v1/apps/${cleanApp}/tables/${cleanTable}/records?page_size=100`,
    method: "GET",
    headers: { Authorization: `Bearer ${token}` }
  });
  const data = res.json || {};
  if (res.status >= 400 || data.code !== 0) {
    throw new Error(`拉取飞书多维表格失败：${data.msg || res.status}`);
  }

  const items: Array<{ record_id: string; fields: Record<string, unknown> }> = data.data?.items || [];
  const colSet = new Set<string>();
  for (const item of items) {
    for (const k of Object.keys(item.fields || {})) colSet.add(k);
  }
  const cols = [...colSet];
  const mdLines = [
    "---",
    `feishu_bitable_app: ${cleanApp}`,
    `feishu_bitable_table: ${cleanTable}`,
    `synced_at: ${formatDate(new Date(), "YYYY-MM-DD HH:mm")}`,
    "---",
    "",
    `# 飞书多维表格同步 (${cleanTable})`,
    "",
    `> 共同步 ${items.length} 条记录`,
    ""
  ];
  if (cols.length) {
    mdLines.push(`| ${cols.join(" | ")} |`);
    mdLines.push(`| ${cols.map(() => "---").join(" | ")} |`);
    for (const it of items) {
      const row = cols.map((c) => {
        const v = (it.fields || {})[c];
        if (v == null) return "";
        if (typeof v === "object") return JSON.stringify(v).replace(/\|/g, "\\|");
        return String(v).replace(/\r?\n/g, " ").replace(/\|/g, "\\|");
      });
      mdLines.push(`| ${row.join(" | ")} |`);
    }
  }

  const folder = normalizePath(settings.feishuSyncFolder || "vault/飞书文档");
  if (folder && !app.vault.getAbstractFileByPath(folder)) {
    await app.vault.createFolder(folder);
  }
  const targetPath = normalizePath(`${folder}/bitable-${cleanTable}.md`);
  const existing = app.vault.getAbstractFileByPath(targetPath);
  const content = mdLines.join("\n") + "\n";
  let file: TFile;
  if (existing && !(existing as any).children) {
    await app.vault.modify(existing as TFile, content);
    file = existing as TFile;
  } else {
    file = await app.vault.create(targetPath, content);
  }
  return { file, rowCount: items.length };
}

export interface FeishuTaskItem {
  guid: string;
  summary: string;
  completed: boolean;
  dueDate: string | null;
}

export interface FeishuOkrItem {
  id: string;
  title: string;
  progress: number;
  keyResults: Array<{ content: string; progress: number }>;
}

/** 拉取飞书任务列表（Task v2） */
export async function listFeishuTasks(
  settings: FeishuSettings,
  requester: FeishuRequester = defaultRequester(),
  pageSize = 50
): Promise<FeishuTaskItem[]> {
  const token = await getTenantAccessToken(settings, requester);
  const res = await requester({
    url: `${FEISHU_API}/task/v2/tasks?page_size=${Math.max(1, Math.min(100, pageSize))}`,
    method: "GET",
    headers: { Authorization: `Bearer ${token}` }
  });
  const data = res.json || {};
  if (res.status >= 400 || data.code !== 0) {
    throw new Error(`拉取飞书任务失败：${data.msg || res.status}`);
  }
  const items = Array.isArray(data.data?.items) ? data.data.items : [];
  return items.map((t: any) => {
    let dueDate: string | null = null;
    const ts = t.due?.timestamp ? Number(t.due.timestamp) : 0;
    if (Number.isFinite(ts) && ts > 0) {
      const ms = ts > 1e12 ? ts : ts * 1000;
      dueDate = formatDate(new Date(ms), "YYYY-MM-DD");
    }
    return {
      guid: String(t.guid || t.id || ""),
      summary: String(t.summary || "").trim(),
      completed: Boolean(t.completed_at && t.completed_at !== "0"),
      dueDate
    };
  }).filter((t: FeishuTaskItem) => Boolean(t.summary));
}

/** 在飞书 Task v2 创建一条任务 */
export async function createFeishuTask(
  settings: FeishuSettings,
  summary: string,
  dueDate?: string,
  requester: FeishuRequester = defaultRequester()
): Promise<{ guid: string; summary: string }> {
  const clean = String(summary || "").trim();
  if (!clean) throw new Error("任务标题不能为空");
  const token = await getTenantAccessToken(settings, requester);
  const body: Record<string, unknown> = { summary: clean };
  if (dueDate && /^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    const ms = new Date(dueDate + "T18:00:00").getTime();
    if (Number.isFinite(ms)) body.due = { timestamp: String(ms), is_all_day: true };
  }
  const res = await requester({
    url: `${FEISHU_API}/task/v2/tasks`,
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8"
    },
    body: JSON.stringify(body)
  });
  const data = res.json || {};
  if (res.status >= 400 || data.code !== 0) {
    throw new Error(`创建飞书任务失败：${data.msg || res.status}`);
  }
  return {
    guid: String(data.data?.task?.guid || ""),
    summary: String(data.data?.task?.summary || clean)
  };
}

/** 将飞书未完成任务同步合并到本地任务清单（幂等去重） */
export async function syncFeishuTasksToVault(
  app: App,
  settings: FeishuSettings & { tasksPath?: string },
  requester: FeishuRequester = defaultRequester()
): Promise<{ file: TFile; added: number; total: number }> {
  const remote = await listFeishuTasks(settings, requester);
  const openTasks = remote.filter((t) => !t.completed);
  const targetPath = normalizePath(settings.tasksPath || "vault/任务.md");
  const dir = targetPath.includes("/") ? targetPath.slice(0, targetPath.lastIndexOf("/")) : "";
  if (dir && !app.vault.getAbstractFileByPath(dir)) {
    await app.vault.createFolder(dir);
  }
  let existing = app.vault.getAbstractFileByPath(targetPath) as TFile | null;
  let content = existing ? await app.vault.read(existing) : "---\ntags: [tasks]\n---\n\n# 任务\n\n";
  let added = 0;
  const newLines: string[] = [];
  for (const t of openTasks) {
    if (t.guid && content.includes(`feishu:${t.guid}`)) continue;
    if (content.includes(`] ${t.summary}`)) continue;
    const duePart = t.dueDate ? ` 📅 ${t.dueDate}` : "";
    const idTag = t.guid ? ` <!-- feishu:${t.guid} -->` : "";
    newLines.push(`- [ ] ${t.summary}${duePart}${idTag}`);
    added += 1;
  }
  if (newLines.length) {
    const next = `${content.replace(/\s*$/, "")}\n${newLines.join("\n")}\n`;
    if (existing) {
      await app.vault.modify(existing, next);
    } else {
      existing = await app.vault.create(targetPath, next);
    }
  } else if (!existing) {
    existing = await app.vault.create(targetPath, content);
  }
  return { file: existing, added, total: openTasks.length };
}

/** 拉取飞书 OKR 列表（需应用具备 okr:okr:readonly 权限） */
export async function listFeishuOkrs(
  settings: FeishuSettings,
  userId = "me",
  requester: FeishuRequester = defaultRequester()
): Promise<FeishuOkrItem[]> {
  const token = await getTenantAccessToken(settings, requester);
  const uid = encodeURIComponent(String(userId || "me").trim() || "me");
  const res = await requester({
    url: `${FEISHU_API}/okr/v1/users/${uid}/okrs?offset=0&limit=10`,
    method: "GET",
    headers: { Authorization: `Bearer ${token}` }
  });
  const data = res.json || {};
  if (res.status >= 400 || data.code !== 0) {
    throw new Error(`拉取飞书 OKR 失败：${data.msg || res.status}`);
  }
  const okrList = Array.isArray(data.data?.okr_list) ? data.data.okr_list : [];
  const out: FeishuOkrItem[] = [];
  for (const okr of okrList) {
    for (const obj of okr.objective_list || []) {
      out.push({
        id: String(obj.id || ""),
        title: String(obj.content || "").trim(),
        progress: Number(obj.progress_rate?.percent || 0),
        keyResults: (obj.kr_list || []).map((kr: any) => ({
          content: String(kr.content || "").trim(),
          progress: Number(kr.progress_rate?.percent || 0)
        }))
      });
    }
  }
  return out;
}

/** 将本地年度目标（年/月/周/日）进度推送为飞书互动卡片 */
export async function pushGoalProgressToFeishu(
  settings: FeishuSettings,
  year: number,
  progress: {
    yearDone: number; yearTotal: number;
    monthDone: number; monthTotal: number;
    weekDone: number; weekTotal: number;
    dayDone: number; dayTotal: number;
  },
  openDayTasks: Array<{ text: string }> = [],
  requester: FeishuRequester = defaultRequester()
): Promise<string> {
  const pct = (d: number, t: number) => (t ? `${Math.round((d / t) * 100)}% (${d}/${t})` : "0/0");
  const lines = [
    `**${year} 年度目标进度**`,
    `- 🎯 年目标：${pct(progress.yearDone, progress.yearTotal)}`,
    `- 📆 月拆解：${pct(progress.monthDone, progress.monthTotal)}`,
    `- 📋 周任务：${pct(progress.weekDone, progress.weekTotal)}`,
    `- 📅 日任务：${pct(progress.dayDone, progress.dayTotal)}`
  ];
  if (openDayTasks.length) {
    lines.push("", "**今日待推进日任务**：");
    for (const t of openDayTasks.slice(0, 6)) {
      lines.push(`- ${t.text}`);
    }
  }
  return notifyFeishu(settings, `目标进度同步 (${year})`, lines.join("\n"), "blue", requester);
}

/** 聚合工作台与番茄钟数据，生成飞书每日简报 Markdown */
export function buildDailyBriefMarkdown(
  data: {
    totalNotes: number;
    createdToday: Array<{ file: { basename: string } }>;
    modifiedToday: Array<{ file: { basename: string } }>;
    pendingTasks: Array<{ text: string; dueDate?: string | null }>;
  },
  pomo: { sessions: number; minutes: number }
): string {
  const lines = [
    `**知识库总计**：${data.totalNotes} 篇笔记`,
    `**今日产出**：新建 ${data.createdToday.length} 篇 · 更新 ${data.modifiedToday.length} 篇`,
    `**今日专注**：🍅 ${pomo.sessions} 个番茄（${pomo.minutes} 分钟）`,
    ""
  ];
  if (data.modifiedToday.length) {
    lines.push("**最近更新**：" + data.modifiedToday.slice(0, 5).map((x) => `《${x.file.basename}》`).join("、"));
  }
  if (data.pendingTasks.length) {
    lines.push("", "**待推进任务**：");
    for (const t of data.pendingTasks.slice(0, 5)) {
      lines.push(`- ${t.text}${t.dueDate ? ` (${t.dueDate})` : ""}`);
    }
  }
  return lines.join("\n");
}
