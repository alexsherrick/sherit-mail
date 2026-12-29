#!/usr/bin/env python3
"""Labels, folders and Move to, Gmail's way. In WebKit and Chromium, with the app's fake network
(test/mock-fetch.js), one Gmail account and the hub:
  - Gmail's user labels are read with their counts (labels.list, labels.get); Gmail's system labels and the app's own "Snoozed (Mail)"
    are not offered; a label with mail is listed in the sidebar under Labels, an empty one is not (it is still offered to pick);
  - a conversation's labels show as chips on its row, on Gmail and hub mail alike, and under the conversation's title with a ×;
  - a label in the sidebar lists its mail on every account: label:"Name" read here, and asked of Gmail and the hub; its own chip is
    left off its own list;
  - Label as… (the menu, the L key, the selection bar): ticks for labels on every conversation picked, a dash for some; Apply sends
    Gmail threads.modify with the label's id, the hub POST /api/threads/labels with its name; a new name typed is made (Gmail
    labels.create; a hub one is kept in prefs.hubLabels and listed); Undo takes it back;
  - Move to… (the v key): the label goes on, the list's own label comes off, the conversation leaves the inbox; Undo puts both back;
  - the × on a chip under the title takes that label off;
  - the selection bar offers Label and Move; no page errors.
CONTROL: APP_JS_SRC=<an app.js from before the change> fails every check but the last.
Usage: python3 test/labels.py"""
import json, os, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import preview
from playwright.sync_api import sync_playwright

if os.environ.get("APP_JS_SRC"):
    preview.BUNDLE = "\n".join((preview.CLIENT / f).read_text() for f in ["perf.js", "store.js", "sync.js", "queue.js", "search.js", "trust.js"]
                               ).replace("__VERSION__", "test") + "\n" + Path(os.environ["APP_JS_SRC"]).read_text().replace("__VERSION__", "test")
srv = preview.serve(); base = f"http://127.0.0.1:{srv.server_address[1]}/"
fails = []
class Nothing:   # what a page call answers when it throws (the control's app has no labels code): empty, false, never equal
    def __bool__(self): return False
    def __iter__(self): return iter(())
    def __len__(self): return 0
    def __getitem__(self, k): return self
    def get(self, *a): return self
    def __eq__(self, o): return False
    def __ne__(self, o): return True
    def __contains__(self, x): return False
    def __add__(self, o): return list(o or [])
    def __radd__(self, o): return list(o or [])
    def __repr__(self): return "(threw)"
NOTHING = Nothing()
def check(c, m):
    print(("ok   " if c else "FAIL ") + m); (c or fails.append(m))
G = "sam.owner.sxsw@gmail.com"; G1, G2, G3 = f"{G}|g1", f"{G}|g2", f"{G}|g3"
H1 = "hub|11111111-1111-1111-1111-111111111111"; H3 = "hub|33333333-3333-3333-3333-333333333333"
SETUP = """([G2, H1]) => {
  const r = window.__mock.routes;
  r['GET gmail:labels'] = { labels: [{ id: 'INBOX', name: 'INBOX', type: 'system' }, { id: 'Label_1', name: 'Data Brokers', type: 'user' }, { id: 'Label_2', name: 'Receipts', type: 'user' }, { id: 'Label_9', name: 'Snoozed (Mail)', type: 'user' }] };
  r['GET gmail:labels/Label_1'] = { id: 'Label_1', threadsTotal: 280 }; r['GET gmail:labels/Label_2'] = { id: 'Label_2', threadsTotal: 0 }; r['GET gmail:labels/Label_9'] = { id: 'Label_9', threadsTotal: 3 };
  r['POST gmail:labels'] = { id: 'Label_3', name: 'Taxes', type: 'user' };
  r['POST /api/threads/labels'] = { ok: true, changed: 1 };
  r['GET gmail:messages?maxResults=40&q='] = { messages: [] }; r['GET /api/threads?limit=200&box=all&q='] = { threads: [] };
  window.__asked = []; const f = window.fetch; window.fetch = (u, o) => { window.__asked.push({ m: (o && o.method) || 'GET', u: String(u), b: o && o.body ? String(o.body) : '' }); return f(u, o); };
  const st = window.mh.state; const g = st.threads.get(G2); g.labels = [...g.labels, 'Label_1']; const h = st.threads.get(H1); h.labels = ['l:Data Brokers', 'trademark-scam'];
  return window.mh.idb.getByIndex('messages', 'threadKey', G2).then((ms) => { for (const m of ms) m.labels = [...(m.labels || []), 'Label_1']; return window.mh.idb.putAll('messages', ms); }).then(() => window.mh.render()); }"""
