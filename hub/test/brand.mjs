#!/usr/bin/env node
// EXECUTION test: the letterhead. The real Worker over the real migrations in SQLite, a fake R2 and a fake send
// binding, through the real fetch(). Checks that a send from an address on a branded domain (BRANDS in wrangler.toml) goes out with
// its HTML part wrapped in the frame, the text escaped and the plain-text part as written; that a send from any other domain carries
// nothing extra; that `plain` skips the frame; that Markdown HTML is framed too; that a reply quotes the mail it answers under
// "On …, X wrote:" and keeps its threading headers; the original's HTML as light HTML (links, bold, breaks kept; styles, scripts,
// pictures, handlers and stray closing tags gone), a text-only original escaped as before; that the Sent copy holds
// the framed HTML; that the frame carries no dark-mode rule or filter;
// and that /api/me names the domains. Now the frame is the letter Brandseven's own emails use (logo alone on a
// 560 px card, no wordmark, rule or footer), with nothing added to what was written: no sign-off (the sender signs their own).
// CONTROL: BRAND_SRC=<the Worker before the change> fails at the first check. Usage: node test/brand.mjs (exit 1 on any failure)
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, writeFileSync, unlinkSync } from "node:fs";

const HUB = new URL("../", import.meta.url).pathname;
const fails = [];
const check = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fails.push(m); };
const statements = (sql) => { const out = []; let buf = ""; for (const part of sql.split(";")) { buf += part + ";"; if ((buf.match(/\bBEGIN\b/gi) || []).length === (buf.match(/\bEND\b/gi) || []).length) { const t = buf.trim(); if (t && t !== ";") out.push(t); buf = ""; } } const t = buf.trim(); if (t && t !== ";") out.push(t); return out; };
const decomment = (sql) => { let out = "", q = false; for (let i = 0; i < sql.length; i++) { const c = sql[i]; if (c === "'") { q = !q; out += c; continue; } if (!q && c === "-" && sql[i + 1] === "-") { while (i < sql.length && sql[i] !== "\n") i++; out += "\n"; continue; } out += c; } return out; };
function buildDb() { const sq = new DatabaseSync(":memory:"); for (const f of readdirSync(HUB + "migrations").sort()) for (const st of statements(decomment(readFileSync(HUB + "migrations/" + f, "utf8")))) { try { sq.exec(st); } catch (_) {} } return sq; }
const d1 = (sq) => { const run = (sql, p, kind) => { const st = sq.prepare(sql); return kind === "all" ? { results: st.all(...p) } : kind === "first" ? (st.get(...p) ?? null) : { meta: { changes: Number(st.run(...p).changes) } }; };
  return { prepare(sql) { const mk = (p) => ({ bind: (...a) => mk(a.map((v) => (v === undefined ? null : v))), all: async () => run(sql, p, "all"), first: async () => run(sql, p, "first"), run: async () => run(sql, p, "run") }); return mk([]); },
    batch: async (xs) => { sq.exec("SAVEPOINT b"); try { const out = []; for (const x of xs) out.push(await x.run()); sq.exec("RELEASE b"); return out; } catch (e) { sq.exec("ROLLBACK TO b"); sq.exec("RELEASE b"); throw e; } } }; };
const SRC = readFileSync(process.env.BRAND_SRC || HUB + "src/index.js", "utf8")
  .replace(/^import \{ EmailMessage \} from "cloudflare:email";$/m, "const EmailMessage = class { constructor(f, t, r) { this.from = f; this.to = t; this.raw = r; } };")
  .replace(/^import \{ connect \} from "cloudflare:sockets";$/m, 'const connect = () => { throw new Error("no sockets"); };')
  .replace(/^import (\w+) from "\.\/[^"]+\.(html|webmanifest)";$/gm, 'const $1 = "";')
  .replace(/^import (\w+) from "\.\/client\/[^"]+\.js";$/gm, 'const $1 = "";');
const tmp = `${HUB}test/_brand_worker.mjs`; writeFileSync(tmp, SRC);
let mod; try { mod = await import(tmp); } finally { unlinkSync(tmp); }

