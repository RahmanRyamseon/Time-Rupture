import { Opportunity, OpportunityStatus, OpportunityType } from "./types";
import { appliesToState } from "./data/states";

export function formatDate(iso: string): string {
  // 1900 marks a date the source does not give.
  if (iso.startsWith("1900")) return "Not recorded";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

/** Today's calendar date in India (UTC+5:30) as YYYY-MM-DD, whatever timezone the server is in. */
export function todayIST(): string {
  return new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Whole calendar days from today (India) to the given date; 0 on the day itself. */
export function daysUntil(iso: string): number {
  return Math.round((Date.parse(iso) - Date.parse(todayIST())) / (1000 * 60 * 60 * 24));
}

/** Schemes with rolling enrolment are stored with this year, because the column needs a date. */
export function hasNoFixedLastDate(o: Opportunity): boolean {
  return o.closing_date.startsWith("9999");
}

/** What to show wherever a listing's last date appears. */
export function closingDateLabel(o: Opportunity): string {
  if (o.status === "discontinued") return "No longer offered";
  if (hasNoFixedLastDate(o)) return "No fixed last date";
  return formatDate(o.closing_date);
}

export function daysSince(iso: string): number {
  return Math.floor((Date.now() - new Date(iso).getTime()) / (1000 * 60 * 60 * 24));
}

export const STATUS_LABEL: Record<OpportunityStatus, string> = {
  open: "Open",
  closing_soon: "Closing Soon",
  closed: "Closed",
  coming_soon: "Coming Soon",
  result_disbursement_stage: "Result / Disbursement Stage",
  discontinued: "Discontinued",
};

export const STATUS_CLASSES: Record<OpportunityStatus, string> = {
  open: "bg-teal-100 text-teal-800 border-teal-300",
  closing_soon: "bg-amber-100 text-amber-800 border-amber-300",
  closed: "bg-gray-200 text-gray-700 border-gray-300",
  coming_soon: "bg-blue-100 text-blue-800 border-blue-300",
  result_disbursement_stage: "bg-purple-100 text-purple-800 border-purple-300",
  discontinued: "bg-red-100 text-red-800 border-red-300",
};

export const TYPE_LABEL: Record<OpportunityType, string> = {
  scholarship: "Scholarship",
  government_job: "Government Job",
  admission: "College Admission",
  fellowship: "Fellowship",
  skill_development: "Skill Development",
};

export const TYPE_PATH: Record<OpportunityType, string> = {
  scholarship: "scholarships",
  government_job: "jobs",
  admission: "admissions",
  fellowship: "scholarships",
  skill_development: "scholarships",
};

/** Recomputes a live status from dates so stored data doesn't go stale silently. */
export function liveStatus(o: Opportunity): OpportunityStatus {
  if (o.status === "discontinued" || o.status === "result_disbursement_stage") return o.status;
  const today = todayIST();
  if (today < o.opening_date) return "coming_soon";
  if (today > o.closing_date) return "closed";
  return daysUntil(o.closing_date) <= 10 ? "closing_soon" : "open";
}

const STATUS_ORDER: Record<OpportunityStatus, number> = {
  closing_soon: 0,
  open: 1,
  coming_soon: 2,
  result_disbursement_stage: 3,
  closed: 4,
  discontinued: 5,
};

/** What a visitor can act on comes first, soonest deadline first. */
export function sortByRelevance(list: Opportunity[]): Opportunity[] {
  return [...list].sort(
    (a, b) => STATUS_ORDER[liveStatus(a)] - STATUS_ORDER[liveStatus(b)] || a.closing_date.localeCompare(b.closing_date)
  );
}

export interface OpportunityFilters {
  query?: string;
  opportunity_type?: OpportunityType;
  state?: string;
  educationLevel?: string;
  minorityOnly?: boolean;
  muslimOnly?: boolean;
  womenOnly?: boolean;
  disabilityOnly?: boolean;
  noFeeOnly?: boolean;
  ruralEwsOnly?: boolean;
  firstGenOnly?: boolean;
  status?: OpportunityStatus;
}

export function filterOpportunities(list: Opportunity[], filters: OpportunityFilters): Opportunity[] {
  const q = filters.query?.trim().toLowerCase();
  return list.filter((o) => {
    if (filters.opportunity_type && o.opportunity_type !== filters.opportunity_type) return false;
    if (filters.state && filters.state !== "All India" && !appliesToState(o.state, filters.state)) return false;
    if (filters.educationLevel && !o.education_level.includes(filters.educationLevel)) return false;
    if (filters.minorityOnly && o.minority_eligibility.flag !== "explicitly_eligible") return false;
    if (filters.muslimOnly && o.muslim_eligibility.flag !== "explicitly_eligible") return false;
    if (filters.womenOnly && o.gender_eligibility !== "women_only") return false;
    if (filters.disabilityOnly && !o.disability_eligible) return false;
    if (filters.noFeeOnly && !o.no_application_fee) return false;
    if (filters.ruralEwsOnly && !o.rural_ews_priority) return false;
    if (filters.firstGenOnly && !o.first_generation_learner_priority) return false;
    if (filters.status && liveStatus(o) !== filters.status) return false;
    if (q) {
      const haystack = [
        o.title,
        o.provider_name,
        o.sub_type,
        o.state,
        o.qualification,
        o.course_or_post ?? "",
        ...o.education_level,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}
