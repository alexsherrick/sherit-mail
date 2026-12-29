#!/usr/bin/env node
// EXECUTION test: the agent token (AGENT_TOKEN) reads and drafts replies for AGENT_DOMAINS' conversations only.
// Brandseven's unattended agent reads mail from strangers, so it must not hold CLI_TOKEN (send, forward, purge, Gmail tokens for
// every account). Checks, on the real Worker over the real migrations: the list, a conversation, a message and an attachment are
// fenced to conversations wholly on the domain (a thread with any other identity is the user's, and answers 404); reading does
// not mark read; a search's binds still line up behind the fence; every other route answers 403 and changes nothing; drafts: a reply
// draft from the domain to a fenced conversation is written and logged, anything else is refused, the user's drafts are neither
// listed, overwritten nor deleted; CLI_TOKEN still sees everything; a wrong token, or the agent token with AGENT_TOKEN unset, is 401.
// Usage: node test/agenttoken.mjs
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, writeFileSync, unlinkSync } from "node:fs";

const HUB = new URL("../", import.meta.url).pathname;
const CONTROL = !!process.env.AGENTTOKEN_SRC;
const fails = [];
const check = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fails.push(m); };
const statements = (sql) => { const out = []; let buf = ""; for (const part of sql.split(";")) { buf += part + ";"; if ((buf.match(/\bBEGIN\b/gi) || []).length === (buf.match(/\bEND\b/gi) || []).length) { const t = buf.trim(); if (t && t !== ";") out.push(t); buf = ""; } } return out; };
const decomment = (sql) => { let out = "", q = false; for (let i = 0; i < sql.length; i++) { const c = sql[i]; if (c === "'") { q = !q; out += c; continue; } if (!q && c === "-" && sql[i + 1] === "-") { while (i < sql.length && sql[i] !== "\n") i++; out += "\n"; continue; } out += c; } return out; };
function buildDb() { const sq = new DatabaseSync(":memory:"); for (const f of readdirSync(HUB + "migrations").sort()) for (const st of statements(decomment(readFileSync(HUB + "migrations/" + f, "utf8")))) { try { sq.exec(st); } catch (_) {} } return sq; }
const d1 = (sq) => { const run = (sql, p, kind) => { const st = sq.prepare(sql); return kind === "all" ? { results: st.all(...p) } : kind === "first" ? (st.get(...p) ?? null) : { meta: { changes: Number(st.run(...p).changes) } }; };
  return { prepare(sql) { const mk = (p) => ({ bind: (...a) => mk(a.map((v) => (v === undefined ? null : v))), all: async () => run(sql, p, "all"), first: async () => run(sql, p, "first"), run: async () => run(sql, p, "run") }); return mk([]); },
    batch: async (xs) => Promise.all(xs.map((x) => x.run())) }; };
const SRC = readFileSync(process.env.AGENTTOKEN_SRC || HUB + "src/index.js", "utf8")
  .replace(/^import \{ EmailMessage \} from "cloudflare:email";$/m, "const EmailMessage = class {};")
  .replace(/^import \{ connect \} from "cloudflare:sockets";$/m, 'const connect = () => { throw new Error("no sockets in the harness"); };')
  .replace(/^import (\w+) from "\.\/[^"]+\.(html|webmanifest)";$/gm, 'const $1 = "";')
  .replace(/^import (\w+) from "\.\/client\/[^"]+\.js";$/gm, 'const $1 = "";');
const tmp = `${HUB}test/_agenttoken_worker.mjs`; writeFileSync(tmp, SRC); const mod = await import(tmp).finally(() => unlinkSync(tmp));
const worker = mod.default;

