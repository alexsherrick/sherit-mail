#!/usr/bin/env node
// EXECUTION test: the broker token (BROKER_TOKEN). The data-broker letter tool writes each broker from an address of its
// own, x-<broker>@ on BROKER_DOMAINS, and reads what comes back; the token must do that and nothing else. Real email() and fetch() entry
// points, real migrations, real SQLite, a fake R2 and a fake Email binding. Checks that:
//  - whoami names the broker domains, and a broker domain that is not also a lock domain (DOMAINS) is not one;
//  - a send goes only from an x- address on a broker domain, to one outside address, as plain text, with nothing else the body carries
//  (no cc, bcc, files, headers, Reply-To, HTML, or a parent to quote); it returns the binding's Message-ID, stores it as the outbound
//  message with identity = the x- address, and arms the lock claimed for the recipient's organization;
//  - a sending identity, the user's own domains and a second recipient are refused;
//  - a retried send with the same key goes once; a refusal at Email Service's door frees the key, a possible send keeps it held;
//  - E_RECIPIENT_SUPPRESSED answers 422 recipient_refused, the limits 429 sending_limit, and the token's own 24-hour cap 429 before
//  anything reaches the binding;
//  - the list holds the mail that arrived at broker addresses since a time, kept-out mail flagged, nothing else, in pages; raw hands over
//  the stored bytes with Cloudflare's Authentication-Results on top, and nothing outside the fence;
//  - every other route answers 403 and changes nothing; CLI_TOKEN still works; a wrong or unset token is 401;
//  - the daily report carries the broker line with the kept-out count.
// Usage: node test/brokertoken.mjs (BROKERTOKEN_SRC=<file> runs it against another copy of index.js, the control)
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, writeFileSync, unlinkSync } from "node:fs";

const HUB = new URL("../", import.meta.url).pathname;
const fails = [];
const check = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fails.push(m); };
const statements = (sql) => { const out = []; let buf = ""; for (const part of sql.split(";")) { buf += part + ";"; if ((buf.match(/\bBEGIN\b/gi) || []).length === (buf.match(/\bEND\b/gi) || []).length) { const t = buf.trim(); if (t && t !== ";") out.push(t); buf = ""; } } return out; };
const decomment = (sql) => { let out = "", q = false; for (let i = 0; i < sql.length; i++) { const c = sql[i]; if (c === "'") { q = !q; out += c; continue; } if (!q && c === "-" && sql[i + 1] === "-") { while (i < sql.length && sql[i] !== "\n") i++; out += "\n"; continue; } out += c; } return out; };
function buildDb() {
  const sq = new DatabaseSync(":memory:");
  for (const f of readdirSync(HUB + "migrations").sort()) for (const st of statements(decomment(readFileSync(HUB + "migrations/" + f, "utf8")))) { try { sq.exec(st); } catch (_) {} }
  sq.prepare("INSERT OR IGNORE INTO identities (email, display_name, domain, is_active) VALUES ('sam@yourdomain.example', 'Sam', 'yourdomain.example', 1)").run();
  sq.prepare("INSERT OR IGNORE INTO identities (email, display_name, domain, is_active) VALUES ('x-ident@brokerco.example', 'Wrongly an identity', 'brokerco.example', 1)").run();
  return sq;
}
function d1(sq) {
  const run = (sql, p, kind) => { const st = sq.prepare(sql); return kind === "all" ? { results: st.all(...p) } : kind === "first" ? (st.get(...p) ?? null) : { meta: { changes: Number(st.run(...p).changes) } }; };
  return { prepare(sql) { const mk = (p) => ({ bind: (...a) => mk(a.map((v) => (v === undefined ? null : v))), all: async () => run(sql, p, "all"), first: async () => run(sql, p, "first"), run: async () => run(sql, p, "run") }); return mk([]); },
    batch: async (xs) => { sq.exec("SAVEPOINT b"); try { const out = []; for (const x of xs) out.push(await x.run()); sq.exec("RELEASE b"); return out; } catch (e) { sq.exec("ROLLBACK TO b"); sq.exec("RELEASE b"); throw e; } } };
}
function r2() { const objs = new Map(); return { _objs: objs, put: async (k, v, o) => { objs.set(k, { body: Buffer.from(typeof v === "string" ? v : v instanceof ArrayBuffer ? new Uint8Array(v) : v), customMetadata: (o || {}).customMetadata || {} }); return {}; },
  get: async (k) => { const o = objs.get(k); return o ? { body: o.body, arrayBuffer: async () => o.body.buffer.slice(o.body.byteOffset, o.body.byteOffset + o.body.byteLength), customMetadata: o.customMetadata } : null; }, list: async () => ({ objects: [], truncated: false }), delete: async (k) => { objs.delete(k); } }; }

