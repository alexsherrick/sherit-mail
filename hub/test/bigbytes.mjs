#!/usr/bin/env node
// EXECUTION test: big messages are built, not refused by the call stack.
// The user's forward of an airline confirmation from a Gmail account failed with "Send failed: Maximum call stack size
// exceeded". buildMime turned the finished message into base64 with String.fromCharCode(...bytes), one argument per byte, and V8 throws
// that RangeError past about 110,000 of them, so every Gmail send over about 110 KB failed: a forwarded HTML mail, one attached photo.
// The hub's sealToken did the same to every draft and Send later over about 110 KB (pinned in test/drafts.mjs), and uidSearch to a work
// mailbox past about 110,000 UIDs (test/imapsync.mjs).
// Checks: (1) no whole-array spread into String.fromCharCode anywhere in src/; (2) the client's b64OfBytes equals Node's base64 at the
// 32 KiB slice edges; (3) the real buildMime, in the client loaded whole, builds a forward with a 300 KB HTML part and inline pictures,
// and a message with Gmail's full room of files (17.5 MiB), and each decodes back to the same parts.
// Usage: node test/bigbytes.mjs (CLIENT_DIR=<dir with the client files> runs the client checks on another copy, as a control)
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { randomBytes, createHash } from "node:crypto";

const HUB = new URL("../", import.meta.url).pathname;
const CLIENT = process.env.CLIENT_DIR || HUB + "src/client/";
const require = createRequire(import.meta.url);
const fails = [];
const check = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fails.push(m); };

