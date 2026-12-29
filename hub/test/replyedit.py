#!/usr/bin/env python3
"""The reply box can change To, Cc, Bcc and the subject. It showed whom a reply went to and nothing else could
be chosen but Reply all; Apple Mail's reply has its To, Cc, Bcc and Subject, Gmail's opens its recipients. In WebKit and Chromium, with
the app's fake network (test/mock-fetch.js):
  - Edit shows To, Cc, Bcc and Subject filled with what the reply goes to by itself; Reply all fills Cc; a field typed in stays put
    when Reply all changes, one not typed in follows;
  - a hub reply goes to the edited To, Cc and Bcc under the edited subject, still answering its message;
  - Undo changes goes back: the reply is sent as it would be by itself;
  - an empty To sends nothing and says so;
  - the edits are kept in the reply's draft and come back with it, and with a send that comes back;
  - a Gmail reply goes to the edited recipients, Bcc in its headers; under a new subject it is not put in the old conversation (Gmail
    threads a reply only under the same subject), under the same one it is;
  - no page errors.
CONTROL: APP_JS_SRC=<an app.js from before the change> fails the edit checks.
Usage: python3 test/replyedit.py"""
import os, sys, email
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
TID = "33333333-3333-3333-3333-333333333333"; KEY = "hub|" + TID; OTHER = "hub|11111111-1111-1111-1111-111111111111"
SETUP = """([tid]) => { window.__mock.routes['GET /api/threads/' + tid] = { thread: { id: '3333', state: 'inbox', starred: 0, unread: 0, labels: '[]' }, messages: [
  { id: 'p1', direction: 'in', from_addr: 'bookings@airline.example', from_name: 'Airline Example', identity: 'sam@yourdomain.example', to_addrs: [{ address: 'sam@yourdomain.example' }], cc_addrs: [], subject: 'Your trip confirmation', body_text: 'Seat 12A.', body_html: '', created_at: '2026-07-30T04:47:00Z', attachments: [], message_id: '<p1@airline.example>', labels: '[]' },
  { id: 'p2', direction: 'in', from_addr: 'pat@friend.example', from_name: 'Pat Example', identity: 'sam@yourdomain.example', to_addrs: [{ address: 'sam@yourdomain.example' }], cc_addrs: [{ address: 'sam@friend.example' }], subject: 'Re: Your trip confirmation', body_text: 'Which terminal?', body_html: '', created_at: '2026-09-07T15:00:00Z', attachments: [], message_id: '<p2@friend.example>', labels: '[]' }] }; }"""
CAPTURE = "() => { window.__rows = []; const q = window.mh.queue; q.__add = q.__add || q.add.bind(q); q.add = async (row) => { window.__rows.push(JSON.parse(JSON.stringify(row))); return { key: 'cap' + window.__rows.length }; }; }"
OPEN = """async (k) => { window.mh.prerendered.delete(k); await window.mh.idb.delAll('bodies', (await window.mh.idb.getByIndex('bodies', 'threadKey', k)).map((x) => x.key)); await window.mh.openThread(k); }"""
FIELDS = """() => { const b = document.querySelector('#reditbox'); return { open: !!b && !b.hidden, to: document.querySelector('#rto2')?.value, cc: document.querySelector('#rcc')?.value, bcc: document.querySelector('#rbcc')?.value, subject: document.querySelector('#rsubj')?.value }; }"""
TYPE = """([id, v]) => { const f = document.querySelector(id); f.value = v; f.dispatchEvent(new Event('input')); }"""
ALL = "(on) => { const c = document.querySelector('#rall'); c.checked = on; c.dispatchEvent(new Event('change')); }"
SEND = """async (typed) => { const t = document.querySelector('#rtext'); t.value = typed; t.dispatchEvent(new Event('input')); await new Promise((r) => setTimeout(r, 200));
  document.querySelector('#rsend').click(); await new Promise((r) => setTimeout(r, 1200));
  const row = window.__rows.find((x) => x.op === 'send'); window.__rows = []; const toast = (document.querySelector('#toast') || {}).textContent || '';
  if (!row) return { row: null, toast }; const d = row.args.draft;
  const raw = d.raw || (row.args.gmail ? window.mh.buildMime(d) : null);
  return { row, toast, replyTo: row.args.replyTo || null, to: d.to || null, cc: d.cc || null, bcc: d.bcc || null, subject: d.subject || null, threadId: d.threadId || null,
    raw: raw ? new TextDecoder().decode(Uint8Array.from(atob(raw.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))) : null }; }"""

