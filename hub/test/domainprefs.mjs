#!/usr/bin/env node
// Every domain of the hub, and a notification choice per domain, on the real Worker over the real migrations and SQLite:
// - /api/bootstrap and /api/me send DOMAINS as `domains`, so the app can list a domain with no address to send from (brokerco.example);
// - hub mail to an address at a domain set to Nothing (notifyByAccount["hub:<domain>"]) records no notification; mail at another domain
//  does; the address's own choice wins over its domain's, its domain's over the Domains entry's ("hub"), and "hub" now applies to
//  domain mail (the address was asked, and "hub" never matched it) but never to a Gmail account's mail.
// Usage: node test/domainprefs.mjs (DOMAINPREFS_SRC=<file> runs it against another copy of index.js, the control)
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
  return sq;
}
function d1(sq) {
  const run = (sql, p, kind) => { const st = sq.prepare(sql); return kind === "all" ? { results: st.all(...p) } : kind === "first" ? (st.get(...p) ?? null) : { meta: { changes: Number(st.run(...p).changes) } }; };
  return { prepare(sql) { const mk = (p) => ({ bind: (...a) => mk(a.map((v) => (v === undefined ? null : v))), all: async () => run(sql, p, "all"), first: async () => run(sql, p, "first"), run: async () => run(sql, p, "run") }); return mk([]); },
    batch: async (xs) => { sq.exec("SAVEPOINT b"); try { const out = []; for (const x of xs) out.push(await x.run()); sq.exec("RELEASE b"); return out; } catch (e) { sq.exec("ROLLBACK TO b"); sq.exec("RELEASE b"); throw e; } } };
}
function r2() { const objs = new Map(); return { _objs: objs, put: async (k, v, o) => { objs.set(k, { body: Buffer.from(typeof v === "string" ? v : v instanceof ArrayBuffer ? new Uint8Array(v) : v), customMetadata: (o || {}).customMetadata || {} }); return {}; },
  get: async (k) => { const o = objs.get(k); return o ? { body: o.body, arrayBuffer: async () => o.body.buffer.slice(o.body.byteOffset, o.body.byteOffset + o.body.byteLength), customMetadata: o.customMetadata } : null; }, list: async () => ({ objects: [], truncated: false }), delete: async (k) => { objs.delete(k); } }; }

const SRC = readFileSync(process.env.DOMAINPREFS_SRC || HUB + "src/index.js", "utf8")
  .replace(/^import \{ EmailMessage \} from "cloudflare:email";$/m, "const EmailMessage = class { constructor(f, t, r) { this.__from = f; this.__to = t; this.__raw = r; } };")
  .replace(/^import \{ connect \} from "cloudflare:sockets";$/m, 'const connect = () => { throw new Error("no sockets"); };')
  .replace(/^import (\w+) from "\.\/[^"]+\.(html|webmanifest)";$/gm, 'const $1 = "";')
  .replace(/^import (\w+) from "\.\/client\/[^"]+\.js";$/gm, 'const $1 = "";')
  + "\nexport { notifyPolicy as __notifyPolicy, shouldNotify as __shouldNotify };";
const tmp = HUB + "test/_domainprefs_mod.mjs"; writeFileSync(tmp, SRC);
let mod; try { mod = await import(tmp); } finally { unlinkSync(tmp); }


const AR = { dmarc: (d, env) => `mx.cloudflare.net; dkim=pass header.d=${d} header.s=s1 header.b=abc; dmarc=pass header.from=${d} policy.dmarc=reject; spf=pass (mx.cloudflare.net: domain of ${env} designates 192.0.2.1 as permitted sender) smtp.mailfrom=${env}; arc=none smtp.remote-ip=192.0.2.1` };
const sq = buildDb();
const env = { DB: d1(sq), STORE: r2(), FORWARD_TO: "x@gmail.com", GMAIL_COPY: "off", DOMAINS: "yourdomain.example,brokerco.example", GMAIL_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64"), SESSION_SECRET: "s",
  CLI_TOKEN: "cli-secret", EMAIL: { send: async () => ({ messageId: "<m@x>" }) } };
