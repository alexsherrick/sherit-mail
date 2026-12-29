#!/usr/bin/env python3
"""The Mac app's notification buttons: mac/Sources/SheritMail/NotifyActions.swift, compiled with
mac/test/notify/main.swift, sends each button to a local server standing in for the hub. Checks that:
  - Trash, Snooze and Reply post to /api/notify/act and /api/notify/reply with the app's session cookie and the hub's Origin, as JSON:
    account and thread; the action; Snooze's until, tomorrow at 8:00 local; a reply's text trimmed with an idempotency key;
  - the buttons are the user's, known ones only, no repeats, at most three, Android's old set when the hub names none;
  - a category's buttons keep that order and titles, Trash marked destructive, Reply a text field;
  - an unknown button, a missing thread or an empty reply sends nothing.
macOS only (skipped elsewhere). CONTROL: before the change the file does not exist and the harness does not compile.
Usage: python3 test/macnotify.py"""
import json, platform, subprocess, sys, tempfile, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

if platform.system() != "Darwin": print("skipped: not a Mac"); sys.exit(0)
fails = []
def check(c, m):
    print(("ok   " if c else "FAIL ") + m); (c or fails.append(m))
class H(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("content-length") or 0))
        out = json.dumps({"path": self.path, "method": "POST", "cookie": self.headers.get("cookie"), "origin": self.headers.get("origin"), "type": self.headers.get("content-type"), "body": json.loads(body or b"{}")}).encode()
        self.send_response(200); self.send_header("content-type", "application/json"); self.send_header("content-length", str(len(out))); self.end_headers(); self.wfile.write(out)
    def log_message(self, *a): pass
srv = ThreadingHTTPServer(("127.0.0.1", 0), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{srv.server_address[1]}"
mac = Path(__file__).resolve().parents[2] / "mac"
with tempfile.TemporaryDirectory() as tmp:
    exe = Path(tmp) / "notifytest"
    cc = subprocess.run(["swiftc", str(mac / "Sources/SheritMail/NotifyActions.swift"), str(mac / "test/notify/main.swift"), "-o", str(exe)], capture_output=True, text=True)
    if cc.returncode: check(False, f"the harness compiles ({cc.stderr[:300]})"); print(f"{len(fails)} failed"); sys.exit(1)
    run = subprocess.run([str(exe), base], capture_output=True, text=True, timeout=60)
res = {}
for x in json.loads(run.stdout.strip().splitlines()[-1]): res.setdefault(x["check"], []).append(x)
sent = {x["action"]: x["echo"] for x in res.get("sent", [])}
TH = "11111111-2222-3333-4444-555555555555"
t = sent.get("trash") or {}
check(t.get("path") == "/api/notify/act" and t.get("cookie") == "mh=sess123" and t.get("origin") == base and t.get("type") == "application/json" and t.get("body") == {"account": "hub", "thread": TH, "action": "trash"},
      f"Trash posts the action to /api/notify/act with the session cookie and the hub's Origin ({t})")
sn = sent.get("snooze") or {}
check(sn.get("path") == "/api/notify/act" and (sn.get("body") or {}).get("action") == "snooze" and (sn.get("body") or {}).get("account") == "me@gmail.example" and (sn.get("body") or {}).get("until") == "2026-12-29T15:00:00.000Z",
      f"Snooze carries until, tomorrow at 8:00 local (Boise 8:00 = 15:00Z) ({sn.get('body')})")
rp = sent.get("reply") or {}; rb = rp.get("body") or {}
check(rp.get("path") == "/api/notify/reply" and rb.get("text") == "Thanks, see you then." and len(rb.get("idempotency_key", "")) == 32 and "action" not in rb, f"Reply posts the trimmed text to /api/notify/reply with an idempotency key ({rb})")
cl = (res.get("clean") or [{}])[0]
check(cl.get("a") == ["trash", "reply", "done"] and cl.get("b") == ["done", "read", "quiet"] and cl.get("c") == [], f"the user's buttons: known ones, no repeats, at most three; Android's old set when none are named ({cl})")
ca = (res.get("category") or [{}])[0]
check(ca.get("id") == "mail:trash,reply,snooze" and [a["id"] for a in ca.get("actions", [])] == ["trash", "reply", "snooze"] and [a["title"] for a in ca.get("actions", [])] == ["Trash", "Reply", "Snooze"]
      and [a["destructive"] for a in ca["actions"]] == [True, False, False] and [a["text"] for a in ca["actions"]] == [False, True, False], f"a category keeps the order and titles, Trash destructive, Reply a text field ({ca})")
rf = (res.get("refused") or [{}])[0]
check(rf.get("unknown") and rf.get("nothread") and rf.get("emptyreply"), f"an unknown button, a missing thread or an empty reply sends nothing ({rf})")
print(f"{len(fails)} failed" if fails else "all Mac notification button checks passed")
sys.exit(1 if fails else 0)
