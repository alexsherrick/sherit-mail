#!/usr/bin/env python3
"""The pushed-copy timer counts only conversations the user opened. pushedThread() claims the copy a push brought
down for an open, and also in the background (the body prefetch, an open conversation following its row); all of it was recorded as
open-thread:pushed, so two background claims of 3.9 s on Windows read as a slow notification open. In Chromium with the app's fake
network (test/mock-fetch.js), a hub conversation with no cached body and a pushed copy on the device:
  - claimed in the background: recorded as pushed:background, not open-thread:pushed;
  - opened: recorded as open-thread:pushed, and the conversation is drawn from that copy;
  - no page errors.
CONTROL: APP_JS_SRC=<an app.js from before the change> fails the background check.
Usage: python3 test/pushedtimer.py"""
import os, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import preview
from playwright.sync_api import sync_playwright

if os.environ.get("APP_JS_SRC"):
    preview.BUNDLE = "\n".join((preview.CLIENT / f).read_text() for f in ["perf.js", "store.js", "sync.js", "queue.js", "search.js", "trust.js"]
                               ).replace("__VERSION__", "test") + "\n" + Path(os.environ["APP_JS_SRC"]).read_text().replace("__VERSION__", "test")
srv = preview.serve(); base = f"http://127.0.0.1:{srv.server_address[1]}/"
fails = []
def check(c, m):
    print(("ok   " if c else "FAIL ") + m); (c or fails.append(m))
ID = "11111111-1111-1111-1111-111111111111"; KEY = "hub|" + ID
# no cached body, nothing prerendered, and the hub's answer for this conversation kept as a pushed copy, as sw.js keeps one
SEED = """async ([id, key]) => { const mh = window.mh; await mh.idb.clear('bodies'); mh.prerendered.delete(key);
  const raw = await (await fetch('/api/threads/' + id)).json(); await mh.idb.meta('pf:' + key, { kind: 'hub', account: 'hub', id, raw, at: Date.now() }); return !!raw.messages; }"""
TIMERS = "() => { const S = window.mh.perf.stats; return { open: S['open-thread:pushed'] ? S['open-thread:pushed'].n : 0, bg: S['pushed:background'] ? S['pushed:background'].n : 0 }; }"
with sync_playwright() as pw:
    b = pw.chromium.launch(); page = b.new_page(viewport={"width": 1300, "height": 800}); errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
    page.goto(base); page.wait_for_function(f"window.mh && window.mh.state.threads.has('{KEY}')", timeout=30000); preview.settle(page, 1200)
    page.evaluate("() => window.mh.perf.reset()")
    check(page.evaluate(SEED, [ID, KEY]), "the pushed copy is on the device")
    got = page.evaluate("async (key) => { const d = await window.mh.pushedThread(window.mh.state.threads.get(key)); return !!(d && d.messages && d.messages.length); }", KEY)
    tm = page.evaluate(TIMERS)
    check(got and tm["bg"] == 1 and tm["open"] == 0, f"a background claim is pushed:background, not an open ({got}, {tm})")
    page.evaluate("() => window.mh.perf.reset()")
    page.evaluate(SEED, [ID, KEY])
    page.evaluate("async (key) => { await window.mh.openThread(key); }", KEY); preview.settle(page, 600)
    tm = page.evaluate(TIMERS); shown = page.evaluate("() => document.querySelectorAll('#msgs .m').length")
    check(tm["open"] == 1 and tm["bg"] == 0 and shown >= 1, f"an open drawn from the pushed copy is open-thread:pushed ({tm}, {shown} message(s) shown)")
    check(not errs, f"no page errors {errs[:2]}")
    b.close()
print(f"{len(fails)} failed" if fails else "all pushed-timer checks passed")
sys.exit(1 if fails else 0)
