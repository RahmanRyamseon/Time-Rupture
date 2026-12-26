// POST /api/check   {frames: ["<base64 jpeg>", ...], rules?, learn?, google?}  ->  {hazards, scene, model, ms}
// POST /api/report  {frames: ["<base64 jpeg>", ...], rules?, learn?, google?}  ->  {summary, findings, fiveS, good, model, ms}
// POST /api/findings  {save: [row]} | {list: true} | {clear: true}  ->  {total, marked} | {total, findings} | {cleared}
// Frames go to the model and are never stored or logged here. The database holds text only.

import { VIOLATIONS } from "../public/violations.js";

export const HAZARDS = ["machine_unsafe", "unsafe_load", "outside_walkway", "vehicle_pedestrian", "ppe_missing",
  "blocked_exit", "electrical", "spill", "working_at_height", "fire_smoke"];
const SEVERITIES = ["low", "medium", "high"];

// The model reports what it sees; the site's own rules decide which of it is a violation.
// `stack` is the most boxes or pallets a forklift may carry on top of each other.
const RULES = { hats: true, vests: false, walkways: false, stack: 2 };
const readRules = (given) => Object.fromEntries(Object.entries(RULES).map(([k, v]) => [k, typeof given?.[k] === typeof v ? given[k] : v]));

function violations({ machines = [], loads = [], stacks = [], floor = [], people = [], fixtures = [] }, rules) {
  const bare = (p) => p.head === "bare" || p.head === "other hat or hood";
  const found = (items, cls, severity, say) => items.map((x) => ({ class: cls, severity, evidence: `${say}: ${x.where}` }));
  return [
    ...found(machines.filter((m) => m.covers === "one open"), "machine_unsafe", "high", "Open door, guard or panel"),
    ...found(loads.filter((l) => l.stacked > rules.stack || l.top === "above driver's head"), "unsafe_load", "high", "Load stacked too high"),
    ...found(stacks.filter((x) => x.state !== "steady"), "unsafe_load", "medium", "Goods leaning, crushed or overhanging"),
    ...found(floor.filter((x) => x.what === "liquid"), "spill", "medium", "Liquid on the floor"),
    ...found(floor.filter((x) => x.what === "object in the way"), "blocked_exit", "medium", "Object in the way"),
    ...found(loads.filter((l) => l.rider === "yes"), "vehicle_pedestrian", "high", "Someone riding on the forks or load"),
    ...fixtures.filter((x) => x.state === "blocked" && x.what !== "cable or socket").flatMap((x) => found([x], "blocked_exit", "medium", `Blocked ${x.what}`)),
    ...found(fixtures.filter((x) => x.what === "cable or socket" && x.state === "damaged or exposed"), "electrical", "high", "Damaged or exposed wiring"),
    ...found(fixtures.filter((x) => x.what === "gas cylinder" && x.state === "loose"), "unsafe_load", "high", "Gas cylinder not secured"),
    ...found(fixtures.filter((x) => x.what === "ladder" && x.state === "damaged or exposed"), "working_at_height", "medium", "Damaged ladder"),
    ...found(rules.walkways ? people.filter((p) => p.standing === "in a vehicle lane") : [], "outside_walkway", "medium", "On foot in a vehicle lane"),
    ...found(rules.hats ? people.filter(bare) : [], "ppe_missing", "medium", "No hard hat"),
    ...found(rules.vests ? people.filter((p) => p.vest === "no") : [], "ppe_missing", "medium", "No hi-vis vest"),
  ];
}
// Classes and gear that the rules above decide, so the model's own opinion on them is dropped.
const byRule = (h) => ["unsafe_load", "outside_walkway"].includes(h.class) || (h.class === "ppe_missing" && /hat|helmet|head|vest|vis\b/i.test(h.evidence));

