#!/usr/bin/env python3
"""A message as it arrived: Show original, Download message (.eml) and Forward as attachment, on each message,
as Gmail and Apple Mail have them. The hub served a message's bytes (/api/raw) and nothing in the app asked for them. In WebKit and
Chromium, with the app's fake network (test/mock-fetch.js):
  - each message's More offers the three;
  - Show original shows Gmail's summary (Message ID, Created at, From, To, Subject, and SPF, DKIM and DMARC as the receiving server
    found them) over the message as text, its markup not drawn; Close shuts it;
  - Download saves it under its subject, .eml, from the hub's address for it;
  - Forward as attachment opens a new message, "Fwd:" and the subject, with the message attached as an .eml; from a hub address it is
    sent as a file; from Gmail a 7-bit message goes as message/rfc822, 7bit, as RFC 2046 requires, and one that is not goes as a file;
  - a Gmail message is read from the Gmail route;
  - no page errors.
The hub's two routes are test/rawroute.mjs.
CONTROL: APP_JS_SRC=<an app.js from before the change> fails every check but the last.
Usage: python3 test/rawmsg.py"""
import os, sys, base64, email
from email import policy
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
RAW = ("Received: from mx.airline.example by mx.cloudflare.net\r\nAuthentication-Results: mx.cloudflare.net; dkim=pass header.d=airline.example; spf=pass smtp.mailfrom=airline.example; dmarc=pass header.from=airline.example\r\n"
       "Message-ID: <p1@airline.example>\r\nDate: Thu, 30 Jul 2026 04:47:00 +0000\r\nFrom: Airline Example <bookings@airline.example>\r\nTo: sam@yourdomain.example\r\nSubject: Your trip confirmation\r\n"
       "MIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p><b>Seat 12A</b> is yours.</p>\r\n")
RAW8 = RAW.replace("is yours.", "is yours. Caf\u00e9 at gate B.")
SETUP = """([tid, raw, raw8, gm]) => { window.__mock.routes['GET /api/threads/' + tid] = { thread: { id: '3333', state: 'inbox', starred: 0, unread: 0, labels: '[]' }, messages: [
  { id: 'p1', direction: 'in', from_addr: 'bookings@airline.example', from_name: 'Airline Example', identity: 'sam@yourdomain.example', to_addrs: [{ address: 'sam@yourdomain.example' }], cc_addrs: [], subject: 'Your trip confirmation', body_text: null, body_html: '<p><b>Seat 12A</b> is yours.</p>', created_at: '2026-07-30T04:47:00Z', attachments: [], message_id: '<p1@airline.example>', labels: '[]' }] };
  const b64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
  window.__mock.routes['GET /api/raw/p1'] = { __b64: b64(raw) };
  window.__mock.routes['GET /api/gmail/raw/' + encodeURIComponent(gm) + '/gm1'] = { __b64: b64(raw8) };
  window.__fetched = []; const f = window.fetch; window.fetch = (u, o) => { window.__fetched.push(String(u)); return f(u, o); };
  window.__clicked = []; const c = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) { window.__clicked.push({ href: this.getAttribute('href'), download: this.download }); return; } return c.call(this); }; }"""
CAPTURE = "() => { window.__rows = []; const q = window.mh.queue; q.__add = q.__add || q.add.bind(q); q.add = async (row) => { window.__rows.push(JSON.parse(JSON.stringify(row))); return { key: 'cap' + window.__rows.length }; }; }"
OPEN = """async (k) => { window.mh.prerendered.delete(k); await window.mh.idb.delAll('bodies', (await window.mh.idb.getByIndex('bodies', 'threadKey', k)).map((x) => x.key)); await window.mh.openThread(k); }"""
MORE = "() => { const b = document.querySelector('#msgs .m [data-mact=more]'); if (!b) return null; b.click(); return [...document.querySelectorAll('#menu.on [data-mm]')].map((x) => x.textContent.trim()); }"
PICK = "(k) => document.querySelector(`#menu [data-mm=${k}]`)?.click()"
SEND = """async ([from]) => { const f = document.querySelector('#cfrom'); f.value = from; f.dispatchEvent(new Event('change')); document.querySelector('#cto').value = 'pat@friend.example';
  await new Promise((r) => setTimeout(r, 200)); document.querySelector('#csend').click(); await new Promise((r) => setTimeout(r, 1500));
  const row = window.__rows.find((x) => x.op === 'send'); window.__rows = []; if (!row) return null; const d = row.args.draft;
  const raw = d.raw || (row.args.gmail ? window.mh.buildMime(d) : null);
  return { gmail: row.args.gmail || null, atts: (d.attachments || []).map((a) => ({ filename: a.filename, type: a.type, len: a.content.length })), raw: raw ? new TextDecoder().decode(Uint8Array.from(atob(raw.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))) : null }; }"""

def attached(raw):
    m = email.message_from_string(raw, policy=policy.default)
    for p in m.walk():
        if (p.get("Content-Disposition") or "").startswith("attachment"):
            return p.get_content_type(), (p.get("Content-Transfer-Encoding") or "").lower(), p
    return None, None, None

