#!/usr/bin/env node
// A muted conversation is not announced. The app mutes a conversation by archiving its new mail at the next
// sync (applyMuted), as Gmail's mute sends replies "directly to your archive"; every device was still notified of that mail, the hub's
// push paths never reading the mute list. The real Worker's email() handler and Gmail poll, real migrations on real SQLite, a fake Gmail:
//  - mail to an own domain in a muted conversation arrives and records no notification; mail in another conversation still does;
//  - a Gmail mail in a muted conversation is not announced; one in another conversation is;
//  - unmuted, the conversation's next mail is announced again.
// The work mailbox (IMAP) applies the same list in its own push loop; it is not driven here (it needs an IMAP server).
// Usage: node test/mutepush.mjs (exit 1 on any failed check)
// CONTROL: MUTEPUSH_SRC=<an index.js from before the change> node test/mutepush.mjs must fail the muted checks.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, writeFileSync, unlinkSync } from "node:fs";
import { execSync } from "node:child_process";

const HUB = new URL("../", import.meta.url).pathname;
const fails = [];
const check = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fails.push(m); };
const sq = new DatabaseSync(":memory:");
for (const f of readdirSync(HUB + "migrations").sort()) {
  const sql = readFileSync(HUB + "migrations/" + f, "utf8").split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
  for (const stmt of sql.split(/;\s*$/m)) { try { if (stmt.trim()) sq.exec(stmt); } catch (_) {} }
}
const tick = () => new Promise((r) => setImmediate(r));
const db = {
  prepare(sql) { const mk = (p) => ({ _sql: sql, _p: p, bind: (...a) => mk(a), all: async () => { await tick(); return { results: sq.prepare(sql).all(...p) }; }, first: async () => { await tick(); return sq.prepare(sql).get(...p) ?? null; }, run: async () => { await tick(); return { meta: { changes: Number(sq.prepare(sql).run(...p).changes) } }; } }); return mk([]); },
  batch: async (xs) => { await tick(); sq.exec("SAVEPOINT b"); try { const out = xs.map((x) => ({ meta: { changes: Number(sq.prepare(x._sql).run(...x._p).changes) } })); sq.exec("RELEASE b"); return out; } catch (e) { sq.exec("ROLLBACK TO b"); sq.exec("RELEASE b"); throw e; } },
};
const INDEX = process.env.MUTEPUSH_SRC ? readFileSync(process.env.MUTEPUSH_SRC, "utf8") : readFileSync(HUB + "src/index.js", "utf8");
const SRC = INDEX
  .replace(/^import \{ EmailMessage \} from "cloudflare:email";$/m, "const EmailMessage = class {};")
  .replace(/^import \{ connect \} from "cloudflare:sockets";$/m, 'const connect = () => { throw new Error("no sockets"); };')
  .replace(/^import (\w+) from "\.\/[^"]+\.(html|webmanifest)";$/gm, 'const $1 = "";')
  .replace(/^import (\w+) from "\.\/client\/[^"]+\.js";$/gm, 'const $1 = "";');
const tmp = `${HUB}src/_mutepush_test.mjs`; writeFileSync(tmp, SRC);
const mod = await import(tmp).finally(() => unlinkSync(tmp));

