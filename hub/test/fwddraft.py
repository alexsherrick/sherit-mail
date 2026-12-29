#!/usr/bin/env python3
"""A forward that comes back keeps its original. A Gmail forward of an airline's confirmation
failed to send and came back to Drafts holding only its text (a draft of 48,012 characters, no note of the message it forwarded),
so sending it again would have put the confirmation out as plain text, its layout, pictures and links left behind. A forward saved to
Drafts lost the same: the draft named the message but not that its block was left as written, so the forward went as typed text. In
WebKit and Chromium, with the app's fake network (test/mock-fetch.js), a hub mail with a styled button, an inline logo and a file:
  - forwarded from a Gmail account, kept in Drafts and opened again from Drafts, it is sent the way a first forward is: the HTML with the
    button's link, the inline logo inline, the file as a file, each once;
  - a forward whose send failed, reopened the way the queue reopens it, is sent the same way, each picture and file once; one that failed
    while another message was being written goes to Drafts naming its original, not as Markdown, and from there is sent the same way;
  - a draft kept before this change (its message named, no fingerprint of its block) is sent the same way when its block is unchanged;
  - a draft whose block was edited goes as the text typed, without the original;
  - a hub forward from a hub address, reopened from Drafts, sends only its note and lets the hub add the original (it was sent as typed);
  - a forward whose original cannot be read sends nothing and says so;
  - no page errors.
CONTROL: APP_JS_SRC=<an app.js from before the change> fails the Drafts, failed-send and hub checks.
Usage: python3 test/fwddraft.py"""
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
TID = "11111111-1111-1111-1111-111111111111"; KEY = "hub|" + TID; GMAIL = "sam.owner.sxsw@gmail.com"
RICH = ('<!DOCTYPE html><html><head><style>.btn{background:#111;color:#fff;padding:12px 24px}</style></head><body bgcolor="#f4f1ea">'
        '<img src="cid:logo1" alt="Airline" width="120"><h1>Your trip confirmation</h1><p>Record locator QWERTY. Seat 12A.</p>'
        '<a class="btn" href="https://airline.example/trip?rl=QWERTY&amp;src=mail">Manage trip</a></body></html>')
PNG = base64.b64encode(bytes([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4])).decode()
PDF = base64.b64encode(b"%PDF-1.4 the receipt").decode()
SETUP = """([tid, rich, png, pdf]) => { const r = window.__mock.routes['GET /api/threads/' + tid];
  r.messages.forEach((m) => { m.body_html = rich; m.body_text = null; m.attachments = [{ id: 'att-logo', filename: 'logo.png', content_type: 'image/png', size_bytes: 12, content_id: '<logo1>', disposition: 'inline' }, { id: 'att-rcpt', filename: 'receipt.pdf', content_type: 'application/pdf', size_bytes: 20 }]; });
  window.__mock.routes['GET /api/att/att-logo'] = { __b64: png }; window.__mock.routes['GET /api/att/att-rcpt'] = { __b64: pdf }; }"""
CAPTURE = "() => { window.__rows = []; const q = window.mh.queue; q.__add = q.__add || q.add.bind(q); q.add = async (row) => { window.__rows.push(JSON.parse(JSON.stringify(row))); return { key: 'cap' + window.__rows.length }; }; }"
# a fresh open of the conversation, nothing of it cached on the device (as on another device, or after the cache was trimmed)
OPEN = """async (k) => { window.mh.prerendered.delete(k); await window.mh.idb.delAll('bodies', (await window.mh.idb.getByIndex('bodies', 'threadKey', k)).map((x) => x.key)); await window.mh.openThread(k); }"""
DROPCACHE = """async (k) => { window.mh.prerendered.delete(k); await window.mh.idb.delAll('bodies', (await window.mh.idb.getByIndex('bodies', 'threadKey', k)).map((x) => x.key)); }"""
# the forward window, From set, a note above the block; then kept in Drafts (the window closed) and its id returned
TO_DRAFTS = """async ([from, edit]) => { document.querySelector('#actions [data-act=forward]').click(); await new Promise((r) => setTimeout(r, 300));
  const f = document.querySelector('#cfrom'); f.value = from; f.dispatchEvent(new Event('change')); document.querySelector('#cto').value = 'pat@friend.example';
  const t = document.querySelector('#ctext'); t.value = 'The original, for our trip' + t.value.replace(/^[\\s\\S]*?(---------- Forwarded message)/, '\\n\\n$1');
  if (edit) t.value = t.value.replace('Seat 12A.', 'Seat (removed).');
  t.dispatchEvent(new Event('input')); await new Promise((r) => setTimeout(r, 200));
  document.querySelector('#ccancel').click(); await new Promise((r) => setTimeout(r, 1200));
  const rows = [...window.__mock.drafts.rows.values()].filter((r) => !r.deleted && r.kind === 'forward');
  return rows.length ? rows[rows.length - 1].id : null; }"""
