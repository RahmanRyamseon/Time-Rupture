/* ============================================================
   Compliance Screener — UI (live free-source screening)
   ============================================================ */
(function () {
  "use strict";

  var state = { results: [], filtered: [], fileName: "", filterRisk: "all", search: "", run: null };
  function $(id) { return document.getElementById(id); }

  /* ============================================================
     History (localStorage)
     ------------------------------------------------------------
     Every full check is saved with a reference number, times, the
     list versions, each result and decision. A reviewer name is
     optional and asked for only where a decision is recorded.
     ============================================================ */
  var LS_ANALYST = "cs_analyst_v1";
  var LS_LOG = "cs_screening_log_v1";

  function getAnalyst() { try { return localStorage.getItem(LS_ANALYST) || ""; } catch (e) { return ""; } }
  function setAnalyst(v) { try { localStorage.setItem(LS_ANALYST, v || ""); } catch (e) {} }

  function loadLog() { try { return JSON.parse(localStorage.getItem(LS_LOG) || "[]"); } catch (e) { return []; } }
  function saveLog(log) {
    // Never trim: an audit log must not lose runs silently. A full store warns instead.
    try { localStorage.setItem(LS_LOG, JSON.stringify(log)); }
    catch (e) { toast("The history is full, so this run was NOT saved. Download the history, clear it, then run again."); }
  }
  function upsertRun(run) {
    var log = loadLog();
    var i = log.findIndex(function (r) { return r.refId === run.refId; });
    if (i >= 0) log[i] = run; else log.push(run);
    saveLog(log);
  }

  function pad(n, w) { n = "" + n; while (n.length < w) n = "0" + n; return n; }
  function makeRefId(d) {
    d = d || new Date();
    var rnd = Math.random().toString(36).slice(2, 6).toUpperCase();
    return "SCR-" + d.getFullYear() + pad(d.getMonth() + 1, 2) + pad(d.getDate(), 2) + "-" + pad(d.getHours(), 2) + pad(d.getMinutes(), 2) + "-" + rnd;
  }
  function fmtTs(t) {
    if (!t) return "—";
    var d = new Date(t); if (isNaN(d.getTime())) return "—";
    return d.toLocaleString(undefined, { year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  }
  function fmtDate(t) {
    if (!t) return "—";
    var d = new Date(t); if (isNaN(d.getTime())) return "—";
    return d.toLocaleString(undefined, { year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", timeZoneName: "short" });
  }

  function watchOf(r) { return r.watch ? r.watch.status : "none"; }   // runs saved before this check existed have none
  // a check failed or is still running, so "nothing found" would be untrue
  function notChecked(r) {
    return !!r.running || r.sanctions.status === "unavailable" || watchOf(r) === "unavailable" || r.pep.status === "unavailable" || r.adverse.status === "unavailable";
  }
  // a result carries a screening signal that an analyst must dispose of
  function hasSignal(r) {
    if (r.sanctions.status === "hit" || r.sanctions.status === "possible" || watchOf(r) === "possible" ||
      r.pep.status === "hit" || r.pep.status === "rca" || r.adverse.status === "hit") return true;
    if (notChecked(r)) return true;                    // an unchecked name still needs a person
    var g = selfGleifSanc(r);
    if (g === "hit" || g === "possible") return true;   // entity's own LEI legal name on a list
    return officerAgg(r).flagged > 0;
  }

  // ---- corporate principals (UBO / owners / directors / officers) ----
  // Should this entry be expanded into its ownership graph? We attempt it unless
  // the row is explicitly a natural person. companyGraph() self-aborts (returns
  // isCompany:false) the moment Wikidata resolves the name to a human, so
  // attempting on an unlabelled name is cheap and correct.
  function shouldTryCompany(e) {
    var t = (e.type || "").toLowerCase();
    if (/individual|person|natural|politician|\bpep\b|\bubo\b|director|officer|shareholder/.test(t)) return false;
    return true;
  }
  // Heuristic: does this row read as a company (used only for display hints)?
  function looksLikeCompany(e) {
    var t = (e.type || "").toLowerCase();
    if (/individual|person|natural|\bubo\b|director|officer|shareholder|politician/.test(t)) return false;
    if (/compan|corp|entity|organi[sz]ation|business|\bfirm\b|\bbank\b|\bfund\b|\btrust\b|llc|\bltd\b|\binc\b|gmbh|plc|holding|group|\bllp\b/.test(t)) return true;
    // no usable type -> infer from a corporate suffix in the name
    return /\b(ltd|llc|inc|co|corp|corporation|company|limited|plc|gmbh|s\.?a|ag|jsc|oao|pjsc|fze|dmcc|llp|holdings?|group|partners|capital|industries|enterprises?|trading|bank|sarl|bv|nv|pte|spa|srl|oyj|asa)\b/i.test(e.name || "");
  }
  // Aggregate the worst findings across a company's screened related parties
  // — Wikidata owners/officers AND GLEIF parent/subsidiary legal entities.
  function flagItem(it) {
    var f = false, s = false, sp = false, p = false, adv = false;
    if (it.sanctions) { if (it.sanctions.status === "hit") { s = true; f = true; } else if (it.sanctions.status === "possible") { sp = true; f = true; } }
    if (it.pep && it.pep.status === "hit") { p = true; f = true; }
    if (it.adverse && it.adverse.status === "hit") { adv = true; f = true; }
    it._flag = f;
    return { f: f, s: s, sp: sp, p: p, adv: adv };
  }
  function officerAgg(r) {
    var a = { sanctionHit: false, sanctionPossible: false, pep: false, adverse: false, flagged: 0, total: 0, ownerTotal: 0, gleifTotal: 0 };
    var ofs = (r.company && r.company.officers) || [];
    ofs.forEach(function (o) {
      var x = flagItem(o); a.total++; a.ownerTotal++; if (x.f) a.flagged++;
      if (x.s) a.sanctionHit = true; if (x.sp) a.sanctionPossible = true; if (x.p) a.pep = true; if (x.adv) a.adverse = true;
    });
    if (r.gleif && r.gleif.status === "resolved") {
      // NOTE: the entity's own LEI record (r.gleif.self) is NOT a principal — it
      // IS the entity. Its sanction match drives the entity's OWN ranking via
      // selfGleifSanc()/ownSanction()/scoreRisk(), not this principal aggregate.
      (r.gleif.related || []).forEach(function (g) {
        var x = flagItem(g); a.total++; a.gleifTotal++; if (x.f) a.flagged++;
        if (x.s) a.sanctionHit = true; if (x.sp) a.sanctionPossible = true; if (x.adv) a.adverse = true;
      });
    }
    return a;
  }
  var DISPOSITIONS = {
    pending: { label: "Pending review", cls: "d-pending" },
    confirmed: { label: "Confirmed match", cls: "d-confirmed" },
    escalated: { label: "Escalated", cls: "d-escalated" },
    false_positive: { label: "False positive", cls: "d-false" },
    cleared: { label: "Cleared", cls: "d-cleared" },
    no_match: { label: "No match", cls: "d-none" }
  };

  /* ---------- toast ---------- */
  var toastTimer = null;
  function toast(msg) {
    var el = document.getElementById("toast");
    if (!el) { el = document.createElement("div"); el.id = "toast"; el.className = "toast"; document.body.appendChild(el); }
    el.innerHTML = '<span class="toast-msg">' + esc(msg) + "</span>";
    el.classList.add("show");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("show"); }, 7000);
  }
  /* ---------- risk scoring + match confidence ---------- */
  // The entity's OWN sanction status from its GLEIF/LEI record. GLEIF carries the
  // official legal-name spelling that a raw input often misses, so a clear input
  // can still resolve to a sanctioned legal entity — and that must update the
  // entity's OWN ranking, not a principal's.
  function selfGleifSanc(r) {
    if (r && r.gleif && r.gleif.status === "resolved" && r.gleif.self && r.gleif.self.sanctions) {
      return r.gleif.self.sanctions.status; // "hit" | "possible" | "clear" | "unavailable"
    }
    return null;
  }
  // The entity's own sanction status = worst of (input-name screen, LEI legal-name screen).
  function ownSanction(r) {
    var s = r.sanctions.status, g = selfGleifSanc(r);
    if (s === "hit" || g === "hit") return "hit";
    if (s === "possible" || g === "possible") return "possible";
    if (s === "unavailable") return "unavailable";
    return "clear";
  }
  function scoreRisk(r) {
    var a = officerAgg(r);
    var own = ownSanction(r);
    if (own === "hit" || a.sanctionHit) return "High";
    if (r.pep.status === "hit" && r.adverse.status === "hit") return "High";
    if (a.pep && a.adverse) return "High";                          // owner/officer is a PEP AND in adverse media
    if (own === "possible" || a.sanctionPossible || own === "unavailable" || watchOf(r) === "possible") return "Review";  // fuzzy/phonetic near-match
    if (r.pep.status === "hit" || r.pep.status === "rca" || r.adverse.status === "hit" || a.pep || a.adverse) return "Medium";  // RCAs + flagged principals get PEP-equivalent scrutiny (FATF)
    if (notChecked(r)) return "Review";               // couldn't complete the check
    return "Low";
  }
  // 0–100 confidence in the STRONGEST match found (drives the score column).
  function matchConfidence(r) {
    var c = 0;
    if (r.sanctions.status === "hit" || r.sanctions.status === "possible") c = Math.max(c, Math.round((r.sanctions.score || 0) * 100));
    if (watchOf(r) === "possible") c = Math.max(c, Math.round((r.watch.score || 0) * 100));
    var gSelf = selfGleifSanc(r);
    if (gSelf === "hit") c = Math.max(c, 90);                     // entity's canonical LEI legal name on a list
    else if (gSelf === "possible") c = Math.max(c, 80);
    if (r.pep.status === "hit") c = Math.max(c, 90);              // Wikidata identity + office held
    if (r.pep.status === "rca") c = Math.max(c, 75);             // identity + documented relation to a PEP
    if (r.adverse.status === "hit") c = Math.max(c, 70);          // corroborating adverse coverage
    var a = officerAgg(r);
    if (a.sanctionHit) c = Math.max(c, 90);                       // a sanctioned owner/officer
    if (a.sanctionPossible) c = Math.max(c, 80);
    if (a.pep) c = Math.max(c, 75);                              // a PEP among the principals
    if (a.adverse) c = Math.max(c, 65);
    return c;
  }
  function categories(r) {
    var out = [];
    if (ownSanction(r) === "hit" || ownSanction(r) === "possible") out.push("Sanctions");
    if (watchOf(r) === "possible") out.push("Watchlist");
    if (r.pep.status === "hit") out.push("PEP");
    if (r.pep.status === "rca") out.push("PEP-linked (RCA)");
    if (r.adverse.status === "hit") out.push("Adverse Media");
    var a = officerAgg(r);
    if (a.sanctionHit || a.sanctionPossible) out.push("Sanctioned principal");
    if (a.pep) out.push("PEP principal");
    if (a.adverse) out.push("Adverse-media principal");
    return out;
  }

  /* ---------- screen one entry against live sources ---------- */
  function rescore(r) {
    r.risk = scoreRisk(r);
    r.confidence = matchConfidence(r);
    r.categories = categories(r);
    // don't override a disposition the analyst has already set
    if (!r.reviewedAt) r.disposition = hasSignal(r) ? "pending" : "no_match";
  }

  /* ---------- countries, birth dates ---------- */
  var regionNames = null;
  try { regionNames = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" }); } catch (e) {}
  function countryName(c) {
    var up = (c || "").toUpperCase(), n = null;
    try { n = regionNames && /^[A-Z]{2}$/.test(up) && regionNames.of(up); } catch (e) {}
    return n || { SU: "Soviet Union", CSHH: "Czechoslovakia", DD: "East Germany", YUCS: "Yugoslavia" }[up] || up;
  }
  var countryList = null;
  function countries() {                              // [[code, name]], current codes only
    if (countryList) return countryList;
    countryList = [];
    for (var i = 0; i < 676; i++) {
      var c = String.fromCharCode(65 + Math.floor(i / 26), 65 + i % 26), n = null;
      try { if (Intl.getCanonicalLocales("und-" + c)[0] === "und-" + c) n = regionNames.of(c); } catch (e) {}
      if (n && !/^(EU|EZ|UN|ZZ|QO|XA|XB|AC|CP|CQ|DG|EA|IC|TA)$/.test(c)) countryList.push([c.toLowerCase(), n]);
    }
    return countryList.sort(function (a, b) { return a[1].localeCompare(b[1]); });
  }
  function countryCode(v) {                           // from a spreadsheet cell: code or name
    v = (v == null ? "" : String(v)).trim().toLowerCase(); if (!v) return "";
    var alias = { uk: "gb", usa: "us", uae: "ae", ksa: "sa", russia: "ru", "south korea": "kr", "north korea": "kp", turkey: "tr" }[v];
    if (alias) return alias;
    var hit = countries().find(function (c) { return c[0] === v || c[1].toLowerCase() === v; });
    return hit ? hit[0] : "";
  }
  // "1975", "1975-03-21", "21/03/1975" or an Excel date number -> "YYYY" or "YYYY-MM-DD"
  function readDob(v) {
    if (v == null || v === "") return "";
    if (v instanceof Date) return isNaN(v) ? "" : v.toISOString().slice(0, 10);
    var s = String(v).trim(), n = Number(s), m;
    if (/^\d{4}$/.test(s)) return n >= 1850 && n <= 2100 ? s : "";
    if (/^\d+(\.\d+)?$/.test(s)) return n > 3000 && n < 60000 ? new Date(Math.floor(n - 25569) * 864e5).toISOString().slice(0, 10) : "";
    if ((m = s.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/))) return m[1] + "-" + pad(m[2], 2) + "-" + pad(m[3], 2);
    // 03/04/1975 is March or April depending on the country, so only the year is certain
    return (m = s.match(/\b(\d{4})\b/)) ? m[1] : "";
  }
  // Does a listed record carry this birth date? "same", "year", "differs", or "" when nothing can be said.
  function dobCheck(dob, rec) {
    if (!dob || !rec || !rec.dob) return "";
    var best = "differs";
    rec.dob.split(";").forEach(function (d) {
      if (d === dob && d.length > 4) best = "same";
      else if (best !== "same" && Math.abs(+d.slice(0, 4) - +dob.slice(0, 4)) <= 1) best = "year";
    });
    return best === "differs" && rec.undated ? "" : best;   // another record of this name has no date
  }
  // A listed birth date that differs lowers a match to "possible". It never clears it.
  function applyDob(m, dob) {
    if (!m || (m.status !== "hit" && m.status !== "possible")) return m;
    var d = dobCheck(dob, m);
    if (!d) return m;
    m = Object.assign({}, m, { dobCheck: d });
    var rival = (m.others || []).some(function (o) { return o.score >= 0.92 && dobCheck(dob, o) !== "differs"; });
    if (d === "differs" && m.status === "hit" && !rival) m.status = "possible";
    return m;
  }

  // Core screen: sanctions, watchlists and PEP registers, answered in one batch. PEP detail,
  // ownership and news stream in afterwards, so rows appear at once.
  async function screenEntry(e, opts) {
    var got = (await window.Sources.check([e.name], false, opts.min))[0];   // already fetched for the whole run
    var sanc = applyDob(got.sanctions, e.dob), watch = applyDob(got.watch || { status: "unavailable" }, e.dob);
    // wanted and debarment lists kept in the sanctions index belong in the watchlist column
    if (sanc.tier === "watch") {
      if (watch.status !== "possible" || sanc.score > watch.score) watch = Object.assign({}, sanc, { others: (sanc.others || []).concat(watch.others || []) });
      sanc = { status: "clear", url: sanc.url, asOf: sanc.asOf };
    }
    var pep = { status: "checking" };
    if (!opts.pep) pep = got.pep ? { status: "hit", position: "On PEP register: " + got.pep.lists.join(", "), detail: "Listed as " + got.pep.matched + "." } : { status: "clear", registerOnly: true };
    var r = { name: e.name, type: e.type || "", dob: e.dob || "", country: e.country || "", pep: pep, sanctions: sanc, watch: watch, adverse: { status: opts.news ? "checking" : "skipped" }, company: null, gleif: null, running: true, id: Math.random().toString(36).slice(2) };
    r.reviewer = "";
    r.reviewedAt = null;
    r.note = "";
    rescore(r);
    return r;
  }

  // Background enrichment for one row. The three lookups do not depend on each other.
  async function enrichRow(r, opts, principalLimit) {
    function done() { rescore(r); scheduleResultsRender(); }
    async function step(on, key, fn, fallback) {
      if (!on) return;
      try { r[key] = await fn(r.name); } catch (e) { r[key] = fallback; }
      done();
    }
    var own = opts.own && shouldTryCompany(r);
    await Promise.all([
      step(opts.pep, "pep", window.Sources.pep, { status: "unavailable" }),
      step(own, "company", window.Sources.companyGraph, null),
      step(own, "gleif", window.Sources.gleifGraph, null),
      step(opts.news, "adverse", window.Sources.adverse, { status: "unavailable" })
    ]);
    // news for the owners, officers and related companies
    var principals = [];
    if (opts.news) {
      if (r.company && r.company.officers) principals = principals.concat(r.company.officers.slice(0, principalLimit));
      if (r.gleif && r.gleif.related) principals = principals.concat(r.gleif.related.slice(0, principalLimit));
      principals = principals.filter(function (p) { return p && p.name && p.adverse && p.adverse.status === "skip"; });
    }
    var next = 0;
    async function worker() {
      while (next < principals.length) {
        var p = principals[next++];
        try { p.adverse = await window.Sources.adverse(p.name); } catch (e) { p.adverse = { status: "unavailable" }; }
        done();
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    r.running = false;
    done();
  }

  /* ---------- run a batch ---------- */
  // Coalesce many quick result updates into one render per animation frame.
  var _renderQueued = false;
  function scheduleResultsRender() {
    if (_renderQueued) return;
    _renderQueued = true;
    requestAnimationFrame(function () {
      _renderQueued = false;
      if (state.view === "resultsView") renderResults();
      // keep an open detail panel in step, unless someone is typing in it
      var dr = $("drawer");
      if (dr.classList.contains("open") && !dr.querySelector("textarea:focus, input:focus") && !($("dispNote") && $("dispNote").value !== $("dispNote").defaultValue)) {
        var cur = state.results.find(function (x) { return x.id === state.activeId; });
        if (cur) fillDrawer(cur);
      }
    });
  }
  async function screenEntries(entries, opts) {
    show("progressView");
    var bar = document.querySelector("#progressBar > div"), txt = $("progressText");
    bar.style.width = "4%";
    txt.textContent = "Checking sanctions, watchlists and PEP registers\u2026";
    // names checked, or lists downloaded when the server index is unavailable
    window.Sources.onProgress = function (done, total, what) {
      if (!total) return;
      bar.style.width = Math.max(4, Math.round(done / total * 92)) + "%";
      txt.textContent = what === "names" ? "Checked " + done + " of " + total + " names\u2026" : "Downloading the lists: " + done + " of " + total + "\u2026";
    };
    try { await window.Sources.check(entries.map(function (e) { return e.name; }), true, opts.min); }
    catch (e) {
      go("check");
      toast("The check could not be completed, so nothing was screened. Please try again.");
      return;
    }
    finally { window.Sources.onProgress = null; }
    refreshSourceUI();
    var meta = window.Sources.sanctionsMeta(), wm = window.Sources.watchMeta();
    function brief(l) { return { label: l.label, count: l.count, asOf: l.asOf, lastChange: l.lastChange, jurisdiction: l.jurisdiction, authority: l.authority }; }

    var startedAt = Date.now();
    state.run = {
      refId: makeRefId(new Date(startedAt)),
      analyst: getAnalyst(),
      startedAt: startedAt,
      finishedAt: null,
      fileName: state.fileName || "typed name",
      options: opts,
      listSource: meta.source || "unavailable",
      listAsOf: meta.asOf || null,
      listVersion: meta.version || null,
      listCount: meta.designations || meta.count || 0,
      listLoaded: !!meta.loaded,
      watchLoaded: !!wm.loaded, watchAsOf: wm.retrievedAt || null, watchLists: (wm.lists || []).length,
      lists: (meta.lists || []).map(brief),
      listsFailed: (meta.failed || []).concat(wm.failed || []),
      total: entries.length,
      entries: []
    };
    state.results = []; state.search = ""; state.filterRisk = "all";
    $("searchInput").value = "";
    state.screening = true;
    state.pending = entries.map(function (e) { return e.name; });
    go("results");

    var idx = 0, jobs = [], limit = entries.length > 3 ? 5 : 40;
    async function worker() {
      while (idx < entries.length) {
        var e = entries[idx++];
        try {
          var r = await screenEntry(e, opts);
          state.results.push(r);
          jobs.push(enrichRow(r, opts, limit));
        } catch (err) { console.warn("Row failed:", err); }
        var pi = state.pending.indexOf(e.name); if (pi > -1) state.pending.splice(pi, 1);
        scheduleResultsRender();
      }
    }
    var ws = []; for (var k = 0; k < Math.min(8, entries.length); k++) ws.push(worker());
    await Promise.all(ws);

    var order = { High: 0, Review: 1, Medium: 2, Low: 3 };
    function byRisk(a, b) { return order[a.risk] - order[b.risk]; }
    // hold on to THIS run: another one may be opened while lookups finish
    var myRun = state.run, myResults = state.results;
    myResults.sort(byRisk);
    state.screening = false; state.pending = [];
    myRun.finishedAt = Date.now();
    myRun.entries = myResults;
    upsertRun(myRun);
    if (state.view === "resultsView") renderResults();
    if (myResults.length === 1 && state.run === myRun && state.view === "resultsView") openDrawer(myResults[0]);

    // when the background lookups finish, re-sort once and save the run
    Promise.all(jobs).then(function () {
      myResults.sort(byRisk);
      upsertRun(myRun);
      if (state.view === "resultsView" && state.run === myRun) renderResults();
    });
  }

  /* ---------- file parsing (the NAMES to check) ---------- */
  function parseFile(file, opts) {
    state.fileName = file.name;
    var reader = new FileReader();
    reader.onload = function (e) {
      var rows;
      try {
        var wb;
        if (/\.csv$/i.test(file.name)) {
          // decode ourselves: SheetJS reads a CSV with no byte-order mark as Latin-1
          var text;
          try { text = new TextDecoder("utf-8", { fatal: true }).decode(e.target.result); }
          catch (x) { text = new TextDecoder("windows-1252").decode(e.target.result); }
          wb = XLSX.read(text, { type: "string", raw: true });
        } else wb = XLSX.read(e.target.result, { type: "array" });
        rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, blankrows: false });
      } catch (err) { toast("That file could not be read. Please upload a .csv or .xlsx file."); return; }
      var parsed = extractEntries(rows);
      if (!parsed.length) { toast("No names found. Put the names in a column with the heading \"name\"."); return; }
      screenEntries(parsed, opts);
    };
    reader.readAsArrayBuffer(file);
  }
  function extractEntries(rows) {
    if (!rows.length) return [];
    var header = Array.from(rows[0], function (h) { return (h == null ? "" : h).toString().toLowerCase(); });
    function find(re, not) { return header.findIndex(function (h) { return re.test(h) && !(not && not.test(h)); }); }
    var other = /type|category|kind|birth|dob|country|nation/;
    var nameCol = find(/name/, other), typeCol = find(/type|category|kind/), dobCol = find(/birth|\bdob\b|born/), cCol = find(/country|nation/);
    if (nameCol < 0) nameCol = find(/company|entity|individual|party|subject/, other);
    var start = 1; if (nameCol < 0) { nameCol = 0; start = 0; typeCol = dobCol = cCol = -1; }
    var out = [];
    for (var i = start; i < rows.length; i++) {
      var name = rows[i][nameCol];
      if (name == null || name.toString().trim() === "") continue;
      out.push({ name: name.toString().trim().slice(0, 300), type: typeCol > -1 ? (rows[i][typeCol] || "").toString().trim() : "",
        dob: dobCol > -1 ? readDob(rows[i][dobCol]) : "", country: cCol > -1 ? countryCode(rows[i][cCol]) : "" });
    }
    return out;
  }

  /* ---------- render ---------- */
  function esc(s) { return (s == null ? "" : s.toString()).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  // Links come from news feeds and open data: only http(s) may become an href.
  function safeUrl(u) { return /^https?:\/\//i.test(u || "") ? esc(u) : "#"; }

  function badge(status, hitLabel, level) {
    if (status === "hit") return '<span class="badge hit-' + level + '"><span class="d"></span>' + hitLabel + "</span>";
    if (status === "rca") return '<span class="badge rca"><span class="d"></span>PEP-linked</span>';
    if (status === "possible") return '<span class="badge poss"><span class="d"></span>Possible</span>';
    if (status === "checking") return '<span class="news-checking">checking\u2026</span>';
    if (status === "unavailable") return '<span class="badge chk">Not checked</span>';
    if (status === "skipped") return '<span class="badge no">Off</span>';
    if (status === "none") return '<span class="badge no">\u2014</span>';
    return '<span class="badge no">Nothing found</span>';
  }
  function dispCell(r) { return r.running && !r.reviewedAt ? '<span class="news-checking">checking\u2026</span>' : dispBadge(r.disposition); }
  function dispBadge(d) {
    var info = DISPOSITIONS[d] || DISPOSITIONS.pending;
    return '<span class="disp ' + info.cls + '">' + info.label + "</span>";
  }

  function applyFilters() {
    var q = state.search.toLowerCase();
    state.filtered = state.results.filter(function (r) {
      if (state.filterRisk !== "all" && r.risk !== state.filterRisk) return false;
      if (q && r.name.toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }

  function renderResults() {
    var rm = $("runMeta"), run = state.run;
    if (run) {
      rm.textContent = [run.refId, run.fileName, fmtTs(run.startedAt), run.listLoaded ? "lists dated " + fmtDay(run.listAsOf) : "sanctions lists not loaded", run.analyst ? "by " + run.analyst : ""].filter(Boolean).join(" \u00b7 ");
      var bad = [];
      if (!run.listLoaded) bad.push("The sanctions lists did not load, so no name is marked clear.");
      if (run.watchLoaded === false) bad.push("The wanted, debarment and regulator lists did not load for this run.");
      if ((run.listsFailed || []).length) bad.push("Not loaded: " + run.listsFailed.join("; ") + ".");
      if (run.options) {
        var off = [["pep", "live political links"], ["own", "company owners"], ["news", "news"], ["rec", "background records"]].filter(function (o) { return run.options[o[0]] === false; }).map(function (o) { return o[1]; });
        if (off.length) bad.push("Turned off for this run: " + off.join(", ") + ".");
      }
      $("sourceBanner").textContent = bad.join(" "); $("sourceBanner").hidden = !bad.length;
    }
    var c = { High: 0, Medium: 0, Low: 0, Review: 0 };
    state.results.forEach(function (r) { c[r.risk]++; });
    var pend = state.screening ? state.pending.length : 0;
    $("statTotal").textContent = pend ? state.results.length + "/" + (state.results.length + pend) : state.results.length;
    $("statHigh").textContent = c.High; $("statMed").textContent = c.Medium; $("statLow").textContent = c.Low; $("statReview").textContent = c.Review;
    document.querySelectorAll("#tally button").forEach(function (b) { b.setAttribute("aria-pressed", b.dataset.risk === state.filterRisk); });
    renderTable();
  }

  function adverseCell(r) {
    if (r.adverse.status === "clear") return '<a class="cell-link" target="_blank" rel="noopener" href="' + safeUrl(r.adverse.url) + '">Read news</a>';   // never claim "No"
    return badge(r.adverse.status, "Found", "med");
  }
  function detectedType(r) {
    if (r.type) return r.type;
    return (r.company && r.company.isCompany) || (r.gleif && r.gleif.status === "resolved") ? "Company" : "";
  }
  function subLine(r) {
    var bits = [detectedType(r), r.dob ? "born " + r.dob : "", r.country ? countryName(r.country) : ""], a = officerAgg(r);
    if (a.total) bits.push(a.total + " linked part" + (a.total === 1 ? "y" : "ies") + (a.flagged ? ", " + a.flagged + " flagged" : ""));
    return bits.filter(Boolean).map(esc).join(" \u00b7 ");
  }
  function renderTable() {
    applyFilters();
    var tb = $("resultsBody"), pending = state.screening ? state.pending : [], keep = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.open : "";
    $("resultCount").textContent = state.filtered.length + " of " + state.results.length + " shown" + (pending.length ? ", " + pending.length + " still to check" : "");
    if (!state.filtered.length && !pending.length) { tb.innerHTML = '<tr><td colspan="8" class="empty">Nothing matches this filter.</td></tr>'; return; }
    tb.innerHTML = state.filtered.map(function (r) {
      var w = r.watch || { status: "none" };
      return '<tr data-row="' + esc(r.id) + '"><td class="c-name"><button type="button" class="rowname" data-open="' + esc(r.id) + '">' + esc(r.name) + "</button><small>" + subLine(r) + "</small></td>" +
        '<td data-l="Overall"><span class="risk ' + r.risk + '">' + riskLabel(r) + "</span></td>" +
        '<td data-l="Sanctions">' + badge(r.sanctions.status, "Match", "high") + "</td>" +
        '<td data-l="Watchlists">' + badge(w.status, "Match", "med") + "</td>" +
        '<td data-l="PEP">' + badge(r.pep.status, "PEP", "med") + "</td>" +
        '<td data-l="News">' + adverseCell(r) + "</td>" +
        '<td data-l="Best match" class="num">' + (hasSignal(r) && r.confidence ? r.confidence + "%" : "\u2014") + "</td>" +
        '<td data-l="Decision">' + dispCell(r) + "</td></tr>";
    }).join("") + (state.filterRisk === "all" && !state.search ? pending.slice(0, 30).map(function (nm) {
      return '<tr class="wait"><td class="c-name">' + esc(nm) + '</td><td colspan="7">checking\u2026</td></tr>';
    }).join("") : "");
    if (keep) { var b = tb.querySelector('[data-open="' + keep + '"]'); if (b) b.focus({ preventScroll: true }); }   // the table is rebuilt while lookups finish
  }
  function riskLabel(r) { return r.risk === "Review" ? (r.running ? "Checking" : "Review") : r.risk; }

  // Some lists give a page of reasons: show the start, keep the rest one tap away.
  function longText(t) {
    t = (t || "").trim(); if (t.length < 320) return esc(t);
    var at = t.lastIndexOf(" ", 260);
    return esc(t.slice(0, at)) + '\u2026<details class="more"><summary>Full text</summary>' + esc(t) + "</details>";
  }

  /* ---------- drawer ---------- */
  function srcLink(url, label) { return url ? ' <a class="news-btn" target="_blank" rel="noopener" href="' + safeUrl(url) + '">' + label + "</a>" : ""; }

  function matchTypeLabel(t) {
    return { exact: "Exact match", "near-exact": "Near-exact (typo-tolerant)", phonetic: "Phonetic match (Soundex)", "phonetic/fuzzy": "Phonetic + fuzzy", fuzzy: "Fuzzy (edit-distance)" }[t] || "Fuzzy";
  }

  function chipClass(c) {
    if (c === "Sanctions" || c === "Sanctioned principal") return "c-sanc";
    if (c === "PEP" || c === "PEP-linked (RCA)" || c === "PEP principal") return "c-pep";
    if (c === "Adverse Media" || c === "Adverse-media principal") return "c-adv";
    return "c-none";
  }

  // mini badge for a single principal's finding in one category
  function ofcTag(label, status, tone) {
    if (status === "hit") return '<span class="mb mb-' + tone + '">' + label + "</span>";
    if (status === "possible") return '<span class="mb mb-poss">' + label + "?</span>";
    return "";
  }
  function officersBlock(r) {
    if (!r.company || r.company.status === "none") return "";
    var co = r.company;
    var html = '<div class="finding"><div class="ftop"><span class="ftitle">Ownership &amp; control \u2014 UBO / directors / officers</span>';
    if (co.status === "resolved") {
      var a = officerAgg(r);
      html += a.flagged
        ? '<span class="badge hit-high"><span class="d"></span>' + a.flagged + " of " + a.total + " flagged</span>"
        : '<span class="badge no"><span class="d"></span>' + a.total + " screened</span>";
    }
    html += "</div>";
    if (co.status === "unavailable") {
      html += '<div class="fbody">The ownership graph could not be retrieved this time. Check the company\u2019s owners and directors directly:</div>' +
        '<div class="news-links">' + srcLink(co.url, "Search corporate data").trim() + "</div></div>";
      return html;
    }
    var ofs = co.officers || [];
    if (!ofs.length) {
      html += '<div class="fbody">No owners, directors or officers were found for this company in open data. This is common for private companies \u2014 use a corporate registry for legal UBO.</div>' +
        '<div class="news-links">' + srcLink(co.url, "Open company record").trim() + "</div></div>";
      return html;
    }
    html += '<div class="fbody">Each owner, director and officer below was screened in their own right. The company inherits the highest risk found among them.</div>';
    html += '<div class="officers">' + ofs.map(function (o) {
      var tags = [
        ofcTag("Sanctioned", o.sanctions && o.sanctions.status, "sanc"),
        ofcTag("PEP", o.pep && o.pep.status, "pep"),
        ofcTag("Adverse media", o.adverse && o.adverse.status, "adv")
      ].filter(Boolean).join("");
      var flagged = !!tags;
      var skipped = o.adverse && o.adverse.status === "skip";
      if (!tags) tags = '<span class="mb mb-clear">no flags' + (skipped ? " (news not screened)" : "") + "</span>";
      var nq = encodeURIComponent('"' + o.name + '" (fraud OR sanctions OR arrested OR investigation OR lawsuit OR corruption OR charged)');
      return '<div class="officer-row' + (flagged ? " flag" : "") + '">' +
        '<div class="ofc-id"><span class="ofc-role">' + esc(o.role) + '</span><span class="ofc-name">' + esc(o.name) +
        (o.isPerson ? "" : ' <span class="ofc-org">org</span>') + "</span>" +
        (o.pep && o.pep.status === "hit" && o.pep.position ? '<span class="ofc-pos">' + esc(o.pep.position) + "</span>" : "") + "</div>" +
        '<div class="ofc-badges">' + tags +
        '<a class="ofc-link" target="_blank" rel="noopener" href="https://news.google.com/search?q=' + nq + '">news \u2197</a>' +
        "</div></div>";
    }).join("") + "</div>";
    html += '<div class="caveat">Coverage note: ownership &amp; officer links come from open data (Wikidata) and are incomplete \u2014 it captures listed public companies and notable firms far better than private ones. For a legally reliable beneficial-owner check, use a corporate registry or a licensed KYB/UBO data source.</div>';
    html += '<div class="news-links">' + srcLink(co.url, "Open company record").trim() + "</div></div>";
    return html;
  }

  function gleifBlock(r) {
    if (!r.gleif || r.gleif.status === "none") return "";
    var g = r.gleif;
    var html = '<div class="finding"><div class="ftop"><span class="ftitle">Corporate ownership chain \u2014 GLEIF / LEI</span>';
    if (g.status === "resolved") {
      var rel0 = g.related || [];
      var flagged = rel0.filter(function (x) { return x._flag; }).length +
        ((g.self && g.self.sanctions && (g.self.sanctions.status === "hit" || g.self.sanctions.status === "possible")) ? 1 : 0);
      html += flagged
        ? '<span class="badge hit-high"><span class="d"></span>' + flagged + " flagged</span>"
        : '<span class="badge no"><span class="d"></span>' + rel0.length + " linked</span>";
    }
    html += "</div>";
    if (g.status === "unavailable") {
      html += '<div class="fbody">The LEI ownership record could not be retrieved this time. Check it directly on GLEIF:</div>' +
        '<div class="news-links">' + srcLink(g.url, "Search GLEIF").trim() + "</div></div>";
      return html;
    }
    if (g.self) {
      var s = g.self;
      html += '<dl><dt>Legal entity</dt><dd>' + esc(s.name) +
        (s.sanctions && s.sanctions.status === "hit" ? ' <span class="mb mb-sanc">Sanctioned</span>' : "") + "</dd>" +
        '<dt>LEI</dt><dd><span class="mono-id">' + esc(s.lei) + "</span></dd>" +
        (s.jurisdiction ? "<dt>Jurisdiction</dt><dd>" + esc(s.jurisdiction) + "</dd>" : "") +
        (s.status ? "<dt>Registration</dt><dd>" + esc(s.status) + "</dd>" : "") + "</dl>";
    }
    var rel = g.related || [];
    if (!rel.length) {
      html += '<div class="fbody">No parent or subsidiary relationships are recorded in GLEIF for this entity.</div>';
    } else {
      html += '<div class="fbody">Related legal entities in the ownership chain, each screened for sanctions and adverse media:</div>';
      html += '<div class="officers">' + rel.map(function (x) {
        var tags = [
          (x.sanctions && x.sanctions.status === "hit") ? '<span class="mb mb-sanc">Sanctioned</span>' : (x.sanctions && x.sanctions.status === "possible" ? '<span class="mb mb-poss">Sanctions?</span>' : ""),
          (x.adverse && x.adverse.status === "hit") ? '<span class="mb mb-adv">Adverse media</span>' : ""
        ].filter(Boolean).join("");
        var flag = !!tags;
        var skipped = x.adverse && x.adverse.status === "skip";
        if (!tags) tags = '<span class="mb mb-clear">no flags' + (skipped ? " (news not screened)" : "") + "</span>";
        return '<div class="officer-row' + (flag ? " flag" : "") + '">' +
          '<div class="ofc-id"><span class="ofc-role">' + esc(x.relation) + '</span><span class="ofc-name">' + esc(x.name) + ' <span class="ofc-org">LEI</span></span>' +
          (x.jurisdiction || x.lei ? '<span class="ofc-pos">' + [esc(x.jurisdiction), esc(x.lei)].filter(Boolean).join("  \u00b7  ") + "</span>" : "") + "</div>" +
          '<div class="ofc-badges">' + tags + "</div></div>";
      }).join("") + "</div>";
    }
    html += '<div class="caveat">GLEIF records corporate ownership (parent &amp; subsidiary legal entities) under an open licence \u2014 it does <strong>not</strong> include natural-person beneficial owners. Combine it with the open-data owners above for fuller coverage.</div>';
    html += '<div class="news-links">' + srcLink(g.url, "Open GLEIF record").trim() + "</div></div>";
    return html;
  }

  var drawerFrom = null;
  function openDrawer(r) {
    loadRecords(r);
    fillDrawer(r);
    var d = $("drawer");
    if (d.classList.contains("open")) return;
    drawerFrom = document.activeElement;
    d.classList.add("open"); d.inert = false; $("drawerBackdrop").classList.add("open");
    $("drawerBody").scrollTop = 0; $("drawerClose").focus();
  }
  function closeDrawer() {
    var d = $("drawer"); if (!d.classList.contains("open")) return;
    d.classList.remove("open"); d.inert = true; $("drawerBackdrop").classList.remove("open");
    // the table row may have been rebuilt since
    var back = drawerFrom && document.contains(drawerFrom) ? drawerFrom : document.querySelector('[data-open="' + state.activeId + '"]');
    if (back) back.focus({ preventScroll: true });
  }
  // What the list says about the matched record, next to what was typed.
  function recordFacts(m, r) {
    var html = "", dob = split(m.dob), ctry = split(m.country);
    if (dob.length) html += "<dt>Birth date on list</dt><dd>" + dob.map(esc).join(", ") + ({ same: " <strong>Same as entered</strong>", year: " <strong>Year fits</strong>", differs: " <strong>Differs from " + esc(r.dob) + "</strong>" }[m.dobCheck] || "") + "</dd>";
    if (ctry.length) html += "<dt>Country on list</dt><dd>" + ctry.map(countryName).map(esc).join(", ") + (r.country ? (ctry.indexOf(r.country) > -1 ? " <strong>Includes " : " <strong>Does not include ") + esc(countryName(r.country)) + "</strong>" : "") + "</dd>";
    return html;
  }
  function othersBlock(m, r) {
    if (!(m.others || []).length) return "";
    return '<details class="more"><summary>' + m.others.length + " other record" + (m.others.length === 1 ? "" : "s") + " with a close name</summary><ul>" + m.others.map(function (o) {
      return "<li><b>" + esc(o.name) + "</b> " + Math.round(o.score * 100) + "%<br><small>" + esc([split(o.country).slice(0, 3).map(countryName).join(", "), o.dob ? "born " + split(o.dob).slice(0, 3).join(" or ") : "", o.lists.slice(0, 3).join("; ")].filter(Boolean).join(" \u00b7 ")) + (dobCheck(r.dob, o) === "differs" ? " \u00b7 birth date differs" : "") + "</small></li>";
    }).join("") + "</ul></details>";
  }
  function entityLink(m) { var id = split(m.eid)[0]; return id ? srcLink("https://www.opensanctions.org/entities/" + encodeURIComponent(id) + "/", "Open list record") : ""; }
  function watchBlock(r) {
    var w = r.watch; if (!w) return "";
    var html = '<div class="finding"><div class="ftop"><span class="ftitle">Wanted, debarment and regulator lists</span>' + badge(w.status, "Match", "med") + "</div>";
    if (w.status === "possible") {
      html += "<dl><dt>Listed on</dt><dd>" + w.lists.map(esc).join("<br>") + "</dd>" + (w.program ? "<dt>Reason</dt><dd>" + longText(w.program) + "</dd>" : "") + "<dt>Matched name</dt><dd>" + esc(w.matched) + " (" + Math.round(w.score * 100) + "%)</dd>" + recordFacts(w, r) + "</dl>" +
        '<div class="fbody">These are not sanctions, and they hold many common names. Compare the birth date, country and address before you rely on this.</div>' + othersBlock(w, r);
    } else if (w.status === "unavailable") html += '<div class="fbody">These lists did not load, so this was not checked.</div>';
    else html += '<div class="fbody">No record with this name.</div>';
    return html + (entityLink(w) ? '<div class="news-links">' + entityLink(w).trim() + "</div>" : "") + "</div>";
  }
  // Looked up when a row is opened, so a long upload does not send hundreds of requests.
  var REC = { offshore: ["Offshore leaks (ICIJ)", "Being listed is not proof of wrongdoing."], sec: ["US SEC filings that mention this name", ""], france: ["French company register", ""], norway: ["Norwegian company register", ""] };
  function loadRecords(r) {
    if (r.records !== undefined || !state.run || !state.run.options || state.run.options.rec === false) return;
    var run = state.run;
    r.records = "wait";
    window.Sources.records(r.name).then(function (got) {
      r.records = got || {};
      if (run.finishedAt) upsertRun(run);
      scheduleResultsRender();
    });
  }
  function recordsBlock(r) {
    if (!r.records) return "";
    var head = '<div class="finding"><div class="ftop"><span class="ftitle">Background records</span>';
    if (r.records === "wait") return head + '<span class="news-checking">checking\u2026</span></div></div>';
    return head + '</div><div class="fbody">Context only. These do not change the risk level, and may be about someone else with this name.</div>' + Object.keys(REC).map(function (k) {
      var x = r.records[k];
      if (!x) return '<p class="fbody"><strong>' + REC[k][0] + ":</strong> not checked, the source did not answer.</p>";
      if (!x.items.length) return '<p class="fbody"><strong>' + REC[k][0] + ":</strong> nothing found.</p>";
      return '<details class="more"><summary>' + REC[k][0] + ": " + x.total.toLocaleString() + (x.capped ? "+" : "") + "</summary>" + (REC[k][1] ? '<p class="fine">' + REC[k][1] + "</p>" : "") + "<ul>" + x.items.map(function (i) {
        return '<li><a target="_blank" rel="noopener" href="' + safeUrl(i.url) + '">' + esc(i.title) + "</a><br><small>" + esc(i.detail) + "</small></li>";
      }).join("") + '<li><a target="_blank" rel="noopener" href="' + safeUrl(x.more) + '">Open the full search</a></li></ul></details>';
    }).join("") + "</div>";
  }
  function officialBlock(r) {
    var q = encodeURIComponent(r.name), person = /person|individual/i.test(r.type);
    var links = [["US OFAC search", "https://sanctionssearch.ofac.treas.gov/"], ["UK sanctions search", "https://search-uk-sanctions-list.service.gov.uk/"], ["EU sanctions map", "https://www.sanctionsmap.eu/"], ["UN list", "https://main.un.org/securitycouncil/en/content/un-sc-consolidated-list"], ["Offshore Leaks", "https://offshoreleaks.icij.org/search?q=" + q]]
      .concat(person ? [["Interpol notices", "https://www.interpol.int/en/How-we-work/Notices/Red-Notices/View-Red-Notices"]] : [["OpenCorporates", "https://opencorporates.com/companies?q=" + q], ["UK Companies House", "https://find-and-update.company-information.service.gov.uk/search?q=" + q]]);
    return '<div class="finding"><div class="ftop"><span class="ftitle">Look it up yourself</span></div><div class="fbody">Official and public searches, opened in a new tab.</div><div class="news-links">' + links.map(function (l) { return srcLink(l[1], l[0]).trim(); }).join(" ") + "</div></div>";
  }
  function fillDrawer(r) {
    state.activeId = r.id;
    document.getElementById("drawerName").textContent = r.name;
    $("drawerMeta").textContent = [detectedType(r) || "Type not given", r.dob ? "born " + r.dob : "", r.country ? countryName(r.country) : "", state.run ? state.run.refId : ""].filter(Boolean).join(" \u00b7 ");

    // ---- match summary: confidence + categories ----
    var cats = (r.categories && r.categories.length) ? r.categories : ["No signal"];
    var html = '<div class="match-summary">';
    html += '<div class="ms-row"><span class="ms-k">Overall risk</span><span class="risk ' + r.risk + '"><span class="pill">' + riskLabel(r) + "</span></span></div>";
    if (hasSignal(r) && r.confidence) {
      html += '<div class="ms-row"><span class="ms-k">Match confidence</span><span class="conf big"><span class="conf-bar"><span style="width:' + r.confidence + '%"></span></span>' + r.confidence + '%</span></div>';
    }
    html += '<div class="ms-row"><span class="ms-k">Categories</span><span class="cat-chips">' +
      cats.map(function (c) { return '<span class="cat-chip ' + chipClass(c) + '">' + c + "</span>"; }).join("") + "</span></div>";
    html += "</div>";
    var fatf = fatfNote([r.country].concat(split(r.sanctions.country)).filter(function (c, i, a) { return c && a.indexOf(c) === i; }));
    if (fatf) html += '<div class="notice">' + esc(fatf) + "</div>";

    // Sanctions — the entity's OWN status combines the input-name screen with the
    // canonical legal name on its GLEIF/LEI record.
    var ownSanc = ownSanction(r), gSelfSanc = selfGleifSanc(r);
    html += '<div class="finding"><div class="ftop"><span class="ftitle">Sanctions screening</span>' + badge(ownSanc, "Match", "high") + "</div>";
    if (r.sanctions.status === "hit" || r.sanctions.status === "possible") {
      var sl = (r.sanctions.lists && r.sanctions.lists.length) ? r.sanctions.lists : (r.sanctions.list ? [r.sanctions.list] : []);
      var slTxt = sl.map(esc).join(" \u00b7 ") + (sl.length > 1 ? ' <em>(' + sl.length + ' lists)</em>' : "");
      html += "<dl><dt>Listed on</dt><dd>" + (slTxt || "—") + "</dd>" +
        (r.sanctions.jurisdiction ? "<dt>Jurisdiction</dt><dd>" + esc(r.sanctions.jurisdiction) + (r.sanctions.authority ? " \u00b7 " + esc(r.sanctions.authority) : "") + "</dd>" : "") +
        "<dt>Reason</dt><dd>" + (longText(r.sanctions.program) || "—") +
        "</dd><dt>Matched name</dt><dd>" + esc(r.sanctions.matched) + "</dd>" + recordFacts(r.sanctions, r) + "<dt>Match method</dt><dd>" + matchTypeLabel(r.sanctions.matchType) +
        "</dd><dt>Confidence</dt><dd>" + Math.round((r.sanctions.score || 0) * 100) + "%</dd><dt>List version</dt><dd>" + fmtDate(r.sanctions.asOf) + "</dd></dl>";
      if (r.sanctions.tier === "counter") html += '<div class="fbody"><strong>Counter-sanctions only.</strong> Listed by a state in response to other countries\u2019 measures (for example China or Iran), not by the UN, US, EU, UK or similar. Review for exposure in that jurisdiction.</div>';
      else if (r.sanctions.tier === "craft") html += '<div class="fbody"><strong>The listed item is a ship or aircraft</strong> with this name, not a person or company. Check whether your subject owns or operates it.</div>';
      else if (r.sanctions.tier === "watch") html += '<div class="fbody"><strong>Debarment, trading-suspension or wanted list, not a sanction.</strong> These lists hold many common names. Confirm identity (date of birth, address) before relying on this.</div>';
      else if (r.sanctions.status === "possible" && r.sanctions.dobCheck !== "differs") html += '<div class="fbody">The name is close, but under the 92% needed for a match — a human must confirm or clear this against the official record.</div>';
      if (r.sanctions.dobCheck === "differs") html += '<div class="fbody"><strong>The birth date differs.</strong> This may be another person with the same name. Lists can hold wrong dates, so it still needs a look.' + (r.sanctions.status === "hit" ? " It stays a match because another close record fits or has no birth date." : "") + "</div>";
      html += othersBlock(r.sanctions, r);
    } else if (r.sanctions.status === "unavailable") {
      html += '<div class="fbody">' + (r.sanctions.missing ? "One or more core lists (UN, US OFAC, EU, UK) did not load, so this name cannot be cleared." : "The sanctions lists didn\'t download this time.") + ' Check this name directly on the official, free search:</div>';
    } else {
      html += '<div class="fbody">No match on the screened sanctions lists for the name as entered. Screened against the ' + (r.sanctions.asOf ? "list version dated " + fmtDate(r.sanctions.asOf) : "current list") + '.</div>';
    }
    if ((gSelfSanc === "hit" || gSelfSanc === "possible") && r.sanctions.status !== "hit" && r.sanctions.status !== "possible") {
      html += '<div class="fbody"><strong>' + (gSelfSanc === "hit" ? "Match on the canonical legal name." : "Possible match on the canonical legal name.") + '</strong> The official legal name on this entity\u2019s GLEIF/LEI record \u2014 \u201c' + esc(r.gleif.self.name) + '\u201d \u2014 ' + (gSelfSanc === "hit" ? "matches" : "is a near-match to") + ' a screened sanctions list even though the name as entered did not. This drives the entity\u2019s own risk ranking; confirm it against the official record below.</div>';
    }
    html += '<div class="news-links">' + entityLink(r.sanctions) + srcLink(r.sanctions.url, "Open sanctions search") + "</div></div>";
    html += watchBlock(r);

    // PEP / RCA
    html += '<div class="finding"><div class="ftop"><span class="ftitle">Politically Exposed Person</span>' + badge(r.pep.status, "PEP", "med") + "</div>";
    if (r.pep.registerOnly) html += '<div class="fbody">Not on a PEP register. Live political links were turned off for this check.</div>';
    else if (r.pep.status === "hit") {
      html += "<dl><dt>Position</dt><dd>" + esc(r.pep.position) + "</dd></dl>";
      if (r.pep.detail) html += '<div class="fbody">' + esc(r.pep.detail) + "</div>";
    } else if (r.pep.status === "rca") {
      html += '<div class="fbody"><strong>Relative / close associate of a PEP (RCA).</strong> Not a public office-holder themselves, but linked — within two relationship steps — to one or more politically exposed persons. Under FATF guidance, RCAs warrant the same enhanced due diligence as the PEP.</div>';
      html += '<div class="rca-list">' + (r.pep.relations || []).map(function (rel) {
        return '<div class="rca-rel"><span class="rca-tie">' + esc(rel.relation) + '</span><span class="rca-who"><strong>' + esc(rel.name) + "</strong>" + (rel.position ? ' \u2014 ' + esc(rel.position) : "") + "</span></div>";
      }).join("") + "</div>";
    } else if (r.pep.status === "unavailable") {
      html += '<div class="fbody">PEP lookup didn\'t respond. Try a manual check:</div>';
    } else {
      html += '<div class="fbody">No public office-holder record, and no close relative or associate holding office (checked two relationship levels deep — parents, children, siblings, grandparents, in-laws), found in open data.</div>';
      html += '<div class="caveat">Coverage note: PEP/RCA links here come from open data (Wikidata), which is incomplete for many individuals and family ties. “No match” is not a guarantee — a licensed PEP database is needed for full RCA assurance.</div>';
    }
    html += '<div class="news-links">' + srcLink(r.pep.url, "Open source").trim() + "</div></div>";

    // Adverse media
    var advChecking = r.adverse.status === "checking";
    html += '<div class="finding"><div class="ftop"><span class="ftitle">Adverse / negative media</span>' + (advChecking ? '<span class="news-checking">checking\u2026</span>' : badge(r.adverse.status, "Found", "med")) + "</div>";
    if (advChecking) {
      html += '<div class="fbody">Searching live negative-news sources for this name\u2026 results will appear here in a moment.</div>';
    } else if (r.adverse.status === "skipped") {
      html += '<div class="fbody">News was turned off for this check. You can still open the search:</div>';
    } else if (r.adverse.status === "hit") {
      html += '<div class="fbody">' + esc(r.adverse.summary) + (r.adverse.source ? ' <span class="src-tag">via ' + esc(r.adverse.source) + '</span>' : "") + "</div>";
    } else if (r.adverse.articles && r.adverse.articles.length) {
      html += '<div class="fbody">No explicit wrongdoing terms in the latest headlines, but here is the recent coverage \u2014 review it:</div>';
    } else {
      html += '<div class="fbody">Open the live negative-news search for this name \u2014 pre-filtered for adverse terms (fraud, allegations, arrests, lawsuits, sanctions, notices, jail\u2026):</div>';
    }
    if (r.adverse.articles && r.adverse.articles.length) {
      html += '<div class="articles">' + r.adverse.articles.map(function (a) {
        var meta = [a.domain, a.when].filter(Boolean).join("  \u00b7  ");
        return '<a class="article' + (a.adverse ? " flag" : "") + '" target="_blank" rel="noopener" href="' + safeUrl(a.url) + '">' +
          '<span class="a-title">' + esc(a.title) + '</span>' +
          (a.snippet ? '<span class="a-snip">' + esc(a.snippet.length > 220 ? a.snippet.slice(0, 217) + "\u2026" : a.snippet) + '</span>' : "") +
          '<span class="a-dom">' + esc(meta) + ' <span class="a-open">open \u2197</span></span></a>';
      }).join("") + "</div>";
    }
    var nq = encodeURIComponent('"' + r.name + '" (fraud OR allegation OR arrested OR jailed OR investigation OR lawsuit OR sanctions OR corruption OR charged OR convicted OR probe OR penalty OR scandal OR notice OR banned)');
    html += '<div class="news-links">' +
      '<a class="news-btn primary" target="_blank" rel="noopener" href="https://news.google.com/search?q=' + nq + '">Full news search \u2197</a>' +
      '<span class="news-hint">Headlines shown above are live. The full search opens in a new tab.</span>' +
      "</div></div>";

    // ---- ownership & control (companies only) ----
    html += officersBlock(r);
    html += gleifBlock(r);
    html += recordsBlock(r);
    html += officialBlock(r);

    // ---- disposition workflow ----
    html += '<div class="finding disp-block"><div class="ftop"><span class="ftitle">Your decision</span>' + dispBadge(r.disposition) + "</div>";
    if (hasSignal(r)) {
      html += '<div class="fbody">Saved with the time in this browser\u2019s history. A name is optional.</div>';
      html += '<div class="disp-actions">' +
        dispBtn(r, "confirmed", "Confirm match") +
        dispBtn(r, "escalated", "Escalate") +
        dispBtn(r, "false_positive", "False positive") +
        dispBtn(r, "cleared", "Clear") +
        "</div>";
      html += '<input type="text" id="reviewerInput" maxlength="80" placeholder="Reviewer name (optional)" aria-label="Reviewer name, optional" value="' + esc(getAnalyst()) + '" />';
      html += '<textarea class="disp-note" aria-label="Note, optional" id="dispNote" placeholder="Note (optional)\u2026">' + esc(r.note || "") + "</textarea>";
      if (r.reviewedAt) {
        html += '<div class="disp-meta">Last decision: <strong>' + (DISPOSITIONS[r.disposition] || {}).label + "</strong>" + (r.reviewer && r.reviewer !== "Unattributed" ? " by " + esc(r.reviewer) : "") + "  \u00b7  " + fmtTs(r.reviewedAt) + "</div>";
      }
    } else {
      html += '<div class="fbody">No screening signal returned — recorded as <strong>No match</strong>. Nothing to decide.</div>';
    }
    html += "</div>";

    document.getElementById("drawerBody").innerHTML = html;
  }
  function dispBtn(r, key, label) {
    var active = r.disposition === key ? " active" : "";
    return '<button class="disp-btn ' + (DISPOSITIONS[key] || {}).cls + active + '" data-disp-id="' + esc(r.id) + '" data-disp="' + key + '">' + label + "</button>";
  }
  var setDisposition = function (id, key) {
    var r = state.results.find(function (x) { return x.id === id; });
    if (!r) return;
    var note = document.getElementById("dispNote");
    r.disposition = key;
    if ($("reviewerInput")) setAnalyst($("reviewerInput").value.trim());
    r.reviewer = getAnalyst();
    r.reviewedAt = Date.now();
    if (note) { r.note = note.value; note.value = ""; }
    if (state.run) { state.run.entries = state.results; upsertRun(state.run); }
    renderTable();
    fillDrawer(r);
  };

  /* ---------- export (audit-grade) ---------- */
  function sStatus(x) { return !x || x.status === "none" ? "Not checked" : x.status === "skipped" ? "Turned off" : x.status === "hit" ? "Yes" : (x.status === "rca" ? "Relative/associate" : (x.status === "possible" ? "Possible" : (x.status === "unavailable" || x.status === "checking" ? "Not checked" : "No"))); }
  function pepDetail(r) {
    if (r.pep.status === "hit") return r.pep.position || "";
    if (r.pep.status === "rca") return (r.pep.relations || []).map(function (rel) { return rel.relation + ": " + rel.name + (rel.position ? " (" + rel.position + ")" : ""); }).join("; ");
    return "";
  }
  function officerFindingsText(r) {
    if (!r.company || !r.company.officers) return "";
    return r.company.officers.filter(function (o) { return o._flag; }).map(function (o) {
      var fl = [];
      if (o.sanctions && o.sanctions.status === "hit") fl.push("Sanctioned");
      else if (o.sanctions && o.sanctions.status === "possible") fl.push("Possible sanctions");
      if (o.pep && o.pep.status === "hit") fl.push("PEP");
      if (o.adverse && o.adverse.status === "hit") fl.push("Adverse media");
      return o.role + ": " + o.name + " [" + fl.join(", ") + "]";
    }).join("; ");
  }
  function runHeaderAOA(run) {
    var rows = [
      ["AML / SANCTIONS SCREENING RECORD"],
      ["Reference ID", run.refId],
      ["Reviewer", run.analyst || "Not recorded"],
      ["Screening started", fmtDate(run.startedAt)],
      ["Screening completed", fmtDate(run.finishedAt)],
      ["Source file", run.fileName],
      ["Names screened", run.total],
      ["Lowest score kept", run.options ? Math.round(run.options.min * 100) + "%" : "84%"],
      ["Checks turned off", run.options ? [["pep", "live PEP links"], ["own", "company owners"], ["news", "news"], ["rec", "background records"]].filter(function (o) { return run.options[o[0]] === false; }).map(function (o) { return o[1]; }).join(", ") || "none" : "none"],
      ["Watchlists (wanted, debarment, regulators)", run.watchLoaded ? run.watchLists + " lists, fetched " + fmtDate(run.watchAsOf) : "NOT CHECKED"],
      [],
      ["Sanctions data source", run.listSource],
      ["Most recent list update (as-of)", run.listLoaded ? fmtDate(run.listAsOf) : "NOT LOADED — manual check required"],
      ["Total designations loaded", run.listCount ? run.listCount.toLocaleString() : "0"]
    ];
    var ls = run.lists || [];
    if (ls.length) {
      rows.push([]);
      rows.push(["SANCTIONS LISTS SCREENED (" + ls.length + ")"]);
      rows.push(["List", "Jurisdiction / authority", "Designations", "List as-of", "Newest change in list"]);
      ls.forEach(function (l) {
        rows.push([l.label, (l.jurisdiction || "") + (l.authority ? " — " + l.authority : ""), (l.count || 0).toLocaleString(), fmtDate(l.asOf), fmtDate(l.lastChange)]);
      });
    }
    if (run.listsFailed && run.listsFailed.length) {
      rows.push([]);
      rows.push(["Lists that did not download this run", run.listsFailed.join("; ")]);
    }
    rows.push([]);
    rows.push(["PEP source", "National PEP registers (OpenSanctions), Wikidata, Wikipedia, news (live)"]);
    rows.push(["Adverse media source", "Google News, GDELT fallback (live)"]);
    rows.push(["Match logic", "Exact + transliteration fold + Soundex phonetic + Levenshtein, with a length/literal corroboration gate. Match from 92%; lower scores are for review."]);
    rows.push([]);
    rows.push(["Generated", fmtDate(Date.now())]);
    return rows;
  }
  function gleifFindingsText(r) {
    if (!r.gleif || r.gleif.status !== "resolved") return "";
    return (r.gleif.related || []).map(function (x) {
      var fl = [];
      if (x.sanctions && x.sanctions.status === "hit") fl.push("Sanctioned");
      else if (x.sanctions && x.sanctions.status === "possible") fl.push("Possible sanctions");
      if (x.adverse && x.adverse.status === "hit") fl.push("Adverse media");
      return x.relation + ": " + x.name + (x.lei ? " (" + x.lei + ")" : "") + (fl.length ? " [" + fl.join(", ") + "]" : "");
    }).join("; ");
  }
  function buildExportRows() {
    return state.results.map(function (r) {
      return {
        "Reference ID": state.run ? state.run.refId : "",
        "Name": r.name, "Type": r.type || "", "Birth date": r.dob || "", "Country": r.country ? countryName(r.country) : "",
        "Overall Risk": r.risk,
        "Match Confidence %": hasSignal(r) ? r.confidence : "",
        "Categories": (r.categories || []).join("; "),
        "Sanctions Match": sStatus(r.sanctions),
        "Sanctions Score %": (r.sanctions.status === "hit" || r.sanctions.status === "possible") ? Math.round((r.sanctions.score || 0) * 100) : "",
        "Sanctions Match Method": (r.sanctions.status === "hit" || r.sanctions.status === "possible") ? matchTypeLabel(r.sanctions.matchType) : "",
        "Sanctions List(s)": (r.sanctions.status === "hit" || r.sanctions.status === "possible") ? ((r.sanctions.lists && r.sanctions.lists.length ? r.sanctions.lists : [r.sanctions.list]).join("; ")) : "",
        "Sanctions Jurisdiction": (r.sanctions.status === "hit" || r.sanctions.status === "possible") ? (r.sanctions.jurisdiction || "") : "",
        "Sanctions Program": (r.sanctions.status === "hit" || r.sanctions.status === "possible") ? (r.sanctions.program || "") : "",
        "Matched Entry": (r.sanctions.status === "hit" || r.sanctions.status === "possible") ? (r.sanctions.matched || "") : "",
        "Matched Birth Date": r.sanctions.dob || "", "Matched Country": split(r.sanctions.country).map(countryName).join("; "),
        "Watchlist Match": sStatus(r.watch), "Watchlist Name": watchOf(r) === "possible" ? r.watch.matched : "", "Watchlists": watchOf(r) === "possible" ? r.watch.lists.join("; ") : "", "Watchlist Score %": watchOf(r) === "possible" ? Math.round(r.watch.score * 100) : "",
        "List Version (as-of)": state.run && state.run.listLoaded ? fmtDate(state.run.listAsOf) : "",
        "PEP": sStatus(r.pep),
        "PEP / RCA Detail": pepDetail(r),
        "Detected Type": (r.company && r.company.isCompany) ? "Company" : (r.type || "Individual"),
        "Principals Screened": (r.company && r.company.officers) ? r.company.officers.length : "",
        "Flagged Principals": officerAgg(r).flagged || "",
        "Principal Findings": officerFindingsText(r),
        "LEI": (r.gleif && r.gleif.self) ? r.gleif.self.lei : "",
        "Corporate Ownership (GLEIF)": gleifFindingsText(r),
        "Negative News": r.adverse.status === "hit" ? "Yes" : (r.adverse.status === "clear" ? "Review link" : r.adverse.status === "skipped" ? "Turned off" : "Not checked"),
        "Negative News Summary": r.adverse.status === "hit" ? r.adverse.summary : "",
        "Negative News Search": r.adverse.url || "",
        "Disposition": (DISPOSITIONS[r.disposition] || {}).label || r.disposition,
        "Reviewer": r.reviewer || "",
        "Reviewed At": r.reviewedAt ? fmtDate(r.reviewedAt) : "",
        "Reviewer Note": r.note || ""
      };
    });
  }
  // Names come from uploads and the web: stop spreadsheets reading them as formulas.
  function safeCells(rows) {
    return rows.map(function (o) {
      var c = {};
      Object.keys(o).forEach(function (k) { c[k] = typeof o[k] === "string" && /^[=+\-@\t\r]/.test(o[k]) ? "'" + o[k] : o[k]; });
      return c;
    });
  }
  function exportFile(type) {
    if (state.results.some(function (r) { return r.running; })) toast("Some checks are still running. Unfinished rows are exported as Review.");
    var wb = XLSX.utils.book_new();
    // CSV holds a single sheet, so it must be the results, not the cover sheet
    if (state.run && type !== "csv") {
      var hs = XLSX.utils.aoa_to_sheet(runHeaderAOA(state.run));
      hs["!cols"] = [{ wch: 32 }, { wch: 64 }];
      XLSX.utils.book_append_sheet(wb, hs, "Audit Record");
    }
    var ws = XLSX.utils.json_to_sheet(safeCells(buildExportRows()));
    ws["!cols"] = Object.keys(buildExportRows()[0] || {}).map(function (k) { return { wch: Math.max(12, Math.min(28, k.length + 2)) }; });
    XLSX.utils.book_append_sheet(wb, ws, "Screening Results");
    var base = state.run ? state.run.refId : (state.fileName || "screening").replace(/\.[^.]+$/, "");
    XLSX.writeFile(wb, base + "." + (type === "csv" ? "csv" : "xlsx"), { bookType: type === "csv" ? "csv" : "xlsx" });
  }

  // full cross-run audit log export
  function exportAuditLog() {
    var log = loadLog();
    if (!log.length) { return; }
    var rows = [];
    log.forEach(function (run) {
      (run.entries || []).forEach(function (r) {
        rows.push({
          "Reference ID": run.refId,
          "Reviewer (run)": run.analyst || "",
          "Screened At": fmtDate(run.startedAt),
          "Source File": run.fileName,
          "List Source": run.listSource,
          "List Version (as-of)": run.listLoaded ? fmtDate(run.listAsOf) : "not loaded",
          "Name": r.name, "Type": r.type || "",
          "Overall Risk": r.risk,
          "Confidence %": hasSignal(r) ? r.confidence : "",
          "Categories": (r.categories || []).join("; "),
          "Sanctions": sStatus(r.sanctions),
          "Watchlists": sStatus(r.watch),
          "PEP": sStatus(r.pep),
          "Adverse Media": r.adverse.status === "hit" ? "Yes" : "No/Review",
          "Disposition": (DISPOSITIONS[r.disposition] || {}).label || r.disposition,
          "Reviewer": r.reviewer || "",
          "Reviewed At": r.reviewedAt ? fmtDate(r.reviewedAt) : "",
          "Note": r.note || ""
        });
      });
    });
    var ws = XLSX.utils.json_to_sheet(safeCells(rows));
    ws["!cols"] = [{ wch: 20 }, { wch: 16 }, { wch: 20 }, { wch: 20 }, { wch: 26 }, { wch: 20 }, { wch: 24 }, { wch: 9 }, { wch: 9 }, { wch: 11 }, { wch: 16 }, { wch: 10 }, { wch: 7 }, { wch: 12 }, { wch: 16 }, { wch: 16 }, { wch: 20 }, { wch: 30 }];
    var wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Audit Log");
    XLSX.writeFile(wb, "screening_audit_log_" + new Date().toISOString().slice(0, 10) + ".xlsx");
  }

  function downloadSample() {
    var ws = XLSX.utils.aoa_to_sheet(window.SAMPLE_ROWS);
    ws["!cols"] = [{ wch: 24 }, { wch: 10 }];
    var wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Names");
    XLSX.writeFile(wb, "sample_names.xlsx");
  }

  /* ---------- history ---------- */
  function renderLog() {
    var log = loadLog().slice().reverse(), body = $("logBody");
    $("logCount").textContent = log.length ? log.length + " run" + (log.length === 1 ? "." : "s.") : "";
    $("exportLogBtn").disabled = $("clearLogBtn").disabled = !log.length;
    if (!log.length) { body.innerHTML = '<div class="panel empty">Nothing here yet. Each full check is saved with a reference number, the list dates and your decisions. <a href="#check">Run a full check</a></div>'; return; }
    body.innerHTML = '<ul class="runs">' + log.map(function (run) {
      var ents = run.entries || [], hi = ents.filter(function (r) { return r.risk === "High"; }).length, pend = ents.filter(function (r) { return r.disposition === "pending"; }).length;
      return '<li><button type="button" data-ref="' + esc(run.refId) + '"><span><b>' + esc(ents.length === 1 ? ents[0].name : run.total + " names, " + run.fileName) + "</b><small>" +
        esc([fmtTs(run.startedAt), run.refId, run.analyst].filter(Boolean).join(" \u00b7 ")) + '</small></span><span class="run-tags">' +
        (hi ? '<span class="risk High">' + hi + " high</span>" : "") + (pend ? '<span class="risk Review">' + pend + " to decide</span>" : '<span class="risk Low">Decided</span>') + "</span></button></li>";
    }).join("") + "</ul>";
  }
  function openLogRun(refId) {
    var run = loadLog().find(function (r) { return r.refId === refId; });
    if (!run) return;
    state.run = run; state.results = run.entries || []; state.fileName = run.fileName;
    state.search = ""; state.filterRisk = "all"; state.screening = false; state.pending = [];
    // a run saved before its lookups ended will never finish: say "not checked", not "checking"
    state.results.forEach(function (r) {
      if (r.records === "wait" || r.records && !Object.keys(r.records).length) delete r.records;   // ask again
      if (!r.running) return;
      r.running = false;
      ["pep", "adverse"].forEach(function (k) { if (r[k].status === "checking") r[k] = { status: "unavailable" }; });
      rescore(r);
    });
    $("searchInput").value = "";
    go("results");
  }

  /* ---------- search ---------- */
  var GROUPS = { sanctions: "Sanctions", counter: "Counter-sanctions", pep: "Political (PEP)", wanted: "Wanted", crime: "Crime", debarment: "Debarment", regulatory: "Regulators", maritime: "Ships and ports", special_interest: "Special interest" };
  var GROUP_NOTE = { sanctions: "UN, US, EU, UK, Gulf and national lists", counter: "China, Iran, Russia against others", pep: "Office holders in national registers", wanted: "Interpol, FBI, Europol, police", crime: "Terror lists, disqualified directors", debarment: "Development banks, US SAM and health", regulatory: "Financial regulators and warnings", maritime: "Detained and banned ships", special_interest: "Research lists on Russia, Xinjiang" };
  var TYPES = { person: "People", company: "Companies", craft: "Ships and aircraft", other: "Other" };
  var LS_RECENT = "cs_recent_v1";
  var find = { q: "", group: "", type: "", country: "", born: "", results: [], total: 0 }, findSeq = 0;

  function recents() { try { return JSON.parse(localStorage.getItem(LS_RECENT) || "[]"); } catch (e) { return []; } }
  function saveRecents(list) { try { localStorage.setItem(LS_RECENT, JSON.stringify(list)); } catch (e) {} renderRecent(); }
  function renderRecent() {
    var list = recents(), box = $("recentBox");
    box.hidden = !list.length;
    box.innerHTML = '<span class="fine">Recent</span>' + list.map(function (q) { return '<button type="button" class="chip" data-q="' + esc(q) + '">' + esc(q) + "</button>"; }).join("") + '<button type="button" class="link" id="clearRecent">Clear</button>';
  }
  function mode() { return document.querySelector("input[name=mode]:checked").value; }
  function ask(extra) {
    var o = { q: find.q, mode: mode() };
    ["group", "type", "country", "born"].forEach(function (k) { if (find[k]) o[k] = find[k]; });
    return window.Sources.search(Object.assign(o, extra));
  }
  function searchFailed(e) { return e.message === "busy" ? "Too many searches in a minute. Wait a moment and try again." : "The lists could not be reached. Check your connection and try again."; }

  async function runSearch(more) {
    var seq = ++findSeq;
    closeSuggest();
    $("searchIntro").hidden = $("searchHome").hidden = true;
    $("searchResults").hidden = false;
    $("fullCheckBtn").textContent = "Full check on \u201c" + find.q + "\u201d";
    if (!more) { $("foundCount").textContent = "Searching\u2026"; $("recs").classList.add("busy"); }
    var r;
    try { r = await ask({ limit: 25, offset: more ? find.results.length : 0 }); }
    catch (e) { if (seq !== findSeq) return; $("recs").classList.remove("busy"); $("recs").innerHTML = ""; $("facets").innerHTML = ""; $("moreBtn").hidden = true; $("foundCount").textContent = searchFailed(e); return; }
    if (seq !== findSeq) return;                      // a newer search has started
    find.results = more ? find.results.concat(r.results) : r.results;
    find.total = r.total;
    $("recs").classList.remove("busy");
    $("foundCount").innerHTML = r.tooShort ? "Type at least two letters." : r.total ? "<b>" + r.total.toLocaleString() + (r.capped ? "+" : "") + "</b> record" + (r.total === 1 ? "" : "s") + " for \u201c" + esc(find.q) + "\u201d" + (r.capped ? ". Add a word to narrow it." : "") : "<b>No records</b> for \u201c" + esc(find.q) + "\u201d";
    if ((r.missing || []).length) $("foundCount").innerHTML += ' <span class="warn">Wanted, debarment and regulator lists are not loaded right now.</span>';
    renderFacets(r.facets || {});
    $("recs").innerHTML = find.results.map(recHtml).join("") || (r.tooShort ? "" : '<li class="panel empty">' + (mode() !== "smart" ? 'Nothing has exactly this wording. <button type="button" class="link" data-facet="smart">Search any part, any spelling</button>' : activeFilters() ? "Your filters may be hiding records. " + '<button type="button" class="link" data-facet="reset">Remove filters</button>' : "Try fewer letters or a different spelling.") + "</li>");
    $("moreBtn").hidden = find.results.length >= r.total;
  }
  function activeFilters() { return find.group || find.type || find.country || find.born; }
  function newSearch(q) {
    q = q.trim(); if (!q) { $("findInput").focus(); return; }
    find.q = q; find.group = find.type = find.country = find.born = "";
    $("findInput").value = q; $("findClear").hidden = false;
    if (q.length > 1) saveRecents([q].concat(recents().filter(function (x) { return x.toLowerCase() !== q.toLowerCase(); })).slice(0, 6));
    if (state.view !== "searchView") go("search");
    runSearch();
  }
  function clearSearch() {
    findSeq++; find.q = ""; find.results = [];
    $("findInput").value = ""; $("findClear").hidden = true; closeSuggest();
    $("searchIntro").hidden = $("searchHome").hidden = false; $("searchResults").hidden = true;
  }
  function renderFacets(f) {
    function block(key, title, label, max) {
      var vals = Object.keys(f[key] || {}).sort(function (a, b) { return f[key][b] - f[key][a]; });
      if (find[key] && vals.indexOf(find[key]) < 0) vals.unshift(find[key]);
      if (!vals.length) return "";
      return "<fieldset><legend>" + title + "</legend>" + vals.slice(0, max).map(function (v) {
        return '<button type="button" class="facet" data-facet="' + key + '" data-v="' + esc(v) + '" aria-pressed="' + (find[key] === v) + '"><span>' + esc(label(v)) + "</span><i>" + (f[key][v] || 0).toLocaleString() + "</i></button>";
      }).join("") + "</fieldset>";
    }
    var open = matchMedia("(min-width: 860px)").matches || $("facets").querySelector("details[open]");
    $("facets").innerHTML = "<details" + (open ? " open" : "") + "><summary>Filters" + (activeFilters() ? " (on)" : "") + "</summary>" +
      block("group", "Kind of list", function (v) { return GROUPS[v] || v; }, 9) + block("type", "Type", function (v) { return TYPES[v] || v; }, 4) + block("country", "Country", countryName, 8) +
      '<fieldset><legend>Birth year</legend><input type="text" inputmode="numeric" maxlength="4" id="bornInput" placeholder="e.g. 1975" aria-label="Birth year" value="' + esc(find.born) + '" /></fieldset>' +
      (activeFilters() ? '<button type="button" class="link" data-facet="reset">Remove filters</button>' : "") + "</details>";
  }
  function fatfNote(codes) {
    var F = window.FATF, out = [];
    codes.forEach(function (c) {
      if (F.black.indexOf(c) > -1) out.push(countryName(c) + " is on the FATF high-risk list");
      else if (F.grey.indexOf(c) > -1) out.push(countryName(c) + " is under FATF increased monitoring");
    });
    return out.length ? out.join(". ") + " (" + F.asOf + ")." : "";
  }
  function split(s) { return (s || "").split(";").filter(Boolean); }
  function recFacts(r) {
    return [TYPES[r.type] ? { person: "Person", company: "Company", craft: r.schema === "Airplane" ? "Aircraft" : "Ship", other: "Other" }[r.type] : "",
      split(r.country).slice(0, 4).map(countryName).join(", "), r.dob ? "born " + split(r.dob).slice(0, 3).join(" or ") : ""].filter(Boolean);
  }
  function recHtml(r, i) {
    var how = r.how === "id" ? "ID number match" : r.matched ? "Listed as \u201c" + r.matched + "\u201d" : "", close = r.how === "similar" ? "Similar spelling" : "";
    var ids = split(r.ids), fatf = fatfNote(split(r.country));
    function dl(k, v) { return v ? "<dt>" + k + "</dt><dd>" + v + "</dd>" : ""; }
    return '<li class="rec"><details><summary><span class="rec-main"><b>' + esc(r.name) + "</b><small>" + recFacts(r).map(esc).join(" \u00b7 ") + "</small>" +
      (how || close ? '<small class="how">' + esc([how, close].filter(Boolean).join(". ")) + "</small>" : "") + '</span><span class="tags">' +
      r.groups.map(function (g) { return '<span class="tag g-' + esc(g) + '">' + esc(GROUPS[g] || g) + "</span>"; }).join("") + "</span></summary>" +
      '<div class="rec-more"><dl>' + dl("On " + r.lists.length + " list" + (r.lists.length === 1 ? "" : "s"), r.lists.map(esc).join("<br>")) +
      dl("Reason", longText(r.programs.join("\n"))) + dl("Birth dates", split(r.dob).map(esc).join(", ")) + dl("Countries", split(r.country).map(countryName).map(esc).join(", ")) +
      dl("ID numbers", ids.map(esc).join(", ")) + dl("Address", esc(r.addr)) + dl("Country risk", esc(fatf)) + "</dl>" +
      '<div class="acts"><button type="button" class="btn small" data-check="' + i + '">Full check</button>' +
      split(r.eid).slice(0, 1).map(function (id) { return '<a class="btn ghost small" target="_blank" rel="noopener" href="https://www.opensanctions.org/entities/' + encodeURIComponent(id) + '/">Source record</a>'; }).join("") + "</div></div></details></li>";
  }

  // suggestions while typing
  var sugTimer = null, sugSeq = 0, sugAt = -1;
  function closeSuggest() { clearTimeout(sugTimer); sugSeq++; sugAt = -1; $("suggest").hidden = true; $("findInput").setAttribute("aria-expanded", "false"); $("findInput").removeAttribute("aria-activedescendant"); }
  function suggest() {
    clearTimeout(sugTimer);
    var q = $("findInput").value.trim(), seq = ++sugSeq;
    if (q.length < 3) { closeSuggest(); return; }
    sugTimer = setTimeout(async function () {
      var r; try { r = await window.Sources.search({ q: q, mode: mode(), limit: 7 }); } catch (e) { return; }
      if (seq !== sugSeq || document.activeElement !== $("findInput")) return;
      sugAt = -1;
      if (!r.results.length) { closeSuggest(); return; }
      $("suggest").innerHTML = r.results.map(function (x, i) {
        return '<li role="option" id="sug' + i + '" aria-selected="false" data-q="' + esc(x.name) + '"><b>' + esc(x.name) + "</b><small>" + esc(recFacts(x).slice(0, 2).concat(x.groups.slice(0, 2).map(function (g) { return GROUPS[g]; })).join(" \u00b7 ")) + "</small></li>";
      }).join("") + (r.total > r.results.length ? '<li role="option" id="sug' + r.results.length + '" aria-selected="false" data-q="' + esc(q) + '" class="all">See all ' + r.total.toLocaleString() + (r.capped ? "+" : "") + " records</li>" : "");
      $("suggest").hidden = false; $("findInput").setAttribute("aria-expanded", "true");
    }, 220);
  }
  function moveSuggest(step) {
    var items = $("suggest").children; if ($("suggest").hidden || !items.length) return;
    if (items[sugAt]) items[sugAt].setAttribute("aria-selected", "false");
    sugAt = (sugAt + step + items.length + (sugAt < 0 && step < 0 ? 1 : 0)) % items.length;
    items[sugAt].setAttribute("aria-selected", "true"); $("findInput").setAttribute("aria-activedescendant", items[sugAt].id);
  }

  /* ---------- check options ---------- */
  function readOptions(host) {
    function el(k) { return $(host).querySelector('[data-opt="' + k + '"]'); }
    return { min: +el("min").value, pep: el("pep").checked, own: el("own").checked, news: el("news").checked, rec: el("rec").checked };
  }
  function startCheck(rec) {                          // from a search record: carry over what is known
    clearCheck();
    $("ckName").value = rec.name; $("ckType").value = rec.type === "person" ? "Person" : rec.type === "company" ? "Company" : "";
    runCheck();
  }
  function clearCheck() { $("ckName").value = $("ckType").value = $("ckDob").value = $("ckCountry").value = ""; }
  function runCheck() {
    var name = $("ckName").value.trim(), typed = $("ckDob").value.trim(), dob = readDob(typed);
    if (!name) { $("ckName").focus(); return; }
    if (typed && !dob) { toast("Enter the birth date as 1975 or 1975-03-21, or leave it empty."); $("ckDob").focus(); return; }
    state.fileName = "typed name";
    screenEntries([{ name: name, type: $("ckType").value, dob: dob, country: $("ckCountry").value }], readOptions("optHome1"));
  }

  /* ---------- sources ---------- */
  function allLists() {
    var S = window.Sources;
    return (S.sanctionsMeta().lists || []).concat(S.watchMeta().lists || [], S.pepMeta().lists || []).map(function (l) {
      return Object.assign({}, l, { group: l.group || (S.tierOf(l.code) === "watch" ? "special_interest" : S.tierOf(l.code)) });
    });
  }
  function fmtDay(t) { return t ? new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "\u2014"; }
  function refreshSourceUI() {
    var S = window.Sources, meta = S.sanctionsMeta(), pill = $("livePill"), t = pill.querySelector(".txt"), lists = allLists();
    pill.classList.toggle("on", !!meta.loaded && !(meta.coreMissing || []).length);
    t.textContent = meta.loaded ? lists.length + " lists, updated " + fmtDay(meta.retrievedAt || meta.asOf) : meta.loading || !meta.tried ? "Loading lists\u2026" : "Lists not loaded";
    var by = {}; lists.forEach(function (l) { var b = by[l.group] = by[l.group] || [0, 0]; b[0]++; b[1] += l.count || 0; });
    $("cover").innerHTML = Object.keys(GROUPS).filter(function (g) { return !meta.loaded || by[g]; }).map(function (g) {
      return '<a href="#sources" data-group="' + g + '"><b>' + (by[g] ? by[g][1].toLocaleString() : "\u2026") + "</b><strong>" + GROUPS[g] + "</strong><span>" + GROUP_NOTE[g] + (by[g] ? ". " + by[g][0] + " list" + (by[g][0] === 1 ? "" : "s") : "") + "</span></a>";
    }).join("");
    if (meta.loaded) {
      var w = S.watchMeta(), p = S.pepMeta();
      $("srcSummary").textContent = lists.length + " lists. Sanctions were last fetched " + fmtTs(meta.retrievedAt) + (w.loaded ? ", watchlists " + fmtTs(w.retrievedAt) : ". Watchlists are not loaded right now") + (p.retrievedAt ? ", PEP registers " + fmtTs(p.retrievedAt) : "") + "." +
        ((meta.failed || []).concat(w.failed || []).length ? " Did not load: " + (meta.failed || []).concat(w.failed || []).join("; ") + "." : "");
    } else if (meta.tried && !meta.loading) $("srcSummary").textContent = "The lists did not load. Reload the page to try again.";
    renderSources();
  }
  function renderSources() {
    var q = $("srcFilter").value.toLowerCase(), g = $("srcGroup").value;
    var rows = allLists().filter(function (l) { return (!g || l.group === g) && (!q || [l.label, l.authority, l.jurisdiction].join(" ").toLowerCase().indexOf(q) > -1); });
    $("srcCount").textContent = rows.length + " shown";
    $("srcBody").innerHTML = rows.map(function (l) {
      return '<tr><td><a target="_blank" rel="noopener" href="https://www.opensanctions.org/datasets/' + encodeURIComponent(l.code) + '/">' + esc(l.label) + '</a></td><td data-l="Kind">' + esc(GROUPS[l.group] || l.group) + '</td><td data-l="Published by">' + esc([l.authority, l.jurisdiction].filter(Boolean).join(", ") || "\u2014") + '</td><td data-l="Records" class="num">' + (l.count || 0).toLocaleString() + "</td></tr>";
    }).join("") || '<tr><td colspan="4" class="empty">No list matches.</td></tr>';
  }

  /* ---------- views ---------- */
  var VIEWS = { search: "searchView", check: "checkView", upload: "uploadView", history: "historyView", sources: "sourcesView", results: "resultsView" };
  function show(view) {
    if (state.view === view) return;
    closeDrawer(); closeSuggest();
    state.view = view;
    document.querySelectorAll(".view").forEach(function (v) { v.hidden = v.id !== view; });
    document.querySelectorAll("[data-nav]").forEach(function (a) { if (VIEWS[a.dataset.nav] === view) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
    window.scrollTo(0, 0);
  }
  function route() {
    var key = location.hash.slice(1);
    if (key === "main") return;                       // the skip link
    if (!VIEWS[key] || key === "results" && !state.run) key = "search";
    show(VIEWS[key]);
    if (key === "results") renderResults();
    if (key === "history") renderLog();
  }
  function go(key) { if (location.hash !== "#" + key) location.hash = key; route(); }   // at once: the hashchange event comes later

  /* ---------- wire up ---------- */
  function init() {
    ["optHome1", "optHome2"].forEach(function (id) { $(id).appendChild($("optTpl").content.cloneNode(true)); });
    $("ckCountry").insertAdjacentHTML("beforeend", countries().map(function (c) { return '<option value="' + c[0] + '">' + esc(c[1]) + "</option>"; }).join(""));
    $("srcGroup").innerHTML = '<option value="">All kinds</option>' + Object.keys(GROUPS).map(function (g) { return '<option value="' + g + '">' + GROUPS[g] + "</option>"; }).join("");

    // search
    var inp = $("findInput");
    $("findForm").onsubmit = function (e) { e.preventDefault(); newSearch(sugAt > -1 && $("suggest").children[sugAt] ? $("suggest").children[sugAt].dataset.q : inp.value); };
    inp.oninput = function () { $("findClear").hidden = !inp.value; suggest(); };
    inp.onkeydown = function (e) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); moveSuggest(e.key === "ArrowDown" ? 1 : -1); }
      else if (e.key === "Escape") closeSuggest();
    };
    inp.onblur = function () { setTimeout(closeSuggest, 150); };
    $("suggest").onmousedown = function (e) { var li = e.target.closest("[data-q]"); if (li) { e.preventDefault(); newSearch(li.dataset.q); } };
    $("findClear").onclick = function () { clearSearch(); inp.focus(); };
    document.querySelectorAll("input[name=mode]").forEach(function (m) { m.onchange = function () { if (find.q) runSearch(); }; });
    $("recentBox").onclick = function (e) { if (e.target.id === "clearRecent") saveRecents([]); else if (e.target.dataset.q) newSearch(e.target.dataset.q); };
    $("searchResults").addEventListener("click", function (e) {
      var f = e.target.closest("[data-facet]"), c = e.target.closest("[data-check]");
      if (f) {
        if (f.dataset.facet === "smart") document.querySelector("input[name=mode][value=smart]").checked = true;
        else if (f.dataset.facet === "reset") find.group = find.type = find.country = find.born = "";
        else find[f.dataset.facet] = find[f.dataset.facet] === f.dataset.v ? "" : f.dataset.v;
        runSearch();
      } else if (c) startCheck(find.results[+c.dataset.check]);
    });
    $("facets").addEventListener("change", function (e) { if (e.target.id === "bornInput") { find.born = /^\d{4}$/.test(e.target.value) ? e.target.value : ""; runSearch(); } });
    $("moreBtn").onclick = function () { runSearch(true); };
    $("fullCheckBtn").onclick = function () { clearCheck(); $("ckName").value = find.q; go("check"); $("ckName").focus(); };
    $("cover").onclick = function (e) { var a = e.target.closest("[data-group]"); if (a) { $("srcGroup").value = a.dataset.group; renderSources(); } };
    document.querySelector(".brand").onclick = clearSearch;
    document.querySelector('[data-nav="search"]').onclick = function () { if (state.view === "searchView") clearSearch(); };
    renderRecent();

    // full check
    $("checkForm").onsubmit = function (e) { e.preventDefault(); runCheck(); };

    // upload
    var fi = $("fileInput"), dz = $("dropzone");
    function take(f) { if (f) parseFile(f, readOptions("optHome2")); }
    $("browseBtn").onclick = function () { fi.click(); };
    fi.onchange = function () { take(fi.files[0]); fi.value = ""; };
    ["dragenter", "dragover"].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add("drag"); }); });
    ["dragleave", "drop"].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove("drag"); }); });
    dz.addEventListener("drop", function (e) { take(e.dataTransfer.files[0]); });
    $("sampleBtn").onclick = downloadSample;
    $("pasteBtn").onclick = function () {
      var list = $("pasteBox").value.split(/\r?\n/).map(function (n) { return n.trim().slice(0, 300); }).filter(Boolean);
      if (!list.length) { toast("Paste at least one name first."); $("pasteBox").focus(); return; }
      state.fileName = "pasted names";
      screenEntries(list.map(function (n) { return { name: n, type: "", dob: "", country: "" }; }), readOptions("optHome2"));
    };

    // results
    $("newBtn").onclick = function () { clearCheck(); go("check"); $("ckName").focus(); };
    $("exportXlsxBtn").onclick = function () { exportFile("xlsx"); };
    $("exportCsvBtn").onclick = function () { exportFile("csv"); };
    $("searchInput").oninput = function (e) { state.search = e.target.value; renderTable(); };
    $("tally").onclick = function (e) { var b = e.target.closest("[data-risk]"); if (b) { state.filterRisk = b.dataset.risk; renderResults(); } };
    $("resultsBody").addEventListener("click", function (e) {
      if (e.target.closest("a")) return;
      var tr = e.target.closest("[data-row]"), r = tr && state.results.find(function (x) { return x.id === tr.dataset.row; });
      if (r) openDrawer(r);
    });

    // detail panel
    $("drawerClose").onclick = closeDrawer;
    $("drawerBackdrop").onclick = closeDrawer;
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") closeDrawer();
      if (e.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); go("search"); inp.focus(); }
    });
    $("drawerBody").addEventListener("click", function (e) { var b = e.target.closest("[data-disp]"); if (b) setDisposition(b.dataset.dispId, b.dataset.disp); });
    $("drawerBody").addEventListener("change", function (e) { if (e.target.id === "reviewerInput") setAnalyst(e.target.value.trim()); });

    // history and sources
    $("exportLogBtn").onclick = exportAuditLog;
    $("clearLogBtn").onclick = function () { if (confirm("Delete the whole history from this browser? Download it first if you need the record. This cannot be undone.")) { saveLog([]); renderLog(); } };
    $("logBody").addEventListener("click", function (e) { var x = e.target.closest("[data-ref]"); if (x) openLogRun(x.dataset.ref); });
    $("srcFilter").oninput = $("srcGroup").onchange = renderSources;

    window.addEventListener("hashchange", route);
    refreshSourceUI();
    route();
    if (matchMedia("(hover: hover)").matches && state.view === "searchView") inp.focus();
    window.Sources.ensureSanctions().then(refreshSourceUI, refreshSourceUI);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
