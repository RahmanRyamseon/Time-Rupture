#!/usr/bin/env node
// Daily collector for Cables & Aluminium Market Watch.
//  1. LME official prices (cash settlement, 3-month, warehouse stock) for aluminium and copper,
//     read from Westmetall's public LME tables, merged into data/prices.json.
//  2. Industry news: ~50 Google News searches (English and Arabic) plus direct RSS feeds from
//     GCC trade sites. Every item is classified into categories, tagged with regions and
//     companies, and given a deal stage and value where the headline states them.
//     Merged into data/news.json.
// No dependencies: uses Node 18+ built-in fetch.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const PRICES_FILE = join(here, "..", "data", "prices.json");
export const NEWS_FILE = join(here, "..", "data", "news.json");
export const NEWS_RETENTION_DAYS = 120;
export const MAX_NEWS = 3000;
export const PRICE_RETENTION_DAYS = 760; // ~2 years of trading days
export const COMPETITORS_FILE = join(here, "..", "data", "competitors.json");
export const MACRO_FILE = join(here, "..", "data", "macro.json");

// Competitors come from data/competitors.json (built from web searches; edit that file, not this one).
export const COMPETITORS = JSON.parse(readFileSync(COMPETITORS_FILE, "utf8")).competitors;

// ================================================================ prices

export const METALS = {
  aluminium: { field: "LME_Al_cash", label: "Aluminium" },
  copper: { field: "LME_Cu_cash", label: "Copper" },
};

const MONTHS = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

const num = (s) => {
  const n = Number(String(s).replace(/<[^>]+>/g, "").replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : null;
};

// Parses Westmetall's table rows: <td>03. November 2026</td><td>3,082.00</td><td>3,042.00</td><td>229,475</td>
export function parsePriceTable(html) {
  const rows = [];
  for (const [, body] of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...body.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1].trim());
    if (cells.length < 4) continue;
    const d = cells[0].match(/^(\d{1,2})\.\s*([A-Za-z]+)\s+(\d{4})$/);
    if (!d || !MONTHS[d[2].toLowerCase()]) continue;
    const date = `${d[3]}-${String(MONTHS[d[2].toLowerCase()]).padStart(2, "0")}-${d[1].padStart(2, "0")}`;
    const cash = num(cells[1]);
    if (cash === null) continue;
    rows.push({ date, cash, m3: num(cells[2]), stock: num(cells[3]) });
  }
  return rows;
}

export function mergeSeries(existing = [], fetched = [], now = Date.now()) {
  const byDate = new Map(existing.map((r) => [r.date, r]));
  for (const r of fetched) byDate.set(r.date, r);
  const cutoff = new Date(now - PRICE_RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10);
  return [...byDate.values()].filter((r) => r.date >= cutoff).sort((a, b) => a.date.localeCompare(b.date));
}

export const priceUrl = (field, year) =>
  `https://www.westmetall.com/en/markdaten.php?action=table&field=${field}${year ? `&year=${year}` : ""}`;

// ================================================================ macro indicators

// Macro series from FRED (St. Louis Fed), read as public CSV (no key). Each carries how a move
// matters to GCC conductor makers: `up` says whether a rise helps (tailwind) or hurts (headwind) them and their
// markets; the page turns the latest move into that badge and shows the matching note.
// yoy: show the year-on-year change instead of the level (for an index such as CPI).
export const MACRO_SERIES = [
  {
    key: "brent", fred: "DCOILBRENTEU", label: "Brent crude", unit: "USD/bbl", decimals: 2, threshold: 3, up: "tailwind",
    driver: "oil",
    onUp: "Higher oil lifts GCC and Iraqi state revenue, so utilities have more room for grid and substation spending. It also raises freight and fuel costs.",
    onDown: "Lower oil squeezes GCC budgets; utility tenders in Saudi, Kuwait, Oman and Iraq can slip or be re-phased.",
  },
  {
    key: "usd", fred: "DTWEXBGS", label: "US dollar (broad index)", unit: "index", decimals: 1, threshold: 1, up: "headwind",
    driver: "dollar",
    onUp: "A stronger dollar usually weighs on LME aluminium and, through the GCC currencies' dollar pegs, makes GCC prices dearer than Indian and Chinese rivals' in export markets.",
    onDown: "A weaker dollar tends to lift LME aluminium and makes USD-pegged GCC prices more competitive against Indian, Chinese and European makers.",
  },
  {
    key: "fedfunds", fred: "DFF", label: "US Fed funds rate", unit: "%", decimals: 2, threshold: 0.1, points: true, up: "headwind",
    driver: "rates",
    onUp: "Higher rates raise the cost of project finance and of carrying metal stock. GCC rates follow the Fed because of the currency pegs.",
    onDown: "Lower rates make grid projects cheaper to finance and cut the cost of carrying aluminium inventory. GCC rates follow the Fed via the pegs.",
  },
  {
    key: "ust10", fred: "DGS10", label: "US 10-year yield", unit: "%", decimals: 2, threshold: 0.15, points: true, up: "headwind",
    driver: "rates",
    onUp: "Higher long-term yields raise the hurdle for long-dated grid and renewable projects, which can delay final investment decisions.",
    onDown: "Lower long-term yields support financing of long-dated transmission, interconnector and renewable projects.",
  },
  {
    key: "cny", fred: "DEXCHUS", label: "Chinese yuan per USD", unit: "CNY", decimals: 3, threshold: 1, up: "headwind",
    driver: "china",
    onUp: "A weaker yuan makes Chinese aluminium semis, rod and conductor exports cheaper, adding price pressure in Asia, Africa and the Middle East.",
    onDown: "A stronger yuan makes Chinese exports dearer, easing price competition for GCC makers in export markets.",
  },
  {
    key: "inr", fred: "DEXINUS", label: "Indian rupee per USD", unit: "INR", decimals: 2, threshold: 1, up: "headwind",
    driver: "dollar",
    onUp: "A weaker rupee makes Indian conductor and cable makers (APAR, KEI, Sterlite, Polycab) more price-competitive abroad.",
    onDown: "A stronger rupee takes some of the price edge from Indian conductor and cable exporters.",
  },
  {
    key: "eugas", fred: "PNGASEUUSDM", label: "European gas (TTF, monthly)", unit: "USD/MMBtu", decimals: 2, threshold: 5, up: "tailwind",
    driver: "energy",
    onUp: "Dearer gas and power raise European smelter costs and can force curtailments, which supports aluminium prices and premiums; GCC smelters on cheaper gas gain an edge.",
    onDown: "Cheaper European energy lets idled smelters restart, adding supply and easing aluminium premiums.",
  },
  {
    key: "alu_imf", fred: "PALUMUSDM", label: "Global aluminium price (IMF, monthly)", unit: "USD/t", decimals: 0, threshold: 2, up: "watch",
    driver: "growth",
    onUp: "Higher aluminium lifts sales value but raises the metal cost buyers must finance; fixed-price contracts need hedging.",
    onDown: "Lower aluminium cuts the cost of conductors for buyers and can bring tenders forward, but lowers sales value.",
  },
  {
    key: "uscpi", fred: "CPIAUCSL", label: "US inflation (CPI, y/y)", unit: "%", decimals: 1, threshold: 0.2, points: true, yoy: true, up: "headwind",
    driver: "growth",
    onUp: "Rising inflation keeps interest rates higher for longer, which slows project finance.",
    onDown: "Easing inflation opens room for rate cuts, which helps grid project finance.",
  },
];

export const fredUrl = (id, from) => `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}${from ? `&cosd=${from}` : ""}`;

// FRED CSV: "observation_date,DCOILBRENTEU" then "2026-12-18,84.37"; missing days are "." or empty.
export function parseFredCsv(csv) {
  const rows = [];
  for (const line of csv.trim().split(/\r?\n/).slice(1)) {
    const [date, raw] = line.split(",");
    const v = Number(raw);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && raw !== "" && raw !== "." && Number.isFinite(v)) rows.push({ date, v });
  }
  return rows;
}

// Year-on-year percent change, for monthly index series such as CPI.
export function toYoY(rows) {
  const byMonth = new Map(rows.map((r) => [r.date.slice(0, 7), r.v]));
  return rows
    .map((r) => {
      const prev = byMonth.get(`${Number(r.date.slice(0, 4)) - 1}${r.date.slice(4, 7)}`);
      return prev ? { date: r.date, v: Math.round(((r.v - prev) / prev) * 1000) / 10 } : null;
    })
    .filter(Boolean);
}

// The latest value, the change over ~1 and ~3 months, and whether that move helps or hurts GCC conductor makers.
export function macroSignal(def, series) {
  if (!series.length) return null;
  const last = series.at(-1);
  const at = (days) => {
    const cutoff = new Date(Date.parse(last.date) - days * 86_400_000).toISOString().slice(0, 10);
    return [...series].reverse().find((r) => r.date <= cutoff) ?? series[0];
  };
  const diff = (base) => {
    const abs = last.v - base.v;
    return { abs: Math.round(abs * 1000) / 1000, pct: def.points || !base.v ? null : Math.round((abs / base.v) * 1000) / 10 };
  };
  const m1 = diff(at(def.yoy || /monthly/i.test(def.label) ? 31 : 30));
  const m3 = diff(at(92));
  const move = def.points ? m1.abs : m1.pct;
  const dir = move == null || Math.abs(move) < def.threshold ? "flat" : move > 0 ? "up" : "down";
  const effect = dir === "flat" || def.up === "watch" ? (dir === "flat" ? "neutral" : "watch")
    : (dir === "up") === (def.up === "tailwind") ? "tailwind" : "headwind";
  return { latest: last.v, date: last.date, m1, m3, dir, effect, note: dir === "down" ? def.onDown : dir === "up" ? def.onUp : null };
}

// ================================================================ companies