const ORIGIN = "https://hub.example", ctx = { waitUntil() {}, passThroughOnException() {} };
const sq = buildDb();
const T_AG = "11111111-1111-4111-8111-111111111111", T_AG2 = "22222222-2222-4222-8222-222222222222";
const T_PERS = "33333333-3333-4333-8333-333333333333", T_MIX = "44444444-4444-4444-8444-444444444444";
const M_AG = "a1111111-1111-4111-8111-111111111111", M_AG_OUT = "a2222222-1111-4111-8111-111111111111", M_AG2 = "a3333333-1111-4111-8111-111111111111";
const M_PERS = "b1111111-1111-4111-8111-111111111111", M_MIX1 = "c1111111-1111-4111-8111-111111111111", M_MIX2 = "c2222222-1111-4111-8111-111111111111";
const A_AG = "d1111111-1111-4111-8111-111111111111", A_PERS = "d2222222-1111-4111-8111-111111111111";
const D_OWNER = "e1111111-1111-4111-8111-111111111111", D_NEW = "e2222222-1111-4111-8111-111111111111";
const thread = (id, subj, state, at) => sq.prepare("INSERT INTO threads (id, subject_norm, participants, last_message_at, message_count, state, unread) VALUES (?, ?, '', ?, 1, ?, 1)").run(id, subj, at, state);
const msg = (id, tid, dir, identity, from, subj, at) => sq.prepare("INSERT INTO messages (id, thread_id, direction, identity, from_addr, subject, body_text, created_at, to_addrs) VALUES (?, ?, ?, ?, ?, ?, 'body', ?, '[]')").run(id, tid, dir, identity, from, subj, at);
thread(T_AG, "order question", "inbox", "2026-12-02T04:08:00Z");
msg(M_AG, T_AG, "in", "support@domain7.example", "customer@example.com", "Order question", "2026-12-01T20:00:00Z");
msg(M_AG_OUT, T_AG, "out", "support@domain7.example", "support@domain7.example", "Re: Order question", "2026-12-02T04:08:00Z");
thread(T_AG2, "billing question", "archived", "2026-11-30T10:00:00Z");
msg(M_AG2, T_AG2, "in", "sam@domain7.example", "buyer@example.com", "Billing question", "2026-11-30T10:00:00Z");
thread(T_PERS, "order personal", "inbox", "2026-12-02T05:00:00Z");
msg(M_PERS, T_PERS, "in", "sam@yourdomain.example", "friend@example.com", "Order personal", "2026-12-02T05:00:00Z");
thread(T_MIX, "copied in", "inbox", "2026-12-02T06:00:00Z");
msg(M_MIX1, T_MIX, "in", "support@domain7.example", "x@example.com", "Copied in", "2026-12-02T05:30:00Z");
msg(M_MIX2, T_MIX, "out", "sam@yourdomain.example", "sam@yourdomain.example", "Fwd: Copied in", "2026-12-02T06:00:00Z");
sq.prepare("INSERT INTO attachments (id, message_id, filename, content_type, size_bytes, r2_key) VALUES (?, ?, 'a.png', 'image/png', 3, 'k1')").run(A_AG, M_AG);
sq.prepare("INSERT INTO attachments (id, message_id, filename, content_type, size_bytes, r2_key) VALUES (?, ?, 'b.png', 'image/png', 3, 'k2')").run(A_PERS, M_PERS);

const STORE = { get: async () => ({ body: "png", httpMetadata: { contentType: "image/png" }, size: 3, writeHttpMetadata() {} }), put: async () => {}, delete: async () => {} };
const env = { DB: d1(sq), STORE, SESSION_SECRET: "s", CLI_TOKEN: "cli-secret", AGENT_TOKEN: "agent-secret", AGENT_DOMAINS: "domain7.example",
  GMAIL_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64"), DOMAINS: "yourdomain.example,domain7.example", FORWARD_TO: "x@gmail.com" };
const call = (method, path, token, body, e = env) => worker.fetch(new Request(ORIGIN + path, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }), e, ctx);
const ids = async (r) => (await r.json()).threads.map((t) => t.id).sort();
const AG = "agent-secret";

// the user's own draft, written through their session's API (the CLI token stands in)
const ownerDraft = { kind: "new", from: "sam@yourdomain.example", to: "friend@example.com", subject: "private", device: "Mac", content: { kind: "new", from: "sam@yourdomain.example", text: "private words" } };
check((await call("PUT", `/api/drafts/${D_OWNER}`, "cli-secret", ownerDraft)).status === 200, "the user's draft is saved through the full API");

