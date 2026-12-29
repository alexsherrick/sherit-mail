#!/usr/bin/env python3
"""Gmail's 403 "rate limit exceeded" is a wait, not a refusal. Google's per-user quota answers 403 userRateLimitExceeded
(or rateLimitExceeded); the app's queue listed 403 among the permanent failures, so such an action was rolled back and reported failed.
In WebKit and Chromium with the app's fake network (test/mock-fetch.js):
  - Done on a Gmail conversation that Gmail refuses with 403 userRateLimitExceeded: the conversation stays done, the action stays in the
    queue to retry a minute later (marked rate-limited), and the toast says it retries by itself, not "failed";
  - the same with 403 rateLimitExceeded;
  - a 403 that is not about rate (insufficientPermissions) is rolled back as before: the conversation is back in the inbox;
  - no page errors.
CONTROL: APP_JS_SRC=<an app.js from before the change> fails the wait checks.
Usage: python3 test/gmail403.py"""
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
G = "sam.owner.sxsw@gmail.com"
# Done on a Gmail conversation whose modify Gmail refuses once with this status and reason; what is left a moment later
DONE = """async ([key, tid, status, reason]) => {
  window.__mock.failNext = { match: new RegExp('POST gmail:threads/' + tid + '/modify'), status, body: { error: { code: status, message: reason === 'userRateLimitExceeded' ? 'User Rate Limit Exceeded' : reason === 'rateLimitExceeded' ? 'Rate Limit Exceeded' : 'Insufficient Permission', errors: [{ domain: reason === 'insufficientPermissions' ? 'global' : 'usageLimits', reason }] } } };
  const t = window.mh.state.threads.get(key); const n0 = window.__mock.calls.length;
  await window.mh.act(t, 'archive', { quiet: true });
  for (let i = 0; i < 60 && !window.__mock.calls.slice(n0).includes('POST gmail:threads/' + tid + '/modify'); i++) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 1200));
  const rows = [...window.mh.queue.mem.values()].filter((r) => r.threadKey === key || (r.args && (r.args.keys || []).includes(key)));
  const toast = (document.querySelector('#toast') || {}).textContent || '';
  return { tried: window.__mock.calls.slice(n0).includes('POST gmail:threads/' + tid + '/modify'), state: window.mh.state.threads.get(key).state,
    rows: rows.map((r) => ({ status: r.status, rateLimited: r.rateLimited || 0, wait: Math.round(((r.notBefore || 0) - Date.now()) / 1000) })), toast }; }"""
with sync_playwright() as pw:
    for engine in (pw.webkit, pw.chromium):
        name = engine.name
        b = engine.launch(); page = b.new_page(viewport={"width": 1300, "height": 800}); errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        page.goto(base); page.wait_for_function(f"window.mh && window.mh.state.threads.has('{G}|g1') && window.mh.state.threads.has('{G}|g3')", timeout=30000); preview.settle(page, 1000)
        for tid, reason in (("g1", "userRateLimitExceeded"), ("g2", "rateLimitExceeded")):
            r = page.evaluate(DONE, [f"{G}|{tid}", tid, 403, reason])
            waiting = [x for x in r["rows"] if x["status"] == "pending" and x["rateLimited"] >= 1 and x["wait"] > 30]
            check(r["tried"] and r["state"] == "archived" and waiting, f"{name}: 403 {reason}: still done, queued to retry in a minute ({r['state']}, {r['rows']})")
            check("rate-limiting" in r["toast"] and "failed" not in r["toast"], f"{name}: 403 {reason}: the toast says it retries by itself ({r['toast'][:90]!r})")
            page.evaluate("() => { const t = document.querySelector('#toast'); if (t) { t.classList.remove('on'); t.textContent = ''; } window.mh.queue.warned429 = 0; }")
        r = page.evaluate(DONE, [f"{G}|g3", "g3", 403, "insufficientPermissions"])
        check(r["tried"] and r["state"] == "inbox" and not [x for x in r["rows"] if x["status"] == "pending"], f"{name}: a 403 that is not about rate is rolled back as before ({r['state']}, {r['rows']}, {r['toast'][:60]!r})")
        check(not errs, f"{name}: no page errors {errs[:2]}")
        b.close()
print(f"{len(fails)} failed" if fails else "all Gmail 403 checks passed")
sys.exit(1 if fails else 0)
