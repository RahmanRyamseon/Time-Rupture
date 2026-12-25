// POST /api/check   {frames: ["<base64 jpeg>", ...]}  ->  {hazards, scene, model, ms}
// POST /api/report  {frames: ["<base64 jpeg>", ...]}  ->  {summary, findings, fiveS, good, model, ms}
// Frames go to the model and are never stored or logged here.

export const HAZARDS = ["vehicle_pedestrian", "ppe_missing", "blocked_exit", "spill",
  "working_at_height", "fire_smoke"];
const SEVERITIES = ["low", "medium", "high"];

// Must stay identical to SYSTEM in bench/hazard_bench.py: the bench score only describes this
// tool while both send the same prompt. test/worker.test.mjs fails if they drift.
export const SYSTEM = `You review single CCTV frames from industrial sites for safety hazards.

Report only hazards you can actually see in this frame. Do not infer what is probably
happening off-frame, and do not report a hazard you are unsure about: a missed hazard
costs one point, a false alarm destroys the operator's trust in the whole system.

Before listing hazards, look at each person in turn, small and distant ones too, and at what is on
their head. A cap, beanie, hood or bare head is not a hard hat, and a hard hat held in the hand or left
on a table protects nobody.

Hazard classes: ${HAZARDS.join(", ")}

Reply with JSON only, no prose and no code fence:
{"people": [{"where": "<under 6 words>", "head": "hard hat|other hat or hood|bare|cannot tell"}],
"hazards": [{"class": "<one of the classes>", "severity": "low|medium|high",
"evidence": "<what in the frame shows this, under 15 words>"}], "scene": "<under 10 words>"}

An empty hazards list is the correct answer for a compliant frame.`;

// Writing down each head first is what makes the model see a missing hard hat: see bench/ppe.md.
const PEOPLE = { type: "array", items: { type: "object", additionalProperties: false, required: ["where", "head"],
  properties: { where: { type: "string" }, head: { type: "string", enum: ["hard hat", "other hat or hood", "bare", "cannot tell"] } } } };

