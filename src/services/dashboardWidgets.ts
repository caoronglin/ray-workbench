"use strict";

import { requestUrl } from "obsidian";
import { formatDate, getBrowserStorage } from "../utils";

// ── Wallpaper ──
/**
 * 每日壁纸服务：https://bing.cnortles.top
 *
 * 接口（文档 https://bing.cnortles.top/api ，实测 2026-11-22）：
 *   GET /api/daily                     今日图像，默认 WebP
 *   GET /api/daily?format=jpeg         压缩 JPEG
 *   GET /api/daily?format=original     原始 JPEG
 *   GET /api/random                    随机图像
 * CORS: Access-Control-Allow-Origin: *，可直接作为 CSS background-image 加载。
 *
 * 无元数据 JSON 端点（无标题/版权字段），因此 UI 只呈现图像本身。
 */

export const BASE = "https://bing.cnortles.top";

export interface WallpaperSettings {
  wallpaperMode?: string;
  wallpaperFormat?: string;
  wallpaperCustomUrl?: string;
}

/**
 * 由设置生成壁纸 URL。mode: "daily" | "random"
 * bust=true 时附加时间戳强制换图（daily 换不了日期，但可绕过缓存）。
 */
export function wallpaperUrl(settings: WallpaperSettings, opts?: { bust?: boolean }): string {
  const s = settings || {};
  const custom = String(s.wallpaperCustomUrl || "").trim();
  if (custom) return custom;
  const mode = s.wallpaperMode === "random" ? "random" : "daily";
  const fmt = s.wallpaperFormat || "webp";
  const params = [];
  if (mode === "daily" && fmt && fmt !== "webp") params.push("format=" + encodeURIComponent(fmt));
  if (opts && opts.bust) params.push("t=" + Date.now());
  const qs = params.length ? "?" + params.join("&") : "";
  return `${BASE}/api/${mode}${qs}`;
}

/**
 * 计算今天是否该换图（用于「每天自动更新」开关的节流判断）。
 */
export function shouldRefresh(lastRefreshKey: string, todayKey: string): boolean {
  return lastRefreshKey !== todayKey;
}

/** 生成 CSS 背景层声明。 */
export function backgroundCss(url: string, dim?: number): string {
  const overlay = typeof dim === "number" ? dim : 0.45;
  return `linear-gradient(rgba(0,0,0,${overlay}), rgba(0,0,0,${overlay})), url("${url}")`;
}

// ── Daily Quote ──
/**
 * 今日诗词：https://www.jinrishici.com/doc/
 *   GET https://v1.jinrishici.com/all.json → { content, origin, author, category }
 * 走 Obsidian 的 requestUrl（绕过渲染进程 CORS），按天缓存 + localStorage 快照。
 */

export interface QuoteData {
  content: string;
  author: string;
  origin: string;
  category: string;
  error?: string;
}

interface QuoteRaw {
  content?: string;
  origin?: string;
  author?: string;
  category?: string;
}

