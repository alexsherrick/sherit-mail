#!/usr/bin/env node
// EXECUTION test: a reply that hands a conversation to someone new, from the command line. The real Worker on the real migrations in
// SQLite, a fake R2 and a fake send binding, through the real fetch(); the real cli/mail talks to it over a local HTTP bridge.
// Checks: `mail reply --plain` puts the conversation under the text, Outlook style (a line of underscores, From / Sent / To / Cc /
// Subject, then the text), the message answered first and each one before it after, newest first; nothing after the one answered,
// nothing from another conversation, a message stored twice quoted once, an HTML-only message read as text with its links, no file of
// theirs attached; --to replaces the recipients and --subject the subject, still threaded; --no-quote sends the text alone; a plain reply
// that does not ask for the quote (the app's, the CLI's --no-quote) goes exactly as before, and so does a letterhead reply; the hub
// refuses the quote on a reply that would carry HTML; --dry-run (/reply/preview) shows that whole text and sends, stores, marks read,
// claims and schedules nothing; `mail forward` takes --cc, --name, --plain and --no-attachments (the files stay behind, the pictures its
// HTML shows still go).
// CONTROL: THREADQUOTE_SRC=<the Worker before the change> fails at the first quote check.
// THREADQUOTE_BASE=<the Worker before the change> also sends each reply that does not ask for the quote through that Worker, and checks
// the two sends are the same bytes.
// Usage: node test/threadquote.mjs (exit 1 on any failed check)
import { DatabaseSync } from "node:sqlite";
import PostalMime from "postal-mime";
import http from "node:http";
import { spawn } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync, unlinkSync } from "node:fs";

const HUB = new URL("../", import.meta.url).pathname;
const CLI = new URL("../../cli/mail", import.meta.url).pathname;
const fails = [];
const check = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fails.push(m); };
const statements = (sql) => { const out = []; let buf = ""; for (const part of sql.split(";")) { buf += part + ";"; if ((buf.match(/\bBEGIN\b/gi) || []).length === (buf.match(/\bEND\b/gi) || []).length) { const t = buf.trim(); if (t && t !== ";") out.push(t); buf = ""; } } const t = buf.trim(); if (t && t !== ";") out.push(t); return out; };
const decomment = (sql) => { let out = "", q = false; for (let i = 0; i < sql.length; i++) { const c = sql[i]; if (c === "'") { q = !q; out += c; continue; } if (!q && c === "-" && sql[i + 1] === "-") { while (i < sql.length && sql[i] !== "\n") i++; out += "\n"; continue; } out += c; } return out; };
function buildDb() { const sq = new DatabaseSync(":memory:"); for (const f of readdirSync(HUB + "migrations").sort()) for (const st of statements(decomment(readFileSync(HUB + "migrations/" + f, "utf8")))) { try { sq.exec(st); } catch (_) {} } return sq; }
const d1 = (sq) => { const run = (sql, p, kind) => { const st = sq.prepare(sql); return kind === "all" ? { results: st.all(...p) } : kind === "first" ? (st.get(...p) ?? null) : { meta: { changes: Number(st.run(...p).changes) } }; };
  return { prepare(sql) { const mk = (p) => ({ bind: (...a) => mk(a.map((v) => (v === undefined ? null : v))), all: async () => run(sql, p, "all"), first: async () => run(sql, p, "first"), run: async () => run(sql, p, "run") }); return mk([]); },
    batch: async (xs) => { sq.exec("SAVEPOINT b"); try { const out = []; for (const x of xs) out.push(await x.run()); sq.exec("RELEASE b"); return out; } catch (e) { sq.exec("ROLLBACK TO b"); sq.exec("RELEASE b"); throw e; } } }; };
async function loadWorker(path, tag) {
  const src = readFileSync(path, "utf8")
    .replace(/^import \{ EmailMessage \} from "cloudflare:email";$/m, "const EmailMessage = class { constructor(f, t, r) { this.from = f; this.to = t; this.raw = r; } };")
    .replace(/^import \{ connect \} from "cloudflare:sockets";$/m, 'const connect = () => { throw new Error("no sockets"); };')
    .replace(/^import (\w+) from "\.\/[^"]+\.(html|webmanifest)";$/gm, 'const $1 = "";')
    .replace(/^import (\w+) from "\.\/client\/[^"]+\.js";$/gm, 'const $1 = "";');
  const tmp = `${HUB}test/_threadquote_${tag}.mjs`; writeFileSync(tmp, src);
  try { return await import(tmp); } finally { unlinkSync(tmp); }
}
const mod = await loadWorker(process.env.THREADQUOTE_SRC || HUB + "src/index.js", "worker");
const base = process.env.THREADQUOTE_BASE ? await loadWorker(process.env.THREADQUOTE_BASE, "base") : null;