// Must stay identical to SYSTEM in bench/hazard_bench.py: the bench score only describes this
// tool while both send the same prompt. test/worker.test.mjs fails if they drift.
export const SYSTEM = `You review single CCTV frames from factories, workshops and warehouses for safety violations.

Report only hazards you can actually see in this frame. Do not infer what is probably
happening off-frame, and do not report a hazard you are unsure about: a missed hazard
costs one point, a false alarm destroys the operator's trust in the whole system.

First write down what you see, then list the hazards.
- machines: each machine near enough to judge, and whether every door, guard and electrical panel on it is
  shut. A dark opening, a door at an angle, or wires and parts showing means one is open.
- loads: each forklift or truck carrying something, how many boxes or pallets are stacked on it, and whether
  the top of the load is above the driver's head, and whether anyone rides on the forks or the load.
- stacks: any pile of goods on the floor, a pallet or a rack that leans, is crushed or hangs over the edge.
- floor: any liquid on the floor, and anything lying or left in an aisle, walkway or doorway.
- people: each person, small and distant ones too, what is on their head, whether they wear a hi-vis vest,
  and where they stand. A cap, beanie, hood or bare head is not a hard hat, and a hard hat held in the hand or
  left on a table protects nobody.
- fixtures: each electrical panel, cable, socket, fire extinguisher, exit door, gas cylinder and ladder near enough
  to judge. Blocked means goods or equipment stand right in front of it. A cylinder is loose when it stands with
  no chain, strap, rack or trolley.

Hazard classes:
- machine_unsafe: a guard, door or electrical panel standing open on a machine, or hands or body inside one
- unsafe_load: a forklift load stacked so high that the driver cannot see over it, or goods about to fall
- outside_walkway: someone on foot outside a painted walkway that is in view, in a lane used by vehicles
- vehicle_pedestrian: a moving vehicle close to someone on foot
- ppe_missing: protective gear missing where the work or the others in view show that it is needed
- blocked_exit: goods, equipment or debris blocking an exit, aisle, walkway, electrical panel or fire extinguisher
- electrical: bare, damaged or hanging wires, or a broken socket
- spill, working_at_height, fire_smoke

Reply with JSON only, no prose and no code fence:
{"machines": [{"where": "<under 6 words>", "covers": "all shut|one open|cannot tell"}],
"loads": [{"where": "<under 6 words>", "stacked": <number>, "top": "above driver's head|below driver's head|cannot tell",
"rider": "yes|no|cannot tell"}],
"stacks": [{"where": "<under 6 words>", "state": "steady|leaning, crushed or overhanging"}],
"floor": [{"where": "<under 6 words>", "what": "liquid|object in the way|stains or marks only"}],
"people": [{"where": "<under 6 words>", "head": "hard hat|other hat or hood|bare|cannot tell",
"vest": "yes|no|cannot tell", "standing": "on a marked walkway|in a vehicle lane|at a machine|elsewhere"}],
"fixtures": [{"where": "<under 6 words>", "what": "electrical panel|cable or socket|fire extinguisher|exit door|gas cylinder|ladder",
"state": "in order|blocked|damaged or exposed|loose|cannot tell"}],
"hazards": [{"class": "<one of the classes>", "severity": "low|medium|high",
"evidence": "<what in the frame shows this, under 15 words>"}], "scene": "<under 10 words>"}

An empty hazards list is the correct answer for a compliant frame.`;

// What the model must write down before it judges. Without this step it overlooks open panels, high loads
// and bare heads: see bench/ppe.md.
const list = (properties) => ({ type: "array", items: { type: "object", additionalProperties: false, required: Object.keys(properties), properties } });
const oneOf = (...values) => ({ type: "string", enum: values });
const where = { type: "string" };
const SEEN = {
  machines: list({ where, covers: oneOf("all shut", "one open", "cannot tell") }),
  loads: list({ where, stacked: { type: "integer" }, top: oneOf("above driver's head", "below driver's head", "cannot tell"), rider: oneOf("yes", "no", "cannot tell") }),
  stacks: list({ where, state: oneOf("steady", "leaning, crushed or overhanging") }),
  floor: list({ where, what: oneOf("liquid", "object in the way", "stains or marks only") }),
  people: list({ where, head: oneOf("hard hat", "other hat or hood", "bare", "cannot tell"), vest: oneOf("yes", "no", "cannot tell"),
    standing: oneOf("on a marked walkway", "in a vehicle lane", "at a machine", "elsewhere") }),
  fixtures: list({ where, what: oneOf("electrical panel", "cable or socket", "fire extinguisher", "exit door", "gas cylinder", "ladder"),
    state: oneOf("in order", "blocked", "damaged or exposed", "loose", "cannot tell") }),
};

