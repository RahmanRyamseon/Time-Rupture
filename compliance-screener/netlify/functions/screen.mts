// /api/screen matches names against the prebuilt indexes; /api/search looks up what is on them.
// POST, so names stay out of URLs, access logs and shared caches. Nothing is stored.
import { createEngine, KINDS, type Kind } from "../lib/engine.mts";
import { decode } from "../lib/snapshot.mts";
import { load } from "../lib/store.mts";

const HOUR = 3600_000;
const RECHECK_MS = 10 * 60_000;
// Older than this and the browser is told to download the lists itself.
const MAX_AGE: Record<Kind, number> = { sanctions: 36 * HOUR, watch: 7 * 24 * HOUR, pep: 7 * 24 * HOUR };
const MAX_NAMES = 50;
const MAX_NAME_LENGTH = 300;
const MAX_SEARCH_LENGTH = 100;

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });

export function createHandler(read: typeof load) {
  const engine = createEngine();
  const etag: Partial<Record<Kind, string>> = {}, metas: Partial<Record<Kind, any>> = {};
  let checkedAt = 0, job: Promise<void> | null = null;

  async function refresh() {
    // wait for both, so a later refresh never overlaps this one
    const done = await Promise.allSettled(KINDS.map(async (kind) => {
      try {
        const got = await read(kind, etag[kind]);
        if (!got) return;
        const snap = decode(got.data);
        engine.mount(kind, snap.store, snap.meta);
        metas[kind] = snap.meta; etag[kind] = got.etag;
      } catch (e) {
        // without the watchlists, sanctions and PEPs are still answered; watch reads "unavailable"
        if (!metas[kind] && kind !== "watch") throw e;
        console.warn(metas[kind] ? `Keeping the loaded ${kind} index:` : `No ${kind} index:`, (e as Error).message); // until MAX_AGE
      }
    }));
    for (const d of done) if (d.status === "rejected") throw d.reason;
    checkedAt = Date.now();
  }
  async function ready() {
    if (Date.now() - checkedAt > RECHECK_MS) await (job ??= refresh().finally(() => { job = null; }));
    for (const kind of KINDS) if (metas[kind] && Date.now() - metas[kind].retrievedAt > MAX_AGE[kind]) throw new Error(`${kind} index is too old`);
  }

  return async (req: Request): Promise<Response> => {
    let names: unknown = null, min: unknown, find: any = null;
    if (req.method === "POST") {
      let body: any;
      try { body = Object(await req.json()); } catch { return json({ error: "Expected a JSON body" }, 400); }
      if (new URL(req.url).pathname === "/api/search") {
        find = searchOptions(body);
        if (!find) return json({ error: `Expected a search text of up to ${MAX_SEARCH_LENGTH} characters` }, 400);
      } else ({ names, min } = body);
      if (min !== undefined && !(typeof min === "number" && min >= 0.7 && min <= 1)) return json({ error: "min must be between 0.7 and 1" }, 400);
      if (!find && (!Array.isArray(names) || !names.length || names.length > MAX_NAMES || names.some((n) => typeof n !== "string" || n.length > MAX_NAME_LENGTH)))
        return json({ error: `Expected 1 to ${MAX_NAMES} names of up to ${MAX_NAME_LENGTH} characters` }, 400);
    }
    try { await ready(); } catch (e) { console.warn("Index unavailable:", (e as Error).message); return json({ error: "Index unavailable" }, 503); }
    if (find) return json(engine.search(find));
    if (!names) return json(metas);
    return json({ retrievedAt: metas.sanctions.retrievedAt, pepRetrievedAt: metas.pep.retrievedAt, results: (names as string[]).map((n) => engine.match(n, min as number | undefined)) });
  };
}

const pick = (v: unknown, ok: RegExp) => (typeof v === "string" && ok.test(v) ? v : undefined);
function searchOptions(b: any) {
  if (typeof b.q !== "string" || !b.q.trim() || b.q.length > MAX_SEARCH_LENGTH) return null;
  const whole = (v: unknown, max: number) => (Number.isInteger(v) && (v as number) >= 0 ? Math.min(v as number, max) : undefined);
  return {
    q: b.q, mode: pick(b.mode, /^(smart|starts|exact)$/), group: pick(b.group, /^[a-z_]{1,30}$/), type: pick(b.type, /^[a-z]{1,10}$/),
    country: pick(b.country, /^[a-z-]{2,8}$/), born: pick(b.born, /^\d{4}$/), limit: whole(b.limit, 100), offset: whole(b.offset, 10_000),
  };
}

let handler: ReturnType<typeof createHandler> | undefined;
export default (req: Request) => (handler ??= createHandler(load))(req);

export const config = {
  path: ["/api/screen", "/api/search"],
  method: ["GET", "POST"],
  rateLimit: { action: "rate_limit", aggregateBy: ["ip", "domain"], windowSize: 60, windowLimit: 300 },
};