// (1) the pattern itself, in every source file the hub serves or runs
const files = []; const walk = (d) => { for (const f of readdirSync(d)) { const p = d + "/" + f; if (statSync(p).isDirectory()) walk(p); else if (/\.(m?js|html)$/.test(f)) files.push(p); } };
walk(HUB + "src"); files.push(HUB + "public/search.worker.js");
const hits = [];
for (const f of files) readFileSync(f, "utf8").split("\n").forEach((l, i) => { if (/fromCharCode\s*\(\s*\.\.\./.test(l) || /fromCharCode\.apply\(\s*(null|undefined|String)\s*,\s*[A-Za-z_$][\w$.]*\s*\)/.test(l)) hits.push(`${f.slice(HUB.length)}:${i + 1}`); });
check(!hits.length, `no whole-array spread into String.fromCharCode in src/ (${hits.join(", ") || "none"})`);

// the client, loaded whole as the app loads it
const { JSDOM, VirtualConsole } = require("jsdom");
const html = readFileSync(CLIENT + "app.html", "utf8").replace('<script src="/app.js?v=__VERSION__"></script>', "");
const js = ["perf.js", "store.js", "sync.js", "queue.js", "search.js", "trust.js", "app.js"].map((f) => readFileSync(CLIENT + f, "utf8")).join("\n").replace("__VERSION__", "test");
const vc = new VirtualConsole(); vc.on("log", () => {});
const dom = new JSDOM(html, { url: "https://hub.example/", runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: vc });
const w = dom.window; const { TextEncoder, TextDecoder } = require("util"); w.TextEncoder = TextEncoder; w.TextDecoder = TextDecoder;
w.fetch = async () => ({ ok: false, status: 503, headers: { get: () => null }, json: async () => ({}), text: async () => "" });
Object.defineProperty(w.navigator, "serviceWorker", { value: undefined, configurable: true });
w.matchMedia = () => ({ matches: false, addListener() {}, addEventListener() {} });
try { w.eval(js); } catch (e) { check(false, "the client loads: " + e.message); }

// (2) b64OfBytes at the slice edges (absent from an old copy: then only buildMime is checked)
{ // app.js keeps it in a block (a const there is not on window), so its own source line is taken out and run as it is written
  const line = readFileSync(CLIENT + "app.js", "utf8").split("\n").find((l) => l.startsWith("const b64OfBytes = "));
  if (line) {
    const b64OfBytes = new Function(line.replace(/^const b64OfBytes = /, "return ").replace(/;\s*$/, ""))();
    const sizes = [0, 1, 2, 3, 0x8000 - 1, 0x8000, 0x8000 + 1, 3 * 0x8000, 250_000];
    const bad = sizes.filter((n) => { const b = randomBytes(n); return b64OfBytes(new Uint8Array(b)) !== b.toString("base64"); });
    check(!bad.length, `b64OfBytes equals Node's base64 at ${sizes.length} sizes across the 32 KiB slices (wrong at: ${bad.join(", ") || "none"})`);
  } else check(!!process.env.CLIENT_DIR, "app.js defines b64OfBytes at the start of a line");
}

// (3) the real buildMime; what it returns is the base64url of the whole message Gmail is given
const decode = (raw) => Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("latin1");
const lines76 = (b64) => b64.replace(/(.{76})/g, "$1\r\n");
const build = (d) => { try { w.__d = d; return { raw: w.eval("buildMime(window.__d)") }; } catch (e) { return { err: `${e.name}: ${e.message}` }; } };
const utf8b64 = (s) => Buffer.from(s, "utf8").toString("base64");
{ // a forward like the airline one: a 300 KB HTML part and two inline pictures, from a Gmail account
  const page = "<table><tr><td>Your trip confirmation (AAA – BBB) ✈</td></tr></table>" + "<p>itinerary row ".repeat(17_000) + "</p>";
  const pics = [randomBytes(180_000), randomBytes(95_000)];
  const d = { from: "someone@gmail.example", to: ["family@gmail.example"], subject: "Fwd: Your trip confirmation (AAA - BBB)", text: "---------- Forwarded message ----------\nHere's your itinerary", html: page,
    attachments: pics.map((b, i) => ({ filename: `logo${i}.png`, type: "image/png", disposition: "inline", contentId: `pic${i}@x`, content: b.toString("base64") })) };
  const r = build(d); const mime = r.raw ? decode(r.raw) : "";
  check(!!r.raw, `a ${((Buffer.byteLength(page) + pics[0].length + pics[1].length) / 1e6).toFixed(2)} MB forward with HTML and inline pictures builds (${r.err || "built"})`);
  check(mime.includes(lines76(utf8b64(page))) && pics.every((b) => mime.includes(lines76(b.toString("base64")))) && /multipart\/related/.test(mime) && /multipart\/alternative/.test(mime),
    "and decodes back to the same HTML and the same two pictures, beside the HTML in a multipart/related");
}
{ // Gmail's full room of files (SEND_ROOM.gmail, 17.5 MiB before base64)
  const file = randomBytes(Math.floor(17.5 * 1048576)); const t0 = Date.now();
  const r = build({ from: "someone@gmail.example", to: ["family@gmail.example"], subject: "Photos", text: "Here they are", attachments: [{ filename: "photos.zip", type: "application/zip", content: file.toString("base64") }] });
  const ms = Date.now() - t0; const mime = r.raw ? decode(r.raw) : "";
  check(!!r.raw, `a message with 17.5 MiB of files builds (${r.err || `built, ${(r.raw.length / 1048576).toFixed(1)} MiB as base64url, ${ms} ms`})`);
  const m = /Content-Disposition: attachment; filename="photos\.zip"\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)\r\n--/.exec(mime);
  const back = m ? Buffer.from(m[1].replace(/\r\n/g, ""), "base64") : Buffer.alloc(0);
  check(createHash("sha256").update(back).digest("hex") === createHash("sha256").update(file).digest("hex"), `and its file decodes back to the same ${file.length.toLocaleString()} bytes (${back.length.toLocaleString()} read)`);
}
if (fails.length) { console.log(`\n${fails.length} FAILED`); process.exit(1); }
console.log("\nall big-bytes checks passed");
process.exit(0);
