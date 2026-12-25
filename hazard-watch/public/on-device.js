// The page's side of the on-device AI in ai-worker.js.
import { liveChecks, CHECKS, toHazards, toReport, worstOf } from "./checklist.js";

let worker, next = 0, onProgress = () => {};
const waiting = new Map();

function end(why) {
  for (const { reject } of waiting.values()) reject(new Error(why || "The on-device AI stopped."));
  waiting.clear(); worker?.terminate(); worker = undefined;
}

function send(message) {
  if (!worker) {
    worker = new Worker("ai-worker.js", { type: "module" });
    worker.onmessage = ({ data }) => {
      if ("progress" in data) return onProgress(data.progress);
      const { resolve, reject } = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.error) reject(new Error(data.error)); else resolve(data.scores);
    };
    worker.onerror = (e) => end(e.message);
  }
  return new Promise((resolve, reject) => { waiting.set(++next, { resolve, reject }); worker.postMessage({ id: next, ...message }); });
}

/** A real graphics chip: software graphics take many minutes per photo. */
export async function supported() {
  const adapter = await navigator.gpu?.requestAdapter().catch(() => null);
  return !!adapter && !adapter.info.isFallbackAdapter;
}
export const ready = () => localStorage.getItem("on-device") === "1";

/** Downloads the model once and keeps it in the browser's storage. */
export async function setUp(progress) {
  onProgress = progress;
  await navigator.storage?.persist?.();
  await navigator.serviceWorker?.ready; // so the runtime files it loads are kept for offline use
  await send({});
  localStorage.setItem("on-device", "1");
}
export async function remove() {
  end("Offline checks were removed.");
  localStorage.removeItem("on-device");
  await caches.delete("transformers-cache");
}

/** Same answers as the server's /api/check and /api/report, from the fixed checklist. */
export async function checkHere(dataUrls, path, rules) {
  const live = path === "/api/check";
  const questions = (live ? liveChecks : CHECKS).filter((c) => c.key !== "hat" || rules.hats).map((c) => [c.key, c.ask]);
  const all = [];
  for (const url of live ? dataUrls.slice(-1) : dataUrls) {
    const jpeg = atob(url.split(",")[1]);
    const frame = new Blob([Uint8Array.from(jpeg, (c) => c.charCodeAt(0))], { type: "image/jpeg" });
    all.push(await send({ frame, questions }));
  }
  const scores = worstOf(all);
  return { ...(live ? toHazards(scores) : toReport(scores)), model: "on this device" };
}
