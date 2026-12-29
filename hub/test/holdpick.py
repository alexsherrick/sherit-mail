#!/usr/bin/env python3
"""Send later on a reply offers "Hold it if someone replies first". In WebKit and Chromium with the app's fake network
(test/mock-fetch.js), what the app asks the hub to schedule:
  - a hub conversation's reply: the picker shows the box, ticked; the schedule carries the conversation (ref) and the reply box as a
    draft's content (hold: kind reply, the conversation's key, the text as typed);
  - unticked: no hold and no ref, and the choice is saved (holdIfReply false); the next picker opens unticked;
  - a Gmail conversation's reply from its own account: the box too, with the Gmail key;
  - the compose window's Send later: no box;
  - no page errors.
CONTROL: APP_JS_SRC=<an app.js from before the change> fails the box checks.
Usage: python3 test/holdpick.py"""
import os, sys, json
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
HUB = "11111111-1111-1111-1111-111111111111"; GMAIL = "sam.owner.sxsw@gmail.com"
SETUP = """window.__mockSetup = (mk) => { mk.routes['POST /api/schedule'] = { ok: true, id: 'sch-1', due_at: new Date(Date.now() + 3600e3).toISOString() }; };"""
RECORD = """() => { if (window.__bodies) return; window.__bodies = []; const f = window.fetch; window.fetch = async (u, o = {}) => { const s = String(u);
  if (/\\/api\\/(schedule|prefs)/.test(s) && (o.method || 'GET') !== 'GET') window.__bodies.push({ u: s.replace(/^https?:\\/\\/[^/]+/, ''), m: o.method, b: o.body ? JSON.parse(o.body) : null }); return f(u, o); }; }"""
# type a reply, press Send later; what the picker shows
LATER = """async (text) => { window.__bodies.length = 0; const t = document.querySelector('#rtext'); t.value = text; t.dispatchEvent(new Event('input'));
  document.querySelector('#rlater').click(); for (let i = 0; i < 30 && !document.querySelector('#tmodal').classList.contains('on'); i++) await new Promise((r) => setTimeout(r, 100));
  const box = document.querySelector('#thold'); return { open: document.querySelector('#tmodal').classList.contains('on'), box: !!box, checked: box ? box.checked : null }; }"""
PICK = """async (untick) => { if (untick) { const b = document.querySelector('#thold'); if (b) b.checked = false; }
  document.querySelector('#tcard button[data-i]').click(); for (let i = 0; i < 30 && !window.__bodies.some((x) => x.u === '/api/schedule'); i++) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 300)); const s = window.__bodies.find((x) => x.u === '/api/schedule'); const p = window.__bodies.filter((x) => x.u === '/api/prefs').map((x) => x.b);
  return { body: s ? s.b : null, prefs: p }; }"""
with sync_playwright() as pw:
    for engine in (pw.webkit, pw.chromium):
        name = engine.name
        b = engine.launch(); page = b.new_page(viewport={"width": 1300, "height": 800}); errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        page.add_init_script(SETUP)
        page.goto(base); page.wait_for_function("window.mh && window.mh.state.threads.size >= 4", timeout=30000); preview.settle(page, 800)
        page.evaluate(RECORD)
        # 1. a hub conversation: the box, ticked; the schedule carries the conversation and the reply as a draft
        page.evaluate("async (k) => { await window.mh.openThread(k); }", "hub|" + HUB); preview.settle(page, 600)
        r = page.evaluate(LATER, "Monday works.")
        check(r["open"] and r["box"] and r["checked"], f"{name}: a hub reply's Send later shows the box, ticked ({r})")
        s = page.evaluate(PICK, False); body = s["body"] or {}; hold = body.get("hold") or {}
        check(body.get("kind") == "send_later" and body.get("ref") == HUB and hold.get("kind") == "reply" and hold.get("key") == "hub|" + HUB and hold.get("text") == "Monday works." and "files" not in hold,
              f"{name}: the schedule carries the conversation and the reply as written ({json.dumps({k: body.get(k) for k in ('kind', 'ref', 'account')})}, {json.dumps(hold)[:160]})")
        # 2. unticked: no hold, no ref, the choice saved; the next picker opens unticked
        preview.settle(page, 400)
        r = page.evaluate(LATER, "Second thought.")
        s = page.evaluate(PICK, True); body = s["body"] or {}
        check(r["box"] and body.get("kind") == "send_later" and "hold" not in body and "ref" not in body, f"{name}: unticked, no hold and no conversation ({sorted(body.keys())})")
        check({"holdIfReply": False} in s["prefs"], f"{name}: the choice is saved ({s['prefs']})")
        preview.settle(page, 400)
        r = page.evaluate(LATER, "Third.")
        check(r["box"] and r["checked"] is False, f"{name}: the next picker opens unticked ({r})")
        page.evaluate("() => { const b = document.querySelector('#thold'); if (b) b.checked = true; }"); s = page.evaluate(PICK, False)
        check({"holdIfReply": True} in s["prefs"] and (s["body"] or {}).get("hold"), f"{name}: ticked again, saved and held ({s['prefs']})")
        # 3. a Gmail conversation, replied from its own account
        preview.settle(page, 400)
        page.evaluate("async (k) => { await window.mh.openThread(k); }", GMAIL + "|g1"); preview.settle(page, 800)
        frm = page.evaluate("() => document.querySelector('#rfrom').value")
        r = page.evaluate(LATER, "Sounds good.")
        s = page.evaluate(PICK, False); body = s["body"] or {}; hold = body.get("hold") or {}
        check(r["box"] and body.get("account") == GMAIL and body.get("ref") == "g1" and hold.get("key") == GMAIL + "|g1" and hold.get("text") == "Sounds good.",
              f"{name}: a Gmail reply from its account is held with the Gmail key (from {frm}, {json.dumps({k: body.get(k) for k in ('account', 'ref')})}, key {hold.get('key')})")
        # 4. the compose window: no box
        preview.settle(page, 400)
        r = page.evaluate("""async () => { window.mh.openCompose(); await new Promise((r) => setTimeout(r, 200)); const from = document.querySelector('#cfrom'); if (!from.value) { from.value = from.options[0].value; from.dispatchEvent(new Event('change')); }
          document.querySelector('#cto').value = 'bob@friend.example'; document.querySelector('#csub').value = 'Plan'; document.querySelector('#ctext').value = 'See you then.';
          document.querySelector('#clater').click(); for (let i = 0; i < 30 && !document.querySelector('#tmodal').classList.contains('on'); i++) await new Promise((r) => setTimeout(r, 100));
          const out = { open: document.querySelector('#tmodal').classList.contains('on'), box: !!document.querySelector('#thold') }; document.querySelector('#tcancel').click(); return out; }""")
        check(r["open"] and not r["box"], f"{name}: the compose window's Send later has no box ({r})")
        check(not errs, f"{name}: no page errors {errs[:2]}")
        b.close()
print(f"{len(fails)} failed" if fails else "all hold-picker checks passed")
sys.exit(1 if fails else 0)
