import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { VIOLATIONS } from "../public/violations.js";
import worker, { SYSTEM, HAZARDS, FIVE_S, buildInput, parseReview, parseReport, cleanRow, lessonsFrom } from "../src/worker.js";

webcrypto.subtle.timingSafeEqual ??= (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0; // Workers-only API

const GOOD = '{"hazards":[{"class":"spill","severity":"low","evidence":"liquid on floor"}],"scene":"aisle"}';
const chat = (content, finish_reason = "stop") => ({ choices: [{ message: { content }, finish_reason }] });
const env = (over = {}) => ({ MODEL: "@cf/x", ACCESS_CODE: "s3cret", LIMITER: { limit: async () => ({ success: true }) },
  AI: { run: async () => chat(GOOD) }, ...over });
const post = (body, code = "s3cret", e = env()) => {
  const text = JSON.stringify(body);
  return worker.fetch(new Request("https://x/api/check", { method: "POST", body: text,
    headers: { "x-access-code": code, "content-length": String(text.length) } }), e);
};

test("prompt and classes match the bench", () => {
  const out = execFileSync("python3", ["-c", "import json,hazard_bench as b; print(json.dumps([b.SYSTEM,b.HAZARDS]))"],
    { cwd: new URL("../bench", import.meta.url), env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.deepEqual(JSON.parse(out), [SYSTEM, HAZARDS]);
});

test("reads answers from both model families", () => {
  assert.equal(parseReview(chat(GOOD)).hazards[0].class, "spill");
  assert.equal(parseReview(chat("```json\n" + GOOD + "\n```")).scene, "aisle");
  assert.equal(parseReview({ stop_reason: "end_turn", content: [{ type: "thinking", thinking: "" }, { type: "text", text: GOOD }] }).hazards.length, 1);
});

test("an unusable answer throws instead of reading as no hazard", () => {
  for (const bad of [chat("sorry"), chat(GOOD, "length"), chat('{"scene":"x"}'), chat(null), {},
    chat('{"hazards":[{"class":"ghost","severity":"low"}]}'),
    { stop_reason: "refusal", content: [] }, { stop_reason: "max_tokens", content: [{ type: "text", text: GOOD }] }]) {
    assert.throws(() => parseReview(bad));
  }
});

test("the site's rules turn what was seen into violations", () => {
  const seen = { scene: "shop floor", hazards: [
      { class: "ppe_missing", severity: "medium", evidence: "worker without a hard hat" }, { class: "ppe_missing", severity: "low", evidence: "no gloves at the press" }],
    machines: [{ where: "press", covers: "one open" }, { where: "lathe", covers: "cannot tell" }],
    loads: [{ where: "forklift", stacked: 3, top: "cannot tell" }],
    stacks: [{ where: "rack", state: "steady" }], floor: [{ where: "bay 2", what: "stains or marks only" }],
    people: [{ where: "aisle", head: "bare", vest: "no", standing: "in a vehicle lane" }, { where: "desk", head: "cannot tell", vest: "yes", standing: "elsewhere" }] };
  const found = (rules) => parseReview(chat(JSON.stringify(seen)), rules).hazards.map((h) => h.class + ": " + h.evidence);
  assert.deepEqual(found({ hats: false, vests: false, walkways: false, stack: 3 }), ["machine_unsafe: Open door, guard or panel: press", "ppe_missing: no gloves at the press"]);
  assert.deepEqual(found({ hats: true, vests: true, walkways: true, stack: 2 }).slice(1, 5),
    ["unsafe_load: Load stacked too high: forklift", "outside_walkway: On foot in a vehicle lane: aisle", "ppe_missing: No hard hat: aisle", "ppe_missing: No hi-vis vest: aisle"]);
});

test("a leaning stack, a spill and a blocked aisle are each reported once", () => {
  const raw = chat(JSON.stringify({ scene: "aisle", hazards: [{ class: "spill", severity: "high", evidence: "oil near the rack" }, { class: "fire_smoke", severity: "high", evidence: "smoke" }],
    stacks: [{ where: "left rack", state: "leaning, crushed or overhanging" }], floor: [{ where: "centre", what: "liquid" }, { where: "far end", what: "object in the way" }] }));
  assert.deepEqual(parseReview(raw).hazards.map((h) => h.class), ["unsafe_load", "spill", "blocked_exit", "fire_smoke"]);
});

test("panels, wiring, cylinders, ladders and riders become violations only when something is wrong", () => {
  const f = (what, state) => ({ where: "bay", what, state });
  const raw = (fixtures, rider) => chat(JSON.stringify({ hazards: [], scene: "x", fixtures, loads: [{ where: "truck", stacked: 1, top: "cannot tell", rider }] }));
  const bad = [f("electrical panel", "blocked"), f("cable or socket", "damaged or exposed"), f("gas cylinder", "loose"), f("ladder", "damaged or exposed")];
  assert.deepEqual(parseReview(raw(bad, "yes")).hazards.map((h) => h.class), ["vehicle_pedestrian", "blocked_exit", "electrical", "unsafe_load", "working_at_height"]);
  assert.deepEqual(parseReview(raw([f("exit door", "in order"), f("cable or socket", "blocked"), f("ladder", "cannot tell")], "no")).hazards, []);
});

test("rules from the page are used, and bad ones ignored", async () => {
  const AI = { run: async () => chat('{"hazards":[],"scene":"x","people":[{"where":"a","head":"bare","vest":"no","standing":"elsewhere"}]}') };
  const count = async (rules) => (await (await post({ frames: ["/9j/x"], rules }, "s3cret", env({ AI }))).json()).hazards.length;
  assert.deepEqual([await count(undefined), await count({ hats: false }), await count({ hats: "no", stack: null }), await count({ vests: true })], [1, 0, 1, 2]);
});

test("access, limits and input checks", async () => {
  assert.equal((await post({ frames: [] })).status, 200);
  assert.equal((await post({ frames: [] }, "wrong")).status, 401);
  assert.equal((await post({ frames: [] }, "", env({ ACCESS_CODE: undefined }))).status, 503);
  assert.equal((await post({ frames: [] }, "s3cret", env({ LIMITER: { limit: async () => ({ success: false }) } }))).status, 429);
  assert.equal((await post({ frames: ["<svg>"] })).status, 400);
  assert.equal((await post({ frames: Array(4).fill("/9j/x") })).status, 400);
  assert.equal((await post({})).status, 400);
});

test("a check returns the review, a model failure returns an error", async () => {
  const ok = await (await post({ frames: ["/9j/x"] })).json();
  assert.equal(ok.hazards[0].evidence, "liquid on floor");
  const quiet = console.error; console.error = () => {};
  const bad = await post({ frames: ["/9j/x"] }, "s3cret", env({ AI: { run: async () => chat("sorry") } }));
  const spent = await post({ frames: ["/9j/x"] }, "s3cret", env({ AI: { run: async () => { throw new Error("4006: you have used up your daily free allocation of 10,000 neurons"); } } }));
  console.error = quiet;
  assert.equal(bad.status, 502);
  assert.equal((await bad.json()).hazards, undefined);
  assert.match((await spent.json()).error, /within 24 hours/);
});

test("Google answers only when the box is ticked, a key is set and Cloudflare could not", async () => {
  const quiet = console.error, real = globalThis.fetch, sent = [];
  console.error = () => {};
  globalThis.fetch = async (url, init) => { sent.push({ url, ...init, body: JSON.parse(init.body) }); return Response.json(chat(GOOD)); };
  try {
    const tried = [];
    const AI = { run: async (m) => { tried.push(m); throw new Error("4006: you have used up your daily free allocation of 10,000 neurons"); } };
    const set = { AI, FALLBACK_MODEL: "@cf/y", GOOGLE_MODELS: "gemma-x,gemini-x", GEMINI_API_KEY: "k" };
    const ask = (extra, over = {}) => post({ frames: ["/9j/x"], ...extra }, "s3cret", env({ ...set, ...over }));

    assert.match((await (await ask({})).json()).error, /tick the Google backup/);
    assert.doesNotMatch((await (await ask({ google: true }, { GEMINI_API_KEY: undefined })).json()).error, /Google/);
    await ask({ google: true }, { AI: { run: async () => chat(GOOD) } });
    assert.equal(sent.length, 0);

    tried.length = 0;
    assert.equal((await (await ask({ google: true })).json()).model, "gemma-x");
    assert.deepEqual(tried, ["@cf/x"]); // the second Cloudflare model shares the spent allowance
    assert.equal(sent[0].headers.authorization, "Bearer k");
    assert.equal(sent[0].body.chat_template_kwargs, undefined);
    assert.equal(sent[0].body.messages[1].content[0].type, "image_url");

    globalThis.fetch = async (url, init) => JSON.parse(init.body).model === "gemma-x" ? new Response("quota", { status: 429 }) : Response.json(chat(GOOD));
    assert.equal((await (await ask({ google: true })).json()).model, "gemini-x"); // each has its own limit

    globalThis.fetch = async () => new Response("quota", { status: 429 });
    const both = await ask({ google: true });
    assert.equal(both.status, 429);
    assert.match((await both.json()).error, /backup did not answer/);
  } finally { console.error = quiet; globalThis.fetch = real; }
});

test("a busy model falls back to the second one and says which answered", async () => {
  const quiet = console.error; console.error = () => {};
  const AI = { run: async (m) => { if (m === "@cf/x") throw new Error("3040: Capacity temporarily exceeded"); return chat(GOOD); } };
  const r = await (await post({ frames: ["/9j/x"] }, "s3cret", env({ AI, FALLBACK_MODEL: "@cf/y" }))).json();
  console.error = quiet;
  assert.equal(r.model, "@cf/y");
});

test("Claude requests keep frames out of the gateway log", async () => {
  let seen;
  await post({ frames: ["/9j/x", "/9j/y"] }, "s3cret", env({ MODEL: "anthropic/claude-sonnet-5.6",
    AI: { run: async (...a) => { seen = a; return { stop_reason: "end_turn", content: [{ type: "text", text: GOOD }] }; } } }));
  assert.equal(seen[2].gateway.collectLog, false);
  assert.equal(seen[1].messages[0].content.filter((c) => c.type === "image").length, 2);
  assert.match(buildInput("@cf/x", ["/9j/x"]).messages[1].content[0].image_url.url, /^data:image\/jpeg;base64,/);
});

const finding = (likelihood, severity) => ({ aspect: "electrical", title: "t", evidence: "e", likelihood, severity, action: "a" });
const fullReport = (findings, score = 3) => chat(JSON.stringify({ summary: "s", findings, good: ["g"],
  five_s: Object.fromEntries(FIVE_S.map((s) => [s, { score, note: "n" }])) }));

test("a report ranks findings by risk and rejects impossible scores", () => {
  const r = parseReport([fullReport([finding(2, 2), finding(4, 5)]), fullReport([], 0)]);
  assert.deepEqual(r.findings.map((f) => f.risk), [20, 4]);
  assert.deepEqual(r.fiveS.map((s) => s.score), [0, 0, 0, 0, 0]);
  for (const bad of [fullReport([finding(6, 1)]), fullReport([finding(0, 1)]), fullReport([], 9), chat('{"findings":[]}'), chat("sorry")]) {
    assert.throws(() => parseReport([bad, bad]));
  }
});

test("the report endpoint is behind the same access code and uses its own prompt", async () => {
  const call = (code, AI) => worker.fetch(new Request("https://x/api/report", { method: "POST", body: '{"frames":["/9j/x"]}',
    headers: { "x-access-code": code, "content-length": "20" } }), env({ AI }));
  const sent = [];
  const AI = { run: async (_, input) => { sent.push(input.messages[0].content); return fullReport([finding(1, 1)]); } };
  assert.equal((await call("wrong", AI)).status, 401);
  assert.equal((await (await call("s3cret", AI)).json()).findings[0].risk, 1);
  assert.equal(sent.length, 2);
  assert.ok(!sent.includes(SYSTEM));
  assert.match(sent[0], /electrical: goods or equipment stored in front of an electrical panel;/);
  for (const aspect of Object.keys(VIOLATIONS)) assert.ok(sent[0].includes(`\n- ${aspect}: `), aspect);
});

/** Runs the real SQL in SQLite, which is what D1 is. */
const database = () => {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const prepare = (sql, args = []) => ({ bind: (...a) => prepare(sql, a), run: async () => db.prepare(sql).run(...args),
    first: async () => ({ ...db.prepare(sql).get(...args) }), all: async () => ({ results: db.prepare(sql).all(...args) }) });
  return { prepare, batch: (all) => Promise.all(all.map((s) => s.all())) };
};
const saved = (over = {}) => ({ id: "12345678-a", first: 1, last: 2, seen: 1, source: "a.jpg", kind: "Photo", topic: "electrical", title: "Open panel",
  severity: "High", risk: 12, evidence: "left\nside", action: "Close it", verdict: "", ...over });
const db = (body, DB, code = "s3cret") => { const text = JSON.stringify(body); return worker.fetch(new Request("https://x/api/findings", { method: "POST", body: text,
  headers: { "x-access-code": code, "content-length": String(text.length) } }), env({ DB })); };

test("findings are saved once, listed, cleared, and closed to anyone without the code", async () => {
  const DB = database();
  assert.equal((await db({ list: true }, DB, "wrong")).status, 401);
  assert.equal((await db({ list: true }, undefined)).status, 503);
  await db({ save: [saved(), saved({ id: "12345678-b" })] }, DB);
  assert.deepEqual(await (await db({ save: [saved({ verdict: "wrong" })] }, DB)).json(), { total: 2, marked: 1 });
  const { findings } = await (await db({ list: true }, DB)).json();
  assert.equal(findings.find((f) => f.id === "12345678-a").evidence, "left side");
  for (const bad of [{}, { save: [saved({ id: "x" })] }, { save: [saved({ verdict: "maybe" })] }, { save: Array(101).fill(saved()) }]) assert.equal((await db(bad, DB)).status, 400);
  await db({ clear: true }, DB);
  assert.equal((await (await db({ list: true }, DB)).json()).total, 0);
  assert.equal(cleanRow(saved({ title: "x".repeat(999), seen: "many" }))[7].length, 300);
});

test("marks reach the next check only when saving is on, and never stop one", async () => {
  const DB = database();
  await db({ save: [saved({ verdict: "wrong" }), saved({ id: "12345678-b", title: "Never marked" }), saved({ id: "12345678-c", title: "Missing guard", evidence: "", verdict: "missed" })] }, DB);
  const ask = async (learn, D = DB) => { let text; const AI = { run: async (_, i) => { text = JSON.stringify(i); return chat(GOOD); } };
    assert.equal((await post({ frames: ["/9j/x"], learn }, "s3cret", env({ AI, DB: D }))).status, 200); return text; };
  const on = await ask(true);
  assert.match(on, /False alarms[^:]*:\\n- Open panel: left side/);
  assert.doesNotMatch(on, /Never marked|Missing guard/); // only false alarms are sent
  assert.doesNotMatch(await ask(undefined), /Open panel: left side/);
  await ask(true, { prepare: () => { throw new Error("down"); } });
  assert.equal(lessonsFrom([]), "");
});
