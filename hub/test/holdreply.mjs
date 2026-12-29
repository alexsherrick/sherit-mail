#!/usr/bin/env node
// EXECUTION test: a scheduled reply is held back, and put in Drafts, when someone else writes first. On the real
// Worker over the real migrations, with the scheduler run as the cron runs it:
//  - hub: a reply scheduled with `hold`, then a message from the other person: nothing is sent; the action is done with "held"; a draft
//  (kind reply, the conversation's key, device "scheduled") holds the text as written and the file the message carried, its bytes
//  kept in the draft's files; the schedule list never shows the sealed content;
//  - hub, sent as before: the new message is an automatic reply (Auto-Submitted), or the user's own, or came before the reply was
//  scheduled, or the reply was scheduled without `hold`;
//  - Gmail: the same through threads.get (metadata): held for someone else's message, the file taken from the message's MIME; sent
//  for an automatic reply or a message of the account's own (SENT);
//  - a `hold` without the conversation, or for something that is not a reply, is refused.
// CONTROL: HOLDREPLY_SRC=<an index.js from before the change> fails the hold checks.
// Usage: node test/holdreply.mjs
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, writeFileSync, unlinkSync } from "node:fs";

const HUB = new URL("../", import.meta.url).pathname;
const fails = [];
const check = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fails.push(m); };
const statements = (sql) => { const out = []; let buf = ""; for (const part of sql.split(";")) { buf += part + ";"; if ((buf.match(/\bBEGIN\b/gi) || []).length === (buf.match(/\bEND\b/gi) || []).length) { const t = buf.trim(); if (t && t !== ";") out.push(t); buf = ""; } } return out; };
const decomment = (sql) => { let out = "", q = false; for (let i = 0; i < sql.length; i++) { const c = sql[i]; if (c === "'") { q = !q; out += c; continue; } if (!q && c === "-" && sql[i + 1] === "-") { while (i < sql.length && sql[i] !== "\n") i++; out += "\n"; continue; } out += c; } return out; };
const sq = new DatabaseSync(":memory:");
for (const f of readdirSync(HUB + "migrations").sort()) for (const st of statements(decomment(readFileSync(HUB + "migrations/" + f, "utf8")))) { try { sq.exec(st); } catch (_) {} }
const d1 = { prepare(sql) { const mk = (p) => ({ bind: (...a) => mk(a.map((v) => (v === undefined ? null : v))), all: async () => ({ results: sq.prepare(sql).all(...p) }), first: async () => sq.prepare(sql).get(...p) ?? null, run: async () => ({ meta: { changes: Number(sq.prepare(sql).run(...p).changes) } }) }); return mk([]); },
  batch: async (xs) => Promise.all(xs.map((x) => x.run())) };

// Whole objects, and a range of the first bytes as the hold's header read asks
const objs = new Map();
const STORE = {
  async get(key, o = {}) { const b = objs.get(key); if (!b) return null; const r = o.range ? b.slice(o.range.offset || 0, (o.range.offset || 0) + (o.range.length ?? b.length)) : b;
    return { body: r, size: b.length, text: async () => new TextDecoder().decode(r), arrayBuffer: async () => r.buffer.slice(r.byteOffset, r.byteOffset + r.byteLength), httpMetadata: {}, writeHttpMetadata() {} }; },
  async put(key, v) { objs.set(key, v instanceof Uint8Array ? new Uint8Array(v) : typeof v === "string" ? new TextEncoder().encode(v) : new Uint8Array(v)); },
  async delete(key) { objs.delete(key); }, async list() { return { objects: [], truncated: false }; } };

// Google: the token, a conversation's metadata (set per case), and the send
const gmail = { threads: {}, sends: [] };
globalThis.fetch = async (input, o = {}) => {
  const u = new URL(typeof input === "string" ? input : input.url);
  if (u.hostname === "oauth2.googleapis.com") return new Response(JSON.stringify({ access_token: "at", expires_in: 3600 }));
  if (u.hostname === "gmail.googleapis.com") {
    const p = u.pathname.replace("/gmail/v1/users/me/", "");
    const tm = p.match(/^threads\/([^/]+)$/); if (tm) { const t = gmail.threads[decodeURIComponent(tm[1])]; return new Response(JSON.stringify(t || { error: { code: 404, message: "not found" } }), { status: t ? 200 : 404 }); }
    if (p === "messages/send") { gmail.sends.push(JSON.parse(o.body || "{}")); return new Response(JSON.stringify({ id: "sent" + gmail.sends.length, threadId: "x" })); }
    return new Response("{}");
  }
  return new Response("{}");
};

