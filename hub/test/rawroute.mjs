#!/usr/bin/env node
// A message as it arrived, from the hub: the routes behind the app's Show original, Download message and Forward
// as attachment. The real Worker, real migrations on SQLite, a fake R2 and a fake Gmail. Checks that:
//  - /api/raw/<id> serves the hub's copy byte for byte as message/rfc822, a sandboxed download named from ?name= (".eml" added, the
//  UTF-8 name in filename*), or the id with none;
//  - /api/gmail/raw/<account>/<id> reads the Gmail message with format=raw and serves its bytes the same way; an account not connected
//  is 404, a message Gmail does not have is 404;
//  - neither answers without a session.
// Usage: node test/rawroute.mjs (exit 1 on any failed check)
// CONTROL: RAWROUTE_SRC=<an index.js from before the change> node test/rawroute.mjs must fail the name and Gmail checks.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, writeFileSync, unlinkSync } from "node:fs";
import { execSync } from "node:child_process";

const HUB = new URL("../", import.meta.url).pathname;
const fails = [];
const check = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fails.push(m); return c; };

const statements = (sql) => {
  const out = []; let buf = "";
  for (const part of sql.split(";")) {
    buf += part + ";";
    const open = (buf.match(/\bBEGIN\b/gi) || []).length, close = (buf.match(/\bEND\b/gi) || []).length;
    if (open === close) { const t = buf.trim(); if (t && t !== ";") out.push(t); buf = ""; }
  }
  const t = buf.trim(); if (t && t !== ";") out.push(t);
  return out;
};
function buildDb() {
  const sq = new DatabaseSync(":memory:");
  for (const f of readdirSync(HUB + "migrations").sort()) {
    const sql = readFileSync(HUB + "migrations/" + f, "utf8").split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    for (const stmt of sql.split(/;\s*$/m)) { try { if (stmt.trim()) sq.exec(stmt); } catch (_) {} }   // as test/impostor.mjs: the BEGIN/END splitter loses the Gmail accounts table
  }
  return sq;
}
const d1 = (sq) => ({
  prepare(sql) {
    const mk = (params) => ({
      bind: (...a) => mk(a),
      all: async () => ({ results: sq.prepare(sql).all(...params) }),
      first: async () => sq.prepare(sql).get(...params) ?? null,
      run: async () => ({ meta: { changes: Number(sq.prepare(sql).run(...params).changes) } }),
    });
    return mk([]);
  },
  batch: async (xs) => Promise.all(xs.map((x) => x.run())),
});

// ---------- the real Worker (Cloudflare-only imports stubbed, as test/delta.mjs does) ----------
const stub = (src) => src
  .replace(/^import \{ EmailMessage \} from "cloudflare:email";$/m, "const EmailMessage = class {};")
  .replace(/^import \{ connect \} from "cloudflare:sockets";$/m, 'const connect = () => { throw new Error("no sockets in the harness"); };')
  .replace(/^import (\w+) from "\.\/[^"]+\.(html|webmanifest)";$/gm, 'const $1 = "";')
  .replace(/^import (\w+) from "\.\/client\/[^"]+\.js";$/gm, 'const $1 = "";');
async function loadWorker(tag, src) {
  const tmp = `${HUB}test/_rawroute_${tag}.mjs`;
  writeFileSync(tmp, stub(src));
  try { return await import(tmp); } finally { unlinkSync(tmp); }
}

const SECRET = "test-session-secret";
const b64u = (b) => Buffer.from(b).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const hmac = async (secret, data) => {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
};
const exp = Date.now() + 86400000;
const COOKIE = `mh=${exp}.0.${await hmac(SECRET, `${exp}.0`)}`;