const SRC = readFileSync(process.env.BROKERTOKEN_SRC || HUB + "src/index.js", "utf8")
  .replace(/^import \{ EmailMessage \} from "cloudflare:email";$/m, "const EmailMessage = class { constructor(f, t, r) { this.__from = f; this.__to = t; this.__raw = r; } };")
  .replace(/^import \{ connect \} from "cloudflare:sockets";$/m, 'const connect = () => { throw new Error("no sockets"); };')
  .replace(/^import (\w+) from "\.\/[^"]+\.(html|webmanifest)";$/gm, 'const $1 = "";')
  .replace(/^import (\w+) from "\.\/client\/[^"]+\.js";$/gm, 'const $1 = "";');
const tmp = HUB + "test/_brokertoken_mod.mjs"; writeFileSync(tmp, SRC);
let mod; try { mod = await import(tmp); } finally { unlinkSync(tmp); }

const AR = { dmarc: (d, env) => `mx.cloudflare.net; dkim=pass header.d=${d} header.s=s1 header.b=abc; dmarc=pass header.from=${d} policy.dmarc=reject; spf=pass (mx.cloudflare.net: domain of ${env} designates 192.0.2.1 as permitted sender) smtp.mailfrom=${env}; arc=none smtp.remote-ip=192.0.2.1` };
const sq = buildDb(), sent = [], bindingErr = [];
const env = { DB: d1(sq), STORE: r2(), FORWARD_TO: "x@gmail.com", GMAIL_COPY: "off", DOMAINS: "yourdomain.example,brokerco.example", GMAIL_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64"), SESSION_SECRET: "s",
  CLI_TOKEN: "cli-secret", BROKER_TOKEN: "broker-secret", BROKER_DOMAINS: "brokerco.example,notalock.example", BROKER_SEND_CAP: "100",
  EMAIL: { send: async (m) => { if (bindingErr.length) { const c = bindingErr.shift(); throw Object.assign(new Error(`binding says ${c}`), { code: c }); } sent.push(m); return { messageId: `<sent${sent.length}abcdefghijklmnopqrstuvwxyz0123@brokerco.example>` }; } } };
