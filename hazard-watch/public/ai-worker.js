// Runs the small AI model on this device, off the main thread. It answers one yes/no question at a time:
// at this size the model invents problems when asked to write freely, so the wording lives in checklist.js.
import { AutoProcessor, Qwen3_5ForConditionalGeneration, RawImage, env } from "./vendor/transformers.min.js";

const MODEL = "onnx-community/Qwen3.5-2B-ONNX", REVISION = "315216e893038beefcc6eba41ac168913dd0d879";
const LONGEST = 640; // the size the limits in checklist.js were set at
env.useWasmCache = false; // would load code from a blob: address, which the page's security policy blocks
env.remotePathTemplate = `{model}/resolve/${REVISION}/`; // the `revision` option misses one tokenizer request, which then fails offline

let loading;
async function load(progress) {
  const zipped = await fetch("vendor/ort.wasm.gz");
  if (!zipped.ok) throw new Error("The offline files could not be loaded.");
  env.backends.onnx.wasm.wasmBinary = await new Response(zipped.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  env.backends.onnx.wasm.wasmPaths = { mjs: new URL("vendor/ort.mjs", self.location).href };
  const options = { device: "webgpu", dtype: "q4", progress_callback: progress };
  const [processor, model] = await Promise.all([
    AutoProcessor.from_pretrained(MODEL, options), Qwen3_5ForConditionalGeneration.from_pretrained(MODEL, options)]);
  const ids = (...words) => words.map((w) => processor.tokenizer.encode(w)[0]);
  return { processor, model, yes: ids("yes", "Yes"), no: ids("no", "No") };
}

async function answer({ processor, model, yes, no }, image, question) {
  const prompt = processor.apply_chat_template([{ role: "user", content: [{ type: "image" }, { type: "text", text: `${question} Answer yes or no.` }] }],
    { add_generation_prompt: true, enable_thinking: false, tokenize: false });
  const output = await model(await processor(prompt, image));
  const last = output.logits.data.slice(-output.logits.dims.at(-1));
  for (const tensor of Object.values(output)) tensor?.dispose?.(); // or each answer leaves its cache in graphics memory
  const best = (tokens) => Math.max(...tokens.map((t) => last[t]));
  return 1 / (1 + Math.exp(best(no) - best(yes)));
}

self.onmessage = async ({ data: { id, frame, questions } }) => {
  try {
    loading ??= load((p) => { if (p.status === "progress_total") self.postMessage({ progress: p.progress }); });
    const ai = await loading;
    const scores = {};
    if (frame) {
      const full = await RawImage.fromBlob(frame);
      const scale = Math.min(1, LONGEST / Math.max(full.width, full.height));
      const image = await full.resize(Math.round(full.width * scale), Math.round(full.height * scale));
      for (const [key, question] of questions) scores[key] = await answer(ai, image, question);
    }
    self.postMessage({ id, scores });
  } catch (e) {
    loading = undefined;
    self.postMessage({ id, error: e.message });
  }
};
