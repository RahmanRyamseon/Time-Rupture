// Pure logic, kept free of the DOM so test/logic.test.mjs can run it in Node.

export const CLASSES = {
  machine_unsafe: "Machine open or unguarded",
  unsafe_load: "Unsafe load or storage",
  outside_walkway: "Outside the walkway",
  vehicle_pedestrian: "Person too close to a vehicle",
  ppe_missing: "Missing protective gear",
  blocked_exit: "Blocked exit, aisle or panel",
  electrical: "Damaged or exposed wiring",
  spill: "Spill on the floor",
  working_at_height: "Unsafe work at height",
  fire_smoke: "Fire or smoke",
};
export const RANK = { low: 1, medium: 2, high: 3 };
export const SIGNAL = { low: "Caution", medium: "Warning", high: "Danger" };

export const worst = (hazards) =>
  hazards.reduce((a, b) => (!a || RANK[b.severity] > RANK[a.severity] ? b : a), null);

/** True when enough thumbnail pixels moved since the last frame that was checked.
 *  a, b: greyscale 64x36 arrays. 6 pixels is about a person in a wide shot. */
export function changed(a, b, delta = 20, pixels = 6) {
  if (!a || a.length !== b.length) return true;
  let n = 0;
  for (let i = 0; i < b.length; i++) if (Math.abs(a[i] - b[i]) > delta && ++n >= pixels) return true;
  return false;
}

/** Folds repeat sightings of one hazard class into a single event, so a spill that sits there for
 *  a minute is one row and not twenty. `at` is ms; a gap longer than gapMs starts a new event.
 *  gapMs must stay longer than FORCE_MS in app.js. Returns the events that are new. */
export function record(events, hazards, at, extra = {}, gapMs = 45000) {
  const fresh = [];
  const strongest = {};
  for (const h of hazards) strongest[h.class] = worst([strongest[h.class], h].filter(Boolean));
  for (const h of Object.values(strongest)) {
    const open = events.find((e) => e.class === h.class && e.source === extra.source
      && at >= e.last && at - e.last <= gapMs);
    if (open) {
      open.last = at;
      open.seen += 1;
      if (RANK[h.severity] > RANK[open.severity]) Object.assign(open, { severity: h.severity, evidence: h.evidence, thumb: extra.thumb });
    } else {
      const e = { id: crypto.randomUUID(), ...h, first: at, last: at, seen: 1, verdict: "", ...extra };
      events.unshift(e);
      fresh.push(e);
    }
  }
  return fresh;
}

const cell = (v) => {
  let s = String(v);
  if (/^[=+\-@]/.test(s)) s = "'" + s; // model text must not run as a spreadsheet formula
  return `"${s.replaceAll('"', '""')}"`;
};
export function toCsv(events, when) {
  const rows = [["first_seen", "last_seen", "times_seen", "class", "severity", "evidence", "source", "verdict"]];
  for (const e of [...events].reverse()) rows.push([when(e, e.first), when(e, e.last), e.seen, e.class, e.severity, e.evidence, e.source, e.verdict]);
  return rows.map((r) => r.map(cell).join(",")).join("\r\n");
}

export const clock = (ms) => {
  const s = Math.floor(ms / 1000), p = (n) => String(n).padStart(2, "0");
  return `${Math.floor(s / 60)}:${p(s % 60)}`;
};

/** Bands of the usual 5x5 matrix: likelihood times severity. `state` is the matching sign on the page. */
export function riskLevel(score) {
  if (score >= 17) return { level: "Very high", state: "high" };
  if (score >= 10) return { level: "High", state: "high" };
  if (score >= 5) return { level: "Medium", state: "medium" };
  return { level: "Low", state: "low" };
}

/** Up to three pictures that stand for a whole video: its worst hazards first, then an even spread. */
export function pickFrames(hazardFrames, kept) {
  const spread = [kept[kept.length >> 1], kept[0], kept.at(-1)];
  return [...new Set([...hazardFrames.slice(0, 2), ...spread])].filter(Boolean).slice(0, 3);
}

/** The video id in any YouTube link (watch, share, Shorts, live, embed), or null. */
export function youtubeId(link) {
  const u = URL.parse(link);
  const host = u?.hostname.replace(/^(www|m|music)\./, "");
  const id = host === "youtu.be" ? u.pathname.slice(1)
    : host === "youtube.com" || host === "youtube-nocookie.com"
      ? u.searchParams.get("v") ?? u.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/)?.[1] : null;
  return /^[\w-]{11}$/.test(id ?? "") ? id : null;
}
