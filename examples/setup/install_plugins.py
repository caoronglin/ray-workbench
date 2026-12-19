#!/usr/bin/env python3
"""按知乎教程安装缺失的 Obsidian 社区插件。

策略：GitHub API 取 latest release 的 main.js / manifest.json / styles.css，
无 release 时回退到默认分支的 raw 文件。写入 .obsidian/plugins/<id>/。
"""
import json
import os
import sys
import urllib.error
import urllib.request

PLUGINS = [
    ("quickadd", "chhoumann/quickadd"),
    ("obsidian-hover-editor", "nothingislost/obsidian-hover-editor"),
    ("highlightr-plugin", "chetachiezikeuzor/Highlightr-Plugin"),
    ("obsidian-charts", "phibr0/obsidian-charts"),
    ("cm-chs-patch", "aidenlx/cm-chs-patch"),
    ("frontmatter-cleaner", "sharfaroz7/frontmatter-cleaner"),
    ("supercharged-links-obsidian", "mdelobelle/obsidian_supercharged_links"),
    ("obsidian-mind-map", "lynchjames/obsidian-mind-map"),
]

VAULT = "/media/rlcao/Data/data/rlcao"
PLUGIN_DIR = os.path.join(VAULT, ".obsidian", "plugins")
WANTED = ("main.js", "manifest.json", "styles.css")
UA = {"User-Agent": "obsidian-setup/1.0", "Accept": "application/vnd.github+json"}


def fetch(url, timeout=60):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def get_json(url):
    return json.loads(fetch(url).decode("utf-8"))


def try_release(repo):
    """返回 {filename: bytes}，来自 latest release assets。"""
    try:
        rel = get_json(f"https://api.github.com/repos/{repo}/releases/latest")
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise
    urls = {a["name"]: a["browser_download_url"] for a in rel.get("assets", [])}
    out = {}
    for name in WANTED:
        if name in urls:
            out[name] = fetch(urls[name])
    return out or None


def try_raw(repo):
    """回退：从默认分支根目录取文件。"""
    try:
        info = get_json(f"https://api.github.com/repos/{repo}")
    except urllib.error.HTTPError:
        return None
    branch = info.get("default_branch", "main")
    out = {}
    for name in WANTED:
        url = f"https://raw.githubusercontent.com/{repo}/{branch}/{name}"
        try:
            out[name] = fetch(url)
        except urllib.error.HTTPError:
            pass
    return out or None


def main():
    os.makedirs(PLUGIN_DIR, exist_ok=True)
    results = []
    for pid, repo in PLUGINS:
        target = os.path.join(PLUGIN_DIR, pid)
        if os.path.isdir(target) and os.path.exists(os.path.join(target, "main.js")):
            results.append((pid, "已存在，跳过", ""))
            continue
        try:
            files = try_release(repo) or try_raw(repo)
        except Exception as e:  # noqa: BLE001
            results.append((pid, f"失败: {type(e).__name__} {e}", ""))
            continue
        if not files or "manifest.json" not in files or "main.js" not in files:
            results.append((pid, "失败: 未取到 main.js/manifest.json", ""))
            continue
        os.makedirs(target, exist_ok=True)
        for name, blob in files.items():
            with open(os.path.join(target, name), "wb") as fh:
                fh.write(blob)
        try:
            mf = json.loads(files["manifest.json"].decode("utf-8"))
            ver = mf.get("version", "?")
            minapp = mf.get("minAppVersion", "?")
            results.append((pid, "OK", f"v{ver} minApp={minapp} files={sorted(files)}"))
        except Exception:  # noqa: BLE001
            results.append((pid, "OK(manifest解析失败)", str(sorted(files))))

    print(f"{'插件':<32}{'状态':<14}详情")
    print("-" * 100)
    for pid, status, extra in results:
        print(f"{pid:<32}{status:<14}{extra}")

    bad = [r for r in results if not r[1].startswith("OK") and "跳过" not in r[1]]
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