SEND = """async () => { window.__rows = []; document.querySelector('#csend').click(); await new Promise((r) => setTimeout(r, 1800));
  const row = window.__rows.find((x) => x.op === 'send'); window.__rows = [];
  const toast = (document.querySelector('#toast') || {}).textContent || '';
  if (!row) return { row: null, toast };
  const d = row.args.draft; const raw = d.raw || (row.args.gmail ? window.mh.buildMime(d) : null);
  return { row, toast, forwardOf: row.args.forwardOf || null, asTyped: !!d.as_typed, text: d.text || null, raw: raw ? new TextDecoder().decode(Uint8Array.from(atob(raw.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))) : null }; }"""

def parts(raw):
    out = {"html": "", "text": "", "inline": [], "files": [], "related": False}
    if not raw: return out
    m = email.message_from_string(raw, policy=policy.default)
    for p in m.walk():
        ct = p.get_content_type()
        if ct == "multipart/related": out["related"] = True
        if p.is_multipart(): continue
        disp = (p.get("Content-Disposition") or "").split(";")[0].strip().lower(); cid = (p.get("Content-ID") or "").strip("<> ")
        if ct == "text/html" and not disp: out["html"] = p.get_content()
        elif ct == "text/plain" and not disp: out["text"] = p.get_content()
        elif disp == "inline": out["inline"].append((p.get_filename(), cid))
        else: out["files"].append(p.get_filename())
    return out
def whole(p):   # sent the way a first forward is: the original's HTML and its link, its logo inline and its file, each once
    h = p["html"]
    return ('href="https://airline.example/trip?rl=QWERTY&amp;src=mail"' in h and "The original, for our trip" in h and "Seat 12A." in h
            and p["inline"] == [("logo.png", "logo1")] and p["files"] == ["receipt.pdf"] and 'src="cid:logo1"' in h)
def brief(p): return {"html": len(p["html"]), "inline": p["inline"], "files": p["files"], "text": p["text"][:60]}

