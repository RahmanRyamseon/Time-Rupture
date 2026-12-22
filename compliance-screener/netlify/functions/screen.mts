// Matches names against the prebuilt sanctions and PEP indexes.
// POST, so names stay out of URLs, access logs and shared caches. Nothing is stored.
import { createEngine, type Kind } from "../lib/engine.mts";
import { decode } from "../lib/snapshot.mts";
import { load } from "../lib/store.mts";

const HOUR = 3600_000;
const RECHECK_MS = 10 * 60_000;
// Older than this and the browser is told to download the lists itself.
const MAX_AGE: Record<Kind, number> = { sanctions: 36 * HOUR, pep: 7 * 24 * HOUR };
const MAX_NAMES = 50;
const MAX_NAME_LENGTH = 300;

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });

export function createHandler(read: typeof load) {
  const engine = createEngine();
  const kinds: Kind[] = ["sanctions", "pep"];
  const etag: Partial<Record<Kind, string>> = {}, metas: Partial<Record<Kind, any>> = {};
  let checkedAt = 0, job: Promise<void> | null = null;

  async function refresh() {
    // wait for both, so a later refresh never overlaps this one
    const done = await Promise.allSettled(kinds.map(async (kind) => {
      try {
        const got = await read(kind, etag[kind]);
        if (!got) return;
        const snap = decode(got.data);
        engine.mount(kind, snap.store, snap.meta);
        metas[kind] = snap.meta; etag[kind] = got.etag;
      } catch (e) {
        if (!metas[kind]) throw e;
        console.warn(`Keeping the loaded ${kind} index:`, (e as Error).message); // until MAX_AGE
      }
    }));
    for (const d of done) if (d.status === "rejected") throw d.reason;
    checkedAt = Date.now();
  }
  async function ready() {
    if (Date.now() - checkedAt > RECHECK_MS) await (job ??= refresh().finally(() => { job = null; }));
    for (const kind of kinds) if (Date.now() - metas[kind].retrievedAt > MAX_AGE[kind]) throw new Error(`${kind} index is too old`);
  }

  return async (req: Request): Promise<Response> => {
    let names: unknown = null;
    if (req.method === "POST") {
      try { names = (await req.json()).names; } catch { return json({ error: "Expected a JSON body" }, 400); }
      if (!Array.isArray(names) || !names.length || names.length > MAX_NAMES || names.some((n) => typeof n !== "string" || n.length > MAX_NAME_LENGTH))
        return json({ error: `Expected 1 to ${MAX_NAMES} names of up to ${MAX_NAME_LENGTH} characters` }, 400);
    }
    try { await ready(); } catch (e) { console.warn("Index unavailable:", (e as Error).message); return json({ error: "Index unavailable" }, 503); }
    if (!names) return json(metas);
    return json({ retrievedAt: metas.sanctions.retrievedAt, pepRetrievedAt: metas.pep.retrievedAt, results: (names as string[]).map((n) => engine.match(n)) });
  };
}

let handler: ReturnType<typeof createHandler> | undefined;
export default (req: Request) => (handler ??= createHandler(load))(req);

export const config = {
  path: "/api/screen",
  method: ["GET", "POST"],
  rateLimit: { action: "rate_limit", aggregateBy: ["ip", "domain"], windowSize: 60, windowLimit: 300 },
};
