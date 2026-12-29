#!/usr/bin/env python3
"""A conversation shows its drafts. Before this, a saved reply showed only in Drafts and as its row's mark; on the
phone the reply box stays hidden until Reply, so opening the conversation showed nothing of it, and a forward's draft marked nothing.
In WebKit and Chromium, with the app's fake network (test/mock-fetch.js):
  - a forward's draft marks its conversation's row Draft, as a reply's does;
  - a conversation with no draft shows no card;
  - a reply draft (written on another device) shows as a card above the conversation's newest message: Draft, "Your reply", its words;
  - on a computer, clicking the card puts the cursor in the reply box, which holds the draft;
  - Discard on the card empties the reply box and hides the card; Undo brings both back;
  - a forward's draft shows as a card, "Your forward to ..."; Open opens it in the window, recipient filled;
  - a reply typed here shows as a card once it is saved;
  - on a phone, the reply box is hidden, the card shows, and tapping it opens the reply with the draft in it;
  - no page errors.
CONTROL: APP_JS_SRC=<an app.js from before the change> fails the row mark for a forward, and every card check.
Usage: python3 test/draftcard.py"""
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

READY = "window.mh && window.mh.state && window.mh.state.threads.size >= 4 && window.mh.state.me && window.mh.state.me.identities.length"
KEYS = "[...mh.state.threads.values()].filter((t) => t.kind === 'hub' && t.state === 'inbox').map((t) => t.key)"
REPLY_ID, FWD_ID = "cccccccc-3333-4333-8333-000000000001", "cccccccc-3333-4333-8333-000000000002"
PUT_REPLY = """(k) => window.__mock.drafts.put('%s', { kind: 'reply', thread_key: k, from: 'sam@yourdomain.example', to: 'dana@client.example', subject: 'Re: x', snippet: 'From the phone, on the bus.',
  content: { kind: 'reply', key: k, from: 'sam@yourdomain.example', from_name: 'Sam', all: false, to: 'dana@client.example', text: 'From the phone, on the bus.', files: [] } })""" % REPLY_ID
PUT_FWD = """async (k) => { const t = window.mh.state.threads.get(k); const d = await window.mh.adapterFor(t.account).thread(t.id); const m = d.messages[d.messages.length - 1];
  const subject = 'Fwd: ' + (t.subject || '');
  window.__mock.drafts.put('%s', { kind: 'forward', thread_key: k, from: 'sam@yourdomain.example', to: 'pat@friend.example', subject, snippet: 'For our trip',
    content: { kind: 'forward', from: 'sam@yourdomain.example', from_name: 'Sam', to: 'pat@friend.example', cc: '', bcc: '', subject, text: 'For our trip', md: false, plain: false, fwd: { key: k, kind: t.kind, msgId: m.id, bh: null }, title: 'Forward' } });
  return m.id; }""" % FWD_ID
# the cards in the open conversation, and whether they sit above its newest message (the first .m: newest first)
CARDS = """() => { const ms = document.querySelector('#msgs'), box = ms.querySelector('.dcards'), first = ms.querySelector('.m');
  const cards = box ? [...box.querySelectorAll('.dcard')].map((c) => ({ text: c.textContent.replace(/\\s+/g, ' ').trim(), h: c.getBoundingClientRect().height })) : [];
  return { cards, above: !!box && !!first && !!(box.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING) }; }"""
ROWTAG = "(k) => { const r = [...document.querySelectorAll('#threads .t')].find((x) => x.dataset.key === k); const g = r && r.querySelector('.drafttag'); return r ? (g ? g.textContent : '') : null; }"
BOX = "() => ({ text: document.querySelector('#rtext').value, focused: document.activeElement && document.activeElement.id === 'rtext', shown: getComputedStyle(document.querySelector('#replybox')).display !== 'none', replying: document.querySelector('#app').classList.contains('replying') })"

def tap(page, sel):   # a card that is not there is a failed check below, not a crash (the control has none)
    el = page.query_selector(sel)
    if el: el.click()

def opened(page, k, ms=700):
    page.evaluate("(k) => mh.openThread(k)", k); preview.settle(page, ms)