const NOW = Date.now(); let seq = 0; const gid = () => Math.floor(NOW).toString(16) + (++seq).toString(16).padStart(5, "0");
const E = "sam.owner@gmail.com";
class Gmail {
  constructor() { this.msgs = new Map(); this.hist = []; this.hid = 5000; this.modified = []; this.refuseModify = false; }
  rec(r) { this.hid += 3; this.hist.push({ id: String(this.hid), ...r }); return this.hid; }
  put(labels, { from, subject, threadId: th }) {
    const id = gid(), threadId = th || "t" + id;
    this.msgs.set(id, { id, threadId, labelIds: labels, internalDate: String(NOW), snippet: "", subject, from });
    this.msgs.get(id).hid = this.rec({ messagesAdded: [{ message: { id, threadId, labelIds: labels } }] });
    return { id, threadId };
  }
  resource(m) { return { id: m.id, threadId: m.threadId, labelIds: m.labelIds, internalDate: m.internalDate, snippet: m.snippet, historyId: String(m.hid), sizeEstimate: 100, payload: { mimeType: "text/plain", headers: [{ name: "From", value: m.from }, { name: "Subject", value: m.subject }, { name: "To", value: E }] } }; }
  async fetch(url, o = {}) {
    const u = String(url), json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    if (u === "https://oauth2.googleapis.com/token") return json({ access_token: "at", expires_in: 3600 });
    if (u === "https://gmail.googleapis.com/batch/gmail/v1") {
      const ids = [...String(o.body).matchAll(/GET \/gmail\/v1\/users\/me\/messages\/([^?\s]+)\?/g)].map((x) => x[1]), B = "batch_resp_x";
      const body = ids.map((id, k) => { const m = this.msgs.get(id); return `--${B}\r\nContent-Type: application/http\r\nContent-ID: <response-i${k}>\r\n\r\n` + (m ? `HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(this.resource(m))}\r\n` : `HTTP/1.1 404 Not Found\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{"error":{"code":404}}\r\n`); }).join("") + `--${B}--`;
      return new Response(body, { status: 200, headers: { "content-type": `multipart/mixed; boundary=${B}` } });
    }
    const base = "https://gmail.googleapis.com/gmail/v1/users/me/";
    if (!u.startsWith(base)) return json({ error: "unmocked " + u }, 404);
    const path = u.slice(base.length), q = new URL(u).searchParams;
    if (path.startsWith("profile")) return json({ historyId: String(this.hid), emailAddress: E });
    if (path.startsWith("history?")) {
      let recs = this.hist.filter((h) => Number(h.id) > Number(q.get("startHistoryId")));
      if (q.get("labelId") === "INBOX") recs = recs.filter((h) => (h.messagesAdded || []).some((x) => (x.message.labelIds || []).includes("INBOX")));
      return json({ history: recs, historyId: String(this.hid) });
    }
    if (path.startsWith("messages?")) return json({ messages: [...this.msgs.values()].map((m) => ({ id: m.id, threadId: m.threadId })) });
    let x;
    if ((x = path.match(/^messages\/([^/?]+)\/modify$/)) && o.method === "POST") {
      if (this.refuseModify) return json({ error: { code: 500, message: "backend error" } }, 500);
      const m = this.msgs.get(x[1]), b = JSON.parse(o.body || "{}"); this.modified.push({ id: x[1], ...b });
      if (m) { m.labelIds = [...new Set([...m.labelIds.filter((l) => !(b.removeLabelIds || []).includes(l)), ...(b.addLabelIds || [])])]; this.rec({ labelsAdded: [{ message: { id: m.id, threadId: m.threadId, labelIds: m.labelIds }, labelIds: b.addLabelIds || [] }] }); }
      return json(m ? { id: m.id, labelIds: m.labelIds } : { error: { code: 404 } }, m ? 200 : 404);
    }
    if ((x = path.match(/^messages\/([^/?]+)\?format=metadata/))) { const m = this.msgs.get(x[1]); return m ? json(this.resource(m)) : json({ error: { code: 404 } }, 404); }
    if ((x = path.match(/^messages\/([^/?]+)\?format=minimal$/))) { const m = this.msgs.get(x[1]); return m ? json({ id: m.id, labelIds: m.labelIds }) : json({ error: { code: 404 } }, 404); }
    if ((x = path.match(/^messages\/([^/?]+)\?format=full$/))) { const m = this.msgs.get(x[1]); return m ? json(this.resource(m)) : json({ error: { code: 404 } }, 404); }
    if ((x = path.match(/^threads\/([^/?]+)\?format=minimal$/))) return json({ id: x[1], messages: [...this.msgs.values()].filter((m) => m.threadId === x[1]).map((m) => ({ id: m.id, labelIds: m.labelIds })) });
    return json({ error: "unmocked " + u }, 404);
  }
}
const g = new Gmail(), realFetch = globalThis.fetch;
const objs = new Map();
const STORE = { put: async (k, v, o) => { objs.set(k, { body: Buffer.from(typeof v === "string" ? v : new Uint8Array(v instanceof ArrayBuffer ? v : await new Response(v).arrayBuffer())), customMetadata: (o || {}).customMetadata || {} }); return {}; }, get: async (k) => { const o = objs.get(k); return o ? { body: new Response(o.body).body, arrayBuffer: async () => o.body, text: async () => o.body.toString(), customMetadata: o.customMetadata, httpMetadata: {} } : null; }, head: async (k) => (objs.has(k) ? { key: k } : null), delete: async () => {}, list: async () => ({ objects: [], truncated: false }) };
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 7)));
const AR = (d, env) => `mx.cloudflare.net; dkim=pass header.d=${d} header.s=s1 header.b=abc; dmarc=pass header.from=${d} policy.dmarc=reject; spf=pass (mx.cloudflare.net: domain of ${env} designates 192.0.2.1 as permitted sender) smtp.mailfrom=${env}; arc=none smtp.remote-ip=192.0.2.1`;
const env = { DB: db, STORE, GMAIL_TOKEN_KEY: KEY, GMAIL_CLIENT_ID: "cid", GMAIL_CLIENT_SECRET: "cs", FORWARD_TO: "me@gmail.com", GMAIL_COPY: "off", DOMAINS: "hub.example", CLI_TOKEN: "t", SESSION_SECRET: "s", EMAIL: { send: async () => ({ messageId: "<m@x>" }) } };
sq.prepare("INSERT OR IGNORE INTO identities (email, display_name, domain, is_active) VALUES ('sam@hub.example', 'Sam', 'hub.example', 1)").run();
const sealed = await mod.sealToken(env, "refresh-token", E);
sq.prepare("INSERT INTO gmail_accounts (email, refresh_token_enc, refresh_iv, scope, status, created_at, label) VALUES (?, ?, ?, 's', 'active', '2026-10-07', 'Mine')").run(E, sealed.enc, sealed.iv);
globalThis.fetch = (u, o) => { const s = String(typeof u === "string" ? u : u.url); if (/gmail\.googleapis\.com|oauth2\.googleapis\.com/.test(s)) return g.fetch(s, o); return Promise.resolve(new Response("{}", { status: 200 })); };
const feedN = () => sq.prepare("SELECT COUNT(*) n FROM notify_feed WHERE kind != 'dismiss'").get().n;
const mute = (keys) => { sq.prepare("DELETE FROM prefs WHERE key = 'muted'").run(); sq.prepare("INSERT INTO prefs (key, value, updated_at) VALUES ('muted', ?, '2026-12-28T00:00:00.000Z')").run(JSON.stringify(keys)); };
const pending = [];
const ctx = { waitUntil(p) { pending.push(p); }, passThroughOnException() {} };
const settle = async () => { for (let i = 0; i < 5 && pending.length; i++) await Promise.allSettled(pending.splice(0)); };
let n = 0;
async function deliver({ subject, reply = null }) {
  const to = "sam@hub.example", from = "pat@friend.example", envFrom = "bounce@friend.example", id = `p${++n}@friend.example`;
  const mime = [`Received: from mx.example (192.0.2.1) by cloudflare-email.net (cloudflare) id q${n} for <${to}>`, `ARC-Authentication-Results: i=1; ${AR("friend.example", envFrom)}`, `Authentication-Results: ${AR("friend.example", envFrom)}`,
    `From: Pat <${from}>`, `To: <${to}>`, `Subject: ${subject}`, `Message-ID: <${id}>`, ...(reply ? [`In-Reply-To: <${reply}>`, `References: <${reply}>`] : []), `Date: Mon, 28 Dec 2026 16:10:00 +0000`, `Content-Type: text/plain; charset=utf-8`, ``, `Body ${id}.`, ``].join("\r\n");
  const message = { to, from: envFrom, rawSize: mime.length, raw: mime, headers: new Headers({ subject, "message-id": `<${id}>`, from: `Pat <${from}>`, "authentication-results": AR("friend.example", envFrom) }), forward: async () => {}, setReject: () => {} };
  const before = feedN();
  await mod.default.email(message, env, ctx); await settle();
  const row = sq.prepare("SELECT thread_id FROM messages WHERE message_id = ? AND direction = 'in'").get(`<${id}>`);
  return { id, thread: row?.thread_id || null, pushed: feedN() - before };
}
try {
  // ---------- 1. mail to an own domain ----------
  const a = await deliver({ subject: "Trip plans" });
  check(a.thread && a.pushed === 1, `a first mail is announced (${a.pushed})`);
  mute([`hub|${a.thread}`]);
  const b = await deliver({ subject: "Re: Trip plans", reply: a.id });
  check(b.thread === a.thread && b.pushed === 0, `muted, the conversation's next mail arrives in it and records no notification (same conversation ${b.thread === a.thread}, ${b.pushed} pushed)`);
  const c = await deliver({ subject: "Dinner Friday" });
  check(c.thread && c.thread !== a.thread && c.pushed === 1, `mail in another conversation is still announced (${c.pushed})`);
  mute([]);
  const d = await deliver({ subject: "Re: Trip plans", reply: b.id });
  check(d.thread === a.thread && d.pushed === 1, `unmuted, the conversation's next mail is announced again (${d.pushed})`);
  // ---------- 2. Gmail ----------
  const first = g.put(["INBOX", "UNREAD", "CATEGORY_PERSONAL"], { from: "Pat <pat@friend.example>", subject: "Concert tickets" });
  for (let i = 0; i < 20 && sq.prepare("SELECT mirror_state FROM gmail_accounts WHERE email = ?").get(E)?.mirror_state !== "ready"; i++) await mod.gmailMirrorOnce(env, E);
  const poll = async () => { await mod.gmailMirrorOnce(env, E).catch(() => {}); const r = await mod.gmailPollAccount(env, { email: E }, async () => sq.prepare("SELECT pattern, action, scope, category FROM sender_rules").all(), "all"); await settle(); return r; };
  await poll();
  let n0 = feedN();
  g.put(["INBOX", "UNREAD", "CATEGORY_PERSONAL"], { from: "Pat <pat@friend.example>", subject: "Re: Concert tickets", threadId: first.threadId });
  await poll();
  check(feedN() - n0 === 1, `Gmail: a mail in a conversation not muted is announced (${feedN() - n0})`);
  mute([`${E}|${first.threadId}`]); n0 = feedN();
  g.put(["INBOX", "UNREAD", "CATEGORY_PERSONAL"], { from: "Pat <pat@friend.example>", subject: "Re: Concert tickets", threadId: first.threadId });
  await poll();
  check(feedN() - n0 === 0, `Gmail: muted, its next mail is not announced (${feedN() - n0})`);
  n0 = feedN();
  g.put(["INBOX", "UNREAD", "CATEGORY_PERSONAL"], { from: "Lee <lee@friend.example>", subject: "Lunch?" });
  await poll();
  check(feedN() - n0 === 1, `Gmail: mail in another conversation is still announced (${feedN() - n0})`);
} finally { globalThis.fetch = realFetch; }
console.log(fails.length ? `\n${fails.length} FAILED` : "\nall passed");
process.exit(fails.length ? 1 : 0);
