#!/usr/bin/env python3
"""Every domain of the hub in Settings > Domains, each with a place in the main Inbox, the counts and notifications,
on WebKit (the Mac app) and Chromium, at a Mac window and a phone:
- a domain the hub takes mail for but has no address to send from (me.domains, here brokerco.example) is listed beside the identities'
  domains, with its own-row switch, and switched on it gets its own sidebar row;
- "In the Inbox" off (synced as inboxOff): the main Inbox, its kinds and Unread leave the domain's mail out; the business entry, the
  domain's own row and the counts keep it;
- "In the counts" off (synced as countOff): the badge's count (counts().inbox), Unread's and the business entry's drop it; its own row
  still counts it;
- the Notify menu saves notifyByAccount["hub:<domain>"]; the row's hint says what is off; switched back, all as before;
- on a phone the row's controls wrap inside the card; no page errors.
CONTROL: APP_JS_SRC=<app.js before the change> APP_HTML_SRC=<app.html before it> fails the checks the change is for.
Usage: python3 test/domainprefs.py (exit 1 on any failed check)"""
import os, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import preview
from playwright.sync_api import sync_playwright

if os.environ.get("APP_JS_SRC"):   # the control: the same page with another app.js and app.html
    preview.BUNDLE = "\n".join((preview.CLIENT / f).read_text() for f in ["perf.js", "store.js", "sync.js", "queue.js", "search.js", "trust.js"]
                               ).replace("__VERSION__", "test") + "\n" + Path(os.environ["APP_JS_SRC"]).read_text().replace("__VERSION__", "test")
if os.environ.get("APP_HTML_SRC"):
    N = preview.NONCE
    preview.SHELL = Path(os.environ["APP_HTML_SRC"]).read_text().replace("__VERSION__", "test").replace("__NONCE__", N).replace(
        f'<script nonce="{N}" src="/app.js?v=test"></script>', f'<script nonce="{N}" src="/mock-fetch.js"></script><script nonce="{N}" src="/app.js"></script>')
srv = preview.serve(); base = f"http://127.0.0.1:{srv.server_address[1]}/"
fails = []
def check(c, m):
    print(("ok   " if c else "FAIL ") + m); (c or fails.append(m))

D = "brokerco.example"
# Two domains with addresses, and brokerco.example with none (only in me.domains). Unread in the inbox: one at yourdomain.example, one at
# brokerco.example; a read one at brokerco.example too. The mock's own hub mail goes to Archive so it cannot count.
SEED = """() => { const S = window.mh.state;
  S.me.identities = [['sam', 'yourdomain.example'], ['sam', 'domain2.example']].map(([u, d]) => ({ email: u + '@' + d, display_name: 'Sam', domain: d }));
  S.me.domains = ['brokerco.example', 'domain2.example', 'yourdomain.example'];
  S.prefs.acctNames = { hub: 'business' }; for (const k of ['ownRows', 'splitDomains', 'inboxOff', 'countOff', 'notifyByAccount']) delete S.prefs[k]; S.prefs.setAside = [];
  const all = [...S.threads.values()], h = all.find((t) => t.kind === 'hub' && !t.out);
  for (const t of all) if (t.kind === 'hub') t.state = 'archived';
  for (const t of all) if (t.kind !== 'hub') t.unread = false;
  let i = 0; const now = Date.now(), mk = (id, ident, over) => { const t = { ...h, id, key: 'hub|' + id, identity: ident, out: false, hasOut: false, date: now - 60000 * ++i, labels: [], fromAddr: id + '@sender.example', fromName: 'Sender ' + id, ...over }; S.threads.set(t.key, t); return t.key; };
  const k = window.__k = { sl1: mk('dp1', 'sam@yourdomain.example', { state: 'inbox', unread: true, cat: 'personal', subject: 'SL one' }),
    hp1: mk('dp2', 'x-acme@brokerco.example', { state: 'inbox', unread: true, cat: 'personal', subject: 'BR one' }),
    hp2: mk('dp3', 'x-beta@brokerco.example', { state: 'inbox', unread: false, cat: 'notifications', subject: 'BR two' }) };
  prerendered.clear(); window.mh.setView('inbox'); window.mh.render(); return k; }"""