interface QuoteQuoteStorageLike {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

interface CacheShape {
  key: string;
  data: QuoteData | null;
}

let cache: CacheShape = { key: "", data: null };

export const STORAGE_KEY = "owb-quote-cache";

function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function quoteDefaultStorage(): QuoteStorageLike | null {
  return getBrowserStorage();
}

/** 同步快照（stale-while-revalidate 的 stale 半边）：无缓存/损坏返回 null。 */
export function quoteSnapshot(storage?: QuoteStorageLike | null): QuoteData | null {
  const st = storage || quoteDefaultStorage();
  if (!st) return null;
  try {
    const raw = st.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { data?: QuoteData } | null;
    return parsed && parsed.data && parsed.data.content ? parsed.data : null;
  } catch (e) {
    return null;
  }
}

/** 只在拿到有效数据时回写；null（失败路径）不动旧缓存。 */
export function saveQuoteSnapshot(storage: QuoteStorageLike | null, data: QuoteData | null): void {
  if (!data || !data.content) return;
  const st = storage || quoteDefaultStorage();
  if (!st) return;
  try {
    st.setItem(STORAGE_KEY, JSON.stringify({ key: todayKey(), at: Date.now(), data }));
  } catch (e) {
    /* 存储满/隐私模式：忽略 */
  }
}

type QuoteFetcher = () => Promise<QuoteRaw>;

/** 默认走 Obsidian requestUrl；测试或非 Obsidian 环境可注入 fetcher。 */
function quoteDefaultFetcher(): QuoteFetcher {
  return async () => {
    const res = await requestUrl({
      url: "https://v1.jinrishici.com/all.json",
      method: "GET",
      headers: { Accept: "application/json" }
    });
    return (res.json || JSON.parse(res.text)) as QuoteRaw;
  };
}

export async function getQuote(force?: boolean, storage?: QuoteStorageLike | null, fetcher?: QuoteFetcher): Promise<QuoteData> {
  const key = todayKey();
  if (!force && cache.data && cache.key === key) return cache.data;
  try {
    const doFetch = fetcher || quoteDefaultFetcher();
    const j = await doFetch();
    const data: QuoteData = {
      content: String(j.content || "").trim(),
      author: String(j.author || "").trim(),
      origin: String(j.origin || "").trim(),
      category: String(j.category || "").trim()
    };
    if (!data.content) throw new Error("空内容");
    cache = { key, data };
    saveQuoteSnapshot(storage || null, data);
    return data;
  } catch (e) {
    return { error: String((e as Error)?.message || e), content: "", author: "", origin: "", category: "" };
  }
}

// ── Weather ──
/**
 * 天气：OpenWeather（https://openweathermap.org/api）
 *   GET /data/2.5/weather?q={city}&appid={key}&units=metric&lang=zh_cn
 * 无 key 时不请求，缓存 30 分钟，localStorage 快照兜底。
 */

export interface WeatherData {
  city: string;
  temp: number;
  feels: number;
  humidity: number;
  desc: string;
  emoji: string;
  code: string;
  missing?: boolean;
  error?: string;
}

interface WeatherSettings {
  weatherApiKey?: string;
  weatherCity?: string;
}

interface WeatherWeatherStorageLike {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

let cache: { at: number; key: string; data: WeatherData | null } = { at: 0, key: "", data: null };
const TTL = 30 * 60 * 1000;

export const STORAGE_KEY = "owb-weather-cache";

function weatherDefaultStorage(): WeatherStorageLike | null {
  return getBrowserStorage();
}

export function iconEmoji(code: string): string {
  const c = String(code || "");
  if (c.startsWith("01")) return "☀️";
  if (c.startsWith("02")) return "🌤️";
  if (c.startsWith("03") || c.startsWith("04")) return "☁️";
  if (c.startsWith("09") || c.startsWith("10")) return "🌧️";
  if (c.startsWith("11")) return "⛈️";
  if (c.startsWith("13")) return "❄️";
  if (c.startsWith("50")) return "🌫️";
  return "🌡️";
}

export function weatherSnapshot(storage?: WeatherStorageLike | null): WeatherData | null {
  const st = storage || weatherDefaultStorage();
  if (!st) return null;
  try {
    const raw = st.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { data?: WeatherData } | null;
    return parsed && parsed.data && typeof parsed.data.temp === "number" ? parsed.data : null;
  } catch (e) {
    return null;
  }
}

export function saveWeatherSnapshot(storage: WeatherStorageLike | null, data: WeatherData | null): void {
  if (!data || typeof data.temp !== "number") return;
  const st = storage || weatherDefaultStorage();
  if (!st) return;
  try {
    st.setItem(STORAGE_KEY, JSON.stringify({ at: Date.now(), key: "", data }));
  } catch (e) {
    /* ignore */
  }
}

export async function getWeather(settings: WeatherSettings, force?: boolean): Promise<WeatherData> {
  const key = String((settings && settings.weatherApiKey) || "").trim();
  const city = String((settings && settings.weatherCity) || "").trim();
  if (!key || !city) return { missing: true, city: "", temp: 0, feels: 0, humidity: 0, desc: "", emoji: "", code: "" };
  const cacheKey = key.slice(0, 6) + "|" + city;
  if (!force && cache.data && cache.key === cacheKey && Date.now() - cache.at < TTL) return cache.data;

  try {
    const url =
      "https://api.openweathermap.org/data/2.5/weather?q=" +
      encodeURIComponent(city) +
      "&appid=" + encodeURIComponent(key) +
      "&units=metric&lang=zh_cn";
    const res = await requestUrl({ url, method: "GET" });
    const j = (res.json || JSON.parse(res.text)) as {
      name?: string;
      message?: string;
      main?: { temp?: number; feels_like?: number; humidity?: number };
      weather?: Array<{ description?: string; icon?: string }>;
    };
    if (!j || !j.main) throw new Error((j && j.message) || "返回结构异常");
    const w = (j.weather && j.weather[0]) || {};
    const data: WeatherData = {
      city: j.name || city,
      temp: Math.round(j.main.temp ?? 0),
      feels: Math.round(j.main.feels_like ?? 0),
      humidity: j.main.humidity ?? 0,
      desc: w.description || "",
      emoji: iconEmoji(w.icon || ""),
      code: w.icon || ""
    };
    cache = { at: Date.now(), key: cacheKey, data };
    saveWeatherSnapshot(null, data);
    return data;
  } catch (e) {
    return { error: String((e as Error)?.message || e), city, temp: 0, feels: 0, humidity: 0, desc: "", emoji: "", code: "" };
  }
}