// role: competitor (cable, conductor and rod makers, from data/competitors.json), contractor (EPC firms that buy conductors and cables),
// utility (grid owners and procurers), smelter (aluminium supply).
export const COMPANIES = [
  ...COMPETITORS.map((c) => [c.name, "competitor", new RegExp(c.match, "i")]),
  // EPC contractors (prospective conductor and cable buyers)
  ["L&T", "contractor", /larsen|\bl&t\b/i],
  ["KEC International", "contractor", /\bkec\b/i],
  ["Kalpataru", "contractor", /kalpataru/i],
  ["Sterlite Power", "contractor", /sterlite power|resonia/i],
  ["Alfanar", "contractor", /alfanar|الفنار/i],
  ["SSEM", "contractor", /\bssem\b/i],
  ["Linxon", "contractor", /linxon/i],
  ["Haif", "contractor", /\bhaif\b/i],
  ["Al-Babtain", "contractor", /babtain|البابطين/i],
  ["Nesma", "contractor", /\bnesma\b/i],
  ["Hitachi Energy", "contractor", /hitachi energy/i],
  ["Siemens Energy", "contractor", /siemens energy/i],
  ["GE Vernova", "contractor", /ge vernova/i],
  ["Algihaz", "contractor", /algihaz|al-?gihaz/i],
  ["Sinohydro / PowerChina", "contractor", /sinohydro|powerchina|power china/i],
  ["State Grid", "contractor", /state grid/i],
  ["Al Yamamah Steel", "contractor", /yamamah/i],
  ["POWERGRID", "contractor", /powergrid|power grid corporation/i],
  ["Adani Energy Solutions", "contractor", /adani (?:energy|transmission)/i],
  ["Tata Power", "contractor", /tata power/i],
  ["Acciona", "contractor", /acciona/i],
  ["Neoenergia / Iberdrola", "contractor", /neoenergia|iberdrola/i],
  ["EDP", "contractor", /\bedp\b/i],
  ["CYMI / Celeo", "contractor", /\bcymi\b|celeo/i],
  ["Jacobs / WSP", "contractor", /\bjacobs\b|\bwsp\b/i],
  ["Dalekovod", "contractor", /dalekovod/i],
  ["Eltel", "contractor", /\beltel\b/i],
  ["Electromontaj", "contractor", /electromontaj/i],
  ["Aldesa", "contractor", /\baldesa\b/i],
  ["Caverion", "contractor", /caverion/i],
  ["Končar", "contractor", /kon[cč]ar/i],
  ["Valard / Quanta", "contractor", /valard|quanta services/i],
  // Utilities and procurers
  ["Saudi Energy (SEC)", "utility", /saudi energy\b|saudi electricity|\bsec\b(?=.*(?:power|grid|substation|transmission|kv))|الشركة السعودية للكهرباء|السعودية للطاقة/i],
  ["National Grid SA", "utility", /national grid sa\b|national grid saudi/i],
  ["SPPC", "utility", /\bsppc\b|saudi power procurement/i],
  ["EWA Bahrain", "utility", /\bewa\b|electricity and water authority|هيئة الكهرباء والماء/i],
  ["DEWA", "utility", /\bdewa\b|هيئة كهرباء ومياه دبي/i],
  ["TAQA / TRANSCO", "utility", /\btaqa\b|transco/i],
  ["EtihadWE", "utility", /etihad ?we\b|etihad water and electricity/i],
  ["Kahramaa", "utility", /kahramaa|كهرماء/i],
  ["Nama / OETC", "utility", /\bnama\b|\boetc\b|oman electricity transmission/i],
  ["Kuwait MEW", "utility", /kuwait.{0,40}(?:ministry of electricity|\bmew\b)|\bmewre\b/i],
  ["GCCIA", "utility", /gccia|gcc interconnection|هيئة الربط الكهربائي/i],
  ["Iraq Ministry of Electricity", "utility", /iraq(?:i)? ministry of electricity|وزارة الكهرباء العراقية/i],
  ["Eskom / NTCSA", "utility", /eskom|\bntcsa\b/i],
  ["National Grid (UK)", "utility", /national grid(?! sa| saudi)|great grid upgrade/i],
  ["TenneT / EU TSOs", "utility", /tennet|amprion|50hertz|transnetbw|\brte\b|terna\b|red el[eé]ctrica|\belia\b|statnett|fingrid|energinet|svenska kraftn[aä]t|eirgrid|\bpse\b|transelectrica|\bems\b(?= serbia|.{0,30}transmission)|\bren\b(?= .{0,20}(?:grid|transmission))|\bapg\b|swissgrid|\bipto\b|\bmavir\b|\bčeps\b|\bceps\b|litgrid|\belering\b|\bast\b(?= latvia)|\bhops\b|\beso\b(?= bulgaria)/i],
  ["UK grid owners (SSEN / SPEN)", "utility", /\bssen\b|scottish and southern electricity|\bspen\b|scottish ?power energy networks|\bneso\b/i],
  ["BC Hydro / Hydro-Québec", "utility", /bc hydro|hydro-qu[eé]bec|hydro one|altalink|manitoba hydro/i],
  ["Other Canadian grid operators", "utility", /\baeso\b|\bieso\b|saskpower|nb power|nova scotia power|newfoundland and labrador hydro|nalcor|\batco\b|epcor|fortisbc|fortis alberta|\bfortis\b|ontario energy board|\boeb\b|canada infrastructure bank/i],
  ["AEP / US grid operators", "utility", /\baep\b|american electric power|oncor|\bercot\b|\bpjm\b|\bmiso\b/i],
  ["ANEEL (Brazil)", "utility", /aneel/i],
  // Aluminium producers
  ["Alba", "smelter", /\balba\b|aluminium bahrain|ألبا/i],
  ["EGA", "smelter", /\bega\b|emirates global alumin/i],
  ["Ma'aden", "smelter", /ma['’]?aden|معادن/i],
  ["Qatalum", "smelter", /qatalum/i],
  ["Sohar Aluminium", "smelter", /sohar alumin/i],
].map(([name, role, re]) => ({ name, role, re }));

export const detectCompanies = (text) => COMPANIES.filter((c) => c.re.test(text)).map((c) => c.name);

// ================================================================ categories

const ENERGY = /power|electric|grid|transmission|substation|cable|conductor|\d\s?kv\b|solar|wind|energy|utilit|interconnect|kabel|strom|netz|énergie|électri|câble|réseau|eléctric|elétric|energía|energia|elettric|transmisi|transmissão|subestaci|subestação|elektroenerget|送電|電力|電線|송전|전력|케이블|điện|listrik|كهرب|كابل|طاقة|شمسي|رياح/i;

// match: text must match for the item to carry the category. needs: an extra requirement.
// queries: Google News searches that feed the category ([query, lang]).
export const CATEGORIES = {
  projects: {
    label: "Grid projects & awards",
    match: /transmission|substation|\bgrid\b|interconnect|overhead (?:line|transmission)|power line|\d\s?kv\b|\bhvdc\b|bulk supply|feeder cable|distribution network|electrification|ligne (?:de transport|à haute tension|électrique)|poste (?:de transformation|électrique)|freileitung|übertragungsnetz|umspannwerk|netzausbau|stromtrasse|höchstspannung|l[ií]nea de (?:transmisi[oó]n|alta tensi[oó]n)|subestaci[oó]n|linha(?:s)? de transmiss[aã]o|subesta[cç][aã]o|elettrodott|linii? (?:elektroenergetyczn|400|220)|stacj[aie] elektroenergetyczn|送電|変電|송전|변전|đường dây|truyền tải|trạm biến áp|transmisi|gardu induk|sutet|نقل الكهرباء|محطة تحويل|محطات تحويل|الربط الكهربائي|خطوط? نقل|الشبكة/i,
    queries: [
      '(transmission line OR substation OR "overhead line" OR "grid project") (Saudi OR UAE OR Bahrain OR Qatar OR Oman OR Kuwait) (contract OR awarded OR wins)',
      '("Saudi Electricity" OR "Saudi Energy" OR "National Grid SA") (transmission OR substation)',
      '(DEWA OR TRANSCO OR TAQA OR EtihadWE) (substation OR transmission OR "400 kV" OR "132 kV")',
      '(Kahramaa OR OETC OR "Nama Networks" OR "Oman Electricity Transmission") (substation OR transmission)',
      '(Bahrain OR Kuwait) electricity (substation OR transmission OR "power grid")',
      '(GCCIA OR "GCC interconnection" OR "Saudi-Egypt interconnection" OR "electricity interconnection") grid',
      '("380kV" OR "400kV" OR "220kV" OR "132kV") (Saudi OR UAE OR Bahrain OR Qatar OR Oman OR Kuwait OR Iraq)',
      'site:saudigulfprojects.com (substation OR transmission OR cable OR grid)',
      'site:utilities-me.com (substation OR transmission OR cable OR grid)',
      'site:zawya.com (substation OR transmission OR "power cables" OR grid) contract',
      'site:argaam.com (cables OR electricity OR substation) contract',
      ['("نقل الكهرباء" OR "محطة تحويل" OR "الربط الكهربائي") (عقد OR ترسية OR مشروع)', "ar"],
      ['("الشركة السعودية للكهرباء" OR "السعودية للطاقة") (عقد OR ترسية OR مشروع)', "ar"],
    ],
  },
  tenders: {
    label: "Tenders & bids",
    match: /tender|\bbids?\b|bidder|\brfp\b|\brfq\b|prequalif|pre-qualif|expressions? of interest|\beoi\b|invites? (?:bids|offers)|appel d['’]offres|ausschreibung|vergabe|licitaci[oó]n|leil[aã]o|\bgara\b|appalt|przetarg|入札|입찰|đấu thầu|gói thầu|lelang|مناقص|ترسية|منافسة/i,
    needs: ENERGY,
    queries: [
      '(tender OR bids OR prequalification) (substation OR "transmission line" OR "power cables" OR "overhead line") (Saudi OR UAE OR Bahrain OR Qatar OR Oman OR Kuwait)',
      '(Kahramaa OR DEWA OR EWA OR "Saudi Energy" OR SPPC OR OETC OR Nama) tender',
      'site:gcctendernews.com (power OR substation OR cable OR grid OR solar)',
      '(Bahrain OR Kuwait OR Oman OR Qatar) (tender OR bids) (electricity OR substation OR cable)',
      ['(مناقصة OR منافسة) (كابلات OR "محطة تحويل" OR "خطوط نقل" OR كهرباء)', "ar"],
    ],
  },
  government: {
    label: "Government & utility plans",
    match: /vision 2030|ministry|minister|government|cabinet|national (?:grid|plan|program|strategy)|budget|strategy|\bmou\b|memorandum|framework agreement|regulat|programme|\bprogram\b|localis|localiz|iktva|in-country value|capex|investment plan|وزارة|وزير|رؤية|مذكرة تفاهم|استراتيجية/i,
    needs: ENERGY,
    queries: [
      '(Saudi OR UAE OR Bahrain OR Qatar OR Oman OR Kuwait) (ministry OR government OR cabinet) (electricity grid OR transmission OR "power sector") plan',
      '("Vision 2030" OR "National Renewable Energy Program" OR NREP) (grid OR transmission OR electricity)',
      '(Saudi OR GCC) (grid investment OR "transmission investment" OR "power sector capex" OR "electricity demand")',
      '("local content" OR IKTVA OR localization) (cables OR electrical OR "power sector") Saudi',
      '(Bahrain) (EWA OR "electricity" OR "renewable energy") (plan OR strategy OR project)',
      ['(وزارة الطاقة OR "هيئة الكهرباء") (مشروع OR خطة OR استثمار) (الشبكة OR نقل)', "ar"],
    ],
  },
  demand: {
    label: "Renewables, data centres & demand",
    match: /solar|wind farm|wind power|wind project|photovoltaic|\bpv\b|battery|\bbess\b|energy storage|data cent|hydrogen|ev charging|\bipp\b|power plant|power project|gigawatt|\d\s?gw\b|\d\s?mw\b|مشروع (?:طاقة|شمسي)|الطاقة الشمسية|طاقة الرياح|مراكز البيانات/i,
    needs: ENERGY,
    queries: [
      '(Saudi OR UAE OR Bahrain OR Qatar OR Oman OR Kuwait) (solar OR wind OR "battery storage") (awarded OR signs OR financial close OR construction)',
      '(ACWA OR Masdar OR SPPC OR "EWEC") (solar OR wind OR storage) project',
      '(Saudi OR UAE OR Bahrain OR Qatar OR Oman OR Kuwait) "data centre" (MW OR power OR grid)',
      '(Saudi OR UAE OR Oman) ("power plant" OR IPP OR "combined cycle") contract',
    ],
  },
  competitors: {
    label: "Competitor moves",
    // Assigned when a competitor is named; see classify(). One search per competitor in data/competitors.json.
    match: null,
    queries: [
      ...COMPETITORS.map((c) => c.search),
      '("overhead conductor" OR AAAC OR ACSR OR HTLS OR ACCC OR "aluminium conductor" OR "aluminum conductor") (order OR contract OR supply)',
      '("wire rod" OR conductor OR cable) (wins OR secures OR bags) order transmission',
      ['("كابلات الرياض" OR "السويدي" OR "دوكاب") (عقد OR توقيع OR ترسية OR أرباح)', "ar"],
    ],
  },
  aluminium: {
    label: "Aluminium market",
    match: /alumin|الألمنيوم|الألومنيوم|ألمنيوم/i,
    queries: [
      '(aluminium OR aluminum) price LME',
      '(Alba OR "Aluminium Bahrain" OR "Emirates Global Aluminium" OR EGA OR "Ma\'aden" OR Qatalum OR "Sohar Aluminium") aluminium',
      '(aluminium OR aluminum) premium (Japan OR Rotterdam OR Midwest OR "Middle East" OR Asia)',
      '("wire rod" OR "aluminium rod" OR "aluminum rod" OR "EC grade" OR "alloy rod") aluminium',
      '(aluminium OR aluminum) (smelter OR alumina OR bauxite) (supply OR output OR outage OR restart OR curtail)',
      ['(الألمنيوم OR "ألبا") (أسعار OR إنتاج OR "بورصة لندن")', "ar"],
    ],
  },
  metals: {
    label: "Copper & LME",
    match: /copper|\blme\b|london metal exchange|base metals?|النحاس/i,
    queries: ['copper price LME', '("London Metal Exchange" OR LME) (stocks OR warehouse OR rules OR fees OR aluminium)'],
  },
  policy: {
    label: "Trade & policy",
    match: /tariff|section 232|\bcbam\b|carbon border|anti-dumping|dumping|countervailing|safeguard|import dut|customs dut|\bquota|sanction|local content|iktva|رسوم|إغراق|المحتوى المحلي/i,
    needs: /alumin|cable|conductor|metal|copper|wire|rod|steel|gcc|bahrain|saudi|الألمنيوم|كابل/i,
    queries: [
      '(aluminium OR aluminum) (tariff OR "Section 232" OR "anti-dumping" OR duty)',
      '(CBAM OR "carbon border") (aluminium OR aluminum OR GCC OR Bahrain)',
      '(cable OR cables OR conductor) ("anti-dumping" OR tariff OR "local content" OR IKTVA)',
    ],
  },
  macro: {
    label: "Macro & economy",
    match: /interest rates?|rate (?:cut|hike|decision)|federal reserve|\bthe fed\b|\bfed (?:rate|chair|policy)|central bank|inflation|recession|\bgdp\b|\bpmi\b|stimulus|oil prices?|crude|\bbrent\b|\bopec|dollar|\byuan\b|renminbi|\brupee\b|exchange rate|freight|shipping rates|container rates|red sea|suez|energy (?:costs?|prices?|crisis)|(?:gas|power|electricity) prices?|budget (?:deficit|surplus)|fiscal|economic (?:outlook|growth|slowdown)|slowdown|property (?:sector|market|crisis)|trade war|\bimf\b|التضخم|أسعار الفائدة|أسعار النفط|الميزانية/i,
    needs: /alumin|metal|copper|commodit|cable|grid|infrastructure|smelter|\bgcc\b|gulf|saudi|bahrain|kuwait|oman|qatar|uae|china|chinese|india|construction|capex|projects?|electricity|power sector|الألمنيوم|الخليج|السعودية|البحرين|مشاريع/i,
    queries: [
      '(aluminium OR aluminum) (Fed OR "interest rate" OR dollar OR inflation OR recession) prices',
      '(aluminium OR aluminum OR "base metals") China (demand OR stimulus OR "property sector" OR PMI OR exports)',
      '("oil price" OR Brent OR OPEC) (Saudi OR GCC OR Gulf) (budget OR spending OR projects)',
      '(aluminium OR aluminum) smelter ("energy costs" OR "power prices" OR "gas prices")',
      '(freight OR "shipping rates" OR "Red Sea" OR "container rates") (metals OR aluminium OR aluminum)',
      '(IMF OR "World Bank") (GCC OR Gulf OR Saudi OR Bahrain) (growth OR outlook OR "non-oil")',
      '(copper OR aluminium OR aluminum) ("trade war" OR tariffs) (prices OR demand OR outlook)',
      ['("أسعار النفط" OR "أسعار الفائدة") (الخليج OR السعودية OR البحرين) (الميزانية OR المشاريع)', "ar"],
    ],
  },
};

// Direct RSS feeds from trade sites (each confirmed to serve RSS on 4 Nov 2026). Their items cover
// every sector, so each item must match at least one category to be kept. market: fallback market
// for items that name no place.
export const FEEDS = [
  { name: "SaudiGulf Projects", url: "https://www.saudigulfprojects.com/feed/", market: "Middle East" },
  { name: "GCC Tender News", url: "https://gcctendernews.com/feed/", market: "Middle East" },
  { name: "Utilities Middle East", url: "https://www.utilities-me.com/feed", market: "Middle East" },
  { name: "offshoreWIND.biz", url: "https://www.offshorewind.biz/feed/", market: "Europe" },
  { name: "Electrical Business (Canada)", url: "https://www.ebmag.com/feed/", market: "Canada" },
  { name: "Utility Dive", url: "https://www.utilitydive.com/feeds/news/", market: "USA" },
];

// Publisher sitemaps (allowed by the sites' robots.txt). A Google News sitemap carries titles and
// exact publish times; a plain sitemap has only links and dates, so the title comes from the link.
export const SITEMAPS = [
  { name: "AL Circle", label: "AL Circle (news)", url: "https://www.alcircle.com/news-sitemap.xml" },
  { name: "AL Circle", label: "AL Circle (press releases)", url: "https://www.alcircle.com/press-release-sitemap.xml?page=1", maxAgeDays: 14 },
];

const ACRONYMS = /\b(lme|shfe|eu|uk|us|usa|uae|gcc|cbam|ets|ega|alba|nalco|ev|ai|hvdc|kv|q[1-4]|h[12]|fy\d*|cfr|cif|asi|esg|ipo|mou|tpa|kt|mt|gw|mw)\b/gi;
export function titleFromSlug(url) {
  const slug = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() ?? "")
    .replace(/-\d{5,}$/, "")
    // "y-o-y", "m-o-m", "q-o-q" keep their hyphens (AL Circle writes them "Y-o-Y").
    .replace(/(^|-)([ymq])-o-([ymq])(?=-|$)/gi, (_, pre, a, b) => `${pre}${a.toUpperCase()}~o~${b.toUpperCase()}`)
    .replace(/-/g, " ")
    .replace(/~/g, "-")
    .trim();
  if (!slug) return "";
  const t = slug.replace(ACRONYMS, (m) => m.toUpperCase());
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function parseSitemap(xml, { publisher, origin, maxAgeDays = 7, now = Date.now() } = {}) {
  const cutoff = now - maxAgeDays * 86_400_000;
  return [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)]
    .map(([, body]) => {
      const url = decode(field(body, "loc")).trim();
      const title = decode(field(body, "news:title")).trim() || titleFromSlug(url);
      const date = decode(field(body, "news:publication_date") || field(body, "lastmod")).trim();
      return { title, url, publisher, publisherUrl: origin, published: parseDate(date), description: "" };
    })
    .filter((i) => i.url && i.title && Date.parse(i.published) >= cutoff);
}

// Markets: each has country/region patterns (for tagging) and project searches (for collecting).
// The searches run under the "projects" category, and items keep the market of the search that found them.
export const MARKETS = {
  "Middle East": {
    regions: {
      Bahrain: /bahrain|manama|البحرين|المنامة/i,
      Saudi: /saudi|riyadh|jeddah|neom|dammam|\bksa\b|tabuk|medina|السعودية|الرياض|جدة|المملكة/i,
      UAE: /\buae\b|emirat|dubai|abu dhabi|sharjah|الإمارات|دبي|أبوظبي/i,
      Qatar: /qatar|doha|kahramaa|قطر|الدوحة/i,
      Oman: /\boman|muscat|sohar|duqm|ibri|سلطنة عمان|العماني|مسقط/i,
      Kuwait: /kuwait|الكويت/i,
      Iraq: /\biraq|baghdad|basra|العراق/i,
      Jordan: /jordan|الأردن/i,
      "Levant & Iran": /lebanon|syria|\biran\b|turkey|t[uü]rkiye|yemen|west bank|gaza/i,
    },
    queries: [
      '(Iraq OR Jordan OR Lebanon OR Syria) ("transmission line" OR substation OR interconnection OR "400 kV") (contract OR awarded OR signs)',
      'Iraq (electricity OR power) (interconnection OR transmission OR substation)',
    ],
  },
  Asia: {
    regions: {
      India: /india|indian\b|\bcrore\b|₹|powergrid|\bpgcil\b|\btbcb\b|\bists\b|\bctuil\b|gujarat|rajasthan|maharashtra|karnataka|chhattisgarh|meghalaya|odisha|uttar pradesh|madhya pradesh|tamil nadu|andhra pradesh|telangana|kerala|bihar|jharkhand|haryana|assam|west bengal|himachal|uttarakhand|tripura|manipur|nagaland|mizoram|arunachal|sikkim|ladakh|jammu|mumbai|chennai|kolkata|bengaluru|hyderabad|new delhi|khavda|\bntpc\b|\bnhpc\b|\bseci\b/i,
      China: /china|chinese|shfe|shanghai|الصين/i,
      "Southeast Asia": /vietnam|viet nam|philippine|indonesia|malaysia|thailand|cambodia|laos|lao pdr|myanmar|singapore|timor|asean|\bngcp\b|\bpln\b|\begat\b|\btnb\b|meralco|việt nam/i,
      "South & Central Asia": /pakistan|bangladesh|sri lanka|nepal|bhutan|maldives|uzbekistan|kazakhstan|kyrgyz|tajikistan|turkmenistan|afghanistan|mongolia|kegoc|ntdc|pgcb/i,
      "East Asia": /korea|japan|taiwan|한국|日本|韓国/i,
    },
    queries: [
      '(POWERGRID OR "Adani Energy Solutions" OR "Tata Power" OR Resonia OR "Sterlite Power") transmission (wins OR awarded OR TBCB OR project)',
      '("765 kV" OR "400 kV" OR HVDC) transmission India (tender OR awarded OR order OR commissioned)',
      '(Vietnam OR Philippines OR Indonesia OR Malaysia OR Thailand) ("500 kV" OR "transmission line" OR substation) (contract OR awarded OR construction)',
      '(Pakistan OR Bangladesh OR "Sri Lanka" OR Uzbekistan OR Kazakhstan) ("transmission line" OR substation OR grid) (contract OR ADB OR "World Bank" OR awarded)',
      ['(Philippines OR NGCP OR Meralco) (transmission OR substation OR "230 kV" OR "500 kV") (contract OR project OR energized OR awarded)', "en-PH"],
      ['(Singapore OR Malaysia OR TNB OR "ASEAN Power Grid" OR "power import") (transmission OR interconnector OR "submarine cable") (contract OR project OR awarded)', "en-SG"],
      ['(PLN) (transmisi OR SUTET OR "saluran udara" OR "gardu induk") (proyek OR kontrak OR lelang OR pembangunan)', "id"],
      ['(EVN OR "đường dây 500kV" OR "truyền tải điện") ("dự án" OR "gói thầu" OR "khởi công" OR "đóng điện")', "vi"],
      ['(送電線 OR 送電網 OR 系統増強 OR 電線) (受注 OR 着工 OR 契約 OR 入札)', "ja"],
      ['(송전선로 OR 초고압 OR HVDC OR 전력케이블) (수주 OR 계약 OR 착공 OR 입찰)', "ko"],
      '(Bangladesh OR PGCB OR Pakistan OR NTDC OR "Sri Lanka" OR Nepal OR Bhutan) ("transmission line" OR "grid substation" OR "132 kV" OR "220 kV" OR "400 kV") (contract OR tender OR awarded)',
      '(Uzbekistan OR Kazakhstan OR Kyrgyzstan OR Tajikistan OR Mongolia OR KEGOC OR "Central Asia") ("transmission line" OR substation OR "500 kV" OR "220 kV") (contract OR tender OR financing)',
      '(Thailand OR EGAT OR Cambodia OR Laos OR Myanmar OR "Timor-Leste") ("transmission line" OR "500 kV" OR substation OR "power grid") (contract OR project OR awarded)',
      '("State Grid" OR "China Southern Power Grid" OR UHV) ("transmission line" OR "UHV" OR conductor) (tender OR bidding OR approved OR contract) China',
    ],
  },
  Africa: {
    regions: {
      Egypt: /egypt|cairo|مصر/i,
      "North Africa": /morocco|algeria|tunisia|libya|المغرب|الجزائر/i,
      "South Africa": /south africa|eskom|\bntcsa\b/i,
      "Sub-Saharan Africa": /nigeria|kenya|ethiopia|tanzania|ghana|zambia|uganda|mozambique|angola|senegal|cameroon|\bchad\b|rwanda|ivory coast|côte d'ivoire|cote d'ivoire|\bdrc\b|congo|namibia|botswana|zimbabwe|madagascar|malawi|\bmali\b|\bniger\b|burkina|benin|togo|guinea|sierra leone|liberia|gambia|mauritania|somalia|sudan|burundi|djibouti|eswatini|lesotho|comoros|cabo verde|cape verde|gabon|central african|s[aã]o tom[eé]|equatorial guinea|seychelles|mauritius|\bafrica/i,
    },
    queries: [
      '(Eskom OR NTCSA OR "independent transmission") transmission line (contract OR tender OR awarded OR construction)',
      '(Kenya OR Nigeria OR Ethiopia OR Tanzania OR Ghana OR Zambia OR Uganda OR Cameroon) "transmission line" (contract OR financing OR awarded)',
      '(Egypt OR Morocco OR Algeria OR Tunisia OR Libya) (transmission OR interconnection OR substation) (contract OR awarded)',
      'Africa (interconnector OR "power pool" OR "transmission line") (financing OR contract OR AfDB)',
    ],
  },
  Europe: {
    regions: {
      "UK & Ireland": /\buk\b|united kingdom|britain|british(?! columbia)|england|scotland|wales|ireland|national grid(?! sa| saudi)|\bssen\b|great grid upgrade/i,
      "Western Europe": /german|france|french|\bital|spain|spanish|portugal|netherlands|dutch|belgi|austria|switzerland|tennet|amprion|50hertz|\brte\b|terna\b/i,
      "Nordics & Eastern Europe": /norway|norwegian|sweden|swedish|denmark|danish|finland|finnish|iceland|poland|polish|polsk|romania|bulgaria|greece|greek|corinth|crete|\bkos\b|athens|hungary|czech|slovak|slovenia|baltic|estonia|latvia|lithuania|ukraine|serbia|croatia|bosnia|montenegro|albania|north macedonia|moldova|kosovo|armenia|azerbaijan|statnett|fingrid|energinet|svenska kraftn|transelectrica/i,
      Europe: /europe|\beu\b|entso|ten-e|\bpci\b|\beib\b/i,
    },
    queries: [
      '("National Grid" OR SSEN OR "Great Grid Upgrade" OR SPEN) ("overhead line" OR pylons OR "400 kV") (contract OR consent OR construction)',
      '(TenneT OR Amprion OR 50Hertz OR TransnetBW OR Terna OR "Red Eléctrica" OR Statnett) (transmission OR "overhead line" OR substation)',
      '(Europe OR EU) (reconductoring OR HTLS OR "overhead line" OR "grid expansion") (contract OR order OR investment)',
      '(Elia OR Fingrid OR Energinet OR "Svenska kraftnät" OR EirGrid OR APG OR Swissgrid) (transmission OR substation OR "power line")',
      '(Transelectrica OR PSE OR MAVIR OR ČEPS OR ELES OR HOPS OR EMS OR IPTO OR Litgrid OR Elering) ("400 kV" OR "transmission line" OR substation) (contract OR awarded OR construction)',
      '(SSEN OR SPEN OR "National Grid" OR NESO) (ASTI OR "accelerated strategic transmission" OR "Great Grid Upgrade" OR "Eastern Green Link") contract',
      '(interconnector OR HVDC) (Europe OR UK OR Ireland OR Germany OR Norway OR France) (contract OR awarded OR "final investment decision" OR order)',
      '("European Grids Package" OR "grid action plan" OR TEN-E OR "projects of common interest" OR "EIB") electricity grid (investment OR financing OR loan)',
      '("cable factory" OR "cable plant" OR "conductor plant" OR "wire rod") Europe (investment OR expansion OR capacity OR new)',
      'site:globaltransmission.info (Europe OR "400 kV" OR "overhead line")',
      'site:renews.biz (grid OR cable OR transmission)',
      'site:energylivenews.com (grid OR transmission OR cable)',
      ['(Freileitung OR Höchstspannung OR Netzausbau OR Übertragungsnetz OR Umspannwerk) (Auftrag OR Vergabe OR Ausschreibung OR Baustart)', "de"],
      ['(RTE OR "ligne à haute tension" OR "ligne 400 kV" OR "poste électrique") (contrat OR "appel d’offres" OR chantier OR attribué)', "fr-FR"],
      ['("National Grid" OR SSEN OR SPEN OR "Great Grid Upgrade" OR NESO) (contract OR awarded OR "supply chain" OR framework) ("overhead line" OR substation OR cable)', "en-GB"],
      ['("Red Eléctrica" OR "línea de alta tensión" OR "400 kV" OR subestación) (adjudica OR licitación OR contrato OR obras)', "es-ES"],
      ['(Terna OR elettrodotto OR "alta tensione" OR "stazione elettrica") (gara OR aggiudica OR appalto OR contratto OR cantiere)', "it"],
      ['(PSE OR "linia 400 kV" OR "linii elektroenergetycznej" OR "stacji elektroenergetycznej") (umowa OR przetarg OR budowa)', "pl"],
      '(Nexans OR Prysmian OR NKT OR "Hellenic Cables" OR "LS Cable" OR Taihan OR Sumitomo) (contract OR order OR awarded) (TSO OR interconnector OR "grid connection") Europe',
    ],
  },
  Canada: {
    regions: {
      Canada: /canad|qu[eé]bec|ontario|british columbia|\bb\.c\.|alberta|saskatchewan|manitoba|newfoundland|labrador|nova scotia|new brunswick|prince edward island|yukon|northwest territories|nunavut|bc hydro|hydro-qu|hydro one|altalink|\baeso\b|\bieso\b|saskpower|nb power|\boeb\b|ottawa|toronto|montr[eé]al|vancouver|calgary|edmonton|winnipeg|sudbury/i,
    },
    queries: [
      '("Hydro-Québec" OR "BC Hydro" OR "Hydro One" OR AltaLink OR SaskPower OR "Manitoba Hydro" OR "Nova Scotia Power" OR "Newfoundland and Labrador Hydro") transmission line',
      'Canada "transmission line" (construction OR approval OR contract OR "500 kV" OR "230 kV")',
      '(AESO OR IESO OR "NB Power" OR ATCO OR EPCOR OR FortisBC OR "Yukon Energy" OR "NT Hydro") (transmission OR substation OR "kV") (approval OR contract OR procurement)',
      '"Hydro One" (transmission OR "leave to construct" OR substation)',
      '("Canada Infrastructure Bank" OR "clean electricity investment tax credit" OR "Clean Electricity Regulations") (transmission OR grid OR intertie)',
      '("Hydro-Québec" OR Québec) ("Action Plan 2035" OR "735 kV" OR "line" OR "tender") transmission',
      '(intertie OR interconnection) (Canada OR Alberta OR "British Columbia" OR Manitoba OR Saskatchewan OR Atlantic) electricity (approval OR construction OR funding)',
      '(Canada OR Canadian) (cable OR conductor OR "wire") (plant OR manufacturer OR expansion OR order) ("Northern Cables" OR Nexans OR Prysmian OR Southwire OR "General Cable")',
      'site:ebmag.com (transmission OR cable OR utility)',
      '(Ontario OR Alberta OR Quebec OR "British Columbia" OR Manitoba) ("transmission line" OR substation) project',
      ['("Hydro-Québec" OR Québec) ("ligne de transport" OR "poste" OR "735 kV") (contrat OR "appel d’offres" OR travaux)', "fr-CA"],
      ['("transmission line" OR substation OR intertie) (Ontario OR Alberta OR "British Columbia" OR Quebec OR Manitoba OR Saskatchewan OR "Nova Scotia") (contract OR awarded OR construction)', "en-CA"],
    ],
  },
  USA: {
    regions: {
      // Case-sensitive so the pronoun "us" and the currency "US$" do not count.
      USA: /\bU\.S\.(?!\$)|\bUS\b(?!\$)|United States|\bAmerica\b|Texas|Ohio|California|ERCOT|PJM|MISO|FERC|\bDOE\b|Alcoa|Oncor|\bAEP\b/,
    },
    queries: [
      '(ERCOT OR PJM OR MISO OR SPP OR CAISO) ("765 kV" OR "500 kV" OR "345 kV") transmission (approved OR construction OR contract)',
      '(reconductoring OR "advanced conductor" OR HTLS) (utility OR DOE OR FERC) transmission',
      '"transmission line" ("data center" OR "data centre") ("765 kV" OR "345 kV") utility',
      '(Bonneville OR BPA OR WAPA OR "Western Area Power" OR TVA OR "Tennessee Valley Authority") ("transmission line" OR substation OR rebuild) (contract OR construction OR awarded)',
      '(MISO OR SPP OR PJM OR ERCOT OR NYISO OR "ISO New England" OR CAISO) ("competitive transmission" OR Tranche OR "transmission portfolio" OR "765-kV") (approved OR awarded OR selected)',
      '("Grain Belt Express" OR SunZia OR Greenlink OR "TransWest Express" OR "Champlain Hudson" OR "SOO Green" OR "North Plains Connector" OR "Southern Spirit") (construction OR contract OR approval)',
      '(Quanta OR "MYR Group" OR Primoris OR "Pike Electric" OR MasTec OR "Burns & McDonnell") transmission (contract OR award OR backlog)',
      '(Southwire OR Prysmian OR Nexans OR "LS Cable" OR "Hitachi Energy" OR "CTC Global") ("United States" OR U.S.) (cable plant OR conductor OR factory OR order)',
    ],
  },
  "Latin America": {
    regions: {
      "Latin America": /brazil|brasil|aneel|chile|per[uú]\b|colombia|m[eé]xic|argentin|ecuador|bolivia|uruguay|paraguay|panam[aá]|guatemala|costa rica|dominican|honduras|nicaragua|el salvador|belize|caribbean|jamaica|haiti|barbados|guyana|suriname|st\. kitts|saint kitts|st\. lucia|grenada|dominica|trinidad|siepac|\bcfe\b|latin america|latinoam[eé]rica/i,
    },
    queries: [
      '(ANEEL OR Brazil) ("transmission auction" OR "leilão de transmissão" OR "transmission lots")',
      '(Chile OR Peru OR Colombia OR Mexico OR Argentina) ("transmission line" OR "línea de transmisión") (contract OR awarded OR auction OR licitación)',
      ['(licitación OR adjudica OR adjudicó) ("línea de transmisión" OR subestación OR "500 kV" OR "220 kV") (Chile OR Perú OR Colombia OR México OR Argentina OR Ecuador OR Panamá OR Guatemala)', "es-419"],
      ['(CFE OR "Comisión Federal de Electricidad" OR CENACE) ("línea de transmisión" OR subestación OR licitación OR "red de transmisión")', "es-419"],
      ['("Coordinador Eléctrico" OR "obras de transmisión" OR "línea de transmisión") (adjudica OR licitación OR decreto) Chile', "es-CL"],
      ['(leilão OR ANEEL OR "linhas de transmissão" OR subestação) (transmissão OR lote) (vence OR arremata OR contrato OR obras)', "pt-BR"],
      '("Inter-American Development Bank" OR IDB OR CAF OR SIEPAC OR Caribbean) (transmission OR "electricity grid" OR interconnection) (loan OR financing OR tender)',
    ],
  },
  Oceania: {
    regions: {
      Oceania: /australia|new zealand|transgrid|powerlink|\baemo\b|western power|transpower|\bnsw\b|queensland/i,
    },
    queries: [
      '(Australia OR "New Zealand") transmission (Transgrid OR AEMO OR Powerlink OR "Western Power" OR Transpower OR AusNet OR ElectraNet) (contract OR awarded OR approval)',
      ['(HumeLink OR "VNI West" OR "Marinus Link" OR CopperString OR "Central-West Orana" OR "Western Renewables Link" OR "Project EnergyConnect") (contract OR construction OR awarded)', "en-AU"],
    ],
  },
};

export const REGIONS = Object.fromEntries(Object.values(MARKETS).flatMap((m) => Object.entries(m.regions)));
export const REGION_MARKET = Object.fromEntries(
  Object.entries(MARKETS).flatMap(([market, m]) => Object.keys(m.regions).map((r) => [r, market])),
);

export const detectRegions = (text) =>
  Object.entries(REGIONS)
    .filter(([, re]) => re.test(text))
    .map(([name]) => name);

export const marketsOf = (regions, hint) => {
  const m = [...new Set(regions.map((r) => REGION_MARKET[r]))];
  return m.length ? m : hint ? [hint] : [];
};

// The company named as winner in headlines such as "Xyz Cables wins 400 kV conductor order".
// Lets the dashboard surface cable and conductor makers that are not on the competitor list yet.
const WIN = /^((?:(?:[A-Z0-9][\w&.'’-]*|&)\s){0,4}?[A-Z0-9][\w&.'’-]*?)(?:'s|’s)?\s+(?:wins?|won|secures?|secured|bags?|bagged|lands?|clinches|grabs)\b/;
export function detectActor(title) {
  const m = title.match(WIN);
  if (!m) return null;
  const name = m[1].trim();
  if (name.length < 3 || name.length > 45 || /^(?:the|a|an|it|india|saudi|uae|china|us|uk|consortium)$/i.test(name)) return null;
  return name;
}

// Deal stage, from the headline first, then the snippet.
const STAGES = [
  // An MoU or framework agreement is a plan even when the headline says "signs".
  ["Plan", /\bmou\b|memorandum|framework agreement|مذكرة تفاهم/i],
  ["Commissioned", /inaugurat|commissioned|energi[sz]ed|enters? (?:commercial )?(?:operation|service)|goes live|begins operation|يفتتح|تدشين|تشغيل/i],
  ["Award", /award|\bwins?\b|\bwon\b|\bsecures?\b|\bsecured\b|\bbags?\b|\blands?\b|\bsigns?\b|\bsigned\b|\bselects?\b|\bselected\b|appoint|contract (?:for|to|with)|order (?:for|from)|adjudic|arremat|\bvence\b|aggiudic|受注|수주|trúng thầu|ترسية|توقيع|يوقع|فوز|عقد/i],
  ["Tender", /tender|\bbids?\b|bidders?|invites?|\brfp\b|\brfq\b|prequalif|pre-qualif|shortlist|expressions? of interest|licitaci[oó]n|leil[aã]o|\bgara\b|przetarg|入札|입찰|đấu thầu|lelang|مناقص|منافسة|عروض/i],
  ["Construction", /construction|breaks? ground|groundbreaking|under way|underway|progress|\d+\s?% complet|completes?|installation|construcci[oó]n|constru[cç][aã]o|\bobras\b|budow|着工|착공|khởi công|إنشاء|تنفيذ|نسبة الإنجاز/i],
  ["Plan", /\bmou\b|memorandum|framework agreement|\bplans?\b|planned|proposed|to build|feasibility|study|مذكرة تفاهم|خطة|دراسة/i],
];
export function detectStage(title, description = "") {
  for (const text of [title, description]) {
    for (const [stage, re] of STAGES) if (re.test(text)) return stage;
  }
  return null;
}

// First money amount in the text, e.g. "$1.8 billion", "SAR 254.27 million", "BD34.97m", "₹15,000 crore".
const MONEY =
  /(US\$|\$|SAR|SR|AED|Dh|BD|QR|QAR|KD|KWD|OMR|RO|€|EUR|£|GBP|A\$|AU\$|₹|Rs\.?|INR|RMB|¥)\s?(\d[\d,]*(?:\.\d+)?)\s?(billion|bn|million|mn|m\b|crore|lakh)?|(\d[\d,]*(?:\.\d+)?)\s?(billion|bn|million|mn|crore)\s(?:US\$|dollars?|riyals?|SAR|dirhams?|AED|dinars?|BD|euros?|rupees)/i;
export function detectValue(text) {
  const m = text.match(MONEY);
  if (!m) return null;
  const s = m[0].trim();
  if (m[2] && !m[3] && Number(m[2].replace(/,/g, "")) < 1000) return null; // e.g. "$3/t" prices
  return s;
}

// Water, waste and pipeline stories mention power plants but are not grid business.
const NOISE = /water treatment|desalinat|sewer|wastewater|waste-to-energy|stormwater|\bpipes?\b|pipeline/i;
const GRIDWORDS = /transmission|substation|cable|conductor|\bgrid\b|\d\s?kv\b|interconnect|نقل الكهرباء|كابل/i;

// Assigns categories to one item. hint = the category whose search found it (if any).
export function classify(text, hint) {
  const cats = new Set();
  for (const [key, c] of Object.entries(CATEGORIES)) {
    if (!c.match) continue;
    if (c.match.test(text) && (!c.needs || c.needs.test(text))) cats.add(key);
  }
  if (NOISE.test(text) && !GRIDWORDS.test(text)) ["demand", "government", "tenders"].forEach((c) => cats.delete(c));
  const companies = detectCompanies(text);
  const roles = new Set(companies.map((n) => COMPANIES.find((c) => c.name === n).role));
  if (roles.has("competitor")) cats.add("competitors");
  if (hint === "competitors" && roles.has("competitor")) cats.add("competitors");
  // A competitor query hit that only names a conductor type still counts as a cable-industry item.
  if (hint === "competitors" && /cable|conductor|aaac|acsr|htls|accc/i.test(text)) cats.add("competitors");
  const regions = detectRegions(text);
  return { categories: [...cats], companies, regions };
}

// ================================================================ RSS parsing

const decode = (s = "") =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;|&#8217;|&#8216;|&apos;/g, "'")
    .replace(/&#8220;|&#8221;/g, '"')
    .replace(/&#8211;|&#8212;/g, "–")
    .replace(/&#124;/g, "|")
    .replace(/&#038;/g, "&")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");

const stripTags = (s) => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

const field = (body, name) => {
  const m = body.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
  return m ? m[1] : "";
};

const parseDate = (s) => {
  const t = Date.parse(s);
  return Number.isNaN(t) ? new Date().toISOString() : new Date(t).toISOString();
};

// Parses Google News RSS and ordinary (e.g. WordPress) RSS feeds.
export function parseItems(xml, fallbackPublisher = "", fallbackUrl = "") {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, body]) => {
    const src = body.match(/<source\s+url="([^"]+)"[^>]*>([\s\S]*?)<\/source>/);
    const publisher = src ? decode(src[2]).trim() : fallbackPublisher;
    const publisherUrl = src ? decode(src[1]).trim() : fallbackUrl;
    let title = decode(field(body, "title")).trim();
    if (publisher && title.endsWith(` - ${publisher}`)) title = title.slice(0, -(publisher.length + 3)).trim();
    let description = decode(stripTags(decode(field(body, "description"))));
    if (description.startsWith(title)) description = description.slice(title.length);
    if (publisher && description.endsWith(publisher)) description = description.slice(0, -publisher.length);
    // WordPress excerpts end with "The post <title> appeared first on <site>."
    description = description.replace(/\s*The post .* appeared first on .*$/s, "").replace(/\s*\[(?:…|&#8230;|\.\.\.)\]\s*$/, "…");
    description = description.replace(/^[\s\-–|]+|[\s\-–|]+$/g, "").slice(0, 300);
    return {
      title,
      url: decode(field(body, "link")).trim(),
      publisher,
      publisherUrl,
      published: parseDate(decode(field(body, "pubDate"))),
      description,
    };
  });
}

export const keyOf = (title) => title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const DEAL_CATEGORIES = new Set(["projects", "tenders", "government", "demand", "competitors"]);
const isArabic = (s) => /[؀-ۿ]/.test(s);

// Merges freshly fetched items into the stored list. Pure, so it can be tested without network.
// Headlines that are stock chatter or market-research ads, not market events.
export const HEADLINE_NOISE =
  /stock analysis|\bshares? (?:rise|rises|fall|falls|jump|jumps|surge|surges|drop|drops|slip|slips|gain|gains|tumble|tumbles)\b|\bstock (?:gets|price|rating|forecast)|investors? should(?:n['’]t| not)|(?:is|a) better buy|price target|target price|multibagger|market (?:size|share|outlook)\b|market to 20\d\d|\bcagr\b|fund utili[sz]ation|investor presentation|earnings call transcript|what is going on with|특징주|주가|株価/i;

const OFFICIAL = /^(?:TED|UK Find a Tender|World Bank procurement|SAM\.gov|CanadaBuys)/;
const ROLE = new Map(COMPANIES.map((c) => [c.name, c.role]));
// How relevant an item is to an aluminium rod, conductor and cable maker based in the GCC (0–20).
// Macro drivers named in a headline, for aluminium, LME, trade and macro news. The page explains
// what each driver means for GCC conductor makers.
export const DRIVERS = {
  rates: /interest rates?|rate (?:cut|hike|decision)|federal reserve|\bthe fed\b|\bfed (?:rate|chair|policy)|central bank|monetary policy|bond yields?|أسعار الفائدة/i,
  dollar: /\bdollar\b|\busd\b|greenback|\byuan\b|renminbi|\brupee\b|exchange rate|currency|الدولار/i,
  oil: /oil prices?|crude|\bbrent\b|\bopec|oil revenue|النفط/i,
  china: /\bchina\b|chinese|الصين/i,
  energy: /energy (?:costs?|prices?|crisis)|(?:gas|power|electricity) prices?|natural gas|\blng\b|power costs?/i,
  trade: /tariff|section 232|anti-dumping|trade war|\bcbam\b|carbon border|import dut|sanction|رسوم|إغراق/i,
  freight: /freight|shipping|red sea|suez|container rates|logistics|البحر الأحمر/i,
  growth: /recession|\bgdp\b|inflation|slowdown|economic (?:outlook|growth)|growth (?:forecast|outlook)|\bpmi\b|\bimf\b|stimulus|property (?:sector|market|demand)|demand (?:outlook|slumps?|slowdown)|weak demand|التضخم/i,
  fiscal: /budget|fiscal|government spending|public spending|deficit|surplus|sovereign|الميزانية/i,
};
const DRIVER_CATEGORIES = new Set(["macro", "aluminium", "metals", "policy"]);

export function detectDrivers(i) {
  if (!i.categories?.some((c) => DRIVER_CATEGORIES.has(c))) return [];
  const text = `${i.title} ${i.description ?? ""}`;
  const out = Object.keys(DRIVERS).filter((k) => DRIVERS[k].test(text));
  // "China" alone is not a macro driver unless the item is about demand, output or exports.
  if (out.includes("china") && !/demand|stimulus|property|pmi|export|output|production|economy|growth|overcapacity|الطلب|الإنتاج/i.test(text)) out.splice(out.indexOf("china"), 1);
  return out;
}

export function scoreItem(i) {
  const t = `${i.title} ${i.description ?? ""}`;
  let s = 0;
  if (/conductor|\baaac\b|\bacsr\b|\bhtls\b|\baccc(?:®|\s+conductor)|composite[- ]core|overhead (?:line|transmission)|wire rod|alumin(?:i)?um rod|rod mill|ec grade|موصلات/i.test(t)) s += 4;
  if (/\d\s?kv\b|transmission line|interconnect|substation|\bhvdc\b|power line|grid (?:expansion|upgrade|reinforcement)|نقل الكهرباء/i.test(t)) s += 3;
  if (i.stage === "Tender" || i.stage === "Award") s += 2;
  if ((i.regions ?? []).some((r) => GCC_REGIONS.has(r))) s += 2;
  if ((i.companies ?? []).some((c) => ROLE.get(c) === "competitor")) s += 2;
  if (/cable|كابل/i.test(t)) s += 1;
  if (OFFICIAL.test(i.publisher ?? "")) s += 1;
  if (i.value) s += 1;
  return s;
}
const GCC_REGIONS = new Set(["Bahrain", "Saudi", "UAE", "Qatar", "Oman", "Kuwait"]);

// Near-identical headlines about one event (several outlets, same week) are grouped: the most
// relevant copy stays visible with `similar` = number of other copies; the others get `dupOf`.
const STOP = new Set("the a an and or of for to in on at by with from as is are its new into over after amid says said will has have".split(" "));
const tokens = (t) => new Set(t.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)).map((w) => w.slice(0, 7)));
export function groupSimilar(items, { days = 4, threshold = 0.4 } = {}) {
  const sorted = [...items].sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || Date.parse(b.published) - Date.parse(a.published));
  const reps = [];
  for (const it of sorted) {
    delete it.dupOf; delete it.similar;
    const tk = tokens(it.title);
    const t = Date.parse(it.published);
    const rep = reps.find((r) => {
      if (Math.abs(Date.parse(r.item.published) - t) > days * 86_400_000) return false;
      let inter = 0;
      for (const w of tk) if (r.tk.has(w)) inter += 1;
      return inter >= 3 && inter / (tk.size + r.tk.size - inter) >= threshold;
    });
    if (rep) { it.dupOf = rep.item.id; rep.item.similar = (rep.item.similar ?? 0) + 1; }
    else reps.push({ item: it, tk });
  }
  return items;
}

// A stock ticker alone is not noise ("Quanta Services (NYSE: PWR) awarded ..." is a real deal), only
// next to stock-data wording ("Balance Sheet – MSX:OCAI", "What comes next for X (NASDAQ:CENX)").
const TICKER = /\b(?:NSE|BSE|BIT|LSE|NYSE|NASDAQ|SAU|TADAWUL|ASX|TSX|KRX|SZSE|SHSE|MSX|ADX|DFM|QSE|BHB|OTC|EPA|ETR)\s?:\s?[A-Z0-9.]+/;
const STOCKY = /balance sheet|financial statements|statistics|number of employees|stock|share price|earnings|analysis|what comes next|valuation|dividend|quote/i;
export const isNoise = (title) => HEADLINE_NOISE.test(title) || (TICKER.test(title) && STOCKY.test(title));

export function mergeNews(existing, fetched, now = Date.now()) {
  // Older runs stored some titles with an undecoded "&apos;"; clean them so they merge with new copies.
  const cleaned = existing.map((item) => (item.title.includes("&apos;") ? { ...item, title: item.title.replace(/&apos;/g, "'") } : item));
  const byKey = new Map(cleaned.map((item) => [keyOf(item.title), item]));
  for (const raw of fetched) {
    if (!raw.title || !raw.url || isNoise(raw.title)) continue;
    const text = `${raw.title} ${raw.description}`;
    const c = classify(text, raw.category);
    const { categories, companies } = c;
    // Official notices state their country in a field (placeText); tag regions from that alone, so
    // names in a title ("National Grid", "Voice of America") don't add the wrong market.
    const regions = raw.placeText != null ? detectRegions(raw.placeText) : c.regions;
    if (!categories.length) continue;
    const key = keyOf(raw.title);
    const prev = byKey.get(key);
    byKey.set(key, {
      id: createHash("sha1").update(key).digest("hex").slice(0, 12),
      title: raw.title,
      url: prev?.url && !prev.url.includes("news.google.com") ? prev.url : raw.url,
      publisher: raw.publisher || prev?.publisher || "",
      publisherUrl: raw.publisherUrl || prev?.publisherUrl || "",
      published: raw.published,
      description: raw.description || prev?.description || "",
      categories: [...new Set([...(prev?.categories ?? []), ...categories])],
      regions,
      markets: marketsOf(regions, raw.market ?? prev?.markets?.[0]),
      companies,
      actor: detectActor(raw.title),
      // A deal stage only means something for project, tender and company news.
      // Official tender notices carry their own stage (from the notice type); news is read from the headline.
      stage: raw.stage ?? (categories.some((c) => DEAL_CATEGORIES.has(c)) ? detectStage(raw.title, raw.description) : null),
      value: detectValue(raw.title) ?? detectValue(raw.description),
      lang: isArabic(raw.title) ? "ar" : "en",
      deadline: raw.deadline ?? prev?.deadline ?? null,
      firstSeen: prev?.firstSeen ?? new Date(now).toISOString(),
    });
  }
  for (const [k, item] of byKey) {
    if (isNoise(item.title)) { byKey.delete(k); continue; }
    // Items stored before a market rule existed have no market; work it out again from the text.
    if (!item.markets?.length) {
      item.regions = detectRegions(`${item.title} ${item.description ?? ""}`);
      item.markets = marketsOf(item.regions);
    }
    item.score = scoreItem(item);
    const drivers = detectDrivers(item);
    if (drivers.length) item.drivers = drivers; else delete item.drivers;
  }
  groupSimilar([...byKey.values()]);
  const cutoff = now - NEWS_RETENTION_DAYS * 86_400_000;
  return [...byKey.values()]
    .filter((i) => Date.parse(i.published) >= cutoff)
    .sort((a, b) => Date.parse(b.published) - Date.parse(a.published))
    .slice(0, MAX_NEWS);
}

// Google News editions by query language.
const EDITIONS = {
  en: "hl=en-US&gl=US&ceid=US:en",
  ar: "hl=ar&gl=SA&ceid=SA:ar",
  de: "hl=de&gl=DE&ceid=DE:de",
  "fr-FR": "hl=fr&gl=FR&ceid=FR:fr",
  "fr-CA": "hl=fr-CA&gl=CA&ceid=CA:fr",
  // Local editions surface regional press that the US edition ranks low.
  "en-GB": "hl=en-GB&gl=GB&ceid=GB:en",
  "en-CA": "hl=en-CA&gl=CA&ceid=CA:en",
  "en-AU": "hl=en-AU&gl=AU&ceid=AU:en",
  "en-SG": "hl=en-SG&gl=SG&ceid=SG:en",
  "en-PH": "hl=en-PH&gl=PH&ceid=PH:en",
  "es-419": "hl=es-419&gl=MX&ceid=MX:es-419",
  "es-CL": "hl=es-419&gl=CL&ceid=CL:es-419",
  "es-ES": "hl=es&gl=ES&ceid=ES:es",
  "pt-BR": "hl=pt-BR&gl=BR&ceid=BR:pt-419",
  it: "hl=it&gl=IT&ceid=IT:it",
  pl: "hl=pl&gl=PL&ceid=PL:pl",
  ja: "hl=ja&gl=JP&ceid=JP:ja",
  ko: "hl=ko&gl=KR&ceid=KR:ko",
  vi: "hl=vi&gl=VN&ceid=VN:vi",
  id: "hl=id&gl=ID&ceid=ID:id",
};
export const feedUrl = (q, lang, window) => {
  const params = EDITIONS[lang] ?? EDITIONS.en;
  return `https://news.google.com/rss/search?q=${encodeURIComponent(`${q} when:${window}`)}&${params}`;
};

// ================================================================ official tender databases

// EU: TED (Tenders Electronic Daily) public search API — no key needed for published notices.
// CPV codes: 31320000 power distribution cables, 31321000 power cable (incl. HV), 44321000 cable,
// 45231400 construction work for electricity power lines. Parent codes include their children.
export const TED_URL = "https://api.ted.europa.eu/v3/notices/search";
export const TED_CPV = ["31320000", "31321000", "44321000", "45231400"];
const pickText = (v) => {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return pickText(v[0]);
  if (typeof v === "object") return pickText(v.eng ?? v.ENG ?? v.en ?? Object.values(v)[0]);
  return String(v);
};
export function tedQuery(sinceDays = 7, now = Date.now()) {
  const d = new Date(now - sinceDays * 86_400_000).toISOString().slice(0, 10).replace(/-/g, "");
  return `classification-cpv IN (${TED_CPV.join(" ")}) AND publication-date>=${d} SORT BY publication-date DESC`;
}
export function parseTED(json) {
  return (json?.notices ?? []).map((n) => {
    const id = pickText(n["publication-number"]);
    const title = pickText(n["notice-title"]).replace(/\s+/g, " ").trim();
    const buyer = pickText(n["buyer-name"]);
    const country = pickText(n["buyer-country"]);
    const type = pickText(n["notice-type"]);
    const award = /can|award/i.test(type);
    return {
      title,
      url: `https://ted.europa.eu/en/notice/-/detail/${id}`,
      publisher: "TED (EU tenders)",
      publisherUrl: "https://ted.europa.eu",
      published: new Date(Date.parse(pickText(n["publication-date"]).slice(0, 10)) || Date.now()).toISOString(),
      description: `${award ? "Contract award notice" : "Contract notice"} on TED, the EU tender database. Buyer: ${buyer || "n/a"}${country ? ` (${country})` : ""}. Category: power cables and power-line construction (EU tender).`,
      category: "tenders",
      market: "Europe",
      stage: award ? "Award" : "Tender",
    };
  }).filter((i) => i.title && !i.url.endsWith("/") && tedRelevant(i.title));
}
// TED titles read "Country – main CPV category – buyer's own title". Notices also match on secondary
// CPV codes (e.g. electric motors with a cable line item), so keep a notice only when its main
// category is grid-related or its title names a voltage level.
const TED_GRID = /cable|power line|electricity|transmission|substation|conductor|wire|switchgear|transformer|overhead/i;
export function tedRelevant(title) {
  const main = title.split(/\s+[–-]\s+/)[1] ?? "";
  return TED_GRID.test(main) || /\d\s?kv\b/i.test(title);
}
export async function fetchTED({ pages = 3 } = {}) {
  const items = [];
  let returned = 0;
  for (let page = 1; page <= pages; page++) {
    const res = await fetchWithRetry(TED_URL, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        query: tedQuery(),
        fields: ["publication-number", "notice-title", "buyer-name", "buyer-country", "publication-date", "notice-type"],
        limit: 100,
        page,
      }),
      timeout: 30_000,
    });
    const json = await res.json();
    const n = json?.notices?.length ?? 0;
    returned += n;
    items.push(...parseTED(json));
    if (n < 100) break;
  }
  items.note = `${returned} notices returned, ${items.length} grid-related`;
  return items;
}
// Canada: CanadaBuys open data — federal tender notices published in the last day (CSV, bilingual headers).
export const CANADABUYS_URL = "https://canadabuys.canada.ca/opendata/pub/newTenderNotice-nouvelAvisAppelOffres.csv";
const GRID_TENDER = /cable|conductor|transmission line|power line|substation|switchgear|transformer|\bkv\b|high voltage|electrical (?:power|distribution)|câble|ligne de transport|poste électrique/i;
export function parseCSV(text) {
  const rows = [];
  let row = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0]) rows.push(row);
      row = [];
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}
export function parseCanadaBuys(text) {
  const [header, ...rows] = parseCSV(text.replace(/^\uFEFF/, ""));
  if (!header) throw new Error("empty CSV");
  const col = (...res) => header.findIndex((h) => res.some((re) => re.test(h)));
  const iTitle = col(/^title.*eng/i, /title/i);
  const iDate = col(/publicationdate/i, /publication.?date/i, /date.?published/i);
  const iUrl = col(/noticeurl.*eng/i, /url.*eng/i, /url/i);
  const iRef = col(/referencenumber/i, /solicitationnumber/i);
  const iCat = col(/gsindescription.*eng/i, /unspscdescription.*eng/i, /gsin.*eng/i, /unspsc.*eng/i, /category.*eng/i);
  const iBuyer = col(/contractingentityname.*eng/i, /organization.*eng/i, /entity.*eng/i);
  if (iTitle < 0) throw new Error(`no title column; headers: ${header.slice(0, 40).join(" | ")}`);
  return rows
    .map((r) => {
      const title = (r[iTitle] ?? "").trim();
      const cat = iCat >= 0 ? (r[iCat] ?? "").trim() : "";
      const ref = iRef >= 0 ? (r[iRef] ?? "").trim() : "";
      const url = (iUrl >= 0 && (r[iUrl] ?? "").trim()) || (ref ? `https://canadabuys.canada.ca/en/tender-opportunities?search_filter=${encodeURIComponent(ref)}` : "");
      return {
        title,
        url,
        publisher: "CanadaBuys",
        publisherUrl: "https://canadabuys.canada.ca",
        published: new Date(Date.parse((iDate >= 0 ? r[iDate] : "") ?? "") || Date.now()).toISOString(),
        description: `Canadian federal tender notice (CanadaBuys). Buyer: ${(iBuyer >= 0 && r[iBuyer]) || "n/a"}. Category: ${cat || "n/a"}. Canada.`,
        category: "tenders",
        market: "Canada",
        stage: "Tender",
        _match: `${title} ${cat}`,
      };
    })
    .filter((i) => i.title && i.url && GRID_TENDER.test(i._match))
    .map(({ _match, ...i }) => i);
}
export async function fetchCanadaBuys() {
  const text = await get(CANADABUYS_URL);
  const items = parseCanadaBuys(text);
  const rows = Math.max(0, parseCSV(text.replace(/^\uFEFF/, "")).length - 1);
  items.note = `${rows} new notices in today's file, ${items.length} grid-related`;
  return items;
}

// UK: Find a Tender Service (FTS) — OCDS release packages, no key. Since Brexit, UK notices are
// not on TED. Pages are followed through `links.next`; grid notices are kept by CPV code or title.
export const FTS_URL = "https://www.find-tender.service.gov.uk/api/1.0/ocdsReleasePackages";
// 31320/31321 power cables, 44321 cable, 452314 power-line construction, 31341 cable accessories.
// (Not the parent 45231, which also covers pipelines and telecoms and pulls in broad frameworks.)
const FTS_CPV = ["31320", "31321", "44321", "452314", "31341"];
const GRID_TITLE = /\d\s?kv\b|overhead line|substation|transmission line|power line|power cable|conductor|grid connection|interconnector|switchgear|reconductor/i;
export function parseFTS(json) {
  return (json?.releases ?? [])
    .map((r) => {
      const t = r.tender ?? {};
      const cpvs = [t.classification, ...(t.items ?? []).flatMap((i) => [i.classification, ...(i.additionalClassifications ?? [])])]
        .filter((c) => c && (c.scheme ?? "CPV") === "CPV")
        .map((c) => ({ id: String(c.id ?? ""), description: c.description ?? "" }));
      const title = (t.title ?? "").replace(/\s+/g, " ").trim();
      const relevant = cpvs.some((c) => FTS_CPV.some((p) => c.id.startsWith(p))) || GRID_TITLE.test(title);
      const tags = r.tag ?? [];
      const stage = tags.some((x) => /award|contract/i.test(x)) ? "Award" : tags.includes("planning") ? "Plan" : "Tender";
      const v = t.value ?? {};
      const amount = v.amount ?? v.amountGross;
      return {
        _keep: relevant,
        title: title ? `UK – ${title}` : "",
        url: `https://www.find-tender.service.gov.uk/Notice/${r.id}`,
        publisher: "UK Find a Tender",
        placeText: "United Kingdom",
        deadline: t.tenderPeriod?.endDate && Date.parse(t.tenderPeriod.endDate) ? new Date(Date.parse(t.tenderPeriod.endDate)).toISOString() : null,
        publisherUrl: "https://www.find-tender.service.gov.uk",
        published: new Date(Date.parse(r.date) || Date.now()).toISOString(),
        description: `${stage === "Award" ? "Contract award" : stage === "Plan" ? "Planned procurement" : "Tender"} notice on UK Find a Tender. Buyer: ${r.buyer?.name ?? "n/a"} (United Kingdom).${amount ? ` Value: ${v.currency ?? "GBP"} ${Math.round(amount).toLocaleString("en-GB")}.` : ""} Category: ${cpvs[0]?.description || "n/a"} (UK tender).`,
        category: "tenders",
        market: "Europe",
        stage,
      };
    })
    .filter((i) => i._keep && i.title)
    .map(({ _keep, ...i }) => i);
}
export async function fetchFTS({ days = 3, maxPages = 20, now = Date.now(), pause = true } = {}) {
  const from = new Date(now - days * 86_400_000).toISOString().slice(0, 19);
  let url = `${FTS_URL}?updatedFrom=${from}&limit=100`;
  const items = [];
  let releases = 0, pages = 0;
  while (url && pages < maxPages) {
    const json = await (await fetchWithRetry(url, { headers: { accept: "application/json" }, timeout: 30_000 })).json();
    releases += json?.releases?.length ?? 0;
    items.push(...parseFTS(json));
    url = json?.links?.next ?? null;
    pages += 1;
    if (url && pause) await jitter();
  }
  items.note = `${releases} UK notices in the last ${days} days (${pages} pages), ${items.length} grid-related`;
  return items;
}

// World Bank procurement notices (projects it finances worldwide) — free JSON API, no key.
// `fl` keeps the response to the fields used here (the free-text notice field can break JSON).
export const WB_URL = "https://search.worldbank.org/api/v2/procnotices";
const WB_FIELDS = "id,notice_type,noticedate,project_ctry_name,project_name,bid_description,procurement_group,submission_deadline_date";
const WB_TERMS = ["transmission", "substation", "cable", "conductor", "kV", "electricity distribution", "power line"];
const WB_GRID = /transmission|substation|\d\s?kv\b|\bkv\b|cable|conductor|overhead|power line|distribution (?:line|network)|(?:medium|low|high)[ -]voltage|feeder|grid|electrification|switchgear|transformer|interconnect/i;
const MONTH = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
export function parseWBDate(s) {
  const m = String(s ?? "").match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  return m ? new Date(Date.UTC(+m[3], MONTH[m[2].toLowerCase()], +m[1])).toISOString() : null;
}
const WB_GROUP = { GO: "Goods", CW: "Works", CS: "Consulting", NC: "Non-consulting services" };
export function parseWB(json, { maxAgeDays = 45, now = Date.now() } = {}) {
  const cutoff = now - maxAgeDays * 86_400_000;
  return (json?.procnotices ?? [])
    .filter((n) => (n.procurement_group === "GO" || n.procurement_group === "CW") && WB_GRID.test(n.bid_description ?? ""))
    .map((n) => {
      const published = parseWBDate(n.noticedate);
      const type = n.notice_type ?? "";
      const stage = /award/i.test(type) ? "Award" : /general procurement/i.test(type) ? "Plan" : "Tender";
      return {
        title: `${n.project_ctry_name ?? "World Bank"} – ${String(n.bid_description ?? "").replace(/\s+/g, " ").trim()}`,
        url: `https://projects.worldbank.org/en/projects-operations/procurement-detail/${n.id}`,
        publisher: "World Bank procurement",
        publisherUrl: "https://projects.worldbank.org",
        published: published ?? new Date(now).toISOString(),
        placeText: n.project_ctry_name ?? "",
        deadline: n.submission_deadline_date ? new Date(Date.parse(n.submission_deadline_date)).toISOString() : null,
        description: `${type || "Notice"} (${WB_GROUP[n.procurement_group] ?? n.procurement_group}) for the World Bank-financed project "${n.project_name ?? ""}". Country: ${n.project_ctry_name ?? "n/a"}.${n.submission_deadline_date ? ` Bid deadline: ${String(n.submission_deadline_date).slice(0, 10)}.` : ""} Category: electricity transmission and distribution (tender).`,
        category: "tenders",
        stage,
      };
    })
    .filter((i) => Date.parse(i.published) >= cutoff);
}
export async function fetchWB({ rows = 100, terms = WB_TERMS, pause = true } = {}) {
  const byUrl = new Map();
  let returned = 0;
  for (const term of terms) {
    const url = `${WB_URL}?format=json&rows=${rows}&os=0&qterm=${encodeURIComponent(term)}&fl=${WB_FIELDS}&srt=noticedate&order=desc`;
    const json = await (await fetchWithRetry(url, { headers: { accept: "application/json" }, timeout: 30_000 })).json();
    returned += json?.procnotices?.length ?? 0;
    for (const i of parseWB(json)) byUrl.set(i.url, i);
    if (pause) await jitter();
  }
  const items = [...byUrl.values()];
  items.note = `${returned} notices scanned (${terms.length} searches), ${items.length} grid goods/works notices in the last 45 days`;
  return items;
}

// USA: SAM.gov federal opportunities (e.g. WAPA, BPA, Army Corps line work and conductor buys).
// Needs a free api key from a SAM.gov account (Account Details → Public API Key), set as the
// SAM_API_KEY secret/env var; without it this source is skipped.
// NAICS 237130 = power and communication line construction; 335929 = energy wire manufacturing.
export const SAM_URL = "https://api.sam.gov/opportunities/v2/search";
const SAM_NAICS = ["237130", "335929"];
const mmddyyyy = (t) => { const d = new Date(t); return `${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}/${d.getUTCFullYear()}`; };
export function parseSAM(json) {
  return (json?.opportunitiesData ?? []).map((o) => {
    const award = /award/i.test(o.type ?? "");
    const amount = o.award?.amount;
    return {
      title: `USA – ${String(o.title ?? "").replace(/\s+/g, " ").trim()}`,
      url: o.uiLink || `https://sam.gov/opp/${o.noticeId ?? ""}/view`,
      publisher: "SAM.gov (US federal)",
      placeText: "United States",
      publisherUrl: "https://sam.gov",
      published: new Date(Date.parse(o.postedDate) || Date.now()).toISOString(),
      description: `${o.type ?? "Notice"} on SAM.gov. Agency: ${o.fullParentPathName ?? o.department ?? "n/a"}. Solicitation ${o.solicitationNumber ?? "n/a"}.${amount ? ` Award: $${Number(amount).toLocaleString("en-US")}.` : ""} United States (US federal tender).`,
      category: "tenders",
      market: "USA",
      stage: award ? "Award" : "Tender",
    };
  }).filter((i) => i.title !== "USA – ");
}
export async function fetchSAM({ days = 7, now = Date.now(), key = process.env.SAM_API_KEY } = {}) {
  if (!key) {
    const items = [];
    items.note = "skipped: add a free SAM.gov API key as the SAM_API_KEY secret to enable";
    items.skipped = true;
    return items;
  }
  const items = [];
  for (const ncode of SAM_NAICS) {
    const url = `${SAM_URL}?api_key=${encodeURIComponent(key)}&postedFrom=${mmddyyyy(now - days * 86_400_000)}&postedTo=${mmddyyyy(now)}&ncode=${ncode}&limit=200`;
    items.push(...parseSAM(await (await fetchWithRetry(url, { headers: { accept: "application/json" }, timeout: 30_000 })).json()));
    await jitter();
  }
  items.note = `${items.length} federal notices (NAICS ${SAM_NAICS.join(", ")}) in the last ${days} days`;
  return items;
}

// ================================================================ reliable collection
//
// Every source (search, feed, tender database, price page) is a named unit with a stable id.
// The run is built for unattended use:
//  - retries with exponential backoff on timeouts, network errors, 429 and 5xx (honours Retry-After);
//    a block (401/403/405/410/451) or a 404 is not retried;
//  - random delays between searches, so the sources are not hammered;
//  - a checkpoint (data/.checkpoint.json) saved every few sources, so `--resume` continues an
//    interrupted run; Ctrl+C or SIGTERM saves it before exiting;
//  - atomic writes (temp file, then rename) for every data file;
//  - a log file per day (logs/collector-YYYY-MM-DD.log) next to the console output;
//  - a run report (data/run-report.json) with each source's status, item count, timing and error.
//    Sources that keep blocking us are paused and retried once a day instead of on every run.

export const UA = "cables-market-watch/1.0 (daily digest)";
export const CHECKPOINT_FILE = join(here, "..", "data", ".checkpoint.json");
export const RUN_REPORT_FILE = join(here, "..", "data", "run-report.json");
const LOG_DIR = join(here, "..", "logs");
const CHECKPOINT_MAX_AGE_MS = 6 * 3_600_000;
export const PAUSE_AFTER = 3; // consecutive blocked runs before a source is paused
const PAUSE_RETRY_MS = 24 * 3_600_000; // a paused source is tried again after this long
export const BLOCKED = new Set([401, 403, 405, 410, 451]);

const env = (k, d) => (process.env[k] !== undefined ? Number(process.env[k]) : d);
const DELAY_MIN = env("COLLECTOR_DELAY_MIN_MS", 900);
const DELAY_MAX = env("COLLECTOR_DELAY_MAX_MS", 1800);
const RETRY_BASE = env("COLLECTOR_RETRY_BASE_MS", 2000);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = () => sleep(DELAY_MIN + Math.random() * Math.max(0, DELAY_MAX - DELAY_MIN));

// ---------------------------------------------------------------- logging

let logStream = null;
async function openLog() {
  const { mkdir } = await import("node:fs/promises");
  const { createWriteStream } = await import("node:fs");
  await mkdir(LOG_DIR, { recursive: true });
  logStream = createWriteStream(join(LOG_DIR, `collector-${new Date().toISOString().slice(0, 10)}.log`), { flags: "a" });
}
export function log(level, msg) {
  const line = `${new Date().toISOString()} [${level}] ${msg}`;
  (level === "INFO" ? console.log : console.warn)(`[${level}] ${msg}`);
  logStream?.write(`${line}\n`);
}

// ---------------------------------------------------------------- fetching with retry

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function fetchWithRetry(url, opts = {}, { retries = 2, base = RETRY_BASE, fetchImpl = fetch, sleepImpl = sleep } = {}) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetchImpl(url, {
        method: opts.method ?? "GET",
        headers: { "user-agent": UA, ...opts.headers },
        body: opts.body,
        signal: AbortSignal.timeout(opts.timeout ?? 25_000),
      });
    } catch (err) {
      const msg = err?.name === "TimeoutError" ? "timeout" : err?.message ?? String(err);
      if (attempt >= retries) throw new HttpError(0, msg);
      await sleepImpl(base * 2 ** attempt);
      continue;
    }
    if (res.ok) return res;
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= retries) {
      const body = retryable ? "" : await res.text().catch(() => "");
      throw new HttpError(res.status, `HTTP ${res.status}${body ? `: ${body.replace(/\s+/g, " ").slice(0, 160)}` : ""}`);
    }
    const ra = Number(res.headers?.get?.("retry-after"));
    await sleepImpl(ra > 0 ? Math.min(ra * 1000, 60_000) : base * 2 ** attempt);
  }
}

