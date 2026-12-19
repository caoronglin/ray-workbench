#!/usr/bin/env python3
"""按文章配置工作流：装 Outliner/Zoom、启用竖线美化、禁用闲置插件、建 QuickAdd 闪念。

需在 Obsidian 完全退出后运行。
"""
import json
import os
import sys
import urllib.error
import urllib.request
import uuid

VAULT = "/media/rlcao/Data/data/rlcao"
OBS = os.path.join(VAULT, ".obsidian")
PLUGIN_DIR = os.path.join(OBS, "plugins")
SNIPPET_DIR = os.path.join(OBS, "snippets")
UA = {"User-Agent": "obsidian-setup/1.0", "Accept": "application/vnd.github+json"}

INSTALL = [
    ("obsidian-outliner", "vslinko/obsidian-outliner"),
    ("obsidian-zoom", "vslinko/obsidian-zoom"),
]
DISABLE = [
    "custom-image-auto-uploader",
    "note-to-red",
    "jupymd",
    "recent-files-obsidian",
    "obsidian-icon-folder",
    "table-editor-obsidian",
]
WANTED = ("main.js", "manifest.json", "styles.css")


def fetch(url, timeout=60):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def get_json(url):
    return json.loads(fetch(url).decode("utf-8"))


def load(path, default):
    if not os.path.exists(path):
        return default
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def save(path, data):
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
        fh.write("\n")


def install(pid, repo):
    target = os.path.join(PLUGIN_DIR, pid)
    if os.path.exists(os.path.join(target, "main.js")):
        print(f"  {pid}: 已存在")
        return
    rel = get_json(f"https://api.github.com/repos/{repo}/releases/latest")
    urls = {a["name"]: a["browser_download_url"] for a in rel.get("assets", [])}
    files = {n: fetch(urls[n]) for n in WANTED if n in urls}
    if "main.js" not in files or "manifest.json" not in files:
        raise RuntimeError(f"{pid}: release 缺 main.js/manifest.json")
    os.makedirs(target, exist_ok=True)
    for name, blob in files.items():
        with open(os.path.join(target, name), "wb") as fh:
            fh.write(blob)
    mf = json.loads(files["manifest.json"].decode("utf-8"))
    assert mf["id"] == pid, f"{pid}: manifest.id={mf['id']} 与目录名不符"
    print(f"  {pid}: OK v{mf.get('version')} minApp={mf.get('minAppVersion')}")


print("【1】安装插件")
for pid, repo in INSTALL:
    install(pid, repo)

print("\n【2】Outliner 竖线美化")
css_path = os.path.join(SNIPPET_DIR, "outliner-guides.css")
css = None
for br in ("main", "master", "develop"):
    try:
        css = fetch(f"https://raw.githubusercontent.com/vslinko/obsidian-outliner/{br}/snippet.css")
        break
    except urllib.error.HTTPError:
        continue
if css is None:
    print("  ⚠ snippet.css 未取到（分支/路径变更），跳过")
else:
    with open(css_path, "wb") as fh:
        fh.write(css)
    print(f"  snippet.css -> {css_path} ({len(css)}B)")

print("\n【3】禁用闲置插件")
cp_path = os.path.join(OBS, "community-plugins.json")
cp = load(cp_path, [])
before = len(cp)
cp = [p for p in cp if p not in DISABLE]
for pid, _ in INSTALL:
    if pid not in cp:
        cp.append(pid)
save(cp_path, cp)
print(f"  {before} -> {len(cp)} 个")
for p in DISABLE:
    print(f"  - 关闭 {p}")
for p, _ in INSTALL:
    print(f"  + 启用 {p}")

print("\n【4】启用竖线 snippet")
ap_path = os.path.join(OBS, "appearance.json")
ap = load(ap_path, {})
snips = ap.get("enabledCssSnippets", [])
if "outliner-guides" not in snips:
    snips.append("outliner-guides")
ap["enabledCssSnippets"] = snips
save(ap_path, ap)
print(f"  snippets: {snips}")

print("\n【5】QuickAdd 闪念笔记")
qa_path = os.path.join(PLUGIN_DIR, "quickadd", "data.json")
qa = load(qa_path, {})
choices = qa.get("choices") or []
if any(c.get("name") == "💡 闪念" for c in choices):
    print("  已存在，跳过")
    choice_id = next(c["id"] for c in choices if c.get("name") == "💡 闪念")
else:
    choice_id = str(uuid.uuid4())
    choices.append({
        "id": choice_id,
        "name": "💡 闪念",
        "type": "Capture",
        "command": True,
        "captureTo": "inbox.md",
        "captureToActiveFile": False,
        "createFileIfItDoesntExist": {
            "enabled": True,
            "createWithTemplate": False,
            "template": "",
        },
        "format": {"enabled": True, "format": "- {{DATE:HH:mm}} - {{VALUE}}"},
        "prepend": False,
        "appendLink": False,
        "task": False,
        "insertAfter": "",
        "openFile": False,
        "openFileInNewTab": {"enabled": False, "direction": "vertical", "focus": True},
        "openFileInMode": "default",
    })
    qa["choices"] = choices
    save(qa_path, qa)
    print(f"  已创建 choice id={choice_id}")

inbox = os.path.join(VAULT, "inbox.md")
if not os.path.exists(inbox):
    with open(inbox, "w", encoding="utf-8") as fh:
        fh.write("---\ntags: [inbox]\n---\n\n# 📥 Inbox\n\n"
                 "闪念、待整理的内容先落在这里，之后再归整到正式笔记。\n\n")
    print("  已创建 inbox.md")
else:
    print("  inbox.md 已存在")

print("\n【6】绑定快捷键 Ctrl+Q")
hk_path = os.path.join(OBS, "hotkeys.json")
hk = load(hk_path, {})
hk[f"quickadd:{choice_id}"] = {"modifiers": ["Ctrl"], "key": "Q"}
save(hk_path, hk)
print(f"  quickadd:{choice_id} -> Ctrl+Q")

print("\n完成。choice_id =", choice_id)
