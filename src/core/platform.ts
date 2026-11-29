"use strict";

import { Notice, Platform } from "obsidian";

/**
 * 统一多端适配与运行能力探测层（Desktop: Windows / macOS / Linux · Mobile: iOS / Android）：
 *   - 遵循 Obsidian 官方 Platform API，严禁在移动端直接 require("child_process") 或访问本机绝对路径
 *   - 提供桌面专属功能优雅降级守卫与跨平台路径规范化
 */

export interface RuntimeCapabilities {
  isMobile: boolean;
  isDesktop: boolean;
  os: "ios" | "android" | "macos" | "windows" | "linux" | "unknown";
  hasNodeProcess: boolean;
  hasWebAssembly: boolean;
  hasWebWorker: boolean;
}

export function getRuntimeCapabilities(): RuntimeCapabilities {
  const isMobile = Boolean(Platform && Platform.isMobile);
  const isDesktop = !isMobile;
  let os: RuntimeCapabilities["os"] = "unknown";
  if (Platform?.isIosApp) os = "ios";
  else if (Platform?.isAndroidApp) os = "android";
  else if (Platform?.isMacOS) os = "macos";
  else if (Platform?.isWin) os = "windows";
  else if (Platform?.isLinux) os = "linux";

  let hasNodeProcess = false;
  if (isDesktop) {
    try {
      hasNodeProcess = typeof require === "function" && Boolean(require("child_process"));
    } catch {
      hasNodeProcess = false;
    }
  }

  return {
    isMobile,
    isDesktop,
    os,
    hasNodeProcess,
    hasWebAssembly: typeof WebAssembly !== "undefined",
    hasWebWorker: typeof Worker !== "undefined"
  };
}

/** 统一跨平台路径分隔符（Windows 反斜杠 -> POSIX 斜杠） */
export function toPosixPath(p: string): string {
  return String(p || "").replace(/\\/g, "/").replace(/\/+/g, "/");
}

/** 桌面专属能力守卫：移动端友好提示并返回 false，防止调用 child_process/本地二进制崩溃 */
export function requireDesktopCapability(featureLabel: string): boolean {
  const caps = getRuntimeCapabilities();
  if (caps.isDesktop && caps.hasNodeProcess) return true;
  new Notice(`「${featureLabel}」依赖桌面端本地进程能力，移动端已自动跳过（可使用内置 WASM / 纯前端模式）`, 6000);
  return false;
}