with sync_playwright() as pw:
    for engine in (pw.webkit, pw.chromium):
        name = engine.name
        b = engine.launch(); page = b.new_page(viewport={"width": 1300, "height": 800}); errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        page.goto(base); page.wait_for_function("window.mh && window.mh.state.threads.size >= 4", timeout=30000); preview.settle(page, 800)
        page.evaluate(SETUP, [TID, RICH, PNG, PDF]); page.evaluate(CAPTURE)
        # 1. a Gmail forward kept in Drafts, opened from Drafts with nothing cached, and sent
        page.evaluate(OPEN, KEY); preview.settle(page, 500)
        did = page.evaluate(TO_DRAFTS, [GMAIL, False])
        check(bool(did), f"{name}: the forward is kept in Drafts ({did})")
        page.evaluate(DROPCACHE, KEY); page.evaluate("async (id) => { await window.mh.openDraft(id); }", did); preview.settle(page, 500)
        r1 = page.evaluate(SEND); p1 = parts(r1.get("raw"))
        check(whole(p1), f"{name}: from Drafts it is sent as a first forward is: HTML and link, logo inline, file, each once ({brief(p1)})")
        # 2. that send failed: the queue reopens it; sent again
        row = r1.get("row")
        if row:
            page.evaluate("async (args) => { await window.mh.reopenDraft(args); }", row["args"]); preview.settle(page, 500)
            page.evaluate(DROPCACHE, KEY)
            r2 = page.evaluate(SEND); p2 = parts(r2.get("raw"))
            check(whole(p2), f"{name}: a failed send reopened is sent the same way, each picture and file once ({brief(p2)})")
            # 2b. it failed while another message was being written: it goes to Drafts instead, and from there is sent the same way
            page.evaluate("() => { window.mh.openCompose(); document.querySelector('#cto').value = 'someone@else.example'; document.querySelector('#ctext').value = 'Another message, being written'; }")
            n0 = page.evaluate("[...window.__mock.drafts.rows.values()].length")
            page.evaluate("async (args) => { await window.mh.reopenDraft(args); }", row["args"]); preview.settle(page, 1500)
            kept = page.evaluate("(n0) => { const rows = [...window.__mock.drafts.rows.values()].filter((r) => !r.deleted && r.kind === 'forward' && r.seq > 0); const r = rows.sort((a, b) => b.seq - a.seq)[0]; return r ? { id: r.id, md: r.content.md, fwd: r.content.fwd } : null; }", n0)
            page.evaluate("() => document.querySelector('#ccancel').click()"); preview.settle(page, 800)
            check(bool(kept and kept.get("fwd") and kept["fwd"].get("bh")) and not kept.get("md"), f"{name}: put in Drafts, it names its original and is not Markdown ({kept and {'md': kept.get('md'), 'fwd': kept.get('fwd')}})")
            if kept:
                page.evaluate(DROPCACHE, KEY); page.evaluate("async (id) => { await window.mh.openDraft(id); }", kept["id"]); preview.settle(page, 500)
                r2b = page.evaluate(SEND); p2b = parts(r2b.get("raw"))
                check(whole(p2b), f"{name}: and from Drafts it is sent as the forward it was ({brief(p2b)})")
        else: check(False, f"{name}: no send to fail ({r1.get('toast')!r})")
        # 3. a draft kept before this change: the message named, no fingerprint
        page.evaluate(OPEN, KEY); preview.settle(page, 300)
        did3 = page.evaluate(TO_DRAFTS, [GMAIL, False])
        page.evaluate("""(id) => { const D = window.__mock.drafts, r = D.rows.get(id); const c = JSON.parse(JSON.stringify(r.content)); if (c.fwd) delete c.fwd.bh; D.put(id, { ...r, content: c }); }""", did3)
        page.evaluate("mh.syncDrafts()"); preview.settle(page, 400); page.evaluate(DROPCACHE, KEY)
        page.evaluate("async (id) => { await window.mh.openDraft(id); }", did3); preview.settle(page, 500)
        r3 = page.evaluate(SEND); p3 = parts(r3.get("raw"))
        check(whole(p3), f"{name}: a draft kept before the fingerprint, its block unchanged, is sent the same way ({brief(p3)})")
        # 4. its block edited: the text typed alone
        page.evaluate(OPEN, KEY); preview.settle(page, 300)
        did4 = page.evaluate(TO_DRAFTS, [GMAIL, True]); page.evaluate("async (id) => { await window.mh.openDraft(id); }", did4); preview.settle(page, 500)
        r4 = page.evaluate(SEND); p4 = parts(r4.get("raw"))
        check("Seat (removed)." in p4["text"] and "airline.example" not in p4["html"] and not p4["inline"], f"{name}: a draft with its block edited goes as the text typed, without the original ({brief(p4)})")
        # 5. a hub forward from a hub address, from Drafts: only the note, the hub adding the original
        hub_from = page.evaluate("() => (window.mh.state.me.identities[0] || {}).email || 'sam@yourdomain.example'")
        page.evaluate(OPEN, KEY); preview.settle(page, 300)
        did5 = page.evaluate(TO_DRAFTS, [hub_from, False]); page.evaluate("async (id) => { await window.mh.openDraft(id); }", did5); preview.settle(page, 500)
        r5 = page.evaluate(SEND)
        check(bool(r5.get("forwardOf")) and not r5.get("asTyped") and (r5.get("text") or "").startswith("The original, for our trip") and "Forwarded message" not in (r5.get("text") or ""),
              f"{name}: a hub forward from Drafts sends only its note, the hub adding the original ({ {k: r5.get(k) for k in ('forwardOf', 'asTyped')} }, {(r5.get('text') or '')[:50]!r})")
        # 6. its original cannot be read: nothing is sent
        if row:
            args = dict(row["args"]); args["fwdRef"] = {**(args.get("fwdRef") or {}), "msgId": "no-such-message"}
            page.evaluate("async (args) => { await window.mh.reopenDraft(args); }", args); preview.settle(page, 500)
            r6 = page.evaluate(SEND)
            check(r6.get("row") is None and "Nothing was sent" in (r6.get("toast") or ""), f"{name}: a forward whose original cannot be read sends nothing and says so ({(r6.get('toast') or '')[:80]!r})")
            page.evaluate("() => document.querySelector('#ccancel').click()")
        check(not errs, f"{name}: no page errors {errs[:2]}")
        b.close()
print(f"{len(fails)} failed" if fails else "all forward-comes-back checks passed")
sys.exit(1 if fails else 0)
