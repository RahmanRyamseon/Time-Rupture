# Compliance Screener

Searches and screens people, companies and ships against sanctions lists, wanted, debarment and regulator lists, PEP registers, corporate ownership records and adverse media, using free public sources. No sign-in. Static page plus Netlify Functions. No API keys, no database.

## Run it

```bash
npm install
npm start   # http://localhost:8888 (needs Node 22.18+)
npm test
```

## What it does

- **Search**: one word, part of a name, a different spelling or an ID number. Filter by kind of list, type, country and birth year.
- **Full check**: one name, with an optional birth date and country, plus political links, owners and news. Each can be turned off.
- **Upload**: a spreadsheet or pasted names. Columns for type, birth date and country are read if present.
- **History**: every full check with a reference number, list dates and decisions, in the browser only. A reviewer name is optional.

## Layout

| Path | What it is |
|---|---|
| `public/sources.js` | Data sources, list definitions, name matching. Add a list by appending `{code, label, authority, jurisdiction}` to `SANCTION_LISTS` |
| `public/app.js` | UI, risk scoring, history, exports |
| `public/data.js` | Sample upload and the FATF country lists (update after each plenary: February, June, October) |
| `public/vendor/` | SheetJS 0.20.2 (Apache-2.0), self-hosted |
| `netlify/functions/news.mts` | `POST /api/news`: Google News RSS, then GDELT |
| `netlify/functions/records.mts` | `POST /api/records`: ICIJ Offshore Leaks, SEC full-text search, French and Norwegian company registers. Context only |
| `netlify/functions/screen.mts` | `/api/screen`: GET gives the list details, POST matches up to 50 names. `/api/search`: looks up records |
| `netlify/functions/build-index.mts` | Background job that downloads the lists and packs the index. `refresh.mts` starts it every 3 hours; it skips an index that is still recent |
| `netlify/lib/` | Runs `public/sources.js` on the server, packs and reads the index, keeps it in Netlify Blobs |
| `netlify.toml` | Security headers and the `/lists/*` fallback route |

## How fresh is the data

Nothing is baked into the build. A job runs every 3 hours and, when an index is due, reads the [OpenSanctions](https://www.opensanctions.org/datasets/) catalog and downloads every list in the consolidated sanctions collection (about twice a day; watchlists and PEP registers once), packed into three indexes: `sanctions`, `watch` and `pep`, so browsers download no lists. An index without the UN, OFAC SDN, EU and UK lists is never saved. If the index is missing or over 36 hours old (7 days for the others), or the function fails, the browser downloads the lists itself, caches them for 6 hours and matches locally. Watchlists are not part of that fallback and then read "Not checked". New lists appear on their own; retired ones are in `RETIRED_LISTS`. PEP, ownership and news are looked up live per name.

## Matching rules worth knowing

- 92% and above is a match, 84 to 92% is "Possible".
- Hits found only on counter-sanctions, debarment or wanted lists are always "Possible".
- Watchlist names (wanted, debarment, regulators, crime, ships) need 92% and are always "Possible".
- A listed birth date more than a year off lowers a match to "Possible". It never clears it.
- If the UN, OFAC SDN, EU or UK list fails to load, no name is marked clear.

## Deploy (Netlify)

Project: `compliance-screener`. After the very first deploy, build the index without waiting for the schedule: `curl -X POST "https://<site>/api/build-index?kind=sanctions"`, then the same with `kind=watch` and `kind=pep`.

To deploy from Git, set the base directory to `compliance-screener`; `netlify.toml` does the rest. By hand, from this folder: `npx netlify-cli deploy --prod`.

## Licence of the data

OpenSanctions bulk data is free for non-commercial use. Commercial use needs [a licence](https://www.opensanctions.org/licensing/).

Screening results support a human decision. They are not legal advice.