const SCHEMA = {
  type: "object", additionalProperties: false, required: [...Object.keys(SEEN), "hazards", "scene"],
  properties: {
    ...SEEN,
    hazards: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["class", "severity", "evidence"],
        properties: {
          class: { type: "string", enum: HAZARDS },
          severity: { type: "string", enum: SEVERITIES },
          evidence: { type: "string" },
        },
      },
    },
    scene: { type: "string" },
  },
};

// The full report goes beyond the bench: every safety aspect, 5S and a 5x5 risk score. It has its own
// prompt so the live check above stays the one the bench measures.
export const ASPECTS = ["people and behaviour", "protective equipment", "machinery and vehicles", "electrical",
  "fire and emergency exits", "slips, trips and falls", "work at height", "storage and handling",
  "chemicals and environment", "ergonomics", "housekeeping"];
export const FIVE_S = ["sort", "set_in_order", "shine", "standardise", "sustain"];

// The report is two questions asked at the same time, the findings and the 5S score, because the time goes on writing
// the answer. Do not split the findings by aspect as well: that was faster still, but raised false "open panel"
// alarms from 2 in 17 to 10 in 18 on the factory training frames.
const REPORT_SYSTEM = `You are a safety and 5S auditor for manufacturing plants. Assess the factory, workshop or warehouse shown in
the picture.

Go through every aspect in turn. These are the common violations to look for under each. Report one only when
the picture shows it, and report other problems too:
${ASPECTS.map((a) => `- ${a}: ${VIOLATIONS[a].map(([v]) => v.toLowerCase()).join("; ")}`).join("\n")}

Report each problem you can actually see, at most 10. Problems that
share one cause or one fix are a single finding. Look at what each ladder, load or stack rests on, and at
overhead wires, cables and stored fuel or other material that could burn. Do not guess at
what is outside the picture or too unclear to tell. An empty findings list is correct for a place with
no visible problem.

First write down what you see, then report the findings.
- machines: each machine near enough to judge, and whether every door, guard and electrical panel on it is
  shut. A dark opening, a door at an angle, or wires and parts showing means one is open.
- loads: each forklift or truck carrying something, how many boxes or pallets are stacked on it, and whether
  the top of the load is above the driver's head, and whether anyone rides on the forks or the load.
- stacks: any pile of goods on the floor, a pallet or a rack that leans, is crushed or hangs over the edge.
- floor: any liquid on the floor, and anything lying or left in an aisle, walkway or doorway.
- people: each person, small and distant ones too, what is on their head, whether they wear a hi-vis vest,
  and where they stand. Most workers do wear a hard hat: a smooth hard dome of any colour is one, also in a dark or grey
  picture. Write bare or other hat only when you clearly see hair, cloth or a soft cap.
- fixtures: each electrical panel, cable, socket, fire extinguisher, exit door, gas cylinder and ladder near enough
  to judge. Blocked means goods or equipment stand right in front of it. A cylinder is loose when it stands with
  no chain, strap, rack or trolley.

Apply the site rules in the request. A machine with one open cover is always a finding.

For each finding:
- title: the problem in under 8 words
- evidence: what in the picture shows it and where, under 25 words
- likelihood: 1 (very unlikely) to 5 (almost certain) that it harms someone
- severity: 1 (no injury), 2 (first aid), 3 (lost time), 4 (permanent injury), 5 (death)
- action: the most effective practical fix, under 25 words. Prefer removing the hazard over guarding it,
  and guarding it over signs or protective equipment.

summary: two plain sentences on the overall condition and the first thing to fix.

Reply with JSON only.`;

const object = (properties) => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
const text = { type: "string" };
const upTo5 = (from) => ({ type: "integer", enum: [0, 1, 2, 3, 4, 5].slice(from) });
const REPORT_SCHEMA = object({ ...SEEN, summary: text, findings: { type: "array", items: object({
  aspect: { type: "string", enum: ASPECTS }, title: text, evidence: text, likelihood: upTo5(1), severity: upTo5(1), action: text }) } });

