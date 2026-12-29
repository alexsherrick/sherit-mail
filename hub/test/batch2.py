#!/usr/bin/env python3
"""Gmail and Apple Mail's other everyday actions: Forward all, Mark unread from here, Delete this message (Gmail)
and a picture pasted into what you are writing. In WebKit and Chromium, with the app's fake network (test/mock-fetch.js):
  - the conversation's menu offers Forward all: a new message "Fwd: <subject>" carrying every message oldest first, each under its
    forwarded header, with the conversation's file attached;
  - each message's More offers Mark unread from here: the conversation is marked unread, as the toolbar's Unread does;
  - in a Gmail conversation More offers Delete this message: Gmail is asked to trash that message (messages/<id>/trash) and the
    conversation is drawn again without it; a hub conversation does not offer it;
  - a picture pasted into a new message or a reply joins its files, named for when it was pasted; pasted text stays text;
  - no page errors.
CONTROL: APP_JS_SRC=<an app.js from before the change> fails every check but the last.
Usage: python3 test/batch2.py"""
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
TID = "33333333-3333-3333-3333-333333333333"; KEY = "hub|" + TID
SETUP = """([tid]) => { window.__mock.routes['GET /api/threads/' + tid] = { thread: { id: '3333', state: 'inbox', starred: 0, unread: 0, labels: '[]' }, messages: [
  { id: 'p1', direction: 'in', from_addr: 'bookings@airline.example', from_name: 'Airline Example', identity: 'sam@yourdomain.example', to_addrs: [{ address: 'sam@yourdomain.example' }], cc_addrs: [], subject: 'Your trip confirmation', body_text: 'Seat 12A is yours.', body_html: null, created_at: '2026-07-30T04:47:00Z', attachments: [{ id: 'a1', filename: 'itinerary.pdf', content_type: 'application/pdf', size_bytes: 9 }], message_id: '<p1@airline.example>', labels: '[]' },
  { id: 'p2', direction: 'out', from_addr: 'sam@yourdomain.example', from_name: 'Sam Owner', identity: 'sam@yourdomain.example', to_addrs: [{ address: 'bookings@airline.example' }], cc_addrs: [], subject: 'Re: Your trip confirmation', body_text: 'Can I change seats?', body_html: null, created_at: '2026-07-31T09:00:00Z', attachments: [], message_id: '<p2@yourdomain.example>', labels: '[]' }] };
  window.__mock.routes['GET /api/att/a1'] = { __b64: btoa('%PDF-1.4 x') }; window.__mock.routes['GET /api/att/a1?name=itinerary.pdf'] = { __b64: btoa('%PDF-1.4 x') };
  window.__asked = []; const f = window.fetch; window.fetch = (u, o) => { window.__asked.push((o && o.method || 'GET') + ' ' + String(u)); return f(u, o); }; }"""
GSETUP = """() => { const b64u = (s) => btoa(s).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, ''); const now = Date.now();
  const msg = (id, from, subj, t, labels, body) => ({ id, threadId: 'g1', labelIds: labels, internalDate: String(t), snippet: body, payload: { headers: [{ name: 'From', value: from }, { name: 'To', value: 'sam.owner.sxsw@gmail.com' }, { name: 'Subject', value: subj }, { name: 'Date', value: new Date(t).toUTCString() }, { name: 'Message-ID', value: '<' + id + '@mail.gmail.com>' }], mimeType: 'text/plain', body: { data: b64u(body) } } });
  const both = { id: 'g1', messages: [msg('gm0', 'Alice <alice@example.com>', 'Personal note', now - 7200e3, ['INBOX'], 'first note body'), msg('gm1', 'Alice <alice@example.com>', 'Re: Personal note', now - 3600e3, ['INBOX', 'UNREAD'], 'second note body')] };
  const after = { id: 'g1', messages: [{ ...both.messages[0], labelIds: ['TRASH'] }, both.messages[1]] };
  window.__mock.routes['GET gmail:threads/g1?'] = both; window.__mock.routes['POST gmail:messages/gm0/trash'] = {};
  window.__mock.afterTrash = after; }"""
OPEN = """async (k) => { window.mh.prerendered.delete(k); await window.mh.idb.delAll('bodies', (await window.mh.idb.getByIndex('bodies', 'threadKey', k)).map((x) => x.key)); await window.mh.openThread(k); }"""
MORE_FROM = "(who) => { const c = [...document.querySelectorAll('#msgs .m')].find((x) => x.textContent.includes(who)); const b = c && c.querySelector('[data-mact=more]'); if (!b) return null; b.click(); return [...document.querySelectorAll('#menu.on [data-mm]')].map((x) => x.textContent.trim()); }"
PASTE = """([sel, kind]) => { const box = document.querySelector(sel); const dt = new DataTransfer();
  if (kind === 'image') dt.items.add(new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'image.png', { type: 'image/png' })); else dt.setData('text/plain', 'just words');
  const e = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }); box.dispatchEvent(e); return e.defaultPrevented; }"""
FILES = "(sel) => [...document.querySelector(sel).files].map((f) => f.name)"