async function get(url) {
  return (await fetchWithRetry(url)).text();
}

// ---------------------------------------------------------------- files

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

export async function writeJsonAtomic(file, data, pretty = false) {
  const { rename } = await import("node:fs/promises");
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, pretty ? 2 : 0) + "\n");
  await rename(tmp, file);
}

async function loadCheckpoint(now = Date.now()) {
  const c = await readJson(CHECKPOINT_FILE, null);
  if (!c?.startedAt || now - Date.parse(c.startedAt) > CHECKPOINT_MAX_AGE_MS) return null;
  return c;
}
async function clearCheckpoint() {
  const { rm } = await import("node:fs/promises");
  await rm(CHECKPOINT_FILE, { force: true });
}

// ---------------------------------------------------------------- sources

const hashOf = (s) => createHash("sha1").update(s).digest("hex").slice(0, 8);
const pairOf = (e) => (Array.isArray(e) ? e : [e, "en"]);

// All sources of a full crawl, in run order. `window` is the Google News look-back.
export function buildSources(window) {
  const out = [];
  for (const [category, c] of Object.entries(CATEGORIES)) {
    for (const entry of c.queries) {
      const [q, lang] = pairOf(entry);
      out.push({
        id: `search:${category}:${lang}:${hashOf(q)}`, kind: "search", label: `${c.label} — ${q}`, lang, q,
        url: feedUrl(q, lang, window),
        run: async (url) => parseItems(await get(url)).map((i) => ({ ...i, category })),
      });
    }
  }
  for (const [market, m] of Object.entries(MARKETS)) {
    for (const entry of m.queries) {
      const [q, lang] = pairOf(entry);
      out.push({
        id: `search:market:${market}:${lang}:${hashOf(q)}`, kind: "search", label: `${market} projects — ${q}`, lang, market, q,
        url: feedUrl(q, lang, window),
        run: async (url) => parseItems(await get(url)).map((i) => ({ ...i, category: "projects", market })),
      });
    }
  }
  for (const sm of SITEMAPS) {
    out.push({
      id: `sitemap:${sm.label}`, kind: "feed", label: sm.label, url: sm.url,
      run: async (url) => {
        const items = parseSitemap(await get(url), { publisher: sm.name, origin: new URL(url).origin, maxAgeDays: sm.maxAgeDays });
        items.note = `${items.length} articles in the last ${sm.maxAgeDays ?? 7} days`;
        return items;
      },
    });
  }
  for (const f of FEEDS) {
    out.push({
      id: `feed:${f.name}`, kind: "feed", label: f.name, market: f.market, url: f.url,
      run: async (url) => parseItems(await get(url), f.name, new URL(url).origin).map((i) => ({ ...i, market: f.market })),
    });
  }
  out.push({ id: "tenders:TED", kind: "tenders", label: "TED (EU tenders)", market: "Europe", url: TED_URL, run: () => fetchTED() });
  out.push({ id: "tenders:CanadaBuys", kind: "tenders", label: "CanadaBuys", market: "Canada", url: CANADABUYS_URL, run: () => fetchCanadaBuys() });
  out.push({ id: "tenders:UK-FTS", kind: "tenders", label: "UK Find a Tender", market: "Europe", url: FTS_URL, run: () => fetchFTS() });
  out.push({ id: "tenders:WorldBank", kind: "tenders", label: "World Bank procurement", url: WB_URL, run: () => fetchWB() });
  out.push({ id: "tenders:SAM", kind: "tenders", label: "SAM.gov (US federal)", market: "USA", url: SAM_URL, run: () => fetchSAM() });
  return out;
}

