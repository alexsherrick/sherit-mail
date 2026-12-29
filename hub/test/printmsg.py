#!/usr/bin/env python3
"""Print: one message from its More, the whole conversation from the conversation's menu, as Gmail and Apple
Mail print them. The app had no print anywhere. In WebKit and Chromium, with the app's fake network (test/mock-fetch.js):
  - each message's More offers Print, first; the conversation's menu offers Print conversation;
  - Print on the web prints from a hidden frame sandboxed without scripts (allow-same-origin allow-modals);
  - its page: the subject, "1 message", the From, date, To and Cc of the message, and the mail inside its own shadow root, its own
    styles applied to it and to nothing outside it; a script in the mail does not run;
  - Print conversation prints every message, oldest first, a text one as its text;
  - in the Mac app (window.webkit.messageHandlers.print) the page is handed to the app, no frame;
  - no page errors.
And on a Mac: the same page printed by the Mac app's own printer (mac/Sources/SheritMail/Printer.swift, compiled with
mac/test/print/main.swift) to a PDF with no panel has pages, each with text, the mail's words among it.
CONTROL: APP_JS_SRC=<an app.js from before the change> fails every check but the last two.
Usage: python3 test/printmsg.py"""
import os, sys, json, subprocess, tempfile, platform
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
MAIL = ("<html><head><style>div{color:rgb(200,0,0)} .pl{display:none} h1{display:none}</style></head><body bgcolor=\"#fafafa\">"
        "<div class=\"seat\">Seat 12A is yours on the morning flight.</div><img src=\"x\" onerror=\"parent.__ran=1;window.__ran=1\">"
        "<script>window.__ran = 1</script></body></html>")
SETUP = """([tid, mail]) => { window.__mock.routes['GET /api/threads/' + tid] = { thread: { id: '3333', state: 'inbox', starred: 0, unread: 0, labels: '[]' }, messages: [
  { id: 'p1', direction: 'in', from_addr: 'bookings@airline.example', from_name: 'Airline Example', identity: 'sam@yourdomain.example', to_addrs: [{ address: 'sam@yourdomain.example' }], cc_addrs: [{ address: 'lee@family.example' }], subject: 'Your trip confirmation', body_text: null, body_html: mail, created_at: '2026-07-30T04:47:00Z', attachments: [], message_id: '<p1@airline.example>', labels: '[]' },
  { id: 'p2', direction: 'out', from_addr: 'sam@yourdomain.example', from_name: 'Sam Owner', identity: 'sam@yourdomain.example', to_addrs: [{ address: 'bookings@airline.example' }], cc_addrs: [], subject: 'Re: Your trip confirmation', body_text: 'Thanks, can I change seats?', body_html: null, created_at: '2026-07-31T09:00:00Z', attachments: [], message_id: '<p2@yourdomain.example>', labels: '[]' }] };
  window.__frames = []; const ap = document.body.appendChild.bind(document.body);
  document.body.appendChild = (el) => { if (el && el.tagName === 'IFRAME' && /allow-modals/.test(el.getAttribute('sandbox') || '')) { window.__frames.push({ sandbox: el.getAttribute('sandbox'), html: el.srcdoc }); return el; } return ap(el); }; }"""
OPEN = """async (k) => { window.mh.prerendered.delete(k); await window.mh.idb.delAll('bodies', (await window.mh.idb.getByIndex('bodies', 'threadKey', k)).map((x) => x.key)); await window.mh.openThread(k); }"""
MORE_OF = "(i) => { const b = document.querySelectorAll('#msgs .m [data-mact=more]')[i]; if (!b) return null; b.click(); return [...document.querySelectorAll('#menu.on [data-mm]')].map((x) => x.textContent.trim()); }"
FROM_OF = "(i) => document.querySelectorAll('#msgs .m')[i]?.textContent.includes('Airline Example')"
READ = """() => { const q = (s) => document.querySelector(s); const mx = [...document.querySelectorAll('.mx')];
  return { h1: q('h1')?.textContent, count: q('.pc')?.textContent, froms: [...document.querySelectorAll('.pf')].map((x) => x.textContent), lines: [...document.querySelectorAll('.pl')].map((x) => x.textContent.replace(/\\s+/g, ' ').trim()),
    shadow: mx.map((x) => !!x.shadowRoot), seat: mx.map((x) => x.shadowRoot ? (x.shadowRoot.querySelector('.seat') || {}).textContent || '' : ''),
    seatColor: mx[0] && mx[0].shadowRoot && mx[0].shadowRoot.querySelector('.seat') ? getComputedStyle(mx[0].shadowRoot.querySelector('.seat')).color : null,
    plShown: [...document.querySelectorAll('.pl')].every((x) => getComputedStyle(x).display !== 'none'), h1Shown: q('h1') ? getComputedStyle(q('h1')).display !== 'none' : false,
    pageColor: getComputedStyle(document.querySelector('.pf') || document.body).color, pre: [...document.querySelectorAll('pre')].map((x) => x.textContent), ran: !!window.__ran }; }"""

