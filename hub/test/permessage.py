#!/usr/bin/env python3
"""Reply, Reply all and Forward on each message of a conversation. The bar's buttons act on the newest message from
someone else, and nothing let you answer or forward an older one: an airline's confirmation forwarded again months later went out
wrapped in the forwards sent since. In WebKit (the Mac app) and Chromium, at phone size (390 x 844) and at desktop size, with the app's
fake network (test/mock-fetch.js), a conversation of an airline's confirmation, a friend's reply to it, and a forward you sent:
  - every message header carries the three buttons, and nothing in the header runs off the card, the sender's name keeping its room;
  - the bar's Forward forwards the newest message from someone else (the friend's), as before;
  - the airline message's own Forward forwards that message: its block names the airline, and the hub is asked to forward it by id;
  - its own Reply answers it: the box says "Replying to" the airline, the recipient is the airline, the send names that message;
    once it is sent the next reply answers the newest again;
  - its own Reply all ticks reply all; "Newest instead" goes back to the newest; the bar's Reply with nothing written does too;
  - a reply draft names the message it answers, and opening the conversation again with that draft answers it again;
  - a reply whose send failed and comes back answers the message it was written to;
  - no page errors.
CONTROL: APP_JS_SRC=<an app.js from before the change> fails the button, forward and reply checks.
Usage: python3 test/permessage.py"""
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
AIR = "bookings@airline.example"; FRIEND = "danny@friend.example"
SETUP = """([tid, air, friend]) => { window.__mock.routes['GET /api/threads/' + tid] = { thread: { id: '3333', state: 'inbox', starred: 0, unread: 0, labels: '[]' }, messages: [
  { id: 'p1', direction: 'in', from_addr: air, from_name: 'Airline Example', identity: 'sam@yourdomain.example', to_addrs: [{ address: 'sam@yourdomain.example' }], cc_addrs: [], subject: 'Your trip confirmation (AAA - BBB)', body_text: null, body_html: '<p>Your trip confirmation and receipt. Confirmation code: ZZZ111</p>', created_at: '2026-07-30T04:47:00Z', attachments: [], message_id: '<p1@airline.example>', labels: '[]' },
  { id: 'p2', direction: 'in', from_addr: friend, from_name: 'Danny Example', identity: 'sam@yourdomain.example', to_addrs: [{ address: 'sam@yourdomain.example' }], cc_addrs: [{ address: 'sam@friend.example' }], subject: 'Re: Fwd: Your trip confirmation (AAA - BBB)', body_text: 'Got it, thanks!', body_html: '', created_at: '2026-09-07T15:00:00Z', attachments: [], message_id: '<p2@friend.example>', labels: '[]' },
  { id: 'p3', direction: 'out', from_addr: 'sam@yourdomain.example', from_name: 'Sam', identity: 'sam@yourdomain.example', to_addrs: [{ address: 'lee@family.example' }], cc_addrs: [], subject: 'Fwd: Re: Fwd: Your trip confirmation (AAA - BBB)', body_text: '---------- Forwarded message ----------\\nFrom: Danny Example <danny@friend.example>\\n\\nGot it, thanks!', body_html: '', created_at: '2026-12-26T19:56:00Z', attachments: [], message_id: '<p3@yourdomain.example>', labels: '[]' }] }; }"""
CAPTURE = "() => { window.__rows = []; const q = window.mh.queue; q.__add = q.__add || q.add.bind(q); q.add = async (row) => { window.__rows.push(JSON.parse(JSON.stringify(row))); return { key: 'cap' + window.__rows.length }; }; }"
OPEN = """async (k) => { window.mh.prerendered.delete(k); await window.mh.idb.delAll('bodies', (await window.mh.idb.getByIndex('bodies', 'threadKey', k)).map((x) => x.key)); await window.mh.openThread(k); }"""
# the elements are newest first: the airline's message is the last card
OLDEST = "[...document.querySelectorAll('#msgs .m')].at(-1)"
STATE = """() => ({ to: document.querySelector('#rto').textContent, all: document.querySelector('#rall').checked, target: window.mh.state.replyTo && window.mh.state.replyTo.id,
  pick: !document.querySelector('#rpick').hidden && document.querySelector('#rpick').getBoundingClientRect().height > 0, pickOn: !document.querySelector('#rpick').hidden, pickText: document.querySelector('#rpick').textContent,
  replying: document.querySelector('#app').classList.contains('replying'), text: document.querySelector('#rtext').value })"""
SENT = """async () => { await new Promise((r) => setTimeout(r, 200)); document.querySelector('#rsend').click(); await new Promise((r) => setTimeout(r, 1200));
  const row = window.__rows.find((x) => x.op === 'send'); window.__rows = []; return row ? { replyTo: row.args.replyTo || null, forwardOf: row.args.forwardOf || null } : null; }"""