// A source that answered with a block on PAUSE_AFTER runs in a row is skipped, and retried once a day.
export function isPaused(prev, now = Date.now()) {
  if (!prev || (prev.consecutiveFailures ?? 0) < PAUSE_AFTER || !BLOCKED.has(prev.httpStatus)) return false;
  return now - Date.parse(prev.lastAttempt ?? 0) < PAUSE_RETRY_MS;
}

// Runs one source and returns its report record (and items). Never throws.
async function runSource(src, prev, now) {
  const t0 = Date.now();
  const base = { id: src.id, kind: src.kind, label: src.label, market: src.market ?? null, lang: src.lang ?? null, url: src.url };
  try {
    const items = await src.run(src.url);
    return {
      items,
      record: {
        ...base, status: items.skipped ? "skipped" : items.length ? "ok" : "empty", items: items.length, ms: Date.now() - t0, note: items.note ?? null,
        httpStatus: 200, error: null, lastAttempt: new Date(now).toISOString(), lastOk: new Date(now).toISOString(),
        consecutiveFailures: 0, consecutiveEmpty: items.length ? 0 : (prev?.consecutiveEmpty ?? 0) + 1,
      },
    };
  } catch (err) {
    return {
      items: [],
      record: {
        ...base, status: "failed", items: 0, ms: Date.now() - t0, note: null,
        httpStatus: err.status ?? null, error: err.message, lastAttempt: new Date(now).toISOString(), lastOk: prev?.lastOk ?? null,
        consecutiveFailures: (prev?.consecutiveFailures ?? 0) + 1, consecutiveEmpty: prev?.consecutiveEmpty ?? 0,
      },
    };
  }
}

