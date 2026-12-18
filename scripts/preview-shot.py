"""Workbench 预览页截图 + console 错误检查（webapp-testing 套路）。

用法：
  python /tmp/pwvenv/bin/python scripts/preview-shot.py <preview_dir> <out.png> [--dark]
"""
import sys, subprocess, time, socket
from playwright.sync_api import sync_playwright

preview_dir = sys.argv[1] if len(sys.argv) > 1 else "/tmp/owb-preview"
out_png = sys.argv[2] if len(sys.argv) > 2 else "/tmp/owb-preview.png"
light = "--light" in sys.argv

# find a free port
s = socket.socket()
s.bind(("127.0.0.1", 0))
port = s.getsockname()[1]
s.close()

server = subprocess.Popen(
    [sys.executable, "-m", "http.server", str(port), "--bind", "127.0.0.1", "--directory", preview_dir],
    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
)
time.sleep(0.8)

errors = []
try:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, channel="chrome", args=["--force-color-profile=srgb"])
        page = browser.new_page(viewport={"width": 1440, "height": 1100})
        page.on("console", lambda m: errors.append(f"{m.type}: {m.text}") if m.type in ("error", "warning") else None)
        page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
        page.goto(f"http://127.0.0.1:{port}/index.html")
        if light:
            page.evaluate("document.body.className = 'theme-light'")
        page.wait_for_function("() => window.__OWB_READY === true", timeout=15000)
        page.wait_for_timeout(1200)  # let壁纸/动画 settle
        page.screenshot(path=out_png, full_page=True)
        # 顺带取一些结构度量
        dims = page.evaluate("""() => ({
            cards: document.querySelectorAll('.owb-card').length,
            icons: document.querySelectorAll('.svg-icon').length,
            emptySlots: document.querySelectorAll('.owb-empty-slot').length,
            scrollH: document.documentElement.scrollHeight,
            heroW: document.querySelector('.owb-hero')?.getBoundingClientRect().width || 0
        })""")
        print("dims:", dims)
        browser.close()
finally:
    server.terminate()

print("console issues:", errors[:12] if errors else "none")
print("screenshot:", out_png)
