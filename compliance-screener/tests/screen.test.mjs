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
const meta = (at) => ({ loaded: true, coreMissing: [], failed: [], lists: [{ code: "us_ofac_sdn", group: "sanctions" }, { code: "interpol_red_notices", group: "wanted" }], asOf: 1, retrievedAt: at });
const facts = (id, dob, ids) => ({ id, dob, ids, addr: "" });
add("Viktor Sokolnikov", "Viktor Sokolnikov", list("us_ofac_sdn"), "EO 14024", "Person", "ru", facts("Q1", "1961-02-03", "P1234567"));
add("Pavel Andreevich Zhukovetsky", "Pavel Andreevich Zhukovetsky", list("us_ofac_sdn"), "", "Person", "ru");
raw._test.index("Dmitri Sokolnikov", "Dmitri Sokolnikov", list("interpol_red_notices"), "Fraud", "Person", "kz", facts("Q2", "1975"), raw._test.watchIndex);
const names = ["Rosneft Oil Company", "Rosnefft Oil Company", "РОСНЕФТЬ", "محمد احمد الخطيب", "Li Na", "Tessaly Quennerworth", "!!!", ""];
const snap = (at = Date.now()) => ({ sanctions: encode("sanctions", raw._engine.dump("sanctions"), meta(at)), pep: encode("pep", raw._engine.dump("pep"), meta(at)), watch: encode("watch", raw._engine.dump("watch"), meta(at)) });
const api = (s) => createHandler(async (kind) => ({ data: s[kind] }));
const post = (body) => new Request("http://x/api/screen", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

test("the packed index answers exactly like the plain one", async () => {
  const s = snap(), d = decode(s.sanctions);
  const plain = page(); // same rows, never packed
  for (const e of raw._engine.dump("sanctions").rows) e.listCodes.forEach((c, i) => plain._test.index(e.n, e.name, list(c), e.programs[i], e.type, e.country, e.eid && facts(e.eid, e.dob, e.ids)));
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
  assert.deepEqual(urls, Array(5).fill("/api/screen")); // details, then 61 names in four batches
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
  assert.equal(reads, 6);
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
  assert.deepEqual(stamps, [[20, at - 60_000], [20, at], [20, at], [20, at]]); // only the first batch is redone
});
test("a failed first load waits for the other indexes before another may start", async () => {
  const s = snap(); let active = 0, peak = 0;
  const h = createHandler(async (kind) => {
    if (kind === "sanctions") throw new Error("down");
    peak = Math.max(peak, ++active); await new Promise((r) => setTimeout(r, 20)); active--;
    return { data: s[kind] };
  });
  for (let i = 0; i < 2; i++) assert.equal((await h(post({ names }))).status, 503);
  assert.equal(peak, 2); // watchlists and PEPs of one load, never of two
});
test("the schedule starts the other builds even if the sanctions one cannot start", async (t) => {
  const urls = [];
  globalThis.Netlify = { env: { get: () => "http://x" } };
  t.after(() => { delete globalThis.Netlify; });
  t.mock.method(globalThis, "fetch", async (u) => { urls.push(u); return new Response("", { status: u.endsWith("sanctions") ? 500 : 202 }); });
  await assert.rejects(refresh(), /sanctions build: HTTP 500/);
  assert.deepEqual(urls, ["sanctions", "watch", "pep"].map((k) => "http://x/api/build-index?kind=" + k));
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 503 }));
  await assert.rejects(refresh(), /sanctions build: HTTP 503.*pep build: HTTP 503/);
});

const find = async (h, body) => (await h(new Request("http://x/api/search", { method: "POST", body: JSON.stringify(body) }))).json();
const found = (r) => r.results.map((x) => x.name);
test("one word finds records on every kind of list, however it is typed", async () => {
  const h = api(snap());
  for (const q of ["sokolnikov", "SOKOLNIKOV ", "sokolnik", "Sokolnikof"]) assert.deepEqual(found(await find(h, { q })).sort(), ["Dmitri Sokolnikov", "Viktor Sokolnikov"], q);
  const r = await find(h, { q: "sokolnikov" });
  assert.equal(r.total, 2);
  assert.deepEqual(found(await find(h, { q: "роснефть" })), ["Rosneft Oil Company"]); // through the listed alias
  assert.deepEqual(r.facets.type, { person: 2 });
  assert.deepEqual(r.facets.country, { ru: 1, kz: 1 });
});
test("search modes, filters and ID numbers", async () => {
  const h = api(snap());
  assert.deepEqual(found(await find(h, { q: "sokol", mode: "starts" })).length, 2);
  assert.deepEqual(found(await find(h, { q: "nikov", mode: "starts" })), []);
  assert.deepEqual(found(await find(h, { q: "viktor sokolnikov", mode: "exact" })), ["Viktor Sokolnikov"]);
  assert.deepEqual(found(await find(h, { q: "sokolnikov", mode: "exact" })), []);
  assert.deepEqual(found(await find(h, { q: "sokolnikov", country: "kz" })), ["Dmitri Sokolnikov"]);
  assert.deepEqual(found(await find(h, { q: "sokolnikov", born: "1961" })), ["Viktor Sokolnikov"]);
  assert.deepEqual(found(await find(h, { q: "sokolnikov", group: "sanctions" })), ["Viktor Sokolnikov"]);
  const id = await find(h, { q: "P1234567" });
  assert.deepEqual([found(id), id.results[0].how], [["Viktor Sokolnikov"], "id"]);
  const page2 = await find(h, { q: "sokolnikov", limit: 1, offset: 1 });
  assert.deepEqual([page2.total, page2.results.length], [2, 1]);
});
test("bad search input is rejected", async () => {
  const h = api(snap());
  for (const body of [{}, { q: " " }, { q: 5 }, { q: "x".repeat(101) }]) assert.equal((await h(new Request("http://x/api/search", { method: "POST", body: JSON.stringify(body) }))).status, 400);
  assert.equal((await find(h, { q: "a" })).tooShort, true);
});
test("a watchlist name is possible, never confirmed; without that index it is unavailable, never clear", async () => {
  const s = snap(), body = { names: ["Dmitri Sokolnikov", "Tessaly Quennerworth"] };
  const got = async (h) => (await (await h(post(body))).json()).results.map((r) => r.watch.status);
  assert.deepEqual(await got(api(s)), ["possible", "clear"]);
  const without = api({ sanctions: s.sanctions, pep: s.pep });
  assert.deepEqual(await got(without), ["unavailable", "unavailable"]);
  assert.deepEqual((await find(without, { q: "sokolnikov" })).missing, ["watch"]);
});
test("the lowest score kept can be set, within limits", async () => {
  const h = api(snap()), status = async (min, name = "Pavel Andreevich Zhukovetsky Kolya") => { const r = await h(post({ names: [name], min })); return r.status === 200 ? (await r.json()).results[0].sanctions.status : r.status; };
  assert.equal(await status(0.7), "possible");
  assert.equal(await status(), "clear");
  assert.equal(await status(undefined, "Victor Sokolnik"), "possible");
  assert.equal(await status(0.92, "Victor Sokolnik"), "clear");
  for (const bad of [0.5, 1.1, "0.9"]) assert.equal(await status(bad), 400);
});