def desktop(pw, engine):
    E = engine; b = getattr(pw, engine).launch(); page = b.new_context(viewport={"width": 1280, "height": 860}).new_page(); errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    page.goto(base); page.wait_for_function(READY, timeout=20000); preview.settle(page, 500)
    k1, k2, k3 = page.evaluate(KEYS)[:3]
    page.evaluate(PUT_REPLY, k2); page.evaluate(PUT_FWD, k1); page.evaluate("mh.syncDrafts()"); preview.settle(page, 600)
    t1, t2 = page.evaluate(ROWTAG, k1), page.evaluate(ROWTAG, k2)
    check(t1 == "Draft" and t2 == "Draft", f"{E}: a forward's draft marks its conversation's row Draft, as a reply's does ({t1!r}, {t2!r})")
    opened(page, k3); c = page.evaluate(CARDS)
    check(c["cards"] == [], f"{E}: a conversation with no draft shows no card ({c['cards']})")
    opened(page, k2); c = page.evaluate(CARDS); txt = c["cards"][0]["text"] if c["cards"] else ""
    check(len(c["cards"]) == 1 and c["above"] and c["cards"][0]["h"] > 0 and txt.startswith("Draft") and "Your reply to dana@client.example" in txt and "From the phone, on the bus." in txt, f"{E}: a reply draft shows as a card above the newest message, with whom it answers and its words ({c})")
    tap(page, "#msgs .dcard .dcs"); preview.settle(page, 300); bx = page.evaluate(BOX)
    check(bx["focused"] and "on the bus" in bx["text"], f"{E}: clicking the card puts the cursor in the reply box, which holds the draft ({bx})")
    tap(page, "#msgs .dcard [data-ddis]"); preview.settle(page, 300); c = page.evaluate(CARDS); bx = page.evaluate(BOX); toast = page.inner_text("#toast")
    check(c["cards"] == [] and "on the bus" not in bx["text"] and "Draft discarded" in toast, f"{E}: Discard on the card hides it and empties the reply box ({len(c['cards'])} cards, {bx['text'][:30]!r}, {toast!r})")
    undo = page.query_selector("#toast button")
    if undo: undo.click()
    preview.settle(page, 400); c = page.evaluate(CARDS); bx = page.evaluate(BOX)
    check(undo is not None and len(c["cards"]) == 1 and "on the bus" in bx["text"], f"{E}: Undo brings the card and the reply back ({len(c['cards'])} cards, {bx['text'][:30]!r})")
    opened(page, k1); c = page.evaluate(CARDS); txt = c["cards"][0]["text"] if c["cards"] else ""
    check(len(c["cards"]) == 1 and c["above"] and "Your forward to pat@friend.example" in txt and "For our trip" in txt, f"{E}: a forward's draft shows as a card in the conversation it forwards from ({c})")
    tap(page, "#msgs .dcard [data-dopen]"); preview.settle(page, 900)
    w = page.evaluate("({ on: document.querySelector('#cmodal').classList.contains('on'), to: document.querySelector('#cto').value })")
    check(w["on"] and w["to"] == "pat@friend.example", f"{E}: Open on a forward's card opens it in the window, its recipient filled ({w})")
    if w["on"]: page.click("#ccancel"); preview.settle(page, 400)
    opened(page, k3); page.click("#rtext"); page.keyboard.press("Control+Home" if E != "webkit" else "Meta+ArrowUp"); page.keyboard.type("Thanks, looking at it now. ")
    preview.settle(page, 2000); c = page.evaluate(CARDS); txt = c["cards"][0]["text"] if c["cards"] else ""
    check(len(c["cards"]) == 1 and "Thanks, looking at it now." in txt, f"{E}: a reply typed here shows as a card once it is saved ({c['cards']})")
    check(not errs, f"{E}: no page errors on a computer ({errs[:2]})")
    b.close()

def phone(pw, engine):
    E = engine; b = getattr(pw, engine).launch(); page = b.new_context(viewport={"width": 390, "height": 844}).new_page(); errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    page.goto(base); page.wait_for_function(READY, timeout=20000); preview.settle(page, 500)
    k2 = page.evaluate(KEYS)[1]
    page.evaluate(PUT_REPLY, k2); page.evaluate("mh.syncDrafts()"); preview.settle(page, 600)
    opened(page, k2); c = page.evaluate(CARDS); bx = page.evaluate(BOX)
    check(not bx["shown"] and len(c["cards"]) == 1 and c["cards"][0]["h"] > 0 and "From the phone, on the bus." in c["cards"][0]["text"], f"{E}: on a phone the reply box is hidden and the draft shows as a card ({bx['shown']}, {c['cards']})")
    tap(page, "#msgs .dcard .dcs"); preview.settle(page, 500)
    bx = page.evaluate(BOX)
    check(bx["replying"] and bx["shown"] and "on the bus" in bx["text"], f"{E}: tapping the card opens the reply with the draft in it ({bx})")
    check(not errs, f"{E}: no page errors on a phone ({errs[:2]})")
    b.close()

with sync_playwright() as pw:
    for eng in ("webkit", "chromium"):
        desktop(pw, eng); phone(pw, eng)
srv.shutdown()
if fails: print(f"\n{len(fails)} failed"); sys.exit(1)
print("\nall draft card checks passed")