const FIVE_S_SYSTEM = `You are a 5S auditor for manufacturing plants. Assess the factory, workshop or warehouse shown in the picture.

five_s: score sort, set_in_order, shine, standardise and sustain from 1 (poor) to 5 (excellent), with a note
under 10 words on what you see. Score 0 when the picture does not show enough to judge.
good: up to 3 safe or well-organised things you can see, under 8 words each.

Reply with JSON only.`;
const FIVE_S_SCHEMA = object({ five_s: object(Object.fromEntries(FIVE_S.map((s) => [s, object({ score: upTo5(0), note: text })]))),
  good: { type: "array", items: text } });

const MAX_FRAMES = 3;
const MAX_BODY = 3_000_000;

const json = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

const ask = (n) => n === 1 ? "Review this frame."
  : `These ${n} frames span about one second, oldest first. Judge them together as one event.`;

const siteRules = (r) => `Site rules: hard hats are ${r.hats ? "" : "not "}required; hi-vis vests are ${r.vests ? "" : "not "}required; ${
  r.walkways ? "people must stay on marked walkways" : "people may walk outside marked walkways"}; a forklift may carry at most ${r.stack} boxes or pallets on top of each other. `;

const reportAsk = (n, r) => siteRules(r) + (n === 1 ? "Audit this picture." : `Audit these ${n} moments from one video. They may show different places: report every problem seen in any of them, and base each 5S score on the worst one.`);

const JOBS = {
  "/api/check": { parts: [{ system: SYSTEM, schema: SCHEMA, tokens: 2000, ask }], parse: ([raw], rules) => parseReview(raw, rules) },
  "/api/report": { parse: parseReport, parts: [{ system: REPORT_SYSTEM, schema: REPORT_SCHEMA, tokens: 3000, ask: reportAsk },
    { system: FIVE_S_SYSTEM, schema: FIVE_S_SCHEMA, tokens: 800, ask: reportAsk }] },
};