// 1. the list, fenced
check(JSON.stringify(await ids(await call("GET", "/api/threads?box=all", AG))) === JSON.stringify([T_AG, T_AG2].sort()), "the agent lists only conversations wholly on domain7.example (not personal, not mixed)");
check(JSON.stringify(await ids(await call("GET", "/api/threads", AG))) === JSON.stringify([T_AG]), "its inbox is the fenced inbox (the archived one is under box=all)");
check(JSON.stringify(await ids(await call("GET", "/api/threads?box=all&q=Order", AG))) === JSON.stringify([T_AG]), "a search behind the fence finds the brandseven thread and not the personal one (binds line up)");
check((await call("GET", "/api/threads?since_seq=0", AG)).status === 403, "the delta feed (every thread's changes) is refused");
check(JSON.stringify(await ids(await call("GET", "/api/threads?box=all", "cli-secret"))) === JSON.stringify([T_AG, T_AG2, T_PERS, T_MIX].sort()), "CLI_TOKEN still lists every conversation");

// 2. one conversation, one message, one attachment
const rt = await call("GET", `/api/threads/${T_AG}`, AG);
check(rt.status === 200 && (await rt.json()).messages.length === 2, "the agent reads a brandseven conversation");
check(sq.prepare("SELECT unread FROM threads WHERE id = ?").get(T_AG).unread === 1, "reading it leaves it unread for the user");
check((await call("GET", `/api/threads/${T_PERS}`, AG)).status === 404, "a personal conversation answers 404");
check((await call("GET", `/api/threads/${T_MIX}`, AG)).status === 404, "a conversation with any other identity in it answers 404");
check((await call("GET", `/api/messages/${M_AG}`, AG)).status === 200, "the agent reads a brandseven message");
check((await call("GET", `/api/messages/${M_PERS}`, AG)).status === 404, "a personal message answers 404");
check((await call("GET", `/api/messages/${M_MIX1}`, AG)).status === 404, "a message of a mixed conversation answers 404");
const ab = await call("GET", `/api/att/${A_AG}`, AG); check(ab.status !== 403 && ab.status !== 404, `a brandseven attachment is served (${ab.status})`);
check((await call("GET", `/api/att/${A_PERS}`, AG)).status === 404, "a personal attachment answers 404");

// 3. everything else is refused and changes nothing
for (const [m, p, b] of [["POST", "/api/send", { from: "support@domain7.example", to: "someone@example.com", subject: "s", text: "t" }], ["POST", `/api/messages/${M_AG}/reply`, { text: "t" }],
  ["POST", `/api/messages/${M_AG}/reply/preview`, { text: "t" }], ["POST", `/api/messages/${M_AG}/forward`, { to: "someone@example.com" }], ["POST", "/api/gmail/accounts/sam%40gmail.com/token", {}],
  ["GET", "/api/gmail/accounts"], ["GET", "/api/bootstrap"], ["GET", "/api/settings"], ["GET", "/api/me"], ["GET", "/api/prefs"], ["PUT", "/api/prefs", { k: "v" }], ["GET", "/api/events"],
  ["GET", `/api/raw/${M_AG}`], ["PATCH", `/api/threads/${T_AG}`, { state: "trash" }], ["DELETE", `/api/threads/${T_AG}`], ["POST", "/api/threads/bulk", { ids: [T_AG], action: "trash" }],
  ["GET", "/api/identities"], ["POST", "/api/identities", { email: "someone@example.com" }], ["POST", "/api/schedule", {}], ["GET", "/api/imap/status"], ["POST", "/api/sender-rules", {}], ["GET", "/api/contacts"],
  ["GET", "/api/notify/feed"], ["POST", "/api/notify/reply", {}], ["GET", "/api/stats"], ["GET", `/api/drafts/${D_OWNER}/files/${D_NEW}`]]) {
  check((await call(m, p, AG, b)).status === 403, `refused: ${m} ${p}`);
}
check(sq.prepare("SELECT state FROM threads WHERE id = ?").get(T_AG).state === "inbox", "the refused PATCH, DELETE and bulk left the conversation where it was");

