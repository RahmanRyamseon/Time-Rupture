import { CLASSES, RANK, SIGNAL, worst, changed, record, clock, youtubeId, riskLevel, pickFrames } from "./logic.js";
import { table, toCsv, toXlsx } from "./sheet.js";
import { sign } from "./signs.js";
import { GUIDE, GUIDE_5S } from "./guide.js";
import { VIOLATIONS, SOURCES, NOT_VISIBLE } from "./violations.js";
import { checkHere, ready, remove, setUp, supported } from "./on-device.js";

const $ = (id) => document.getElementById(id);
const video = $("video");
const WIDTH = 1024;          // same downscale as the bench
const FORCE_MS = 30000;      // re-check a still scene this often
const MAX_EVENTS = 200;
const FIVE_S = { sort: "Sort", set_in_order: "Set in order", shine: "Shine", standardise: "Standardise", sustain: "Sustain" };

let code = localStorage.getItem("hazard-code") ?? "";
let source = null;           // { kind, name, stream?, url?, objectUrl?, youtube? }
let busy = false, lastTry = 0, lastOk = 0, lastThumb = null, still = false;
let checked = 0, skipped = 0;
let kept = [];               // a thinned-out record of checked frames, for the end-of-video report
let events = [];

// ---------- the site's own rules ----------
const RULES = { hats: "checked", vests: "checked", walkways: "checked", stack: "valueAsNumber" };
const rules = () => Object.fromEntries(Object.entries(RULES).map(([k, prop]) => [k, $(`rule-${k}`)[prop]]).filter(([, v]) => !Number.isNaN(v)));
for (const [k, v] of Object.entries(JSON.parse(localStorage.getItem("hazard-rules") ?? "{}"))) if (RULES[k]) $(`rule-${k}`)[RULES[k]] = v;
$("rules").addEventListener("change", () => { if ($("rule-stack").checkValidity()) localStorage.setItem("hazard-rules", JSON.stringify(rules())); });

// ---------- access code ----------
const fromLink = new URLSearchParams(location.hash.slice(1)).get("code");
if (fromLink) { code = fromLink; history.replaceState(null, "", location.pathname); }

const base64 = (dataUrl) => dataUrl.slice(dataUrl.indexOf(",") + 1);
const reason = (e) => e.name === "TimeoutError" ? "The model took too long to answer"
  : e.status || here() ? e.message : navigator.onLine ? "Could not reach the server" : "No internet";

async function post(path, body) {
  const r = await fetch(path, {
    method: "POST", signal: AbortSignal.timeout(path === "/api/report" ? 90000 : 45000),
    headers: { "content-type": "application/json", "x-access-code": code },
    body: JSON.stringify(body),
  });
  const answer = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(answer.error ?? `The server answered ${r.status}.`), { status: r.status });
  return answer;
}
const server = (frames, path = "/api/check") => post(path, { frames, rules: rules(), learn: $("save").checked, google: $("google").checked });

// The server when it can be reached, this device when it cannot or when the user prefers it.
const here = () => ready() && ($("here").checked || !navigator.onLine);
async function api(shots, path = "/api/check") {
  if (here()) return checkHere(shots, path, rules());
  try { return await server(shots.map(base64), path); } catch (e) {
    if (e.status || e.name === "TimeoutError" || !ready()) throw e;
    return checkHere(shots, path, rules());
  }
}

const showModel = (id) => { $("model").textContent = here() ? "Checking on this device" : navigator.onLine ? `Online. Model: ${id.split("/").pop()}` : "No internet"; };

async function unlock(message = "") {
  if (here() || !navigator.onLine) { showModel(""); return; }
  if (code) {
    try {
      const { model, google } = await server([]);
      $("google-pick").hidden = !google;
      localStorage.setItem("hazard-code", code);
      showModel(model);
      if ($("gate").open) $("gate").close();
      if ($("save").checked) saveNow().catch(() => {});
      return;
    } catch (e) { message = e.status ? e.message : "Could not reach the server. Check your connection and try again."; }
  }
  $("gate-error").textContent = message;
  if (!$("gate").open) $("gate").showModal();
}
$("gate").addEventListener("cancel", (e) => e.preventDefault());
$("gate-form").addEventListener("submit", (e) => { e.preventDefault(); code = $("code").value.trim(); unlock(); });

