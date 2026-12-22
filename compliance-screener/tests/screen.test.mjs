import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHandler } from "../netlify/functions/screen.mts";
import { createBuilder } from "../netlify/functions/build-index.mts";
import refresh from "../netlify/functions/refresh.mts";
import { encode, decode } from "../netlify/lib/snapshot.mts";

const src = readFileSync(new URL("../public/sources.js", import.meta.url), "utf8");
const page = (fetch, document) => { const window = {}; new Function("window", "fetch", "document", src)(window, fetch, document); return window.Sources; };
const list = (code) => ({ code, label: code + " list", authority: "Auth", jurisdiction: "X" });

const raw = page();
const add = raw._test.index;
add("Rosneft Oil Company", "Rosneft Oil Company", list("us_ofac_sdn"), "EO 13662", "Company", "ru");
add("Роснефть", "Rosneft Oil Company", list("us_ofac_sdn"), "EO 13662", "Company", "ru");
add("Rosneft Oil Company", "Rosneft Oil Company", list("eu_fsf"), "833/2014", "Company", "ru");
add("محمد أحمد الخطيب", "Mohammed Ahmed Al-Khatib", list("un_sc_sanctions"), "", "Person", "");
add("Li Na", "Li Na", list("worldbank_debarred"), "", "Person", "cn");
const meta = (at) => ({ loaded: true, coreMissing: [], failed: [], lists: [], asOf: 1, retrievedAt: at });
const names = ["Rosneft Oil Company", "Rosnefft Oil Company", "РОСНЕФТЬ", "محمد احمد الخطيب", "Li Na", "Tessaly Quennerworth", "!!!", ""];
const snap = (at = Date.now()) => ({ sanctions: encode("sanctions", raw._engine.dump("sanctions"), meta(at)), pep: encode("pep", raw._engine.dump("pep"), meta(at)) });
const api = (s) => createHandler(async (kind) => ({ data: s[kind] }));
const post = (body) => new Request("http://x/api/screen", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

test("the packed index answers exactly like the plain one", async () => {
  const s = snap(), d = decode(s.sanctions);
  const plain = page(); // same rows, never packed
  for (const e of raw._engine.dump("sanctions").rows) e.listCodes.forEach((c, i) => plain._test.index(e.n, e.name, list(c), e.programs[i], e.type, e.country));
  plain._test.setMeta(d.meta);
  const { results } = await (await api(s)(post({ names }))).json();
  assert.deepEqual(results.map((r) => r.sanctions), JSON.parse(JSON.stringify(names.map((n) => plain.sanctions(n)))));
  assert.deepEqual(results.map((r) => r.sanctions.status), ["hit", "hit", "hit", "hit", "possible", "clear", "unavailable", "unavailable"]);
  assert.equal(results[0].sanctions.program, "EO 13662; 833/2014");
});
test("bad input is rejected; a missing or old index gives 503, never 'clear'", async () => {
  const h = api(snap());
  for (const b of ["nope", {}, { names: [] }, { names: [1] }, { names: ["x".repeat(301)] }, { names: Array(51).fill("a") }]) assert.equal((await h(post(b))).status, 400);
  assert.equal((await api(snap(Date.now() - 37 * 3600_000))(post({ names }))).status, 503);
  assert.equal((await createHandler(async () => { throw new Error("none"); })(post({ names }))).status, 503);
});
test("the browser downloads no list while the server answers, and batches names", async () => {
  const h = api(snap()), urls = [];
  const S = page(async (u, o) => { urls.push(u); return h(new Request("http://x" + u, o)); }, {});
  const r = await S.check(Array.from({ length: 60 }, (_, i) => "Nobody Here " + i).concat("Rosneft Oil Company"));
  assert.equal(r[60].sanctions.status, "hit");
  assert.equal(r[0].sanctions.status, "clear");
  assert.deepEqual(urls, Array(3).fill("/api/screen")); // details, then 61 names in two batches
});
test("if the server fails mid-run the browser downloads the lists and matches locally", async () => {
  const h = api(snap());
  const csv = 'id,schema,name,aliases,countries,sanctions\n1,Company,Rosneft Oil Company,"Rosneft; NK Rosneft",ru,"EO ""13662"", x"\n';
  const S = page(async (u, o) => {
    if (u === "/api/screen") return o ? new Response("", { status: 500 }) : h(new Request("http://x" + u));
    return u.endsWith(".csv") ? new Response(csv) : new Response("", { status: 404 });
  }, {});
  const [r] = await S.check(["Rosneft Oil Company"]);
  assert.equal(r.sanctions.status, "hit");
  assert.equal(r.sanctions.program, 'EO "13662", x');
});
test("a damaged refresh keeps the loaded index in use", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  let s = snap(), reads = 0;
  const h = createHandler(async (kind) => { reads++; return { data: s[kind] }; });
  assert.equal((await h(post({ names }))).status, 200);
  s = { sanctions: Buffer.from("not an index"), pep: s.pep };
  t.mock.timers.tick(11 * 60_000);
  const r = await h(post({ names }));
  assert.equal(reads, 4);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).results[0].sanctions.status, "hit");
});
test("the answer carries the age of both indexes", async () => {
  const at = Date.now(), a = snap(at), b = snap(at - 5000);
  const j = await (await api({ sanctions: a.sanctions, pep: b.pep })(post({ names }))).json();
  assert.deepEqual([j.retrievedAt, j.pepRetrievedAt], [at, at - 5000]);
});
test("only one build of a kind runs at a time, and a failed one blocks the next until its lock expires", async () => {
  const held = new Set(); let builds = 0, built = 0, fail = true;
  const run = createBuilder({
    lock: async (k) => !held.has(k) && !!held.add(k), unlock: async (k) => void held.delete(k),
    builtAt: async () => built, save: async () => { built = Date.now(); },
    build: async () => { builds++; await new Promise((r) => setTimeout(r, 20)); if (fail) throw new Error("down"); return Buffer.from("x"); },
  });
  const go = () => run(new Request("http://x/api/build-index?kind=sanctions", { method: "POST" }));
  await assert.rejects(go());
  await go();
  assert.equal(builds, 1);
  fail = false; held.clear();
  await Promise.all([go(), go(), go()]);
  assert.equal(builds, 2);
  await go(); // recent now
  assert.equal(builds, 2);
});
test("a run rests on one index even if the server gets a newer one midway", async () => {
  const at = Date.now(), old = api(snap(at - 60_000)), fresh = api(snap(at));
  let posts = 0, stamps = [];
  const S = page(async (u, o) => {
    const h = o ? (++posts === 1 ? old : fresh) : (posts ? fresh : old);
    const r = await h(new Request("http://x" + u, o));
    if (o) stamps.push([JSON.parse(o.body).names.length, (await r.clone().json()).retrievedAt]);
    return r;
  }, {});
  const r = await S.check(Array.from({ length: 60 }, (_, i) => "Nobody Here " + i));
  assert.equal(r.length, 60);
  assert.equal(S.sanctionsMeta().retrievedAt, at);
  assert.deepEqual(stamps, [[50, at - 60_000], [10, at], [50, at]]); // only the first batch is redone
});
test("a failed first load waits for the other index before another may start", async () => {
  const s = snap(); let active = 0, peak = 0;
  const h = createHandler(async (kind) => {
    if (kind === "sanctions") throw new Error("down");
    peak = Math.max(peak, ++active); await new Promise((r) => setTimeout(r, 20)); active--;
    return { data: s[kind] };
  });
  for (let i = 0; i < 2; i++) assert.equal((await h(post({ names }))).status, 503);
  assert.equal(peak, 1);
});
test("the schedule starts the PEP build even if the sanctions one cannot start", async (t) => {
  const urls = [];
  globalThis.Netlify = { env: { get: () => "http://x" } };
  t.after(() => { delete globalThis.Netlify; });
  t.mock.method(globalThis, "fetch", async (u) => { urls.push(u); return new Response("", { status: u.endsWith("sanctions") ? 500 : 202 }); });
  await assert.rejects(refresh(), /sanctions build: HTTP 500/);
  assert.deepEqual(urls, ["http://x/api/build-index?kind=sanctions", "http://x/api/build-index?kind=pep"]);
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 503 }));
  await assert.rejects(refresh(), /sanctions build: HTTP 503.*pep build: HTTP 503/);
});
