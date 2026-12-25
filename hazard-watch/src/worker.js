// POST /api/check  {frames: ["<base64 jpeg>", ...]}  ->  {hazards, scene, model, ms}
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

Hazard classes: ${HAZARDS.join(", ")}

Reply with JSON only, no prose and no code fence:
{"hazards": [{"class": "<one of the classes>", "severity": "low|medium|high",
"evidence": "<what in the frame shows this, under 15 words>"}], "scene": "<under 10 words>"}

An empty hazards list is the correct answer for a compliant frame.`;

const SCHEMA = {
  type: "object", additionalProperties: false, required: ["hazards", "scene"],
  properties: {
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

const MAX_FRAMES = 3;
const MAX_BODY = 3_000_000;

const json = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

const ask = (n) => n === 1 ? "Review this frame."
  : `These ${n} frames span about one second, oldest first. Judge them together as one event.`;

export function buildInput(model, frames) {
  if (model.startsWith("anthropic/")) {
    return {
      max_tokens: 4000, // includes thinking, which this model cannot turn off
      system: SYSTEM,
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
      messages: [{ role: "user", content: [
        ...frames.map((data) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } })),
        { type: "text", text: ask(frames.length) }] }],
    };
  }
  return {
    max_completion_tokens: 600,
    temperature: 0,
    chat_template_kwargs: { enable_thinking: false },
    response_format: { type: "json_schema", json_schema: { name: "review", schema: SCHEMA, strict: true } },
    messages: [{ role: "system", content: SYSTEM }, { role: "user", content: [
      ...frames.map((data) => ({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${data}` } })),
      { type: "text", text: ask(frames.length) }] }],
  };
}

// Throws on anything that is not a complete, well-formed review. An unreadable answer must reach
// the operator as a failed check, never as "no hazards".
export function parseReview(raw) {
  let text;
  if (Array.isArray(raw?.content)) {
    if (raw.stop_reason !== "end_turn") throw new Error(`model stopped early: ${raw.stop_reason}`);
    text = raw.content.find((b) => b.type === "text")?.text;
  } else {
    const choice = raw?.choices?.[0];
    if (choice?.finish_reason && choice.finish_reason !== "stop") throw new Error(`model stopped early: ${choice.finish_reason}`);
    text = choice?.message?.content ?? raw?.response;
  }
  const review = typeof text === "string" ? JSON.parse(text.trim().replace(/^```(?:json)?|```$/g, "")) : text;
  if (!Array.isArray(review?.hazards)) throw new Error("no hazards list in the answer");
  for (const h of review.hazards) {
    if (!HAZARDS.includes(h?.class) || !SEVERITIES.includes(h.severity)) throw new Error("unknown hazard class or severity");
  }
  return {
    hazards: review.hazards.map((h) => ({ class: h.class, severity: h.severity, evidence: String(h.evidence ?? "") })),
    scene: String(review.scene ?? ""),
  };
}

async function sameSecret(a, b) {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));
  return crypto.subtle.timingSafeEqual(x, y);
}

async function check(request, env) {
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
      const raw = await env.AI.run(model, buildInput(model, frames),
        model.startsWith("anthropic/") ? { gateway: { id: "default", collectLog: false, skipCache: true } } : undefined);
      return json({ ...parseReview(raw), model, ms: Date.now() - started });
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
    if (pathname === "/api/check" && request.method === "POST") return check(request, env);
    return json({ error: "Not found." }, 404);
  },
};
