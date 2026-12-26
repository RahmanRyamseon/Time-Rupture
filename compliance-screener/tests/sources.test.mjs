import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

globalThis.window = {};
new Function(readFileSync(new URL("../public/sources.js", import.meta.url), "utf8"))();
const S = window.Sources, T = S._test;
const list = (code) => ({ code, label: code, authority: "", jurisdiction: "" });
T.index("Rosneft Oil Company", "Rosneft Oil Company", list("us_ofac_sdn"), "", "Company", "ru");
T.index("Роснефть", "Rosneft Oil Company", list("us_ofac_sdn"), "", "Company", "ru");
T.index("محمد أحمد الخطيب", "Mohammed Ahmed Al-Khatib", list("un_sc_sanctions"), "", "Person", "");
T.index("Muhammad Rahman Qureshi", "Muhammad Rahman Qureshi", list("un_sc_sanctions"), "", "Person", "");
T.index("Marcus Rubenstein", "Marcus Rubenstein", list("cn_sanctions"), "", "Person", "us");
T.index("John Albert Smith", "John Albert Smith", list("worldbank_debarred"), "", "Person", "us");
T.index("Apple", "APPLE", list("us_ofac_sdn"), "", "Vessel", "");
T.index("Ivan Petrovich Sidorov", "Ivan Petrovich Sidorov", list("worldbank_debarred"), "", "Person", "");
T.index("Ivan Petrovitch Sidorov", "Ivan Petrovitch Sidorov", list("eu_fsf"), "", "Person", "");
T.index("Hope", "HOPE", list("us_ofac_sdn"), "", "Vessel", "");
T.index("Hope", "Hope Ltd", list("eu_fsf"), "", "Company", "");
T.setMeta({ loaded: true, coreMissing: [], asOf: 1 });

test("exact, typo and transliterated names match", () => {
  assert.equal(S.sanctions("Rosneft Oil Company").status, "hit");
  assert.notEqual(S.sanctions("Mohammed Rehman Qureshi").status, "clear");
});
test("Cyrillic and Arabic names match, including spelling variants", () => {
  assert.equal(S.sanctions("РОСНЕФТЬ").status, "hit");
  assert.equal(S.sanctions("محمد احمد الخطيب").status, "hit");
});
test("counter-sanctions and debarment hits are only 'possible'", () => {
  assert.deepEqual([S.sanctions("Marcus Rubenstein").status, S.sanctions("Marcus Rubenstein").tier], ["possible", "counter"]);
  assert.deepEqual([S.sanctions("John Albert Smith").status, S.sanctions("John Albert Smith").tier], ["possible", "watch"]);
});
test("a miss is clear only when the core lists loaded; symbols are never clear", () => {
  assert.equal(S.sanctions("Tessaly Quennerworth").status, "clear");
  assert.equal(S.sanctions("!!!").status, "unavailable");
  T.setMeta({ loaded: true, coreMissing: ["eu_fsf"] });
  assert.equal(S.sanctions("Tessaly Quennerworth").status, "unavailable");
  assert.equal(S.sanctions("Rosneft Oil Company").status, "hit");
  T.setMeta({ loaded: true, coreMissing: [] });
});
test("PEP wording: office yes, look-alikes no", () => {
  for (const d of ["Prime Minister of India", "German politician", "member of the Indian Parliament", "president of Brazil", "Indian finance minister", "Attorney General"]) assert.ok(T.PEP_HINT.test(d), d);
  for (const d of ["American banking executive", "general manager", "member of the band Queen", "president of a company", "Russian oil company"]) assert.ok(!T.PEP_HINT.test(d), d);
});
test("risk words are whole words; headline must name the subject", () => {
  for (const h of ["Refinery output defined", "No problems found", "Default settings"]) assert.ok(!T.RISK_RE.test(h), h);
  assert.ok(T.RISK_RE.test("Acme fined over bribery"));
  assert.ok(T.namesSubject("Modi accused of X", "Narendra Modi"));
  assert.ok(!T.namesSubject("Minister accused of X", "Narendra Modi"));
});
test("a ship's name is only 'possible', unless a listed firm shares it", () => {
  assert.deepEqual([S.sanctions("Apple Inc").status, S.sanctions("Apple Inc").tier], ["possible", "craft"]);
  assert.equal(S.sanctions("Hope Ltd").status, "hit");
});
test("an exact debarment hit does not hide a near-exact sanctions hit", () => {
  const r = S.sanctions("Ivan Petrovich Sidorov");
  assert.deepEqual([r.status, r.lists[0]], ["hit", "eu_fsf"]);
});