// ---------- sources ----------
function stop() {
  source?.stream?.getTracks().forEach((t) => t.stop());
  if (source?.objectUrl) URL.revokeObjectURL(source.objectUrl);
  source = null;
  $("stop").textContent = "Stop watching";
  video.srcObject = null; video.removeAttribute("src"); video.load(); video.controls = false;
  $("stage").querySelector("iframe")?.remove();
  $("photo").hidden = true; $("photo").removeAttribute("src");
  $("report").hidden = true; $("log").hidden = false; kept = [];
  $("empty").hidden = false; $("stop").hidden = true; $("full").hidden = true; $("camera-pick").hidden = true;
  for (const b of document.querySelectorAll(".sources [aria-pressed]")) b.removeAttribute("aria-pressed");
  show("idle", "Not watching", "Choose a photo or video to start");
}

async function start(next) {
  stop();
  source = next;
  lastThumb = null; lastTry = 0; lastOk = 0; still = false;
  if (next.stream) {
    video.srcObject = next.stream;
    next.stream.getVideoTracks()[0].addEventListener("ended", () => { if (source === next) stop(); });
  } else {
    video.crossOrigin = next.kind === "link" ? "anonymous" : null;
    video.src = next.url; video.controls = true;
  }
  if (next.youtube) {
    const player = document.createElement("iframe");
    player.title = "YouTube video";
    player.allow = "autoplay; encrypted-media";
    player.referrerPolicy = "strict-origin-when-cross-origin"; // YouTube refuses to play without a referrer
    player.src = `https://www.youtube-nocookie.com/embed/${next.youtube}?autoplay=1&mute=1&playsinline=1&rel=0`;
    $("stage").append(player);
  }
  $("empty").hidden = true; $("stop").hidden = false; $("full").hidden = false;
  $(`src-${next.kind}`)?.setAttribute("aria-pressed", "true");
  show("idle", "Starting", next.name);
  navigator.wakeLock?.request("screen").catch(() => {});
  try { await video.play(); } catch { /* the error event or the play button covers it */ }
}
const refused = (what) => (e) => {
  if (e.name === "NotAllowedError") show("idle", "Not watching", `${what} was not allowed`, "Allow it in the browser and try again.");
  else show("error", "Not checking", `${what} could not be opened`, e.message);
};

