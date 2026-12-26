// Rebuilds one index in the background (up to 15 minutes). The three kinds run
// as separate calls to fit in memory. The URL is public but harmless: a call does
// nothing while the current index is recent, another build of it is running, or
// one failed in the last 15 minutes.
import type { Kind } from "../lib/engine.mts";
import { build } from "../lib/snapshot.mts";
import { builtAt, lock, save, unlock } from "../lib/store.mts";

const MIN_AGE_HOURS: Record<Kind, number> = { sanctions: 10, watch: 22, pep: 22 };

export const createBuilder = (deps: { build: typeof build; builtAt: typeof builtAt; lock: typeof lock; save: typeof save; unlock: typeof unlock }) => async (req: Request) => {
  const kind = new URL(req.url).searchParams.get("kind") as Kind;
  if (!Object.hasOwn(MIN_AGE_HOURS, kind ?? "")) return;
  if (!(await deps.lock(kind))) return console.log(`${kind} index is already being built`);
  const age = (Date.now() - (await deps.builtAt(kind))) / 3600_000;
  if (age < MIN_AGE_HOURS[kind]) console.log(`${kind} index is ${age.toFixed(1)} h old, not rebuilding`);
  else {
    const data = await deps.build(kind); // a failure here keeps the lock until it expires
    await deps.save(kind, data);
    console.log(`${kind} index saved, ${(data.length / 1e6).toFixed(1)} MB, peak memory ${(process.resourceUsage().maxRSS / 1024).toFixed(0)} MB`);
  }
  await deps.unlock(kind);
};
export default createBuilder({ build, builtAt, lock, save, unlock });

export const config = {
  path: "/api/build-index",
  method: "POST",
  background: true,
  rateLimit: { action: "rate_limit", aggregateBy: ["domain"], windowSize: 60, windowLimit: 6 },
};