ROWCHIPS = "(k) => [...(document.querySelector(`.t[data-key=\"${CSS.escape(k)}\"]`)?.querySelectorAll('.lbl.tag') || [])].map((x) => x.textContent.trim())"
NAVLABELS = "() => [...document.querySelectorAll('#nav [data-label]')].map((a) => a.dataset.label)"
ASKED = "(re) => window.__asked.filter((x) => new RegExp(re).test(x.m + ' ' + x.u)).map((x) => ({ m: x.m, u: x.u, b: x.b ? JSON.parse(x.b) : null }))"
PICK = "() => [...document.querySelectorAll('#lblmodal .lrow')].map((x) => ({ t: x.textContent.trim(), on: !!x.querySelector('input')?.checked, mixed: !!x.querySelector('input')?.indeterminate }))"
LIST = "() => window.mh.visibleThreads().map((t) => t.key)"
UNDO = "() => { const b = document.querySelector('#toast button'); if (b) b.click(); return !!b; }"

with sync_playwright() as pw:
    for engine in (pw.webkit, pw.chromium):
        name = engine.name
        b = engine.launch(); page = b.new_page(viewport={"width": 1300, "height": 800}); errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        def ev(js, *arg):
            try: return page.evaluate(js, *arg)
            except Exception: return NOTHING
        def fill(sel, v):
            try: page.fill(sel, v, timeout=2000)
            except Exception: pass
        def press(sel, k):
            try: page.press(sel, k, timeout=2000)
            except Exception: pass
        page.goto(base); page.wait_for_function("window.mh && window.mh.state.threads.size >= 4", timeout=30000); preview.settle(page, 800)
        ev(SETUP, [G2, H1]); ev("() => window.mh.loadLabels({ force: true })"); preview.settle(page, 600)
        # 1. Gmail's labels and the sidebar
        ll = ev("() => window.mh.labelList().map((l) => [l.name, l.n])")
        names = [x[0] for x in ll]
        check("Data Brokers" in names and "Receipts" in names and "Snoozed (Mail)" not in names and "INBOX" not in names and dict(map(tuple, ll)).get("Data Brokers", 0) >= 280,
              f"{name}: Gmail's user labels are read with their counts; system labels and the app's Snoozed (Mail) are not offered ({ll})")
        ev("() => { const a = document.querySelector('#nav [data-labels]'); if (a) a.click(); }"); preview.settle(page, 200)
        nav = ev(NAVLABELS)
        check(nav == ["Data Brokers"], f"{name}: the sidebar lists Labels holding mail, not the empty one ({nav})")
        # 2. chips on rows
        c2, c1 = ev(ROWCHIPS, G2), ev(ROWCHIPS, H1)
        check(c2 == ["Data Brokers"] and c1 == ["Data Brokers"], f"{name}: a Gmail and a hub conversation show their label on the row ({c2}, {c1})")
        # 3. a label's list
        ev("() => { window.__asked = []; document.querySelector('#nav [data-label=\"Data Brokers\"]').click(); }"); preview.settle(page, 1200)
        rows = ev(LIST); q = ev("() => document.querySelector('#q').value")
        gm = ev(ASKED, "gmail.*messages\\?.*label"); hb = ev(ASKED, "/api/threads\\?.*q=label")
        check(q == 'label:"Data Brokers"' and sorted(rows) == sorted([G2, H1]), f"{name}: the label's list holds its mail on every account ({q}; {rows})")
        check(bool(gm) and bool(hb) and "label%3A%22Data%20Brokers%22" in gm[0]["u"], f"{name}: and asks Gmail and the hub for the rest ({[x['u'][-60:] for x in gm + hb]})")
        check(c2 == ["Data Brokers"] and ev(ROWCHIPS, G2) == [], f"{name}: the label's own chip, shown in the inbox, is left off its own list ({ev(ROWCHIPS, G2)})")
        # 4. Move to from the label's list: Receipts on, Data Brokers off, out of the inbox; Undo
        ev("() => { window.__asked = []; }")
        ev(f"() => window.mh.openLabelPicker('move', [window.mh.state.threads.get('{G2}')])"); preview.settle(page, 300)
        opts = [x["t"] for x in ev(PICK)]
        check(opts[:1] == ["Inbox"] and "Receipts" in opts and "Data Brokers" not in opts, f"{name}: Move to offers Inbox and the other labels, not the list's own ({opts})")
        ev("() => [...document.querySelectorAll('#lblmodal [data-move]')].find((x) => x.dataset.move === 'Receipts').click()"); preview.settle(page, 1500)
        mods = ev(ASKED, "POST gmail:threads/g2/modify|POST https://gmail.googleapis.com/gmail/v1/users/me/threads/g2/modify")
        adds = sorted(sum([x["b"].get("addLabelIds", []) for x in mods], [])); rems = sorted(sum([x["b"].get("removeLabelIds", []) for x in mods], []))
        g2 = ev(f"() => {{ const t = window.mh.state.threads.get('{G2}'); return {{ state: t.state, labels: t.labels }}; }}")
        check("Label_2" in adds and "Label_1" in rems and "INBOX" in rems and g2["state"] == "archived" and G2 not in ev(LIST),
              f"{name}: Move to Receipts puts Receipts on, takes Data Brokers off and the inbox, and the row leaves the list (add {adds}, remove {rems}; {g2})")
        ev("() => { window.__asked = []; }"); undid = ev(UNDO); preview.settle(page, 1500)
        g2 = ev(f"() => {{ const t = window.mh.state.threads.get('{G2}'); return {{ state: t.state, labels: t.labels }}; }}")
        check(undid and g2["state"] == "inbox" and "Label_1" in g2["labels"] and "Label_2" not in g2["labels"], f"{name}: Undo puts the labels and the inbox back ({g2})")
        ev("() => { document.querySelector('#qClear')?.click(); }"); preview.settle(page, 400)
        # 5. Label as… on a Gmail conversation, by the L key: tick Receipts, Apply; Undo
        ev(f"() => {{ window.__asked = []; window.mh.setFocus('{G1}'); }}")
        page.keyboard.press("Shift+L"); preview.settle(page, 300)
        on = ev("() => document.querySelector('#lblmodal')?.classList.contains('on')"); pk = ev(PICK)
        check(on and [x["t"] for x in pk] == ["Data Brokers", "Receipts"] and not any(x["on"] for x in pk), f"{name}: L opens Label as, every label offered and none ticked ({pk})")
        ev("() => { const x = [...document.querySelectorAll('#lblmodal .lrow')].find((r) => r.textContent.includes('Receipts')).querySelector('input'); x.click(); document.querySelector('#lblok').click(); }"); preview.settle(page, 1500)
        mods = ev(ASKED, "threads/g1/modify")
        check(any(x["b"] == {"addLabelIds": ["Label_2"], "removeLabelIds": []} for x in mods) and ev(ROWCHIPS, G1) == ["Receipts"], f"{name}: Apply sends Gmail threads.modify with the label's id, and the row shows it ({[x['b'] for x in mods]}; {ev(ROWCHIPS, G1)})")
        ev("() => { window.__asked = []; }"); ev(UNDO); preview.settle(page, 1500)
        mods = ev(ASKED, "threads/g1/modify")
        check(any(x["b"] == {"addLabelIds": [], "removeLabelIds": ["Label_2"]} for x in mods) and ev(ROWCHIPS, G1) == [], f"{name}: Undo takes it off again ({[x['b'] for x in mods]})")
        # 6. two conversations, one labeled: a dash
        ev(f"() => window.mh.openLabelPicker('label', [window.mh.state.threads.get('{G1}'), window.mh.state.threads.get('{G2}')])"); preview.settle(page, 300)
        pk = ev(PICK); ev("() => window.mh.dropLayer('labels')"); preview.settle(page, 200)
        check(any(x["t"] == "Data Brokers" and x["mixed"] for x in pk), f"{name}: a label on some of the conversations picked shows a dash ({pk})")
        # 7. a new Gmail label
        ev(f"() => {{ window.__asked = []; window.mh.openLabelPicker('label', [window.mh.state.threads.get('{G3}')]); }}"); preview.settle(page, 300)
        fill("#lblq", "Taxes"); preview.settle(page, 100)
        mk = ev("() => document.querySelector('#lblmodal [data-make]')?.textContent.trim() || null")
        ev("() => { document.querySelector('#lblmodal [data-make]').click(); document.querySelector('#lblok').click(); }"); preview.settle(page, 1500)
        made = ev(ASKED, "POST https://gmail.googleapis.com/gmail/v1/users/me/labels$"); mods = ev(ASKED, "threads/g3/modify")
        check(bool(mk) and any(x["b"] and x["b"].get("name") == "Taxes" for x in made) and any("Label_3" in (x["b"] or {}).get("addLabelIds", []) for x in mods),
              f"{name}: a new name typed is made a Gmail label, then put on ({mk}; {[x['b'] for x in made]}; {[x['b'] for x in mods]})")
        # 8. a new hub label: the hub's route, prefs.hubLabels, the sidebar
        ev(f"() => {{ window.__asked = []; window.mh.openLabelPicker('label', [window.mh.state.threads.get('{H3}')]); }}"); preview.settle(page, 300)
        fill("#lblq", "Trips 2026"); press("#lblq", "Enter"); preview.settle(page, 100)
        ev("() => document.querySelector('#lblok').click()"); preview.settle(page, 1500)
        hl = ev(ASKED, "POST /api/threads/labels"); pr = ev(ASKED, "PUT /api/prefs")
        h3 = ev(f"() => window.mh.state.threads.get('{H3}').labels")
        check(any(x["b"] == {"ids": ["33333333-3333-3333-3333-333333333333"], "add": ["Trips 2026"], "remove": []} for x in hl) and "l:Trips 2026" in h3,
              f"{name}: a hub conversation's label goes to POST /api/threads/labels by name ({[x['b'] for x in hl]}; {h3})")
        check(any("Trips 2026" in json.dumps(x["b"]) and "hubLabels" in json.dumps(x["b"]) for x in pr) and "Trips 2026" in ev(NAVLABELS),
              f"{name}: it is kept in prefs.hubLabels and listed in the sidebar ({[x['b'] for x in pr]}; {ev(NAVLABELS)})")
        # 9. the chips under the title, and their ×
        ev(f"() => {{ window.__asked = []; return window.mh.openThread('{H1}'); }}"); preview.settle(page, 900)
        vl = ev("() => { const e = document.querySelector('#vlabels'); return e && !e.hidden ? [...e.querySelectorAll('.lbl')].map((x) => x.textContent.trim()) : []; }")
        ev("() => document.querySelector('#vlabels [data-unlabel]')?.click()"); preview.settle(page, 1500)
        hl = ev(ASKED, "POST /api/threads/labels"); vl2 = ev("() => { const e = document.querySelector('#vlabels'); return e.hidden ? [] : [...e.querySelectorAll('.lbl')].map((x) => x.textContent.trim()); }")
        check(vl == ["Data Brokers"] and any(x["b"] == {"ids": ["11111111-1111-1111-1111-111111111111"], "add": [], "remove": ["Data Brokers"]} for x in hl) and vl2 == [],
              f"{name}: the conversation shows its labels under the title, and × takes one off ({vl} -> {vl2}; {[x['b'] for x in hl]})")
        # 10. the menu and the selection bar
        ev(f"() => window.mh.openMenuFor(window.mh.state.threads.get('{H1}'))"); preview.settle(page, 200)
        mi = ev("() => [...document.querySelectorAll('#menu [data-m=label], #menu [data-m=move]')].map((x) => x.textContent.trim())")
        ev("() => window.mh.closeMenu()")
        sb = ev("() => [...document.querySelectorAll('#selbar [data-bulk=label], #selbar [data-bulk=move]')].map((x) => x.textContent.trim())")
        check(mi == ["Label as…", "Move to…"] and sb == ["Label", "Move"], f"{name}: the conversation's menu offers Label as… and Move to…, the selection bar Label and Move ({mi}; {sb})")
        check(not errs, f"{name}: no page errors {errs[:2]}")
        b.close()
print(f"{len(fails)} failed" if fails else "all labels checks passed")
sys.exit(1 if fails else 0)
