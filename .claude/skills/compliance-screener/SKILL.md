---
name: compliance-screener
description: Screen people and companies against sanctions lists, PEP registers, corporate ownership (Wikidata, GLEIF) and adverse media, or run, change, test or deploy the Compliance Screener app in compliance-screener/. Use for KYC, AML or sanctions checks on a name or a spreadsheet of names.
---

# Compliance Screener

## The app
Lives in `compliance-screener/`; read its README first. `npm start` serves it on port 8888, `npm test` runs the checks. Deploys to Netlify, not Vercel.

## Screening in chat
1. Take the lists from `https://data.opensanctions.org/datasets/latest/<code>/targets.simple.csv`. Codes and authorities are in `SANCTION_LISTS` in `compliance-screener/public/sources.js`. Always include `un_sc_sanctions`, `us_ofac_sdn`, `eu_fsf` and `gb_fcdo_sanctions`.
2. Compare name and aliases (keep the original script), then date of birth, nationality and entity type.
3. Wanted, debarment, regulator and ship lists: `POST /api/search` with `{"q":"<one word or name>"}` on the running app covers them all.
4. PEP: Wikidata position held (P39). Ownership: GLEIF `https://api.gleif.org/api/v1/lei-records?filter[fulltext]=<name>`; screen parents and subsidiaries too.
5. Adverse media: news search for the quoted name with fraud, laundering, bribery, corruption, sanctions.

Report per name: risk (High = sanctions match; Review = possible match; Medium = PEP or adverse media; Low = clear), lists with authority, matched alias, links, time of screening.

## Rules
- Never confirm a match on name alone: say "possible match, verify identifiers".
- State which lists were checked, their dates, and any that failed. If a core list failed, do not call a name clear.
- Hits only on counter-sanctions (`cn_sanctions`, `ir_sanctions`) or debarment lists need review; they are not confirmed sanctions.
- Decision support only, not legal advice.