const openCamera = async (deviceId) => {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1920 }, ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: "environment" }) } });
  const track = stream.getVideoTracks()[0];
  await start({ kind: "camera", name: track.label || "Camera", stream });
  const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
  $("camera").replaceChildren(...cams.map((c, i) => new Option(c.label || `Camera ${i + 1}`, c.deviceId, false, c.deviceId === track.getSettings().deviceId)));
  $("camera-pick").hidden = cams.length < 2;
};
$("src-camera").onclick = () => openCamera().catch(refused("Camera"));
$("camera").onchange = (e) => openCamera(e.target.value).catch(refused("Camera"));
$("src-screen").hidden = !navigator.mediaDevices?.getDisplayMedia; // phones cannot share a screen
$("src-screen").onclick = async () => {
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15 }, audio: false });
    await start({ kind: "screen", name: "Shared screen", stream });
  } catch (e) { refused("Screen sharing")(e); }
};
$("src-file").onclick = () => $("file").click();
$("file").onchange = (e) => {
  const f = e.target.files[0]; e.target.value = "";
  if (f) openVideo(f);
};
const openVideo = (f) => { const objectUrl = URL.createObjectURL(f); start({ kind: "file", name: f.name, url: objectUrl, objectUrl }); };
$("src-photo").onclick = () => $("photo-file").click();
$("photo-file").onchange = (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) openPhoto(f); };
const openAny = (f) => { if (f?.type.startsWith("image/")) openPhoto(f); else if (f?.type.startsWith("video/")) openVideo(f); };
addEventListener("dragover", (e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); document.body.classList.add("dropping"); } });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("dropping"); });
addEventListener("drop", (e) => { document.body.classList.remove("dropping"); if (e.dataTransfer.files.length) { e.preventDefault(); openAny(e.dataTransfer.files[0]); } });
addEventListener("paste", (e) => { if (e.clipboardData.files.length) openAny(e.clipboardData.files[0]); });
async function openPhoto(f) {
  stop();
  const objectUrl = URL.createObjectURL(f);
  const mine = source = { kind: "photo", name: f.name, objectUrl };
  const photo = $("photo");
  photo.src = objectUrl;
  try { await photo.decode(); } catch {
    if (source !== mine) return;
    stop();
    show("error", "Not checked", "This photo could not be opened", "Use a JPEG, PNG or WebP. iPhone HEIC photos open in Safari, or export them as JPEG.");
    return;
  }
  if (source !== mine) return;
  photo.hidden = false; $("empty").hidden = true; $("log").hidden = true;
  $("stop").textContent = "Clear photo"; $("stop").hidden = false;
  $("src-photo").setAttribute("aria-pressed", "true");
  firstLook(mine, grab(photo, photo.naturalWidth, photo.naturalHeight));
  report([grab(photo, photo.naturalWidth, photo.naturalHeight, 1600)]);
}
$("link-form").onsubmit = (e) => {
  e.preventDefault();
  const url = $("link").value.trim().replace(/^(?!https?:)/, "https://");
  const id = youtubeId(url);
  stop();
  if (id) openYoutube(id);
  else if (/(^|\.)youtu(\.be|be\.com)$/.test(URL.parse(url)?.hostname ?? "")) show("idle", "Not watching", "That YouTube link is not a single video", "Open the video, then copy its link.");
  else if (URL.canParse(url)) start({ kind: "link", name: new URL(url).hostname, url });
  else show("idle", "Not watching", "That is not a link", "Paste the full address of a video.");
};
// No page may read YouTube's pixels, so the video plays here and the browser captures this tab,
// cropped to the player. Only Chromium browsers on a computer can crop a capture.
async function openYoutube(id) {
  if (!("CropTarget" in window)) {
    show("idle", "Not watching", "YouTube links need Chrome or Edge on a computer", "On this device, use the camera or open a video file.");
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15 }, audio: false, preferCurrentTab: true });
    await stream.getVideoTracks()[0].cropTo(await CropTarget.fromElement($("stage")));
  } catch (e) {
    stream?.getTracks().forEach((t) => t.stop());
    if (stream) show("idle", "Not watching", "Another tab or window was shared", "Try again and choose this tab.");
    else refused("Sharing this tab")(e);
    return;
  }
  start({ kind: "youtube", name: `YouTube ${id}`, stream, youtube: id });
}
$("stop").onclick = stop;
video.addEventListener("error", () => {
  if (!source) return;
  show("error", "Not checking", "This video could not be opened", source.kind === "link"
    ? "It must be a direct .mp4 or .m3u8 link whose site allows other pages to read it. If not, play it in a tab and use Share tab or screen."
    : "The browser cannot play this format. MP4 (H.264) and WebM work.");
});

// ---------- frames ----------
const full = document.createElement("canvas");
const tiny = Object.assign(document.createElement("canvas"), { width: 64, height: 36 });
const tinyCtx = tiny.getContext("2d", { willReadFrequently: true });