// ---------------------------------------------------------------- run

let stopping = false;
function onStop(signal) {
  if (stopping) process.exit(130);
  stopping = true;
  log("WARN", `${signal} received: finishing the current source, then saving the checkpoint (send again to quit at once)`);
}

async function updatePrices(prevById, records) {
  const stored = await readJson(PRICES_FILE, { metals: {} });
  const out = { generatedAt: new Date().toISOString(), source: "LME official prices via westmetall.com", metals: {} };
  let ok = 0;
  const year = new Date().getUTCFullYear();
  for (const [key, { field, label }] of Object.entries(METALS)) {
    let series = stored.metals?.[key]?.series ?? [];
    const src = {
      id: `price:${key}`, kind: "price", label: `LME ${label} (Westmetall)`, url: priceUrl(field),
      run: async (url) => {
        const rows = parsePriceTable(await get(url));
        // Backfill the previous year once, so the 1-year view is full.
        if (series.length < 200) {
          await jitter();
          rows.push(...parsePriceTable(await get(priceUrl(field, year - 1))));
        }
        return rows;
      },
    };
    const { items, record } = await runSource(src, prevById.get(src.id), Date.now());
    if (items.length) {
      series = mergeSeries(series, items);
      ok += 1;
      record.note = `latest ${series.at(-1)?.date}`;
    }
    records.push(record);
    log(record.status === "failed" ? "WARN" : "INFO", `[price ${key}] ${record.status}${record.error ? `: ${record.error}` : ` · ${items.length} rows, ${record.note ?? ""}`}`);
    out.metals[key] = { label, unit: "USD/t", stockUnit: "t", series };
    await jitter();
  }
  if (ok) await writeJsonAtomic(PRICES_FILE, out);
  return ok;
}