const SCHEMA = {
  type: "object", additionalProperties: false, required: ["people", "hazards", "scene"],
  properties: {
    people: PEOPLE,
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

const REPORT_SYSTEM = `You are a workplace safety and 5S auditor. Assess the place shown in the picture.

Go through every aspect in turn: ${ASPECTS.join("; ")}.
Report each problem you can actually see, at most 10. Problems that
share one cause or one fix are a single finding. Look at what each ladder, load or stack rests on, and at
overhead wires, cables and stored fuel or other material that could burn. Do not guess at
what is outside the picture or too unclear to tell. An empty findings list is correct for a place with
no visible problem.

First, in people, write down every person, small and distant ones too, and what is on their head. Most
workers do wear a hard hat: a smooth hard dome of any colour is one, also in a dark or grey picture. Write
bare or other hat only when you clearly see hair, cloth or a soft cap, and cannot tell when the head is
small or unclear. Report a missing hard hat only for a person you wrote down as bare or other hat.

For each finding:
- title: the problem in under 8 words
- evidence: what in the picture shows it and where, under 25 words
- likelihood: 1 (very unlikely) to 5 (almost certain) that it harms someone
- severity: 1 (no injury), 2 (first aid), 3 (lost time), 4 (permanent injury), 5 (death)
- action: the most effective practical fix, under 25 words. Prefer removing the hazard over guarding it,
  and guarding it over signs or protective equipment.

5S: score sort, set_in_order, shine, standardise and sustain from 1 (poor) to 5 (excellent), with a note
under 15 words on what you see. Score 0 when the picture does not show enough to judge.

summary: two plain sentences on the overall condition and the first thing to fix.
good: up to 3 safe or well-organised things you can see.

Reply with JSON only.`;

const object = (properties) => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
const text = { type: "string" };
const upTo5 = (from) => ({ type: "integer", enum: [0, 1, 2, 3, 4, 5].slice(from) });
const REPORT_SCHEMA = object({
  people: PEOPLE,
  summary: text,
  findings: { type: "array", items: object({
    aspect: { type: "string", enum: ASPECTS }, title: text, evidence: text,
    likelihood: upTo5(1), severity: upTo5(1), action: text }) },
  five_s: object(Object.fromEntries(FIVE_S.map((s) => [s, object({ score: upTo5(0), note: text })]))),
  good: { type: "array", items: text },
});

const MAX_FRAMES = 3;
const MAX_BODY = 3_000_000;

const json = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

const ask = (n) => n === 1 ? "Review this frame."
  : `These ${n} frames span about one second, oldest first. Judge them together as one event.`;

const JOBS = {
  "/api/check": { system: SYSTEM, schema: SCHEMA, tokens: 900, ask, parse: parseReview },
  "/api/report": { system: REPORT_SYSTEM, schema: REPORT_SCHEMA, tokens: 3000, parse: parseReport,
    ask: (n) => n === 1 ? "Audit this picture." : `Audit these ${n} moments from one video. They may show different places: report every problem seen in any of them, and base each 5S score on the worst one.` },
};

export function buildInput(model, frames, { system, schema, tokens, ask } = JOBS["/api/check"]) {
  if (model.startsWith("anthropic/")) {
    return {
      max_tokens: 4000 + tokens, // includes thinking, which this model cannot turn off
      system,
      output_config: { effort: "low", format: { type: "json_schema", schema } },
      messages: [{ role: "user", content: [
        ...frames.map((data) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } })),
        { type: "text", text: ask(frames.length) }] }],
    };
  }
  return {
    max_completion_tokens: tokens,
    temperature: 0,
    chat_template_kwargs: { enable_thinking: false },
    response_format: { type: "json_schema", json_schema: { name: "review", schema, strict: true } },
    messages: [{ role: "system", content: system }, { role: "user", content: [
      ...frames.map((data) => ({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${data}` } })),
      { type: "text", text: ask(frames.length) }] }],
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

export function parseReview(raw) {
  const review = parseJson(raw);
  if (!Array.isArray(review?.hazards)) throw new Error("no hazards list in the answer");
  for (const h of review.hazards) {
    if (!HAZARDS.includes(h?.class) || !SEVERITIES.includes(h.severity)) throw new Error("unknown hazard class or severity");
  }
  return {
    hazards: review.hazards.map((h) => ({ class: h.class, severity: h.severity, evidence: String(h.evidence ?? "") })),
    scene: String(review.scene ?? ""),
  };
}

export function parseReport(raw) {
  const r = parseJson(raw);
  if (!Array.isArray(r?.findings)) throw new Error("no findings list in the answer");
  const within = (n, from) => { if (!Number.isInteger(n) || n < from || n > 5) throw new Error("score out of range"); return n; };
  return {
    summary: String(r.summary ?? ""),
    findings: r.findings.map((f) => ({
      aspect: String(f.aspect ?? ""), title: String(f.title ?? ""), evidence: String(f.evidence ?? ""), action: String(f.action ?? ""),
      likelihood: within(f.likelihood, 1), severity: within(f.severity, 1), risk: f.likelihood * f.severity,
    })).sort((a, b) => b.risk - a.risk),
    fiveS: FIVE_S.map((s) => ({ name: s, score: within(r.five_s?.[s]?.score, 0), note: String(r.five_s[s].note ?? "") })),
    good: (Array.isArray(r.good) ? r.good : []).map(String),
  };
}

async function sameSecret(a, b) {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));
  return crypto.subtle.timingSafeEqual(x, y);
}

async function check(request, env, job) {
  const ip = request.headers.get("cf-connecting-ip") ?? "local";
  if (!(await env.LIMITER.limit({ key: ip })).success) return json({ error: "Too many checks in a minute. Use a longer interval." }, 429);
  if (!env.ACCESS_CODE) return json({ error: "ACCESS_CODE is not set on this Worker." }, 503);
  if (!(await sameSecret(request.headers.get("x-access-code") ?? "", env.ACCESS_CODE))) return json({ error: "Wrong access code." }, 401);

  if (Number(request.headers.get("content-length") ?? Infinity) > MAX_BODY) return json({ error: "Frames are too large." }, 413);
  const body = await request.json().catch(() => null);
  const frames = body?.frames;
  if (!Array.isArray(frames)) return json({ error: "Send {frames: [base64 jpeg]}." }, 400);
  if (frames.length === 0) return json({ ok: true, model: env.MODEL }); // access-code test, no model call
  if (frames.length > MAX_FRAMES || !frames.every((f) => typeof f === "string" && f.startsWith("/9j/"))) {
    return json({ error: `Send 1 to ${MAX_FRAMES} base64 JPEG frames.` }, 400);
  }

  const started = Date.now();
  let detail;
  // The free models share capacity with everyone, so MODEL is sometimes full for a few seconds.
  for (const model of [env.MODEL, env.FALLBACK_MODEL].filter(Boolean)) {
    try {
      // collectLog off: AI Gateway would otherwise keep every frame in its request log.
      const raw = await env.AI.run(model, buildInput(model, frames, job),
        model.startsWith("anthropic/") ? { gateway: { id: "default", collectLog: false, skipCache: true } } : undefined);
      return json({ ...job.parse(raw), model, ms: Date.now() - started });
    } catch (e) {
      detail = String(e?.message ?? e).slice(0, 300);
      console.error(JSON.stringify({ event: "check_failed", model, detail }));
      if (/daily free allocation/i.test(detail)) {
        return json({ error: "Today's free Cloudflare AI allowance is used up. It resets at 00:00 UTC." }, 429);
      }
    }
  }
  return json({ error: "The model did not return a usable answer.", detail }, 502);
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (Object.hasOwn(JOBS, pathname) && request.method === "POST") return check(request, env, JOBS[pathname]);
    return json({ error: "Not found." }, 404);
  },
};