const pending = [];
const ctx = { waitUntil(p) { pending.push(p); }, passThroughOnException() {} };
const settle = async () => { while (pending.length) await Promise.allSettled(pending.splice(0)); };
const call = async (path) => { const r = await mod.default.fetch(new Request("https://hub.example" + path, { headers: { Authorization: "Bearer cli-secret", "sec-fetch-site": "cross-site" } }), env, ctx); await settle(); let j = null; try { j = await r.json(); } catch (_) {} return { status: r.status, body: j }; };
let n = 0;
async function deliver(to, from = "someone@sender.example") {
  const fromDom = from.split("@")[1], envFrom = `bounce@${fromDom}`, id = `p${++n}@${fromDom}`;
  const mime = [`Received: from mx.example (192.0.2.1) by cloudflare-email.net (cloudflare) id q${n} for <${to}>`, `ARC-Authentication-Results: i=1; ${AR.dmarc(fromDom, envFrom)}`, `Authentication-Results: ${AR.dmarc(fromDom, envFrom)}`,
    `From: Sender <${from}>`, `To: <${to}>`, `Subject: Hello ${n}`, `Message-ID: <${id}>`, `Date: Tue, 15 Dec 2026 16:10:00 +0000`, `Content-Type: text/plain; charset=utf-8`, ``, `Body ${id}.`, ``].join("\r\n");
  const message = { to, from: envFrom, rawSize: mime.length, raw: mime, headers: new Headers({ subject: `Hello ${n}`, "message-id": `<${id}>`, from: `Sender <${from}>`, "authentication-results": AR.dmarc(fromDom, envFrom) }), forward: async () => {}, setReject: () => {} };
  const before = sq.prepare("SELECT COUNT(*) n FROM notify_feed").get().n;
  await mod.default.email(message, env, ctx); await settle();
  const row = sq.prepare("SELECT id FROM messages WHERE message_id = ? AND direction = 'in'").get(`<${id}>`);
  return { stored: !!row, pushed: sq.prepare("SELECT COUNT(*) n FROM notify_feed").get().n - before };
}
const setNotify = (by) => { sq.prepare("DELETE FROM prefs WHERE key = 'notifyByAccount'").run(); if (by) sq.prepare("INSERT INTO prefs (key, value, updated_at) VALUES ('notifyByAccount', ?, '2026-12-15T00:00:00.000Z')").run(JSON.stringify(by)); };

// ---------- 1. the app is told every domain ----------
{ const b = await call("/api/bootstrap"), m = await call("/api/me");
  check(JSON.stringify(b.body?.me?.domains) === '["brokerco.example","yourdomain.example"]', `/api/bootstrap sends the hub's domains, brokerco.example included (${JSON.stringify(b.body?.me?.domains)})`);
  check(JSON.stringify(m.body?.domains) === '["brokerco.example","yourdomain.example"]', `/api/me does too (${JSON.stringify(m.body?.domains)})`); }

// ---------- 2. a notification choice per domain ----------
{ setNotify(null);
  const a = await deliver("x-acme@brokerco.example"), b = await deliver("sam@yourdomain.example");
  check(a.stored && a.pushed === 1 && b.stored && b.pushed === 1, `with no choice made, mail at both domains notifies (${a.pushed}, ${b.pushed})`);
  setNotify({ "hub:brokerco.example": "none" });
  const c = await deliver("x-beta@brokerco.example"), d = await deliver("sam@yourdomain.example");
  check(c.stored && c.pushed === 0, `brokerco.example set to Nothing: its mail arrives and records no notification (${c.pushed})`);
  check(d.stored && d.pushed === 1, `and mail at yourdomain.example still notifies (${d.pushed})`);
  setNotify({ "hub:brokerco.example": "none", "x-gamma@brokerco.example": "all" });
  const e = await deliver("x-gamma@brokerco.example");
  check(e.pushed === 1, `an address's own choice wins over its domain's (${e.pushed})`);
  setNotify({ hub: "none", "hub:yourdomain.example": "all" });
  const f = await deliver("x-delta@brokerco.example"), g = await deliver("sam@yourdomain.example");
  check(f.pushed === 0 && g.pushed === 1, `the Domains entry's choice now applies to domain mail, and a domain's own choice wins over it (${f.pushed}, ${g.pushed})`);
  setNotify(null); }

// ---------- 3. the policy itself: "hub" and "hub:<domain>" are for hub mail only ----------
{ setNotify({ hub: "none", "hub:gmail.com": "none" });
  const pol = await mod.__notifyPolicy(env), args = { category: "personal", rule: null, fromAddr: "a@b.example", senderStatus: "accepted" };
  check(mod.__shouldNotify(pol, { ...args, account: "me@gmail.com" }) === true, "a Gmail account's mail is not ruled by the Domains entry's or a hub:<domain> choice");
  check(mod.__shouldNotify(pol, { ...args, account: "x@brokerco.example", hub: true }) === false, "hub mail is");
  setNotify(null); }

console.log(fails.length ? `${fails.length} FAILED` : "all passed"); process.exit(fails.length ? 1 : 0);
