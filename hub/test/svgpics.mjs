#!/usr/bin/env node
// A mail's SVG pictures show. A Walmart mail's two pictures were broken; the hub refused every SVG as "not
// an image" (it has no magic number), 30 of them dead in img_queue, each a real image/svg+xml to any browser. The real Worker runs
// against a fake sender; the same checks against index.js at 9447ad1 must fail where SVG was refused. Checks that:
//  - a safe SVG is served at an open as image/svg+xml, byte for byte, under its own policy (sandbox, data: pictures and inline styles
//  only), with nosniff, and kept in R2 with no resize job; its next open comes from R2 under the same policy;
//  - an SVG sent untyped (octet-stream, no .svg in its address) is caught by its first bytes;
//  - one with a script, an event handler or an outside address is refused, and so is one over 4 MiB; a web page is still "not an image";
//  - an Illustrator SVG is kept without its foreignObject blocks that carry requiredExtensions (no browser draws them); any other
//  foreignObject is still refused;
//  - arrival prefetch keeps a mail's SVG;
//  - any other picture keeps the old policy.
// Usage: node test/svgpics.mjs (exit 1 on any failed check)
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, writeFileSync, unlinkSync } from "node:fs";
import { execSync } from "node:child_process"; const gitHas = (sha) => { try { execSync(`git cat-file -e ${sha}^{commit}`, { cwd: HUB, stdio: "ignore" }); return true; } catch (_) { console.log(`SKIP control: ${sha} is not in this checkout`); return false; } };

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
    for (const stmt of statements(sql)) { try { sq.exec(stmt); } catch (_) {} }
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
  const tmp = `${HUB}test/_svgpics_${tag}.mjs`;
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

// ---------- the fake sender: a shop's picture host ----------
const PNG1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const SAFE = `<svg width="668" height="136" viewBox="0 0 668 136" fill="none" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><style>.a{fill:#0071dc}</style><rect class="a" width="668" height="136" rx="8"/><use xlink:href="#p"/><image id="p" width="584" height="448" xlink:href="data:image/png;base64,${PNG1}"/></svg>`;
const enc = (s) => new TextEncoder().encode(s);
const PICS = {
  "/hero.v1.svg": { ct: "image/svg+xml", body: enc(SAFE) },
  "/pic": { ct: "application/octet-stream", body: enc('<?xml version="1.0" encoding="UTF-8"?>\n' + SAFE) },
  "/script.svg": { ct: "image/svg+xml", body: enc(SAFE.replace("</svg>", "<script>alert(1)</script></svg>")) },
  "/handler.svg": { ct: "image/svg+xml", body: enc(SAFE.replace("<rect ", '<rect onload="alert(1)" ')) },
  "/outside.svg": { ct: "image/svg+xml", body: enc(SAFE.replace(`data:image/png;base64,${PNG1}`, "https://tracker.example/p.png")) },
  "/huge.svg": { ct: "image/svg+xml", body: enc(SAFE.replace("</svg>", "<!--" + "x".repeat(4 * 1024 * 1024) + "--></svg>")) },
  "/page.svg": { ct: "text/html", body: enc("<!doctype html><title>Access denied</title><p>blocked") },
  "/illustrator.svg": { ct: "image/svg+xml", body: enc(SAFE.replace("</svg>", '<switch><foreignObject requiredExtensions="&ns_ai;" x="0" y="0" width="1" height="1"><i:pgfRef xmlns:i="&ns_ai;" xlink:href="#adobe_illustrator_pgf"/></foreignObject><foreignObject requiredExtensions="&ns_flows;" width="1" height="1"><flowRoot>Hi</flowRoot></foreignObject><g><rect width="1" height="1"/></g></switch></svg>')) },
  "/plainfo.svg": { ct: "image/svg+xml", body: enc(SAFE.replace("</svg>", '<foreignObject width="9" height="9"><body xmlns="http://www.w3.org/1999/xhtml">x</body></foreignObject></svg>')) },
  "/ok.gif": { ct: "image/gif", body: Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0, 0, 0]) },
};
const realFetch = globalThis.fetch;
globalThis.fetch = async (input) => {
  const u = new URL(typeof input === "string" ? input : input.url);
  if (u.hostname === "cloudflare-dns.com") return new Response(JSON.stringify({ Answer: [{ type: 1, data: "93.184.216.34" }] }), { headers: { "content-type": "application/dns-json" } });
  const p = PICS[u.pathname]; if (!p) return new Response("nope", { status: 404 });
  return new Response(p.body, { headers: { "content-type": p.ct, "content-length": String(p.body.byteLength) } });
};
globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };

async function scenario(mod) {
  const r2 = new Map(), sq = buildDb();
  const STORE = { head: async (k) => (r2.has(k) ? { key: k } : null), get: async (k) => (r2.has(k) ? { body: new Response(r2.get(k).buf).body, httpMetadata: { contentType: r2.get(k).ct } } : null), put: async (k, buf, o) => { r2.set(k, { buf: new Uint8Array(buf instanceof ArrayBuffer ? buf : await new Response(buf).arrayBuffer()), ct: o?.httpMetadata?.contentType }); }, delete: async (k) => { r2.delete(k); }, list: async () => ({ objects: [] }) };
  const env = { DB: d1(sq), STORE, SESSION_SECRET: SECRET, DOMAINS: "domain2.example", FORWARD_TO: "x@gmail.com", GMAIL_TOKEN_KEY: "x" };
  const call = (path, ctx = { waitUntil: () => {} }) => mod.default.fetch(new Request("https://hub.example" + path, { headers: { Cookie: COOKIE } }), env, ctx);
  const key = (await (await call("/api/me")).json()).img_key;
  const open = async (path) => {
    const waits = []; const res = await call("/api/img?u=" + encodeURIComponent("https://i5.shop.example" + path) + "&k=" + key, { waitUntil: (p) => waits.push(p) });
    let buf = null; try { buf = new Uint8Array(await res.arrayBuffer()); } catch (_) {}
    await Promise.allSettled(waits);
    return { status: res.status, ct: res.headers.get("content-type"), csp: res.headers.get("content-security-policy"), nosniff: res.headers.get("x-content-type-options"), source: res.headers.get("x-img-source"), len: buf ? buf.byteLength : null, same: !!buf && !!PICS[path] && Buffer.from(buf).equals(Buffer.from(PICS[path].body)) };
  };
  const out = {};
  out.safe = await open("/hero.v1.svg");
  out.work = sq.prepare("SELECT COUNT(*) n FROM img_work").get().n;
  out.keptCt = [...r2.values()].map((x) => x.ct);
  out.again = await open("/hero.v1.svg");
  out.untyped = await open("/pic");
  out.script = await open("/script.svg"); out.handler = await open("/handler.svg"); out.outside = await open("/outside.svg");
  out.ai = await open("/illustrator.svg"); out.plainfo = await open("/plainfo.svg");
  out.aiBody = [...r2.values()].map((x) => new TextDecoder().decode(x.buf)).find((t) => t.includes("<switch>")) || "";
  out.huge = await open("/huge.svg"); out.page = await open("/page.svg"); out.gif = await open("/ok.gif");
  r2.clear();
  out.pre = await mod.prefetchImages(env, '<img src="https://i5.shop.example/hero.v1.svg" width="636"><img src="https://i5.shop.example/ok.gif" width="40">', "test", { left: { images: 99, bytes: 1e9 } });
  out.preKept = [...r2.values()].map((x) => x.ct).sort();
  return out;
}

const s = await scenario(await loadWorker("now", readFileSync(HUB + "src/index.js", "utf8")));
const SVGP = "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:";
check(s.safe.status === 200 && s.safe.ct === "image/svg+xml" && s.safe.same && s.safe.source === "upstream", `a safe SVG is served as image/svg+xml, byte for byte (${s.safe.status}, ${s.safe.ct}, same ${s.safe.same})`);
check(s.safe.csp === SVGP && s.safe.nosniff === "nosniff", `under its own policy: sandboxed, its data: pictures and inline styles only (${s.safe.csp})`);
check(s.keptCt.includes("image/svg+xml") && s.work === 0, `kept in R2 as an SVG, with no resize job (${s.keptCt}, ${s.work} jobs)`);
check(s.again.status === 200 && s.again.source === "r2" && s.again.same && s.again.csp === SVGP, `its next open comes from R2, same bytes, same policy (${s.again.status}, ${s.again.source}, ${s.again.csp})`);
check(s.untyped.status === 200 && s.untyped.ct === "image/svg+xml" && s.untyped.same, `an SVG sent as octet-stream with no .svg in its address is caught by its first bytes (${s.untyped.status}, ${s.untyped.ct})`);
check(s.script.status === 415 && s.handler.status === 415 && s.outside.status === 415, `one with a script, an event handler or an outside address is refused (${s.script.status}, ${s.handler.status}, ${s.outside.status})`);
check(s.ai.status === 200 && !/foreignObject/.test(s.aiBody) && /<switch><g><rect/.test(s.aiBody), `an Illustrator SVG is kept without its private-data and text-flow blocks, its drawn fallback left (${s.ai.status})`);
check(s.plainfo.status === 415, `any other foreignObject is still refused (${s.plainfo.status})`);
check(s.huge.status === 413, `one over 4 MiB is refused (${s.huge.status})`);
check(s.page.status === 415, `a web page at a .svg address is still not an image (${s.page.status})`);
check(s.gif.status === 200 && s.gif.csp === "sandbox; default-src 'none'", `any other picture keeps the old policy (${s.gif.status}, ${s.gif.csp})`);
check(s.pre.stored === 2 && s.pre.failed === 0 && s.preKept.includes("image/svg+xml"), `arrival prefetch keeps the mail's SVG beside its GIF (${JSON.stringify(s.pre)}, ${s.preKept})`);

// ---------- CONTROL: the Worker before the change refuses the SVG ----------
const OLD = process.env.SVGPICS_SRC ? readFileSync(process.env.SVGPICS_SRC, "utf8") : !gitHas("9447ad1") ? null : execSync("git show 9447ad1:hub/src/index.js", { cwd: HUB, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
let old = null; if (OLD) try { old = await scenario(await loadWorker("old", OLD)); } catch (e) { check(false, "control could not run: " + e.message); }
if (old) check(old.safe.status !== 200 && old.pre.stored === 1, `CONTROL: 9447ad1 refuses the SVG at an open (${old.safe.status}) and at arrival (${JSON.stringify(old.pre)})`);

globalThis.fetch = realFetch;
console.log(fails.length ? `\n${fails.length} FAILED` : "\nall passed");
process.exit(fails.length ? 1 : 0);