KEYS = "(a) => { window.mh.setView(a[0], a[1] || null); window.mh.render(); return [...document.querySelectorAll('#threads .t[data-key]')].map((r) => r.dataset.key); }"
COUNTS = "() => { const c = counts(); return { inbox: c.inbox, unread: c.unread, personal: c.personal, acct: c.acct }; }"
PREFS = "() => { const p = window.mh.state.prefs; return { inboxOff: p.inboxOff || [], countOff: p.countOff || [], ownRows: p.ownRows || [], nt: (p.notifyByAccount || {})['hub:brokerco.example'] || '' }; }"
HINT = "(d) => { const i = document.querySelector(`#scard [data-ownrow=\"${d}\"]`); const r = i && i.closest('.st-row'); return r ? r.querySelector('.st-hint').textContent : null; }"

def ready(page):
    page.goto(base); page.wait_for_function("window.mh && window.mh.state.threads.size >= 4", timeout=30000); preview.settle(page, 500)
    return page.evaluate(SEED)
def keys(page, view, acct=None): preview.settle(page, 100); r = page.evaluate(KEYS, [view, acct]); preview.settle(page, 150); return r
def settings(page): page.evaluate("() => window.mh.openSettings('accounts')"); preview.settle(page, 400)
def click(page, sel):
    ok = page.evaluate("(s) => { const e = document.querySelector(s); if (!e) return false; e.click(); return true; }", sel); preview.settle(page, 500); return ok