const SRC = readFileSync(process.env.HOLDREPLY_SRC || HUB + "src/index.js", "utf8")
  .replace(/^import \{ EmailMessage \} from "cloudflare:email";$/m, "const EmailMessage = class {};")
  .replace(/^import \{ connect \} from "cloudflare:sockets";$/m, 'const connect = () => { throw new Error("no sockets in the harness"); };')
  .replace(/^import (\w+) from "\.\/[^"]+\.(html|webmanifest)";$/gm, 'const $1 = "";')
  .replace(/^import (\w+) from "\.\/client\/[^"]+\.js";$/gm, 'const $1 = "";') + "\nexport { runScheduled as __runScheduled };\n";
const tmp = `${HUB}test/_holdreply_worker.mjs`; writeFileSync(tmp, SRC); const mod = await import(tmp).finally(() => unlinkSync(tmp));
const worker = mod.default;

const KEY = Buffer.alloc(32, 9).toString("base64"), ME = "sam@yourdomain.example", GACCT = "me@gmail.com";
const sent = [];
const env = { DB: d1, STORE, CLI_TOKEN: "cli", SESSION_SECRET: "s", GMAIL_CLIENT_ID: "id", GMAIL_CLIENT_SECRET: "sec", GMAIL_TOKEN_KEY: KEY, DOMAINS: "yourdomain.example", FORWARD_TO: "x@gmail.com", GMAIL_COPY: "off",
  EMAIL: { send: async (m) => { sent.push(m); return { messageId: `<s${sent.length}abcdefghijklmnopqrstuvwxyz0123@yourdomain.example>` }; } } };