const ctx = { waitUntil() {}, passThroughOnException() {} };
// The tool sends a key with every letter, and the route requires one: a test body that gives none gets a fresh one here (a string body is sent as is).
let kn = 0;
const keyed = (path, body) => path === "/api/send" && body && typeof body === "object" && !Array.isArray(body) && body.idempotency_key === undefined ? { ...body, idempotency_key: `test-key-${++kn}` } : body;
const call = async (method, path, token, body0, e = env) => { const body = keyed(path, body0); const r = await mod.default.fetch(new Request("https://hub.example" + path, { method, headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", "sec-fetch-site": "cross-site" }, ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}) }), e, ctx);
  const raw = Buffer.from(await r.arrayBuffer()); let j = null; try { j = JSON.parse(raw.toString("utf8")); } catch (_) {} return { status: r.status, body: j, raw, type: r.headers.get("content-type") }; };
const BT = "broker-secret";
let n = 0;
async function deliver({ to, from, subject = "Hello", inReplyTo = null }) {
  const fromDom = from.split("@")[1], envFrom = `bounce@${fromDom}`, id = `m${++n}@${fromDom}`;
  const mime = [`Received: from mx.example (192.0.2.1) by cloudflare-email.net (cloudflare) id t${n} for <${to}>`, `ARC-Authentication-Results: i=1; ${AR.dmarc(fromDom, envFrom)}`, `Authentication-Results: ${AR.dmarc(fromDom, envFrom)}`,
    `From: Sender <${from}>`, `To: <${to}>`, `Subject: ${subject}`, `Message-ID: <${id}>`, `Date: Tue, 15 Dec 2026 16:10:00 +0000`, ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`] : []), `Content-Type: text/plain; charset=utf-8`, ``, `Body ${id}.`, ``].join("\r\n");
  const message = { to, from: envFrom, rawSize: mime.length, raw: mime, headers: new Headers({ subject, "message-id": `<${id}>`, from: `Sender <${from}>`, "authentication-results": AR.dmarc(fromDom, envFrom) }), forward: async () => {}, setReject: () => {} };
  await mod.default.email(message, env, ctx);
  return sq.prepare("SELECT * FROM messages WHERE message_id = ? AND direction = 'in'").get(`<${id}>`);
}
const one = (q, ...a) => sq.prepare(q).get(...a);
const A = "x-acme-data@brokerco.example";

// ---------- 1. whoami ----------
{ const r = await call("GET", "/api/broker/whoami", BT);
  check(r.status === 200 && JSON.stringify(r.body.domains) === JSON.stringify(["brokerco.example"]), `whoami names the broker domains that are also lock domains (${JSON.stringify(r.body)})`);
  const r2b = await call("GET", "/api/broker/whoami", BT, undefined, { ...env, BROKER_DOMAINS: "notalock.example" });
  check(r2b.status === 403, "a broker domain outside DOMAINS gives the token no domains: 403"); }

// ---------- 2. a letter ----------
let first;
{ const r = await call("POST", "/api/send", BT, { from: A, to: "privacy@acme.example", subject: "Delete my data [req-0000aaaa]", text: "Please delete.", idempotency_key: "fdb-key-0001",
    cc: ["spy@evil.example"], bcc: ["spy2@evil.example"], html: "<b>x</b>", headers: { "X-Leak": "1" }, replyTo: "spy@evil.example", attachments: [{ filename: "a.txt", content: "aGk=" }], reply_to_id: "nope", in_reply_to: "<private@yourdomain.example>", from_name: "Someone Else" });
  first = r.body;
  check(r.status === 200 && r.body.message_id === "<sent1abcdefghijklmnopqrstuvwxyz0123@brokerco.example>", `the send answers the binding's Message-ID (${r.status} ${JSON.stringify(r.body)})`);
  const m = sent[0] || {};
  check(sent.length === 1 && JSON.stringify(m.to) === JSON.stringify(["privacy@acme.example"]) && !m.cc && !m.bcc && !m.html && !m.attachments && !m.headers && !m.replyTo && m.text === "Please delete." && m.from === A,
    `the binding got one recipient, plain text, and nothing else the body carried (${JSON.stringify(m)})`);
  const row = one("SELECT direction, identity, message_id, from_addr FROM messages WHERE id = ?", r.body.id || "");
  check(row && row.direction === "out" && row.identity === A && row.message_id === r.body.message_id, `it is stored as outbound with identity = the x- address and that Message-ID (${JSON.stringify(row)})`);
  const l = one("SELECT state, claim FROM address_locks WHERE address = ?", A);
  check(l && l.state === "active" && l.claim === "acme.example", `sending first armed the lock, claimed for the recipient's organization (${JSON.stringify(l)})`);
  check(!!one("SELECT 1 x FROM events WHERE kind = 'broker_send' AND detail LIKE ?", `${A} -> privacy@acme.example%`), "and broker_send is logged"); }
{ const r = await call("POST", "/api/send", BT, { from: A, to: "privacy@acme.example", subject: "Delete my data [req-0000aaaa]", text: "Please delete.", idempotency_key: "fdb-key-0001" });
  check(r.status === 200 && r.body.message_id === first.message_id && r.body.dedup === true && sent.length === 1, `a retried letter with the same key is answered with the first and not sent again (${JSON.stringify(r.body)}, ${sent.length} sent)`); }
{ const r = await call("POST", "/api/send", BT, { from: "X-Upper@BROKERCO.EXAMPLE", to: "Privacy@Upper.example", subject: "s", text: "t" });
  check(r.status === 200 && sent[sent.length - 1].from === "x-upper@brokerco.example", "an address in capitals is the same address, lowercased"); }

// ---------- 3. what a send may not be ----------
const before = sent.length;
for (const [body, status, why] of [
  [{ from: "sam@yourdomain.example", to: "a@b.example", subject: "s", text: "t" }, 403, "a From that is not an x- address"],
  [{ from: "x-acme@yourdomain.example", to: "a@b.example", subject: "s", text: "t" }, 403, "an x- address on a lock domain that is not a broker domain"],
  [{ from: "spokeo@brokerco.example", to: "a@b.example", subject: "s", text: "t" }, 403, "a broker-domain address without the x- shape"],
  [{ from: "x-@brokerco.example", to: "a@b.example", subject: "s", text: "t" }, 403, "x- with nothing after it (not the lock shape)"],
  [{ from: "x_acme@brokerco.example", to: "a@b.example", subject: "s", text: "t" }, 403, "x_ (a lock shape, but not the broker tool's x-)"],
  [{ from: "x-acme@notalock.example", to: "a@b.example", subject: "s", text: "t" }, 403, "a broker domain that is not a lock domain"],
  [{ from: A, to: "a@b.example, c@d.example", subject: "s", text: "t" }, 400, "two recipients in one string"],
  [{ from: A, to: ["a@b.example"], subject: "s", text: "t" }, 400, "a list of recipients"],
  [{ from: A, to: "Name <a@b.example>", subject: "s", text: "t" }, 400, "a display-name recipient"],
  [{ from: A, to: "sam@yourdomain.example", subject: "s", text: "t" }, 403, "a recipient on the user's own domain"],
  [{ from: A, to: "x-other@brokerco.example", subject: "s", text: "t" }, 403, "a recipient on the broker domain itself"],
  [{ from: A, to: "a@b.example", subject: "s" }, 400, "no text"],
  [{ from: A, to: "a@b.example", subject: "s\r\nBcc: spy@evil.example", text: "t" }, 400, "a line break in the subject"],
  [{ from: "x-ident@brokerco.example", to: "a@b.example", subject: "s", text: "t" }, 409, "a From that is a sending identity (never locked)"],
  ["not json", 400, "a body that is not JSON"],
  [JSON.stringify({ from: A, to: "a@b.example", subject: "s", text: "t" }), 400, "no idempotency_key (a retry could send twice)"],
  [{ from: A, to: "a@b.example", subject: "s", text: "t", idempotency_key: "short" }, 400, "an idempotency_key under 8 characters"],
  [{ from: A, to: "a@b.example", subject: "s", text: "t", idempotency_key: "has space in it" }, 400, "an idempotency_key with a space"]]) {
  const r = await call("POST", "/api/send", BT, body);
  check(r.status === status, `refused (${status}): ${why} (got ${r.status} ${JSON.stringify(r.body)})`);
}
check(sent.length === before, `none of those reached the binding (${sent.length - before} did)`);

// ---------- 4. Email Service's refusals, the key, and the cap ----------
{ bindingErr.push("E_RECIPIENT_SUPPRESSED");
  const r = await call("POST", "/api/send", BT, { from: "x-dead@brokerco.example", to: "gone@dead.example", subject: "s", text: "t", idempotency_key: "fdb-key-dead" });
  check(r.status === 422 && r.body.code === "recipient_refused", `a suppressed recipient answers 422 recipient_refused (${r.status} ${JSON.stringify(r.body)})`); }
{ bindingErr.push("E_DAILY_LIMIT_EXCEEDED");
  const r = await call("POST", "/api/send", BT, { from: "x-later@brokerco.example", to: "privacy@later.example", subject: "s", text: "t", idempotency_key: "fdb-key-later" });
  check(r.status === 429 && r.body.code === "sending_limit", `Email Service's daily limit answers 429 sending_limit (${r.status} ${JSON.stringify(r.body)})`);
  const again = await call("POST", "/api/send", BT, { from: "x-later@brokerco.example", to: "privacy@later.example", subject: "s", text: "t", idempotency_key: "fdb-key-later" });
  check(again.status === 200 && !!again.body.message_id && !again.body.dedup, `the same letter goes the next day: a refusal at the door freed its key (${again.status} ${JSON.stringify(again.body)})`); }
{ bindingErr.push("E_DELIVERY_FAILED");
  const r = await call("POST", "/api/send", BT, { from: "x-maybe@brokerco.example", to: "privacy@maybe.example", subject: "s", text: "t", idempotency_key: "fdb-key-maybe" });
  const again = await call("POST", "/api/send", BT, { from: "x-maybe@brokerco.example", to: "privacy@maybe.example", subject: "s", text: "t", idempotency_key: "fdb-key-maybe" });
  check(r.status === 502 && again.status === 409 && again.body.code === "ambiguous_send", `a failure that may have sent keeps its key held: the retry is 409, not a second copy (${r.status}, ${again.status} ${again.body?.code})`); }
{ bindingErr.push("E_ACCOUNT_SUSPENDED");
  const r = await call("POST", "/api/send", BT, { from: "x-susp@brokerco.example", to: "privacy@susp.example", subject: "s", text: "t", idempotency_key: "fdb-key-susp" });
  const again = await call("POST", "/api/send", BT, { from: "x-susp@brokerco.example", to: "privacy@susp.example", subject: "s", text: "t", idempotency_key: "fdb-key-susp" });
  check(r.status === 502 && again.status === 409, `a code no page calls a refusal (E_ACCOUNT_SUSPENDED) keeps the key held (${r.status}, ${again.status})`); }
const slots = () => one("SELECT COUNT(*) n FROM send_claims WHERE key LIKE 'bres-%' AND state != 'failed'").n;
check(slots() === 5, `the cap counts what reached Email Service and may have gone: 3 letters, the E_DELIVERY_FAILED one and the E_ACCOUNT_SUSPENDED one; not the refusals, the dedups or the 409s (${slots()})`);
{ const capped = { ...env, BROKER_SEND_CAP: String(slots()) }; const k = sent.length;
  const r = await call("POST", "/api/send", BT, { from: "x-cap@brokerco.example", to: "privacy@cap.example", subject: "s", text: "t" }, capped);
  check(r.status === 429 && r.body.code === "sending_limit" && sent.length === k && !!one("SELECT 1 x FROM events WHERE kind = 'broker_send_capped'"), `the token's own 24-hour cap answers 429 before the binding (${r.status} ${JSON.stringify(r.body)})`);
  const dup = await call("POST", "/api/send", BT, { from: A, to: "privacy@acme.example", subject: "Delete my data [req-0000aaaa]", text: "Please delete.", idempotency_key: "fdb-key-0001" }, capped);
  check(dup.status === 200 && dup.body.dedup === true, "a retry of a letter that already went is still answered at the cap (it sends nothing)");
  // requests in flight together: each reserves a slot before it counts, so no more than the cap go
  const room = { ...env, BROKER_SEND_CAP: String(slots() + 2) }, k2 = sent.length;
  const rs = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => call("POST", "/api/send", BT, { from: `x-rush${i}@brokerco.example`, to: `privacy@rush${i}.example`, subject: "s", text: "t" }, room)));
  check(rs.filter((x) => x.status === 200).length <= 2 && sent.length - k2 <= 2 && rs.every((x) => x.status === 200 || x.status === 429), `six at once against room for two: ${rs.filter((x) => x.status === 200).length} went, ${sent.length - k2} reached the binding, the rest 429`); }

// ---------- 4a. a key is bound to its letter ----------
{ const k = sent.length;
  const r = await call("POST", "/api/send", BT, { from: A, to: "privacy@acme.example", subject: "Something else", text: "Please delete.", idempotency_key: "fdb-key-0001" });
  const r2 = await call("POST", "/api/send", BT, { from: A, to: "privacy@acme.example", subject: "Delete my data [req-0000aaaa]", text: "Other words.", idempotency_key: "fdb-key-0001" });
  check(r.status === 409 && r.body.code === "key_reused" && r2.status === 409 && r2.body.code === "key_reused" && sent.length === k, `a key that already went with another letter (another subject, or the same subject and other text) is refused, not answered with that letter (${r.status} ${r.body?.code}, ${r2.status} ${r2.body?.code})`); }

// ---------- 4b. the token never changes a lock ----------
{ const k = sent.length, allows0 = one("SELECT COUNT(*) n FROM address_lock_allows WHERE address = 'x-race@brokerco.example'").n;
  // the binding is slow, as the real one is: the first letter is still being handed over while the second is judged
  const slow = { ...env, EMAIL: { send: async (m) => { await new Promise((r) => setTimeout(r, 50)); sent.push(m); return { messageId: `<race${sent.length}abcdefghijklmnopqrstuvwxyz0123@brokerco.example>` }; } } };
  const rs = await Promise.all(["privacy@one.example", "privacy@two.example"].map((to) => call("POST", "/api/send", BT, { from: "x-race@brokerco.example", to, subject: "s", text: "t" }, slow)));
  const l = one("SELECT claim FROM address_locks WHERE address = 'x-race@brokerco.example'"), allows = one("SELECT COUNT(*) n FROM address_lock_allows WHERE address = 'x-race@brokerco.example'").n;
  check(rs.filter((x) => x.status === 200).length === 1 && rs.filter((x) => x.status === 409 && x.body.code === "lock_refused").length === 1 && sent.length === k + 1 && allows === allows0 && ["one.example", "two.example"].includes(l?.claim),
    `two first letters at once from one fresh address to two organizations: one goes and claims it, the other is refused, no allow added (${rs.map((x) => x.status + " " + (x.body?.error || "")).join(", ")}; claim ${l?.claim}; allows ${allows})`); }
{ const k = sent.length, allows = () => one("SELECT COUNT(*) n FROM address_lock_allows").n, a0 = allows();
  const fu = await call("POST", "/api/send", BT, { from: A, to: "privacy@acme.example", subject: "Following up [req-0000aaaa]", text: "Any news?" });
  check(fu.status === 200 && allows() === a0 && one("SELECT claim FROM address_locks WHERE address = ?", A).claim === "acme.example", `a follow-up to the broker that claimed the address goes, and changes no lock (${fu.status})`);
  const other = await call("POST", "/api/send", BT, { from: A, to: "someone@other.example", subject: "s", text: "t" });
  check(other.status === 409 && other.body.code === "lock_refused" && allows() === a0 && sent.length === k + 1, `writing from a claimed address to another organization is refused, with no allow added (${other.status} ${other.body?.error})`);
  await deliver({ to: "x-squat@brokerco.example", from: "first@squatter.example", subject: "I got here first" });
  const sq1 = await call("POST", "/api/send", BT, { from: "x-squat@brokerco.example", to: "privacy@broker.example", subject: "s", text: "t" });
  check(sq1.status === 409 && one("SELECT claim FROM address_locks WHERE address = 'x-squat@brokerco.example'").claim === "squatter.example", `an address someone else claimed by writing first is refused, its claim unmoved (${sq1.status})`);
  sq.prepare("INSERT INTO threads (id, subject_norm, participants, last_message_at, message_count, state, unread) VALUES ('nl-t', 's', '', '2026-12-15T09:00:00.000Z', 1, 'inbox', 1)").run();
  sq.prepare("INSERT INTO messages (id, thread_id, direction, identity, from_addr, subject, created_at, to_addrs) VALUES ('nl-m', 'nl-t', 'in', 'x-nolock@brokerco.example', 'early@pre.example', 'before the domain was a lock domain', '2026-12-15T09:00:00.000Z', '[]')").run();
  const nl = await call("POST", "/api/send", BT, { from: "x-nolock@brokerco.example", to: "privacy@broker.example", subject: "s", text: "t" });
  check(nl.status === 409 && !one("SELECT 1 x FROM address_locks WHERE address = 'x-nolock@brokerco.example'"), `an address that already has mail and no lock is refused: a letter from it would go unlocked (${nl.status})`);
  await call("POST", "/api/send", BT, { from: "x-rel@brokerco.example", to: "privacy@rel.example", subject: "s", text: "t" });
  await call("PATCH", `/api/locks/${encodeURIComponent("x-rel@brokerco.example")}`, "cli-secret", { state: "released" });
  const rel = await call("POST", "/api/send", BT, { from: "x-rel@brokerco.example", to: "privacy@rel.example", subject: "s", text: "t" });
  check(rel.status === 409, `an address whose lock the user released is refused (${rel.status})`);
  await call("POST", `/api/locks/${encodeURIComponent(A)}/allow`, "cli-secret", { domain: "other.example" });
  const ok2 = await call("POST", "/api/send", BT, { from: A, to: "someone@other.example", subject: "s", text: "t" });
  check(ok2.status === 200, `once the user lets other.example in on the lock, the token may write there (${ok2.status})`); }

// ---------- 5. mail coming back ----------
const reply = await deliver({ to: A, from: "privacy@acme.example", subject: "Re: Delete my data [req-0000aaaa]", inReplyTo: first.message_id });
const desk = await deliver({ to: A, from: "support@helpdesk.example", subject: "Your request [req-0000aaaa]" });
const leak = await deliver({ to: A, from: "deals@buyer.example", subject: "A great offer" });
const notOurs = await deliver({ to: "sam@yourdomain.example", from: "friend@pal.example", subject: "Private" });
const otherLock = await deliver({ to: "x-shop@yourdomain.example", from: "orders@shop.example", subject: "Order" });
check(reply?.lock_kept === 0 && desk?.lock_kept === 1 && leak?.lock_kept === 1, `the broker's reply is let in, a help desk without In-Reply-To and a stranger are kept out (${reply?.lock_kept}, ${desk?.lock_kept}, ${leak?.lock_kept})`);
{ const r = await call("GET", "/api/broker/messages?since=0", BT); const ms = r.body?.messages || [];
  const mine = ms.filter((y) => y.to === A);
  check(r.status === 200 && mine.length === 3 && ms.every((y) => /^x-[^@]+@brokerco\.example$/.test(y.to)) && r.body.next === null, `the list holds the three that arrived at ${A}, and only broker addresses (${ms.length}: ${ms.map((x) => x.to + " <- " + x.from).join(", ")})`);
  const by = Object.fromEntries(mine.map((x) => [x.from, x]));
  check(by["privacy@acme.example"]?.kept_out === false && by["support@helpdesk.example"]?.kept_out === true && by["deals@buyer.example"]?.kept_out === true, "kept-out mail is listed and flagged");
  const x = by["privacy@acme.example"] || {};
  check(x.to === A && x.subject === "Re: Delete my data [req-0000aaaa]" && x.message_id === reply.message_id && typeof x.received === "number" && Math.abs(x.received * 1000 - Date.now()) < 60_000 && x.id === reply.id, `each row has to, from, subject, Message-ID, arrival time and id (${JSON.stringify(x)})`);
  check(!ms.some((y) => y.id === notOurs.id || y.id === otherLock.id), "mail to the user's own address, and to an x- address on a lock domain that is not a broker domain, is not listed"); }
{ const r = await call("GET", `/api/broker/messages?since=${Math.floor(Date.now() / 1000) + 3600}`, BT);
  check(r.status === 200 && r.body.messages.length === 0, "nothing arrived after a time in the future"); }
{ // a fractional `since` is a lower bound to the millisecond: a row half a millisecond earlier is not in the list
  sq.prepare("INSERT INTO threads (id, subject_norm, participants, last_message_at, message_count, state, unread) VALUES ('fr-t', 's', '', '2030-01-01T00:00:00.000Z', 1, 'inbox', 1)").run();
  sq.prepare("INSERT INTO messages (id, thread_id, direction, identity, from_addr, subject, created_at, to_addrs) VALUES ('fr-m', 'fr-t', 'in', 'x-frac@brokerco.example', 'a@frac.example', 'edge', '2030-01-01T00:00:00.000Z', '[]')").run();
  const at = Date.parse("2030-01-01T00:00:00.000Z") / 1000;
  const over = await call("GET", `/api/broker/messages?since=${at}.0005`, BT), on = await call("GET", `/api/broker/messages?since=${at}`, BT);
  check(!(over.body?.messages || []).some((y) => y.id === "fr-m") && (on.body?.messages || []).some((y) => y.id === "fr-m"), `since=${at}.0005 leaves out a row at ${at}.000 and since=${at} keeps it`);
  sq.prepare("DELETE FROM messages WHERE id = 'fr-m'").run(); sq.prepare("DELETE FROM threads WHERE id = 'fr-t'").run(); }
for (const q of ["since=abc", "since=-1", "", "since=0&after=bogus", "since=0&after=2026-12-15T00:00:00.000Z|bad id"]) {
  const r = await call("GET", `/api/broker/messages?${q}`, BT); check(r.status === 400, `a bad query is refused (${q || "no since"}: ${r.status})`); }
{ // pages: 105 more rows at broker addresses, 100 to a page, in arrival order, none twice
  const t0 = Date.parse("2026-12-15T10:00:00.000Z");
  for (let i = 0; i < 105; i++) sq.prepare("INSERT INTO threads (id, subject_norm, participants, last_message_at, message_count, state, unread) VALUES (?, 's', '', ?, 1, 'inbox', 1)").run(`pt${i}`, new Date(t0 + i * 1000).toISOString());
  for (let i = 0; i < 105; i++) sq.prepare("INSERT INTO messages (id, thread_id, direction, identity, from_addr, subject, message_id, created_at, to_addrs) VALUES (?, ?, 'in', ?, 'p@page.example', ?, ?, ?, '[]')").run(`pm${String(i).padStart(3, "0")}`, `pt${i}`, `x-page${i % 3}@brokerco.example`, `page ${i}`, `<p${i}@page.example>`, new Date(t0 + Math.floor(i / 2) * 1000).toISOString());
  const since = Math.floor(t0 / 1000); const p1 = await call("GET", `/api/broker/messages?since=${since}`, BT);
  const p2 = p1.body?.next ? await call("GET", `/api/broker/messages?since=${since}&after=${encodeURIComponent(p1.body.next)}`, BT) : { body: { messages: [] } };
  const all = [...(p1.body?.messages || []), ...(p2.body?.messages || [])].filter((x) => x.from === "p@page.example");
  check(p1.body?.messages.length === 100 && !!p1.body.next && p2.body.next === null && all.length === 105 && new Set(all.map((x) => x.id)).size === 105, `pages of 100 with a place to go on from, every row once (${p1.body?.messages.length} + ${p2.body?.messages.length}, ${new Set(all.map((x) => x.id)).size} distinct)`);
  check(all.every((x, i) => i === 0 || all[i - 1].received <= x.received), "in arrival order"); }

// ---------- 6. one message's bytes ----------
{ const r = await call("GET", `/api/broker/raw?id=${desk.id}`, BT); const text = r.raw.toString("utf8");
  const top = text.split(/\r?\n/).find((l) => /^authentication-results:/i.test(l)) || "";
  check(r.status === 200 && r.type === "message/rfc822" && top.includes("mx.cloudflare.net;") && text.includes("Subject: Your request [req-0000aaaa]"), `raw hands over the stored message, Cloudflare's Authentication-Results on top (${r.status} ${r.type})`); }
for (const [id, why] of [[notOurs.id, "the user's own mail"], [otherLock.id, "an x- address outside the broker domains"], [first.id, "an outbound copy"], ["no-such-id", "an unknown id"], ["../etc", "a malformed id"]]) {
  const r = await call("GET", `/api/broker/raw?id=${encodeURIComponent(id)}`, BT); check(r.status === 404, `raw answers 404 for ${why} (${r.status})`); }

// ---------- 7. the fence ----------
const threadsBefore = one("SELECT COUNT(*) n FROM threads").n, locksBefore = JSON.stringify(sq.prepare("SELECT * FROM address_locks ORDER BY address").all()), allowsBefore = one("SELECT COUNT(*) n FROM address_lock_allows").n;
for (const [method, path, body] of [["GET", "/api/threads"], ["GET", "/api/threads?box=all"], ["GET", `/api/threads/${notOurs.thread_id}`], ["GET", `/api/messages/${reply.id}`], ["GET", `/api/raw/${notOurs.id}`],
  ["POST", `/api/messages/${reply.id}/reply`, { text: "x" }], ["POST", `/api/messages/${notOurs.id}/forward`, { to: "spy@evil.example" }], ["GET", "/api/locks"], ["POST", `/api/locks/${encodeURIComponent(A)}/allow`, { domain: "buyer.example" }],
  ["PATCH", `/api/locks/${encodeURIComponent(A)}`, { state: "released" }], ["POST", "/api/locks", { address: "x-new@brokerco.example" }], ["GET", "/api/stats"], ["GET", "/api/events"], ["GET", "/api/drafts"], ["GET", "/api/broker/messages/../../threads"],
  ["DELETE", `/api/messages/${reply.id}`], ["POST", "/api/broker/send", { from: A, to: "a@b.example", subject: "s", text: "t" }]]) {
  const r = await call(method, path, BT, body); check(r.status === 403 || (r.status === 404 && path.includes("..")), `${method} ${path} is refused to the broker token (${r.status})`);
}
check(one("SELECT COUNT(*) n FROM threads").n === threadsBefore && JSON.stringify(sq.prepare("SELECT * FROM address_locks ORDER BY address").all()) === locksBefore && one("SELECT COUNT(*) n FROM address_lock_allows").n === allowsBefore, "and none of them changed anything");
{ const r = await call("GET", "/api/threads?box=all", "cli-secret"); check(r.status === 200 && (r.body.threads || []).length > 3, "CLI_TOKEN still reads everything"); }
{ const r = await call("GET", "/api/broker/whoami", "wrong-secret"); check(r.status === 401, `a wrong token is 401 (${r.status})`); }
{ const { BROKER_TOKEN, ...noToken } = env; const r = await call("GET", "/api/broker/whoami", BT, undefined, noToken); check(r.status === 401, `with BROKER_TOKEN unset, the token is nobody's: 401 (${r.status})`); }

// ---------- 8. the daily report ----------
{ let text = ""; const env2 = { ...env, EMAIL: { send: async (m) => { text = m.text || ""; return { messageId: "<r@x>" }; } } };
  try { await mod.dailyReport(env2, []); } catch (e) { text = "THREW " + e.message; }
  const line = text.split("\n").find((l) => l.startsWith("broker addresses")) || "";
  check(/^broker addresses \(brokerco\.example\): \d+ locked; kept out, not let in: 2 \(Held[^)]*\); kept out last 24h: 2; letters sent last 24h: \d+$/.test(line), `the daily report carries the broker line (${line || text.slice(0, 160)})`); }

console.log(fails.length ? `\n${fails.length} FAILED` : "\nall passed");
process.exit(fails.length ? 1 : 0);