async function updateMacro(prevById, records) {
  const stored = await readJson(MACRO_FILE, { series: {} });
  const out = { generatedAt: new Date().toISOString(), source: "FRED, Federal Reserve Bank of St. Louis", indicators: [] };
  const from = new Date(Date.now() - 400 * 86_400_000).toISOString().slice(0, 10);
  let ok = 0;
  for (const def of MACRO_SERIES) {
    const prevRows = stored.indicators?.find((x) => x.key === def.key)?.series ?? [];
    // CPI needs 13 months of history for a year-on-year figure.
    const src = { id: `macro:${def.key}`, kind: "macro", label: `${def.label} (FRED ${def.fred})`, url: fredUrl(def.fred, def.yoy ? new Date(Date.now() - 800 * 86_400_000).toISOString().slice(0, 10) : from), run: async (url) => parseFredCsv(await get(url)) };
    const { items, record } = await runSource(src, prevById.get(src.id), Date.now());
    let series = prevRows;
    if (items.length) {
      const rows = (def.yoy ? toYoY(items) : items).filter((r) => r.date >= from);
      series = rows;
      ok += 1;
      record.note = `latest ${rows.at(-1)?.date}`;
    }
    records.push(record);
    log(record.status === "failed" ? "WARN" : "INFO", `[macro ${def.key}] ${record.status}${record.error ? `: ${record.error}` : ` · ${record.note ?? ""}`}`);
    const { threshold, fred, ...meta } = def;
    out.indicators.push({ ...meta, fred, source: `https://fred.stlouisfed.org/series/${fred}`, signal: macroSignal(def, series), series });
    await jitter();
  }
  if (ok) await writeJsonAtomic(MACRO_FILE, out);
  return ok;
}

