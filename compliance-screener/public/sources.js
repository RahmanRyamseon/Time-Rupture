/* ============================================================
   Live free data sources
   ------------------------------------------------------------
   Sanctions -> every source list in the OpenSanctions consolidated
                sanctions collection, discovered from its public
                catalog, plus debarment / wanted watchlists.
                Names are matched by /api/screen, which runs THIS file
                against an index rebuilt twice a day. If that is down,
                the browser downloads the lists and matches here:
                direct from the CDN, else via the /lists/* rewrite.
   PEP       -> national PEP registers (same way) + live
                Wikidata office-holder and relationship checks +
                Wikipedia + news.
   Adverse   -> /api/news (our Netlify Function; Google News RSS,
                then GDELT). Names never go to third-party relays.
   ============================================================ */
(function () {
  "use strict";

  // Keeps every script (Arabic, Cyrillic, CJK...). Stripping to a-z used to turn
  // a non-Latin name into "" and silently report it as clear.
  function norm(s) {
    return (s || "").toString().toLowerCase()
      .normalize("NFKD").replace(/[\u0300-\u036f\u064b-\u065f\u0670\u0640]/g, "")
      .replace(/\u0649/g, "\u064a").replace(/\u0629/g, "\u0647")          // Arabic: alef maqsura -> ya, ta marbuta -> ha
      .replace(/\b(ltd|llc|inc|co|corp|corporation|company|limited|plc|gmbh|sa|ag|jsc|oao|fze|dmcc|pjsc|the|and)\b/g, "")
      .replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim();
  }
  function withTimeout(p, ms) {
    var t, late = new Promise(function (_, r) { t = setTimeout(function () { r(new Error("timeout")); }, ms); });
    return Promise.race([p, late]).finally(function () { clearTimeout(t); });
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  // fetch JSON with retry + backoff (resilient to rate-limited bursts)
  async function fetchJson(url, ms, tries) {
    var attempts = tries || 3, lastErr;
    for (var i = 0; i < attempts; i++) {
      try {
        var r = await withTimeout(fetch(url, { headers: { "Accept": "application/json" } }), ms || 9000);
        if (r.status === 429 || r.status >= 500) throw new Error("HTTP " + r.status);
        return await r.json();
      } catch (e) { lastErr = e; if (i < attempts - 1) await sleep(400 * (i + 1) + Math.random() * 300); }
    }
    throw lastErr || new Error("fetch-failed");
  }

  /* ---------- fuzzy matching helpers ----------
     Layered matcher (defensible against the "exact string match" critique):
       1. Levenshtein edit distance      -> typos / OCR noise
       2. Transliteration folding         -> Mohammed / Muhammad / Mohamad, w/v, ph/f
       3. Soundex phonetic codes          -> Rahman / Rehman, Smith / Smyth
     Token-level, order-independent, with a coverage rule that suppresses
     single-common-first-name false positives.
  */
  var levRow = new Uint16Array(256);
  function lev(a, b) {
    var m = a.length, n = b.length; if (!m) return n; if (!n) return m;
    if (n >= levRow.length) levRow = new Uint16Array(n * 2);
    var row = levRow, i, j;                          // one reused row instead of two new arrays per call
    for (j = 0; j <= n; j++) row[j] = j;
    for (i = 1; i <= m; i++) {
      var ch = a.charCodeAt(i - 1), diag = row[0], left = i;
      row[0] = i;
      for (j = 1; j <= n; j++) {
        var up = row[j], best = ch === b.charCodeAt(j - 1) ? diag : diag + 1;
        if (up + 1 < best) best = up + 1;
        if (left + 1 < best) best = left + 1;
        diag = up; row[j] = left = best;
      }
    }
    return row[n];
  }
  function sim(a, b) { var mx = Math.max(a.length, b.length); return mx ? 1 - lev(a, b) / mx : 0; }

  // Transliteration / orthographic fold — collapses common spelling variants of
  // the same underlying name across romanisation systems.
  function translit(t) {
    if (!t) return "";
    return t
      .replace(/sch/g, "sh").replace(/tsch/g, "ch")
      .replace(/ph/g, "f").replace(/gh/g, "g").replace(/kh/g, "k")
      .replace(/ck/g, "k").replace(/c(?=[eiy])/g, "s").replace(/c/g, "k")
      .replace(/q/g, "k").replace(/x/g, "ks").replace(/z/g, "s")
      .replace(/w/g, "v").replace(/y/g, "i").replace(/j/g, "i")
      .replace(/(.)\1+/g, "$1")          // collapse doubled letters
      .replace(/(?:ee|ea|ie|ei)/g, "i").replace(/(?:oo|ou)/g, "u")
      .replace(/h/g, "")                 // silent/aspirated h is unreliable
      .replace(/[aeiou]+/g, "a")         // fold vowel runs (Mohammed≈Muhammad)
      .replace(/[^a-z]/g, "");
  }

  // Classic Soundex — phonetic key, 1 letter + 3 digits.
  var SDX = { B: 1, F: 1, P: 1, V: 1, C: 2, G: 2, J: 2, K: 2, Q: 2, S: 2, X: 2, Z: 2, D: 3, T: 3, L: 4, M: 5, N: 5, R: 6 };
  function soundex(t) {
    t = (t || "").toUpperCase().replace(/[^A-Z]/g, ""); if (!t) return "";
    var out = t[0], prev = SDX[t[0]] || 0;
    for (var i = 1; i < t.length && out.length < 4; i++) {
      var c = SDX[t[i]] || 0;
      if (c && c !== prev) out += c;
      if (t[i] !== "H" && t[i] !== "W") prev = c;
    }
    return (out + "000").slice(0, 4);
  }

  // token -> {l: literal, t: transliterated, s: soundex}
  var tokCache = new Map();
  function tok(t) { var v = tokCache.get(t); if (!v) { v = { l: t, t: translit(t), s: soundex(t) }; tokCache.set(t, v); } return v; }
  // length-ratio of two strings (1 = same length, ->0 = very different lengths)
  function lenRatio(a, b) { var x = a.length, y = b.length; return Math.min(x, y) / Math.max(x, y || 1); }
  function pairScore(a, b) {            // a,b are tok() objects
    if (a.l === b.l) return 1;
    // every route to the 0.8 a word needs asks for lengths within this ratio
    if (lenRatio(a.l, b.l) < 0.6) return 0;
    var litt = sim(a.l, b.l);
    if (litt >= 0.84) return Math.max(litt, 0.9);   // literal near-match: typos / OCR noise
    var lenOk = lenRatio(a.l, b.l) >= 0.6;          // comparable length (not one inside another)
    // PRIMARY linguistic signal — the transliteration fold. Equality of the fold for
    // two comparable, partly-overlapping tokens is strong evidence of ONE name spelt
    // two ways across romanisation systems: Mohammed/Muhammad, Rahman/Rehman, Yusuf/
    // Yousef, w↔v, ph↔f. This is word/spelling driven, not ear driven.
    if (lenOk && a.t && a.t === b.t && litt >= 0.5) return Math.max(litt, 0.9);
    // BACKSTOP ONLY — Soundex. It is a lossy phonetic code with poor precision:
    // unrelated words share a code ("crisil" and the alias "chrisla" are both C624,
    // yet only ~0.57 of their letters line up). So Soundex may only CONFIRM a pair
    // that is already a near-spelling (high literal overlap) — it must never turn a
    // mere sound-alike into a match on its own. Hence the strict literal floor.
    if (lenOk && a.s && a.s === b.s && a.l[0] === b.l[0] && litt >= 0.74) return Math.max(litt, 0.86);
    // weakest: transliterated edit distance, gated so a skeleton collision of
    // unrelated words can never reach the token threshold.
    var trt = a.t && b.t ? sim(a.t, b.t) : 0;
    var corroborated = lenOk && litt >= 0.5;
    return Math.max(litt, corroborated ? trt * 0.85 : trt * 0.45);
  }

  // Order-independent name score + the dominant match technique used.
  // One query meets thousands of candidates that share most of their words, so
  // its split words and each word-to-word score are worked out once.
  var memoQ = null, memoT = [], memoP = [];
  function nameScoreEx(q, cand) {
    if (q === cand) return { score: 1, type: "exact" };
    if (q !== memoQ) {
      memoQ = q; memoT = q.split(" ").filter(function (t) { return t.length > 1; }).map(tok);
      memoP = memoT.map(function () { return new Map(); });
    }
    var qt = memoT;
    var ct = cand.split(" ").filter(function (t) { return t.length > 1; }).map(tok);
    if (!qt.length || !ct.length) { var s0 = sim(q, cand); return { score: s0, type: "fuzzy" }; }
    var used = [], matched = 0, mc = 0, viaPhon = 0, viaLit = 0;
    for (var i = 0; i < qt.length; i++) {
      var bestJ = -1, bestS = 0;
      for (var j = 0; j < ct.length; j++) {
        if (used[j]) continue;
        var s = memoP[i].get(ct[j].l);
        if (s === undefined) { s = pairScore(qt[i], ct[j]); memoP[i].set(ct[j].l, s); }
        if (s > bestS) { bestS = s; bestJ = j; }
      }
      if (bestS >= 0.8 && bestJ > -1) {
        used[bestJ] = 1; matched += bestS; mc++;
        if (qt[i].l === ct[bestJ].l || sim(qt[i].l, ct[bestJ].l) >= 0.84) viaLit++; else viaPhon++;
      }
    }
    var coverage = matched / qt.length;
    if (qt.length >= 2 && matched < 1.6) coverage *= 0.6;
    // GENERIC-WORD GUARD. A single shared token between the query and a much longer
    // name — the word "Global" inside "Global Sea Line", "Crisil" near one alias of a
    // 3-word person — is a weak, ambiguous overlap, not an identity match. One word in
    // common with a name carrying two-plus other distinct words can't reach the band.
    if (mc <= 1 && (ct.length - mc) >= 2) coverage *= 0.5;
    // One word against a longer name, alike only by sound: "Siemens" is not "Alan Simmons".
    if (qt.length === 1 && ct.length > 1 && viaLit === 0) coverage *= 0.9;
    // Defence-in-depth: a match carried ENTIRELY by phonetic/fuzzy tokens (no
    // single literally-anchored token) against a candidate far longer than the
    // query is the signature of a skeleton-collision false positive. Require a
    // literal anchor in that situation by damping the score below the review floor.
    if (viaLit === 0 && viaPhon > 0 && ct.length >= qt.length + 2) coverage *= 0.7;
    // Whole-string similarity can reach the 0.84 review floor only when the lengths
    // are within 7% of each other; otherwise skip that costly comparison.
    var score = lenRatio(q, cand) < 0.93 ? coverage : Math.max(coverage, sim(q, cand) * 0.9);
    var type = score >= 0.995 ? "exact" : (viaPhon > viaLit ? "phonetic" : (viaPhon ? "phonetic/fuzzy" : "fuzzy"));
    return { score: score, type: type };
  }
  function nameScore(q, cand) { return nameScoreEx(q, cand).score; }

  /* ============================================================
     Sanctions: MULTI-LIST screening via OpenSanctions bulk data
     ------------------------------------------------------------
     Each official list is fetched as its own free, keyless,
     CORS-enabled, daily-updated `targets.simple.csv` from the
     OpenSanctions data CDN (data.opensanctions.org). Every entity
     keeps the provenance of which list(s) it appears on, so an
     analyst sees exactly which authority designated a match.

     Coverage = UN + EU + UK (OFSI/FCDO) + UAE + US (OFAC/BIS) +
     Canada + Australia + Switzerland + France. The list set below
     is data-driven — add a {code,label,authority,jurisdiction} row
     to screen against another jurisdiction (any OpenSanctions
     source dataset code works). Loading is resilient: a list that
     fails to download is skipped and reported, never blocking the
     rest. A legacy US trade.gov feed is the last-resort fallback.
     ============================================================ */
  var OS_BASE = "https://data.opensanctions.org/datasets/latest/";
  var CSL_URL = "https://data.trade.gov/downloadable_consolidated_screening_list/v1/consolidated.json"; // legacy fallback only

  // The official lists screened, grouped by region. Every code below is a real,
  // free OpenSanctions source dataset (verified against the Consolidated
  // Sanctions collection). Loading is resilient: any list that fails to download
  // is skipped and reported, never blocking the rest.
  var SANCTION_LISTS = [
    // ---- International ----
    { code: "un_sc_sanctions",            label: "UN Security Council Consolidated",            authority: "UN Security Council",            jurisdiction: "United Nations" },
    { code: "un_1718_vessels",            label: "UN 1718 (DPRK) Designated Vessels",           authority: "UN Security Council",            jurisdiction: "United Nations" },
    // ---- European Union ----
    { code: "eu_fsf",                     label: "EU Financial Sanctions Files (FSF)",          authority: "European Union — EEAS",          jurisdiction: "European Union" },
    { code: "eu_travel_bans",             label: "EU Consolidated Travel Bans",                 authority: "European Union — Council",       jurisdiction: "European Union" },
    { code: "eu_journal_sanctions",       label: "EU Official Journal Sanctioned Entities",     authority: "European Union — Council",       jurisdiction: "European Union" },
    { code: "eu_sanctions_map",           label: "EU Sanctions Map",                            authority: "European Union",                 jurisdiction: "European Union" },
    // ---- United Kingdom ----
    { code: "gb_fcdo_sanctions",          label: "UK Sanctions List (OFSI / FCDO)",             authority: "HM Treasury (OFSI) / FCDO",      jurisdiction: "United Kingdom" },
    { code: "gb_hmt_invbans",             label: "UK HMT/OFSI Investment Bans",                 authority: "HM Treasury (OFSI)",             jurisdiction: "United Kingdom" },
    // ---- United States (multiple agencies) ----
    { code: "us_ofac_sdn",                label: "US OFAC — Specially Designated Nationals (SDN)", authority: "US Treasury — OFAC",          jurisdiction: "United States" },
    { code: "us_ofac_cons",               label: "US OFAC — Non-SDN Consolidated",              authority: "US Treasury — OFAC",             jurisdiction: "United States" },
    { code: "us_bis_denied",              label: "US BIS — Denied Persons",                     authority: "US Commerce — BIS",              jurisdiction: "United States" },
    { code: "us_state_terrorist_orgs",    label: "US State Dept — Foreign Terrorist Orgs",      authority: "US State Department",            jurisdiction: "United States" },
    { code: "us_dhs_uflpa",               label: "US UFLPA Entity List",                        authority: "US DHS",                         jurisdiction: "United States" },
    { code: "us_dod_chinese_milcorps",    label: "US DoD — Chinese Military Companies",         authority: "US Department of Defense",       jurisdiction: "United States" },
    { code: "us_cuba_sanctions",          label: "US State Dept — Cuba Restrictions",           authority: "US State Department",            jurisdiction: "United States" },
    { code: "us_ddtc_debarred",           label: "US DDTC — AECA Debarments",                   authority: "US State — DDTC",                jurisdiction: "United States" },
    { code: "us_bis_mieu",                label: "US BIS — Military-Intelligence End Users",    authority: "US Commerce — BIS",              jurisdiction: "United States" },
    { code: "us_special_leg",             label: "US — Special Legislative Sanctions",          authority: "US Congress / State Department", jurisdiction: "United States" },
    { code: "us_trade_csl",               label: "US Consolidated Screening List (CSL)",        authority: "US International Trade Administration", jurisdiction: "United States" },
    { code: "us_fincen_special_measures", label: "US FinCEN — Section 311 Special Measures",    authority: "US Treasury — FinCEN",           jurisdiction: "United States" },
    // ---- Canada ----
    { code: "ca_dfatd_sema_sanctions",    label: "Canada — SEMA Consolidated",                  authority: "Global Affairs Canada",          jurisdiction: "Canada" },
    { code: "ca_listed_terrorists",       label: "Canada — Listed Terrorist Entities",          authority: "Public Safety Canada",           jurisdiction: "Canada" },
    // ---- Australia / New Zealand ----
    { code: "au_dfat_sanctions",          label: "Australia — DFAT Consolidated",               authority: "Australia DFAT",                 jurisdiction: "Australia" },
    { code: "nz_russia_sanctions",        label: "New Zealand — Russia Sanctions",              authority: "New Zealand MFAT",               jurisdiction: "New Zealand" },
    { code: "nz_designated_terrorists",   label: "New Zealand — Designated Terrorist Entities", authority: "New Zealand Police",             jurisdiction: "New Zealand" },
    // ---- Switzerland / France / Belgium ----
    { code: "ch_seco_sanctions",          label: "Switzerland — SECO Sanctions/Embargoes",      authority: "Swiss SECO",                     jurisdiction: "Switzerland" },
    { code: "fr_tresor_gels_avoir",       label: "France — National Asset Freezes",             authority: "Direction générale du Trésor",   jurisdiction: "France" },
    { code: "be_fod_sanctions",           label: "Belgium — Financial Sanctions",               authority: "Belgium FPS Finance",            jurisdiction: "Belgium" },
    { code: "ch_fiaa_freezes",            label: "Switzerland — FIAA Asset Freezes",            authority: "Swiss Federal Council",          jurisdiction: "Switzerland" },
    // ---- Other Europe ----
    { code: "bg_mft_national",            label: "Bulgaria — Terrorism Financing List",         authority: "Bulgaria DANS",                  jurisdiction: "Bulgaria" },
    { code: "nl_terrorism_list",          label: "Netherlands — National Terrorism Sanctions",  authority: "Netherlands Ministry of Foreign Affairs", jurisdiction: "Netherlands" },
    { code: "pl_mswia_sanctions",         label: "Poland — MSWiA Sanctions List",               authority: "Poland Ministry of Interior",    jurisdiction: "Poland" },
    { code: "cz_national_sanctions",      label: "Czechia — National Sanctions List",           authority: "Czech Ministry of Foreign Affairs", jurisdiction: "Czechia" },
    { code: "ee_international_sanctions", label: "Estonia — International Sanctions",           authority: "Estonia FIU",                    jurisdiction: "Estonia" },
    { code: "lt_fiu_freezes",             label: "Lithuania — FIU Asset Freezes",               authority: "Lithuania FIU",                  jurisdiction: "Lithuania" },
    { code: "mc_fund_freezes",            label: "Monaco — National Fund Freezes",              authority: "Monaco Department of Budget & Treasury", jurisdiction: "Monaco" },
    // ---- Ukraine ----
    { code: "ua_nsdc_sanctions",          label: "Ukraine — NSDC State Register of Sanctions",  authority: "Ukraine NSDC",                   jurisdiction: "Ukraine" },
    { code: "ua_sfms_blacklist",          label: "Ukraine — SFMS Blacklist",                    authority: "Ukraine SFMS",                   jurisdiction: "Ukraine" },
    // ---- Middle East / Gulf ----
    { code: "ae_local_terrorists",        label: "UAE Local Terrorist List",                    authority: "UAE Cabinet",                    jurisdiction: "United Arab Emirates" },
    { code: "qa_nctc_sanctions",          label: "Qatar — Unified Sanctions List",              authority: "Qatar NCTC",                     jurisdiction: "Qatar" },
    { code: "il_mod_terrorists",          label: "Israel — Terrorist Organizations",            authority: "Israel Ministry of Defense",     jurisdiction: "Israel" },
    { code: "tr_fcib",                    label: "Türkiye — MASAK Asset Freezes",               authority: "Türkiye MASAK",                  jurisdiction: "Türkiye" },
    // ---- Asia ----
    { code: "jp_mof_sanctions",           label: "Japan — Economic Sanctions (MOF)",            authority: "Japan Ministry of Finance",      jurisdiction: "Japan" },
    { code: "sg_terrorists",              label: "Singapore — Targeted Financial Sanctions",    authority: "Monetary Authority of Singapore",jurisdiction: "Singapore" },
    { code: "in_mha_banned",              label: "India — MHA Banned Organizations",            authority: "India Ministry of Home Affairs", jurisdiction: "India" },
    { code: "pk_proscribed_persons",      label: "Pakistan — NACTA Proscribed Persons",         authority: "Pakistan NACTA",                 jurisdiction: "Pakistan" },
    { code: "my_moha_sanctions",          label: "Malaysia — MOHA Sanctions List",              authority: "Malaysia Home Affairs",          jurisdiction: "Malaysia" },
    { code: "id_dttot",                   label: "Indonesia — Suspected Terrorists (DTTOT)",    authority: "Indonesia PPATK",                jurisdiction: "Indonesia" },
    { code: "th_designated_person",       label: "Thailand — Designated Persons List",          authority: "Thailand AMLO",                  jurisdiction: "Thailand" },
    { code: "ph_amlc_sanctions",          label: "Philippines — AMLC Sanctions",                authority: "Philippines AMLC",               jurisdiction: "Philippines" },
    { code: "tw_moj_sanctions",           label: "Taiwan — MOJ Sanctions List",                 authority: "Taiwan Ministry of Justice",     jurisdiction: "Taiwan" },
    { code: "cn_sanctions",               label: "China — Countermeasures & Unreliable Entities", authority: "China MFA / MOFCOM",           jurisdiction: "China" },
    { code: "ar_repet",                   label: "Argentina — RePET Terrorism Register",        authority: "Argentina RePET",                jurisdiction: "Argentina" },
    { code: "tw_shtc",                    label: "Taiwan — Strategic High-Tech Commodities Entities", authority: "Taiwan Board of Foreign Trade", jurisdiction: "Taiwan" },
    { code: "az_fiu_sanctions",           label: "Azerbaijan — FIU Domestic List",              authority: "Azerbaijan FMS",                 jurisdiction: "Azerbaijan" },
    { code: "ng_nigsac_sanctions",        label: "Nigeria — NIGSAC Sanctions List",             authority: "Nigeria Sanctions Committee",    jurisdiction: "Nigeria" },
    // ---- Africa / Central Asia / Iran ----
    { code: "za_fic_sanctions",           label: "South Africa — Targeted Financial Sanctions", authority: "South Africa FIC",               jurisdiction: "South Africa" },
    { code: "kg_fiu_national",            label: "Kyrgyzstan — National List",                  authority: "Kyrgyzstan FIU",                 jurisdiction: "Kyrgyzstan" },
    { code: "ir_sanctions",               label: "Iran — Sanctions List",                       authority: "Iran",                           jurisdiction: "Iran" }
  ];

  /* ============================================================
     V2: dynamic list discovery from the OpenSanctions catalog
     ------------------------------------------------------------
     Instead of a fixed set, v2 reads the public data catalog and
     loads EVERY source list in the "Consolidated Sanctions"
     collection (90+ official lists), plus curated multilateral
     debarment / wanted watchlists when present. New lists that
     OpenSanctions adds are picked up automatically. The curated
     SANCTION_LISTS above remains the offline fallback and the
     source of nicer labels for lists it knows.
     ============================================================ */
  var CATALOG_URL = "https://data.opensanctions.org/datasets/latest/index.json";
  // Extra open watchlists beyond formal sanctions — only loaded when they
  // actually exist in the catalog (wrong/retired codes are skipped silently).
  var EXTRA_WATCHLISTS = ["worldbank_debarred", "adb_sanctions", "iadb_sanctions", "afdb_sanctions",
    "ebrd_ineligible", "eu_edes", "no_nbim_exclusions", "in_nse_debarred", "gb_coh_disqualified",
    "interpol_red_notices", "eu_europol_wanted", "us_fbi_most_wanted", "gb_nca_most_wanted", "tr_wanted", "in_nia_wanted",
    "us_bis_export", "ua_war_sanctions"];
  // Retired by OpenSanctions (changelog #38, #47, #48, #56): frozen data, so never
  // loaded even if a file is still being served.
  var RETIRED_LISTS = ["gb_hmt_sanctions", "bg_omnio_poi", "ps_local_freezing", "wd_oligarchs"];
  // Counter-sanctions: measures by a state against foreign officials and firms.
  // A hit is worth knowing, but is not a Western/UN/Gulf designation.
  var COUNTER_LISTS = ["cn_sanctions", "ir_sanctions", "ru_mfa_sanctions"];
  // Debarment / exclusion / wanted lists. Large, full of common names, and not
  // sanctions: a hit there asks for review rather than confirming a sanction.
// The last three sit in OpenSanctions' sanctions collection but are trading
  // suspensions, research-risk names and forced-labour goods orders.
  var WATCH_LISTS = EXTRA_WATCHLISTS.concat(["eu_esma_saris", "ca_named_research_orgs", "us_cbp_forced_labor"]);
  function tierOf(code) {
    if (COUNTER_LISTS.indexOf(code) > -1) return "counter";
    if (WATCH_LISTS.indexOf(code) > -1) return "watch";
    return "sanctions";
  }
  // If any of these is missing, a "no match" cannot be called clear.
  var CORE_LISTS = ["un_sc_sanctions", "us_ofac_sdn", "eu_fsf", "gb_fcdo_sanctions"];
  var MAX_LIST_TARGETS = 160000;          // skip securities-scale datasets
  var MAX_CSV_BYTES = 30 * 1024 * 1024;   // skip files that would stall a browser

  function dsCount(d) {
    if (!d) return 0;
    if (typeof d.entity_count === "number") return d.entity_count;
    if (d.targets && typeof d.targets.total === "number") return d.targets.total;
    if (d.things && typeof d.things.total === "number") return d.things.total;
    return 0;
  }
  function dsCsvSize(d) {
    var res = (d && d.resources) || [];
    for (var i = 0; i < res.length; i++) {
      var nm = (res[i].name || res[i].path || res[i].url || "");
      if (/targets\.simple\.csv/.test(nm)) return res[i].size || 0;
    }
    return 0;
  }
  var curatedByCode = {};
  SANCTION_LISTS.forEach(function (l) { curatedByCode[l.code] = l; });

  // What kind of list it is, for grouping and filtering. Collections come from the catalog.
  var GROUP_ORDER = ["wanted", "debarment", "maritime", "regulatory", "enforcement", "crime", "special_interest"];
  function groupOf(code, byName) {
    if (COUNTER_LISTS.indexOf(code) > -1) return "counter";
    if (tierOf(code) === "sanctions" && members(byName, "sanctions").indexOf(code) > -1) return "sanctions";
    for (var i = 0; i < GROUP_ORDER.length; i++) if (members(byName, GROUP_ORDER[i]).indexOf(code) > -1) return GROUP_ORDER[i] === "enforcement" ? "regulatory" : GROUP_ORDER[i];
    return tierOf(code) === "sanctions" ? "sanctions" : "special_interest";
  }
  function members(byName, name) { var c = byName[name]; return (c && (c.datasets || c.scopes || c.children)) || []; }
  // Every other risk list in the catalog: wanted, debarment, regulators, maritime...
  // Left out: US state health exclusions (the federal HHS list carries them) and lists of
  // crypto wallets, which hold no names.
  var WATCH_SKIP = /^us_[a-z]{2}_med_exclusions$|^ransomwhere$|_crypto$/;
  function discoverWatch(byName) {
    var seen = {}, out = [];
    members(byName, "sanctions").concat(members(byName, "peps"), EXTRA_WATCHLISTS, RETIRED_LISTS).forEach(function (n) { seen[n] = 1; });
    GROUP_ORDER.forEach(function (g) {
      members(byName, g).forEach(function (n) {
        var d = byName[n];
        if (seen[n] || !d || d.type === "collection" || WATCH_SKIP.test(n) || !d.target_count || !dsCsvSize(d) || dsCsvSize(d) > MAX_CSV_BYTES) return;
        seen[n] = 1; out.push(defFromCatalog(n, d, byName));
      });
    });
    return out;
  }
  async function buildWatch() {
    var cat = await fetchCatalog(); if (!cat) throw new Error("The list catalog did not load");
    var lists = discoverWatch(catalogByName(cat)), res = await loadAllLists(lists, watchIndex);
    var ok = res.filter(function (r) { return r.loaded; });
    wMeta = { loaded: ok.length > 0, count: watchIndex.rows.length, designations: ok.reduce(function (n, r) { return n + r.count; }, 0),
      lists: ok.map(function (r) { return { code: r.code, label: r.label, authority: r.authority, jurisdiction: r.jurisdiction, group: r.group, count: r.count, asOf: r.asOf }; }).sort(function (a, b) { return b.count - a.count; }),
      failed: res.filter(function (r) { return !r.loaded; }).map(function (r) { return r.label; }), retrievedAt: Date.now() };
    return wMeta;
  }

  var catalogCache = null;
  async function fetchCatalog() {
    if (catalogCache) return catalogCache;
    var got = await fetchText(CATALOG_URL, 45000);
    if (!got || !got.text) return null;
    try { var j = JSON.parse(got.text); if (j && j.datasets && j.datasets.length) { catalogCache = j; return j; } } catch (e) {}
    return null;
  }
  function catalogByName(cat) { var m = {}; (cat.datasets || []).forEach(function (d) { if (d && d.name) m[d.name] = d; }); return m; }
  function defFromCatalog(name, d, byName) {
    var cur = curatedByCode[name];
    return {
      code: name, group: groupOf(name, byName || {}),
      updatedAt: d ? Date.parse(d.updated_at || d.last_export || "") || null : null,
      lastChange: d ? Date.parse(d.last_change || "") || null : null,
      label: (cur && cur.label) || (d && d.title) || name,
      authority: (cur && cur.authority) || (d && d.publisher && d.publisher.name) || "",
      jurisdiction: (cur && cur.jurisdiction) || (d && d.publisher && (d.publisher.country_label || d.publisher.country)) || ""
    };
  }
  async function discoverLists() {
    try {
      var cat = await fetchCatalog();
      if (!cat) return null;
      var byName = catalogByName(cat);
      var col = byName["sanctions"];
      var members = (col && (col.datasets || col.scopes || col.children)) || [];
      var names = [], seenN = {};
      members.forEach(function (n) { if (n && !seenN[n]) { seenN[n] = 1; names.push(n); } });
      EXTRA_WATCHLISTS.forEach(function (n) { if (byName[n] && !seenN[n]) { seenN[n] = 1; names.push(n); } });
      var out = [];
      names.forEach(function (n) {
        var d = byName[n];
        if (!d) return;
        if (d.type === "collection" || RETIRED_LISTS.indexOf(n) > -1) return;
        if (d.target_count === 0 && CORE_LISTS.indexOf(n) < 0) return;   // no names in it (e.g. UK investment bans: securities only)
        if (/_isin|securit|crypto/.test(n)) return;                 // securities/crypto IDs, not names
        if (dsCount(d) > MAX_LIST_TARGETS) return;
        if (dsCsvSize(d) > MAX_CSV_BYTES) return;
        out.push(defFromCatalog(n, d, byName));
      });
      return out.length >= 25 ? out : null;   // sanity floor before trusting discovery
    } catch (e) { return null; }
  }
  var PARALLEL = typeof document === "undefined" ? 3 : 6;   // the server build has little memory
  // bounded-concurrency loader — 100+ lists must not all fire at once
  async function loadAllLists(lists, into) {
    var results = new Array(lists.length), next = 0;
    progAdd(lists.length);
    async function worker() {
      while (next < lists.length) {
        var i = next++;
        try { results[i] = await loadList(lists[i], into); if (!results[i].loaded) { await sleep(1500); results[i] = await loadList(lists[i], into); } }
        catch (e) { results[i] = { code: lists[i].code, label: lists[i].label, authority: lists[i].authority, jurisdiction: lists[i].jurisdiction, loaded: false, count: 0, asOf: null }; }
        progTick();
      }
    }
    var pool = []; for (var w = 0; w < PARALLEL; w++) pool.push(worker());
    await Promise.all(pool);
    return results;
  }

  /* ---------- one index per kind: sanctions, watch (other risk lists), pep ----------
     Rows are names and aliases, deduped by normalized name. `eid`, `dob` and `country`
     hold every distinct value seen for that name, joined by ";". `undated` marks a name
     that at least one record carries without a birth date. */
  var SERVER = typeof document === "undefined";
  // Postings per word. A capped word loses candidates, so the server keeps far more.
  var TOKEN_CAP = SERVER ? 8000 : 1200, PHON_CAP = SERVER ? 4000 : 1000;
  function makeIndex() {
    var rows = [], exact = new Map(), token = new Map(), phon = new Map();
    return { rows: rows, exact: exact, token: token, phon: phon,
      norm: function (i) { return rows[i].n; }, get: function (i) { return rows[i]; },
      // positions of names containing `word`; `start` = only where a word begins with it
      scan: function (word, start, max) {
        var out = [];
        for (var i = 0; i < rows.length && out.length < max; i++) {
          var n = rows[i].n, at = n.indexOf(word);
          while (start && at > 0 && n[at - 1] !== " ") at = n.indexOf(word, at + 1);
          if (at > -1) out.push(i);
        }
        return out;
      },
      scanIds: function (id, max) {
        var out = [];
        for (var i = 0; i < rows.length && out.length < max; i++) if (rows[i].ids && rows[i].ids.toUpperCase().indexOf(id) > -1) out.push(i);
        return out;
      } };
  }
  function addWord(ix, n, i) {
    var toks = n.split(" ");
    for (var k = 0; k < toks.length; k++) {
      var t = toks[k]; if (t.length < 3) continue;
      var a = ix.token.get(t); if (!a) { a = []; ix.token.set(own(t), a); }
      if (a.length < TOKEN_CAP && a[a.length - 1] !== i) a.push(i);
      var sx = soundex(t); if (sx) { var b = ix.phon.get(sx); if (!b) { b = []; ix.phon.set(sx, b); } if (b.length < PHON_CAP && b[b.length - 1] !== i) b.push(i); }
    }
  }
  function union(have, more, max) {                    // ";"-joined sets
    if (!more || have === more) return have;
    var set = have ? have.split(";") : [];
    more.split(";").forEach(function (v) { v = v.trim(); if (v && set.indexOf(v) < 0 && set.length < max) set.push(v); });
    return shared(set.join(";"));
  }
  function addFacts(ent, x) {
    if (!x) return;
    ent.eid = union(ent.eid || "", x.id, 6);
    ent.dob = union(ent.dob || "", x.dob, 12);
    if (!x.dob) ent.undated = 1;
    if (x.ids) ent.ids = union(ent.ids || "", x.ids, 12);
    if (x.addr && !ent.addr) ent.addr = own(x.addr.slice(0, 160));
  }
  function candidates(store, toks) {
    var cand = new Set();
    for (var i = 0; i < toks.length; i++) {
      var a = store.token.get(toks[i]); if (a) for (var k = 0; k < a.length; k++) cand.add(a[k]);
      var sx = soundex(toks[i]); var b = sx ? store.phon.get(sx) : null;
      if (b) for (var m = 0; m < b.length; m++) cand.add(b[m]);
    }
    return cand;
  }

  /* ============================================================
     V2: PEP list index — national PEP registers via OpenSanctions
     ------------------------------------------------------------
     Downloads every source list in the OpenSanctions "peps"
     collection that is browser-sized (national parliament &
     government registers, CIA World Leaders, …) and indexes
     them locally with the same layered fuzzy matcher used for
     sanctions. Wikidata remains the live second source (position
     detail + RCA family/associate graph). wd_peps itself is
     excluded — it is the Wikidata-derived bulk file, too large to
     download; we query Wikidata live instead.
     ============================================================ */
  var pepIndex = makeIndex(), pepIdx = pepIndex.rows, pepExact = pepIndex.exact;
  var pMeta = { loaded: false, tried: false, count: 0, lists: [] };
  // What the matcher reads. The server swaps in a compact prebuilt one (_engine.mount).
  var pepStore = pepIndex;
  var PEP_FALLBACK = [
    { code: "us_cia_world_leaders", label: "CIA World Leaders", authority: "US CIA", jurisdiction: "Global" },
    { code: "everypolitician", label: "EveryPolitician", authority: "mySociety", jurisdiction: "Global" }
  ];
  function addPepEntry(rawName, display, list, country, facts) {
    var n = norm(rawName); if (!n || (n.length < 4 && /^[a-z0-9 ]+$/.test(n))) return;
    if (pepExact.has(n)) {
      var ent = pepIdx[pepExact.get(n)];
      if (ent.lists.indexOf(list.label) < 0 && ent.lists.length < 6) ent.lists.push(list.label);
      ent.country = union(ent.country, country, 8); addFacts(ent, facts);
      return;
    }
    var i = pepIdx.length, row = { n: n, name: shared(display), lists: [list.label], country: shared(country || "") };
    addFacts(row, facts); pepIdx.push(row);
    pepExact.set(n, i); addWord(pepIndex, n, i);
  }
  async function loadPepList(list) {
    var base = { code: list.code, label: list.label, authority: list.authority, jurisdiction: list.jurisdiction, loaded: false, count: 0 };
    var got = await fetchText(OS_BASE + list.code + "/targets.simple.csv");
    if (!got || !got.text) return base;
    var h = null, iName, iAlias, iCountry, iSchema, iId, iDob, count = 0;
    function col() { for (var k = 0; k < arguments.length; k++) { var j = h.indexOf(arguments[k]); if (j > -1) return j; } return -1; }
    eachRow(got.text, function (row) {
      if (!h) {
        h = row.map(function (x) { return (x || "").toLowerCase().trim(); });
        iName = col("name", "caption"); iAlias = col("aliases", "alias"); iCountry = col("countries", "country"); iSchema = col("schema"); iId = col("id"); iDob = col("birth_date");
        return;
      }
      if (iName < 0 || iName >= row.length) return;
      if (iSchema > -1 && row[iSchema] && row[iSchema] !== "Person") return;   // PEPs are natural persons
      var nm = (row[iName] || "").trim(); if (!nm) return;
      var country = iCountry > -1 ? (row[iCountry] || "").trim() : "";
      var facts = { id: iId > -1 ? row[iId] : "", dob: iDob > -1 ? row[iDob] : "" };
      addPepEntry(nm, nm, list, country, facts); count++;
      if (iAlias > -1 && row[iAlias]) {
        var als = row[iAlias].split(";");
        for (var z = 0; z < als.length; z++) { var al = als[z].trim(); if (al.length > 3) addPepEntry(al, nm, list, country, facts); }
      }
    });
    base.loaded = count > 0; base.count = count;
    return base;
  }
  async function discoverPepLists() {
    try {
      var cat = await fetchCatalog(); if (!cat) return null;
      var byName = catalogByName(cat);
      var col = byName["peps"];
      var members = (col && (col.datasets || col.scopes || col.children)) || [];
      var out = [];
      members.forEach(function (n) {
        var d = byName[n]; if (!d || d.type === "collection") return;
        if (n === "wd_peps") return;                        // bulk Wikidata PEPs — queried live instead
        if (dsCount(d) > 60000) return;
        if (dsCsvSize(d) > 15 * 1024 * 1024) return;
        out.push({ code: n, group: "pep", label: (d.title || n), authority: (d.publisher && d.publisher.name) || "", jurisdiction: (d.publisher && (d.publisher.country_label || d.publisher.country)) || "" });
      });
      return out.length >= 3 ? out : null;
    } catch (e) { return null; }
  }
  var pepJobPromise = null;
  function ensurePeps() {
    if (pepJobPromise) return pepJobPromise;
    pepJobPromise = (async function () {
      var lists = null;
      try { lists = await discoverPepLists(); } catch (e) {}
      if (!lists || !lists.length) lists = PEP_FALLBACK;
      progAdd(lists.length);
      var res = new Array(lists.length), next = 0;
      async function w() { while (next < lists.length) { var i = next++; try { res[i] = await loadPepList(lists[i]); } catch (e) { res[i] = { loaded: false }; } progTick(); } }
      try { await Promise.all([w(), w(), w(), w()]); } catch (e) {}
      var ok = (res || []).filter(function (r) { return r && r.loaded; });
      pMeta = { loaded: pepIdx.length > 0, tried: true, count: pepIdx.length,
        lists: ok.map(function (r) { return { code: r.code, label: r.label, authority: r.authority, jurisdiction: r.jurisdiction, group: "pep", count: r.count }; }).sort(function (a, b) { return b.count - a.count; }) };
      return pMeta;
    })();
    return pepJobPromise;
  }
  // Local PEP-list lookup — same layered fuzzy matcher as sanctions. Strict:
  // person names are noisy, so single-word queries only match exactly and the
  // fuzzy floor is the auto-confirm band (>= 0.92).
  function pepLocalLookup(name, min) {
    if (!pMeta.loaded) return null;
    var q = norm(name); if (!q) return null;
    if (pepStore.exact.has(q)) { var e0 = pepStore.get(pepStore.exact.get(q)); return { score: 1, matched: e0.name, lists: e0.lists, country: e0.country, dob: e0.dob || "", undated: !!e0.undated, eid: e0.eid || "" }; }
    var toks = q.split(" ").filter(function (t) { return t.length > 1; });
    if (toks.length < 2) return null;
    var cand = candidates(pepStore, toks);
    var best = null;
    cand.forEach(function (ix) { var sc = nameScore(q, pepStore.norm(ix)); if (!best || sc > best.score) best = { score: sc, ix: ix }; });
    if (!best || best.score < Math.max(0.92, min || 0)) return null;
    var e = pepStore.get(best.ix);
    return { score: best.score, matched: e.name, lists: e.lists, country: e.country, dob: e.dob || "", undated: !!e.undated, eid: e.eid || "" };
  }

  var sancIndex = makeIndex(), watchIndex = makeIndex();   // rows: {n, name, source, lists[], listCodes[], authority, jurisdiction, programs[], type, country, eid, dob, undated, ids, addr}
  var sancStore = sancIndex, watchStore = watchIndex;
  var sMeta = { loaded: false, count: 0, asOf: null, source: null, tried: false, loading: false, lists: [], retrievedAt: null };
  var wMeta = { loaded: false, count: 0, lists: [], retrievedAt: null };

  // Add a name (primary or alias) under a given list. Entries are DEDUPED by
  // normalized name: when the same name appears across lists, we keep one entry
  // and accumulate every list it appears on — so a match can show "also on EU,
  // UK, UN" instead of N near-duplicate rows.
  // Every alias of an entity carries the same name and program text: keep one copy of each.
  var texts = new Map();
  function shared(t) { var v = texts.get(t); if (v === undefined) { v = own(t); texts.set(v, v); } return v; }
  function addEntry(rawName, display, list, program, schema, country, facts, into) {
    var ix = into || sancIndex, index = ix.rows, exactMap = ix.exact;
    var n = norm(rawName); if (!n || n.length < 2) return;
    if (exactMap.has(n)) {
      var ent = index[exactMap.get(n)];
      if (isCraft(ent) && schema && schema !== ent.type) { ent.type = schema; ent.name = shared(display); }   // a person or firm outranks a ship of the same name
      if (ent.listCodes.indexOf(list.code) < 0) { ent.listCodes.push(list.code); ent.lists.push(list.label); }
      if (program && !ent.programs.some(function (p) { return p.indexOf(program) > -1; })) ent.programs.push(shared(program));
      ent.country = union(ent.country, country, 8); addFacts(ent, facts);
      return;
    }
    var i = index.length, row = { n: n, name: shared(display), source: list.label, lists: [list.label], listCodes: [list.code],
      authority: list.authority, jurisdiction: list.jurisdiction, programs: program ? [shared(program)] : [], type: schema || "", country: shared(country || "") };
    addFacts(row, facts); index.push(row);
    exactMap.set(n, i); addWord(ix, n, i);
  }

  // RFC-4180-ish CSV parser: handles quoted fields, escaped "" quotes, and
  // embedded commas/newlines inside quotes (addresses often contain them).
  // Hands over one row at a time: some files are 30 MB, too big to hold as rows.
  function eachRow(text, fn) {
    var n = text.length, i = 0, row = [];
    while (i < n) {
      var field = "", start = i;
      if (text[i] === '"') {
        start = ++i;
        for (;;) {
          var q = text.indexOf('"', i); if (q < 0) q = n;
          if (text[q + 1] === '"') { field += text.slice(start, q + 1); start = i = q + 2; continue; }
          field += text.slice(start, q); i = q + 1; break;
        }
      } else {
        while (i < n && text[i] !== "," && text[i] !== "\n") i++;
        field = text.slice(start, i);
        if (text[i] !== "," && field[field.length - 1] === "\r") field = field.slice(0, -1);
      }
      row.push(field);
      if (text[i] === "\r") i++;
      if (text[i] === ",") { i++; if (i >= n) row.push(""); else continue; }
      else i++;
      fn(row); row = [];
    }
    if (row.length) fn(row);
  }
  // A slice keeps the whole file it came from in memory; this is a copy of its own.
  function own(t) { return t.length < 13 ? t : JSON.parse(JSON.stringify(t)); }

  /* ---------- V2.3: local cache for downloaded lists (6h TTL) ----------
     The 90+ sanctions CSVs + 100+ PEP registers only change daily; caching
     them via the Cache API makes every load after the first near-instant.
     Falls back silently to network-only where the Cache API is unavailable. */
  var CSV_CACHE = "cs-v2-lists", CACHE_TTL = 6 * 3600 * 1000;
  async function cacheGet(url) {
    try {
      if (typeof caches === "undefined") return null;
      var c = await caches.open(CSV_CACHE);
      var r = await c.match(url);
      if (!r) return null;
      var ts = +(r.headers.get("x-cached-at") || 0);
      if (!ts || Date.now() - ts > CACHE_TTL) { c.delete(url); return null; }
      return { text: await r.text(), lastMod: r.headers.get("x-orig-lastmod") || null, cached: true };
    } catch (e) { return null; }
  }
  async function cachePut(url, text, lastMod) {
    try {
      if (typeof caches === "undefined") return;
      var c = await caches.open(CSV_CACHE);
      await c.put(url, new Response(text, { headers: { "x-cached-at": "" + Date.now(), "x-orig-lastmod": lastMod || "" } }));
    } catch (e) {}
  }

  // download-progress reporting (drives the UI progress bar)
  var dlProg = { done: 0, total: 0 };
  function progAdd(n) { dlProg.total += n; progPing(); }
  function progTick() { dlProg.done++; progPing(); }
  function progPing() {
    try { if (window.Sources && window.Sources.onProgress) window.Sources.onProgress(dlProg.done, dlProg.total); } catch (e) {}
  }

  // Fetch text directly (the CDN is CORS-enabled), falling back to our own rewrite.
  async function fetchText(url, ms) {
    var hit = await cacheGet(url);
    if (hit) return hit;
    try {
      var r = await withTimeout(fetch(url, { headers: { "Accept": "text/csv" } }), ms || 30000);
      if (r.ok) {
        var text = await r.text();
        var lastMod = r.headers.get("Last-Modified");
        cachePut(url, text, lastMod);
        return { text: text, lastMod: lastMod };
      }
    } catch (e) {}
    if (url.indexOf(OS_BASE) === 0) {
      // Same file through our own origin. A public CORS relay could alter a
      // sanctions list in transit, so none is used.
      try {
        var r2 = await withTimeout(fetch("/lists/" + url.slice(OS_BASE.length)), ms || 30000);
        if (r2.ok && !/text\/html/.test(r2.headers.get("content-type") || "")) {
          var t2 = await r2.text(), lm2 = r2.headers.get("Last-Modified");
          cachePut(url, t2, lm2); return { text: t2, lastMod: lm2 };
        }
      } catch (e2) {}
    }
    return null;
  }

  // Download + parse one list's simplified CSV into the shared index.
  async function loadList(list, into) {
    var base = { code: list.code, label: list.label, authority: list.authority, jurisdiction: list.jurisdiction, group: list.group, loaded: false, count: 0, asOf: null };
    var got = await fetchText(OS_BASE + list.code + "/targets.simple.csv");
    if (!got || !got.text) return base;
    var h = null, ci, count = 0;
    function col() { for (var k = 0; k < arguments.length; k++) { var j = h.indexOf(arguments[k]); if (j > -1) return j; } return -1; }
    eachRow(got.text, function (row) {
      if (!h) {
        h = row.map(function (x) { return (x || "").toLowerCase().trim(); });
        ci = { name: col("name", "caption"), alias: col("aliases", "alias"), schema: col("schema"),
          prog: col("sanctions", "program_ids", "programs"), country: col("countries", "country"), id: col("id"), dob: col("birth_date"), ids: col("identifiers"), addr: col("addresses") };
        return;
      }
      if (ci.name < 0 || ci.name >= row.length) return;
      var nm = (row[ci.name] || "").trim(); if (!nm) return;
      var prog = ci.prog > -1 ? (row[ci.prog] || "").trim() : "";
      var schema = ci.schema > -1 ? (row[ci.schema] || "").trim() : "";
      var country = ci.country > -1 ? (row[ci.country] || "").trim() : "";
      var get = function (c) { return c > -1 ? (row[c] || "").trim() : ""; };
      var facts = { id: get(ci.id), dob: get(ci.dob) };
      // identifiers and address sit on the main name only; an alias finds them there
      addEntry(nm, nm, list, prog, schema, country, { id: facts.id, dob: facts.dob, ids: get(ci.ids), addr: get(ci.addr) }, into); count++;
      if (ci.alias > -1 && row[ci.alias]) {
        var als = row[ci.alias].split(";");
        for (var z = 0; z < als.length; z++) { var al = als[z].trim(); if (al && al.length > 1) addEntry(al, nm, list, prog, schema, country, facts, into); }
      }
    });
    base.loaded = count > 0; base.count = count;
    // asOf = when this list's file was published; lastChange = newest edit inside it.
    // A list can be fully current and still not have changed for years.
    base.lastChange = list.lastChange || null;
    base.asOf = list.updatedAt || (got.lastMod ? Date.parse(got.lastMod) : 0) || null;
    return base;
  }

  // Last-resort fallback: the legacy US trade.gov Consolidated Screening List.
  async function loadTradeCSL() {
    var listDef = { code: "us_trade_csl", label: "US Consolidated Screening List", authority: "US Govt (OFAC / BIS / State)", jurisdiction: "United States" };
    var r = await withTimeout(fetch(CSL_URL, { headers: { "Accept": "application/json" } }), 30000);
    if (!r.ok) throw new Error("HTTP " + r.status);
    var lastMod = r.headers.get("Last-Modified");
    var data = await r.json(), rows = data.results || [], count = 0;
    for (var i = 0; i < rows.length; i++) {
      var e = rows[i], prog = (e.programs || []).join(", ");
      if (e.name) { addEntry(e.name, e.name, listDef, prog, e.type || "", ""); count++; }
      var alts = e.alt_names || [];
      for (var j = 0; j < alts.length; j++) if (alts[j]) addEntry(alts[j], e.name, listDef, prog, e.type || "", "");
    }
    var asOf = (lastMod && Date.parse(lastMod)) || null;   // unknown stays unknown, never "now"
    return { code: listDef.code, label: listDef.label, authority: listDef.authority, jurisdiction: listDef.jurisdiction, loaded: count > 0, count: count, asOf: asOf };
  }

  // One shared promise: a screening started while the lists are still downloading
  // waits for them (it used to run at once against an empty index).
  var sanctionsJob = null;
  function ensureSanctions() {
    if (!sanctionsJob) sanctionsJob = loadRemote().catch(loadSanctions).then(function (m) {
      if (!m.loaded) sanctionsJob = null;          // allow a retry on the next run
      return m;
    });
    return sanctionsJob;
  }

  /* ---------- matching on our own server (/api/screen) ----------
     Saves the browser some 340 downloads (about 170 MB). Any failure there
     switches this page to downloading the lists and matching locally. */
  var remote = false, checked = new Map(), queue = [], CHUNK = 20;
  async function screenApi(names, min) {
    var r = await withTimeout(fetch("/api/screen", names ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ names: names, min: min }) } : undefined), 25000);
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  }
  async function loadRemote() {
    sMeta.tried = true; sMeta.loading = true;
    var j = await screenApi();
    if (!j.sanctions || !j.pep) throw new Error("Unexpected answer");
    sMeta = j.sanctions; pMeta = j.pep; if (j.watch) wMeta = j.watch; remote = true;
    return sMeta;
  }
  async function goLocal() {
    if (remote) { remote = false; checked.clear(); sanctionsJob = loadSanctions(); }
    await ensureSanctions();
  }
  // The whole queue is one run, so it has one strictness; a lookup with another waits its turn.
  async function flushQueue() {
    var min = queue[0].min, jobs = queue.filter(function (j) { return j.min === min; });
    queue = queue.filter(function (j) { return j.min !== min; });
    if (queue.length) setTimeout(flushQueue, 20);
    var names = Array.from(new Set(jobs.map(function (j) { return j.name; })));
    var todo = names, next = 0, done = 0, failed = false, stamps = new Map();
    function stamp(s, p) { return s + "/" + p; }
    async function worker() {
      while (next < todo.length && !failed) {
        var part = todo.slice(next, next + CHUNK), got = null; next += CHUNK;
        for (var t = 0; t < 2 && !got; t++) { try { got = await screenApi(part, min); } catch (e) { await sleep(800); } }
        if (!got || !got.results || got.results.length !== part.length) { failed = true; return; }
        for (var k = 0; k < part.length; k++) { checked.set(min + "|" + part[k], got.results[k]); stamps.set(part[k], stamp(got.retrievedAt, got.pepRetrievedAt)); }
        done += part.length;
        if (todo.length > CHUNK && window.Sources.onProgress) window.Sources.onProgress(done, todo.length, "names");
      }
    }
    // If the server moves to a newer index meanwhile, take its as-of dates and redo
    // the names matched on another one, so a run and its log rest on one version.
    for (var round = 0; remote && !failed && todo.length && round < 3; round++) {
      if (round) { try { await loadRemote(); } catch (e) { break; } }
      todo = names.filter(function (n) { return stamps.get(n) !== stamp(sMeta.retrievedAt, pMeta.retrievedAt); });
      next = done = 0;
      await Promise.all([worker(), worker(), worker()]);
      todo = names.filter(function (n) { return stamps.get(n) !== stamp(sMeta.retrievedAt, pMeta.retrievedAt); });
    }
    if (failed) await goLocal();
    jobs.forEach(function (j) { j.done(remote ? checked.get(j.min + "|" + j.name) : matchLocal(j.name, j.min)); });
  }
  function matchLocal(name, min) { return { sanctions: sanctions(name, min), watch: watch(name, min), pep: pepLocalLookup(name, min) }; }
  // names -> [{sanctions, watch, pep}]. Calls made together share one request.
  async function check(names, fresh, min) {
    await ensureSanctions();
    if (fresh) checked.clear();
    return Promise.all(names.map(function (n) {
      if (!remote) return matchLocal(n, min);
      if (checked.has(min + "|" + n)) return checked.get(min + "|" + n);
      return new Promise(function (done) {
        if (!queue.length) setTimeout(flushQueue, 20);
        queue.push({ name: n, min: min, done: done });
      });
    }));
  }
  async function checkSanctions(list) {               // for entities that may have no name
    var res = await check(list.map(function (x) { return x || ""; }));
    return res.map(function (r, i) { return list[i] ? r.sanctions : { status: "clear" }; });
  }

  async function loadSanctions(skipPeps) {
    sMeta.tried = true; sMeta.loading = true;
    var pepJob = skipPeps === true ? null : ensurePeps();   // PEP registers load in parallel
    var lists = null;
    try { lists = await discoverLists(); } catch (e) {}
    if (!lists || !lists.length) lists = SANCTION_LISTS;
    window.Sources.plannedLists = lists.length;
    var results;
    try { results = await loadAllLists(lists); }
    catch (e) { results = []; }
    var ok = results.filter(function (r) { return r && r.loaded && r.count > 0; });
    if (!ok.length) {
      // every official list failed to download — fall back to the legacy US feed
      try { var leg = await loadTradeCSL(); if (leg && leg.loaded) ok.push(leg); } catch (e) {}
    }
    var maxAsOf = 0, totalDesig = 0;
    ok.forEach(function (r) { totalDesig += r.count; if (r.asOf && r.asOf > maxAsOf) maxAsOf = r.asOf; });
    var loadedLists = ok.map(function (r) {
      return { lastChange: r.lastChange || null, label: r.label, code: r.code, authority: r.authority, jurisdiction: r.jurisdiction, group: r.group, count: r.count, asOf: r.asOf };
    }).sort(function (a, b) { return b.count - a.count; });
    var failed = (results || []).filter(function (r) { return r && !r.loaded; }).map(function (r) { return r.label; });
    sMeta = {
      loaded: sancIndex.rows.length > 0,
      count: sancIndex.rows.length,               // unique names+aliases indexed
      designations: totalDesig,          // distinct list designations loaded
      asOf: maxAsOf || null,
      source: "OpenSanctions \u00b7 " + loadedLists.length + " official list" + (loadedLists.length === 1 ? "" : "s"),
      tried: true, loading: false,
      lists: loadedLists, failed: failed,
      coreMissing: CORE_LISTS.filter(function (c) { return !loadedLists.some(function (l) { return l.code === c; }); }),
      retrievedAt: Date.now(),
      version: maxAsOf ? new Date(maxAsOf).toISOString() : null
    };
    try { await pepJob; } catch (e) {}               // PEP index ready before screening starts
    return sMeta;
  }

  // Downgrade a hit found only on counter-sanctions / debarment lists to "possible".
  function applyTier(res, e) {
    var tiers = e.listCodes.map(tierOf);
    res.listCodes = e.listCodes; Object.assign(res, factsOf(e));
    res.tier = tiers.indexOf("sanctions") > -1 ? "sanctions" : (tiers.indexOf("counter") > -1 ? "counter" : "watch");
    if (isCraft(e)) res.tier = "craft";
    if (res.tier !== "sanctions") res.status = "possible";
    return res;
  }
  // Ships and aircraft carry everyday names ("APPLE"), so sharing one is not an identity match.
  function isCraft(e) { return e.type === "Vessel" || e.type === "Airplane"; }
  function confirms(e) { return !isCraft(e) && e.listCodes.some(function (c) { return tierOf(c) === "sanctions"; }); }
  // `min` moves the review floor (0.84 by default). 0.92 and above is always a match.
  function sanctions(name, min) {
    var floor = min || 0.84;
    var ofac = "https://www.opensanctions.org/search/?q=" + encodeURIComponent(name);
    if (!sMeta.loaded) return { status: "unavailable", url: ofac };
    var q = norm(name);
    if (!q) return { status: "unavailable", url: ofac };
    var e0 = sancStore.exact.has(q) ? sancStore.get(sancStore.exact.get(q)) : null;
    if (e0 && confirms(e0)) return applyTier({ status: "hit", list: e0.source, lists: e0.lists, authority: e0.authority, jurisdiction: e0.jurisdiction, program: e0.programs.join("; "), score: 1, matchType: "exact", matched: e0.name, url: ofac, asOf: sMeta.asOf, others: others(sancStore, near(sancStore, q, floor), e0) }, e0);
    // candidate recall: exact tokens + phonetic (soundex) tokens
    var cand = candidates(sancStore, q.split(" "));
    // Track the best sanctions-list entry on its own, so an exact hit on a debarment
    // list or a ship can never hide a slightly weaker hit on a real sanctions list.
    var close = [];
    var best = e0 ? { idx: sancStore.exact.get(q), sc: 1, type: "exact" } : null, strong = null;
    cand.forEach(function (idx) {
      var ex = nameScoreEx(q, sancStore.norm(idx)), c = { idx: idx, sc: ex.score, type: ex.type };
      if (c.sc >= floor) close.push([c.sc, idx]);
      if (!best || c.sc > best.sc) best = c;
      if (c.sc >= floor && (!strong || c.sc > strong.sc) && confirms(sancStore.get(idx))) strong = c;
    });
    // GENERIC SINGLE-WORD GUARD (data-driven). When the query's only distinctive
    // word is one that appears across MANY sanctioned names (e.g. "global",
    // "trading", "national", "international"), a lone shared-word match is weak and
    // must not stand as a hit — that is how "S&P Global Inc" was matching "Global
    // Star". A distinctive single word (e.g. "Rosneft", few index entries) is left
    // untouched, so genuine one-word entities still match.
    var qTok = q.split(" ").filter(function (t) { return t.length > 2; });
    if (qTok.length === 1 && (sancStore.token.get(qTok[0]) || []).length >= 30) {   // common word, not a full-name match
      strong = null;                                     // an exact sanctions hit already returned above
      if (best && sancStore.norm(best.idx) !== q) best.sc *= 0.55;
    }
    if (strong) best = strong;
    // threshold band: >=0.92 = match; floor–0.92 = possible (needs review)
    if (best && best.sc >= floor) {
      var e = sancStore.get(best.idx);
      return applyTier({
        status: best.sc >= 0.92 ? "hit" : "possible",
        list: e.source, lists: e.lists, authority: e.authority, jurisdiction: e.jurisdiction,
        program: e.programs.join("; "), score: best.sc, matchType: best.type,
        matched: e.name, matchedNorm: e.n, url: ofac, asOf: sMeta.asOf, others: qTok.length > 1 ? others(sancStore, close, e) : []
      }, e);
    }
    // Fail closed: without the UN, OFAC, EU and UK lists a miss proves nothing.
    if (sMeta.coreMissing && sMeta.coreMissing.length) return { status: "unavailable", url: ofac, asOf: sMeta.asOf, missing: sMeta.coreMissing };
    return { status: "clear", url: ofac, asOf: sMeta.asOf };
  }

  function factsOf(e) { return { type: e.type || "", country: e.country || "", dob: e.dob || "", undated: !!e.undated, eid: e.eid || "" }; }
  // Other records whose name also reaches the floor: the best score alone can be a namesake.
  function near(store, q, floor) {
    var toks = q.split(" "), out = [];
    if (toks.length > 1) candidates(store, toks).forEach(function (ix) { var sc = nameScore(q, store.norm(ix)); if (sc >= floor) out.push([sc, ix]); });
    return out;
  }
  function others(store, out, chosen) {
    var seen = {}; seen[chosen.name] = 1;
    out.sort(function (a, b) { return b[0] - a[0]; });
    var res = [];
    for (var i = 0; i < out.length && i < 60 && res.length < 8; i++) {
      var e = store.get(out[i][1]); if (seen[e.name]) continue; seen[e.name] = 1;
      res.push(Object.assign({ name: e.name, score: out[i][0], lists: e.lists }, factsOf(e)));
    }
    return res;
  }
  // Other risk lists: wanted, debarment, regulators... Mostly common personal names, so
  // like PEPs one word must match exactly and the floor is 92%. Never more than "possible".
  function watch(name, min) {
    if (!wMeta.loaded) return { status: "unavailable" };
    var q = norm(name); if (!q) return { status: "unavailable" };
    var floor = Math.max(0.92, min || 0), toks = q.split(" ").filter(function (t) { return t.length > 1; });
    var ix = watchStore.exact.get(q), best = ix === undefined ? null : { sc: 1, ix: ix, type: "exact" }, close = [];
    if (toks.length > 1) candidates(watchStore, toks).forEach(function (i) {
      var ex = nameScoreEx(q, watchStore.norm(i)); if (ex.score < floor) return;
      close.push([ex.score, i]);
      if (!best || ex.score > best.sc) best = { sc: ex.score, ix: i, type: ex.type };
    });
    if (!best) return { status: "clear", asOf: wMeta.retrievedAt };
    var e = watchStore.get(best.ix);
    return Object.assign({ status: "possible", tier: isCraft(e) ? "craft" : "watch", list: e.source, lists: e.lists, listCodes: e.listCodes, authority: e.authority, jurisdiction: e.jurisdiction,
      program: e.programs.join("; "), score: best.sc, matchType: best.type, matched: e.name, asOf: wMeta.retrievedAt, others: others(watchStore, close, e) }, factsOf(e));
  }

  /* ---------- search: browse the lists by one word, part of a name or an ID ----------
     A search shows what is on the lists; it is not a screening decision.
     mode: "smart" (words, parts of words and similar spellings), "starts", "exact". */
  var MAX_ROWS = 6000;
  function typeBucket(t) {
    if (t === "Person") return "person";
    if (t === "Vessel" || t === "Airplane") return "craft";
    return /^(Company|Organization|LegalEntity|PublicBody)$/.test(t) ? "company" : "other";
  }
  function groupMap() {
    var m = {};
    [sMeta, wMeta].forEach(function (x) { (x.lists || []).forEach(function (l) { m[l.code] = l.group || (tierOf(l.code) === "watch" ? "special_interest" : tierOf(l.code)); }); });
    return m;
  }
  function rankRow(words, q, n, mode) {
    if (n === q) return [100, "exact"];
    var toks = n.split(" "), whole = 0, start = 0;
    for (var i = 0; i < words.length; i++) {
      if (toks.indexOf(words[i]) > -1) { whole++; start++; }
      else if (toks.some(function (t) { return t.indexOf(words[i]) === 0; })) start++;
      else if (mode === "starts" || n.indexOf(words[i]) < 0) return null;
    }
    if (mode === "exact") return whole === words.length && toks.length === words.length ? [98, "exact"] : null;
    var extra = Math.min(6, Math.max(0, toks.length - words.length - 2));
    if (whole === words.length) return [92 - extra, "word"];
    return start === words.length ? [80 - extra, "start"] : [55 - extra, "part"];
  }
  function similarRow(qt, n) {                        // every word of the search has a near spelling
    var toks = n.split(" ").filter(function (t) { return t.length > 1; }).map(tok), sum = 0;
    for (var i = 0; i < qt.length; i++) {
      var b = 0, near = 0;
      for (var j = 0; j < toks.length; j++) { var p = pairScore(qt[i], toks[j]); if (p >= 0.8) { b = Math.max(b, p); near = Math.max(near, sim(qt[i].l, toks[j].l)); } }
      if (b < 0.8) return 0;
      sum += b * 0.7 + near * 0.3;                   // sound decides if it counts, spelling decides the order
    }
    return sum / qt.length;
  }
  function search(o) {
    if (!sMeta.loaded) throw new Error("The lists are not loaded");
    var raw = (o.q || "").toString().trim(), q = norm(raw), mode = o.mode || "smart", words = q.split(" ").filter(Boolean);
    var idq = /\d/.test(raw) && /^[\p{L}\p{N}\-\/. ]{5,40}$/u.test(raw) ? raw.toUpperCase() : "";
    var found = new Map(), groups = groupMap(), capped = false;
    if (q.length < 2 && !/[^\x00-\x7f]/.test(q) && !idq) return { total: 0, capped: false, facets: {}, results: [], tooShort: true };
    var qt = words.map(tok), anchor = words.slice().sort(function (a, b) { return b.length - a.length; })[0] || "";
    [["sanctions", sancStore], ["watch", watchStore], ["pep", pepStore]].forEach(function (s) {
      if (s[0] === "watch" && !wMeta.loaded || s[0] === "pep" && !pMeta.loaded) return;
      var store = s[1], hits = [], seen = new Set(), merged = new Set();
      function add(i, r) { if (r && !seen.has(i)) { seen.add(i); hits.push([i, r]); } }
      if (idq) store.scanIds(idq, 200).forEach(function (i) { add(i, [99, "id"]); });
      if (anchor) {
        // two or three letters inside a word say nothing; they count only at its start
        var ids = store.scan(anchor, mode !== "smart" || anchor.length < 4 && /^[\x00-\x7f]*$/.test(anchor), 40000);
        if (ids.length >= 40000) capped = true;
        ids.forEach(function (i) { add(i, rankRow(words, q, store.norm(i), mode)); });
        if (mode === "smart" && anchor.length > 2) candidates(store, [anchor]).forEach(function (i) {
          if (seen.has(i)) return;
          var sc = similarRow(qt, store.norm(i)); if (sc) add(i, [Math.round(sc * 70), "similar"]);
        });
      }
      hits.sort(function (a, b) { return b[1][0] - a[1][0]; });
      if (hits.length > MAX_ROWS) { capped = true; hits.length = MAX_ROWS; }
      hits.forEach(function (h) {
        // An alias can be shared by several people, so everything shown comes from the row of the main name.
        var hit = store.get(h[0]), n = norm(hit.name), top = store.exact.get(n);
        var at = top === undefined ? h[0] : top, e = at === h[0] ? hit : store.get(at);
        var type = s[0] === "pep" ? "Person" : e.type, key = (e.eid || "").split(";")[0] || n + "|" + typeBucket(type), r = found.get(key);
        if (!r) found.set(key, r = { name: e.name, matched: "", type: typeBucket(type), schema: type, lists: [], groups: [], programs: [], country: "", dob: "", eid: e.eid || "", ids: "", addr: "", rank: 0 });
        if (h[1][0] > r.rank) { r.rank = h[1][0]; r.how = h[1][1]; r.matched = hit.n === n ? "" : hit.n; }
        if (merged.has(at)) return;                    // this record already gave its facts
        merged.add(at);
        e.lists.forEach(function (l, k) {
          if (r.lists.indexOf(l) < 0) r.lists.push(l);
          var g = s[0] === "pep" ? "pep" : groups[e.listCodes[k]] || "special_interest"; if (r.groups.indexOf(g) < 0) r.groups.push(g);
        });
        (e.programs || []).forEach(function (p) { if (r.programs.length < 6 && r.programs.indexOf(p) < 0) r.programs.push(p); });
        r.country = union(r.country, e.country, 12); r.dob = union(r.dob, e.dob, 12); r.ids = union(r.ids, e.ids, 12); r.addr = r.addr || e.addr || "";
      });
    });
    var tests = {
      group: function (r) { return !o.group || r.groups.indexOf(o.group) > -1; },
      type: function (r) { return !o.type || r.type === o.type; },
      country: function (r) { return !o.country || r.country.split(";").indexOf(o.country) > -1; },
      born: function (r) { return !o.born || r.dob.split(";").some(function (d) { return d.slice(0, 4) === String(o.born); }); }
    }, facets = { group: {}, type: {}, country: {} }, keep = [];
    found.forEach(function (r) {
      var miss = Object.keys(tests).filter(function (k) { return !tests[k](r); });
      if (!miss.length) keep.push(r);
      function count(f, vals) { if (!miss.length || miss.length === 1 && miss[0] === f) vals.forEach(function (v) { if (v) facets[f][v] = (facets[f][v] || 0) + 1; }); }
      count("group", r.groups); count("type", [r.type]); count("country", r.country.split(";"));
    });
    // best match first, then sanctions before other lists
    keep.sort(function (a, b) { return b.rank - a.rank || (b.groups.indexOf("sanctions") > -1) - (a.groups.indexOf("sanctions") > -1) || b.lists.length - a.lists.length || (a.name < b.name ? -1 : 1); });
    var from = o.offset || 0;
    return { total: keep.length, capped: capped, facets: facets, results: keep.slice(from, from + (o.limit || 25)), missing: wMeta.loaded ? [] : ["watch"] };
  }
  async function searchNames(o) {
    if (sanctionsJob === null) ensureSanctions();
    // the server can answer before this page has the list details
    if (remote || !sMeta.loaded) {
      try {
        var r = await withTimeout(fetch("/api/search", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(o) }), 25000);
        if (r.ok) return await r.json();
        if (r.status === 429) throw new Error("busy");
      } catch (e) { if (e.message === "busy") throw e; }
    }
    if (remote) await goLocal(); else await ensureSanctions();
    return search(o);
  }

  /* ---------- PEP: Wikidata (direct office-holder + RCA) ----------
     RCA = Relatives & Close Associates. FATF requires that family
     members and close associates of a PEP get the same enhanced
     scrutiny as the PEP. If the searched person isn't a direct PEP,
     we walk their Wikidata relationship graph and flag them when a
     relative or associate holds (or held) political office. */
  // Whole words only: "king" must not match "banking", "general" not "general manager".
  var PEP_HINT = /\b(politician|prime minister|(?:deputy |foreign |finance |interior |defen[cs]e )?minister|senator|governor(?: of)?|president of (?!.*\b(?:company|bank|university|club|corporation|association)\b)|member of (?:the )?(?:\w+ ){0,3}(?:parliament|congress|senate|assembly|knesset|lok sabha|rajya sabha|bundestag|duma)|congress(?:man|woman)|ambassador|mayor|chancellor of|secretary of state|head of (?:state|government)|supreme court (?:judge|justice)|chief justice|(?:major|brigadier|lieutenant|army|attorney) general|admiral|monarch|king of|queen of|sultan|emir|crown prince|premier of|legislator|lawmaker|diplomat|central bank(?:er| governor))\b/i;

  // Wikidata relationship properties -> human label (P-ID : how they relate).
  // Ordered so the closest kin surface first.
  var REL_PROPS = {
    P22: "father", P25: "mother", P26: "spouse", P40: "child",
    P3373: "sibling", P1038: "relative", P1290: "godparent",
    P451: "partner", P1327: "business associate", P3342: "close associate"
  };

  // first position QID from a claims object
  function firstPosQid(claims) {
    var positions = (claims && claims.P39) || [];
    for (var i = 0; i < positions.length; i++) {
      var dv = positions[i].mainsnak && positions[i].mainsnak.datavalue;
      if (dv && dv.value && dv.value.id) return dv.value.id;
    }
    return null;
  }

  // Kinship property IDs we traverse
  var P_PARENT = ["P22", "P25"], P_CHILD = "P40", P_SIB = "P3373", P_SPOUSE = "P26";
  // Compose a hop-2 relationship label from the subject's point of view.
  // prop1 = how hop-1 relates to subject; prop2 = how hop-2 relates to hop-1.
  function composeRel(prop1, prop2) {
    var p1Parent = P_PARENT.indexOf(prop1) > -1, p2Parent = P_PARENT.indexOf(prop2) > -1;
    if (p1Parent) {
      if (p2Parent) return "grandparent";
      if (prop2 === P_SIB) return "aunt / uncle";
      if (prop2 === P_SPOUSE) return "step-parent";
    } else if (prop1 === P_CHILD) {
      if (prop2 === P_CHILD) return "grandchild";
      if (prop2 === P_SPOUSE) return "child-in-law";
    } else if (prop1 === P_SIB) {
      if (prop2 === P_CHILD) return "niece / nephew";
    } else if (prop1 === P_SPOUSE) {
      if (p2Parent) return "parent-in-law";
      if (prop2 === P_SIB) return "sibling-in-law";
    }
    return null;   // skip distant/ambiguous links to avoid noise
  }
  // pull {qid, prop} relatives out of an entity's claims for the given properties
  function relativesFromClaims(claims, props) {
    var out = [];
    props.forEach(function (p) {
      var arr = (claims && claims[p]) || [];
      for (var k = 0; k < arr.length; k++) {
        var dv = arr[k].mainsnak && arr[k].mainsnak.datavalue;
        if (dv && dv.value && dv.value.id) out.push({ qid: dv.value.id, prop: p });
      }
    });
    return out;
  }
  async function getEntities(ids) {
    if (!ids.length) return {};
    var batches = [], i;
    for (i = 0; i < ids.length; i += 45) batches.push(ids.slice(i, i + 45));
    var merged = {};
    for (i = 0; i < batches.length; i++) {
      try {
        var r = await fetchJson("https://www.wikidata.org/w/api.php?action=wbgetentities&ids=" + batches[i].join("|") + "&props=labels|descriptions|claims&languages=en&format=json&origin=*", 12000, 2);
        if (r && r.entities) Object.keys(r.entities).forEach(function (q) { merged[q] = r.entities[q]; });
      } catch (e) {}
    }
    return merged;
  }
  function labelOf(ent) { return ent && ent.labels && ent.labels.en ? ent.labels.en.value : null; }
  function holdsOffice(ent) { return !!(ent && ent.claims && ent.claims.P39 && ent.claims.P39.length); }

  async function wikidataPep(name) {
    try {
      var s = await fetchJson("https://www.wikidata.org/w/api.php?action=wbsearchentities&search=" + encodeURIComponent(name) + "&language=en&format=json&origin=*&limit=1&type=item", 9000, 3);
      if (!s.search || !s.search.length) return { status: "clear" };
      var hit = s.search[0], desc = hit.description || "";
      var wdUrl = "https://www.wikidata.org/wiki/" + hit.id;

      // 1) direct PEP check — tiny P39-only payload, fast even for famous entities
      var c = await fetchJson("https://www.wikidata.org/w/api.php?action=wbgetclaims&entity=" + hit.id + "&property=P39&format=json&origin=*", 9000, 3);
      var positions = (c.claims && c.claims.P39) || [];
      if (positions.length || PEP_HINT.test(desc)) {
        var posQid = firstPosQid(c.claims || {});
        var positionLabel = desc || "Public office-holder";
        if (posQid) {
          try {
            var l = await fetchJson("https://www.wikidata.org/w/api.php?action=wbgetentities&ids=" + posQid + "&props=labels&languages=en&format=json&origin=*", 6000, 2);
            var lab = l.entities[posQid] && l.entities[posQid].labels && l.entities[posQid].labels.en;
            if (lab) positionLabel = lab.value;
          } catch (e2) {}
        }
        return { status: "hit", position: positionLabel, detail: desc, url: wdUrl };
      }

      // 2) not a direct PEP — walk the family / associate graph TWO hops deep so
      //    "son of a PEP", "granddaughter of a PEP", "niece of a PEP" etc. are caught.
      var ALL_REL = Object.keys(REL_PROPS);                  // hop-1 properties
      var all = await fetchJson("https://www.wikidata.org/w/api.php?action=wbgetclaims&entity=" + hit.id + "&format=json&origin=*", 9000, 2);
      var claims = (all && all.claims) || {};
      var seen = {}; seen[hit.id] = 1;
      var hop1 = [];     // {qid, relation, prop}
      ALL_REL.forEach(function (p) {
        var arr = claims[p] || [];
        for (var k = 0; k < arr.length && hop1.length < 16; k++) {
          var dv = arr[k].mainsnak && arr[k].mainsnak.datavalue;
          if (dv && dv.value && dv.value.id && !seen[dv.value.id]) { seen[dv.value.id] = 1; hop1.push({ qid: dv.value.id, relation: REL_PROPS[p], prop: p }); }
        }
      });
      if (!hop1.length) return { status: "clear", url: wdUrl };

      // fetch hop-1 entities (labels + claims) — flags direct PEPs AND lets us reach hop-2
      var hop1Ent = await getEntities(hop1.map(function (r) { return r.qid; }));
      var flagged = [];   // {qid, relation, posQid}
      var hop2 = [];      // {qid, relation, prop}
      var HOP2_PROPS = [P_PARENT[0], P_PARENT[1], P_CHILD, P_SIB, P_SPOUSE];
      hop1.forEach(function (r) {
        var e = hop1Ent[r.qid];
        if (holdsOffice(e)) flagged.push({ qid: r.qid, relation: r.relation, posQid: firstPosQid(e.claims) });
        // expand to hop-2 only along kinship lines that compose to a clear label
        if (e && e.claims) {
          relativesFromClaims(e.claims, HOP2_PROPS).forEach(function (g) {
            if (seen[g.qid] || hop2.length >= 30) return;
            var label = composeRel(r.prop, g.prop);
            if (!label) return;
            seen[g.qid] = 1; hop2.push({ qid: g.qid, relation: label, prop: g.prop });
          });
        }
      });

      // fetch hop-2 entities and flag any that hold office
      if (hop2.length) {
        var hop2Ent = await getEntities(hop2.map(function (r) { return r.qid; }));
        hop2.forEach(function (r) {
          var e = hop2Ent[r.qid];
          if (holdsOffice(e)) flagged.push({ qid: r.qid, relation: r.relation, posQid: firstPosQid(e.claims), ent: e });
        });
      }
      if (!flagged.length) return { status: "clear", url: wdUrl };

      // resolve names (from already-fetched entities) + position labels (one batch)
      var allEnt = hop1Ent;   // names for hop-1; hop-2 names captured below
      var posQids = [];
      flagged.forEach(function (f) { if (f.posQid) posQids.push(f.posQid); });
      var posLabels = {};
      var uniq = posQids.filter(function (v, i) { return posQids.indexOf(v) === i; });
      if (uniq.length) {
        try {
          var pl = await fetchJson("https://www.wikidata.org/w/api.php?action=wbgetentities&ids=" + uniq.join("|") + "&props=labels&languages=en&format=json&origin=*", 9000, 2);
          var pe = (pl && pl.entities) || {};
          Object.keys(pe).forEach(function (q) { if (pe[q].labels && pe[q].labels.en) posLabels[q] = pe[q].labels.en.value; });
        } catch (e3) {}
      }
      // resolve any hop-2 names we don't already have
      var needNames = flagged.filter(function (f) { return !f.ent && !allEnt[f.qid]; }).map(function (f) { return f.qid; });
      var extra = await getEntities(needNames);
      var relations = flagged.slice(0, 8).map(function (f) {
        var ent = f.ent || allEnt[f.qid] || extra[f.qid];
        return { name: labelOf(ent) || "Related individual", relation: f.relation, position: (f.posQid && posLabels[f.posQid]) || "public office" };
      });
      return { status: "rca", relations: relations, detail: desc, url: wdUrl };
    } catch (err) {
      return { status: "unavailable", url: "https://www.google.com/search?q=" + encodeURIComponent(name + " politician OR minister OR official OR family") };
    }
  }

  /* ---------- V2.1 PEP layers: Wikipedia + Google News ---------- */
  // Tight office-holder regex for free text (Wikipedia leads, headlines) —
  // deliberately narrower than PEP_HINT so "general manager" etc. can't match.
  var PEP_TEXT_HINT = /(politician|president of|prime minister|minister (of|for)|foreign minister|senator|governor of|member of (the )?(parliament|congress|senate|national assembly)|parliamentarian|congress(man|woman)|ambassador|mayor of|chancellor of|secretary of state|head of state|legislator|lawmaker|diplomat|central bank governor|monarch|deputy (prime )?minister|first lady|attorney general|chief justice|cabinet (member|minister)|opposition leader|ruling party)/i;
  var PEP_NEWS_QUERY = '(minister OR president OR senator OR governor OR parliament OR politician OR mayor OR ambassador OR cabinet OR lawmaker OR election OR "public office")';
  function pepNewsSearchUrl(name) { return "https://news.google.com/search?q=" + encodeURIComponent('"' + name + '" ' + PEP_NEWS_QUERY); }

  // Wikipedia — the profile description/lead is scanned for public office.
  async function wikipediaPep(name) {
    try {
      var r = await withTimeout(fetch("https://en.wikipedia.org/api/rest_v1/page/summary/" + encodeURIComponent(name.replace(/\s+/g, "_")), { headers: { "Accept": "application/json" } }), 7000);
      if (!r.ok) return { status: "clear" };
      var j = await r.json();
      if (j.type !== "standard" || !j.extract) return { status: "clear" };
      var pageUrl = (j.content_urls && j.content_urls.desktop && j.content_urls.desktop.page) || ("https://en.wikipedia.org/wiki/" + encodeURIComponent((j.title || name).replace(/\s+/g, "_")));
      var lead = (j.description || "") + " \u2014 " + j.extract.slice(0, 320);
      if (PEP_TEXT_HINT.test(lead)) return { status: "hit", position: j.description || "Public office (per Wikipedia profile)", detail: j.extract.slice(0, 220), url: pageUrl, source: "Wikipedia", pageTitle: j.title || name };
      return { status: "clear", url: pageUrl, pageTitle: j.title || name };
    } catch (e) { return { status: "unavailable" }; }
  }

  /* ---------- V2.2: Wikipedia full-article RCA scan ----------
     Wikidata's family graph is incomplete — e.g. the granddaughter of a former
     Chief Minister with no relationship recorded. But the Wikipedia article
     body often states the tie in prose: “Manohar Joshi, former Chief Minister
     of Maharashtra, was her maternal grandfather.” This layer pulls the full
     plain-text article, keeps the lead + biography sections (Early life,
     Personal life, Family… — never plot/filmography noise), and flags any
     sentence about the subject that contains a KINSHIP word and a
     PUBLIC-OFFICE phrase together. */
  var RCA_REL_RE = /\b((?:maternal |paternal )?(?:grand)?(?:father|mother|son|daughter)|grandparent|grandchild|brother|sister|husband|wife|spouse|uncle|aunt|nephew|niece|cousin|(?:father|mother|son|daughter|brother|sister)-in-law)\b/i;
  var RCA_OFFICE_RE = /((?:former |ex-|then-|senior |late )*(?:chief minister|prime minister|deputy chief minister|union minister|cabinet minister|minister (?:of|for) [a-z&, ]+|president|vice[- ]president|speaker of [\w ]+|governor|senator|member of (?:the )?(?:parliament|congress|senate|lok sabha|rajya sabha|(?:state )?legislative (?:assembly|council))|\bMP\b|\bMLA\b|\bMLC\b|chancellor|mayor|ambassador|politician|lawmaker|legislator|head of state|chief justice|attorney general)(?: of (?:the )?[A-Z][\w-]*(?: [A-Z][\w-]*){0,3})?)/i;
  var NAME_RUN_RE = /([A-Z][\w.'\u2019-]+(?: [A-Z][\w.'\u2019-]+){1,3})/g;

  // lead + biography-flavoured sections only
  function bioSections(text) {
    var parts = text.split(/\n?==+ *([^=\n]+?) *==+\n?/);   // [lead, h1, body1, h2, body2, …]
    var out = parts[0] || "";
    for (var i = 1; i + 1 < parts.length; i += 2) {
      if (/early life|personal life|family|background|biography|life and career|childhood|relatives/i.test(parts[i])) out += "\n" + parts[i + 1];
    }
    return out;
  }
  async function wikiPlainText(name, titleHint) {
    var title = titleHint;
    if (!title) {
      try {
        var s = await fetchJson("https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=" + encodeURIComponent(name) + "&srlimit=1&format=json&origin=*", 8000, 2);
        if (s.query && s.query.search && s.query.search.length) title = s.query.search[0].title;
      } catch (e) {}
    }
    if (!title) return null;
    try {
      var j = await fetchJson("https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&redirects=1&titles=" + encodeURIComponent(title) + "&format=json&origin=*", 10000, 2);
      var pages = j.query && j.query.pages; if (!pages) return null;
      var k = Object.keys(pages)[0];
      var pg = pages[k]; if (!pg || !pg.extract) return null;
      return { title: pg.title || title, text: pg.extract.slice(0, 40000) };
    } catch (e) { return null; }
  }
  async function wikipediaRca(name, titleHint) {
    var page = await wikiPlainText(name, titleHint);
    if (!page) return { status: "clear" };
    var pageUrl = "https://en.wikipedia.org/wiki/" + encodeURIComponent(page.title.replace(/\s+/g, "_"));
    var sentences = bioSections(page.text).split(/[.!?]\s+(?=[A-Z\u201c"])/);
    var subjToks = norm(name).split(" ").filter(function (t) { return t.length > 2; });
    var rels = [], seen = {};
    for (var i = 0; i < sentences.length && rels.length < 3; i++) {
      var sent = (sentences[i] || "").trim();
      if (sent.length < 20 || sent.length > 400) continue;
      var rm = sent.match(RCA_REL_RE); if (!rm) continue;
      var om = sent.match(RCA_OFFICE_RE); if (!om) continue;
      // sentence must be about the subject — possessive pronoun or subject's name
      var low = sent.toLowerCase();
      var aboutSubject = /\b(his|her|their)\b/i.test(sent) || subjToks.some(function (t) { return low.indexOf(t) > -1; });
      if (!aboutSubject) continue;
      // relative's name = first capitalized run that isn't the subject or the office phrase
      var who = null, m2; NAME_RUN_RE.lastIndex = 0;
      while ((m2 = NAME_RUN_RE.exec(sent))) {
        var cn = norm(m2[1]);
        var isSubj = subjToks.some(function (t) { return cn.indexOf(t) > -1; });
        if (!isSubj && !RCA_OFFICE_RE.test(m2[1])) { who = m2[1]; break; }
      }
      var key = (who || "") + "|" + rm[1].toLowerCase();
      if (seen[key]) continue; seen[key] = 1;
      rels.push({ name: who || "Named relative (see article)", relation: rm[1].toLowerCase() + " (per Wikipedia \u2014 verify)", position: om[1], sentence: sent });
    }
    if (!rels.length) return { status: "clear", url: pageUrl };
    return {
      status: "rca",
      relations: rels.map(function (r) { return { name: r.name, relation: r.relation, position: r.position }; }),
      detail: "Per Wikipedia: \u201c" + rels[0].sentence.slice(0, 220) + "\u201d",
      url: pageUrl, source: "Wikipedia"
    };
  }

  // Google News — political-office coverage. News alone is INDICATIVE, not an
  // identity match: it needs 2+ corroborating headlines and is always worded as
  // "possible — verify". Shares the serialized news queue.
  async function newsPep(name) {
    try {
      var items = await fetchNews(name, "pep");
      if (!items) return { status: "unavailable", url: pepNewsSearchUrl(name) };
      // office term must appear NEAR the name in the headline (±60 chars) — a
      // headline that mentions both the person and some minister elsewhere in
      // the sentence is not evidence the person holds office.
      var nameRe = new RegExp(name.trim().split(/\s+/).map(function (t) { return t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }).join("\\s+"), "i");
      function proximate(txt) {
        var nm = nameRe.exec(txt); if (!nm) return false;
        var om = PEP_TEXT_HINT.exec(txt); if (!om) return false;
        var gap = om.index > nm.index ? om.index - (nm.index + nm[0].length) : nm.index - (om.index + om[0].length);
        return gap < 60;
      }
      var hits = items.filter(function (it) { return proximate(it.raw); });
      if (hits.length >= 2) {
        return { status: "hit",
          position: "Possible PEP \u2014 political-office news coverage (verify identity)",
          detail: hits.length + " headline(s), e.g. \u201c" + hits[0].title + "\u201d" + (hits[0].domain ? " (" + hits[0].domain + ")" : ""),
          url: pepNewsSearchUrl(name), source: "Google News" };
      }
      return { status: "clear", url: pepNewsSearchUrl(name), checked: items.length };
    } catch (e) { return { status: "unavailable", url: pepNewsSearchUrl(name) }; }
  }

  // V2.1 PEP check — four free sources, layered:
  //   1. National PEP registers (OpenSanctions, downloaded & indexed locally)
  //   2. Wikidata live (office detail + RCA family/associate graph)
  //   3. Wikipedia live (profile lead scanned for public office)
  //   4. Google News (political-office coverage — catch-net when 1–3 are clear)
  // Any single layer can flag; agreeing layers are shown as corroboration.
  async function pep(name) {
    var loc = null;
    try { loc = (await check([name]))[0].pep; } catch (e) {}
    var pair = await Promise.all([wikidataPep(name), wikipediaPep(name)]);
    var wd = pair[0], wiki = pair[1];
    var corr = [];
    if (loc) corr.push("PEP register: " + loc.lists.slice(0, 2).join(", "));
    if (wiki && wiki.status === "hit") corr.push("Wikipedia: " + wiki.position);
    if (wd && wd.status === "hit") {
      if (corr.length) wd.detail = (wd.detail ? wd.detail + " \u00b7 " : "") + "Corroborated \u2014 " + corr.join(" \u00b7 ");
      return wd;
    }
    if (loc) {
      return {
        status: "hit",
        position: (wiki && wiki.status === "hit" && wiki.position) || ("On PEP register" + (loc.country ? " \u00b7 " + loc.country.toUpperCase() : "")),
        detail: (loc.score < 1 ? "Matched \u201c" + loc.matched + "\u201d (" + Math.round(loc.score * 100) + "% \u2014 confirm identity) \u2014 " : "") + loc.lists.slice(0, 4).join(", ") + (wiki && wiki.status === "hit" ? " \u00b7 Wikipedia profile confirms public office" : ""),
        url: (wiki && wiki.status === "hit" && wiki.url) || ("https://www.opensanctions.org/search/?q=" + encodeURIComponent(name))
      };
    }
    if (wiki && wiki.status === "hit") {
      return { status: "hit", position: wiki.position,
        detail: "Source: Wikipedia \u2014 \u201c" + wiki.detail + "\u2026\u201d (not on the PEP registers \u2014 confirm)",
        url: wiki.url };
    }
    if (wd && wd.status === "rca") return wd;
    // V2.2 — Wikipedia article-body RCA scan (catches family ties Wikidata lacks)
    var wrca = null;
    try { wrca = await wikipediaRca(name, wiki && wiki.pageTitle); } catch (e) {}
    if (wrca && wrca.status === "rca") return wrca;
    var nw = await newsPep(name);   // catch-net: political-office news coverage
    if (nw.status === "hit") return { status: "hit", position: nw.position, detail: "Source: Google News \u2014 " + nw.detail, url: nw.url };
    if (wd && wd.status === "clear") return { status: "clear", url: wd.url || nw.url };
    // Wikidata did not answer: clear news alone is not a PEP check
    return wd && wd.status ? wd : { status: "unavailable", url: pepNewsSearchUrl(name) };
  }

  /* ============================================================
     Corporate ownership & control graph (Wikidata)
     ------------------------------------------------------------
     For a COMPANY, pull the people who own and run it — owners /
     shareholders, founders, parent organisation, CEO/COO, chair,
     board members and directors — then screen EACH of them for
     sanctions, PEP status and adverse media. The company inherits
     the risk of its principals: a clean company with a sanctioned
     owner or a PEP director is escalated accordingly. This is the
     UBO (ultimate beneficial owner) / officer-screening layer.
     ============================================================ */
  // Wikidata properties that point from a company to a controlling party.
  var COMPANY_ROLES = [
    { p: "P127",  role: "Owner / shareholder" },
    { p: "P749",  role: "Parent organisation" },
    { p: "P112",  role: "Founder" },
    { p: "P169",  role: "Chief executive officer" },
    { p: "P1789", role: "Chief operating officer" },
    { p: "P488",  role: "Chairperson" },
    { p: "P5052", role: "Supervisory board member" },
    { p: "P3320", role: "Board member" },
    { p: "P1037", role: "Director / manager" }
  ];
  var ORG_HINT = /(compan|corporat|business|enterprise|\bbank\b|\bfirm\b|conglomerate|holding|manufactur|airline|insurer|organi[sz]ation|agency|state-owned|gmbh|joint-stock|automaker|retailer|\boil\b|\bgas\b|energy|telecom|utility|subsidiary)/i;

  function claimIds(claims, prop) {
    var arr = (claims && claims[prop]) || [], out = [];
    for (var i = 0; i < arr.length; i++) { var dv = arr[i].mainsnak && arr[i].mainsnak.datavalue; if (dv && dv.value && dv.value.id) out.push(dv.value.id); }
    return out;
  }
  function isHuman(ent) { return claimIds(ent && ent.claims, "P31").indexOf("Q5") > -1; }
  function descOf(ent, fallback) { return (ent && ent.descriptions && ent.descriptions.en && ent.descriptions.en.value) || fallback || ""; }
  // light, allocation-free PEP read from an already-fetched entity (no extra call)
  function lightPep(ent, fallbackDesc) {
    if (!ent) return { status: "clear" };
    var holds = !!(ent.claims && ent.claims.P39 && ent.claims.P39.length);
    var desc = descOf(ent, fallbackDesc);
    if (holds || PEP_HINT.test(desc)) return { status: "hit", position: desc || "Public office-holder" };
    var nm = labelOf(ent);
    var loc = nm ? pepLocalLookup(nm) : null;                 // v2: PEP registers too
    if (loc) return { status: "hit", position: "On PEP register: " + loc.lists[0] };
    return { status: "clear" };
  }

  async function companyGraph(name) {
    try {
      var s = await fetchJson("https://www.wikidata.org/w/api.php?action=wbsearchentities&search=" + encodeURIComponent(name) + "&language=en&format=json&origin=*&limit=1&type=item", 9000, 2);
      if (!s.search || !s.search.length) return { status: "none", isCompany: false };
      var hit = s.search[0], wdUrl = "https://www.wikidata.org/wiki/" + hit.id, desc = hit.description || "";
      var ge = await getEntities([hit.id]);
      var ent = ge[hit.id];
      if (!ent) return { status: "none", isCompany: false, url: wdUrl };
      if (isHuman(ent)) return { status: "none", isCompany: false, url: wdUrl };  // resolved to a person, not a company
      var claims = ent.claims || {};
      var hasPrincipalProp = COMPANY_ROLES.some(function (r) { return claims[r.p] && claims[r.p].length; });
      if (!(ORG_HINT.test(descOf(ent, desc)) || hasPrincipalProp)) return { status: "none", isCompany: false, url: wdUrl };

      // collect controlling parties (dedup, capped)
      var seen = {}, principals = [];
      COMPANY_ROLES.forEach(function (r) {
        claimIds(claims, r.p).forEach(function (qid) {
          if (seen[qid]) return; seen[qid] = 1;
          if (principals.length < 14) principals.push({ qid: qid, role: r.role });
        });
      });
      if (!principals.length) return { status: "resolved", isCompany: true, officers: [], url: wdUrl, source: "Wikidata", count: 0 };

      var ents = await getEntities(principals.map(function (p) { return p.qid; }));
      // sanctions + light PEP (from claims) for every principal
      var officers = principals.map(function (p) {
        var e = ents[p.qid];
        var nm = labelOf(e) || "";
        var person = e ? isHuman(e) : true;
        return {
          name: nm, role: p.role, qid: p.qid, isPerson: person,
          sanctions: null,
          pep: person ? lightPep(e, "") : { status: "clear" },
          adverse: { status: "skip" },
          url: "https://www.wikidata.org/wiki/" + p.qid
        };
      }).filter(function (o) { return o.name; });
      (await checkSanctions(officers.map(function (o) { return o.name; }))).forEach(function (s, i) { officers[i].sanctions = s; });

      // Adverse-media news for principals is NOT fetched here — it shares the
      // slow serialized news queue and would freeze the row. Principals are
      // marked "skip"; app.js enriches them in the background after the row shows.
      return { status: "resolved", isCompany: true, officers: officers, url: wdUrl, source: "Wikidata", count: officers.length };
    } catch (err) {
      return { status: "unavailable", isCompany: true, url: "https://www.wikidata.org/wiki/Special:Search?search=" + encodeURIComponent(name) };
    }
  }

  /* ============================================================
     GLEIF (LEI) corporate-ownership chain
     ------------------------------------------------------------
     Free, keyless, CORS-enabled official LEI data. Resolves the
     company's Legal Entity Identifier, then walks its direct &
     ultimate parent and its subsidiaries, and screens each related
     LEGAL ENTITY for sanctions + adverse media. (GLEIF carries
     corporate ownership only — not natural-person UBO.)
     ============================================================ */
  var GLEIF_BASE = "https://api.gleif.org/api/v1/";

  function gleifEntity(rec) {
    var a = rec.attributes || {}, e = a.entity || {};
    return {
      lei: rec.id,
      name: (e.legalName && e.legalName.name) || "",
      jurisdiction: e.jurisdiction || "",
      status: e.status || (a.registration && a.registration.status) || "",
      country: (e.legalAddress && e.legalAddress.country) || ((e.headquartersAddress && e.headquartersAddress.country) || "")
    };
  }

  // Fold full legal-form words (GLEIF spells them out: "Aktiengesellschaft" for
  // AG, "Gesellschaft mit beschränkter Haftung" for GmbH, "Designated Activity
  // Company" for DAC…) so the principal entity matches the query instead of a
  // descriptively-named subsidiary.
  function gleifNorm(s) {
    return norm(s)
      .replace(/\baktiengesellschaft\b/g, "")
      .replace(/\bgesellschaft mit beschrankter haftung\b/g, "")
      .replace(/\bdesignated activity company\b/g, "")
      .replace(/\bpublic limited company\b/g, "")
      .replace(/\bsociete anonyme\b/g, "")
      .replace(/\bsociedad anonima\b/g, "")
      .replace(/\bnaamloze vennootschap\b/g, "")
      .replace(/\s+/g, " ").trim();
  }
  async function gleifFind(name) {
    var url = GLEIF_BASE + "lei-records?filter[fulltext]=" + encodeURIComponent(name) + "&page[size]=15";
    var j = await fetchJson(url, 9000, 2);
    var rows = (j && j.data) || [];
    if (!rows.length) return null;
    var q = gleifNorm(name), qTok = q.split(" ").filter(Boolean).length;
    var cands = [];
    rows.forEach(function (rec) {
      var nm = rec.attributes && rec.attributes.entity && rec.attributes.entity.legalName && rec.attributes.entity.legalName.name;
      if (!nm) return;
      var nn = gleifNorm(nm);
      cands.push({ rec: rec, sc: nameScoreEx(q, nn).score, exact: nn === q ? 0 : 1, tokDiff: Math.abs(nn.split(" ").filter(Boolean).length - qTok), len: nn.length });
    });
    if (!cands.length) return null;
    var bestSc = cands.reduce(function (m, c) { return Math.max(m, c.sc); }, 0);
    if (bestSc < 0.84) return null;   // guard against wrong-company matches
    // Among the strongest name matches, prefer an exact legal-name match, then
    // the entity closest to the query (fewest extra descriptor words / shortest).
    var top = cands.filter(function (c) { return c.sc >= bestSc - 0.06; });
    top.sort(function (a, b) { return a.exact - b.exact || a.tokDiff - b.tokDiff || a.len - b.len || b.sc - a.sc; });
    return top[0].rec;
  }

  async function gleifRelated(lei, rel) {
    try {
      var j = await fetchJson(GLEIF_BASE + "lei-records/" + encodeURIComponent(lei) + "/" + rel, 8000, 1);
      if (!j || !j.data) return [];
      var data = Array.isArray(j.data) ? j.data : [j.data];
      return data.map(gleifEntity).filter(function (x) { return x.name; });
    } catch (e) { return []; }
  }

  async function gleifGraph(name) {
    try {
      var rec = await gleifFind(name);
      if (!rec) return { status: "none" };
      var self = gleifEntity(rec);
      self.sanctions = (await checkSanctions([self.name]))[0];
      var dp = await gleifRelated(self.lei, "direct-parent");
      var up = await gleifRelated(self.lei, "ultimate-parent");
      var kids = await gleifRelated(self.lei, "direct-children");
      var seen = {}; seen[self.lei] = 1;
      var related = [];
      function add(list, role) { list.forEach(function (x) { if (seen[x.lei]) return; seen[x.lei] = 1; if (related.length < 10) { x.relation = role; related.push(x); } }); }
      add(up, "Ultimate parent"); add(dp, "Direct parent"); add(kids, "Subsidiary");
      // sanctions for every related entity. Adverse-media
      // news is NOT fetched here — it is serialized + slow and would freeze the
      // whole row (e.g. CRISIL, which has real subsidiaries). Related entities
      // are marked "news not screened"; the entity's OWN adverse media still
      // streams in via the background enrichment in app.js.
      (await checkSanctions(related.map(function (x) { return x.name; }))).forEach(function (s, i) { related[i].sanctions = s; related[i].adverse = { status: "skip" }; });
      return { status: "resolved", self: self, related: related, url: "https://search.gleif.org/#/record/" + self.lei, source: "GLEIF / LEI" };
    } catch (err) {
      return { status: "unavailable", url: "https://search.gleif.org/#/search/simpleSearch?keyword=" + encodeURIComponent(name) };
    }
  }

  /* ---------- Adverse media: live Google News + Wikipedia ---------- */
  // Broad adverse-term vocabulary (the user's examples + common AML/compliance signals)
  // Whole words, so "fine" does not match "refine" and "probe" not "problem".
  var RISK_RE = /\b(fraud\w*|convict\w*|launder\w*|corrupt\w*|brib\w+|embezzl\w*|sanction(?:s|ed|ing)?|indict\w*|alleg\w+|accus\w+|pleads? guilty|pleaded guilty|guilty|ponzi|scam\w*|scandal\w*|terroris\w+|trafficking|fugitive|arrest\w*|detain\w*|jail\w*|imprison\w*|prison|charged|charges|lawsuits?|sued|sues|litigation|probe[sd]?|investigat\w+|raid(?:s|ed)?|seiz\w+|fined|fines|penalt\w+|misconduct|racketeer\w*|extort\w*|smuggl\w+|tax evasion|insider trading|bankrupt\w*|insolven\w+|disqualified|banned|debarred|summons\w*|warrant|custody|crackdown|wrongdoing|malpractice|forge(?:d|ry)|counterfeit\w*|blacklist\w*|asset freeze)\b/i;
  // Terms appended to the news query to bias toward adverse coverage
  var ADVERSE_QUERY = '(fraud OR allegation OR arrested OR jailed OR investigation OR lawsuit OR sanctions OR corruption OR charged OR convicted OR probe OR penalty OR scandal OR money laundering OR notice OR banned)';

  function gnewsSearchUrl(name) {
    return "https://news.google.com/search?q=" + encodeURIComponent('"' + name + '" ' + ADVERSE_QUERY);
  }
  function relTime(d) {
    if (!d) return "";
    var t = new Date(d).getTime(); if (isNaN(t)) return "";
    var days = Math.floor((Date.now() - t) / 86400000);
    if (days <= 0) return "today"; if (days === 1) return "1 day ago";
    if (days < 30) return days + " days ago"; if (days < 365) return Math.floor(days / 30) + " mo ago";
    return Math.floor(days / 365) + " yr ago";
  }
  // Google News titles end in " - Publisher"; drop only that, not any hyphen.
  function cleanTitle(t, pub) {
    t = (t || "").trim();
    return pub && t.slice(-(pub.length + 3)) === " - " + pub ? t.slice(0, -(pub.length + 3)) : t;
  }
  // Does a headline actually name the subject? Needs the surname / last distinctive
  // word (people) or first distinctive word (companies): either end is accepted.
  function namesSubject(title, name) {
    var t = " " + norm(title) + " ", toks = norm(name).split(" ").filter(function (x) { return x.length > 2; });
    if (!toks.length) return t.indexOf(norm(name)) > -1;
    if (toks.length === 1) return t.indexOf(" " + toks[0] + " ") > -1;
    return t.indexOf(" " + toks[toks.length - 1] + " ") > -1 || t.indexOf(" " + toks[0] + " " + toks[1] + " ") > -1;
  }

  // Offshore leaks, US filings, French and Norwegian registers. null = could not be checked.
  async function records(name) {
    try {
      var r = await withTimeout(fetch("/api/records", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: name.slice(0, 200) }) }), 15000);
      return r.ok ? await r.json() : null;
    } catch (e) { return null; }
  }

  // News goes through /api/news on this site. Requests are serialized so a batch
  // does not trip upstream or per-visitor limits. null = could not be checked.
  var newsQueue = Promise.resolve();
  function fetchNews(name, mode) {
    var run = newsQueue.then(function () { return fetchNewsNow(name, mode); });
    newsQueue = run.then(function () { return sleep(150); }, function () { return sleep(150); });
    return run;
  }
  async function fetchNewsNow(name, mode) {
    for (var attempt = 0; attempt < 3; attempt++) {
      try {
        var r = await withTimeout(fetch("/api/news", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: name, mode: mode }) }), 20000);
        if (r.ok) {
          var j = await r.json();
          return (j.items || []).map(function (it) {
            return { title: cleanTitle(it.title, it.domain), raw: it.title, snippet: "", url: it.url, domain: it.domain, date: it.date, source: j.source };
          });
        }
        if (r.status === 429) { await sleep(8000 * (attempt + 1)); continue; }
        if (r.status < 500) return null;
      } catch (e) {}
      await sleep(600 * (attempt + 1));
    }
    return null;
  }

  async function adverse(name) {
    var searchUrl = gnewsSearchUrl(name);
    var items = await fetchNews(name, "adverse");

    if (items) {
      // Headlines came from a query already biased to adverse terms. Prioritise
      // ones whose headline explicitly contains a risk word, but keep the rest
      // as supporting coverage so the user always sees the actual articles.
      // A hit needs a risk word AND the subject in the same headline. The query is
      // already biased to risk words, so anything looser flags nearly everyone.
      var isHit = function (it) { return RISK_RE.test(it.title) && namesSubject(it.title, name); };
      var flagged = items.filter(isHit);
      var others = items.filter(function (it) { return !isHit(it); });
      var ranked = flagged.concat(others);
      if (flagged.length) {
        return {
          status: "hit",
          summary: flagged.length + " recent news item(s) link \u201c" + name + "\u201d to adverse coverage \u2014 allegations, legal action, sanctions or similar.",
          articles: ranked.slice(0, 6).map(function (it) { return { title: it.title, snippet: it.snippet, url: it.url, domain: it.domain, when: relTime(it.date), adverse: isHit(it) }; }),
          url: searchUrl, source: items[0].source
        };
      }
      // News worked but nothing explicitly adverse — still surface what we found.
      return { status: "clear", url: searchUrl, source: items.length ? items[0].source : "Google News", checked: items.length,
        articles: ranked.slice(0, 4).map(function (it) { return { title: it.title, snippet: it.snippet, url: it.url, domain: it.domain, when: relTime(it.date), adverse: false }; }) };
    }

    // News fetch unavailable -> fall back to Wikipedia, else ask user to open the live search
    try {
      var r = await withTimeout(fetch("https://en.wikipedia.org/api/rest_v1/page/summary/" + encodeURIComponent(name.replace(/\s+/g, "_")), { headers: { "Accept": "application/json" } }), 6000);
      if (r.ok) {
        var j2 = await r.json();
        if (j2.extract && j2.type === "standard") {
          var m = j2.extract.match(RISK_RE);
          if (m) {
            return {
              status: "hit",
              summary: j2.extract.length > 320 ? j2.extract.slice(0, 317) + "\u2026" : j2.extract,
              articles: j2.content_urls && j2.content_urls.desktop ? [{ title: "Wikipedia: " + (j2.title || name), url: j2.content_urls.desktop.page, domain: "wikipedia.org", when: "" }] : [],
              url: searchUrl, source: "Wikipedia"
            };
          }
        }
      }
    } catch (e) {}

    // Couldn't auto-fetch news in this browser — never claim "No"; prompt the live check.
    return { status: "unavailable", url: searchUrl };
  }

  window.Sources = {
    pep: pep, sanctions: sanctions, ensureSanctions: ensureSanctions,
    sanctionsMeta: function () { return sMeta; }, adverse: adverse, norm: norm,
    companyGraph: companyGraph, gleifGraph: gleifGraph, plannedLists: "90+",
    pepMeta: function () { return pMeta; }, ensurePeps: ensurePeps,
    tierOf: tierOf, watchMeta: function () { return wMeta; }, watch: watch, search: searchNames, _test: { index: addEntry, search: search, watchIndex: watchIndex, setWatchMeta: function (m) { wMeta = m; }, eachRow: eachRow, setMeta: function (m) { sMeta = m; }, PEP_HINT: PEP_HINT, RISK_RE: RISK_RE, namesSubject: namesSubject },
    check: check, records: records,
    // used by netlify/lib: build an index, and match against a prebuilt one
    _engine: {
      buildSanctions: function () { return loadSanctions(true); }, buildPeps: ensurePeps, buildWatch: buildWatch, match: matchLocal, search: search,
      dump: function (kind) { return { sanctions: sancIndex, watch: watchIndex, pep: pepIndex }[kind]; },
      mount: function (kind, store, meta) {
        if (kind === "pep") { pepStore = store; pMeta = meta; }
        else if (kind === "watch") { watchStore = store; wMeta = meta; }
        else { sancStore = store; sMeta = meta; }
      }
    },
    nameScoreEx: nameScoreEx, soundex: soundex, translit: translit
  };
})();
