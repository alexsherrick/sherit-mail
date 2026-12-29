#!/usr/bin/env python3
"""A reply quotes only the text selected. Apple Mail can "Include all the text or just selected text from the
original message when you reply"; the app quoted all of a Gmail message, and nothing of a hub one, whatever was selected. In WebKit and
Chromium, with the app's fake network (test/mock-fetch.js), a conversation of an airline's mail, a friend's answer and one of yours:
  - text selected inside the airline's mail (its frame), then the bar's Reply: the reply answers the airline's mail, the box says
    "Quoting" with the text, and what is sent is the typed reply over a quote of that text alone, under an "On … wrote:" line;
  - Remove drops it: the reply goes with no quote (a hub reply quotes nothing unless text was selected);
  - a selection in the friend's plain-text answer, then that message's own Reply, quotes that text;
  - a selection in one message with another message's Reply quotes nothing;
  - the quote is kept in the reply's draft and comes back with it;
  - a Gmail reply with text selected quotes that text alone (it quoted the whole message), and with none quotes the whole message;
  - no page errors.
The letterhead reply (the hub frames it and quotes the original) is test/brand.mjs.
CONTROL: APP_JS_SRC=<an app.js from before the change> fails the quote checks.
Usage: python3 test/replyquote.py"""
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
  { id: 'p1', direction: 'in', from_addr: 'bookings@airline.example', from_name: 'Airline Example', identity: 'sam@yourdomain.example', to_addrs: [{ address: 'sam@yourdomain.example' }], cc_addrs: [], subject: 'Your trip confirmation', body_text: null, body_html: '<p>Flight 123 departs at 8:05.</p><p>Seat 12A is yours.</p><p>Confirmation code: ZZZ111</p>', created_at: '2026-07-30T04:47:00Z', attachments: [], message_id: '<p1@airline.example>', labels: '[]' },
  { id: 'p2', direction: 'in', from_addr: 'pat@friend.example', from_name: 'Pat Example', identity: 'sam@yourdomain.example', to_addrs: [{ address: 'sam@yourdomain.example' }], cc_addrs: [], subject: 'Re: Your trip confirmation', body_text: 'Got it, thanks!\\nWhich terminal is it?\\nSee you there.', body_html: '', created_at: '2026-09-07T15:00:00Z', attachments: [], message_id: '<p2@friend.example>', labels: '[]' },
  { id: 'p3', direction: 'out', from_addr: 'sam@yourdomain.example', from_name: 'Sam', identity: 'sam@yourdomain.example', to_addrs: [{ address: 'pat@friend.example' }], cc_addrs: [], subject: 'Re: Your trip confirmation', body_text: 'Terminal B.', body_html: '', created_at: '2026-12-26T19:56:00Z', attachments: [], message_id: '<p3@yourdomain.example>', labels: '[]' }] }; }"""
CAPTURE = "() => { window.__rows = []; const q = window.mh.queue; q.__add = q.__add || q.add.bind(q); q.add = async (row) => { window.__rows.push(JSON.parse(JSON.stringify(row))); return { key: 'cap' + window.__rows.length }; }; }"
OPEN = """async (k) => { window.mh.prerendered.delete(k); await window.mh.idb.delAll('bodies', (await window.mh.idb.getByIndex('bodies', 'threadKey', k)).map((x) => x.key)); await window.mh.openThread(k); }"""
# select `words` inside the n-th message card from the newest (its frame's document, or the page for a text message)
SELECT = """([n, words]) => { const card = [...document.querySelectorAll('#msgs .m')][n]; if (!card) return 'no card';
  const f = card.querySelector('.b iframe'); const doc = f ? f.contentDocument : document; const root = f ? doc.body : card.querySelector('.b');
  const w = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT); let node; while ((node = w.nextNode())) { const i = node.data.indexOf(words); if (i >= 0) {
    const r = doc.createRange(); r.setStart(node, i); r.setEnd(node, i + words.length); const s = doc.getSelection(); s.removeAllRanges(); s.addRange(r); return 'ok'; } }
  return 'not found'; }"""
UNSELECT = "() => { for (const d of [document, ...[...document.querySelectorAll('#msgs iframe')].map((f) => f.contentDocument)]) try { d.getSelection().removeAllRanges(); } catch (_) {} }"
STATE = """() => ({ target: window.mh.state.replyTo && window.mh.state.replyTo.id, quoteOn: !document.querySelector('#rquote')?.hidden && !!document.querySelector('#rquote'),
  quoteText: (document.querySelector('#rquote') || {}).textContent || '' })"""
SEND = """async (typed) => { const t = document.querySelector('#rtext'); t.value = typed; t.dispatchEvent(new Event('input')); await new Promise((r) => setTimeout(r, 200));
  document.querySelector('#rsend').click(); await new Promise((r) => setTimeout(r, 1200));
  const row = window.__rows.find((x) => x.op === 'send'); window.__rows = []; if (!row) return null;
  const d = row.args.draft; return { replyTo: row.args.replyTo || null, gmail: row.args.gmail || null, text: d.text || '', quote: d.quote || null }; }"""

with sync_playwright() as pw:
    for engine in (pw.webkit, pw.chromium):
        name = engine.name
        b = engine.launch(); page = b.new_page(viewport={"width": 1300, "height": 800}); errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        page.goto(base); page.wait_for_function("window.mh && window.mh.state.threads.size >= 4", timeout=30000); preview.settle(page, 800)
        page.evaluate(SETUP, [TID]); page.evaluate(CAPTURE); page.evaluate(OPEN, KEY); preview.settle(page, 900)
        # 1. text selected in the airline's mail (the oldest card, in its frame), then the bar's Reply
        sel = page.evaluate(SELECT, [2, "Seat 12A is yours."])
        page.evaluate("() => document.querySelector('#actions [data-act=reply]').click()"); preview.settle(page, 300)
        st = page.evaluate(STATE)
        check(sel == "ok" and st["target"] == "p1" and st["quoteOn"] and "Seat 12A is yours." in st["quoteText"], f"{name}: text selected in a message, then Reply: the reply answers that message and says it quotes the text ({sel}, {st})")
        r1 = page.evaluate(SEND, "Thanks, booked.") or {}
        t1 = r1.get("text", "")
        check(r1.get("replyTo") == "p1" and t1.startswith("Thanks, booked.") and "> Seat 12A is yours." in t1 and "Flight 123" not in t1 and "ZZZ111" not in t1 and "Airline Example" in t1 and "wrote:" in t1,
              f"{name}: what is sent is the reply over a quote of that text alone ({t1!r})")
        # 2. Remove drops it
        page.evaluate(OPEN, KEY); preview.settle(page, 600)
        page.evaluate(SELECT, [2, "Seat 12A is yours."]); page.evaluate("() => document.querySelector('#actions [data-act=reply]').click()"); preview.settle(page, 200)
        page.evaluate("() => document.querySelector('#rquotex').click()"); preview.settle(page, 200)
        st2 = page.evaluate(STATE); r2 = page.evaluate(SEND, "No quote here.") or {}
        check(not st2["quoteOn"] and r2.get("text", "").strip() == "No quote here.", f"{name}: Remove drops the quote; a hub reply then quotes nothing ({st2['quoteOn']}, {r2.get('text')!r})")
        # 3. a selection in the friend's text answer, then that message's own Reply
        page.evaluate(OPEN, KEY); preview.settle(page, 600); page.evaluate(UNSELECT)
        sel3 = page.evaluate(SELECT, [1, "Which terminal is it?"])
        page.evaluate("() => [...document.querySelectorAll('#msgs .m')][1].querySelector('[data-mact=reply]').click()"); preview.settle(page, 200)
        r3 = page.evaluate(SEND, "Terminal B.") or {}
        check(sel3 == "ok" and r3.get("replyTo") == "p2" and "> Which terminal is it?" in r3.get("text", "") and "See you there" not in r3.get("text", ""), f"{name}: a selection in a text message, then its own Reply, quotes that text ({sel3}, {r3.get('text')!r})")
        # 4. a selection in one message and another message's Reply: no quote
        page.evaluate(OPEN, KEY); preview.settle(page, 600); page.evaluate(UNSELECT)
        page.evaluate(SELECT, [2, "Seat 12A is yours."])
        page.evaluate("() => [...document.querySelectorAll('#msgs .m')][1].querySelector('[data-mact=reply]').click()"); preview.settle(page, 200)
        st4 = page.evaluate(STATE); r4 = page.evaluate(SEND, "Different message.") or {}
        check(st4["target"] == "p2" and not st4["quoteOn"] and "Seat 12A" not in r4.get("text", ""), f"{name}: a selection in one message with another's Reply quotes nothing ({st4}, {r4.get('text')!r})")
        # 5. kept in the reply's draft, and back with it
        page.evaluate(OPEN, KEY); preview.settle(page, 600); page.evaluate(UNSELECT)
        page.evaluate(SELECT, [2, "Seat 12A is yours."]); page.evaluate("() => document.querySelector('#actions [data-act=reply]').click()"); preview.settle(page, 200)
        page.evaluate("() => { const t = document.querySelector('#rtext'); t.value = 'Draft with a quote'; t.dispatchEvent(new Event('input')); }"); preview.settle(page, 1800)
        c = page.evaluate("(k) => window.mh.draftCaptureReply(k)", KEY)
        page.evaluate(OPEN, "hub|11111111-1111-1111-1111-111111111111"); preview.settle(page, 600); page.evaluate(UNSELECT)
        page.evaluate(OPEN, KEY); preview.settle(page, 900)
        st5 = page.evaluate(STATE)
        check(c.get("quote") == "Seat 12A is yours." and st5["quoteOn"] and "Seat 12A" in st5["quoteText"] and page.input_value("#rtext") == "Draft with a quote", f"{name}: the quote is kept in the reply's draft and comes back with it ({c.get('quote')!r}, {st5})")
        page.evaluate("() => { document.querySelector('#rquotex').click(); const t = document.querySelector('#rtext'); t.value = ''; t.dispatchEvent(new Event('input')); }"); preview.settle(page, 1500)
        # 6. Gmail: the selection alone; with none, the whole message
        gkey = page.evaluate("() => [...window.mh.state.threads.values()].find((t) => t.kind === 'gmail' && t.id === 'g1')?.key || null")
        if gkey:
            # the mock's Gmail message says only "hello body": give it a few lines, as Gmail would send them (base64url)
            page.evaluate("(body) => { const tr = window.__mock.routes['GET gmail:threads/g1?']; tr.messages[0].payload.body = { data: btoa(body).replace(/[+]/g, '-').replace(/[/]/g, '_').replace(/=+$/, '') }; }",
                          "Hi there,\nThe gate code is 4471 for Saturday.\nParking is behind the hall on Elm Street.\nThanks!")
            page.evaluate(OPEN, gkey); preview.settle(page, 900); page.evaluate(UNSELECT)
            words = {"pick": "The gate code is 4471 for Saturday.", "rest": "Parking is behind the hall"}
            if words:
                page.evaluate(SELECT, [0, words["pick"]]); page.evaluate("() => document.querySelector('#actions [data-act=reply]').click()"); preview.settle(page, 200)
                g1 = page.evaluate(SEND, "Gmail with a selection") or {}
                gt = g1.get("text", "")
                check(bool(g1.get("gmail")) and ("> " + words["pick"]) in gt and words["rest"] not in gt.split("wrote:")[-1], f"{name}: a Gmail reply with text selected quotes that text alone ({words}, {gt[-160:]!r})")
                page.evaluate(OPEN, gkey); preview.settle(page, 600); page.evaluate(UNSELECT)
                page.evaluate("() => document.querySelector('#actions [data-act=reply]').click()"); preview.settle(page, 200)
                g2 = page.evaluate(SEND, "Gmail with no selection") or {}
                check(words["rest"] in g2.get("text", "").split("wrote:")[-1], f"{name}: and with none it quotes the whole message, as before ({g2.get('text', '')[-120:]!r})")
            else: check(False, f"{name}: the Gmail message has too few words to select")
        else: check(False, f"{name}: no Gmail conversation in the mock")
        check(not errs, f"{name}: no page errors {errs[:2]}")
        b.close()
print(f"{len(fails)} failed" if fails else "all reply-quote checks passed")
sys.exit(1 if fails else 0)
