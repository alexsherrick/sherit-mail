#!/usr/bin/env python3
"""run_all: alone (it times a held finger, a moving mouse and a burst of arrivals 20 ms apart, which a loaded machine would stretch).
New mail arrives as one moment. Ten conversations handed to the page back to back, as the Mac and Windows apps
hand one per notification (mh.acceptStash), each finished before the next, used to redraw the list ten
times in a fraction of a second, every row jumping each time. In WebKit and Chromium, with the app's fake network (test/mock-fetch.js):
  - at the top of the list, ten arrivals handed over one after another change the list once, with all ten in it, newest first;
  - the rows already on screen glide to their places and the new ones fade in (Web Animations on the rows in that same change);
  - with reduced motion: still one change, and nothing animates;
  - a finger on the list holds the arrival: nothing moves while it is down, and the mail goes in once it lifts;
  - a mouse moving over the list at the top holds it too, until the mouse has been still for a second;
  - scrolled down: the row at the top of the view stays on its pixel, a pill says "5 new", and the pill takes you to the top;
  - no page errors.
CONTROL: APP_JS_SRC=<an app.js from before the change> changes the list once per arrival, animates nothing, moves rows under the
finger and shows no pill.
Usage: python3 test/arrivals.py"""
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

# Forty older conversations, so the list scrolls; the arrivals are newer than all of them.
INIT = """(() => {
  const hrow = (id, at, name, addr, subject) => ({ id, subject_norm: subject.toLowerCase(), participants: '[]', last_message_at: at, message_count: 1, state: 'inbox', starred: 0, unread: 1, labels: '[]',
    last: { id: 'm-' + id, direction: 'in', from_addr: addr, from_name: name, identity: 'sam@yourdomain.example', subject, snippet: subject, created_at: at, message_id: '<' + id + '@arrive.example>', to_addrs: '[{"address":"sam@yourdomain.example"}]' } });
  window.__hrow = hrow;
  window.__mockSetup = (m) => { for (let i = 0; i < 40; i++) { const at = new Date(Date.UTC(2026, 8, 8, 12) - i * 3600e3).toISOString(); m.hubThreads.push(hrow('a0000000-0000-4000-8000-' + String(i).padStart(12, '0'), at, 'Older ' + i, 'older' + i + '@arrive.example', 'Older note ' + i)); } };
})();"""
# n conversations handed over the way the native apps call acceptStash: with gap, one after another, each finished before the next (a
# queue of notifications played back as the window comes forward); without, all at the same moment
DELIVER = """async (a) => { const [n, tag, gap] = a; const base = Date.now(); const calls = [];
  for (let i = 0; i < n; i++) {
    const id = 'b' + tag + '000000-0000-4000-8000-' + String(i).padStart(12, '0'); const at = new Date(base - (n - i) * 1000).toISOString();
    const msg = { id: 'n-' + id, direction: 'in', from_addr: 'new' + i + '@arrive.example', from_name: 'New ' + tag + i, identity: 'sam@yourdomain.example', to_addrs: [{ address: 'sam@yourdomain.example' }], cc_addrs: [],
      subject: 'Arrival ' + tag + i, body_text: 'hello ' + i, body_html: '', created_at: at, message_id: '<' + id + '@arrive.example>' };
    window.__mock.hubThreads.unshift({ ...window.__hrow(id, at, msg.from_name, msg.from_addr, msg.subject) });
    window.__mock.routes['GET /api/threads/' + id] = { thread: { id, state: 'inbox', starred: 0, unread: 1, labels: '[]' }, messages: [msg] };
    const call = window.mh.acceptStash({ kind: 'imap', account: 'hub', id, at: Date.now(), raw: { thread: { id, state: 'inbox', starred: 0, unread: 1, labels: '[]' }, messages: [msg] } });
    if (gap == null) { calls.push(call); continue; }
    await call; await new Promise((r) => setTimeout(r, gap));   // one after another, each finished before the next: a queue played back
  }
  if (gap == null) await Promise.all(calls); }"""
# Every change to the list's rows from now on: how many rows, and how many animations were running on it right after
WATCH = """() => { const el = document.querySelector('#threads'); window.__changes = []; let last = [...el.querySelectorAll('.t')].map((r) => r.dataset.key).join();
  window.__obs?.disconnect(); window.__obs = new MutationObserver(() => { const keys = [...el.querySelectorAll('.t')].map((r) => r.dataset.key); const j = keys.join();
    if (j !== last) { last = j; window.__changes.push({ rows: keys.length, anims: (el.getAnimations ? el.getAnimations({ subtree: true }) : []).length, top: keys.slice(0, 3) }); } });
  window.__obs.observe(el, { childList: true, subtree: true }); }"""
CHANGES = "() => window.__changes"
ARRIVED = "(tag) => [...document.querySelectorAll('#threads .t')].filter((r) => r.textContent.includes('Arrival ' + tag)).length"
TOPROW = """() => { const el = document.querySelector('#threads'), top = el.getBoundingClientRect().top;
  for (const d of el.children) if (d.dataset.key && d.getBoundingClientRect().bottom > top + 1) return { key: d.dataset.key, off: Math.round(d.getBoundingClientRect().top - top) }; return null; }"""
PILL = "() => { const b = document.querySelector('#newpill'); return b ? { on: b.classList.contains('on') && getComputedStyle(b).display !== 'none', text: b.textContent } : { on: false, text: '' }; }"
DOWN = """() => { const r = document.querySelectorAll('#threads .t')[2]; r.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: 200, clientY: r.getBoundingClientRect().top + 10 })); }"""
UP = """() => { const r = document.querySelectorAll('#threads .t')[2]; r.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: 200, clientY: r.getBoundingClientRect().top + 10 })); }"""   # on the row, as a real lift is
READY = "window.mh && window.mh.state && window.mh.state.threads.size >= 40 && window.mh.state.me"