with sync_playwright() as pw:
    for engine in (pw.webkit, pw.chromium):
        name = engine.name
        b = engine.launch(); page = b.new_page(viewport={"width": 1300, "height": 800}); errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        page.goto(base); page.wait_for_function("window.mh && window.mh.state.threads.size >= 4", timeout=30000); preview.settle(page, 800)
        page.evaluate(SETUP, [TID]); page.evaluate(OPEN, KEY); preview.settle(page, 900)
        # 1. Forward all
        page.evaluate("() => document.querySelector('#actions button[data-act=more]')?.click()"); preview.settle(page, 300)
        lab = page.evaluate("() => document.querySelector('#menu [data-m=fwdall]')?.textContent.trim() || null")
        page.evaluate("() => document.querySelector('#menu [data-m=fwdall]')?.click()"); preview.settle(page, 1200)
        c = page.evaluate("() => ({ on: document.querySelector('#cmodal').classList.contains('on'), sub: document.querySelector('#csub').value, text: document.querySelector('#ctext').value, files: [...document.querySelector('#cfiles').files].map((f) => f.name) })")
        t = c["text"]; i1, i2 = t.find("Seat 12A is yours."), t.find("Can I change seats?")
        check(lab == "Forward all" and c["on"] and c["sub"] == "Fwd: Your trip confirmation" and t.count("Forwarded message") == 2 and 0 <= i1 < i2,
              f"{name}: Forward all opens a new message, Fwd: and the subject, every message oldest first under its forwarded header ({lab}, {c['sub']}, {t.count('Forwarded message')} blocks, {i1} < {i2})")
        check(c["files"] == ["itinerary.pdf"], f"{name}: with the conversation's file attached ({c['files']})")
        page.evaluate("() => { document.querySelector('#ctext').value = ''; window.mh.closeCompose ? window.mh.closeCompose() : document.querySelector('#cmodal').classList.remove('on'); }"); preview.settle(page, 300)
        # 4. paste a picture: into a new message and a reply; text stays text
        page.evaluate("() => window.mh.openCompose()"); preview.settle(page, 300)
        took = page.evaluate(PASTE, ["#ctext", "image"]); cf = page.evaluate(FILES, "#cfiles")
        txt = page.evaluate(PASTE, ["#ctext", "text"]); cf2 = page.evaluate(FILES, "#cfiles")
        check(took and len(cf) == 1 and cf[0].startswith("Pasted ") and cf[0].endswith(".png") and not txt and cf2 == cf, f"{name}: a picture pasted into a new message joins its files, named for when it was pasted; text stays text ({cf}, text taken over: {txt})")
        page.evaluate("() => document.querySelector('#cmodal').classList.remove('on')"); preview.settle(page, 200)
        page.evaluate(OPEN, KEY); preview.settle(page, 600); page.evaluate("() => window.mh.openReplySheet({ all: false })"); preview.settle(page, 300)
        took = page.evaluate(PASTE, ["#rtext", "image"]); rf = page.evaluate(FILES, "#rfiles")
        check(took and len(rf) == 1 and rf[0].startswith("Pasted "), f"{name}: and into a reply ({rf})")
        page.evaluate("() => { document.querySelector('#rfiles').value = ''; }")
        # 2. Mark unread from here (and no Delete in a hub conversation)
        page.evaluate(OPEN, KEY); preview.settle(page, 600)
        items = page.evaluate(MORE_FROM, "Airline Example") or []
        check("Mark unread from here" in items and "Delete this message" not in items, f"{name}: More offers Mark unread from here, and a hub conversation no Delete this message ({items})")
        page.evaluate("() => document.querySelector('#menu [data-mm=unread]')?.click()"); preview.settle(page, 600)
        st = page.evaluate("(k) => ({ unread: !!window.mh.state.threads.get(k)?.unread, cur: window.mh.state.cur })", KEY)
        check(st["unread"], f"{name}: Mark unread from here marks the conversation unread, as the toolbar's Unread does ({st})")
        # 3. Delete this message, Gmail
        page.evaluate(GSETUP)
        gkey = page.evaluate("() => [...window.mh.state.threads.values()].find((t) => t.kind === 'gmail' && t.id === 'g1')?.key || null")
        page.evaluate(OPEN, gkey); preview.settle(page, 900)
        n0 = page.evaluate("() => document.querySelectorAll('#msgs .m').length")
        page.evaluate("() => { window.__asked = []; }")
        cards = page.evaluate("() => [...document.querySelectorAll('#msgs .m')].map((x) => x.textContent.includes('first note body'))")
        items = page.evaluate("() => { const c = [...document.querySelectorAll('#msgs .m')].find((x) => x.textContent.includes('first note body')) || document.querySelectorAll('#msgs .m')[1]; const b = c && c.querySelector('[data-mact=more]'); if (!b) return null; b.click(); return [...document.querySelectorAll('#menu.on [data-mm]')].map((x) => x.textContent.trim()); }") or []
        page.evaluate("() => { window.__mock.routes['GET gmail:threads/g1?'] = window.__mock.afterTrash; document.querySelector('#menu [data-mm=del]')?.click(); }"); preview.settle(page, 1500)
        asked = page.evaluate("() => window.__asked.filter((x) => /trash/.test(x))")
        left = page.evaluate("() => [...document.querySelectorAll('#msgs .m')].map((x) => x.textContent.includes('first note body') ? 'first' : x.textContent.includes('second note body') ? 'second' : '?')")
        check("Delete this message" in items and any(x.startswith("POST https://gmail.googleapis.com/gmail/v1/users/me/messages/gm0/trash") for x in asked), f"{name}: in a Gmail conversation Delete this message asks Gmail to trash that message ({n0} shown, {asked})")
        check(left == ["second"], f"{name}: and the conversation is drawn again without it ({left})")
        check(not errs, f"{name}: no page errors {errs[:2]}")
        b.close()
print(f"{len(fails)} failed" if fails else "all batch 2 checks passed")
sys.exit(1 if fails else 0)