// ================================================================ industry pulse (company results)
// Figures come from a hand-curated file refreshed each results season (data/pulse-baseline.json).
// Once a day the collector adds each company's latest results headlines, so the panel shows when
// new results are out before the figures are refreshed.

export const PULSE_BASELINE_FILE = join(here, "..", "data", "pulse-baseline.json");
export const PULSE_FILE = join(here, "..", "data", "pulse.json");
export const PULSE_EVERY_MS = 20 * 3_600_000; // once a day (the crawl runs every 3 hours)
const RESULTS_WORDS = '(results OR earnings OR profit OR revenue OR guidance OR outlook OR backlog OR "order book" OR orders)';
export const pulseQuery = (c) => `${c.q} ${RESULTS_WORDS}`;

const POS = /\b(?:record|surg(?:e|es|ed|ing)|soar(?:s|ed|ing)?|jump(?:s|ed)?|ris(?:e|es|ing)|rose|beat(?:s)?|tops?|upgrade[sd]?|strong(?:er)?|robust|boost(?:s|ed)?|doubles?|climb(?:s|ed)?|gains?|wins?|bags|secures?|expands?|raises?(?= .{0,25}(?:guidance|forecast|outlook|target)))\b/i;
const NEG = /\b(?:plung(?:e|es|ed)|slump(?:s|ed)?|fall(?:s|ing)?|fell|drop(?:s|ped)?|declin(?:e|es|ed|ing)|miss(?:es|ed)?|weak(?:er|ness)?|loss(?:es)?|strike|halt(?:s|ed)?|downgrade[sd]?|warns?|slowdown|disrupt\w*|curtail\w*|cuts?(?= .{0,25}(?:guidance|forecast|outlook|target|output|jobs))|lowers?(?= .{0,25}(?:guidance|forecast|outlook|target)))\b/i;
export function newsTone(title) {
  const s = (POS.test(title) ? 1 : 0) - (NEG.test(title) ? 1 : 0);
  return s > 0 ? "positive" : s < 0 ? "negative" : "neutral";
}
// Announcements of a results date or previews are not results.
const PREVIEW = /schedul|\bto (?:report|announce|release|publish)\b|will (?:report|announce|release|publish)|ahead of|preview|what to expect|expected to report|conference call|webcast|\bdate\b/i;
export const isResultsHeadline = (title) =>
  !PREVIEW.test(title) && /\b(?:results?|earnings|profit|revenue|q[1-4]|h[12]|quarter|nine months|9m|half[- ]year|guidance|outlook)\b/i.test(title);

