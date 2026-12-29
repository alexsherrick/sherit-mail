// The service worker keeps "/" and "/app.js" under its build's name only when they are that build.
// A deploy reaches Cloudflare's machines over several seconds; on 2026-12-29 a phone got sw.js from the new build and the page and
// bundle from the old one a second later, filed the old app under the new name and served it from then on.
// Runs the real sw.js in a fake worker scope. SW_SRC=<file> runs another copy (the control: the worker before the fix).
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SRC = process.env.SW_SRC || new URL("../src/client/sw.js", import.meta.url).pathname;
const ORIGIN = "https://hub.example";
let fails = 0;
const ok = (c, m) => { if (c) console.log("ok -", m); else { fails++; console.log("FAIL -", m); } };

function scope(answer) {
  const handlers = {}, store = new Map(), calls = [];
  const norm = (r) => { const u = new URL(typeof r === "string" ? r : r.url, ORIGIN); return u; };
  const cacheFor = (name) => {
    if (!store.has(name)) store.set(name, new Map());
    const m = store.get(name);
    return {
      put: async (r, res) => { const u = norm(r); m.set(u.pathname + u.search, res); },
      match: async (r, o = {}) => { const u = norm(r); if (m.has(u.pathname + u.search)) return m.get(u.pathname + u.search).clone(); if (o.ignoreSearch) for (const [k, v] of m) if (k.split("?")[0] === u.pathname) return v.clone(); return undefined; },
      keys: async () => [...m.keys()].map((k) => new Request(ORIGIN + k)),
    };
  };
  const self = {
    addEventListener: (t, f) => { handlers[t] = f; }, skipped: 0,
    skipWaiting: async () => { self.skipped++; }, clients: { claim: async () => {}, matchAll: async () => [] }, registration: {},
  };
  const ctx = {
    self, location: { origin: ORIGIN }, URL, Request, Response, Headers, setTimeout, clearTimeout, console, Promise, Set, Map, JSON, String, Error,
    caches: { open: async (n) => cacheFor(n), keys: async () => [...store.keys()], delete: async (n) => store.delete(n), match: async () => undefined },
    fetch: async (r, o = {}) => { const u = norm(r); calls.push({ path: u.pathname, cache: o.cache }); return answer(u.pathname, calls.filter((c) => c.path === u.pathname).length); },
  };
  let src = readFileSync(SRC, "utf8").replaceAll("__VERSION__", "B").replace(/const RETRY_MS = \[[^\]]*\];/, "const RETRY_MS = [5, 5, 5, 5];");
  vm.runInNewContext(src, ctx);
  return { handlers, store, calls, self, shell: () => store.get("shell-arc1-B") || new Map() };
}
const asset = (p) => new Response("asset " + p, { status: 200 });
const build = (v, p, header = true) => new Response(`${v} ${p}`, { status: 200, headers: { ...(p === "/" ? { "x-app-shell": "1" } : {}), ...(header ? { "x-app-version": v } : {}) } });
async function install(s) { let p; s.handlers.install({ waitUntil: (x) => { p = x; } }); await p; }
const body = async (m, p) => (m.get(p) ? await m.get(p).clone().text() : null);

// 1. A deploy in progress: the first two answers for the page and the bundle come from the old build (which, like the hub before
//  this fix, sends no x-app-version), then the new build answers.
{
  const s = scope((p, n) => (p === "/" || p === "/app.js") ? (n <= 2 ? build("A", p, false) : build("B", p)) : asset(p));
  await install(s);
  const m = s.shell();
  ok(await body(m, "/") === "B /", "deploy race: the page kept is the worker's own build, not the old one answered first");
  ok(await body(m, "/app.js") === "B /app.js", "deploy race: the bundle kept is the worker's own build");
  ok(s.calls.filter((c) => c.path === "/").length === 3, "deploy race: the page was asked for again until the new build answered");
  ok(s.self.skipped === 1, "deploy race: once its own shell is in, the worker takes over");
  ok(s.calls.filter((c) => c.path === "/" || c.path === "/app.js").every((c) => c.cache === "no-store"), "the page and bundle bypass the browser cache");
}
// 2. The other build keeps answering (it stamps itself A): nothing is kept under B's name, and the worker does not take over, so
//  the old worker keeps serving its own, correct shell.
{
  const s = scope((p) => (p === "/" || p === "/app.js") ? build("A", p) : asset(p));
  await install(s);
  const m = s.shell();
  ok(!m.has("/") && !m.has("/app.js"), "other build throughout: neither the page nor the bundle is kept under this build's name");
  ok(s.self.skipped === 0, "other build throughout: the worker does not take over with a shell it does not have");
}
// 3. Serving: a miss goes to the network. An answer from the other build reaches the page (it then sees it is behind and asks
//  again) but is not kept; an answer from this build is kept.
{
  let v = "A";
  const s = scope((p) => p === "/" ? build(v, p) : asset(p));
  const nav = async () => { let p; s.handlers.fetch({ request: new Request(ORIGIN + "/"), respondWith: (x) => { p = x; } }); const r = await p; await new Promise((res) => setTimeout(res, 5)); return r.text(); };
  ok(await nav() === "A /", "serving: the other build's page is still answered");
  ok(!s.shell().has("/"), "serving: the other build's page is not kept");
  v = "B";
  ok(await nav() === "B /", "serving: this build's page is answered");
  ok(await body(s.shell(), "/") === "B /", "serving: this build's page is kept");
}
// 4. Unchanged: a signed-out "/" (the sign-in page, no x-app-shell) is never kept as the app.
{
  const s = scope((p) => p === "/" ? new Response("login", { status: 200, headers: { "x-app-version": "B" } }) : p === "/app.js" ? build("B", p) : asset(p));
  await install(s);
  ok(!s.shell().has("/"), "the sign-in page is not kept as the app");
  ok(s.self.skipped === 0, "without the page the worker does not take over");
}
console.log(fails ? `${fails} failed` : "all passed");
process.exit(fails ? 1 : 0);