// 4. drafts
const reply = (over = {}, content = {}) => ({ kind: "reply", thread_key: `hub|${T_AG}`, from: "support@domain7.example", to: "customer@example.com", subject: "Re: Order question", snippet: "Hi there", device: "agent",
  ...over, content: { kind: "reply", key: over.thread_key || `hub|${T_AG}`, from: over.from || "support@domain7.example", from_name: "Brandseven Support", all: false, text: "Hi there,\n\nThanks!\nSam", md: false, subject: "Re: Order question", to: "customer@example.com", ...content } });
const put = await call("PUT", `/api/drafts/${D_NEW}`, AG, reply()); check(put.status === 200, `the agent writes a reply draft to a brandseven conversation (${put.status})`);
check(!!sq.prepare("SELECT 1 FROM events WHERE kind = 'agent_draft'").get(), "the new draft is logged as agent_draft");
const dl = await (await call("GET", "/api/drafts", AG)).json();
check(dl.drafts.length === 1 && dl.drafts[0].id === D_NEW && dl.drafts[0].content.text.startsWith("Hi there"), "the agent's draft list holds its own draft only, readable");
check(!JSON.stringify(dl).includes("private words"), "the user's draft text never reaches the agent");
const fl = await (await call("GET", "/api/drafts?since=0", "cli-secret")).json();
check(fl.drafts.some((d) => d.id === D_NEW) && fl.drafts.some((d) => d.id === D_OWNER), "the owner's devices see the agent's draft beside their own");
const D_X = "e3333333-1111-4111-8111-111111111111";
check((await call("PUT", `/api/drafts/${D_X}`, AG, reply({ thread_key: `hub|${T_PERS}` }))).status === 403, "a draft to a personal conversation is refused");
check((await call("PUT", `/api/drafts/${D_X}`, AG, reply({ thread_key: `hub|${T_MIX}` }))).status === 403, "a draft to a mixed conversation is refused");
check((await call("PUT", `/api/drafts/${D_X}`, AG, reply({ from: "sam@yourdomain.example" }))).status === 403, "a draft from another domain is refused");
check((await call("PUT", `/api/drafts/${D_X}`, AG, reply({ kind: "new" }))).status === 400, "a new-message draft is refused");
check((await call("PUT", `/api/drafts/${D_X}`, AG, reply({ device: "Mac" }))).status === 400, "a draft not marked device agent is refused");
check((await call("PUT", `/api/drafts/${D_X}`, AG, reply({}, { key: `hub|${T_PERS}` }))).status === 400, "content that points elsewhere than the draft is refused");
check((await call("PUT", `/api/drafts/${D_X}`, AG, reply({ file_ids: ["f1"] }))).status === 403, "a draft with files is refused");
check((await call("PUT", `/api/drafts/${D_OWNER}`, AG, reply())).status === 403, "the user's draft cannot be overwritten");
check((await call("DELETE", `/api/drafts/${D_OWNER}`, AG)).status === 403, "the user's draft cannot be deleted");
check(sq.prepare("SELECT deleted, device FROM drafts WHERE id = ?").get(D_OWNER).deleted === 0, "and it is still there");
check(!sq.prepare("SELECT 1 FROM drafts WHERE id = ?").get(D_X), "no refused draft was written");
const del = await call("DELETE", `/api/drafts/${D_NEW}`, AG); check(del.status === 200 && (await del.json()).deleted === 1, "the agent can discard its own draft");

// 5. tokens
check((await call("GET", "/api/threads", "nope")).status === 401, "a wrong token is 401");
check((await call("GET", "/api/threads", AG, null, { ...env, AGENT_TOKEN: undefined })).status === 401, "with AGENT_TOKEN unset the agent token opens nothing");
check((await call("GET", "/api/threads", AG, null, { ...env, AGENT_DOMAINS: "" })).status === 403, "with no AGENT_DOMAINS the agent token is refused everything");
check((await call("GET", "/api/events", "cli-secret")).status === 200, "CLI_TOKEN still opens the rest of the API");

console.log(fails.length ? `\n${fails.length} FAILED` : "\nall passed");
process.exit(fails.length ? 1 : 0);
