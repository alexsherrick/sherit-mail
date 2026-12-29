#!/usr/bin/env python3
"""Undo send's window. The app held a message 5 s before sending it; Gmail offers "5, 10, 20, or 30 seconds".
In WebKit and Chromium, with the app's fake network (test/mock-fetch.js):
  - Settings > General > Writing offers Undo send of 5, 10, 20 and 30 seconds, 5 chosen when nothing was;
  - choosing 20 saves it to the hub's prefs;
  - a message sent then is held 20 s (its queue row's time), and the toast says "Sending in 20 s" and offers Undo for that long;
  - with no choice, a message is held 5 s, as before;
  - no page errors.
CONTROL: APP_JS_SRC=<an app.js from before the change> fails the Settings and 20 s checks.
Usage: python3 test/undosend.py"""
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
SPY = """() => { window.__rows = []; window.__prefPuts = []; const q = window.mh.queue; q.__add = q.__add || q.add.bind(q);
  q.add = async (row) => { window.__rows.push({ ...JSON.parse(JSON.stringify(row)), at: Date.now() }); return { key: 'cap' + window.__rows.length }; };
  const f = window.fetch; window.fetch = (u, o = {}) => { if (String(u).includes('/api/prefs') && (o.method || '').toUpperCase() === 'PUT') window.__prefPuts.push(JSON.parse(o.body)); return f(u, o); }; }"""
SEND = """async () => { window.__rows = []; window.mh.openCompose(); document.querySelector('#cto').value = 'pat@friend.example'; document.querySelector('#csub').value = 'Hi';
  document.querySelector('#ctext').value = 'Hello there'; document.querySelector('#csend').click(); await new Promise((r) => setTimeout(r, 900));
  const row = window.__rows.find((x) => x.op === 'send'); const t = document.querySelector('#toast');
  return row ? { held: row.notBefore - row.at, toast: t ? t.textContent : '', undo: !!(t && t.querySelector('button')) } : null; }"""
with sync_playwright() as pw:
    for engine in (pw.webkit, pw.chromium):
        name = engine.name
        b = engine.launch(); page = b.new_page(viewport={"width": 1300, "height": 800}); errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        page.goto(base); page.wait_for_function("window.mh && window.mh.state.threads.size >= 4", timeout=30000); preview.settle(page, 800)
        page.evaluate(SPY)
        r0 = page.evaluate(SEND) or {}
        check(4500 <= (r0.get("held") or 0) <= 5600 and "Sending in 5 s" in (r0.get("toast") or ""), f"{name}: with no choice a message is held 5 s ({r0})")
        page.evaluate("() => window.mh.openSettings()"); preview.settle(page, 500)
        opts = page.evaluate("() => { const s = document.querySelector('#undosend'); return s ? { vals: [...s.options].map((o) => o.value), cur: s.value } : null; }")
        check(opts and opts["vals"] == ["5", "10", "20", "30"] and opts["cur"] == "5", f"{name}: Settings offers Undo send of 5, 10, 20 and 30 seconds, 5 chosen ({opts})")
        if opts:
            page.evaluate("() => { const s = document.querySelector('#undosend'); s.value = '20'; s.dispatchEvent(new Event('change')); }"); preview.settle(page, 300)
        puts = page.evaluate("window.__prefPuts")
        check({"undoSend": 20} in puts, f"{name}: choosing 20 saves it to the hub ({puts})")
        page.evaluate("() => window.mh.closeSettings()"); preview.settle(page, 300)
        r1 = page.evaluate(SEND) or {}
        check(19500 <= (r1.get("held") or 0) <= 20600 and "Sending in 20 s" in (r1.get("toast") or "") and r1.get("undo"), f"{name}: a message sent then is held 20 s, the toast offering Undo ({r1})")
        page.wait_for_timeout(9000)
        still = page.evaluate("() => { const t = document.querySelector('#toast'); return !!(t && t.style.display === 'block' && t.querySelector('button')); }")
        check(still, f"{name}: Undo is still offered 10 s in ({still})")
        check(not errs, f"{name}: no page errors {errs[:2]}")
        b.close()
print(f"{len(fails)} failed" if fails else "all undo-send checks passed")
sys.exit(1 if fails else 0)