with sync_playwright() as pw:
    for engine in (pw.webkit, pw.chromium):
        name = engine.name
        b = engine.launch(); page = b.new_page(viewport={"width": 1300, "height": 800}); errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        page.goto(base); page.wait_for_function("window.mh && window.mh.state.threads.size >= 4", timeout=30000); preview.settle(page, 800)
        page.evaluate(SETUP, [TID]); page.evaluate(CAPTURE); page.evaluate(OPEN, KEY); preview.settle(page, 800)
        # 1. Edit, filled with what the reply goes to by itself; Reply all fills Cc; a typed field stays, an untyped one follows
        page.evaluate("() => document.querySelector('#redit')?.click()"); preview.settle(page, 200)
        f0 = page.evaluate(FIELDS)
        check(f0["open"] and f0["to"] == "pat@friend.example" and f0["cc"] == "" and f0["subject"] == "Re: Your trip confirmation", f"{name}: Edit shows To, Cc, Bcc and Subject as the reply would go ({f0})")
        page.evaluate(ALL, True); f1 = page.evaluate(FIELDS)
        check(f1["cc"] == "sam@friend.example", f"{name}: Reply all fills Cc ({f1['cc']!r})")
        page.evaluate(TYPE, ["#rto2", "pat@friend.example, lee@family.example"]); page.evaluate(ALL, False); f2 = page.evaluate(FIELDS)
        check(f2["to"] == "pat@friend.example, lee@family.example" and f2["cc"] == "", f"{name}: a field typed in stays when Reply all changes, one not typed in follows ({f2['to']!r}, {f2['cc']!r})")
        # 2. sent to the edited recipients, under the edited subject, still answering its message
        page.evaluate(TYPE, ["#rcc", "sam@friend.example"]); page.evaluate(TYPE, ["#rbcc", "me2@else.example"]); page.evaluate(TYPE, ["#rsubj", "Trip: seats and terminal"])
        r1 = page.evaluate(SEND, "Terminal B, seat 12A.") or {}
        check(r1.get("replyTo") == "p2" and r1.get("to") == ["pat@friend.example", "lee@family.example"] and r1.get("cc") == ["sam@friend.example"] and r1.get("bcc") == ["me2@else.example"] and r1.get("subject") == "Trip: seats and terminal",
              f"{name}: a hub reply goes to the edited To, Cc and Bcc under the edited subject, answering its message ({ {k: r1.get(k) for k in ('replyTo', 'to', 'cc', 'bcc', 'subject')} })")
        check(not page.evaluate(FIELDS)["open"], f"{name}: after it goes the box is back to who a reply goes to by itself")
        # 3. Undo changes
        page.evaluate(OPEN, KEY); preview.settle(page, 500)
        page.evaluate("() => document.querySelector('#redit')?.click()"); page.evaluate(TYPE, ["#rto2", "someone@else.example"]); page.evaluate("() => document.querySelector('#reditx')?.click()")
        r2 = page.evaluate(SEND, "As it would go.") or {}
        check(r2.get("replyTo") == "p2" and r2.get("to") is None and r2.get("subject") is None, f"{name}: Undo changes sends the reply as it would go by itself ({ {k: r2.get(k) for k in ('to', 'subject')} })")
        # 4. an empty To
        page.evaluate(OPEN, KEY); preview.settle(page, 500)
        page.evaluate("() => document.querySelector('#redit')?.click()"); page.evaluate(TYPE, ["#rto2", ""])
        r3 = page.evaluate(SEND, "To no one") or {}
        check(r3.get("row") is None and "To is empty" in (r3.get("toast") or ""), f"{name}: an empty To sends nothing and says so ({(r3.get('toast') or '')[:60]!r})")
        # 5. kept in the draft and back with it; and with a send that comes back
        page.evaluate(TYPE, ["#rto2", "lee@family.example"]); page.evaluate(TYPE, ["#rsubj", "Seats"])
        page.evaluate("() => { const t = document.querySelector('#rtext'); t.value = 'Kept in a draft'; t.dispatchEvent(new Event('input')); }"); preview.settle(page, 1800)
        c = page.evaluate("(k) => window.mh.draftCaptureReply(k)", KEY)
        page.evaluate(OPEN, OTHER); preview.settle(page, 500); page.evaluate(OPEN, KEY); preview.settle(page, 900)
        f5 = page.evaluate(FIELDS)
        check((c.get("rcpt") or {}).get("to") == ["lee@family.example"] and f5["open"] and f5["to"] == "lee@family.example" and f5["subject"] == "Seats" and page.input_value("#rtext") == "Kept in a draft",
              f"{name}: the edits are kept in the reply's draft and come back with it ({c.get('rcpt')}, {f5})")
        r4 = page.evaluate(SEND, "Kept in a draft") or {}
        if r4.get("row"):
            page.evaluate(OPEN, OTHER); preview.settle(page, 400)
            page.evaluate("async (args) => { await window.mh.reopenDraft(args); }", r4["row"]["args"]); preview.settle(page, 800)
            f6 = page.evaluate(FIELDS)
            check(f6["open"] and f6["to"] == "lee@family.example" and f6["subject"] == "Seats", f"{name}: and with a send that comes back ({f6})")
            page.evaluate("() => { document.querySelector('#reditx')?.click(); const t = document.querySelector('#rtext'); t.value = ''; t.dispatchEvent(new Event('input')); }"); preview.settle(page, 1500)
        else: check(False, f"{name}: the draft's reply was not sent ({r4.get('toast')!r})")
        # 6. Gmail: edited recipients and Bcc; a new subject leaves the old conversation, the same one stays in it
        gkey = page.evaluate("() => [...window.mh.state.threads.values()].find((t) => t.kind === 'gmail' && t.id === 'g1')?.key || null")
        page.evaluate(OPEN, gkey); preview.settle(page, 800)
        page.evaluate("() => document.querySelector('#redit')?.click()"); page.evaluate(TYPE, ["#rbcc", "me2@else.example"]); page.evaluate(TYPE, ["#rsubj", "A new subject"])
        g1 = page.evaluate(SEND, "Gmail, new subject") or {}
        raw = g1.get("raw") or ""
        hm = email.message_from_string(raw, policy=policy.default) if raw else {}
        check(bool(g1.get("row")) and str(hm.get("Bcc", "")) == "me2@else.example" and str(hm.get("Subject", "")) == "A new subject" and g1.get("threadId") is None, f"{name}: a Gmail reply under a new subject carries the Bcc and is not put in the old conversation (threadId {g1.get('threadId')})")
        page.evaluate(OPEN, gkey); preview.settle(page, 500)
        page.evaluate("() => document.querySelector('#redit')?.click()"); page.evaluate(TYPE, ["#rto2", "alice@example.com, lee@family.example"])
        g2 = page.evaluate(SEND, "Gmail, same subject") or {}
        check("lee@family.example" in (g2.get("raw") or "") and g2.get("threadId") == "g1", f"{name}: under the same subject it goes to the edited To in the same conversation (threadId {g2.get('threadId')})")
        check(not errs, f"{name}: no page errors {errs[:2]}")
        b.close()
print(f"{len(fails)} failed" if fails else "all reply-edit checks passed")
sys.exit(1 if fails else 0)