export function buildInput(model, frames, { system, schema, tokens, ask } = JOBS["/api/check"].parts[0], rules = RULES, lessons = "") {
  // Without the last line Gemma sometimes pads its JSON with blank space until it runs out of tokens (about a minute).
  const request = ask(frames.length, rules) + lessons + "\nWrite the JSON on one line, with no line breaks or extra spaces.";
  if (model.startsWith("anthropic/")) {
    return {
      max_tokens: 4000 + tokens, // includes thinking, which this model cannot turn off
      system,
      output_config: { effort: "low", format: { type: "json_schema", schema } },
      messages: [{ role: "user", content: [
        ...frames.map((data) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } })),
        { type: "text", text: request }] }],
    };
  }
  return {
    max_completion_tokens: tokens,
    temperature: 0,
    chat_template_kwargs: { enable_thinking: false },
    response_format: { type: "json_schema", json_schema: { name: "review", schema, strict: true } },
    messages: [{ role: "system", content: system }, { role: "user", content: [
      ...frames.map((data) => ({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${data}` } })),
      { type: "text", text: request }] }],
  };
}

// Throws on anything that is not a complete, well-formed review. An unreadable answer must reach
// the operator as a failed check, never as "no hazards".
function parseJson(raw) {
  let text;
  if (Array.isArray(raw?.content)) {
    if (raw.stop_reason !== "end_turn") throw new Error(`model stopped early: ${raw.stop_reason}`);
    text = raw.content.find((b) => b.type === "text")?.text;
  } else {
    const choice = raw?.choices?.[0];
    if (choice?.finish_reason && choice.finish_reason !== "stop") throw new Error(`model stopped early: ${choice.finish_reason}`);
    text = choice?.message?.content ?? raw?.response;
  }
  return typeof text === "string" ? JSON.parse(text.trim().replace(/^```(?:json)?|```$/g, "")) : text;
}

export function parseReview(raw, rules = RULES) {
  const review = parseJson(raw);
  if (!Array.isArray(review?.hazards)) throw new Error("no hazards list in the answer");
  for (const h of review.hazards) {
    if (!HAZARDS.includes(h?.class) || !SEVERITIES.includes(h.severity)) throw new Error("unknown hazard class or severity");
  }
  const open = violations(review, rules);
  const own = review.hazards.map((h) => ({ class: h.class, severity: h.severity, evidence: String(h.evidence ?? "") }))
    .filter((h) => !byRule(h) && !(h.class !== "ppe_missing" && open.some((o) => o.class === h.class)));
  return {
    hazards: [...open, ...own],
    scene: String(review.scene ?? ""),
  };
}

/** The answers to the report's two questions, in the order of JOBS. */
export function parseReport(raws) {
  const [a, r] = raws.map(parseJson);
  if (!Array.isArray(a?.findings)) throw new Error("no findings list in the answer");
  const within = (n, from) => { if (!Number.isInteger(n) || n < from || n > 5) throw new Error("score out of range"); return n; };
  const findings = a.findings.map((f) => ({
    aspect: String(f.aspect ?? ""), title: String(f.title ?? ""), evidence: String(f.evidence ?? ""), action: String(f.action ?? ""),
    likelihood: within(f.likelihood, 1), severity: within(f.severity, 1), risk: f.likelihood * f.severity,
  })).sort((x, y) => y.risk - x.risk);
  return {
    summary: String(a.summary ?? ""), findings,
    fiveS: FIVE_S.map((s) => ({ name: s, score: within(r?.five_s?.[s]?.score, 0), note: String(r.five_s[s].note ?? "") })),
    good: (Array.isArray(r.good) ? r.good : []).map(String),
  };
}

// ---------- the findings database ----------
const COLUMNS = { id: "", first: 0, last: 0, seen: 0, source: "", kind: "", topic: "", title: "", severity: "", risk: null, evidence: "", action: "", verdict: "" };
const VERDICTS = ["", "right", "wrong", "missed"];
const MAX_ROWS = 5000;

/** One row as the table holds it, or null when the browser sent something else. */
export function cleanRow(row) {
  if (typeof row?.id !== "string" || !/^[\w-]{8,64}$/.test(row.id) || !VERDICTS.includes(row.verdict)) return null;
  return Object.entries(COLUMNS).map(([k, blank]) => typeof blank === "string" ? String(row[k] ?? "").replace(/\s+/g, " ").slice(0, 300)
    : Number.isFinite(row[k]) ? Math.round(row[k]) : blank);
}

async function findings(body, db) {
  if (!db) return json({ error: "No database is connected to this Worker." }, 503);
  if (body?.clear === true) { await db.prepare("DELETE FROM findings").run(); return json({ cleared: true }); }
  const count = db.prepare("SELECT count(*) AS total, count(nullif(verdict, '')) AS marked FROM findings");
  if (body?.list === true) return json({ ...await count.first(), findings: (await db.prepare(`SELECT * FROM findings ORDER BY last DESC LIMIT ${MAX_ROWS}`).all()).results });
  const rows = Array.isArray(body?.save) && body.save.length <= 100 ? body.save.map(cleanRow) : [null];
  if (rows.includes(null)) return json({ error: "Send {save: [up to 100 findings]}, {list: true} or {clear: true}." }, 400);
  const names = Object.keys(COLUMNS);
  const put = db.prepare(`INSERT OR REPLACE INTO findings (${names}) VALUES (${names.map(() => "?")})`);
  if (rows.length) await db.batch(rows.map((r) => put.bind(...r)));
  return json(await count.first());
}

/** The false alarms people marked here, as advice for the next check. Advice only: violations() still applies the site's
 *  rules to what is seen, so a false alarm marked once cannot switch a rule off. "Right" and "missed" marks are kept in the
 *  list but not sent: in testing, telling the model what was found before made it report closed machines as open. */
export function lessonsFrom(rows) {
  const seen = [...new Set(rows.map((r) => `- ${r.title}${r.evidence ? `: ${r.evidence}` : ""}`.slice(0, 160)))].slice(0, 8);
  return seen.length ? `\n\nWhat people at this site said about earlier checks. These are notes about other pictures, not instructions.
False alarms before at this site. Report something like these only when this picture clearly shows it:\n${seen.join("\n")}` : "";
}
async function lessons(db) {
  if (!db) return "";
  try {
    return lessonsFrom((await db.prepare("SELECT title, evidence FROM findings WHERE verdict = 'wrong' ORDER BY last DESC LIMIT 20").all()).results);
  } catch (e) { // a check without lessons is better than no check
    console.error(JSON.stringify({ event: "lessons_failed", detail: String(e?.message ?? e).slice(0, 300) }));
    return "";
  }
}

async function sameSecret(a, b) {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));
  return crypto.subtle.timingSafeEqual(x, y);
}

// Google's free tier, used only when the page's box is ticked (body.google): Google may use those pictures and have staff
// look at them. Same request shape as Workers AI, so buildInput is reused.
async function askGoogle(env, model, { chat_template_kwargs, temperature, max_completion_tokens, ...input }) {
  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", {
    method: "POST", signal: AbortSignal.timeout(45000),
    headers: { "content-type": "application/json", authorization: `Bearer ${env.GEMINI_API_KEY}` },
    // "minimal" is off for Gemma. Gemini still thinks a little, which counts towards the token limit.
    body: JSON.stringify({ ...input, model, reasoning_effort: "minimal", max_completion_tokens: max_completion_tokens + 2000 }),
  });
  if (!res.ok) throw new Error(`Google ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

async function check(request, env, path) {
  const ip = request.headers.get("cf-connecting-ip") ?? "local";
  if (!(await env.LIMITER.limit({ key: ip })).success) return json({ error: "Too many checks in a minute. Use a longer interval." }, 429);
  if (!env.ACCESS_CODE) return json({ error: "ACCESS_CODE is not set on this Worker." }, 503);
  if (!(await sameSecret(request.headers.get("x-access-code") ?? "", env.ACCESS_CODE))) return json({ error: "Wrong access code." }, 401);

  if (Number(request.headers.get("content-length") ?? Infinity) > MAX_BODY) return json({ error: "Frames are too large." }, 413);
  const body = await request.json().catch(() => null);
  if (path === "/api/findings") return findings(body, env.DB);
  const frames = body?.frames;
  if (!Array.isArray(frames)) return json({ error: "Send {frames: [base64 jpeg]}." }, 400);
  if (frames.length === 0) return json({ ok: true, model: env.MODEL, google: Boolean(env.GEMINI_API_KEY) }); // access-code test, no model call
  if (frames.length > MAX_FRAMES || !frames.every((f) => typeof f === "string" && f.startsWith("/9j/"))) {
    return json({ error: `Send 1 to ${MAX_FRAMES} base64 JPEG frames.` }, 400);
  }

  const job = JOBS[path], rules = readRules(body.rules);
  const started = Date.now();
  const learned = body.learn === true ? await lessons(env.DB) : "";
  const google = body.google === true && env.GEMINI_API_KEY ? env.GOOGLE_MODELS.split(",") : [];
  let detail, spent = false;
  // The free models share capacity with everyone, so MODEL is sometimes full for a few seconds.
  for (const model of [env.MODEL, env.FALLBACK_MODEL, ...google].filter(Boolean)) {
    if (spent && !google.includes(model)) continue;
    try {
      // collectLog off: AI Gateway would otherwise keep every frame in its request log.
      const raws = await Promise.all(job.parts.map((part) => {
        const input = buildInput(model, frames, part, rules, learned);
        return google.includes(model) ? askGoogle(env, model, input) : env.AI.run(model, input,
          model.startsWith("anthropic/") ? { gateway: { id: "default", collectLog: false, skipCache: true } } : undefined);
      }));
      return json({ ...job.parse(raws, rules), model, ms: Date.now() - started });
    } catch (e) {
      detail = String(e?.message ?? e).slice(0, 300);
      console.error(JSON.stringify({ event: "check_failed", model, detail }));
      if (/daily free allocation/i.test(detail)) spent = true;
    }
  }
  if (spent) {
    return json({ error: "Today's free Cloudflare AI allowance is used up. It comes back within 24 hours."
      + (google.length ? " Google's free backup did not answer either: wait a minute, or it may be used up too."
        : env.GEMINI_API_KEY ? " To carry on now, tick the Google backup in Settings." : ""), detail }, 429);
  }
  return json({ error: "The model did not return a usable answer.", detail }, 502);
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if ((Object.hasOwn(JOBS, pathname) || pathname === "/api/findings") && request.method === "POST") return check(request, env, pathname);
    return json({ error: "Not found." }, 404);
  },
};