with sync_playwright() as pw:
    for engine in (pw.webkit, pw.chromium):
        name = engine.name
        b = engine.launch(); page = b.new_page(viewport={"width": 1300, "height": 800}); errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        page.goto(base); page.wait_for_function("window.mh && window.mh.state.threads.size >= 4", timeout=30000); preview.settle(page, 800)
        gm = page.evaluate("() => (window.mh.state.gmail.find((g) => g.status === 'active') || {}).email")
        page.evaluate(SETUP, [TID, RAW, RAW8, gm]); page.evaluate(CAPTURE); page.evaluate(OPEN, KEY); preview.settle(page, 800)
        # 1. More offers the three
        items = page.evaluate(MORE) or []
        check(items[-3:] == ["Show original", "Download message (.eml)", "Forward as attachment"], f"{name}: each message's More offers Show original, Download and Forward as attachment ({items})")
        # 2. Show original
        page.evaluate(PICK, "raw"); preview.settle(page, 600)
        o = page.evaluate("""() => { const md = document.querySelector('#rawmodal'); if (!md) return null; const pre = md.querySelector('.rawtext');
          return { on: md.classList.contains('on'), sum: [...md.querySelectorAll('.rawsum tr')].map((r) => [r.cells[0].textContent, r.cells[1].textContent]), text: pre.textContent, kids: pre.children.length }; }""")
        sm = dict(o["sum"]) if o else {}
        check(bool(o) and o["on"] and sm.get("SPF") == "PASS" and sm.get("DKIM") == "PASS" and sm.get("DMARC") == "PASS" and sm.get("Subject") == "Your trip confirmation" and sm.get("Message ID") == "<p1@airline.example>" and "Airline Example" in sm.get("From", ""),
              f"{name}: Show original shows the summary, SPF, DKIM and DMARC as found ({sm})")
        check(bool(o) and "<p><b>Seat 12A</b> is yours.</p>" in o["text"] and o["kids"] == 0, f"{name}: over the message as text, its markup not drawn ({o and o['kids']} elements)")
        page.evaluate("() => document.querySelector('#rawx')?.click()"); preview.settle(page, 200)
        check(not page.evaluate("() => document.querySelector('#rawmodal')?.classList.contains('on')"), f"{name}: Close shuts it")
        # 3. Download
        page.evaluate(MORE); page.evaluate(PICK, "eml"); preview.settle(page, 600)
        clicked = page.evaluate("window.__clicked")
        check(clicked[-1:] == [{"href": "/api/raw/p1?name=Your%20trip%20confirmation.eml", "download": "Your trip confirmation.eml"}] if clicked else False, f"{name}: Download saves it as its subject .eml from the hub's address for it ({clicked[-1:]})")
        # 4. Forward as attachment, from a hub address: a new message, Fwd:, the .eml attached; sent as a file
        page.evaluate(MORE); page.evaluate(PICK, "fwdatt"); preview.settle(page, 600)
        c = page.evaluate("async () => { const f = [...document.querySelector('#cfiles').files]; return { on: document.querySelector('#cmodal').classList.contains('on'), sub: document.querySelector('#csub').value, files: await Promise.all(f.map(async (x) => ({ name: x.name, type: x.type, text: await x.text() }))) }; }")
        check(c["on"] and c["sub"] == "Fwd: Your trip confirmation" and len(c["files"]) == 1 and c["files"][0]["name"] == "Your trip confirmation.eml" and c["files"][0]["type"] == "message/rfc822" and c["files"][0]["text"] == RAW,
              f"{name}: Forward as attachment opens a new message, Fwd: and the subject, the message attached as it arrived ({ {k: c[k] for k in ('on', 'sub')} }, {[(x['name'], x['type'], len(x['text'])) for x in c['files']]})")
        hub_from = page.evaluate("() => (window.mh.state.me.identities[0] || {}).email || 'sam@yourdomain.example'")
        r1 = page.evaluate(SEND, [hub_from]) or {}
        check(r1.get("atts") == [{"filename": "Your trip confirmation.eml", "type": "application/octet-stream", "len": len(base64.b64encode(RAW.encode()))}], f"{name}: from a hub address it goes as a file, every byte ({r1.get('atts')})")
        # 5. from Gmail: a 7-bit message goes as message/rfc822, 7bit
        page.evaluate(OPEN, KEY); preview.settle(page, 500); page.evaluate(MORE); page.evaluate(PICK, "fwdatt"); preview.settle(page, 600)
        r2 = page.evaluate(SEND, [gm]) or {}
        ct, cte, part = attached(r2.get("raw") or "") if r2.get("raw") else (None, None, None)
        inner = part.get_content() if part is not None and ct == "message/rfc822" else None
        check(bool(r2.get("gmail")) and ct == "message/rfc822" and cte == "7bit" and inner is not None and str(inner.get("Subject")) == "Your trip confirmation" and str(inner.get("Message-ID")) == "<p1@airline.example>",
              f"{name}: from Gmail a 7-bit message goes as message/rfc822, 7bit, the message inside whole ({ct}, {cte})")
        # 6. a Gmail message: read from the Gmail route; not 7-bit, so forwarded as a file
        gkey = page.evaluate("() => [...window.mh.state.threads.values()].find((t) => t.kind === 'gmail' && t.id === 'g1')?.key || null")
        page.evaluate(OPEN, gkey); preview.settle(page, 800); page.evaluate("() => { window.__fetched = []; }")
        page.evaluate(MORE); page.evaluate(PICK, "fwdatt"); preview.settle(page, 600)
        fetched = page.evaluate("window.__fetched")
        check(any(u.endswith(f"/api/gmail/raw/{gm.replace('@', '%40')}/gm1") for u in fetched), f"{name}: a Gmail message is read from the Gmail route ({[u for u in fetched if 'raw' in u]})")
        r3 = page.evaluate(SEND, [gm]) or {}
        ct3, cte3, _ = attached(r3.get("raw") or "") if r3.get("raw") else (None, None, None)
        check(ct3 == "application/octet-stream" and cte3 == "base64", f"{name}: one that is not 7-bit goes as a file ({ct3}, {cte3})")
        check(not errs, f"{name}: no page errors {errs[:2]}")
        b.close()
print(f"{len(fails)} failed" if fails else "all original-message checks passed")
sys.exit(1 if fails else 0)
