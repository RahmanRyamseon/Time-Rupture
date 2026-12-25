"use client";

import Link from "next/link";
import { useState } from "react";
import ExternalLinkButton from "@/components/ExternalLinkButton";
import StatusBadge from "@/components/StatusBadge";
import { useLanguage } from "@/lib/LanguageContext";
import { INDIAN_STATES } from "@/lib/data/states";
import { Answers, INCOME_BANDS, Match, matchListing } from "@/lib/finder";
import { closingDateLabel, sortByRelevance } from "@/lib/helpers";
import { DictKey } from "@/lib/i18n";
import { SITE_URL } from "@/lib/site";
import { FinderLevel, Opportunity } from "@/lib/types";

const LEVELS: [FinderLevel, DictKey][] = [
  ["school", "finderLevelSchool"],
  ["senior", "finderLevelSenior"],
  ["diploma", "finderLevelDiploma"],
  ["degree", "finderLevelDegree"],
  ["pg", "finderLevelPg"],
];

const FIELD = "mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-base text-slate-900";

// Answers live only in component state: never stored, sent or put in the URL.
export default function ScholarshipFinder({ opportunities }: { opportunities: Opportunity[] }) {
  const { t } = useLanguage();
  const [level, setLevel] = useState<FinderLevel | "">("");
  const [marks, setMarks] = useState("");
  const [band, setBand] = useState("");
  const [state, setState] = useState("");
  const [nri, setNri] = useState(false);
  const [minorityFirst, setMinorityFirst] = useState(false);

  let matches: Match[] = [];
  if (level) {
    const answers: Answers = {
      level,
      marks: marks === "" ? null : Number(marks),
      band: band === "" ? null : Number(band),
      state,
      nri,
    };
    matches = sortByRelevance(opportunities).flatMap((o) => matchListing(o, answers) ?? []);
    if (minorityFirst) {
      const rank = (m: Match) => (m.opportunity.finder?.minority_only ? 0 : 1);
      matches.sort((a, b) => rank(a) - rank(b));
    }
  }
  const group = (g: Match["group"]) => matches.filter((m) => m.group === g);
  const nothingOpen = group("match").length + group("check").length === 0;

  return (
    <div className="mx-auto mt-8 max-w-4xl text-start">
      <form
        onSubmit={(e) => e.preventDefault()}
        className="grid gap-4 rounded-2xl bg-white p-5 text-sm font-medium text-slate-800 shadow-lg sm:grid-cols-2"
      >
        <label>
          1. {t("finderStudying")}
          <select className={FIELD} value={level} onChange={(e) => setLevel(e.target.value as FinderLevel | "")}>
            <option value="">{t("finderChoose")}</option>
            {LEVELS.map(([value, key]) => (
              <option key={value} value={value}>
                {t(key)}
              </option>
            ))}
          </select>
        </label>
        <label>
          2. {t("finderMarks")}
          <input
            className={FIELD}
            type="number"
            inputMode="decimal"
            min={0}
            max={100}
            value={marks}
            onChange={(e) => setMarks(e.target.value)}
          />
        </label>
        <label>
          3. {t("finderIncome")}
          <select className={FIELD} value={band} onChange={(e) => setBand(e.target.value)}>
            <option value="">{t("finderChoose")}</option>
            {INCOME_BANDS.map((b, i) => (
              <option key={b.label} value={i}>
                {b.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          4. {t("finderState")}
          <select className={FIELD} value={state} onChange={(e) => setState(e.target.value)}>
            <option value="">{t("finderChoose")}</option>
            {INDIAN_STATES.map((s) => (
              <option key={s.slug} value={s.name}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <legend className="mb-1">{t("finderResidency")}</legend>
          {[false, true].map((value) => (
            <label key={String(value)} className="flex items-center gap-2">
              <input type="radio" name="residency" checked={nri === value} onChange={() => setNri(value)} />
              {t(value ? "finderNri" : "finderResident")}
            </label>
          ))}
        </fieldset>
        <label className="flex items-center gap-2 self-end">
          <input type="checkbox" checked={minorityFirst} onChange={(e) => setMinorityFirst(e.target.checked)} />
          {t("finderMinorityFirst")}
        </label>
        <p className="text-xs font-normal text-slate-500 sm:col-span-2">{t("finderPrivacy")}</p>
      </form>

      <div className="mt-4" aria-live="polite">
        {!level && <p className="text-center text-sm text-white/80">{t("finderStart")}</p>}
        {level && (
          <div className="space-y-6">
            {nothingOpen && <p className="rounded-lg bg-white p-4 text-sm text-slate-800">{t("finderNone")}</p>}
            <Group title={t("finderMatch")} items={group("match")} />
            <Group title={t("finderCheck")} items={group("check")} />
            <Group title={t("finderResidentOnly")} items={group("residentOnly")} collapsed />
            <Group title={t("finderClosed")} items={group("closed")} collapsed />
            <p className="text-xs text-white/80">
              <Link href="/minority-opportunities" className="underline">
                {t("finderDiscontinued")}
              </Link>
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

function Group({ title, items, collapsed }: { title: string; items: Match[]; collapsed?: boolean }) {
  if (items.length === 0) return null;
  return (
    <details open={!collapsed}>
      <summary className="cursor-pointer text-lg font-bold text-white">
        {title} ({items.length})
      </summary>
      <ul className="mt-3 grid gap-3 sm:grid-cols-2">
        {items.map((m) => (
          <Result key={m.opportunity.id} match={m} />
        ))}
      </ul>
    </details>
  );
}

function Result({ match: { opportunity: o, checks } }: { match: Match }) {
  const { t } = useLanguage();
  const share = `${o.title} — ${t("finderLastDate")}: ${closingDateLabel(o)}. ${SITE_URL}/opportunity/${o.id}`;
  return (
    <li className="flex flex-col gap-2 rounded-xl bg-white p-4 text-sm text-slate-800">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge opportunity={o} />
        <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs">
          {t(o.finder?.minority_only ? "finderMinorityOnly" : "finderOpenAll")}
        </span>
        {o.gender_eligibility === "women_only" && (
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs">{t("finderWomenOnly")}</span>
        )}
      </div>
      <h3 className="font-bold" dir="auto">
        {o.title}
      </h3>
      {o.scholarship_amount && <p dir="auto">{o.scholarship_amount}</p>}
      <p>
        {t("finderLastDate")}: <strong>{closingDateLabel(o)}</strong>
      </p>
      {checks.length > 0 && (
        <ul className="list-disc ps-5 text-amber-800">
          {checks.map((c, i) => (
            <li key={i} dir="auto">
              {c.key ? `${t(c.key)} ${c.text ?? ""}` : c.text}
            </li>
          ))}
        </ul>
      )}
      <details>
        <summary className="cursor-pointer text-[var(--color-teal)]">{t("finderDocs")}</summary>
        <ul className="mt-1 list-disc ps-5">
          {o.required_documents.map((d) => (
            <li key={d} dir="auto">
              {d}
            </li>
          ))}
        </ul>
      </details>
      <div className="mt-auto flex flex-wrap items-center gap-3 pt-1">
        <ExternalLinkButton href={o.official_application_url} label={t("applyOfficial")} trackId={o.id} />
        <Link href={`/opportunity/${o.id}`} className="font-semibold text-[var(--color-teal)] underline">
          {t("finderDetails")}
        </Link>
        <a
          href={`https://wa.me/?text=${encodeURIComponent(share)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="font-semibold text-[var(--color-teal)] underline"
        >
          {t("finderShare")}
        </a>
      </div>
    </li>
  );
}
