#!/usr/bin/env python3
"""打开指定笔记并用超大视口整页截图（用于验证长页面渲染）。"""
import asyncio
import base64
import json
import sys
import urllib.request

import websockets

CDP = "http://127.0.0.1:9222/json"


def find_page():
    ts = json.loads(urllib.request.urlopen(CDP, timeout=10).read())
    for t in ts:
        if t.get("type") == "page" and "obsidian.md" in t.get("url", ""):
            return t
    return None


async def call(ws, mid, method, params=None):
    await ws.send(json.dumps({"id": mid, "method": method, "params": params or {}}))
    while True:
        m = json.loads(await ws.recv())
        if m.get("id") == mid:
            return m


async def main(path, out, height, width=2560):
    t = find_page()
    if not t:
        sys.exit("未找到 Obsidian 页面")
    async with websockets.connect(t["webSocketDebuggerUrl"], max_size=300 * 1024 * 1024) as ws:
        # 用 Obsidian API 打开目标笔记
        js = (
            "(() => {"
            f"const f = app.vault.getAbstractFileByPath({json.dumps(path)});"
            "if (!f) return 'FILE_NOT_FOUND';"
            "app.workspace.getLeaf(false).openFile(f);"
            "return 'opened';"
            "})()"
        )
        r = await call(ws, 1, "Runtime.evaluate", {"expression": js, "awaitPromise": True})
        print("打开笔记:", r.get("result", {}).get("result", {}).get("value"))
        await asyncio.sleep(3)

        # 放大视口以容纳长页面
        await call(ws, 2, "Emulation.setDeviceMetricsOverride", {
            "width": width, "height": height, "deviceScaleFactor": 1, "mobile": False,
        })
        await asyncio.sleep(2)

        r = await call(ws, 3, "Page.captureScreenshot", {"format": "png"})
        if "result" in r:
            with open(out, "wb") as fh:
                fh.write(base64.b64decode(r["result"]["data"]))
            print("截图已保存:", out)
        else:
            print("截图失败:", r.get("error"))

        await call(ws, 4, "Emulation.clearDeviceMetricsOverride")


if __name__ == "__main__":
    p = sys.argv[1] if len(sys.argv) > 1 else "Home.md"
    o = sys.argv[2] if len(sys.argv) > 2 else "/tmp/page.png"
    h = int(sys.argv[3]) if len(sys.argv) > 3 else 2400
    asyncio.run(main(p, o, h))
