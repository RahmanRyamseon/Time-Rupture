import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { changed, record, worst, youtubeId, riskLevel, pickFrames } from "../public/logic.js";
import { table, toCsv, toXlsx } from "../public/sheet.js";

const h = (cls, severity = "low", evidence = "e") => ({ class: cls, severity, evidence });

test("change filter ignores noise and catches a small mover", () => {
  const a = new Uint8Array(2304).fill(100);
  assert.equal(changed(null, a), true);
  assert.equal(changed(a, a.map((v, i) => v + (i % 9))), false);
  const b = a.slice(); b.fill(200, 500, 506);
  assert.equal(changed(a, b), true);
});

test("repeat sightings fold into one event and keep the worst severity", () => {
  const ev = [];
  assert.equal(record(ev, [h("spill")], 0, { source: "a" }).length, 1);
  assert.equal(record(ev, [h("spill", "high", "worse")], 30000, { source: "a" }).length, 0);
  assert.deepEqual([ev.length, ev[0].seen, ev[0].severity, ev[0].evidence], [1, 2, "high", "worse"]);
  assert.equal(record(ev, [h("spill")], 80000, { source: "a" }).length, 1, "a long gap is a new event");
  assert.equal(record(ev, [h("spill")], 81000, { source: "b" }).length, 1, "another camera is a new event");
  assert.equal(record(ev, [h("spill")], 5000, { source: "a" }).length, 1, "rewinding a file is a new event");
  assert.equal(record([], [h("spill"), h("spill")], 0).length, 1, "two spills in one frame are one event");
});

test("worst picks the highest severity", () => {
  assert.equal(worst([h("spill"), h("fire_smoke", "high")]).class, "fire_smoke");
  assert.equal(worst([]), null);
});

const row = { id: "a", first: Date.UTC(2026, 0, 2), last: Date.UTC(2026, 0, 2), seen: 1, source: "a,b", kind: "Photo", topic: "electrical", title: '=HYPERLINK("x")',
  severity: "High", risk: null, evidence: "a < b & c\u0001", action: "", verdict: "wrong" };
test("CSV quotes text and defuses formulas", () => {
  const line = toCsv(table([row])).split("\r\n")[1];
  assert.ok(line.includes(`"'=HYPERLINK(""x"")"`) && line.includes('"a,b"') && line.endsWith('"False alarm"'));
});

test("the Excel file is a sound zip whose text cannot run or break the XML", () => {
  const code = `import sys, io, zipfile, xml.dom.minidom as x
z = zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())); assert z.testzip() is None
docs = {n: x.parseString(z.read(n)) for n in z.namelist()}
sheet = docs["xl/worksheets/sheet1.xml"]; assert not sheet.getElementsByTagName("f")
print("|".join(t.firstChild.data if t.firstChild else "" for t in sheet.getElementsByTagName("t")))`;
  return toXlsx(table([row])).arrayBuffer().then((b) => {
    const out = execFileSync("python3", ["-c", code], { input: Buffer.from(b), encoding: "utf8" });
    assert.ok(out.includes('=HYPERLINK("x")') && out.includes("a < b & c|") && out.includes("False alarm"));
  });
});

test("YouTube links of every shape give the video id, others give null", () => {
  for (const l of ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s", "https://youtu.be/dQw4w9WgXcQ?si=abc",
    "https://m.youtube.com/watch?list=PL1&v=dQw4w9WgXcQ", "https://www.youtube.com/shorts/dQw4w9WgXcQ",
    "https://www.youtube.com/live/dQw4w9WgXcQ?feature=share"]) assert.equal(youtubeId(l), "dQw4w9WgXcQ", l);
  for (const l of ["https://www.youtube.com/@channel", "https://evil.com/watch?v=dQw4w9WgXcQ", "nope",
    'https://youtu.be/"onload=alert']) assert.equal(youtubeId(l), null, l);
});

test("risk bands follow the 5x5 matrix", () => {
  assert.deepEqual([1, 4, 5, 9, 10, 16, 20, 25].map((n) => riskLevel(n).level),
    ["Low", "Low", "Medium", "Medium", "High", "High", "Very high", "Very high"]);
});

test("a video report uses its worst hazards and a spread, without repeats", () => {
  assert.deepEqual(pickFrames(["h1", "h2", "h3"], ["a", "b", "c"]), ["h1", "h2", "b"]);
  assert.deepEqual(pickFrames(["b"], ["a", "b", "c"]), ["b", "a", "c"]);
  assert.deepEqual(pickFrames([], ["a"]), ["a"]);
  assert.deepEqual(pickFrames([], []), []);
});

const { CHECKS, liveChecks, toHazards, toReport, worstOf } = await import("../public/checklist.js");
const { GUIDE } = await import("../public/guide.js");
const { VIOLATIONS, SOURCES } = await import("../public/violations.js");
const { ASPECTS } = await import("../src/worker.js");
const all = (v) => Object.fromEntries(CHECKS.map((c) => [c.key, v]));

test("the offline checklist turns scores into findings, and people-only hazards need a person", () => {
  assert.deepEqual(toReport(all(0)).findings, []);
  assert.equal(toReport(all(1)).findings[0].risk, 25);
  assert.equal(toReport(all(1)).findings.length, CHECKS.length - 1);
  assert.deepEqual(worstOf([{ a: 0.1, b: 0.9 }, { a: 0.4, b: 0.2 }]), { a: 0.4, b: 0.9 });
  const live = toHazards(Object.fromEntries(liveChecks.map((c) => [c.key, 1])));
  assert.equal(live.hazards.length, 5);
  const noPerson = toHazards({ ...all(1), person: 0 }).hazards.map((x) => x.class);
  assert.deepEqual(noPerson, ["fire_smoke", "blocked_exit", "spill"]);
});

test("every aspect has guidance and every checklist item uses a known aspect", () => {
  assert.deepEqual(Object.keys(GUIDE).sort(), [...ASPECTS].sort());
  for (const c of CHECKS) if (c.title) assert.ok(c.aspect in GUIDE, c.key);
  assert.deepEqual(Object.keys(VIOLATIONS).sort(), [...ASPECTS].sort());
  for (const [text, source] of Object.values(VIOLATIONS).flat()) assert.ok(source === undefined || source in SOURCES, text);
});

test("the service worker keeps every file the page needs", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const dir = new URL("../public/", import.meta.url), sw = readFileSync(new URL("sw.js", dir), "utf8");
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && !/^(_headers|sw\.js|OFL\.txt|index\.html)$/.test(f.name) && !f.parentPath.includes("vendor"));
  for (const f of files) assert.ok(sw.includes(`/${f.name}"`), f.name);
});
