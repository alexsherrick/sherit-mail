#!/usr/bin/env node
// EXECUTION test: Gmail's 403 "rate limit exceeded" is a wait, not a failure, in the hub's scheduler. Google's per-user
// quota answers 403 userRateLimitExceeded (or rateLimitExceeded); a scheduled send it refused that way failed for good and pushed
// "send later failed". On the real Worker over the real migrations, with the scheduler run as the cron runs it:
//  - a scheduled Gmail send refused with 403 userRateLimitExceeded, 403 rateLimitExceeded or 429 goes back to pending, not failed;
//  the next run sends it;
//  - a 403 that is not about rate (insufficientPermissions) fails as before; so does a rate refusal an hour past the send time;
//  - a held reply's look at the conversation refused for rate waits too: nothing sent, still pending.
// CONTROL: GMAIL403_SRC=<an index.js from before the change> fails the wait checks.
// Usage: node test/gmail403.mjs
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

// Google: the next answers for messages/send and threads.get, queued by each case
const gmail = { send: [], thread: [], sends: 0 };
const gErr = (code, reason, message) => new Response(JSON.stringify({ error: { code, message, errors: [{ domain: "usageLimits", reason, message }] } }), { status: code });
globalThis.fetch = async (input) => {
  const u = new URL(typeof input === "string" ? input : input.url);
  if (u.hostname === "oauth2.googleapis.com") return new Response(JSON.stringify({ access_token: "at", expires_in: 3600 }));
  if (u.hostname === "gmail.googleapis.com") {
    const p = u.pathname.replace("/gmail/v1/users/me/", "");
    if (p === "messages/send") { const a = gmail.send.shift(); if (a) return a(); gmail.sends++; return new Response(JSON.stringify({ id: "s" + gmail.sends })); }
    if (p.startsWith("threads/")) { const a = gmail.thread.shift(); if (a) return a(); return new Response(JSON.stringify({ id: "t", messages: [] })); }
  }
  return new Response("{}");
};
const SRC = readFileSync(process.env.GMAIL403_SRC || HUB + "src/index.js", "utf8")
  .replace(/^import \{ EmailMessage \} from "cloudflare:email";$/m, "const EmailMessage = class {};")
  .replace(/^import \{ connect \} from "cloudflare:sockets";$/m, 'const connect = () => { throw new Error("no sockets in the harness"); };')
  .replace(/^import (\w+) from "\.\/[^"]+\.(html|webmanifest)";$/gm, 'const $1 = "";')
  .replace(/^import (\w+) from "\.\/client\/[^"]+\.js";$/gm, 'const $1 = "";') + "\nexport { runScheduled as __runScheduled };\n";
const tmp = `${HUB}test/_gmail403_worker.mjs`; writeFileSync(tmp, SRC); const mod = await import(tmp).finally(() => unlinkSync(tmp));

const GACCT = "me@gmail.com";
const env = { DB: d1, STORE: { get: async () => null, put: async () => {}, delete: async () => {} }, CLI_TOKEN: "cli", SESSION_SECRET: "s", GMAIL_CLIENT_ID: "id", GMAIL_CLIENT_SECRET: "sec", GMAIL_TOKEN_KEY: Buffer.alloc(32, 5).toString("base64"), DOMAINS: "yourdomain.example", FORWARD_TO: "x@gmail.com", EMAIL: { send: async () => ({ messageId: "<m@x>" }) } };
const ctx = { waitUntil() {}, passThroughOnException() {} };
const rt = await mod.sealToken(env, "refresh-token", GACCT);
sq.prepare("INSERT INTO gmail_accounts (email, status, refresh_token_enc, refresh_iv, created_at) VALUES (?, 'active', ?, ?, '2026-10-01')").run(GACCT, rt.enc, rt.iv);
const RAW = Buffer.from(`From: ${GACCT}\r\nTo: kim@partner.example\r\nSubject: hi\r\n\r\nhello`).toString("base64url");
async function schedule(extra = {}) {
  const r = await mod.default.fetch(new Request("https://hub.example/api/schedule", { method: "POST", headers: { Authorization: "Bearer cli", "content-type": "application/json" },
    body: JSON.stringify({ kind: "send_later", account: GACCT, due_at: new Date(Date.now() + 120e3).toISOString(), draft: { raw: RAW, subject: "hi", to: "kim@partner.example" }, ...extra }) }), env, ctx);
  return (await r.json()).id;
}
const row = (id) => sq.prepare("SELECT status, error FROM scheduled_actions WHERE id = ?").get(id);
const run = async (id, agoS = 5) => { sq.prepare("UPDATE scheduled_actions SET due_at = ? WHERE id = ?").run(new Date(Date.now() - agoS * 1000).toISOString(), id); await mod.__runScheduled(env); };

for (const [label, ans] of [["403 userRateLimitExceeded", () => gErr(403, "userRateLimitExceeded", "User Rate Limit Exceeded")], ["403 rateLimitExceeded", () => gErr(403, "rateLimitExceeded", "Rate Limit Exceeded")], ["429", () => gErr(429, "rateLimitExceeded", "Too many concurrent requests for user")]]) {
  const id = await schedule(); gmail.send.push(ans); const before = gmail.sends;
  await run(id); const r = row(id);
  check(r.status === "pending" && /rate/i.test(r.error || ""), `${label}: the scheduled send waits (${r.status}, ${r.error})`);
  await run(id); const r2 = row(id);
  check(r2.status === "done" && gmail.sends === before + 1, `${label}: the next run sends it (${r2.status}, sends ${gmail.sends - before})`);
}
{ const id = await schedule(); gmail.send.push(() => gErr(403, "insufficientPermissions", "Insufficient Permission")); await run(id); const r = row(id);
  check(r.status === "failed", `a 403 that is not about rate fails as before (${r.status}, ${r.error})`); }
{ const id = await schedule(); gmail.send.push(() => gErr(403, "userRateLimitExceeded", "User Rate Limit Exceeded")); await run(id, 2 * 3600); const r = row(id);
  check(r.status === "failed", `a rate refusal two hours past the send time fails as before (${r.status})`); }
{ const id = await schedule({ ref: "gT1", hold: { kind: "reply", key: `${GACCT}|gT1`, from: GACCT, text: "hello" } }); gmail.thread.push(() => gErr(403, "userRateLimitExceeded", "User Rate Limit Exceeded")); const before = gmail.sends;
  await run(id); const r = row(id);
  check(r.status === "pending" && gmail.sends === before, `a held reply's look refused for rate waits: nothing sent (${r.status}, sends ${gmail.sends - before})`); }

console.log(fails.length ? `${fails.length} failed` : "all Gmail 403 checks passed");
process.exit(fails.length ? 1 : 0);
