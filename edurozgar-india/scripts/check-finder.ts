// Run: npx tsx scripts/check-finder.ts
import assert from "node:assert/strict";
import { opportunities } from "../src/lib/data/opportunities";
import { Answers, matchListing } from "../src/lib/finder";

const run = (id: string, a: Partial<Answers>) =>
  matchListing(opportunities.find((o) => o.id === id)!, { level: "degree", marks: 85, band: 0, state: "", nri: false, ...a });

assert.equal(run("sch-001", { level: "school" }), null, "discontinued never shows");
assert.equal(run("sch-006", { band: 4 }), null, "income above the ceiling is excluded");
assert.equal(run("sch-006", { level: "school" }), null, "wrong level is excluded");
assert.equal(run("sch-018", { nri: false }), null, "NRI-only scheme hidden from residents");
assert.equal(run("sch-018", { nri: true, marks: 59 }), null, "marks below minimum are excluded");
assert.ok(run("sch-019", { nri: true, state: "Kerala" }), "NRK family sees NORKA");
assert.equal(run("sch-019", { state: "Bihar" }), null, "state schemes stay in their state");
assert.ok(run("sch-010", { level: "pg" })!.checks.some((c) => c.key === "finderCheckIncomeUnknown"), "blank income is not 'no limit'");
console.log("finder checks passed");
