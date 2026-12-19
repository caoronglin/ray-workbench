#!/usr/bin/env python3
"""在 Obsidian 内嵌的 HTML iframe（独立源）中执行 JS，验证脚本是否真的在跑。

用法: python cdp_frame_eval.py "<js expression>"
"""
import asyncio
import json
import sys
import urllib.request

import websockets

CDP = "http://127.0.0.1:9222/json"


def page_ws():
    ts = json.loads(urllib.request.urlopen(CDP, timeout=10).read())
    for t in ts:
        if t.get("type") == "page" and "obsidian.md" in t.get("url", ""):
            return t["webSocketDebuggerUrl"]
    raise SystemExit("未找到 Obsidian 页面 target")


async def main(expr):
    async with websockets.connect(page_ws(), max_size=200 * 1024 * 1024) as ws:
        await ws.send(json.dumps({"id": 1, "method": "Runtime.enable"}))

        contexts = []
        await ws.send(json.dumps({"id": 2, "method": "Page.enable"}))
        await ws.send(json.dumps({"id": 3, "method": "Page.getFrameTree"}))

        frame_id = None
        deadline = asyncio.get_event_loop().time() + 8
        while asyncio.get_event_loop().time() < deadline:
            try:
                raw = await asyncio.wait_for(ws.recv(), timeout=2)
            except asyncio.TimeoutError:
                break
            m = json.loads(raw)
            if m.get("method") == "Runtime.executionContextCreated":
                ctx = m["params"]["context"]
                contexts.append(ctx)
            if m.get("id") == 3:
                tree = m["result"]["frameTree"]

                def walk(node):
                    u = node["frame"].get("url", "")
                    if "localhost" in u or node["frame"].get("url", "").endswith(".html"):
                        return node["frame"]["id"]
                    for c in node.get("childFrames", []):
                        r = walk(c)
                        if r:
                            return r
                    return None

                frame_id = walk(tree)

        target = None
        for c in contexts:
            aux = c.get("auxData", {})
            name = c.get("name", "")
            origin = c.get("origin", "")
            if aux.get("isDefault") and ("localhost" in origin or "localhost" in name):
                target = c["id"]
                break
        if target is None:
            for c in contexts:
                if "localhost" in str(c.get("origin", "")):
                    target = c["id"]
                    break

        if target is None:
            print("未找到 iframe 上下文。已见上下文：")
            for c in contexts[:12]:
                print(f"  id={c['id']} origin={str(c.get('origin'))[:55]} aux={c.get('auxData')}")
            return

        await ws.send(json.dumps({
            "id": 10, "method": "Runtime.evaluate",
            "params": {"expression": expr, "contextId": target,
                       "returnByValue": True, "awaitPromise": True},
        }))
        while True:
            m = json.loads(await ws.recv())
            if m.get("id") == 10:
                r = m.get("result", {})
                if "exceptionDetails" in r:
                    print("JS 异常:", json.dumps(r["exceptionDetails"])[:300])
                else:
                    print(json.dumps(r.get("result", {}).get("value"), ensure_ascii=False, indent=1))
                break


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1] if len(sys.argv) > 1 else "document.title"))