with sync_playwright() as pw:
    for engine in (pw.webkit, pw.chromium):
        name = engine.name
        b = engine.launch()
        # the header at desktop size: the buttons fit beside the name
        page = b.new_page(viewport={"width": 1300, "height": 800}); errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        page.goto(base); page.wait_for_function("window.mh && window.mh.state.threads.size >= 4", timeout=30000); preview.settle(page, 800)
        page.evaluate(SETUP, [TID, AIR, FRIEND]); page.evaluate(OPEN, KEY); preview.settle(page, 500)
        g = page.evaluate("""() => [...document.querySelectorAll('#msgs .m')].map((m) => { const r = (e) => e.getBoundingClientRect(), mr = r(m);
          return { n: m.querySelectorAll('.h .hact [data-mact]').length, over: [...m.querySelectorAll('.h *')].some((e) => r(e).width && r(e).right > mr.right + 1), name: r(m.querySelector('.l1 .from')).width }; })""")
        check(len(g) == 3 and all(x["n"] == 4 for x in g) and not any(x["over"] for x in g), f"{name}, desktop: each of the 3 messages has Reply, Reply all, Forward and More, and nothing runs off its card ({g})")
        page.close()

        page = b.new_page(viewport={"width": 390, "height": 844}); page.on("pageerror", lambda e: errs.append(str(e)))
        page.goto(base); page.wait_for_function("window.mh && window.mh.state.threads.size >= 4", timeout=30000); preview.settle(page, 800)
        page.evaluate(SETUP, [TID, AIR, FRIEND]); page.evaluate(CAPTURE); page.evaluate(OPEN, KEY); preview.settle(page, 500)
        g = page.evaluate("""() => [...document.querySelectorAll('#msgs .m')].map((m) => { const r = (e) => e.getBoundingClientRect(), mr = r(m);
          return { n: m.querySelectorAll('.h .hact [data-mact]').length, over: [...m.querySelectorAll('.h *')].filter((e) => r(e).width && r(e).right > mr.right + 1).map((e) => e.className || e.tagName), name: Math.round(r(m.querySelector('.l1 .from')).width), btn: Math.round(r(m.querySelector('.hact button') || m).width) }; })""")
        check(len(g) == 3 and all(x["n"] == 4 and not x["over"] for x in g), f"{name}, phone: the four buttons on every message, nothing past the card ({g})")
        check(all(x["name"] >= 90 for x in g) and all(x["btn"] >= 30 for x in g), f"{name}, phone: the sender's name keeps at least 90 px, each button is a 32 px target ({[(x['name'], x['btn']) for x in g]})")

        # the bar's Forward: the newest message from someone else, as before
        page.evaluate("() => document.querySelector('#actions [data-act=forward]').click()"); preview.settle(page, 300)
        blk = page.evaluate("() => document.querySelector('#ctext').value")
        check("From: Danny Example <danny@friend.example>" in blk, f"{name}: the bar's Forward still forwards the newest message from someone else ({blk[blk.find('From:'):][:60]!r})")
        page.evaluate("() => document.querySelector('#ccancel').click()"); preview.settle(page, 300)
        page.evaluate(OPEN, KEY); preview.settle(page, 300)

        # the airline message's own Forward
        page.evaluate(f"() => {OLDEST}.querySelector('[data-mact=forward]').click()"); preview.settle(page, 300)
        blk = page.evaluate("() => document.querySelector('#ctext').value")
        check(f"From: Airline Example <{AIR}>" in blk and "Danny" not in blk and "ZZZ111" in blk, f"{name}: its own Forward forwards the airline's message alone ({blk[blk.find('From:'):][:70]!r})")
        page.evaluate("() => { document.querySelector('#cto').value = 'lee@family.example'; }")
        r = page.evaluate("""async () => { await new Promise((r) => setTimeout(r, 200)); document.querySelector('#csend').click(); await new Promise((r) => setTimeout(r, 1200));
          const row = window.__rows.find((x) => x.op === 'send'); window.__rows = []; return row ? { forwardOf: row.args.forwardOf || null } : null; }""")
        check((r or {}).get("forwardOf") == "p1", f"{name}: the hub is asked to forward that message ({r})")
        page.evaluate(OPEN, KEY); preview.settle(page, 300)

        # its own Reply
        s0 = page.evaluate(STATE)
        check(s0["target"] == "p2" and not s0["pick"], f"{name}: opened, the reply answers the newest from someone else, no 'Replying to' line ({s0['target']}, {s0['pick']})")
        page.evaluate(f"() => {OLDEST}.querySelector('[data-mact=reply]').click()"); preview.settle(page, 300)
        s1 = page.evaluate(STATE)
        check(s1["target"] == "p1" and s1["to"] == AIR and s1["pick"] and "Airline Example" in s1["pickText"] and s1["replying"] and not s1["all"], f"{name}: its own Reply answers it, says so, and opens the sheet ({ {k: s1[k] for k in ('target', 'to', 'pickText', 'replying')} })")
        page.evaluate("() => { document.querySelector('#rtext').value = 'Thanks, that is the right flight.'; }")
        r = page.evaluate(SENT)
        check((r or {}).get("replyTo") == "p1", f"{name}: the reply sent answers the airline's message ({r})")
        s2 = page.evaluate("() => ({ pick: window.mh.state.replyPick, target: window.mh.state.replyTo && window.mh.state.replyTo.id, cur: window.mh.state.cur })")
        check(s2["pick"] is None and (s2["cur"] != KEY or s2["target"] == "p2"), f"{name}: once sent, the next reply answers the newest again ({s2})")
        page.evaluate(OPEN, KEY); preview.settle(page, 300)

        # its own Reply all; Newest instead; the bar's Reply with nothing written
        page.evaluate(f"() => {OLDEST}.querySelector('[data-mact=replyall]').click()"); preview.settle(page, 200)
        s3 = page.evaluate(STATE)
        check(s3["target"] == "p1" and s3["all"], f"{name}: its own Reply all answers it with reply all ticked ({s3['target']}, all {s3['all']})")
        page.evaluate("() => document.querySelector('#rpickx').click()"); preview.settle(page, 200)
        s4 = page.evaluate(STATE)
        check(s4["target"] == "p2" and s4["to"] == FRIEND and not s4["pick"], f"{name}: 'Newest instead' answers the newest again ({s4['target']}, {s4['to']})")
        page.evaluate(f"() => {OLDEST}.querySelector('[data-mact=reply]').click()"); preview.settle(page, 200)
        page.evaluate("() => { document.querySelector('#rtext').value = ''; window.mh.openReplySheet({ all: false }); }"); preview.settle(page, 200)
        s5 = page.evaluate(STATE)
        check(s5["target"] == "p2" and not s5["pick"], f"{name}: the bar's Reply with nothing written answers the newest ({s5['target']})")

        # a reply draft names the message it answers, and brings it back
        page.evaluate(f"() => {OLDEST}.querySelector('[data-mact=reply]').click()"); preview.settle(page, 200)
        page.evaluate("() => { document.querySelector('#rtext').value = 'Draft to the airline'; }")
        cap = page.evaluate("(k) => window.mh.draftCaptureReply(k)", KEY)
        check((cap.get("pick") or {}).get("id") == "p1" and (cap.get("pick") or {}).get("hdr") == "p1@airline.example", f"{name}: the reply draft names the message it answers ({cap.get('pick')})")
        page.evaluate("() => { document.querySelector('#rtext').value = ''; }")
        page.evaluate("""(k) => { window.mh.draftStore.map.set('d-pick-test', { id: 'd-pick-test', kind: 'reply', thread_key: k, rev: 1, updated_at: '2099-01-01T00:00:00Z',
          content: { kind: 'reply', key: k, from: 'sam@yourdomain.example', text: 'Draft to the airline', pick: { id: 'p1', hdr: 'p1@airline.example' } } }); }""", KEY)
        page.evaluate("() => window.mh.openThread('hub|11111111-1111-1111-1111-111111111111')"); preview.settle(page, 300)
        page.evaluate(OPEN, KEY); preview.settle(page, 400)
        s6 = page.evaluate(STATE)
        check(s6["target"] == "p1" and s6["pickOn"] and s6["text"] == "Draft to the airline", f"{name}: opened again, its draft answers the airline's message again, the box saying so (the sheet itself opens on Reply) ({s6['target']}, {s6['text']!r})")
        page.evaluate("() => { window.mh.draftStore.map.delete('d-pick-test'); document.querySelector('#rtext').value = ''; }")

        # a reply whose send failed comes back answering the message it was written to
        page.evaluate("() => window.mh.openThread('hub|11111111-1111-1111-1111-111111111111')"); preview.settle(page, 300)
        page.evaluate("() => { document.querySelector('#rtext').value = ''; }")
        page.evaluate("""(k) => window.mh.reopenDraft({ replyTo: 'p1', threadKey: k, typed: 'Retry to the airline', draft: { from: 'sam@yourdomain.example', text: 'Retry to the airline', mode: 'one' } })""", KEY); preview.settle(page, 500)
        s7 = page.evaluate(STATE)
        check(s7["target"] == "p1" and s7["pickOn"] and s7["text"] == "Retry to the airline", f"{name}: a failed reply comes back answering the airline's message ({s7['target']}, {s7['text']!r})")
        check(not errs, f"{name}: no page errors {errs[:2]}")
        b.close()
print(f"{len(fails)} failed" if fails else "all per-message action checks passed")
sys.exit(1 if fails else 0)
