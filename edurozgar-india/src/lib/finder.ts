import { Opportunity, FinderLevel } from "./types";
import { liveStatus } from "./helpers";
import { appliesToState } from "./data/states";
import { DictKey } from "./i18n";

/** Family income bands in lakh rupees: above `lo`, up to `hi`. Edges follow real scheme ceilings. */
export const INCOME_BANDS = [
  { lo: 0, hi: 2.5, label: "≤ ₹2.5 lakh" },
  { lo: 2.5, hi: 3, label: "₹2.5 – 3 lakh" },
  { lo: 3, hi: 3.5, label: "₹3 – 3.5 lakh" },
  { lo: 3.5, hi: 4.5, label: "₹3.5 – 4.5 lakh" },
  { lo: 4.5, hi: 8, label: "₹4.5 – 8 lakh" },
  { lo: 8, hi: Infinity, label: "> ₹8 lakh" },
];

export interface Answers {
  level: FinderLevel;
  marks: number | null;
  band: number | null; // index into INCOME_BANDS
  state: string; // "" when not chosen
  nri: boolean;
}

export interface Check {
  key?: DictKey;
  text?: string;
}

export interface Match {
  opportunity: Opportunity;
  group: "match" | "check" | "residentOnly" | "closed";
  checks: Check[];
}

/** null when the answers rule the listing out. */
export function matchListing(o: Opportunity, a: Answers): Match | null {
  const status = liveStatus(o);
  if (status === "discontinued" || status === "result_disbursement_stage") return null;
  const f = o.finder;
  // A scholarship added without structured eligibility still shows, flagged for checking.
  if (!f && o.opportunity_type !== "scholarship" && o.opportunity_type !== "fellowship") return null;

  const checks: Check[] = [];
  if (!f) checks.push({ key: "finderCheckUnknown" });
  if (f) {
    if (!f.levels.includes(a.level)) return null;
    if (f.marks_min !== null) {
      if (a.marks === null) checks.push({ key: "finderCheckMarks", text: `${f.marks_min}%` });
      else if (a.marks < f.marks_min) return null;
    }
    if (f.income_max_lakh === null) checks.push({ key: "finderCheckIncomeUnknown" });
    else {
      const band = a.band === null ? null : INCOME_BANDS[a.band];
      if (band && band.lo >= f.income_max_lakh) return null;
      if (!band || band.hi > f.income_max_lakh) checks.push({ key: "finderCheckIncome", text: `₹${f.income_max_lakh} lakh` });
    }
    checks.push(...f.checks.map((text) => ({ text })));
  }

  if (a.state && !appliesToState(o.state, a.state)) return null;
  if (!a.state && o.state !== "All India") checks.push({ key: "finderCheckState", text: o.state });

  const residency = f?.residency ?? ["resident"];
  if (!a.nri && !residency.includes("resident")) return null;

  const group =
    status === "closed" ? "closed" : a.nri && !residency.includes("nri") ? "residentOnly" : checks.length ? "check" : "match";
  return { opportunity: o, group, checks };
}
