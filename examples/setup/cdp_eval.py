#!/usr/bin/env python3
"""在 Obsidian 渲染进程里执行 JS 并打印结果。"""
import asyncio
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


async def main(js):
    t = find_page()
    if not t:
        sys.exit("未找到 Obsidian 页面")
    async with websockets.connect(t["webSocketDebuggerUrl"], max_size=100 * 1024 * 1024) as ws:
        await ws.send(json.dumps({
            "id": 1, "method": "Runtime.evaluate",
            "params": {"expression": js, "awaitPromise": True, "returnByValue": True},
        }))
        while True:
            m = json.loads(await ws.recv())
            if m.get("id") == 1:
                res = m.get("result", {})
                if "exceptionDetails" in res:
                    print("JS 异常:", json.dumps(res["exceptionDetails"])[:400])
                print(res.get("result", {}).get("value"))
                return


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1]))
