#!/usr/bin/env python3
"""按知乎教程调整 Obsidian 配置（保留原有键，仅改必要项）。

改动：
1. community-plugins.json —— 注册并启用新装的 8 个插件
2. app.json —— 教程核心设置项
3. snippets/*.css —— 教程提供的 3 个 CSS 片段
4. appearance.json —— 启用新 snippet
"""
import json
import os
import shutil

VAULT = "/media/rlcao/Data/data/rlcao"
OBS = os.path.join(VAULT, ".obsidian")

NEW_PLUGINS = [
    "quickadd",
    "obsidian-hover-editor",
    "highlightr-plugin",
    "obsidian-charts",
    "cm-chs-patch",
    "frontmatter-cleaner",
    "supercharged-links-obsidian",
    "obsidian-mind-map",
]

NEW_SNIPPETS = ["code-block", "colorful-tags", "readable-width"]


def load(path, default):
    if not os.path.exists(path):
        return default
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def save(path, data):
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
        fh.write("\n")


def diff(before, after, label):
    keys = sorted(set(before) | set(after))
    for k in keys:
        b, a = before.get(k, "<缺失>"), after.get(k, "<缺失>")
        if b != a:
            print(f"  [{label}] {k}: {b!r} -> {a!r}")


# ── 1. 注册新插件 ───────────────────────────────────────────────
cp_path = os.path.join(OBS, "community-plugins.json")
before_cp = load(cp_path, [])
after_cp = list(before_cp)
for pid in NEW_PLUGINS:
    if pid not in after_cp:
        after_cp.append(pid)
save(cp_path, after_cp)
print(f"插件注册：{len(before_cp)} -> {len(after_cp)}")
for pid in NEW_PLUGINS:
    print(f"  + {pid}")

# ── 2. 教程核心设置 ────────────────────────────────────────────
app_path = os.path.join(OBS, "app.json")
before_app = load(app_path, {})
after_app = dict(before_app)
after_app.update({
    "promptDelete": True,          # 教程 2.2：删除文件时提示
    "newFileLocation": "current",  # 教程 2.2：新建笔记存放在当前文件夹
    "readableLineLength": True,    # 教程 2.3：舒适阅读行宽
    "alwaysUpdateLinks": True,     # 教程 2.2：始终更新内部链接
    "useMarkdownLinks": False,     # 教程 2.2：使用 Wiki 链接 [[ ]]
    "smartQuotes": True,           # 教程 2.1：智能引号
    "autoPairBrackets": True,      # 教程 2.1：括号自动补全
    "autoPairMarkdown": True,      # 教程 2.1：Markdown 语法/缩写自动补全
})
save(app_path, after_app)
print("\napp.json 改动：")
diff(before_app, after_app, "app")

# ── 3. CSS 片段 ───────────────────────────────────────────────
snip_dir = os.path.join(OBS, "snippets")
os.makedirs(snip_dir, exist_ok=True)

# 3a. readable-width —— 教程原版
with open(os.path.join(snip_dir, "readable-width.css"), "w", encoding="utf-8") as fh:
    fh.write("""/* 更舒适的行宽（教程 4.3）*/
.markdown-preview-view,
.markdown-source-view {
  max-width: 900px;
  margin-left: auto;
  margin-right: auto;
  padding: 20px 40px;
}
""")

# 3b. colorful-tags —— 教程色板，标签适配本库实际用法
with open(os.path.join(snip_dir, "colorful-tags.css"), "w", encoding="utf-8") as fh:
    fh.write("""/* 彩色标签（教程 4.3，标签名适配本库实际用法）*/
.tag[href="#生物信息学"],
.tag[href="#生信"] {
  background-color: #3b82f6;
  color: white;
}

.tag[href="#植物基因组学"],
.tag[href="#Genetics"] {
  background-color: #10b981;
  color: white;
}

.tag[href="#daily-paper"],
.tag[href="#Nature"] {
  background-color: #f59e0b;
  color: black;
}

.tag[href="#重要"] {
  background-color: #ef4444;
  color: white;
}

.tag[href="#bio"] {
  background-color: #8b5cf6;
  color: white;
}
""")

# 3c. code-block —— 教程结构，强调色改为本库主题绿
with open(os.path.join(snip_dir, "code-block.css"), "w", encoding="utf-8") as fh:
    fh.write("""/* 美化代码块（教程 4.3，强调色适配本库主题）*/
.markdown-preview-view pre {
  background-color: #1e1e1e;
  border-radius: 8px;
  padding: 16px;
  border-left: 4px solid var(--interactive-accent, #7c3aed);
}

.markdown-preview-view code {
  font-family: 'JetBrains Mono', 'Fira Code', monospace;
  font-size: 14px;
}
""")
print(f"\n写入 CSS 片段：{NEW_SNIPPETS}")

# ── 4. 启用 snippet ───────────────────────────────────────────
ap_path = os.path.join(OBS, "appearance.json")
before_ap = load(ap_path, {})
after_ap = dict(before_ap)
enabled = list(after_ap.get("enabledCssSnippets", []))
for s in NEW_SNIPPETS:
    if s not in enabled:
        enabled.append(s)
after_ap["enabledCssSnippets"] = enabled
save(ap_path, after_ap)
print("\nappearance.json 改动：")
diff(before_ap, after_ap, "appearance")

print("\n完成。")
