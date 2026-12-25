import test from "node:test";
import assert from "node:assert/strict";
import { changed, record, toCsv, worst, youtubeId, riskLevel, pickFrames } from "../public/logic.js";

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

test("CSV quotes text and defuses formulas", () => {
  const ev = []; record(ev, [h("spill", "low", '=HYPERLINK("x")')], 0, { source: "a,b" });
  const line = toCsv(ev, (_, t) => t).split("\r\n")[1];
  assert.ok(line.includes(`"'=HYPERLINK(""x"")"`) && line.includes('"a,b"'));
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
