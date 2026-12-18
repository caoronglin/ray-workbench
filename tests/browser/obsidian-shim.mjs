/**
 * 浏览器预览用的 Obsidian API 最小 shim（仅用于 scripts/preview-workbench.mjs）。
 * 不进入插件产物：esbuild preview 构建时用 alias 把 "obsidian" 指到这里。
 *
 * 覆盖 workbenchView 依赖链实际用到的 API：
 *   ItemView / Notice / setIcon / normalizePath / requestUrl
 * + Obsidian 给 HTMLElement 加的那套 DOM 助手（createDiv/createEl/createSpan/empty/addClass…）
 */

const SVG_NS = "http://www.w3.org/2000/svg";

/** 注入 lucide 图标（harness 里由 lucide-static 预先塞进 globalThis.__OWB_ICONS） */
export function setIcon(el, name) {
  const raw = (globalThis.__OWB_ICONS && globalThis.__OWB_ICONS[name]) || "";
  if (!raw) {
    el.innerHTML = `<svg class="svg-icon" viewBox="0 0 24 24" width="16" height="16"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2"/></svg>`;
    return;
  }
  // lucide-static 的 svg 带 class="lucide lucide-xxx"；补上 Obsidian 的 svg-icon 类
  el.innerHTML = raw.replace("<svg", `<svg class="svg-icon lucide-${name}"`);
}

export class Notice {
  constructor(message, timeout) {
    this.message = String(message);
    this.timeout = timeout;
  }
  setText(t) {
    this.message = String(t);
    return this;
  }
  hide() {}
}

export function normalizePath(p) {
  return String(p).replace(/\\/g, "/").replace(/\/+/g, "/").replace(/\/$/, "");
}

/** 离线预览：所有网络请求立即失败，触发各服务的静默降级分支 */
export async function requestUrl() {
  throw new Error("offline preview");
}

export class ItemView {
  constructor(leaf) {
    this.leaf = leaf || {};
    this.app = this.leaf.app || globalThis.__OWB_APP;
    this.contentEl = document.createElement("div");
    this.contentEl.classList.add("view-content");
    document.body.appendChild(this.contentEl);
  }
  getViewType() {
    return "owb-preview";
  }
  getDisplayText() {
    return "预览";
  }
  getIcon() {
    return "layout-dashboard";
  }
  registerEvent() {}
  addAction() {}
}

/* ---------- Obsidian 的 DOM 助手（挂到 HTMLElement 原型上） ---------- */

function applyOpts(el, opts) {
  if (!opts) return el;
  if (typeof opts === "string") {
    el.className = opts;
    return el;
  }
  if (opts.cls) el.classList.add(...String(opts.cls).split(/\s+/).filter(Boolean));
  if (opts.text !== undefined) el.textContent = String(opts.text);
  if (opts.attr) {
    for (const [k, v] of Object.entries(opts.attr)) {
      if (v === true) el.setAttribute(k, "");
      else if (v !== false && v != null) el.setAttribute(k, String(v));
    }
  }
  if (opts.href) el.setAttribute("href", String(opts.href));
  return el;
}

if (typeof HTMLElement !== "undefined") {
  const P = HTMLElement.prototype;
  if (!P.createDiv) {
    P.createDiv = function (opts, cb) {
      const el = applyOpts(document.createElement("div"), opts);
      this.appendChild(el);
      if (typeof cb === "function") cb(el);
      return el;
    };
    P.createSpan = function (opts, cb) {
      const el = applyOpts(document.createElement("span"), opts);
      this.appendChild(el);
      if (typeof cb === "function") cb(el);
      return el;
    };
    P.createEl = function (tag, opts, cb) {
      const el = applyOpts(document.createElement(tag), opts);
      this.appendChild(el);
      if (typeof cb === "function") cb(el);
      return el;
    };
    P.empty = function () {
      while (this.firstChild) this.removeChild(this.firstChild);
      return this;
    };
    P.addClass = function (...names) {
      for (const n of names) this.classList.add(...String(n).split(/\s+/).filter(Boolean));
      return this;
    };
    P.removeClass = function (...names) {
      for (const n of names) this.classList.remove(...String(n).split(/\s+/).filter(Boolean));
      return this;
    };
    P.toggleClass = function (cls, on) {
      const list = String(cls).split(/\s+/).filter(Boolean);
      for (const c of list) this.classList.toggle(c, typeof on === "boolean" ? on : undefined);
      return this;
    };
    P.hasClass = function (c) {
      return this.classList.contains(c);
    };
    P.setText = function (t) {
      this.textContent = String(t);
      return this;
    };
    P.setAttr = function (k, v) {
      this.setAttribute(k, String(v));
      return this;
    };
    P.setAttribute_ = P.setAttr;
  }
}

export { SVG_NS };