// Headlines about share prices, ratings and meetings rather than the business.
export const PULSE_NOISE = /\bstock\b|share price|shares? (?:rise|fall|jump|slip|gain|drop)|market cap|\bchart\b|\bquote\b|rated (?:hold|buy|sell)|\brating\b|competitors|fair value|price target|target price|analysts?\b|dividend|seasonal returns|valuation|bull case|bear case|zacks|motley|should you|is it time|buy or sell|undervalued|overvalued|e-voting|\begm\b|\bagm\b|shareholders'? meeting|insider|short interest|options? (?:activity|traders)|etf\b|top \d+|\bpicks?\b|\bvs\.?\s|linebacker|football|basketball/i;

// The reporting period a results headline is about, as the last day of that quarter.
// fy: when the company's financial year ends (month) and whether "FY27" names the year it
// ends in (India, Siemens) or starts in (Japan).
const ORD = { first: 1, second: 2, third: 3, fourth: 4 };
const yr = (s) => (s ? (s.length === 2 ? 2000 + Number(s) : Number(s)) : null);
const monthEnd = (y, m) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
function quarterEnd(q, label, fy) {
  if (fy.end === 12) return monthEnd(label, q * 3);
  const endYear = fy.named === "start" ? label + 1 : label;
  let m = fy.end - (4 - q) * 3, y = endYear;
  if (m <= 0) { m += 12; y -= 1; }
  return monthEnd(y, m);
}
export function headlinePeriod(title, fy = { end: 12, named: "end" }, published = new Date().toISOString()) {
  let q = null, y = null, m;
  if ((m = title.match(/\bQ([1-4])(?:\s*|-)(?:(?:FY|fiscal)\s*-?\s*)?'?(20\d{2}|\d{2})?(?!\d)/i))) [q, y] = [Number(m[1]), yr(m[2])];
  else if ((m = title.match(/\b([1-4])Q\s*'?(20\d{2}|\d{2})?(?!\d)/))) [q, y] = [Number(m[1]), yr(m[2])];
  else if ((m = title.match(/\b(first|second|third|fourth)[- ]quarter\b(?:\s+(?:of\s+)?(?:(?:fiscal|FY)\s*)?(20\d{2}))?/i))) [q, y] = [ORD[m[1].toLowerCase()], yr(m[2])];
  else if ((m = title.match(/\b(?:H([12])|(first|second)[- ]half|half[- ]year(?:ly)?)\b\s*(?:(?:FY|fiscal)\s*)?'?(20\d{2}|\d{2})?(?!\d)/i))) [q, y] = [m[1] === "2" || /second/i.test(m[2] ?? "") ? 4 : 2, yr(m[3])];
  else if ((m = title.match(/\b(?:9M|nine[- ]months?)\b\s*(?:(?:FY|fiscal)\s*)?'?(20\d{2}|\d{2})?(?!\d)/i))) [q, y] = [3, yr(m[1])];
  else if ((m = title.match(/\b(?:full[- ]year|annual results?)\b\s*(?:(?:FY|fiscal)\s*)?'?(20\d{2}|\d{2})?(?!\d)/i))) [q, y] = [4, yr(m[1])];
  else if ((m = title.match(/\bFY\s*'?(20\d{2}|\d{2})(?!\d)/i))) [q, y] = [4, yr(m[1])];
  if (!q) return null;
  let end;
  if (y) end = quarterEnd(q, y, fy);
  else {
    // No year given: the most recent such period that had ended by the time of the headline.
    const pub = published.slice(0, 10), py = Number(pub.slice(0, 4));
    end = [py + 1, py, py - 1].map((l) => quarterEnd(q, l, fy)).find((e) => e <= pub) ?? null;
  }
  return end && { q, end };
}

export const PULSE_THEMES = {
  datacentres: /data ?cent(?:er|re)s?|hyperscal|\bai\b/i,
  grid: /\bgrid\b|transmission|substation|utilit|electrification/i,
  hvdc: /hvdc|subsea|submarine|offshore wind|interconnector/i,
  capacity: /new (?:plant|factory|line|mill|facility)|capacity|expan(?:d|ds|sion)|investment/i,
  metal: /\blme\b|alumin(?:i)?um price|copper price|metal price|premium/i,
  middleeast: /middle east|\bgulf\b|\biran\b|red sea|hormuz/i,
  tariffs: /tariff|section 232|anti-?dumping|\bdut(?:y|ies)\b|trade war/i,
  energycost: /energy cost|power price|gas price|electricity cost|coal/i,
  india: /\bindia/i,
  restarts: /restart|new smelter|smelter (?:expansion|project)|potline/i,
};
export const detectThemes = (text) => Object.keys(PULSE_THEMES).filter((k) => PULSE_THEMES[k].test(text));

// New results are out when a results headline names a period that ended after the baseline's.
export function hasNewResults(company, headlines) {
  return headlines.some((h) => h.period && h.period > company.periodEnd);
}

export function pulseHeadlines(company, items, now = Date.now()) {
  const re = new RegExp(company.match, "i");
  const seen = new Set();
  return items
    .filter((i) => i.title && re.test(i.title) && !isNoise(i.title) && !PULSE_NOISE.test(i.title) && now - Date.parse(i.published) < 45 * 86_400_000)
    .filter((i) => { const k = keyOf(i.title); if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => Date.parse(b.published) - Date.parse(a.published))
    .slice(0, 5)
    .map((i) => {
      const p = isResultsHeadline(i.title) ? headlinePeriod(i.title, company.fy, i.published) : null;
      return { title: i.title, url: i.url, publisher: i.publisher, published: i.published, tone: newsTone(i.title), themes: detectThemes(i.title), ...(p ? { period: p.end } : {}) };
    });
}

export function pulseSummary(companies) {
  const all = companies.flatMap((c) => c.headlines ?? []);
  const tone = { positive: 0, neutral: 0, negative: 0 };
  for (const h of all) tone[h.tone] += 1;
  const themes = {};
  for (const h of all) for (const t of h.themes) themes[t] = (themes[t] ?? 0) + 1;
  return { headlines: all.length, tone, themes, newResults: companies.filter((c) => c.newResults).map((c) => c.key) };
}

async function updatePulse(prevById, records, { force = false } = {}) {
  const baseline = await readJson(PULSE_BASELINE_FILE, null);
  if (!baseline?.companies?.length) return 0;
  const stored = await readJson(PULSE_FILE, null);
  if (!force && stored?.generatedAt && Date.now() - Date.parse(stored.generatedAt) < PULSE_EVERY_MS) {
    log("INFO", `[pulse] skipped: refreshed ${stored.generatedAt}, next after ${new Date(Date.parse(stored.generatedAt) + PULSE_EVERY_MS).toISOString()}`);
    return 0;
  }
  const prevBy = new Map((stored?.companies ?? []).map((c) => [c.key, c]));
  const out = [];
  let ok = 0;
  for (const c of baseline.companies) {
    const src = { id: `pulse:${c.key}`, kind: "pulse", label: `Results news: ${c.name}`, url: feedUrl(pulseQuery(c), "en", "30d"), run: async (url) => parseItems(await get(url)) };
    const { items, record } = await runSource(src, prevById.get(src.id), Date.now());
    let headlines = prevBy.get(c.key)?.headlines ?? [];
    if (record.status !== "failed") {
      headlines = pulseHeadlines(c, items);
      ok += 1;
      record.note = `${headlines.length} results headlines`;
    }
    records.push(record);
    log(record.status === "failed" ? "WARN" : "INFO", `[pulse ${c.key}] ${record.status}${record.error ? `: ${record.error}` : ` · ${record.note}`}`);
    out.push({ key: c.key, newResults: hasNewResults(c, headlines), headlines });
    await jitter();
  }
  if (ok) await writeJsonAtomic(PULSE_FILE, { generatedAt: new Date().toISOString(), baselineUpdated: baseline.updated, summary: pulseSummary(out), companies: out }, true);
  return ok;
}

async function updateNews(prevById, records, { resume }) {
  const existing = (await readJson(NEWS_FILE, {})).items ?? [];
  const now = Date.now();
  const checkpoint = (resume && (await loadCheckpoint(now))) || { startedAt: new Date(now).toISOString(), window: null, done: {} };
  // Look back further on the first runs so the feed starts full. A resumed run keeps its window.
  const window = checkpoint.window ?? (existing.length < 150 ? "30d" : "7d");
  checkpoint.window = window;
  const sources = buildSources(window);
  const resumed = Object.keys(checkpoint.done).length;
  log("INFO", `News: ${sources.length} sources, window ${window}${resumed ? `, resuming (${resumed} already done)` : ""}`);

  const fetched = [];
  let attempted = 0;
  for (const [i, src] of sources.entries()) {
    if (stopping) break;
    const done = checkpoint.done[src.id];
    if (done) {
      records.push({ ...done.record, resumed: true });
      fetched.push(...done.items);
      continue;
    }
    const prev = prevById.get(src.id);
    if (isPaused(prev, now)) {
      records.push({ ...prev, status: "paused", items: 0, ms: 0 });
      log("INFO", `[${src.id}] paused (blocked ${prev.consecutiveFailures}× with HTTP ${prev.httpStatus}); next try after ${new Date(Date.parse(prev.lastAttempt) + PAUSE_RETRY_MS).toISOString()}`);
      continue;
    }
    // Rare topics (a small competitor) can go a week without news: once a search has
    // come back empty three runs in a row, look back 30 days instead of the usual window.
    if (src.kind === "search" && (prev?.consecutiveEmpty ?? 0) >= 3 && window !== "30d") src.url = feedUrl(src.q, src.lang, "30d");
    const { items, record } = await runSource(src, prev, now);
    if (src.url.includes("when%3A30d") && window !== "30d") record.note = "30-day look-back (rare topic)";
    attempted += 1;
    records.push(record);
    fetched.push(...items);
    checkpoint.done[src.id] = { record, items };
    log(
      record.status === "failed" ? "WARN" : "INFO",
      `[${i + 1}/${sources.length}] ${src.label.slice(0, 90)} → ${record.status}${record.error ? `: ${record.error}` : ` (${record.items}${record.note ? `; ${record.note}` : ""})`}`,
    );
    if (attempted % 10 === 0) await writeJsonAtomic(CHECKPOINT_FILE, checkpoint);
    if (src.kind === "search") await jitter();
  }

  if (stopping) {
    await writeJsonAtomic(CHECKPOINT_FILE, checkpoint);
    log("WARN", `Stopped. Progress saved to ${CHECKPOINT_FILE}; run again with --resume to continue.`);
    return { ok: 0, stopped: true, window };
  }
  const ok = records.filter((r) => r.kind !== "price" && (r.status === "ok" || r.status === "empty")).length;
  if (ok) {
    const items = mergeNews(existing, fetched);
    await writeJsonAtomic(NEWS_FILE, {
      generatedAt: new Date().toISOString(),
      retentionDays: NEWS_RETENTION_DAYS,
      categories: Object.fromEntries(Object.entries(CATEGORIES).map(([k, v]) => [k, v.label])),
      markets: Object.keys(MARKETS),
      companies: COMPANIES.map(({ name, role }) => ({ name, role })),
      count: items.length,
      items,
    }, true);
    log("INFO", `Wrote ${items.length} news items`);
  }
  await clearCheckpoint();
  return { ok, stopped: false, window };
}

export function summarize(records) {
  const by = (s) => records.filter((r) => r.status === s).length;
  return {
    sources: records.length, ok: by("ok"), empty: by("empty"), failed: by("failed"), paused: by("paused"), skipped: by("skipped"),
    items: records.reduce((n, r) => n + (r.items ?? 0), 0),
  };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const resume = args.has("--resume");
  await openLog();
  // If the console is piped (e.g. `| tee`) and the reader dies on Ctrl+C, a write to the broken
  // pipe must not crash the run before it saves its checkpoint. The log file still gets every line.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
  process.on("SIGINT", () => onStop("SIGINT"));
  process.on("SIGTERM", () => onStop("SIGTERM"));

  const startedAt = new Date().toISOString();
  const prevReport = await readJson(RUN_REPORT_FILE, { sources: [] });
  const prevById = new Map([...(prevReport.prices ?? []), ...(prevReport.sources ?? [])].map((r) => [r.id, r]));
  const priceRecords = [];
  const newsRecords = [];

  const prices = args.has("--news-only") ? 0 : await updatePrices(prevById, priceRecords);
  if (!args.has("--news-only")) await updateMacro(prevById, priceRecords);
  if (!args.has("--news-only")) await updatePulse(prevById, priceRecords, { force: args.has("--pulse") });
  const news = args.has("--prices-only") || stopping ? { ok: 0, stopped: stopping } : await updateNews(prevById, newsRecords, { resume });
  if (news.stopped) process.exit(130);

  const report = {
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - Date.parse(startedAt),
    window: news.window ?? null,
    summary: summarize([...priceRecords, ...newsRecords]),
    prices: priceRecords,
    sources: newsRecords,
  };
  if (!args.has("--prices-only") && !args.has("--news-only")) await writeJsonAtomic(RUN_REPORT_FILE, report, true);
  const s = report.summary;
  log("INFO", `Done in ${Math.round(report.durationMs / 1000)}s: ${s.ok} ok, ${s.empty} empty, ${s.failed} failed, ${s.paused} paused · ${s.items} items fetched`);
  for (const r of newsRecords.filter((x) => x.status === "failed")) log("WARN", `failed: ${r.label} — ${r.error} — ${r.url}`);

  logStream?.end();
  if (!prices && !news.ok) {
    log("ERROR", "Every source failed; data files left unchanged.");
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
