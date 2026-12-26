// News lookup for the screener. The browser cannot read Google News RSS itself
// (no CORS), and sending screened names to a public relay would leak them.
// POST, so names stay out of URLs, access logs and shared caches. Nothing is stored.

const TERMS: Record<string, string[]> = {
  adverse: ["fraud", "allegation", "arrested", "jailed", "investigation", "lawsuit", "sanctions", "corruption", "charged", "convicted", "probe", "penalty", "scandal", "money laundering", "banned"],
  pep: ["minister", "president", "senator", "governor", "parliament", "politician", "mayor", "ambassador", "cabinet", "lawmaker", "public office"],
};
const MAX_ITEMS = 20;
const TIMEOUT_MS = 8000;

export type Item = { title: string; url: string; domain: string; date: string };

const quote = (t: string) => (t.includes(" ") ? `"${t}"` : t);
const query = (name: string, mode: string) => `"${name}" (${TERMS[mode].map(quote).join(" OR ")})`;

// One pass, so text that was escaped twice is only unescaped once. CDATA is literal.
const NAMED: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
function decode(s: string): string {
  const cdata = s.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  if (cdata) return cdata[1].trim();
  return s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|quot|apos|amp));/gi, (_, hex, dec, named) =>
    named ? NAMED[named.toLowerCase()] : codePoint(hex ? parseInt(hex, 16) : Number(dec))).trim();
}
const codePoint = (n: number) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "");
const isHttp = (u: string) => /^https?:\/\//i.test(u);

export function parseRss(xml: string): Item[] {
  const tag = (block: string, name: string) => decode(block.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`))?.[1] ?? "");
  return [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/g)]
    .map(([, b]) => ({ title: tag(b, "title"), url: tag(b, "link"), domain: tag(b, "source"), date: tag(b, "pubDate") }))
    .filter((i) => i.title && isHttp(i.url))
    .slice(0, MAX_ITEMS);
}

async function googleNews(name: string, mode: string): Promise<Item[]> {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query(name, mode))}&hl=en-US&gl=US&ceid=US:en`;
  const r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  const body = await r.text();
  // a consent or block page is not "no results"
  if (!r.ok || !/<rss\b/.test(body)) throw new Error(`Google News HTTP ${r.status}`);
  return parseRss(body);
}

async function gdelt(name: string, mode: string): Promise<Item[]> {
  const url = `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(query(name, mode))}&mode=artlist&format=json&maxrecords=${MAX_ITEMS}&timespan=1y&sort=datedesc`;
  const r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!r.ok) throw new Error(`GDELT HTTP ${r.status}`);
  const j: any = JSON.parse(await r.text()); // GDELT reports errors as plain text: let that throw
  return (j.articles ?? [])
    .map((a: any) => ({
      title: String(a.title ?? ""), url: String(a.url ?? ""), domain: String(a.domain ?? ""),
      date: String(a.seendate ?? "").replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"),
    }))
    .filter((i: Item) => i.title && isHttp(i.url))
    .slice(0, MAX_ITEMS);
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });

export default async (req: Request) => {
  let name = "", mode = "";
  try {
    const b: any = await req.json();
    name = String(b.name ?? "").replace(/["\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
    mode = String(b.mode ?? "adverse");
  } catch { return json({ error: "Expected a JSON body" }, 400); }
  if (name.length < 2 || name.length > 200) return json({ error: "Name must be 2 to 200 characters" }, 400);
  if (!Object.hasOwn(TERMS, mode)) return json({ error: "Unknown mode" }, 400);

  for (const [source, get] of [["Google News", googleNews], ["GDELT", gdelt]] as const) {
    try { return json({ source, items: await get(name, mode) }); }
    catch (e) { console.warn(source, "failed:", (e as Error).message); } // never log the name
  }
  return json({ error: "News sources unavailable" }, 502);
};

export const config = {
  path: "/api/news",
  method: "POST",
  rateLimit: { action: "rate_limit", aggregateBy: ["ip", "domain"], windowSize: 60, windowLimit: 120 },
};