const LOGO = "https://brand.example/logo.png";
const M1 = "11111111-1111-4111-8111-111111111111", M1B = "12121212-1212-4121-8121-121212121212", M2 = "22222222-2222-4222-8222-222222222222";
const M3 = "33333333-3333-4333-8333-333333333333", M4 = "44444444-4444-4444-8444-444444444444", M9 = "99999999-9999-4999-8999-999999999999";
const MF = "55555555-5555-4555-8555-555555555555";
const ME = '[{"address":"desk@brand8.example","name":"Front Desk"}]';
// A conversation of four, in order: their request (with a file, and stored twice: it reached two of our addresses), our answer with a
// Cc, their HTML-only reply (the one answered), and one more after it. Another conversation, older, and a mail with pictures to forward.
function world(m = mod) {
  const sq = buildDb(); const objs = new Map(); const sends = [];
  sq.prepare("INSERT INTO identities (email, display_name, is_active, domain) VALUES ('desk@brand8.example', 'Front Desk', 1, 'brand8.example')").run();
  sq.prepare("INSERT INTO identities (email, display_name, is_active, domain) VALUES ('hello@brand8.example', 'Hello Desk', 1, 'brand8.example')").run();
  sq.prepare("INSERT INTO identities (email, display_name, is_active, domain) VALUES ('support@brand.example', 'Brand Support', 1, 'brand.example')").run();
  for (const [id, subj, at] of [["t1", "records request", "2026-12-10T08:00:00.000Z"], ["t2", "other", "2026-12-01T09:00:00.000Z"], ["t3", "menu", "2026-12-02T09:00:00.000Z"]])
    sq.prepare("INSERT INTO threads (id, subject_norm, participants, last_message_at, message_count, state, unread) VALUES (?, ?, '[\"office@venue.example\"]', ?, 1, 'inbox', 1)").run(id, subj, at);
  const ins = sq.prepare("INSERT INTO messages (id, thread_id, direction, identity, from_addr, from_name, to_addrs, cc_addrs, subject, message_id, body_text, body_html, date_hdr, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  ins.run(M9, "t2", "in", "desk@brand8.example", "office@venue.example", "Venue Office", ME, "[]", "Other", "<m9@venue.example>", "Another conversation.", null, "2026-12-01T09:00:00.000Z", "2026-12-01T09:00:00.000Z");
  ins.run(M1, "t1", "in", "desk@brand8.example", "office@venue.example", "Venue Office", ME, "[]", "Records request", "<m1@venue.example>", "First message.\r\nLine two.\r\n", null, "Mon, 07 Dec 2026 09:15:00 -0700", "2026-12-07T16:15:02.000Z");
  ins.run(M1B, "t1", "in", "hello@brand8.example", "office@venue.example", "Venue Office", ME, "[]", "Records request", "<m1@venue.example>", "First message.\r\nLine two.\r\n", null, "Mon, 07 Dec 2026 09:15:00 -0700", "2026-12-07T16:15:03.000Z");
  ins.run(M2, "t1", "out", "desk@brand8.example", "desk@brand8.example", "Front Desk", '[{"address":"office@venue.example","name":""}]', '[{"address":"clerk@city.example","name":"City Clerk"}]', "Re: Records request", "<m2@brand8.example>", "Second, from us.", null, "2026-12-08T10:00:00.000Z", "2026-12-08T10:00:00.000Z");
  ins.run(M3, "t1", "in", "desk@brand8.example", "office@venue.example", "Venue Office", ME, "[]", "Re: Records request", "<m3@venue.example>", null, '<p>Third, <b>HTML only</b>.</p><p>See <a href="https://records.example/x">the form</a></p>', "Wed, 09 Dec 2026 11:30:00 +0000", "2026-12-09T11:30:01.000Z");
  ins.run(M4, "t1", "in", "desk@brand8.example", "office@venue.example", "Venue Office", ME, "[]", "Re: Records request", "<m4@venue.example>", "Fourth, after the one answered.", null, "2026-12-10T08:00:00.000Z", "2026-12-10T08:00:00.000Z");
  ins.run(MF, "t3", "in", "desk@brand8.example", "office@venue.example", "Venue Office", ME, "[]", "Menu", "<mf@venue.example>", "The menu is attached.", '<p>The menu is attached.</p><img src="cid:logo1" alt="logo">', "2026-12-02T09:00:00.000Z", "2026-12-02T09:00:00.000Z");
  const att = sq.prepare("INSERT INTO attachments (id, message_id, filename, content_type, size_bytes, r2_key, content_id, disposition) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  att.run("a1", M1, "request.pdf", "application/pdf", 13, "att/m1-1", null, "attachment");
  att.run("a2", MF, "logo.png", "image/png", 12, "att/mf-1", "<logo1>", "inline");
  att.run("a3", MF, "menu.pdf", "application/pdf", 13, "att/mf-2", null, "attachment");
  objs.set("att/m1-1", new TextEncoder().encode("%PDF-1.4 form"));
  objs.set("att/mf-1", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]));
  objs.set("att/mf-2", new TextEncoder().encode("%PDF-1.4 menu"));
  const env = { DB: d1(sq), CLI_TOKEN: "cli-token", DOMAINS: "brand8.example,brand.example", BRANDS: JSON.stringify({ "brand.example": { name: "Brand", logo: LOGO } }),
    STORE: { put: async (k, v) => { objs.set(k, v); }, get: async (k) => (objs.has(k) ? { body: objs.get(k), arrayBuffer: async () => objs.get(k).buffer.slice(0) } : null), list: async () => ({ objects: [], truncated: false }), delete: async (k) => { objs.delete(k); }, head: async () => null },
    EMAIL: { send: async (x) => { sends.push(x); return { messageId: `<p${sends.length}@hub.test>` }; } } };
  const call = async (path, body, method = "POST") => { const r = await m.default.fetch(new Request("https://hub.example" + path, { method, headers: { Authorization: "Bearer cli-token", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }), env, { waitUntil: () => {} }); return { status: r.status, body: await r.json().catch(() => null) }; };
  return { sq, env, objs, sends, call, mod: m };
}
// The real CLI, against whichever world is current, over a local HTTP bridge to the Worker's fetch().
let cur = null;
const srv = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c); const body = Buffer.concat(chunks);
  try {
    const r = await cur.mod.default.fetch(new Request("https://hub.example" + req.url, { method: req.method, headers: { authorization: req.headers.authorization || "", "content-type": req.headers["content-type"] || "application/json" }, ...(body.length ? { body } : {}) }), cur.env, { waitUntil: () => {} });
    res.writeHead(r.status, { "content-type": r.headers.get("content-type") || "application/json" }); res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) { res.writeHead(500); res.end(JSON.stringify({ error: String(e?.message || e) })); }
});
await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
const cli = (args) => new Promise((ok) => {
  const p = spawn("bash", [CLI, ...args], { env: { ...process.env, MAILHUB_URL: `http://127.0.0.1:${srv.address().port}`, MAILHUB_TOKEN: "cli-token" }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d)); p.on("close", (code) => ok({ code, out, err }));
});
const parsed = async (x) => (x && x.raw ? await PostalMime.parse(x.raw) : {});
const count = (sq, t) => sq.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;

