// Twice a day, 03:17 and 15:17 UTC. A scheduled function may run for only 30
// seconds, so it hands the work to the background function.
export default async () => {
  const site = Netlify.env.get("URL");
  for (const kind of ["sanctions", "pep"]) {
    const r = await fetch(`${site}/api/build-index?kind=${kind}`, { method: "POST" });
    if (!r.ok) throw new Error(`Could not start the ${kind} build: HTTP ${r.status}`);
  }
};

declare const Netlify: { env: { get(name: string): string | undefined } };
export const config = { schedule: "17 3,15 * * *" };
