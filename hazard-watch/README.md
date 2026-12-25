# Hazard Watch

A web page that reads a live video in the browser and flags workplace hazards as they appear, and writes a
full safety, 5S and risk report on a photo or video. The live check uses
the prompt and the six hazard classes from the Phase 0 bench (`bench/`).

**Not validated.** The bench gate is recall of at least 85% and false alarms of at most 10% on 200 hand-labelled
frames. Until `score` prints PASS on the live tool, treat every result as a demo. Do not point it at private
cameras before face blurring exists: each checked frame is sent to an AI model.

## How it works

The browser plays the video (YouTube link, camera, shared tab or screen, file, or direct .mp4/.m3u8 link), takes a frame
every few seconds, skips frames where nothing moved, and posts a 1024 px JPEG to `/api/check`. The Worker
asks the model and returns `{hazards, scene}`. Nothing is stored on the server; the log lives in the page
until it is closed, so download the CSV to keep it.

A YouTube link plays in YouTube's own player inside the page, and the browser captures that part of the tab after the
user allows it. Nothing is downloaded. This needs Chrome or Edge on a computer, and the player must stay on screen.

The full report (`/api/report`) covers every safety aspect, scores 5S from 1 to 5 and rates each finding on a 5x5
likelihood and severity matrix, with a fix. It runs on an uploaded photo, when an uploaded or linked video file ends
(up to three frames: the worst hazards, then an even spread), and on the current frame when "Full report now" is
pressed. It has its own prompt, which the bench does not measure.

RTSP cameras cannot be opened by a browser. Open the camera's own viewer and share that tab.

## Test

    node --test test/*.mjs
    python bench/hazard_bench.py selftest

## Deploy

Cloudflare Workers Builds deploys this folder on push (`npx wrangler deploy`, root `/hazard-watch`).
The access code is the Worker secret `ACCESS_CODE`; without it the API refuses every check.

## Change the model

`MODEL` in `wrangler.jsonc`, with `FALLBACK_MODEL` used when it fails. Both defaults run inside Cloudflare's free
allowance of 10,000 neurons a day: measured on 25 December 2026, a check costs about 6 on Gemma and 48 on Qwen, so
roughly 1,700 checks a day. The free models are shared, and Gemma was briefly full during testing.
To use Claude, set `anthropic/claude-sonnet-5.6`. That is a paid model: it needs AI Gateway credits or your own
Anthropic key stored on the `default` gateway. This path has unit tests but has not been run live.

## Measure the live tool

    export HAZARD_CODE=<access code>
    python bench/hazard_bench.py classify --url https://hazard-watch.mohd-rahman3012.workers.dev
    python bench/hazard_bench.py score
