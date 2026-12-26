import test from "node:test";
import assert from "node:assert/strict";
import records, { holds } from "../netlify/functions/records.mts";

const post = (b) => records(new Request("http://x/api/records", { method: "POST", body: typeof b === "string" ? b : JSON.stringify(b) }));
const withFetch = async (f, run) => { const o = globalThis.fetch; globalThis.fetch = f; try { return await run(); } finally { globalThis.fetch = o; } };
const answers = {
  "offshoreleaks.icij.org": { q: { result: [{ id: "7", name: "ACME HOLDINGS LTD", description: "Entity node extracted from the Panama Papers data.", types: [{ name: "Entity" }] }, { id: "8", name: "ACNE LTD" }] } },
  "efts.sec.gov": { hits: { total: { value: 3 }, hits: [1, 2].map((n) => ({ _id: `0001-13-${n}:a.htm`, _source: { display_names: ["BP PLC  (BP)  (CIK 0000313807)"], ciks: ["0000313807"], adsh: `0001-13-${n}`, form: "6-K", file_date: "2013-10-29" } })) } },
  "recherche-entreprises.api.gouv.fr": { results: [{ nom_complet: "AUTRE", siren: "1", etat_administratif: "A", dirigeants: [{ prenoms: "JEAN", nom: "ACME", qualite: "Gérant" }] }, { nom_complet: "ZED", siren: "2" }] },
  "data.brreg.no": { page: { totalElements: 0 } },
};
const upstream = async (u) => Response.json(answers[new URL(u).host]);

test("keeps names holding every word searched for, whatever the case or accents", () => {
  assert.equal(holds("Société Générale", "SOCIETE GENERALE SA"), true);
  assert.equal(holds("Acme", "ACNE LTD"), false);
  assert.equal(holds("!!!", "anything"), false);
});
test("collects records from every source", async () => {
  const j = await (await withFetch(upstream, () => post({ name: "Acme" }))).json();
  assert.deepEqual(j.offshore.items, [{ title: "ACME HOLDINGS LTD", detail: "Entity, Panama Papers", url: "https://offshoreleaks.icij.org/nodes/7" }]);
  assert.deepEqual([j.sec.total, j.sec.items.length, j.sec.items[0].url], [3, 1, "https://www.sec.gov/Archives/edgar/data/313807/0001131/a.htm"]);
  assert.equal(j.france.items[0].detail, "JEAN ACME: Gérant, SIREN 1, active");
  assert.deepEqual([j.france.total, j.norway.total], [1, 0]);
});
test("a source that fails or answers oddly is null, not empty", async () => {
  const j = await (await withFetch(async (u) => (u.includes("sec.gov") ? new Response("no", { status: 403 }) : u.includes("icij") ? Response.json({}) : upstream(u)), () => post({ name: "Acme" }))).json();
  assert.deepEqual([j.sec, j.offshore], [null, null]);
  assert.equal(j.norway.total, 0);
});
test("rejects bad input without calling out", async () => {
  await withFetch(() => assert.fail("called upstream"), async () => {
    for (const b of ["nope", null, {}, { name: " " }, { name: "x".repeat(201) }]) assert.equal((await post(b)).status, 400);
  });
});