const LOGO = "https://domain7.example/assets/logo_email.png";
function world() {
  const sq = buildDb(); const objs = new Map(); const sends = [];
  sq.prepare("INSERT INTO identities (email, display_name, is_active, domain) VALUES ('sam@domain2.example', 'Sam', 1, 'domain2.example')").run();
  sq.prepare("INSERT INTO identities (email, display_name, is_active, domain) VALUES ('support@domain7.example', 'Brandseven Support', 1, 'domain7.example')").run();
  const env = { DB: d1(sq), CLI_TOKEN: "cli-token", DOMAINS: "domain2.example,domain7.example",
    BRANDS: JSON.stringify({ "domain7.example": { name: "Brandseven", logo: LOGO } }),
    STORE: { put: async (k, v) => { objs.set(k, v); }, get: async (k) => (objs.has(k) ? { body: objs.get(k), arrayBuffer: async () => new ArrayBuffer(0) } : null), list: async () => ({ objects: [], truncated: false }), delete: async (k) => { objs.delete(k); } },
    EMAIL: { send: async (m) => { sends.push(m); return { messageId: `<p${sends.length}@hub.test>` }; } } };
  const call = async (path, body, method = "POST") => { const r = await mod.default.fetch(new Request("https://hub.example" + path, { method, headers: { Authorization: "Bearer cli-token", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }), env, { waitUntil: () => {} }); return { status: r.status, body: await r.json().catch(() => null) }; };
  return { sq, env, sends, objs, call };
}

{ // a send from a branded address: the frame around the escaped text; the plain-text part as written
  const w = world();
  const text = "Hi <Steve> & co,\nIt works now.\n\nSam";
  const r = await w.call("/api/send", { from: "support@domain7.example", to: ["steve@example.com"], subject: "Re: setup", text });
  check(r.status === 200 && w.sends.length === 1, `the send goes (${r.status})`);
  const m = w.sends[0] || {};
  check(typeof m.html === "string" && m.html.includes(LOGO) && m.html.includes("max-width:560px") && m.html.includes("background-color:#f5f5fe"), "its HTML part carries the Brandseven letter (logo, 560 px card, the letter's page colour)");
  check(!(m.html || "").includes(">Brandseven<") && !/border-bottom:3px/.test(m.html || ""), "no wordmark and no coloured rule under the logo");
  check(!/prefers-color-scheme/i.test(m.html || "") && !/\bfilter\s*:/i.test(m.html || ""), "no dark-mode rule and no filter in the frame: the logo stays yellow on the white card in dark mode too");
  if (process.env.BRAND_DUMP) writeFileSync(process.env.BRAND_DUMP, m.html || "");   // the framed HTML, for a render check outside this test
  check((m.html || "").includes("Hi &lt;Steve&gt; &amp; co,<br>It works now.<br><br>Sam"), "the text inside is escaped, line breaks kept");
  check(!/Have more questions|&copy;/.test(m.html || ""), "no footer line and no copyright line");
  check(m.text === text, "the plain-text part is exactly what was written");
  check(m.from && m.from.email === "support@domain7.example" && m.from.name === "Brandseven Support", `From keeps the identity's name (${JSON.stringify(m.from)})`);
  const row = w.sq.prepare("SELECT body_html, body_text FROM messages WHERE direction = 'out' ORDER BY created_at DESC LIMIT 1").get();
  check(row && row.body_html.includes(LOGO) && row.body_text === text, "the Sent copy holds the framed HTML and the written text");
}
{ // nothing is added: an unsigned letter goes as written; a sign-off "Thanks!\nSam" is two lines
  const w = world();
  const text = "Hi Steve,\n\nIt works now.";
  const r = await w.call("/api/send", { from: "support@domain7.example", to: ["steve@example.com"], subject: "Fixed", text });
  const m = w.sends[0] || {}; const h = m.html || "";
  check(r.status === 200 && m.text === text && !/Thanks!|>Sam</.test(h), `an unsigned letter gets no sign-off in either part (${JSON.stringify(m.text)})`);
  const r2 = await w.call("/api/send", { from: "support@domain7.example", to: ["steve@example.com"], subject: "Signed", text: "All done.\n\nThanks!\nSam" });
  const m2 = w.sends[1] || {}; const h2 = m2.html || "";
  check(r2.status === 200 && m2.text === "All done.\n\nThanks!\nSam" && h2.includes("All done.<br><br>Thanks!<br>Sam") && (h2.match(/Thanks!/g) || []).length === 1, "the user's own \"Thanks!\" / \"Sam\" shows once, on two lines");
}
{ // web addresses in a branded plain-text send become links; text around them still escaped; punctuation stays outside
  const w = world();
  // example.com, not the brand's own domain: the public copy renames that to a .example one, which the linker does not take as a domain
  const text = "Get it: https://example.com/app/id123.\nOn Android? Join at example.com/android.\nMail sam@example.com, <b> & co.";
  const r = await w.call("/api/send", { from: "hello@domain7.example", to: ["c@example.com"], subject: "App", text });
  const h = (w.sends[0] || {}).html || "";
  check(r.status === 200 && h.includes('Get it: <a href="https://example.com/app/id123">https://example.com/app/id123</a>.<br>'), "an https address is a link, its full stop outside it");
  check(h.includes('Join at <a href="https://example.com/android">example.com/android</a>.<br>'), "a bare domain with a path is a link to https://");
  check(h.includes("Mail sam@example.com, &lt;b&gt; &amp; co.") && !h.includes('href="https://example.com,'), "an email address is not linked and the text around is escaped");
  check(((w.sends[0] || {}).text) === text, "the plain-text part is still exactly what was written");
}
{ // a send from another of the user's domains: nothing added
  const w = world();
  const r = await w.call("/api/send", { from: "sam@domain2.example", to: ["friend@example.com"], subject: "Dinner", text: "Thursday?" });
  const m = w.sends[0] || {};
  check(r.status === 200 && m.text === "Thursday?" && m.html === undefined, `domain2.example goes out as before: text only, no HTML part (${r.status}, html ${typeof m.html})`);
}
{ // plain: the frame is skipped on purpose
  const w = world();
  const r = await w.call("/api/send", { from: "support@domain7.example", to: ["steve@example.com"], subject: "Quick one", text: "Just me.", plain: true });
  const m = w.sends[0] || {};
  check(r.status === 200 && m.html === undefined && m.text === "Just me.", `plain sends it bare (${r.status}, html ${typeof m.html})`);
}
{ // Markdown HTML from the client is framed, not replaced
  const w = world();
  const r = await w.call("/api/send", { from: "support@domain7.example", to: ["steve@example.com"], subject: "Steps", text: "1. open\n2. tap", html: "<ol><li>open</li><li>tap</li></ol>" });
  const m = w.sends[0] || {};
  check(r.status === 200 && (m.html || "").includes("<ol><li>open</li><li>tap</li></ol>") && (m.html || "").includes(LOGO), "the client's HTML sits inside the frame");
}
{ // a reply quotes the customer's mail (its HTML as light HTML) and keeps its threading headers
  const w = world();
  w.sq.prepare("INSERT INTO threads (id, subject_norm, participants, last_message_at, message_count, state, unread) VALUES ('t1', 'setup', '[\"steve@example.com\"]', '2026-10-22T14:35:09.000Z', 1, 'inbox', 1)").run();
  // what Gmail sends: the text part flattens the link to `LinkedIn <https://…>` and bold to `*Steve*`; the HTML part has them, plus a
  // tracking pixel, a style block, a script, a javascript: link with a handler, a stray </td></tr></table> and an unclosed div
  const HTML = '<div dir="ltr">Does it work with &lt;two&gt; batteries?<div>Thanks</div><div><br></div><div><b>Steve</b><br>Ops lead<br><a href="https://www.linkedin.com/in/steve/" target="_blank" style="color:red">LinkedIn</a><img src="https://t.example/open.gif" width="1" height="1"><style>.x{color:red}</style></div><table><tr><td>cell</td></tr></table></div></td></tr></table><script>alert(1)</script><a href="javascript:alert(1)" onclick="x()">bad</a><div>unclosed';
  w.sq.prepare("INSERT INTO messages (id, thread_id, direction, identity, from_addr, from_name, to_addrs, subject, message_id, body_text, body_html, date_hdr, created_at) VALUES ('11111111-1111-4111-8111-111111111111', 't1', 'in', 'support@domain7.example', 'steve@example.com', 'Steve', '[{\"address\":\"support@domain7.example\",\"name\":\"\"}]', 'setup', '<orig-1@example.com>', 'Does it work with <two> batteries?\nThanks\n\n*Steve*\nOps lead\nLinkedIn <https://www.linkedin.com/in/steve/>', ?, '2026-10-22T14:35:09.000Z', '2026-10-22T14:35:10.000Z')").run(HTML);
  w.sq.prepare("INSERT INTO messages (id, thread_id, direction, identity, from_addr, from_name, to_addrs, subject, message_id, body_text, date_hdr, created_at) VALUES ('22222222-2222-4222-8222-222222222222', 't1', 'in', 'support@domain7.example', 'steve@example.com', 'Steve', '[{\"address\":\"support@domain7.example\",\"name\":\"\"}]', 'setup', '<orig-2@example.com>', 'Text only.\nSee https://example.com/x', '2026-10-22T15:00:00.000Z', '2026-10-22T15:00:01.000Z')").run();
  const r = await w.call("/api/messages/11111111-1111-4111-8111-111111111111/reply", { from: "support@domain7.example", text: "Yes, both." });
  const m = w.sends[0] || {}; const h = m.html || "";
  check(r.status === 200 && w.sends.length === 1, `the reply goes (${r.status} ${JSON.stringify(r.body).slice(0, 120)})`);
  check(h.includes("On 2026-10-22 14:35 UTC, Steve wrote:"), "it quotes under the customer's name and time");
  const q = h.slice(h.indexOf("wrote:"), h.lastIndexOf("</table>"));
  check(q.includes('<a href="https://www.linkedin.com/in/steve/">LinkedIn</a>'), "the quote keeps the customer's link, as a link, with only its href");
  check(q.includes("<b>Steve</b>") && q.includes("Does it work with &lt;two&gt; batteries?<div>Thanks</div>"), "and the bold, the paragraphs and the escaped text as written");
  check(!/<img|<style|<script|alert\(1\)|onclick|javascript:|color:red|target=/.test(q), "no picture, style, script, handler, javascript: link or inline style of theirs comes through");
  check(q.includes("<a>bad</a>") && q.includes("<div>unclosed</div>"), "a link with a bad scheme stays text, an unclosed div is closed");
  const n = (x) => (h.match(x) || []).length;
  check(n(/<table\b/g) === n(/<\/table>/g) && n(/<td\b/g) === n(/<\/td>/g) && n(/<tr\b/g) === n(/<\/tr>/g) && h.lastIndexOf("</table>") > h.indexOf("LinkedIn"), `the customer's stray </td></tr></table> did not close the letterhead's own table (tables ${n(/<table\b/g)}/${n(/<\/table>/g)}, cells ${n(/<td\b/g)}/${n(/<\/td>/g)}); the quote sits inside the card`);
  check(!/\*Steve\*|LinkedIn &lt;https/.test(h), "nothing of the flattened text part — no asterisks, no bracketed address");
  check(m.headers && m.headers["In-Reply-To"] === "<orig-1@example.com>", `In-Reply-To is the customer's Message-ID (${JSON.stringify(m.headers)})`);
  check(m.text === "Yes, both." && h.includes("Yes, both.</td>"), "the answer is the text part and the body of the frame");
  check(m.to && m.to[0] && (m.to[0].email || m.to[0]) === "steve@example.com", `the reply goes to the customer (${JSON.stringify(m.to)})`);
  const r2 = await w.call("/api/messages/22222222-2222-4222-8222-222222222222/reply", { from: "support@domain7.example", text: "Noted." });
  const h2 = (w.sends[1] || {}).html || "";
  check(r2.status === 200 && h2.includes("Text only.<br>See https://example.com/x"), "a text-only original is still quoted escaped, line breaks as <br>");
}
{ // a reply with text selected when Reply was pressed quotes that text alone, escaped, under the same line
  const w = world();
  w.sq.prepare("INSERT INTO threads (id, subject_norm, participants, last_message_at, message_count, state, unread) VALUES ('t1', 'setup', '[\"steve@example.com\"]', '2026-10-22T14:35:09.000Z', 1, 'inbox', 1)").run();
  const HTML = '<div dir="ltr">Does it work with &lt;two&gt; batteries?<div>Thanks</div><div><br></div><div><b>Steve</b><br>Ops lead<br><a href="https://www.linkedin.com/in/steve/" target="_blank" style="color:red">LinkedIn</a><img src="https://t.example/open.gif" width="1" height="1"><style>.x{color:red}</style></div><table><tr><td>cell</td></tr></table></div></td></tr></table><script>alert(1)</script><a href="javascript:alert(1)" onclick="x()">bad</a><div>unclosed';
  w.sq.prepare("INSERT INTO messages (id, thread_id, direction, identity, from_addr, from_name, to_addrs, subject, message_id, body_text, body_html, date_hdr, created_at) VALUES ('11111111-1111-4111-8111-111111111111', 't1', 'in', 'support@domain7.example', 'steve@example.com', 'Steve', '[{\"address\":\"support@domain7.example\",\"name\":\"\"}]', 'setup', '<orig-1@example.com>', 'Does it work with <two> batteries?\nThanks\n\n*Steve*\nOps lead\nLinkedIn <https://www.linkedin.com/in/steve/>', ?, '2026-10-22T14:35:09.000Z', '2026-10-22T14:35:10.000Z')").run(HTML);
  w.sq.prepare("INSERT INTO messages (id, thread_id, direction, identity, from_addr, from_name, to_addrs, subject, message_id, body_text, date_hdr, created_at) VALUES ('22222222-2222-4222-8222-222222222222', 't1', 'in', 'support@domain7.example', 'steve@example.com', 'Steve', '[{\"address\":\"support@domain7.example\",\"name\":\"\"}]', 'setup', '<orig-2@example.com>', 'Text only.\nSee https://example.com/x', '2026-10-22T15:00:00.000Z', '2026-10-22T15:00:01.000Z')").run();
  const r = await w.call("/api/messages/11111111-1111-4111-8111-111111111111/reply", { from: "support@domain7.example", text: "Yes, both.", quote: "Does it work with <two> batteries?" });
  const h = (w.sends[0] || {}).html || ""; const q = h.slice(h.indexOf("wrote:"), h.lastIndexOf("</table>"));
  check(r.status === 200 && h.includes("On 2026-10-22 14:35 UTC, Steve wrote:") && q.includes("Does it work with &lt;two&gt; batteries?"), `a reply with text selected quotes that text under the same line, escaped (${r.status})`);
  check(!q.includes("LinkedIn") && !q.includes("Ops lead") && !q.includes("Thanks"), "and nothing else of the mail");
  const r2 = await w.call("/api/messages/11111111-1111-4111-8111-111111111111/reply", { from: "support@domain7.example", text: "Again.", quote: "   " });
  const q2 = ((w.sends[1] || {}).html || ""); check(r2.status === 200 && q2.includes("LinkedIn"), "a blank selection quotes the whole mail, as before");
}
{ // the app learns which domains are branded
  const w = world();
  const r = await w.call("/api/me", null, "GET");
  check(r.status === 200 && Array.isArray(r.body?.brands) && r.body.brands.join() === "domain7.example", `/api/me names the branded domains (${JSON.stringify(r.body?.brands)})`);
}
{ // the domain8.example letter as wrangler.toml holds it: Brandseven's letter, the brand's logo in its corner at its own shape
  const toml = readFileSync(HUB + "wrangler.toml", "utf8"), raw = (toml.match(/^BRANDS = '''(.*)'''$/m) || toml.match(/^BRANDS = '(.*)'$/m) || [])[1];
  const all = JSON.parse(raw || "{}"), ss = all["domain8.example"] || {};
  check(!!ss.name && !!all["domain7.example"]?.logo?.startsWith("https://domain7.example/"), "wrangler.toml's BRANDS parses and holds both letters");
  // the entry is put on a test domain: the published tests name no address of a real domain but their own
  const w = world(); w.env.BRANDS = JSON.stringify({ "brand8.example": ss }); w.env.DOMAINS += ",brand8.example";
  w.sq.prepare("INSERT INTO identities (email, display_name, is_active, domain) VALUES ('hello@brand8.example', 'brandeight', 1, 'brand8.example')").run();
  const say = { from: "hello@brand8.example", to: ["sam@venue.example"], subject: "Feb dates", text: "Hi Sam,\nAdded." };
  check(ss.default === "off", "its letterhead is off unless a send asks for it");
  await w.call("/api/send", say);
  check(w.sends[0] && w.sends[0].html === undefined && w.sends[0].text === say.text, "a send that does not ask goes bare: no HTML part, the text as written");
  await w.call("/api/send", { ...say, letterhead: true, plain: true });
  check(w.sends[1] && w.sends[1].html === undefined, "plain wins over letterhead: true");
  await w.call("/api/send", { ...say, letterhead: true });
  const h = (w.sends[2] || {}).html || "", bp = (await (async () => { const v = world(); await v.call("/api/send", { from: "support@domain7.example", to: ["sam@venue.example"], subject: "Feb dates", text: "Hi Sam,\nAdded." }); return (v.sends[0] || {}).html || ""; })());
  const img = `<img src="${ss.logo}" alt="${ss.name}" width="${ss.logoWidth}" height="${ss.logoHeight}" style="display:block;width:${ss.logoWidth}px;height:${ss.logoHeight}px;margin:0 0 20px">`;
  check(!!ss.logoWidth && h.includes(img), "letterhead: true: the logo opens the letter alone, at its own width and height");
  check(h.replace(img, "") === bp.replace(/<img [^>]*>/, ""), "and everything else is Brandseven's letter, character for character");
  // the reply route hands its fields over one by one: letterhead must reach the frame there too, and its absence leave the reply bare
  w.sq.prepare("INSERT INTO threads (id, subject_norm, participants, last_message_at, message_count, state, unread) VALUES ('t9', 'feb shows', '[\"sam@venue.example\"]', '2026-12-28T17:05:00.000Z', 1, 'inbox', 1)").run();
  w.sq.prepare("INSERT INTO messages (id, thread_id, direction, identity, from_addr, from_name, to_addrs, subject, message_id, body_text, date_hdr, created_at) VALUES ('99999999-9999-4999-8999-999999999999', 't9', 'in', 'hello@brand8.example', 'sam@venue.example', 'Sam', '[{\"address\":\"hello@brand8.example\",\"name\":\"\"}]', 'Feb shows', '<feb-1@venue.example>', 'Can you add the late slot?', '2026-12-28T17:05:00.000Z', '2026-12-28T17:05:01.000Z')").run();
  await w.call("/api/messages/99999999-9999-4999-8999-999999999999/reply", { from: "hello@brand8.example", text: "Added." });
  check(w.sends[3] && w.sends[3].html === undefined, "a reply that does not ask goes bare");
  await w.call("/api/messages/99999999-9999-4999-8999-999999999999/reply", { from: "hello@brand8.example", text: "Added.", letterhead: true });
  check(w.sends[4] && (w.sends[4].html || "").includes(img) && (w.sends[4].html || "").includes("Can you add the late slot?"), "a reply with letterhead: true is framed and quotes the mail it answers");
  await w.call("/api/messages/99999999-9999-4999-8999-999999999999/forward", { from: "hello@brand8.example", to: ["pat@friend.example"], text: "FYI" });
  await w.call("/api/messages/99999999-9999-4999-8999-999999999999/forward", { from: "hello@brand8.example", to: ["pat@friend.example"], text: "FYI", letterhead: true });
  check(w.sends.length === 7 && !(w.sends[5].html || "").includes(img) && (w.sends[6].html || "").includes(img), "a forward is framed only with letterhead: true");
  const me = await w.call("/api/me", null, "GET");
  check(JSON.stringify(me.body?.brands_off) === '["brand8.example"]' && (me.body?.brands || []).includes("brand8.example"), `/api/me names it among the brands and in brands_off (${JSON.stringify(me.body?.brands_off)})`);
}
{ // a brand that restyles the letter: every theme key drawn, from a fixture that sets them all
  const ss = { name: "Brand", logo: "https://brand.example/logo.png", logoWidth: 60, logoHeight: 40, wordmark: "brandname", wordmarkFont: "Georgia,serif",
    tagline: "A tagline.", taglineFont: "'Courier New',monospace", page: "#e8f0fa", card: "#fffef9", ink: "#1a1a1a", muted: "#6b6b6b", rule: "#e3e3e3",
    bar: "#e8f0fa", border: "2px solid #1a1a1a", shadow: "6px 6px 0 #1a1a1a", radius: 8, font: "Georgia,serif", size: 17,
    stripe: ["#e63946", "#f4a261", "#2a9d8f", "#457b9d"], stripeBand: 4 };
  const w = world(); w.env.BRANDS = JSON.stringify({ "brand8.example": ss }); w.env.DOMAINS += ",brand8.example";
  w.sq.prepare("INSERT INTO identities (email, display_name, is_active, domain) VALUES ('hello@brand8.example', 'brandeight', 1, 'brand8.example')").run();
  const r = await w.call("/api/send", { from: "hello@brand8.example", to: ["sam@venue.example"], subject: "Feb dates", text: "Hi Sam,\nAdded.\n\nSam" });
  const h = (w.sends[0] || {}).html || "";
  check(r.status === 200 && h.includes(`background-color:${ss.page}`) && h.includes(`background-color:${ss.card}`), `the page and the card take the brand's colours (${r.status})`);
  check(h.includes(`border:${ss.border}`) && h.includes(`box-shadow:${ss.shadow}`) && h.includes(`border-radius:${ss.radius}px`), "the card's outline, hard shadow and corners");
  check(h.includes(`>${ss.wordmark}</div>`) && h.includes(`>${ss.tagline}</div>`) && h.includes(`font-family:${ss.wordmarkFont}`) && h.includes(`font-family:${ss.taglineFont}`), "the wordmark and the tagline in their fonts beside the logo");
  check(h.includes(`src="${ss.logo}"`) && h.includes(`width="${ss.logoWidth}" height="${ss.logoHeight}"`), "the logo at its own size");
  check((ss.stripe || []).length > 0 && ss.stripe.every((c) => h.includes(`bgcolor="${c}" style="height:${ss.stripeBand}px;background-color:${c}`)), "every band of the stripe, as table cells with bgcolor");
  check(h.includes(`color:${ss.ink};font-size:${ss.size}px;line-height:1.6;font-family:${ss.font}">Hi Sam,<br>Added.<br><br>Sam`), "the letter in the brand's ink, size and font, set on its own cell");
  const w2 = world(); w2.env.BRANDS = JSON.stringify({ "domain7.example": { name: "B7", logo: LOGO, page: "red", card: "#fff;x", border: "1px solid red;background:url(https://t.example/p)",
    shadow: "0 0 0 #000) url(x", font: 'Georgia" onload="x', wordmark: "<b>B7</b>", stripe: ["#e63946", "url(x)", "#zzz"], radius: "99", logoWidth: 9999 } });
  await w2.call("/api/send", { from: "support@domain7.example", to: ["steve@example.com"], subject: "x", text: "y" });
  const h2 = (w2.sends[0] || {}).html || "";
  check(h2.includes("background-color:#f5f5fe") && h2.includes("background-color:#ffffff") && !/url\(|onload|;x|border:1px/.test(h2), "a value that is not a colour or a plain CSS phrase is left out, never written into a style");
  check(h2.includes("&lt;b&gt;B7&lt;/b&gt;") && (h2.match(/bgcolor="/g) || []).length === 1 && h2.includes("border-radius:12px") && h2.includes('width="240"'), "the wordmark is escaped, a bad stripe colour dropped, a size kept in range");
}
{ // a broken BRANDS value frames nothing and breaks nothing
  const w = world(); w.env.BRANDS = "{not json";
  const r = await w.call("/api/send", { from: "support@domain7.example", to: ["steve@example.com"], subject: "x", text: "y" });
  check(r.status === 200 && w.sends[0] && w.sends[0].html === undefined, `an unreadable BRANDS sends bare rather than failing (${r.status})`);
}
console.log(fails.length ? `\n${fails.length} FAILED` : "\nall passed");
process.exit(fails.length ? 1 : 0);
