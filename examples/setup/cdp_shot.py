#!/usr/bin/env python3
"""通过 Chrome DevTools Protocol 截取 Obsidian 页面（不受窗口遮挡影响）。"""
import asyncio
import base64
import json
import sys
import urllib.request

import websockets

CDP = "http://127.0.0.1:9222/json"


def find_page(keyword="obsidian.md"):
    ts = json.loads(urllib.request.urlopen(CDP, timeout=10).read())
    pages = [t for t in ts if t.get("type") == "page" and keyword in t.get("url", "")]
    return pages[0] if pages else None


async def capture(ws_url, out, beyond=True):
    async with websockets.connect(ws_url, max_size=300 * 1024 * 1024) as ws:
        await ws.send(json.dumps({
            "id": 1,
            "method": "Page.captureScreenshot",
            "params": {"format": "png", "captureBeyondViewport": beyond},
        }))
        while True:
            msg = json.loads(await ws.recv())
            if msg.get("id") == 1:
                if "result" in msg:
                    with open(out, "wb") as fh:
                        fh.write(base64.b64decode(msg["result"]["data"]))
                    return True
                print("CDP 错误:", msg.get("error"))
                return False


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else "/tmp/wb.png"
    t = find_page()
    if not t:
        sys.exit("未找到 Obsidian 页面 target")
    print(f"目标: {t.get('title')}")
    ok = asyncio.run(capture(t["webSocketDebuggerUrl"], out))
    print("结果:", "成功 -> " + out if ok else "失败")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