const RAW = "Message-ID: <p1@airline.example>\r\nSubject: Your trip\r\n\r\n<p>Seat 12A</p>\r\n";
const GRAW = "Message-ID: <gm1@mail.gmail.com>\r\nSubject: Caf\u00e9 plans\r\n\r\nSee you at 8.\r\n";
const E = "sam.owner@gmail.com";
const realFetch = globalThis.fetch; const asked = [];
globalThis.fetch = async (input) => {
  const u = String(typeof input === "string" ? input : input.url); asked.push(u);
  if (u === "https://oauth2.googleapis.com/token") return new Response(JSON.stringify({ access_token: "at", expires_in: 3600 }), { headers: { "content-type": "application/json" } });
  if (u === "https://gmail.googleapis.com/gmail/v1/users/me/messages/gm1?format=raw") return new Response(JSON.stringify({ id: "gm1", raw: Buffer.from(GRAW).toString("base64url") }), { headers: { "content-type": "application/json" } });
  return new Response(JSON.stringify({ error: { code: 404 } }), { status: 404, headers: { "content-type": "application/json" } });
};
async function scenario(mod) {
  const r2 = new Map(), sq = buildDb();
  const STORE = { head: async (k) => (r2.has(k) ? { key: k } : null), get: async (k) => (r2.has(k) ? { body: new Response(r2.get(k).buf).body, httpMetadata: { contentType: r2.get(k).ct } } : null), put: async (k, buf, o) => { r2.set(k, { buf: new Uint8Array(buf instanceof ArrayBuffer ? buf : await new Response(buf).arrayBuffer()), ct: o?.httpMetadata?.contentType }); }, delete: async (k) => { r2.delete(k); }, list: async () => ({ objects: [] }) };
  const KEY = Buffer.alloc(32, 7).toString("base64");
  const env = { DB: d1(sq), STORE, SESSION_SECRET: SECRET, DOMAINS: "domain2.example", FORWARD_TO: "x@gmail.com", GMAIL_TOKEN_KEY: KEY, GMAIL_CLIENT_ID: "cid", GMAIL_CLIENT_SECRET: "cs" };
  r2.set("raw/p1.eml", { buf: new TextEncoder().encode(RAW), ct: "message/rfc822" });
  sq.prepare("INSERT INTO threads (id, subject_norm, participants, last_message_at, message_count, state, unread) VALUES ('t1', 'your trip', '[]', '2026-07-30T04:47:00Z', 1, 'inbox', 0)").run();
  sq.prepare("INSERT INTO messages (id, thread_id, direction, identity, from_addr, subject, message_id, raw_key, created_at) VALUES ('11111111-1111-4111-8111-111111111111', 't1', 'in', 'sam@domain2.example', 'b@airline.example', 'Your trip', '<p1@airline.example>', 'raw/p1.eml', '2026-07-30T04:47:00Z')").run();
  if (typeof mod.sealToken === "function") { const s = await mod.sealToken(env, "refresh-token", E); sq.prepare("INSERT INTO gmail_accounts (email, refresh_token_enc, refresh_iv, scope, status, created_at, label) VALUES (?, ?, ?, 's', 'active', '2026-10-07', 'Mine')").run(E, s.enc, s.iv); }
  const get = async (path, auth = true) => { const r = await mod.default.fetch(new Request("https://hub.example" + path, { headers: auth ? { Cookie: COOKIE } : {} }), env, { waitUntil: () => {} });
    const buf = Buffer.from(await r.arrayBuffer()); return { status: r.status, ct: r.headers.get("content-type"), disp: r.headers.get("content-disposition"), csp: r.headers.get("content-security-policy"), nosniff: r.headers.get("x-content-type-options"), text: buf.toString("utf8") }; };
  return {
    named: await get("/api/raw/11111111-1111-4111-8111-111111111111?name=" + encodeURIComponent("Your trip \u2708.eml")),
    plain: await get("/api/raw/11111111-1111-4111-8111-111111111111"),
    gmail: await get(`/api/gmail/raw/${encodeURIComponent(E)}/gm1?name=` + encodeURIComponent("Caf\u00e9 plans")),
    nogm: await get(`/api/gmail/raw/${encodeURIComponent("other@gmail.com")}/gm1`),
    gone: await get(`/api/gmail/raw/${encodeURIComponent(E)}/nope`),
    anon: [await get("/api/raw/11111111-1111-4111-8111-111111111111", false), await get(`/api/gmail/raw/${encodeURIComponent(E)}/gm1`, false)],
  };
}
const s = await scenario(await loadWorker("now", readFileSync(HUB + "src/index.js", "utf8")));
check(s.named.status === 200 && s.named.text === RAW && s.named.ct === "message/rfc822" && s.named.nosniff === "nosniff" && s.named.csp === "sandbox; default-src 'none'", `the hub's copy is served byte for byte as message/rfc822, sandboxed (${s.named.status}, ${s.named.ct}, ${s.named.csp})`);
check(/^attachment; filename="Your_trip_.eml"; filename\*=UTF-8''Your%20trip%20%E2%9C%88\.eml$/.test(s.named.disp || ""), `a download named from ?name=, its UTF-8 name in filename* (${s.named.disp})`);
check(/^attachment; filename="11111111-1111-4111-8111-111111111111\.eml"/.test(s.plain.disp || ""), `with no name, its id (${s.plain.disp})`);
check(s.gmail.status === 200 && s.gmail.text === GRAW && s.gmail.ct === "message/rfc822" && /filename\*=UTF-8''Caf%C3%A9%20plans\.eml$/.test(s.gmail.disp || "") && s.gmail.csp === "sandbox; default-src 'none'", `a Gmail message is read with format=raw and served the same way, ".eml" added (${s.gmail.status}, ${s.gmail.disp})`);
check(s.nogm.status === 404 && s.gone.status === 404, `an account not connected, or a message Gmail does not have, is 404 (${s.nogm.status}, ${s.gone.status})`);
check(s.anon.every((r) => r.status === 401 || r.status === 403), `neither answers without a session (${s.anon.map((r) => r.status)})`);
const OLD = process.env.RAWROUTE_SRC ? readFileSync(process.env.RAWROUTE_SRC, "utf8") : null;
if (OLD) { const o = await scenario(await loadWorker("old", OLD)); check(!/Your%20trip/.test(o.named.disp || "") && o.gmail.status !== 200, `CONTROL: the old Worker names no file from ?name= and has no Gmail route (${o.named.disp}, ${o.gmail.status})`); }
globalThis.fetch = realFetch;
console.log(fails.length ? `\n${fails.length} FAILED` : "\nall passed");
process.exit(fails.length ? 1 : 0);
