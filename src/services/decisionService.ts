"use strict";

import { assertSafeHttpUrl } from "../utils";

/**
 * Jev / Clef TypeSafe 决策服务（magpie 本机网关）。
 *
 * 协议（2026-11-22 实测校验通过）：
 *   POST {endpoint}
 *   Authorization: Bearer {token}   （网关信任本机回环，可填任意值）
 *   { model, state: {...任意 JSON...}, questions: { <key>: {type,instructions,criteria} } }
 *
 *   questions.<key>.type:
 *     - "choice": criteria 是对象 { 选项: "描述" }     → answers.<key>.choice + confidence
 *     - "score":  criteria 是数组 [{value,description}] → answers.<key>.score + confidence
 *     - "noul":  无 criteria                            → answers.<key> 布尔/自由判定 + confidence
 *
 *   model: "vercel-jev/typesafe-ai/jev"（决策）；"vercel-jev/typesafe-ai/clef"（可读图，
 *          state 内放 "images": ["data:image/png;base64,..."]）
 */

export interface DecisionSettings {
  decisionEndpoint?: string;
  decisionToken?: string;
  decisionModel?: string;
}

export interface DecisionAnswer {
  type: string;
  value: unknown;
  confidence: number | null;
  raw: Record<string, unknown>;
}

async function ask(
  state: Record<string, unknown>,
  questions: Record<string, unknown>,
  settings?: DecisionSettings,
  opts?: { questionTypes?: Record<string, string> }
): Promise<{ answers: Record<string, DecisionAnswer>; raw: unknown }> {
  const endpoint = assertSafeHttpUrl(
    String((settings && settings.decisionEndpoint) || "http://127.0.0.1:3425/v1/systemone"),
    "决策网关端点"
  );
  const token = String((settings && settings.decisionToken) || "magpie");
  const model = String((settings && settings.decisionModel) || "vercel-jev/typesafe-ai/jev");
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  const body = JSON.stringify({ model, state, questions });
  let status = 200;
  let ok = true;
  let text = "";
  let reqUrlFn: ((req: Record<string, unknown>) => Promise<{ status: number; text?: string }>) | null = null;
  try {
    const obs = require("obsidian");
    if (obs && typeof obs.requestUrl === "function") reqUrlFn = obs.requestUrl;
  } catch {
    reqUrlFn = null;
  }
  if (reqUrlFn) {
    const r = await reqUrlFn({ url: endpoint, method: "POST", headers, body, throw: false });
    status = r.status;
    ok = status >= 200 && status < 300;
    text = r.text || "";
  } else {
    const res = await fetch(endpoint, { method: "POST", headers, body });
    status = res.status;
    ok = res.ok;
    text = await res.text();
  }
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("网关返回非 JSON：" + text.slice(0, 200));
  }
  if (!ok) {
    const msg =
      (json && ((json.error && json.error.message) || json.message)) ||
      "HTTP " + status;
    throw new Error(msg);
  }
  return normalizeAnswers(json, opts && opts.questionTypes ? opts.questionTypes : {});
}

/**
 * 归一化响应：{ answers: { team: { choice, confidence } }, ... } →
 * { key: { type, value, confidence, raw } }，三种类型统一为 value 字段。
 */
function normalizeAnswers(
  json: { answers?: Record<string, Record<string, unknown>> } | null,
  questionTypes: Record<string, string>
): { answers: Record<string, DecisionAnswer>; raw: unknown } {
  const answers = (json && json.answers) || {};
  const out: Record<string, DecisionAnswer> = {};
  for (const key of Object.keys(answers)) {
    const a = answers[key] || {};
    const type = questionTypes[key] || "choice";
    let value: unknown = null;
    if (type === "score") value = typeof a.score === "number" ? a.score : null;
    else if (type === "noul") value = "noul" in a ? a.noul : a.value !== undefined ? a.value : null;
    else value = a.choice !== undefined ? a.choice : a.value !== undefined ? a.value : null;
    out[key] = {
      type,
      value,
      confidence: typeof a.confidence === "number" ? a.confidence : null,
      raw: a
    };
  }
  return { answers: out, raw: json };
}

/** 读取当前笔记正文作为 state 主体（截断到 maxChars）。 */
function noteToState(file: { path?: string } | null, content: string, maxChars?: number): { path: string; content: string } {
  const limit = maxChars || 4000;
  const trimmed = content.length > limit ? content.slice(0, limit) + "\n…(截断)" : content;
  return { path: file && file.path ? file.path : "", content: trimmed };
}

export {
  ask,
  normalizeAnswers,
  noteToState
};
