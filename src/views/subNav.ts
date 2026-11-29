"use strict";

/**
 * 统一子页面顶部胶囊导航栏组件，消除各子页面重复渲染代码。
 */
export type SubViewId = "workbench" | "academic" | "feishu" | "rag" | "quiz";

export function renderSubNav(root: HTMLElement, plugin: any, activeId: SubViewId): void {
  const navBar = root.createDiv({ cls: "owb-subnav" });
  const navs: Array<[SubViewId | "palette", string, string | null, () => void]> = [
    ["workbench", "🏠 工作台", "workbench", () => plugin.activateWorkbenchView()],
    ["academic", "🎓 学术出版", "academicTypeset", () => plugin.activateAcademicView()],
    ["feishu", "✈️ 飞书协同", "feishuSync", () => plugin.activateFeishuView()],
    ["rag", "🔎 语义检索", "ragSearch", () => plugin.activateRagView()],
    ["quiz", "🃏 题库闪卡", "quizEngine", () => plugin.activateQuizView()],
    ["palette", "🧭 速览", null, () => plugin.openCommandPalette()]
  ];

  for (const [id, label, feature, fn] of navs) {
    if (feature && !plugin.isFeatureEnabled(feature)) continue;
    const isActive = id === activeId;
    const b = navBar.createEl("button", {
      cls: isActive ? "owb-mini-btn mod-cta" : "owb-mini-btn",
      text: label
    });
    if (isActive) b.setAttribute("aria-current", "page");
    else b.addEventListener("click", fn);
  }
}
