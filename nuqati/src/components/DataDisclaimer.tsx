import { BAHRAIN_CARDS, BANKS, activeCards } from "@/data/cards";

function latestVerifiedDate(): string {
  const latest = BAHRAIN_CARDS.reduce((max, c) => (c.lastVerified > max ? c.lastVerified : max), BAHRAIN_CARDS[0].lastVerified);
  return new Date(latest).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export function DataDisclaimer({ className = "" }: { className?: string }) {
  return (
    <p className={`text-xs leading-relaxed text-foreground/55 ${className}`}>
      Card data is a curated dataset ({activeCards().length} active cards, plus{" "}
      {BAHRAIN_CARDS.length - activeCards().length} legacy/discontinued, across {BANKS.length} Bahrain
      issuing entities) built from research passes over published bank pages and T&amp;Cs — not a live
      bank feed. Fields marked &ldquo;(sourced)&rdquo; in a card&apos;s details come from that research;
      everything else, including most fees, minimum salaries, and MCC-level rates not called out as
      sourced, is estimated. Always confirm current terms with your bank before deciding. Each card has
      its own <code>lastVerified</code> date; the most recently re-checked were verified {latestVerifiedDate()}.
    </p>
  );
}