doc_for_mac = None
with sync_playwright() as pw:
    for engine in (pw.webkit, pw.chromium):
        name = engine.name
        b = engine.launch(); page = b.new_page(viewport={"width": 1300, "height": 800}); errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        page.goto(base); page.wait_for_function("window.mh && window.mh.state.threads.size >= 4", timeout=30000); preview.settle(page, 800)
        page.evaluate(SETUP, [TID, MAIL]); page.evaluate(OPEN, KEY); preview.settle(page, 900)
        # which card is the airline's (display order: newest first)
        idx = 0 if page.evaluate(FROM_OF, 0) else 1
        items = page.evaluate(MORE_OF, idx) or []
        check(items[:1] == ["Print"], f"{name}: each message's More offers Print first ({items})")
        page.evaluate("() => document.querySelector('#menu [data-mm=print]')?.click()"); preview.settle(page, 600)
        fr = page.evaluate("window.__frames") or []
        check(len(fr) == 1 and fr[0]["sandbox"] == "allow-same-origin allow-modals", f"{name}: Print prints from a hidden frame sandboxed without scripts ({[x['sandbox'] for x in fr]})")
        html1 = fr[0]["html"] if fr else ""
        p2 = b.new_page(); p2.set_content(html1 or "<p></p>"); preview.settle(p2, 400); r = p2.evaluate(READ); p2.close()
        check(r["h1"] == "Your trip confirmation" and r["count"] == "1 message" and r["froms"] == ["Airline Example <bookings@airline.example>"] and any(l == "To: sam@yourdomain.example" for l in r["lines"]) and any(l == "Cc: lee@family.example" for l in r["lines"]),
              f"{name}: its page has the subject, 1 message, From, To and Cc ({r['h1']}, {r['count']}, {r['froms']}, {r['lines']})")
        check(r["shadow"] == [True] and r["seat"] == ["Seat 12A is yours on the morning flight."] and r["seatColor"] == "rgb(200, 0, 0)", f"{name}: the mail is in its own shadow root with its own style ({r['shadow']}, {r['seat']}, {r['seatColor']})")
        check(r["plShown"] and r["h1Shown"] and r["pageColor"] != "rgb(200, 0, 0)", f"{name}: the mail's styles reach nothing outside it (header shown {r['plShown']}, title shown {r['h1Shown']}, header colour {r['pageColor']})")
        check(not r["ran"], f"{name}: a script in the mail does not run")
        if name == "chromium": doc_for_mac = html1
        # Print conversation, from the conversation's menu
        page.evaluate("() => { window.__frames = []; }")
        page.evaluate("() => document.querySelector('#actions button[data-act=more]')?.click()")   # the conversation's More
        preview.settle(page, 300)
        lab = page.evaluate("() => document.querySelector('#menu [data-m=print]')?.textContent.trim() || null")
        check(lab == "Print conversation", f"{name}: the conversation's menu offers Print conversation ({lab})")
        page.evaluate("() => document.querySelector('#menu [data-m=print]')?.click()"); preview.settle(page, 900)
        fr = page.evaluate("window.__frames") or []
        r2 = {}
        if fr:
            p3 = b.new_page(); p3.set_content(fr[0]["html"]); preview.settle(p3, 400); r2 = p3.evaluate(READ); p3.close()
        check(r2.get("count") == "2 messages" and r2.get("froms") == ["Airline Example <bookings@airline.example>", "Sam Owner <sam@yourdomain.example>"] and r2.get("pre") == ["Thanks, can I change seats?"],
              f"{name}: Print conversation prints every message, oldest first, a text one as its text ({r2.get('count')}, {r2.get('froms')}, {r2.get('pre')})")
        # the Mac app: handed over, no frame
        page.evaluate("() => { window.__frames = []; window.__posted = []; window.webkit = { messageHandlers: { print: { postMessage: (x) => window.__posted.push(x) } } }; }")
        page.evaluate(MORE_OF, idx); page.evaluate("() => document.querySelector('#menu [data-mm=print]')?.click()"); preview.settle(page, 400)
        posted = page.evaluate("() => (window.__posted || []).map((x) => ({ title: x.title, has: typeof x.html === 'string' && x.html.includes('Seat 12A') }))"); fr = page.evaluate("window.__frames")
        check(posted == [{"title": "Your trip confirmation", "has": True}] and not fr, f"{name}: in the Mac app the page is handed to the app, no frame ({posted}, {len(fr)} frames)")
        check(not errs, f"{name}: no page errors {errs[:2]}")
        b.close()

# The Mac app's own printer, on the page Chromium built
if platform.system() == "Darwin" and doc_for_mac:
    mac = Path(__file__).resolve().parents[2] / "mac"
    with tempfile.TemporaryDirectory() as tmp:
        exe = Path(tmp) / "printtest"
        cc = subprocess.run(["swiftc", "-O", str(mac / "Sources/SheritMail/Printer.swift"), str(mac / "test/print/main.swift"), "-o", str(exe)], capture_output=True, text=True)
        if cc.returncode: check(False, f"the Mac print harness compiles ({cc.stderr[:300]})")
        else:
            (Path(tmp) / "doc.html").write_text(doc_for_mac)
            run = subprocess.run([str(exe), str(Path(tmp) / "doc.html"), str(Path(tmp) / "out.pdf")], capture_output=True, text=True, timeout=120)
            try: d = json.loads(run.stdout.strip().splitlines()[-1])
            except Exception: d = {}
            txt = " ".join(d.get("text", "").split())
            check(d.get("ok") and d.get("pages", 0) >= 1 and d.get("pagesWithText") == d.get("pages") and "Seat 12A is yours on the morning flight." in txt and "Your trip confirmation" in txt and "Airline Example" in txt,
                  f"Mac: the app's printer prints the page to {d.get('pages')} page(s), each with text, the mail's words among it")
print(f"{len(fails)} failed" if fails else "all print checks passed")
sys.exit(1 if fails else 0)
