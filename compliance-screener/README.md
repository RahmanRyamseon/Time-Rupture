# Compliance Screener

Screens people and companies against official sanctions lists, PEP registers, corporate ownership records and adverse media, using free live public sources. Static page plus Netlify Functions. No API keys, no database.

## Run it

```bash
npm install
npm start   # http://localhost:8888 (needs Node 22.18+)
npm test
```

## Layout

| Path | What it is |
|---|---|
| `public/sources.js` | Data sources, list definitions, name matching. Add a list by appending `{code, label, authority, jurisdiction}` to `SANCTION_LISTS` |
| `public/app.js` | UI, risk scoring, audit log, exports |
| `public/data.js` | Sample upload |
| `public/vendor/` | SheetJS 0.20.2 (Apache-2.0), self-hosted |
| `netlify/functions/news.mts` | `POST /api/news`: Google News RSS, then GDELT |
| `netlify/functions/screen.mts` | `/api/screen`: GET gives the list details, POST matches up to 50 names |
| `netlify/functions/build-index.mts` | Background job that downloads the lists and packs the index. `refresh.mts` starts it every 3 hours; it skips an index that is still recent |
| `netlify/lib/` | Runs `public/sources.js` on the server, packs and reads the index, keeps it in Netlify Blobs |
| `netlify.toml` | Security headers and the `/lists/*` fallback route |

## How fresh is the data

Nothing is baked into the build. A job runs every 3 hours and, when an index is due, reads the [OpenSanctions](https://www.opensanctions.org/datasets/) catalog and downloads every list in the consolidated sanctions collection (about twice a day; PEP registers once) into one index, so browsers download no lists. An index without the UN, OFAC SDN, EU and UK lists is never saved. If the index is missing or over 36 hours old (7 days for PEPs), or the function fails, the browser downloads the lists itself, caches them for 6 hours and matches locally. New lists appear on their own; retired ones are in `RETIRED_LISTS`. PEP, ownership and news are looked up live per name.

## Matching rules worth knowing

- 92% and above is a match, 84 to 92% is "Possible".
- Hits found only on counter-sanctions, debarment or wanted lists are always "Possible".
- If the UN, OFAC SDN, EU or UK list fails to load, no name is marked clear.

## Deploy (Netlify)

Project: `compliance-screener`. After the very first deploy, build the index without waiting for the schedule: `curl -X POST "https://<site>/api/build-index?kind=sanctions"`, then the same with `kind=pep`.

To deploy from Git, set the base directory to `compliance-screener`; `netlify.toml` does the rest. By hand, from this folder: `npx netlify-cli deploy --prod`.

## Licence of the data

OpenSanctions bulk data is free for non-commercial use. Commercial use needs [a licence](https://www.opensanctions.org/licensing/).

Screening results support a human decision. They are not legal advice.
