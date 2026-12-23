import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { INDIAN_STATES, slugToStateName, appliesToState } from "@/lib/data/states";
import { getAllOpportunities } from "@/lib/opportunities-data";
import OpportunityListing from "@/components/OpportunityListing";

export function generateStaticParams() {
  return INDIAN_STATES.map((s) => ({ state: s.slug }));
}

// Re-fetch from Supabase at most once an hour rather than only at build time,
// so the daily source-check job's downstream edits (once approved) show up
// without a full redeploy.
export const revalidate = 3600;

export async function generateMetadata({ params }: PageProps<"/states/[state]">): Promise<Metadata> {
  const { state } = await params;
  const name = slugToStateName(state);
  if (!name) return {};
  return {
    title: `${name} — Government Jobs, Scholarships & Admissions`,
    description: `Verified government jobs, scholarships, minority welfare schemes and admissions available in ${name}, with links to the official ${name} state portal.`,
  };
}

export default async function StateDetailPage({ params }: PageProps<"/states/[state]">) {
  const { state } = await params;
  const info = INDIAN_STATES.find((s) => s.slug === state);
  if (!info) notFound();

  const opportunities = await getAllOpportunities();
  const listings = opportunities.filter((o) => appliesToState(o.state, info.name));

  return (
    <div className="mx-auto max-w-7xl px-4 py-10">
      <header className="mb-6">
        <h1 className="text-2xl font-bold sm:text-3xl">{info.name}</h1>
        <p className="mt-2 max-w-3xl text-sm text-slate-600 dark:text-slate-300">
          State-specific and All-India opportunities relevant to {info.name}.{" "}
          <a
            href={info.officialPortal}
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold text-[var(--color-teal)] underline"
          >
            Visit the official {info.name} state portal ↗
          </a>
        </p>
      </header>
      <OpportunityListing opportunities={listings} />
    </div>
  );
}