const ctx = { waitUntil() {}, passThroughOnException() {} };
const call = async (method, path, body) => { const r = await worker.fetch(new Request("https://hub.example" + path, { method, headers: { Authorization: "Bearer cli", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }), env, ctx); return { status: r.status, body: await r.json().catch(() => null) }; };
sq.prepare("INSERT INTO identities (email, display_name, domain, is_active) VALUES (?, 'Sam', 'yourdomain.example', 1)").run(ME);
const rt = await mod.sealToken(env, "refresh-token", GACCT);
sq.prepare("INSERT INTO gmail_accounts (email, status, refresh_token_enc, refresh_iv, created_at) VALUES (?, 'active', ?, ?, '2026-10-01')").run(GACCT, rt.enc, rt.iv);

let n = 0;
const uuidN = (k) => `${String(k).padStart(8, "0")}-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const ago = (s) => new Date(Date.now() - s * 1000).toISOString(), later = (s) => new Date(Date.now() + s * 1000).toISOString();
function hubThread(subject) { const id = uuidN(1); sq.prepare("INSERT INTO threads (id, subject_norm, participants, last_message_at, message_count, state, unread) VALUES (?, ?, '', ?, 1, 'inbox', 0)").run(id, subject, ago(3600)); return id; }
function hubMsg(tid, { from, dir = "in", at, headers = "" }) {
  const id = uuidN(2), key = `raw/${id}`; objs.set(key, new TextEncoder().encode(`From: ${from}\r\nTo: ${ME}\r\nSubject: Re: plan\r\n${headers}\r\nthe body`));
  sq.prepare("INSERT INTO messages (id, thread_id, direction, identity, from_addr, subject, body_text, raw_key, created_at, to_addrs) VALUES (?, ?, ?, ?, ?, 'Re: plan', 'the body', ?, ?, '[]')").run(id, tid, dir, ME, from, key, at);
}
const PDF = Buffer.from("%PDF-1.4 the plan\n%%EOF\n");
const holdFor = (key, from, text) => ({ kind: "reply", key, from, from_name: "Sam", all: false, text, md: false, plain: false, subject: "Re: plan", to: "bob@partner.example" });
async function scheduleHub(tid, { hold = true, text = "Monday works." } = {}) {
  const draft = { from: ME, to: ["bob@partner.example"], subject: "Re: plan", text, attachments: [{ filename: "plan.pdf", type: "application/pdf", content: PDF.toString("base64") }] };
  const r = await call("POST", "/api/schedule", { kind: "send_later", account: "hub", due_at: later(120), draft, ...(hold ? { ref: tid, hold: holdFor(`hub|${tid}`, ME, text) } : { ref: tid }) });
  return r.body?.id;
}
const due = (id) => sq.prepare("UPDATE scheduled_actions SET due_at = ? WHERE id = ?").run(ago(5), id);
const row = (id) => sq.prepare("SELECT status, error, payload FROM scheduled_actions WHERE id = ?").get(id);
const draftsNow = () => sq.prepare("SELECT * FROM drafts WHERE deleted = 0 ORDER BY created_at").all();
async function run(id) { due(id); await mod.__runScheduled(env); }

// 1. hub: someone else wrote after the reply was scheduled
const T1 = hubThread("plan");
hubMsg(T1, { from: "bob@partner.example", at: ago(7200) });
const A1 = await scheduleHub(T1);
check(!!A1, "a hub reply is scheduled with hold and its conversation");
const listed = await call("GET", "/api/schedule");
check(JSON.stringify(listed.body).indexOf("Monday works") < 0 && JSON.stringify(listed.body).indexOf("hold") < 0, "the schedule list never shows the sealed reply or its hold");
hubMsg(T1, { from: "bob@partner.example", at: later(1) });
const before = sent.length; await run(A1);
const r1 = row(A1), d1s = draftsNow();
check(sent.length === before, `nothing is sent (${sent.length - before} sends)`);
check(r1.status === "done" && /^held/.test(r1.error || "") && r1.payload === null, `the action is done, "held", its sealed message gone (${r1.status}, ${r1.error})`);
check(d1s.length === 1 && d1s[0].kind === "reply" && d1s[0].thread_key === `hub|${T1}` && d1s[0].device === "scheduled" && d1s[0].n_files === 1, `one reply draft for the conversation, from "scheduled", with one file (${JSON.stringify(d1s.map((d) => [d.kind, d.thread_key, d.device, d.n_files]))})`);
const got = (await call("GET", "/api/drafts")).body?.drafts || [];
const c1 = got.find((d) => d.id === d1s[0]?.id)?.content || {};
check(c1.text === "Monday works." && c1.key === `hub|${T1}` && c1.from === ME && c1.subject === "Re: plan", `the draft holds the reply as written (${JSON.stringify({ text: c1.text, key: c1.key, from: c1.from })})`);
const f1 = (c1.files || [])[0];
const fr = f1 ? sq.prepare("SELECT * FROM draft_files WHERE id = ? AND draft_id = ?").get(f1.id, d1s[0].id) : null;
check(!!fr && f1.name === "plan.pdf" && f1.size === PDF.length && Buffer.from(objs.get(fr.r2_key) || []).equals(PDF), `its file is the message's, bytes and all (${JSON.stringify(f1)})`);
check(!!sq.prepare("SELECT 1 FROM events WHERE detail LIKE ?").get(`%${T1}% held%`), "the event log says it was held");

// 2. hub: sent as before
async function sentHub(label, setup, opts) { const t = hubThread(label); hubMsg(t, { from: "bob@partner.example", at: ago(7200) }); const id = await scheduleHub(t, opts); setup(t); const b = sent.length, nd = draftsNow().length; await run(id); const r = row(id);
  check(sent.length === b + 1 && r.status === "done" && !/held/.test(r.error || "") && draftsNow().length === nd, `${label}: sent as scheduled, no draft (${r.status}, ${r.error}, sends ${sent.length - b})`); }
await sentHub("an out-of-office after it", (t) => hubMsg(t, { from: "bob@partner.example", at: later(1), headers: "Auto-Submitted: auto-replied\r\n" }));
await sentHub("the user's own copy after it", (t) => hubMsg(t, { from: ME, at: later(1) }));
await sentHub("nothing new", () => {});
await sentHub("scheduled without hold", (t) => hubMsg(t, { from: "bob@partner.example", at: later(1) }), { hold: false });

// 3. refused
const T9 = hubThread("refused");
const noRef = await call("POST", "/api/schedule", { kind: "send_later", account: "hub", due_at: later(120), draft: { from: ME, to: ["bob@partner.example"], subject: "x", text: "y" }, hold: holdFor(`hub|${T9}`, ME, "y") });
check(noRef.status === 400, `a hold without its conversation is refused (${noRef.status})`);
const notReply = await call("POST", "/api/schedule", { kind: "send_later", account: "hub", due_at: later(120), ref: T9, draft: { from: ME, to: ["bob@partner.example"], subject: "x", text: "y" }, hold: { kind: "new", key: "x|y", text: "y" } });
check(notReply.status === 400, `a hold that is not a reply is refused (${notReply.status})`);

// 4. Gmail
const b64u = (s) => Buffer.from(s).toString("base64url");
const RAW = b64u(`From: ${GACCT}\r\nTo: kim@partner.example\r\nSubject: Re: plan\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="b1"\r\n\r\n--b1\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nSounds good.\r\n\r\n> earlier words\r\n--b1\r\nContent-Type: application/pdf; name="plan.pdf"\r\nContent-Disposition: attachment; filename="plan.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n${PDF.toString("base64")}\r\n--b1--\r\n`);
async function scheduleGmail(tid) {
  const r = await call("POST", "/api/schedule", { kind: "send_later", account: GACCT, due_at: later(120), draft: { raw: RAW, threadId: tid, subject: "Re: plan", to: "kim@partner.example" }, ref: tid, hold: { ...holdFor(`${GACCT}|${tid}`, GACCT, "Sounds good."), to: "kim@partner.example" } });
  return r.body?.id;
}
const gmsg = (id, { from, labels = ["INBOX"], at, auto = null }) => ({ id, internalDate: String(Date.parse(at)), labelIds: labels, payload: { headers: [{ name: "From", value: from }, ...(auto ? [{ name: "Auto-Submitted", value: auto }] : [])] } });
const G1 = await scheduleGmail("gT1");
check(!!G1, "a Gmail reply is scheduled with hold");
gmail.threads.gT1 = { id: "gT1", messages: [gmsg("a", { from: "Kim <kim@partner.example>", at: ago(7200) }), gmsg("b", { from: "Kim <kim@partner.example>", at: later(1) })] };
const gs = gmail.sends.length, nd = draftsNow().length; await run(G1);
const g1 = row(G1), gd = draftsNow().slice(nd);
check(gmail.sends.length === gs && g1.status === "done" && /^held/.test(g1.error || ""), `Gmail: someone wrote, nothing sent, held (${g1.status}, ${g1.error}, sends ${gmail.sends.length - gs})`);
const gc = ((await call("GET", "/api/drafts")).body?.drafts || []).find((d) => d.id === gd[0]?.id)?.content || {};
const gf = (gc.files || [])[0], gfr = gf ? sq.prepare("SELECT r2_key FROM draft_files WHERE id = ?").get(gf.id) : null;
check(gd.length === 1 && gd[0].thread_key === `${GACCT}|gT1` && gc.text === "Sounds good." && !!gfr && Buffer.from(objs.get(gfr.r2_key) || []).equals(PDF), `Gmail: the draft is the reply box's text (no quote) and the MIME's file (${JSON.stringify({ key: gd[0]?.thread_key, text: gc.text, file: gf?.name })})`);
async function sentGmail(label, tid, msg) { const id = await scheduleGmail(tid); gmail.threads[tid] = { id: tid, messages: [gmsg("a", { from: "Kim <kim@partner.example>", at: ago(7200) }), msg] }; const b = gmail.sends.length, d = draftsNow().length; await run(id); const r = row(id);
  check(gmail.sends.length === b + 1 && r.status === "done" && draftsNow().length === d, `Gmail, ${label}: sent as scheduled (${r.status}, ${r.error})`); }
await sentGmail("an automatic reply after it", "gT2", gmsg("b", { from: "Kim <kim@partner.example>", at: later(1), auto: "auto-replied" }));
await sentGmail("the account's own message after it", "gT3", gmsg("b", { from: GACCT, labels: ["SENT"], at: later(1) }));

console.log(fails.length ? `${fails.length} failed` : "all hold-reply checks passed");
process.exit(fails.length ? 1 : 0);
