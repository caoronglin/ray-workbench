"use strict";

import { Notice, type App } from "obsidian";

/**
 * 自定义 CSS 与主题样式服务：
 *  1. 实时 <style id="owb-custom-user-css"> 注入（热生效，无需重启 Obsidian）
 *  2. 内置预设皮肤模板（自适应默认 / 学术极简 / 暗夜毛玻璃）
 *  3. 同步导出为 Obsidian CSS Snippet (${configDir}/snippets/workbench-custom.css)
 */

const STYLE_EL_ID = "owb-custom-user-css";

export type ThemePresetId = "default" | "academic" | "neon-glass";

export const CSS_PRESETS: Record<ThemePresetId, { name: string; desc: string; css: string }> = {
  default: {
    name: "默认自适应",
    desc: "遵循当前 Obsidian 主题色与圆角",
    css: ""
  },
  academic: {
    name: "学术极简 (Academic)",
    desc: "低饱和蓝灰点缀、方正卡片边框与清晰衬线标题",
    css: `.owb-workbench-view, .owb-subview {
  --owb-radius: 6px;
  --owb-accent: #1d4ed8;
  --owb-card-border: 1px solid var(--background-modifier-border);
  --owb-card-shadow: none;
}
.owb-greeting {
  font-family: Georgia, "Noto Serif SC", serif;
  letter-spacing: 0.01em;
}`
  },
  "neon-glass": {
    name: "极光毛玻璃 (Aurora Glass)",
    desc: "高通透磨砂卡片、柔和光晕边框与渐变强调按钮",
    css: `.owb-workbench-view, .owb-subview {
  --owb-radius: 14px;
  --owb-accent: #8b5cf6;
  --owb-card-border: 1px solid rgba(139, 92, 246, 0.28);
  --owb-card-shadow: 0 8px 28px rgba(15, 23, 42, 0.14);
}`
  }
};

/** 实时向当前文档注入或移除自定义 CSS（纯 DOM 操作，安全无 innerHTML） */
export function applyCustomCss(customCss: string, preset: ThemePresetId = "default", compactMode = false): void {
  if (typeof document === "undefined") return;
  const presetCss = (CSS_PRESETS[preset] && CSS_PRESETS[preset].css) || "";
  const combined = [presetCss, String(customCss || "").trim()].filter(Boolean).join("\n\n");

  let el = document.getElementById(STYLE_EL_ID) as HTMLStyleElement | null;
  if (!combined) {
    if (el) el.remove();
  } else {
    if (!el) {
      el = document.createElement("style");
      el.id = STYLE_EL_ID;
      document.head.appendChild(el);
    }
    el.textContent = combined;
  }

  document.body?.classList.toggle("owb-compact-mode", Boolean(compactMode));
}

export function clearCustomCss(): void {
  if (typeof document === "undefined") return;
  document.getElementById(STYLE_EL_ID)?.remove();
  document.body?.classList.remove("owb-compact-mode");
}

/** 将自定义 CSS 写入 Obsidian Snippets 目录并在 appearance.json 中自动启用 */
export async function exportCustomCssSnippet(app: App, cssText: string): Promise<string> {
  const cfgDir = (app.vault as any).configDir || ".obsidian";
  const snippetsDir = `${cfgDir}/snippets`;
  const target = `${snippetsDir}/workbench-custom.css`;
  try {
    if (!(await app.vault.adapter.exists(snippetsDir))) {
      await app.vault.adapter.mkdir(snippetsDir);
    }
  } catch {
    /* ignore */
  }
  const content = [
    "/* 由 Obsidian Workbench 生成的自定义样式片段 */",
    String(cssText || "").trim()
  ].join("\n\n") + "\n";
  await app.vault.adapter.write(target, content);

  const appJsonPath = `${cfgDir}/appearance.json`;
  let appJson: { enabledCssSnippets?: string[] } = {};
  try {
    appJson = JSON.parse(await app.vault.adapter.read(appJsonPath));
  } catch {
    appJson = {};
  }
  const list = Array.isArray(appJson.enabledCssSnippets) ? appJson.enabledCssSnippets : [];
  if (!list.includes("workbench-custom")) list.push("workbench-custom");
  appJson.enabledCssSnippets = list;
  await app.vault.adapter.write(appJsonPath, JSON.stringify(appJson, null, 2));

  new Notice(`已导出并启用 CSS 片段：${target}`, 6000);
  return target;
}
