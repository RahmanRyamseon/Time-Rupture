// Rebuilds one index in the background (up to 15 minutes). Sanctions and PEPs run
// as separate calls to fit in memory. The URL is public but harmless: a call does
// nothing while the current index is recent.
import type { Kind } from "../lib/engine.mts";
import { build } from "../lib/snapshot.mts";
import { builtAt, save } from "../lib/store.mts";

const MIN_AGE_HOURS: Record<Kind, number> = { sanctions: 10, pep: 22 };

export default async (req: Request) => {
  const kind = new URL(req.url).searchParams.get("kind") as Kind;
  if (!Object.hasOwn(MIN_AGE_HOURS, kind ?? "")) return;
  const age = (Date.now() - (await builtAt(kind))) / 3600_000;
  if (age < MIN_AGE_HOURS[kind]) return console.log(`${kind} index is ${age.toFixed(1)} h old, not rebuilding`);
  const data = await build(kind);
  await save(kind, data);
  console.log(`${kind} index saved, ${(data.length / 1e6).toFixed(1)} MB, peak memory ${(process.resourceUsage().maxRSS / 1024).toFixed(0)} MB`);
};

export const config = {
  path: "/api/build-index",
  method: "POST",
  background: true,
  rateLimit: { action: "rate_limit", aggregateBy: ["domain"], windowSize: 60, windowLimit: 6 },
};
