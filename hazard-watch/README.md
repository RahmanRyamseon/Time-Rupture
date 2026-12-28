# Hazard Watch

A web page for factories, workshops and warehouses. It reads a live video in the browser and flags safety violations as
they appear, and writes a full safety, 5S and risk report on a photo or video. The live check shares its prompt with the
Phase 0 bench (`bench/`).

**Not validated.** The bench gate is recall of at least 85% and false alarms of at most 10% on 200 hand-labelled
frames. Until `score` prints PASS on the live tool, treat every result as a demo. Do not point it at private
cameras before face blurring exists: each checked frame is sent to an AI model.

## Site rules

The model writes down what it sees: whether each machine's covers are shut, how high each forklift load is, and each person's
head, vest and position. `violations()` in `src/worker.js` then applies the site's own rules, set on the page under "Your
site's rules" and sent with each check:

| Rule | Default |
|---|---|
| Hard hats required | on |
| Hi-vis vests required | off |
| Stay on marked walkways | off |
| Forklift stack, at most | 2 high |

Always reported, whatever the rules: an open door, guard or panel on a machine, someone riding on a forklift's load, goods in
front of an electrical panel, fire extinguisher or exit, damaged wiring, a loose gas cylinder, a damaged ladder, a leaning stack, and
liquid or objects on the floor. `hazard_bench.py classify` without `--url` asks Claude directly
and skips these rules, so use `--url` to measure the tool.

## How it works

The browser plays the video (YouTube link, camera, shared tab or screen, file, or direct .mp4/.m3u8 link), takes a frame
every few seconds, skips frames where nothing moved, and posts a 1024 px JPEG to `/api/check`. The Worker
asks the model and returns `{hazards, scene}`. Pictures are never stored.

A photo gets two requests at once: the same quick check, shown first, and the full report, which replaces it.

## Findings list, database and learning

"Findings list" collects what was found while the page is open. "Download Excel" and "Download CSV" write it to a file, made in
the browser by `public/sheet.js`.

"Save findings and learn from my marks" is off by default. When on, each finding is stored as text through `/api/findings` in the
D1 database `hazard-watch` (table in `schema.sql`), shared by everyone with the access code. Findings that cannot be sent wait in the
browser. "Delete saved findings" empties the table.

Learning means this: up to 8 of the newest findings marked False alarm are added to the next request as notes. It does not retrain
the AI model, and it never switches off a site rule. Marks for Right and Missed are kept in the list but not sent: tested on
26 December 2026, sending all three made the model report 3 of 3 closed machines as open, against 0 of 3 without notes. False-alarm
notes alone caused none in 12 and hid no real one (7 of 12 open panels found either way). They have not yet been shown to reduce
false alarms. "Always check on this device" does not use them.

A YouTube link plays in YouTube's own player inside the page, and the browser captures that part of the tab after the
user allows it. Nothing is downloaded. This needs Chrome or Edge on a computer, and the player must stay on screen.

The full report (`/api/report`) covers every safety aspect, scores 5S from 1 to 5 and rates each finding on a 5x5
likelihood and severity matrix, with a fix. It runs on an uploaded photo, when an uploaded or linked video file ends
(up to three frames: the worst hazards, then an even spread), and on the current frame when "Full report now" is
pressed. It has its own prompt, which the bench does not measure.

`public/violations.js` holds the list of factory violations, with the source of each. The report's prompt is built from it and the
page shows it under "What it looks for", so add new ones there. Nothing here retrains the AI model: the list tells it what to look for.

Each finding links to official guidance (HSE, OSHA, CCOHS, EPA) for its aspect. The links are fixed in `public/guide.js`, so
the AI cannot invent a source. "Save or print" uses the browser's print to PDF.

RTSP cameras cannot be opened by a browser. Open the camera's own viewer and share that tab.

## Offline

A service worker (`public/sw.js`) keeps the page, so it opens without internet. A photo added offline waits and is checked
once the connection is back.

"Set up offline checks" downloads `onnx-community/Qwen3.5-2B-ONNX` (Apache 2.0, about 1.8 GB) from Hugging Face once and
runs it in the browser with transformers.js on WebGPU. It is used when there is no internet, when the server cannot be reached,
or when "Always check on this device" is on. A model this small invents problems when asked to write a report, so it only
answers the yes or no questions in `public/checklist.js`; titles, risk scores and fixes are fixed there. Offline there is no 5S score and no check for vehicles near people.
How often it is right: `bench/on-device.md`, and `bench/ppe.md` for hard hats online.

`build.mjs` copies the runtime from npm into `public/vendor` at deploy time, so the page loads no code from other sites.

## Test

    node --test test/*.mjs
    python bench/hazard_bench.py selftest
    npm ci && node build.mjs   # only needed to try offline checks locally

## Deploy

Cloudflare Workers Builds deploys this folder on push (`npx wrangler deploy`, root `/hazard-watch`).
The access code is the Worker secret `ACCESS_CODE`; without it the API refuses every check.

## Change the model

`MODEL` in `wrangler.jsonc`, with `FALLBACK_MODEL` used when it fails. Both defaults run inside Cloudflare's free
allowance of 10,000 neurons a day: measured on 25 December 2026, a check costs about 6 on Gemma and 48 on Qwen, so
roughly 1,700 checks a day. The free models are shared, and Gemma was briefly full during testing.
Cloudflare says the allowance resets at 00:00 UTC, but on 26 December it came back between 14:48 and 17:12 instead.

Free backup: with a Google AI Studio key stored as the Worker secret `GEMINI_API_KEY`, Settings shows a box that lets Google's free
API answer when Cloudflare's models cannot, using `GOOGLE_MODELS` in order. The box is off by default because Google may use
pictures sent to its free service to improve its products, and its staff may see them. Google says not to send it confidential or
personal content, and does not allow the free service for apps used by people in the EEA, UK or Switzerland. Google publishes no daily limits; others report 14,400 requests a day for Gemma (30 a minute, 16,000 tokens
a minute) and 500 for Flash-Lite (15 a minute).
Measured on 26 December 2026: Flash-Lite answered a quick check in 2.0 s (median of 30), caught 10 of 10 bare heads with 0 false alarms
in 4, and found 4 of 9 open panels with 0 false alarms in 7. Gemma on Google refused 29 of 38 checks, mostly as overloaded, so it comes second. A quick check is one request and a full report two. A Google AI Plus, Pro or Ultra plan does not
raise these limits.

To use Claude, set `anthropic/claude-sonnet-5.6`. That is a paid model: it needs AI Gateway credits or your own
Anthropic key stored on the `default` gateway. This path has unit tests but has not been run live.

## Measure the live tool

    export HAZARD_CODE=<access code>
    python bench/hazard_bench.py classify --url https://hazard-watch.mohd-rahman3012.workers.dev
    python bench/hazard_bench.py score
