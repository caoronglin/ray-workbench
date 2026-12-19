#!/usr/bin/env python3
"""安装 Minimal 主题配套插件（kepano 官方）。"""
import json
import os
import sys
import urllib.error
import urllib.request

PLUGINS = [
    ("obsidian-minimal-settings", "kepano/obsidian-minimal-settings"),
    ("obsidian-hider", "kepano/obsidian-hider"),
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
    try:
        rel = get_json(f"https://api.github.com/repos/{repo}/releases/latest")
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise
    urls = {a["name"]: a["browser_download_url"] for a in rel.get("assets", [])}
    out = {n: fetch(urls[n]) for n in WANTED if n in urls}
    return out or None


def try_raw(repo):
    try:
        info = get_json(f"https://api.github.com/repos/{repo}")
    except urllib.error.HTTPError:
        return None
    branch = info.get("default_branch", "main")
    out = {}
    for name in WANTED:
        try:
            out[name] = fetch(f"https://raw.githubusercontent.com/{repo}/{branch}/{name}")
        except urllib.error.HTTPError:
            pass
    return out or None


def main():
    os.makedirs(PLUGIN_DIR, exist_ok=True)
    for pid, repo in PLUGINS:
        target = os.path.join(PLUGIN_DIR, pid)
        if os.path.exists(os.path.join(target, "main.js")):
            print(f"{pid}: 已存在，跳过")
            continue
        files = try_release(repo) or try_raw(repo)
        if not files or "main.js" not in files or "manifest.json" not in files:
            print(f"{pid}: ❌ 下载失败")
            return 1
        os.makedirs(target, exist_ok=True)
        for name, blob in files.items():
            with open(os.path.join(target, name), "wb") as fh:
                fh.write(blob)
        mf = json.loads(files["manifest.json"].decode("utf-8"))
        print(f"{pid}: OK v{mf.get('version')} minApp={mf.get('minAppVersion')} "
              f"id={mf.get('id')} 文件={sorted(files)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