def run(b, name, phone=False):
    ctx = b.new_context(**({"viewport": {"width": 390, "height": 844}, "is_mobile": True, "has_touch": True} if phone else {"viewport": {"width": 1400, "height": 900}}))
    page = ctx.new_page(); errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
    k = ready(page)
    settings(page)
    listed = page.evaluate("() => [...document.querySelectorAll('#scard [data-ownrow]')].map((i) => i.dataset.ownrow)")
    check(listed == [D, "domain2.example", "yourdomain.example"], f"{name}: Settings > Domains lists {D}, a domain with no address to send from, beside the others ({listed})")
    ctl = page.evaluate(f"() => ['[data-dominbox=\"{D}\"]', '[data-domcount=\"{D}\"]', 'select[data-notify=\"hub:{D}\"]'].map((s) => !!document.querySelector('#scard ' + s))")
    check(ctl == [True, True, True], f"{name}: its row has In the Inbox, In the counts and a Notify menu ({ctl})")
    if phone:
        fit = page.evaluate("() => { const c = document.querySelector('#scard .st-body') || document.querySelector('#scard'); const r = document.querySelector('#scard .st-dom'); return { cw: c.clientWidth, sw: c.scrollWidth, rw: r ? r.getBoundingClientRect().width : 0 }; }")
        check(fit["sw"] <= fit["cw"] + 1 and fit["rw"] > 0, f"{name}: on a phone the row's controls wrap inside the card ({fit})")
    page.keyboard.press("Escape"); preview.settle(page, 200)
    c0 = page.evaluate(COUNTS); inbox0 = keys(page, "inbox")
    check(k["hp1"] in inbox0 and k["hp2"] in inbox0 and c0["inbox"] == 2, f"{name}: before any switch, its mail is in the Inbox and counted (inbox count {c0['inbox']})")

    # In the Inbox: off
    settings(page); click(page, f'#scard [data-dominbox="{D}"]')
    p = page.evaluate(PREFS); hint = page.evaluate(HINT, D)
    check(p["inboxOff"] == [D] and hint and "not in the Inbox" in hint, f"{name}: In the Inbox off is saved as inboxOff and the row says so ({p['inboxOff']}, {hint!r})")
    page.keyboard.press("Escape"); preview.settle(page, 200)
    inbox, unread, pers = keys(page, "inbox"), keys(page, "unread"), keys(page, "personal")
    check(k["hp1"] not in inbox and k["hp2"] not in inbox and k["sl1"] in inbox, f"{name}: the main Inbox leaves {D} out and keeps the rest ({len(inbox)} rows)")
    check(k["hp1"] not in unread and k["hp1"] not in pers, f"{name}: so do Unread and the Inbox's kinds")
    biz = keys(page, "inbox", "hub")
    check(k["hp1"] in biz and k["hp2"] in biz, f"{name}: the business entry still lists it")
    c1 = page.evaluate(COUNTS)
    check(c1["inbox"] == 2, f"{name}: out of the Inbox is not out of the counts: the badge's count is still 2 ({c1['inbox']})")

    # own row on: the domain gets its own sidebar row, which lists it
    settings(page); click(page, f'#scard [data-ownrow="{D}"]'); page.keyboard.press("Escape"); preview.settle(page, 200)
    accts = page.evaluate("() => sideAccounts().map((a) => a.id)")
    own = keys(page, "inbox", "hub:" + D)
    check("hub:" + D in accts and k["hp1"] in own and k["hp2"] in own, f"{name}: switched on, {D} has its own row, which lists its mail ({accts})")

    # In the counts: off
    settings(page); click(page, f'#scard [data-domcount="{D}"]')
    p = page.evaluate(PREFS); hint = page.evaluate(HINT, D)
    check(p["countOff"] == [D] and hint and "not counted" in hint, f"{name}: In the counts off is saved as countOff and the row says so ({p['countOff']}, {hint!r})")
    page.keyboard.press("Escape"); preview.settle(page, 200)
    c2 = page.evaluate(COUNTS)
    check(c2["inbox"] == 1 and c2["personal"] == 1, f"{name}: the badge's count and the kinds' drop it (inbox {c2['inbox']}, personal {c2['personal']})")
    check(c2["acct"].get("hub:" + D) == 1, f"{name}: its own row still counts its unread conversation ({c2['acct']})")
    check(c2["unread"] == c1["unread"] - 1, f"{name}: and Unread's count drops it ({c1['unread']} -> {c2['unread']})")
    # under business again (own row off): business's count leaves it out too
    settings(page); click(page, f'#scard [data-ownrow="{D}"]'); page.keyboard.press("Escape"); preview.settle(page, 200)
    c3 = page.evaluate(COUNTS)
    check(c3["acct"].get("hub", 0) == 1 and c3["inbox"] == 1, f"{name}: back under business, business's count leaves it out ({c3['acct']})")

    # Notify
    settings(page)
    page.select_option(f'#scard select[data-notify="hub:{D}"]', "none"); preview.settle(page, 400)
    check(page.evaluate(PREFS)["nt"] == "none", f"{name}: the Notify menu saves notifyByAccount['hub:{D}'] = none")

    # all back
    settings(page); click(page, f'#scard [data-dominbox="{D}"]'); click(page, f'#scard [data-domcount="{D}"]')
    page.select_option(f'#scard select[data-notify="hub:{D}"]', ""); preview.settle(page, 400)
    p = page.evaluate(PREFS); page.keyboard.press("Escape"); preview.settle(page, 200)
    c4 = page.evaluate(COUNTS); inbox = keys(page, "inbox")
    check(p["inboxOff"] == [] and p["countOff"] == [] and p["nt"] == "" and k["hp1"] in inbox and c4["inbox"] == 2,
          f"{name}: switched back, all is as before ({p}, inbox count {c4['inbox']})")
    check(not errs, f"{name}: page errors {errs[:2]}")
    ctx.close()

with sync_playwright() as pw:
    for bt in (pw.webkit, pw.chromium):
        b = bt.launch()
        try:
            run(b, bt.name); run(b, bt.name + " phone", phone=True)
        finally:
            b.close()
srv.shutdown()
print("all domain-preference checks passed" if not fails else f"{len(fails)} FAILED"); sys.exit(1 if fails else 0)
