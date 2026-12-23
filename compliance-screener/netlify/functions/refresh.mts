// Every 3 hours, but build-index skips an index that is still recent: sanctions are
// rebuilt about twice a day, watchlists and PEPs once, and a failed build is retried 3 hours later.
// A scheduled function may run for only 30 seconds, so it hands the work to the
// background function.
export default async () => {
  const site = Netlify.env.get("URL");
  // all are started even if one fails
  const done = await Promise.allSettled(["sanctions", "watch", "pep"].map(async (kind) => {
    const r = await fetch(`${site}/api/build-index?kind=${kind}`, { method: "POST" });
    if (!r.ok) throw new Error(`Could not start the ${kind} build: HTTP ${r.status}`);
  }));
  const failed = done.flatMap((d) => (d.status === "rejected" ? [String(d.reason)] : []));
  if (failed.length) throw new Error(failed.join("; "));
};

declare const Netlify: { env: { get(name: string): string | undefined } };
export const config = { schedule: "17 */3 * * *" };
