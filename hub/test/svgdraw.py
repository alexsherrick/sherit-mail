#!/usr/bin/env python3
"""An SVG picture draws whole under the policy the hub serves it with. A shop's SVG carries its photos as data: PNGs and
its colours in a <style>; the hub's policy for pictures, "sandbox; default-src 'none'", might stop the SVG drawing them. In WebKit (the
Mac app) and Chromium, a page shows the same SVG three ways, as an <img> the way a mail does: with no policy, with the SVG's own policy,
and with the picture policy. Checks that:
  - with the SVG policy it draws exactly what it draws with none: its embedded red PNG and its styled blue box;
  - and it draws at all (the red and blue are there).
  - an SVG with a script, opened directly as a page under the SVG policy, runs nothing (with no policy, the control, it does): the
    second lock behind svgSafe, for the worry that kept SVG out before.
The picture policy's result is printed, not checked: it says whether the SVG policy was needed in that engine.
Usage: python3 test/svgdraw.py"""
import base64, struct, sys, threading, zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

fails = []
def check(c, m):
    print(("ok   " if c else "FAIL ") + m); (c or fails.append(m))

def png(w, h, rgb):
    raw = b"".join(b"\x00" + bytes(rgb) * w for _ in range(h))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")
RED = base64.b64encode(png(40, 40, (255, 0, 0))).decode()
SVG = (f'<svg width="200" height="100" viewBox="0 0 200 100" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">'
       f'<style>.b{{fill:#0000ff}}</style><rect class="b" x="110" y="10" width="80" height="80"/>'
       f'<image x="10" y="10" width="80" height="80" preserveAspectRatio="none" xlink:href="data:image/png;base64,{RED}"/></svg>').encode()
POLICY = {"/none.svg": None, "/svg.svg": "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:", "/pic.svg": "sandbox; default-src 'none'"}
PAGE = b"""<!doctype html><meta charset="utf-8"><body>""" + b"".join(f'<img id="{k[1:-4]}" src="{k}" width="200" height="100">'.encode() for k in POLICY) + b"</body>"

EVIL = SVG.replace(b"</svg>", b'<script>location.href="/ran?" + Date.now()</script></svg>')
RAN = []
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        if self.path.startswith("/ran"): RAN.append(self.path); self.send_response(204); self.end_headers(); return
        if self.path in ("/evil-open.svg", "/evil-none.svg"):
            self.send_response(200); self.send_header("content-type", "image/svg+xml")
            if self.path == "/evil-open.svg": self.send_header("content-security-policy", POLICY["/svg.svg"])
            self.end_headers(); self.wfile.write(EVIL); return
        if self.path == "/":
            self.send_response(200); self.send_header("content-type", "text/html"); self.end_headers(); self.wfile.write(PAGE); return
        if self.path in POLICY:
            self.send_response(200); self.send_header("content-type", "image/svg+xml"); self.send_header("x-content-type-options", "nosniff")
            if POLICY[self.path]: self.send_header("content-security-policy", POLICY[self.path])
            self.end_headers(); self.wfile.write(SVG); return
        self.send_response(404); self.end_headers()
srv = ThreadingHTTPServer(("127.0.0.1", 0), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{srv.server_address[1]}/"

COUNT = """async (id) => { const im = document.getElementById(id); if (!im.complete) await new Promise((r) => { im.onload = im.onerror = r; });
  const c = document.createElement('canvas'); c.width = 200; c.height = 100; const x = c.getContext('2d'); x.drawImage(im, 0, 0, 200, 100);
  const d = x.getImageData(0, 0, 200, 100).data; let red = 0, blue = 0; for (let i = 0; i < d.length; i += 4) { if (d[i] > 200 && d[i + 1] < 60 && d[i + 2] < 60) red++; if (d[i + 2] > 200 && d[i] < 60 && d[i + 1] < 60) blue++; }
  return { red, blue, w: im.naturalWidth }; }"""
with sync_playwright() as pw:
    for engine in (pw.webkit, pw.chromium):
        b = engine.launch(); page = b.new_page(); page.goto(base); page.wait_for_load_state("load")
        none, svg, pic = (page.evaluate(COUNT, k) for k in ("none", "svg", "pic"))
        check(none["red"] > 5000 and none["blue"] > 5000, f"{engine.name}: with no policy the SVG draws its PNG and its styled box ({none})")
        check(svg == none, f"{engine.name}: with the SVG policy it draws the same ({svg})")
        def opened(path):   # the control's script leaves the page for a 204, so wait for the navigation to start, not for a load
            RAN.clear()
            try: page.goto(base + path, wait_until="commit", timeout=10000)
            except Exception: pass
            page.wait_for_timeout(1000); return len(RAN)
        ran_none, ran_svg = opened("evil-none.svg"), opened("evil-open.svg")
        check(ran_none >= 1 and ran_svg == 0, f"{engine.name}: an SVG's script opened directly runs under no policy ({ran_none}) and not under the SVG policy ({ran_svg})")
        print(f"     {engine.name}: under the picture policy it draws {pic}" + ("  (the same: that engine does not apply a picture's policy to it)" if pic == none else "  (less: the SVG policy is needed here)"))
        b.close()
srv.shutdown()
print(f"{len(fails)} failed" if fails else "all SVG drawing checks passed")
sys.exit(1 if fails else 0)
