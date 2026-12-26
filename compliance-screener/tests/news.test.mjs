import test from "node:test";
import assert from "node:assert/strict";
import news, { parseRss } from "../netlify/functions/news.mts";

const RSS = `<?xml version="1.0"?><rss><channel><item><title>Acme &amp; Co fined - Reuters</title><link>https://n.example/1</link><pubDate>Mon, 21 Dec 2026 10:00:00 GMT</pubDate><source url="https://reuters.com">Reuters</source></item><item><title>bad</title><link>javascript:alert(1)</link></item></channel></rss>`;
const post = (b) => news(new Request("http://x/api/news", { method: "POST", body: typeof b === "string" ? b : JSON.stringify(b) }));
const withFetch = async (f, run) => { const o = globalThis.fetch; globalThis.fetch = f; try { return await run(); } finally { globalThis.fetch = o; } };

test("RSS: decodes entities and drops non-http links", () => {
  const i = parseRss(RSS);
  assert.equal(i.length, 1);
  assert.deepEqual([i[0].title, i[0].domain], ["Acme & Co fined - Reuters", "Reuters"]);
});
test("rejects bad input without calling out", async () => {
  await withFetch(() => assert.fail("called upstream"), async () => {
    for (const b of ["nope", {}, { name: "x".repeat(201) }, { name: "Acme", mode: "constructor" }]) assert.equal((await post(b)).status, 400);
  });
});
test("quotes in a name cannot break out of the phrase", async () => {
  let u; await withFetch(async (x) => { u = x; return new Response(RSS); }, () => post({ name: 'A" OR "B' }));
  assert.match(decodeURIComponent(u), /q="A OR B" \(/);
});
test("falls back to GDELT when Google returns a block page", async () => {
  const r = await withFetch(async (u) => u.includes("google") ? new Response("<html>consent</html>") : Response.json({ articles: [{ title: "T", url: "https://a.b", domain: "a.b", seendate: "20261221T101500Z" }] }), () => post({ name: "Acme" }));
  const j = await r.json();
  assert.equal(j.source, "GDELT"); assert.equal(j.items[0].date, "2026-12-21T10:15:00Z");
});
test("502, not an empty result, when every source fails", async () => {
  assert.equal((await withFetch(async () => new Response("no", { status: 503 }), () => post({ name: "Acme" }))).status, 502);
});
test("entities are decoded once, and CDATA is left alone", () => {
  const item = (t) => parseRss(`<rss><item><title>${t}</title><link>https://a.b</link></item></rss>`)[0].title;
  assert.equal(item("A &#38;lt; B &amp;amp; C &#x27;D&#39;"), "A &lt; B &amp; C 'D'");
  assert.equal(item("<![CDATA[Tom &amp; Jerry]]>"), "Tom &amp; Jerry");
});
test("GDELT results are capped", async () => {
  const articles = Array.from({ length: 50 }, (_, i) => ({ title: "T" + i, url: "https://a.b/" + i }));
  const r = await withFetch(async (u) => { if (u.includes("google")) throw new Error("down"); return Response.json({ articles }); }, () => post({ name: "Acme" }));
  assert.equal((await r.json()).items.length, 20);
});
