# Compliance Screener

Screens people and companies against official sanctions lists, PEP registers, corporate ownership records and adverse media, using free live public sources. Static page plus one Netlify Function. No API keys, no database, no npm dependencies.

## Run it

```bash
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
| `netlify.toml` | Security headers and the `/lists/*` fallback route |

## How fresh is the data

Nothing is baked into the build. The browser reads the [OpenSanctions](https://www.opensanctions.org/datasets/) catalog on load, downloads every list in the consolidated sanctions collection and caches it for 6 hours. New lists appear on their own; retired ones are in `RETIRED_LISTS`. PEP, ownership and news are looked up live per name.

## Matching rules worth knowing

- 92% and above is a match, 84 to 92% is "Possible".
- Hits found only on counter-sanctions, debarment or wanted lists are always "Possible".
- If the UN, OFAC SDN, EU or UK list fails to load, no name is marked clear.

## Deploy (Netlify)

Project: `compliance-screener`. To deploy from Git, set the base directory to `compliance-screener`; `netlify.toml` does the rest. By hand, from this folder: `npx netlify-cli deploy --prod`.

## Licence of the data

OpenSanctions bulk data is free for non-commercial use. Commercial use needs [a licence](https://www.opensanctions.org/licensing/).

Screening results support a human decision. They are not legal advice.