def page_for(b, vp, touch, reduced=False):
    ctx = b.new_context(viewport=vp, has_touch=touch, is_mobile=touch, reduced_motion="reduce" if reduced else "no-preference")
    page = ctx.new_page(); errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
    page.add_init_script(INIT); page.goto(base); page.wait_for_function(READY, timeout=20000); preview.settle(page, 700)
    page.evaluate("() => { document.querySelector('#threads').scrollTop = 0; }"); preview.settle(page, 200)
    return page, errs

def run(pw, engine):
    b = getattr(pw, engine).launch()
    for dev, vp, touch in (("phone", {"width": 390, "height": 844}, True), ("computer", {"width": 1280, "height": 860}, False)):
        tag = f"{engine} {dev}"
        # 1. at the top: ten back to back
        page, errs = page_for(b, vp, touch)
        rows0 = page.evaluate("() => document.querySelectorAll('#threads .t').length")
        page.evaluate(WATCH); page.evaluate(DELIVER, [10, "a", 20]); preview.settle(page, 1500)
        ch = page.evaluate(CHANGES); n = page.evaluate(ARRIVED, "a")
        check(n == 10, f"{tag}: all ten arrivals are in the list ({n})")
        check(len(ch) == 1, f"{tag}: ten arrivals change the list once, not once each ({len(ch)} changes: {[c['rows'] for c in ch]})")
        check(bool(ch) and ch[0]["rows"] >= rows0 + 10, f"{tag}: that one change brings all ten in")
        check(bool(ch) and ch[0]["anims"] > 0, f"{tag}: the rows glide and the new ones fade in ({ch[0]['anims'] if ch else 0} animations)")
        top = page.evaluate("() => [...document.querySelectorAll('#threads .t')].slice(0, 1).map((r) => r.textContent)")
        check(bool(top) and "Arrival a9" in top[0], f"{tag}: the newest arrival is at the top")
        check(page.evaluate("() => document.querySelector('#threads').scrollTop") < 1, f"{tag}: the list stays at the top")
        check(not errs, f"{tag}: no page errors ({errs[:1]})")
        page.context.close()
        # 2. reduced motion: one change, nothing moves
        page, errs = page_for(b, vp, touch, reduced=True)
        page.evaluate(WATCH); page.evaluate(DELIVER, [6, "r", 20]); preview.settle(page, 1500); ch = page.evaluate(CHANGES)
        check(len(ch) == 1 and ch[0]["anims"] == 0, f"{tag}, reduced motion: one change and no animation ({[(c['rows'], c['anims']) for c in ch]})")
        page.context.close()
        # 3. a finger on the list holds the arrival until it lifts
        page, errs = page_for(b, vp, touch)
        # a short touch, under the 500 ms that makes it a long press (which selects the row, and a selection holds them too)
        page.evaluate(WATCH); page.evaluate(DOWN); page.evaluate(DELIVER, [3, "h", 20]); page.wait_for_timeout(300)
        held = page.evaluate(ARRIVED, "h")
        check(held == 0, f"{tag}: nothing goes in while a finger is on the list ({held} arrived under it)")
        page.evaluate(UP); preview.settle(page, 1200)
        check(page.evaluate(ARRIVED, "h") == 3, f"{tag}: once the finger lifts, the three go in")
        check(len(page.evaluate(CHANGES)) == 1, f"{tag}: in one change")
        page.context.close()
        # 4. a mouse moving over the list at the top holds it until the mouse is still
        if not touch:
            page, errs = page_for(b, vp, touch)
            page.mouse.move(300, 300); page.evaluate(DELIVER, [2, "m", 20])
            for i in range(6): page.mouse.move(300 + (i % 2) * 6, 300 + i * 3); page.wait_for_timeout(120)
            moving = page.evaluate(ARRIVED, "m")
            check(moving == 0, f"{tag}: nothing goes in while the mouse moves over the list ({moving})")
            preview.settle(page, 1800)
            check(page.evaluate(ARRIVED, "m") == 2, f"{tag}: once the mouse is still, they go in")
            page.context.close()
        # 5. scrolled down: the place holds, a pill counts what arrived above, and takes you to the top
        page, errs = page_for(b, vp, touch)
        page.evaluate("() => { document.querySelector('#threads').scrollTop = 900; }"); preview.settle(page, 400)
        before = page.evaluate(TOPROW); page.evaluate(DELIVER, [5, "s", 20]); preview.settle(page, 1500); after = page.evaluate(TOPROW)
        check(bool(before) and bool(after) and before["key"] == after["key"] and abs(before["off"] - after["off"]) <= 1, f"{tag}, scrolled: the row at the top of the view stays on its pixel ({before} -> {after})")
        p = page.evaluate(PILL)
        check(p["on"] and "5 new" in p["text"], f"{tag}, scrolled: a pill says 5 new ({p})")
        if p["on"]: page.click("#newpill")
        try: page.wait_for_function("document.querySelector('#threads').scrollTop < 2", timeout=3000)   # a smooth scroll, about 600 ms
        except Exception: pass
        check(page.evaluate("() => document.querySelector('#threads').scrollTop") < 2, f"{tag}, scrolled: the pill takes you to the top")
        check(not page.evaluate(PILL)["on"], f"{tag}, scrolled: and goes away")
        check(not errs, f"{tag}, scrolled: no page errors ({errs[:1]})")
        page.context.close()
    b.close()

with sync_playwright() as pw:
    for engine in ("chromium", "webkit"): run(pw, engine)
srv.shutdown()
print(f"{len(fails)} failed" if fails else "all passed")
sys.exit(1 if fails else 0)