const TYPED = "Over to you: the request below.";
const QUOTED = [TYPED, "",
  "________________________________", "From: Venue Office <office@venue.example>", "Sent: 2026-12-09 11:30 UTC", "To: Front Desk <desk@brand8.example>", "Subject: Re: Records request", "",
  "Third, HTML only.", "See the form <https://records.example/x>", "",
  "________________________________", "From: Front Desk <desk@brand8.example>", "Sent: 2026-12-08 10:00 UTC", "To: office@venue.example", "Cc: City Clerk <clerk@city.example>", "Subject: Re: Records request", "",
  "Second, from us.", "",
  "________________________________", "From: Venue Office <office@venue.example>", "Sent: 2026-12-07 16:15 UTC", "To: Front Desk <desk@brand8.example>", "Subject: Records request", "",
  "First message.", "Line two."].join("\n");
try {
  { // mail reply --plain, through the CLI: the conversation under the text, to someone new, under a new subject
    const w = world(); cur = w;
    const r = await cli(["reply", M3, "--plain", "--to", "records@office.example", "--subject", "Records request: handing over", "--body", TYPED]);
    const s = w.sends[0] || {};
    check(r.code === 0 && w.sends.length === 1, `the reply goes (exit ${r.code}, ${w.sends.length} sent; ${r.out.trim().slice(0, 120)} ${r.err.trim().slice(0, 120)})`);
    check(s.text === QUOTED, "its text is what was typed, then the conversation, Outlook style, newest first" + (s.text === QUOTED ? "" : `:\n${String(s.text)}`));
    const t = String(s.text || "");
    check(t.indexOf("Third,") < t.indexOf("Second,") && t.indexOf("Second,") < t.indexOf("First message."), "the message answered first, then each one before it, newest first");
    check(!t.includes("Fourth") && !t.includes("Another conversation"), "nothing after the message answered, nothing from another conversation");
    check((t.match(/^_{32}$/gm) || []).length === 3, "the first message, stored twice (it reached two of our addresses), is quoted once");
    check(t.includes("See the form <https://records.example/x>") && !/<p>|<b>/.test(t), "an HTML-only message is read as text, its link's address kept");
    check(s.html === undefined && s.attachments === undefined, `plain text only, and none of their files goes (html ${typeof s.html}, attachments ${JSON.stringify(s.attachments)})`);
    check(JSON.stringify(s.to) === '["records@office.example"]' && s.cc === undefined, `--to replaces the recipients: the sender is not on it (${JSON.stringify(s.to)} cc ${JSON.stringify(s.cc)})`);
    check(s.subject === "Records request: handing over" && s.headers?.["In-Reply-To"] === "<m3@venue.example>", `--subject replaces the subject and the reply still threads under the one it answers (${s.subject}, ${JSON.stringify(s.headers)})`);
    const row = w.sq.prepare("SELECT body_text, thread_id FROM messages WHERE direction = 'out' AND id NOT IN (?) ORDER BY created_at DESC LIMIT 1").get(M2);
    check(row && row.body_text === QUOTED && row.thread_id === "t1", "the Sent copy holds the same text, in the same conversation");
  }
  { // --dry-run: the hub's own text, quote included, and nothing sent, stored, read, claimed or scheduled
    const w = world(); cur = w;
    const snap = () => JSON.stringify({ sends: w.sends.length, objs: w.objs.size, msgs: count(w.sq, "messages"), ev: count(w.sq, "events"), claims: count(w.sq, "send_claims"), sched: count(w.sq, "scheduled_actions"), drafts: count(w.sq, "drafts"), t1: w.sq.prepare("SELECT unread, state, last_message_at, message_count FROM threads WHERE id = 't1'").get() });
    const before = snap();
    const r = await cli(["reply", M3, "--plain", "--to", "records@office.example", "--subject", "Records request: handing over", "--body", TYPED, "--dry-run"]);
    check(r.code === 0 && /^DRY RUN, nothing sent/m.test(r.out) && /^To: {6}records@office\.example$/m.test(r.out) && /^Subject: Records request: handing over$/m.test(r.out), `the dry run prints the From, To and Subject (exit ${r.code})` + (r.code === 0 ? "" : `:\n${r.out}${r.err}`));
    check(r.out.includes("-".repeat(78) + "\n" + QUOTED + "\n" + "-".repeat(78)), "and the whole text it would send, the quoted conversation included");
    const pv = await w.call(`/api/messages/${M3}/reply/preview`, { mode: "one", text: TYPED, plain: true, quote_thread: true, to: ["records@office.example"], idempotency_key: "dryrun-key-0001" });
    check(pv.status === 200 && pv.body?.dry_run === true && pv.body.text === QUOTED && pv.body.has_html === false, `/reply/preview returns that text (${pv.status} ${JSON.stringify(pv.body).slice(0, 100)})`);
    const after = snap();
    check(after === before, `a dry run sends, stores, marks read, claims and schedules nothing (${before} -> ${after})`);
  }
  { // each message but the oldest is quoted as its own words, cut where its quoted history starts (the client's quoteSplitText rule):
    // their A (quoting mail from outside the thread), our B quoting A Outlook style, their C quoting B under "On … wrote:" and "> " lines
    const w = world();
    const thr = w.sq.prepare("INSERT INTO threads (id, subject_norm, participants, last_message_at, message_count, state, unread) VALUES (?, ?, '[\"office@venue.example\"]', ?, 1, 'inbox', 1)");
    const add = w.sq.prepare("INSERT INTO messages (id, thread_id, direction, identity, from_addr, from_name, to_addrs, cc_addrs, subject, message_id, body_text, body_html, date_hdr, created_at) VALUES (?, ?, ?, 'desk@brand8.example', ?, ?, ?, '[]', ?, ?, ?, NULL, ?, ?)");
    const inb = (id, t, subj, mid, text, at) => add.run(id, t, "in", "office@venue.example", "Venue Office", ME, subj, mid, text, at, at);
    const out = (id, t, subj, mid, text, at) => add.run(id, t, "out", "desk@brand8.example", "Front Desk", '[{"address":"office@venue.example","name":""}]', subj, mid, text, at, at);
    const A5 = "a5a5a5a5-a5a5-4a5a-8a5a-a5a5a5a5a5a5", B5 = "b5b5b5b5-b5b5-4b5b-8b5b-b5b5b5b5b5b5", C5 = "c5c5c5c5-c5c5-4c5c-8c5c-c5c5c5c5c5c5";
    const A_TEXT = "Alpha original question about the permit.\n\nOn Tue, Nov 3, 2026 at 9:00 AM Other Desk <other@elsewhere.example> wrote:\n> Outside-the-thread phrase kappa.";
    const A_HDR = "________________________________\nFrom: Venue Office <office@venue.example>\nSent: 2026-11-10 09:00 UTC\nTo: Front Desk <desk@brand8.example>\nSubject: Permit question";
    const B_TEXT = `Bravo answer from us.\n\n${A_HDR}\n\n${A_TEXT}\n`;
    const C_TEXT = ["Charlie reply words, see below.", "", "On Wed, Nov 11, 2026 at 10:00 AM Front Desk <desk@brand8.example> wrote:", ...B_TEXT.trim().split("\n").map((l) => (l.startsWith(">") ? ">" + l : l ? "> " + l : ">")), ""].join("\r\n");   // a Gmail reply, CRLF
    thr.run("t5", "permit question", "2026-11-11T15:00:00.000Z");
    inb(A5, "t5", "Permit question", "<a5@venue.example>", A_TEXT, "2026-11-10T09:00:00.000Z");
    out(B5, "t5", "Re: Permit question", "<b5@brand8.example>", B_TEXT, "2026-11-10T12:00:00.000Z");
    inb(C5, "t5", "Re: Permit question", "<c5@venue.example>", C_TEXT, "2026-11-11T15:00:00.000Z");
    const r = await w.call(`/api/messages/${C5}/reply`, { mode: "one", text: "Passing this on.", plain: true, quote_thread: true, to: ["records@office.example"] });
    const t = String((w.sends[0] || {}).text || ""), n = (x) => t.split(x).length - 1;
    const WANT = ["Passing this on.", "",
      "________________________________", "From: Venue Office <office@venue.example>", "Sent: 2026-11-11 15:00 UTC", "To: Front Desk <desk@brand8.example>", "Subject: Re: Permit question", "", "Charlie reply words, see below.", "",
      "________________________________", "From: Front Desk <desk@brand8.example>", "Sent: 2026-11-10 12:00 UTC", "To: office@venue.example", "Subject: Re: Permit question", "", "Bravo answer from us.", "",
      A_HDR, "", A_TEXT].join("\n");
    check(r.status === 200 && t === WANT, `C's own words, B's own words, then A whole: each history is quoted once` + (t === WANT ? "" : `:\n${t}`));
    check(n("Charlie reply words") === 1 && n("Bravo answer from us") === 1 && n("Alpha original question") === 1, `each message's own words appear once (C ${n("Charlie reply words")}, B ${n("Bravo answer from us")}, A ${n("Alpha original question")})`);
    check(n("Outside-the-thread phrase kappa") === 1 && n("Other Desk <other@elsewhere.example> wrote:") === 1, "the oldest message quoted keeps its own quote of mail from outside the thread, once");
    check(!/^>/m.test(t.slice(0, t.indexOf("Alpha original question"))), "no \"> \" line is left above the oldest message");
    // an inline answer (text after the "> " lines) is not cut; a forward is not cut; nor a message with nothing of its own above its quote
    const E1 = "e1e1e1e1-e1e1-4e1e-8e1e-e1e1e1e1e1e1", E2 = "e2e2e2e2-e2e2-4e2e-8e2e-e2e2e2e2e2e2", F1 = "f1f1f1f1-f1f1-4f1f-8f1f-f1f1f1f1f1f1", F2 = "f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2";
    const D1 = "d1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1", D2 = "d2d2d2d2-d2d2-4d2d-8d2d-d2d2d2d2d2d2";
    const E2_TEXT = "Answers inline below.\n\nOn Thu, Nov 12, 2026 at 8:00 AM Venue Office <office@venue.example> wrote:\n> Echo question one?\nInline answer one.\n> Echo question two?\nInline answer two.";
    const F2_TEXT = "Foxtrot note for you.\n\n________________________________\nFrom: Other Desk <other@elsewhere.example>\nSent: 2026-11-01 08:00 UTC\nTo: Front Desk <desk@brand8.example>\nSubject: Site plan\n\nForwarded body golf.";
    const D2_TEXT = "On Fri, Nov 13, 2026 at 7:00 AM Front Desk <desk@brand8.example> wrote:\n> Hotel first line.";
    thr.run("t6", "two questions", "2026-11-12T13:00:00.000Z"); inb(E1, "t6", "Two questions", "<e1@venue.example>", "Echo question one?\nEcho question two?", "2026-11-12T13:00:00.000Z"); out(E2, "t6", "Re: Two questions", "<e2@brand8.example>", E2_TEXT, "2026-11-12T14:00:00.000Z");
    thr.run("t7", "site plan", "2026-11-02T08:00:00.000Z"); inb(F1, "t7", "Site plan", "<f1@venue.example>", "Foxtrot start.", "2026-11-01T09:00:00.000Z"); out(F2, "t7", "Fwd: Site plan", "<f2@brand8.example>", F2_TEXT, "2026-11-02T08:00:00.000Z");
    thr.run("t8", "hotel", "2026-11-13T13:00:00.000Z"); out(D1, "t8", "Hotel", "<d1@brand8.example>", "Hotel first line.", "2026-11-13T11:00:00.000Z"); inb(D2, "t8", "Re: Hotel", "<d2@venue.example>", D2_TEXT, "2026-11-13T13:00:00.000Z");
    // the message answered's whole text, straight under its Subject line and straight over the next (older) block
    const whole = async (id, subj, text) => { const k = w.sends.length; await w.call(`/api/messages/${id}/reply`, { mode: "one", text: "On.", plain: true, quote_thread: true }); const s = String((w.sends[k] || {}).text || ""); return s.includes(`\nSubject: ${subj}\n\n${text}\n\n${"_".repeat(32)}\n`) ? "" : `:\n${s}`; };
    let x = await whole(E2, "Re: Two questions", E2_TEXT); check(!x, `an inline answer, text after its "> " lines, is quoted whole${x}`);
    x = await whole(F2, "Fwd: Site plan", F2_TEXT); check(!x, `a forward (Fwd:) is quoted whole, the mail it forwards included${x}`);
    x = await whole(D2, "Re: Hotel", D2_TEXT); check(!x, `a message with nothing of its own above its quote is quoted whole${x}`);
  }
  { // --no-quote, and a plain reply that does not ask for the quote, go exactly as before
    const w = world(); cur = w;
    const r = await cli(["reply", M3, "--plain", "--no-quote", "--body", "Just this."]);
    const s = w.sends[0] || {};
    check(r.code === 0 && s.text === "Just this." && s.html === undefined && JSON.stringify(s.to) === '["office@venue.example"]' && s.subject === "Re: Records request", `--no-quote sends the text alone, to the sender, under "Re:" (${JSON.stringify(s).slice(0, 200)})`);
    const r2 = await cli(["reply", M3, "--body", "No letterhead here."]);
    const s2 = w.sends[1] || {};
    check(r2.code === 0 && s2.text === "No letterhead here.", `a reply without --plain asks for no quote: the text alone, as before (${JSON.stringify(s2.text)})`);
  }
  { // the hub refuses the quote on a reply that would carry HTML: the letterhead's frame, or HTML of its own
    const w = world(); cur = w;
    const a = await w.call(`/api/messages/${M3}/reply`, { text: "x", quote_thread: true, from: "support@brand.example" });
    const b = await w.call(`/api/messages/${M3}/reply`, { text: "x", quote_thread: true, plain: true, html: "<p>x</p>" });
    check(a.status === 400 && b.status === 400 && w.sends.length === 0, `quote_thread without plain, or with html, is refused and nothing goes (${a.status} ${a.body?.error}; ${b.status})`);
  }
  { // forward: --cc, --name, --plain, --no-attachments through the CLI; the pictures its HTML shows still go, the file does not
    const w = world(); cur = w;
    const r = await cli(["forward", MF, "--to", "pat@friend.example", "--cc", "sam@friend.example", "--from", "support@brand.example", "--name", "Brand Desk", "--plain", "--no-attachments", "--body", "See below."]);
    const m = await parsed(w.sends[0]); const html = String(m.html || "");
    check(r.code === 0 && w.sends.length === 2 && w.sends.map((x) => x.to).join() === "pat@friend.example,sam@friend.example", `the forward goes to the To and the Cc (exit ${r.code}, envelopes ${w.sends.map((x) => x.to).join()}; ${r.out.trim().slice(0, 120)})`);
    check(m.from?.name === "Brand Desk" && m.from?.address === "support@brand.example" && (m.cc || []).some((x) => x.address === "sam@friend.example"), `--name is the From's name, and Cc is in the headers (${JSON.stringify(m.from)} ${JSON.stringify(m.cc)})`);
    check(!html.includes(LOGO) && html.includes("Forwarded message") && String(m.text || "").startsWith("See below."), "--plain: no letterhead around the forward");
    const names = (m.attachments || []).map((x) => `${x.filename}:${x.disposition}`);
    check(names.join() === "logo.png:inline", `--no-attachments: the file stays behind, the picture its HTML shows still goes (${names.join()})`);
    const fr = await w.call(`/api/messages/${M1}/forward`, { to: ["pat@friend.example"], cc: ["sam@friend.example"], no_attachments: true });
    const s = w.sends[2] || {};
    check(fr.status === 200 && s.attachments === undefined && JSON.stringify(s.cc) === '["sam@friend.example"]' && String(s.text || "").includes("First message."), `a text-only original forwarded with no_attachments goes with no file (${fr.status} ${JSON.stringify(s.attachments)})`);
    const fr2 = await w.call(`/api/messages/${M1}/forward`, { to: ["pat@friend.example"] });
    const m2 = await parsed(w.sends[3]);
    check(fr2.status === 200 && (m2.attachments || []).some((x) => x.filename === "request.pdf"), "without it, the original's file goes, as before");
  }
  { // what the app and the other callers send is untouched: each reply that does not ask for the quote, as the Worker sent it before
    const cases = [
      ["the app's plain reply, its own quote built into the text", M3, { text: "Typed.\n\nOn 12/9/2026, 11:30:00 AM, Venue Office wrote:\n> Third", mode: "one", from: "desk@brand8.example", from_name: "Front Desk", attachments: [], plain: true }],
      ["the app's reply from a domain with no letterhead, plain unset", M3, { text: "Typed.", mode: "all", from: "desk@brand8.example", from_name: "", attachments: [], plain: false }],
      ["the app's letterhead reply with text selected (quote)", M3, { text: "Typed.", mode: "one", from: "support@brand.example", from_name: "Brand Support", attachments: [], plain: false, quote: "Third, HTML only." }],
      ["the CLI's --plain --no-quote reply with --to and --subject", M1, { mode: "one", text: "Typed.", plain: true, to: ["records@office.example"], subject: "New subject" }],
    ];
    for (const [what, id, body] of cases) {
      const w = world(); const r = await w.call(`/api/messages/${id}/reply`, body); const s = w.sends[0] || {};
      check(r.status === 200 && w.sends.length === 1 && s.text === body.text && !String(s.text).includes("_".repeat(32)), `${what}: the text goes as given (${r.status})`);
      if (body.quote) check((s.html || "").includes(LOGO) && (s.html || "").includes("wrote:"), `${what}: still framed, quoting in its frame`);
      if (base) {
        const b = world(base); const rb = await b.call(`/api/messages/${id}/reply`, body);
        check(rb.status === r.status && JSON.stringify(b.sends) === JSON.stringify(w.sends), `${what}: the same bytes as the Worker before the change`);
      }
    }
    if (!base) console.log("note THREADQUOTE_BASE not set: the replies above were checked field by field, not against the Worker before the change");
  }
} catch (e) { check(false, "threw: " + String(e?.stack || e).split("\n").slice(0, 3).join(" | ")); }
srv.close();
console.log(fails.length ? `\n${fails.length} FAILED` : "\nall thread-quote checks passed");
process.exit(fails.length ? 1 : 0);