function thumbprint() {
  tinyCtx.drawImage(video, 0, 0, 64, 36);
  const { data } = tinyCtx.getImageData(0, 0, 64, 36);
  return Uint8Array.from({ length: 64 * 36 }, (_, i) => (data[i * 4] * 3 + data[i * 4 + 1] * 6 + data[i * 4 + 2]) / 10);
}
function grab(from = video, w = video.videoWidth, h = video.videoHeight, longest = WIDTH) {
  const scale = Math.min(1, longest / (from === video ? w : Math.max(w, h)));
  full.width = Math.round(w * scale);
  full.height = Math.round(h * scale);
  full.getContext("2d").drawImage(from, 0, 0, full.width, full.height);
  return full.toDataURL("image/jpeg", 0.85);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- full report ----------

/** The quick check of the live view, shown on the sign while the full report of the same photo is being written. */
async function firstLook(from, shot) {
  if (here() || !navigator.onLine) return;
  const r = await server([base64(shot)]).catch(() => null); // the report tells the user what went wrong
  if (!r || source !== from || from.reported) return;
  from.first = worst(r.hazards);
  if (from.first) show(from.first.severity, SIGNAL[from.first.severity], CLASSES[from.first.class], `${from.first.evidence}. First look: the full report follows.`, from.first.class);
  else show("idle", "Checking", "Nothing at first look", "The full report follows.");
}

async function report(shots) {
  const from = source;
  const photo = from.kind === "photo";
  $("full").disabled = true; $("full").textContent = "Writing report";
  if (photo) show("idle", "Checking", "Reading the photo", here() ? "This device is slower than the online check." : "A first answer in a few seconds, then the full report.");
  try {
    const r = await api(shots, "/api/report");
    if (source !== from) return;
    from.reported = true;
    showModel(r.model);
    const now = Date.now();
    drawReport(r, r.findings.map((f) => ({ id: crypto.randomUUID(), first: now, last: now, seen: 1, source: from.name, kind: photo ? "Photo" : "Video report",
      topic: f.aspect, title: f.title, severity: riskLevel(f.risk).level, risk: f.risk, evidence: f.evidence, action: f.action, verdict: "" })));
    if (photo) {
      const top = r.findings[0];
      if (top) show(riskLevel(top.risk).state, `${riskLevel(top.risk).level} risk`, top.title, top.action);
      else if (from.first) show(from.first.severity, SIGNAL[from.first.severity], CLASSES[from.first.class], `${from.first.evidence}. Seen at first look, but not in the full report: check it yourself.`, from.first.class);
      else show("none", "No hazard seen", r.fiveS.length ? "Nothing to report in this photo" : "None of the offline questions found a problem", r.fiveS.length ? "" : "The online check looks for much more.");
    }
  } catch (e) {
    if (source !== from) return;
    from.reported = true;
    if (e.status === 401) unlock(e.message);
    const why = reason(e);
    if (photo && !navigator.onLine && !ready()) { from.waiting = shots; show("error", "Not checked yet", "No internet", "Keep this page open. The photo is checked as soon as you are back online."); }
    else if (photo) show("error", "Not checked", why, "Choose the photo again to retry.");
    else { drawReport({ summary: `The report failed: ${why}`, findings: [], fiveS: [], good: [] }); }
  } finally { $("full").disabled = false; $("full").textContent = "Full report now"; }
}

$("full").onclick = () => {
  let now;
  try { if (video.videoWidth) now = grab(); } catch { /* the loop already explains an unreadable video */ }
  if (now) report([now]);
};
video.addEventListener("ended", () => {
  if (!source || source.stream) return;
  const worstFirst = events.filter((e) => e.source === source.name && e.live === false).sort((a, b) => RANK[b.severity] - RANK[a.severity]);
  const shots = pickFrames(worstFirst.map((e) => e.thumb), kept);
  if (shots.length) report(shots);
});

const el = (tag, text, cls = "") => Object.assign(document.createElement(tag), { textContent: text, className: cls });
function bullets(items) {
  const ul = document.createElement("ul");
  ul.append(...items.map((item) => { const li = document.createElement("li"); li.append(item); return li; }));
  return ul;
}

/** The Right and False alarm buttons. `mark` stores the new answer; pressing the same one again clears it. */
function verdictButtons(li, verdict, mark) {
  const row = el("div", "", "verdict");
  const draw = () => { li.dataset.verdict = verdict; for (const b of row.children) b.setAttribute("aria-pressed", String(verdict === b.value)); };
  for (const [value, text] of [["right", "Right"], ["wrong", "False alarm"]]) {
    const b = Object.assign(el("button", text), { type: "button", value });
    b.onclick = () => { verdict = verdict === value ? "" : value; draw(); mark(verdict); };
    row.append(b);
  }
  draw();
  return row;
}

function drawReport(r, rows = []) {
  rows.forEach(keep);
  $("report-summary").textContent = r.summary;
  $("findings").replaceChildren(...r.findings.map((f, i) => {
    const li = document.createElement("li");
    const { level } = riskLevel(f.risk);
    const badge = el("span", `${level} risk, ${f.risk} of 25`, "risk");
    badge.dataset.level = level;
    li.append(el("p", f.title, "title"), badge, el("span", `Likelihood ${f.likelihood}, severity ${f.severity}. ${f.aspect[0]?.toUpperCase() ?? ""}${f.aspect.slice(1)}`, "meta"),
      el("p", f.evidence));
    const fix = el("p", "");
    fix.append(el("b", "Fix: "), f.action);
    li.append(fix);
    if (GUIDE[f.aspect]) {
      const [rule, body, url] = GUIDE[f.aspect];
      const p = el("p", `${rule} `, "rule");
      p.append(Object.assign(el("a", `${body} guidance`), { href: url, target: "_blank", rel: "noopener" }));
      li.append(p);
    }
    li.append(verdictButtons(li, "", (verdict) => keep({ ...rows[i], verdict })));
    return li;
  }));
  $("five-s").replaceChildren(...r.fiveS.map((s) => {
    const row = document.createElement("div");
    row.append(el("dt", FIVE_S[s.name]), el("dd", s.score ? `${s.score} of 5` : "Not visible"), el("dd", s.note));
    return row;
  }));
  $("good").replaceChildren(...r.good.map((g) => el("li", g)));
  $("good").hidden = $("good-head").hidden = !r.good.length;
  $("report-rest").hidden = !r.fiveS.length;
  $("report").hidden = false;
}

// ---------- the loop ----------
async function tick() {
  const now = Date.now();
  if (lastOk && source) $("age").textContent = `${still ? "No movement. " : ""}Checked ${Math.round((now - lastOk) / 1000)} s ago`;
  if (!source || busy || $("gate").open || now - lastTry < $("interval").value * 1000) return;
  if (video.readyState < 2 || !video.videoWidth || video.paused || video.ended) return;

  lastTry = now;
  const from = source;
  if (from.youtube) {
    const { top, bottom } = $("stage").getBoundingClientRect();
    if (top < 0 || bottom > innerHeight) {
      show("error", "Not checking", "The video is not fully on screen", "Scroll or enlarge the window until all of it shows.");
      return;
    }
  }
  let print;
  try { print = thumbprint(); } catch {
    show("error", "Not checking", "This site does not let other pages read its video", "Play it in a tab and share that tab instead.");
    video.pause();
    return;
  }
  still = !changed(lastThumb, print);
  if (still && now - lastOk < FORCE_MS) { skipped++; tally(); return; }

  busy = true;
  try {
    const at = from.stream ? now : video.currentTime * 1000;
    const shots = [grab()];
    if ($("motion").checked) for (let i = 0; i < 2; i++) { await wait(500); if (source !== from) return; shots.push(grab()); }
    const result = await api(shots);
    if (source !== from) return;
    showModel(result.model);
    checked++; lastOk = Date.now(); lastThumb = print;
    kept.push(shots.at(-1));
    if (kept.length > 24) kept = kept.filter((_, i) => i % 2 === 0);
    const fresh = record(events, result.hazards, at, { source: from.name, live: !!from.stream, thumb: shots.at(-1) });
    events.length = Math.min(events.length, MAX_EVENTS);
    const top = worst(result.hazards);
    if (top) {
      const also = [...new Set(result.hazards.map((h) => h.class))].filter((c) => c !== top.class).map((c) => CLASSES[c]);
      show(top.severity, SIGNAL[top.severity], CLASSES[top.class], top.evidence + (also.length ? `. Also: ${also.join(", ")}` : ""), top.class);
    }
    else show("none", "No hazard seen", result.scene || "Nothing to report in the last frame");
    if (fresh.length && $("sound").checked) beep();
    for (const e of fresh) e.began = Date.now();
    for (const e of events) if (e.last === at && e.source === from.name) { e.ended = Date.now(); keep(eventRow(e)); }
    if (result.hazards.length) draw();
    tally();
  } catch (e) {
    if (source !== from) return;
    if (e.status === 401) unlock(e.message);
    show("error", "Not checking", reason(e), "Trying again at the next check.");
  } finally { busy = false; }
}
new Worker("tick.js").onmessage = tick;

// ---------- display ----------
function show(state, signal, headline, detail = "", cls = "") {
  $("placard").dataset.state = state;
  $("signal").textContent = signal;
  $("headline").textContent = headline;
  $("detail").textContent = detail;
  $("sign").hidden = !cls;
  $("sign").innerHTML = cls ? sign(cls) : "";
  if (state === "idle" || state === "error") { $("age").textContent = ""; lastOk = 0; }
  document.title = state in SIGNAL ? `${signal}: ${headline}` : "Hazard Watch";
}

const when = (e, t) => e.live ? new Date(t).toLocaleTimeString() : clock(t);

function tally() {
  const right = events.filter((e) => e.verdict === "right").length;
  const judged = events.filter((e) => e.verdict).length;
  $("tally").textContent = `Checked ${checked} ${checked === 1 ? "frame" : "frames"}`
    + (skipped ? `, skipped ${skipped} with no movement` : "") + "."
    + (judged ? ` ${right} of ${judged} judged alarms were right.` : "");
}

function draw() {
  $("none").hidden = events.length > 0;
  $("events").replaceChildren(...events.map((e) => {
    const li = document.createElement("li");
    li.innerHTML = `<img alt=""><div><p class="what"><span class="sign">${sign(e.class)}</span><span></span></p><p class="meta"></p></div>
      <p class="why"></p>`;
    li.querySelector("img").src = e.thumb;
    li.querySelector(".what span:last-child").textContent = CLASSES[e.class];
    li.querySelector(".meta").textContent = `${SIGNAL[e.severity]}. ${when(e, e.first)}` + (e.seen > 1 ? ` to ${when(e, e.last)}, seen ${e.seen} times` : ", seen once");
    li.querySelector(".why").textContent = e.evidence;
    li.append(verdictButtons(li, e.verdict, (verdict) => { e.verdict = verdict; keep(eventRow(e)); tally(); }));
    return li;
  }));
}

// ---------- the findings list and the database ----------
// Everything found while this page is open is in `list`. With saving on it also goes to the database, and `unsaved`
// keeps what has not arrived there yet, across a reload or a lost connection.
const list = new Map(), unsaved = new Map(JSON.parse(localStorage.getItem("hazard-unsaved") ?? "[]"));
let counts, saveTimer;
$("save").checked = localStorage.getItem("hazard-save") === "1";

const eventRow = (e) => ({ id: e.id, first: e.began, last: e.ended, seen: e.seen, source: e.live ? e.source : `${e.source} at ${clock(e.first)}`,
  kind: e.live ? "Live check" : "Video check", topic: "", title: CLASSES[e.class], severity: SIGNAL[e.severity], risk: null, evidence: e.evidence, action: "", verdict: e.verdict });

function keep(row) {
  list.set(row.id, row);
  if ($("save").checked) { unsaved.set(row.id, row); saveSoon(); }
  drawSaved();
}
const remember = () => localStorage.setItem("hazard-unsaved", JSON.stringify([...unsaved]));
const saveSoon = (ms = 3000) => { remember(); saveTimer ??= setTimeout(() => { saveTimer = undefined; saveNow().catch(() => {}); }, ms); };

async function saveNow() {
  try {
    do {
      const batch = [...unsaved.values()].slice(0, 100);
      counts = await post("/api/findings", { save: batch });
      for (const row of batch) if (unsaved.get(row.id) === row) unsaved.delete(row.id); // unless it was marked meanwhile
      remember();
    } while (unsaved.size);
    drawSaved();
  } catch (e) {
    if (e.status === 401) unlock(e.message);
    drawSaved(`Not saved yet: ${reason(e)}. Kept in this browser and sent later.`);
    if ($("save").checked && navigator.onLine) saveSoon(30000);
    throw e;
  }
}

function drawSaved(problem) {
  const on = $("save").checked;
  $("saved-text").textContent = problem ?? (on
    ? counts ? `${counts.total} saved, ${counts.marked} marked. False alarms you mark guide the next checks. Everyone with this access code shares this list.` : "Connecting to the database."
    : "Off: findings stay on this page until you close it. When on, the text of each finding is stored in your database, never the picture. Marking a false alarm tells the next checks to be careful about it.");
  $("wipe").hidden = !on || !counts?.total;
  $("xlsx").disabled = $("csv").disabled = !list.size && !(on && counts?.total);
}

$("save").onchange = () => {
  const on = $("save").checked;
  localStorage.setItem("hazard-save", on ? "1" : "");
  counts = undefined;
  if (on) for (const [id, row] of list) unsaved.set(id, row); else { unsaved.clear(); remember(); }
  drawSaved();
  if (on) saveNow().catch(() => {});
};
$("missed").onsubmit = (e) => {
  e.preventDefault();
  const now = Date.now();
  keep({ id: crypto.randomUUID(), first: now, last: now, seen: 1, source: source?.name ?? "", kind: "Added by a person", topic: "", title: $("missed-what").value.trim(),
    severity: "", risk: null, evidence: "", action: "", verdict: "missed" });
  $("missed-what").value = "";
};
$("wipe").onclick = async () => {
  if (!confirm("Delete all saved findings and marks, for everyone who uses this access code? This cannot be undone. Download them first if you need them.")) return;
  try {
    await post("/api/findings", { clear: true });
    unsaved.clear(); list.clear(); remember();
    counts = { total: 0, marked: 0 };
    drawSaved();
  } catch (e) { drawSaved(`Not deleted: ${reason(e)}.`); }
};

async function download(kind, make) {
  let rows = [...list.values()], note;
  try {
    if ($("save").checked) {
      await saveNow();
      const all = await post("/api/findings", { list: true });
      rows = all.findings;
      if (all.total > rows.length) note = `The file holds the newest ${rows.length} of ${all.total} findings.`;
    }
  } catch (e) { drawSaved(`No file was made, because the database could not be read: ${reason(e)}.`); return; }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(make(table(rows.sort((x, y) => y.last - x.last))));
  a.download = `safety-findings-${new Date().toISOString().slice(0, 16).replace(":", "")}.${kind}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  drawSaved(note);
}
$("xlsx").onclick = () => download("xlsx", toXlsx);
$("csv").onclick = () => download("csv", (cells) => new Blob(["\ufeff", toCsv(cells)], { type: "text/csv" }));
drawSaved();

let audio;
$("sound").onchange = (e) => { if (e.target.checked) { audio ??= new AudioContext(); audio.resume(); beep(); } };
function beep() {
  if (!audio) return;
  for (const t of [0, 0.25]) {
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = 880; g.gain.value = 0.2;
    o.connect(g).connect(audio.destination);
    o.start(audio.currentTime + t); o.stop(audio.currentTime + t + 0.15);
  }
}

$("print").onclick = () => print();
$("guide-5s").href = GUIDE_5S;

$("violations").append(
  ...Object.entries(VIOLATIONS).flatMap(([aspect, items]) => [el("h3", aspect[0].toUpperCase() + aspect.slice(1)), bullets(items.map(([v]) => v))]),
  el("h3", "What a picture cannot show"), bullets(NOT_VISIBLE),
  el("h3", "Where the list comes from"), bullets(Object.values(SOURCES).map(([name, href]) => Object.assign(el("a", name), { href, target: "_blank", rel: "noopener" }))));

// ---------- offline ----------
async function offlinePanel(note = "") {
  const done = ready();
  $("here-pick").hidden = !done;
  $("offline-bar").hidden = true;
  $("offline-go").disabled = false;
  $("offline-go").hidden = !done && !await supported();
  $("offline-go").textContent = done ? "Remove offline checks" : "Set up offline checks";
  $("offline-text").textContent = note || (done
    ? "Ready. Without internet, photos and videos are checked on this device against a short list of common hazards."
    : $("offline-go").hidden
      ? "This page opens without internet. A photo added offline waits here and is checked when you are back online. Checking on the device itself needs a computer with a graphics chip and a recent Chrome or Edge."
      : "This page opens without internet. To check photos offline too, download a small AI model once (about 1.8 GB, so use Wi-Fi, and a computer: phones may run out of memory). It looks for a short list of common hazards and is less accurate than the online check.");
}
$("offline-go").onclick = async () => {
  if (ready()) { $("here").checked = false; localStorage.removeItem("always-here"); await remove(); unlock(); return offlinePanel(); }
  $("offline-go").disabled = true; $("offline-bar").hidden = false; $("offline-bar").value = 0;
  const say = (percent) => { $("offline-bar").value = percent; $("offline-text").textContent = percent < 100 ? `Downloading: ${Math.floor(percent)}%. Keep this page open.` : "Starting the model."; };
  say(0);
  try { await setUp(say); offlinePanel(); } catch (e) { offlinePanel(`Offline checks were not set up. ${e.message}`); }
};
$("here").onchange = () => {
  localStorage.setItem("always-here", $("here").checked ? "1" : "");
  if (here()) showModel(""); else unlock();
};
addEventListener("offline", () => showModel(""));
addEventListener("online", async () => {
  await unlock();
  if (source?.waiting) { const shots = source.waiting; source.waiting = undefined; report(shots); }
});
$("google").checked = localStorage.getItem("hazard-google") === "1";
$("google").onchange = () => localStorage.setItem("hazard-google", $("google").checked ? "1" : "");
$("here").checked = localStorage.getItem("always-here") === "1";
navigator.serviceWorker?.register("sw.js");
offlinePanel();

unlock();
