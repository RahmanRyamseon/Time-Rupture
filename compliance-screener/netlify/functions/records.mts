// Background records for a full check: offshore leaks, US filings and two open company
// registers. They add context; they are never a match or a reason to clear a name.
// POST, so names stay out of this site's URLs and logs. Nothing is stored.

const TIMEOUT_MS = 6000;
const PAGE = 25;
const MAX_ITEMS = 5;
const AGENT = { "User-Agent": "ComplianceScreener/1.0" };

export type Item = { title: string; detail: string; url: string };
// `capped`: the source holds more than was read
type Found = { total: number; capped: boolean; more: string; items: Item[] };

const words = (s: unknown) => String(s ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
// The registers also return loosely similar names: keep those that hold every word searched for.
export function holds(name: string, candidate: unknown) {
  const have = new Set(words(candidate)), want = words(name);
  return want.length > 0 && want.every((w) => have.has(w));
}
async function getJson(url: string, init: RequestInit = {}): Promise<any> {
  const ask = () => fetch(url, { ...init, headers: { ...AGENT, ...init.headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  let r = await ask();
  if (r.status >= 500) r = await ask(); // the SEC search fails now and then
  if (!r.ok) throw new Error(`${new URL(url).host} HTTP ${r.status}`);
  return r.json();
}
const line = (...parts: unknown[]) => parts.filter(Boolean).join(", ");
const list = (v: unknown, where: string): any[] => { if (!Array.isArray(v)) throw new Error(`${where}: unexpected answer`); return v; };

const SOURCES: Record<string, (name: string) => Promise<Found>> = {
  async offshore(name) {
    const j = await getJson("https://offshoreleaks.icij.org/api/v1/reconcile", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ queries: { q: { query: name, limit: PAGE } } }),
    });
    const all = list(j?.q?.result, "Offshore Leaks"), hits = all.filter((x) => holds(name, x.name));
    return {
      total: hits.length, capped: all.length >= PAGE, more: `https://offshoreleaks.icij.org/search?q=${encodeURIComponent(name)}`,
      items: hits.slice(0, MAX_ITEMS).map((x) => ({
        title: String(x.name), url: `https://offshoreleaks.icij.org/nodes/${encodeURIComponent(x.id)}`,
        detail: line(x.types?.[0]?.name, /from the (.+?) data/.exec(x.description ?? "")?.[1]),
      })),
    };
  },
  async sec(name) {
    const j = await getJson(`https://efts.sec.gov/LATEST/search-index?q=${encodeURIComponent(`"${name}"`)}`);
    const seen = new Set<string>(), items: Item[] = [];
    for (const h of list(j?.hits?.hits, "SEC")) {
      const s = h._source, filer = String(s.display_names?.[0] ?? "").replace(/\s+\(CIK.*$/, "").replace(/\s+/g, " ");
      if (!filer || seen.has(filer) || items.length === MAX_ITEMS) continue;
      seen.add(filer);
      items.push({ title: filer, detail: line(s.form, s.file_date), url: `https://www.sec.gov/Archives/edgar/data/${Number(s.ciks[0])}/${s.adsh.replaceAll("-", "")}/${encodeURIComponent(h._id.split(":")[1])}` });
    }
    return { total: Number(j.hits.total?.value ?? 0), capped: j.hits.total?.relation === "gte", more: `https://www.sec.gov/edgar/search/#/q=${encodeURIComponent(`"${name}"`)}`, items };
  },
  async france(name) {
    const j = await getJson(`https://recherche-entreprises.api.gouv.fr/search?q=${encodeURIComponent(name)}&per_page=${PAGE}`);
    const hits = list(j?.results, "French register").flatMap((c) => {
      const officer = (c.dirigeants ?? []).find((d: any) => holds(name, `${d.prenoms ?? ""} ${d.nom ?? d.denomination ?? ""}`));
      if (!officer && !holds(name, c.nom_complet)) return [];
      return [{
        title: String(c.nom_complet), url: `https://annuaire-entreprises.data.gouv.fr/entreprise/${encodeURIComponent(c.siren)}`,
        detail: line(officer && `${officer.prenoms ?? ""} ${officer.nom ?? officer.denomination}: ${officer.qualite ?? "officer"}`.trim(), `SIREN ${c.siren}`, c.siege?.libelle_commune, c.etat_administratif === "A" ? "active" : "closed"),
      }];
    });
    return { total: hits.length, capped: j.results.length >= PAGE, more: `https://annuaire-entreprises.data.gouv.fr/rechercher?terme=${encodeURIComponent(name)}`, items: hits.slice(0, MAX_ITEMS) };
  },
  async norway(name) {
    const j = await getJson(`https://data.brreg.no/enhetsregisteret/api/enheter?navn=${encodeURIComponent(name)}&size=${PAGE}`);
    if (!j?.page) throw new Error("Norwegian register: unexpected answer");
    const hits = (j._embedded?.enheter ?? []).filter((c: any) => holds(name, c.navn) || (c.historiskeNavn ?? []).some((h: any) => holds(name, h.navn)));
    return {
      total: hits.length, capped: (j._embedded?.enheter ?? []).length >= PAGE, more: `https://virksomhet.brreg.no/nb/oppslag/enheter?navn=${encodeURIComponent(name)}`,
      items: hits.slice(0, MAX_ITEMS).map((c: any) => ({
        title: String(c.navn), url: `https://virksomhet.brreg.no/nb/oppslag/enheter/${encodeURIComponent(c.organisasjonsnummer)}`,
        detail: line(`Org. no. ${c.organisasjonsnummer}`, c.forretningsadresse?.poststed, c.konkurs ? "bankrupt" : ""),
      })),
    };
  },
};

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });

export default async (req: Request) => {
  let name = "";
  try { name = String(Object(await req.json()).name ?? "").replace(/["\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim(); }
  catch { return json({ error: "Expected a JSON body" }, 400); }
  if (name.length < 2 || name.length > 200) return json({ error: "Name must be 2 to 200 characters" }, 400);
  // a source that fails is null: "could not be checked", never "nothing found"
  const out = await Promise.all(Object.entries(SOURCES).map(async ([key, find]) => {
    try { return [key, await find(name)]; }
    catch (e) { console.warn(`${key} failed:`, (e as Error).message.slice(0, 120)); return [key, null]; }
  }));
  return json(Object.fromEntries(out));
};

export const config = {
  path: "/api/records",
  method: "POST",
  rateLimit: { action: "rate_limit", aggregateBy: ["ip", "domain"], windowSize: 60, windowLimit: 40 },
};
