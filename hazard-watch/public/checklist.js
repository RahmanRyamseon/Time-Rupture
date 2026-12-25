// What the on-device check asks, and what it says when the answer is yes. The small model only answers the
// question; titles, risk scores and fixes are fixed here, so it cannot invent any.
// `limit` is the score (0 to 1) above which the answer counts as yes, set on the photos in bench/on-device.md.
// `needs` drops the finding unless that other question was also a yes.
import { riskLevel } from "./logic.js";

export const CHECKS = [
  { key: "person", ask: "Is there a person in this photo?", limit: 0.7 },
  { key: "fire", ask: "Is there fire or smoke in this photo?", limit: 0.5, class: "fire_smoke", aspect: "fire and emergency exits",
    title: "Fire or smoke", likelihood: 5, severity: 5, action: "Raise the alarm and get everyone out. Fight it only if you are trained and it is small." },
  { key: "exit", ask: "Is something standing in front of a door, blocking the way out?", limit: 0.55, class: "blocked_exit", aspect: "fire and emergency exits",
    title: "Something may be blocking a door or exit", likelihood: 3, severity: 5, action: "Move it now and mark the area in front of the door as keep clear." },
  { key: "height", ask: "Is a person using a ladder, scaffold or other raised position to work?", limit: 0.7, class: "working_at_height", aspect: "work at height", needs: "person",
    title: "Someone is working at height", likelihood: 3, severity: 4, action: "Check the ladder or platform is secure, on firm ground and clear of overhead wires, or use a platform with rails." },
  { key: "hat", ask: "Is anyone doing construction or industrial work without a safety helmet in this photo?", limit: 0.6, class: "ppe_missing", aspect: "protective equipment", needs: "person",
    title: "Someone may not be wearing a hard hat", likelihood: 3, severity: 4, action: "If this area needs head protection, stop the work until everyone wears it." },
  { key: "wet", ask: "Is the floor wet?", limit: 0.8, class: "spill", aspect: "slips, trips and falls",
    title: "The floor looks wet", likelihood: 3, severity: 3, action: "Close the area off, find the source and dry the floor." },
  { key: "trip", ask: "Are there loose items on the floor that a person could trip over?", limit: 0.75, aspect: "slips, trips and falls",
    title: "Loose items on the floor", likelihood: 3, severity: 3, action: "Clear the walkway and give each item a marked place." },
  { key: "wires", ask: "Are there exposed or damaged electrical wires within reach of people in this photo?", limit: 0.8, aspect: "electrical",
    title: "Wires look loose or damaged", likelihood: 3, severity: 5, action: "Keep people away and have an electrician make it safe." },
];

/** The live view needs only its hazard classes, plus the person question those lean on. */
export const liveChecks = CHECKS.filter((c) => c.class || !c.title);

/** One set of scores for several moments of a video: the highest per question. */
export const worstOf = (all) => Object.fromEntries(Object.keys(all[0]).map((k) => [k, Math.max(...all.map((s) => s[k]))]));

const problems = (scores) => {
  const yes = (key) => scores[key] > CHECKS.find((c) => c.key === key).limit;
  return CHECKS.filter((c) => c.title && yes(c.key) && (!c.needs || yes(c.needs)));
};
const NOTE = "Answered yes by the offline model. Look for yourself before acting.";

export function toHazards(scores) {
  return { scene: "None of the offline questions found a problem",
    hazards: problems(scores).filter((c) => c.class).map((c) => ({ class: c.class, severity: riskLevel(c.likelihood * c.severity).state, evidence: c.title })) };
}

export function toReport(scores) {
  const findings = problems(scores).map(({ aspect, title, likelihood, severity, action }) =>
    ({ aspect, title, likelihood, severity, action, risk: likelihood * severity, evidence: NOTE })).sort((a, b) => b.risk - a.risk);
  return { findings, fiveS: [], good: [],
    summary: `Quick offline check of a few common hazards only. It does not look for open machines, forklift loads or vehicles near people. Risk scores are typical values, not judged from this photo. Check again online for the full report and 5S score.` };
}
