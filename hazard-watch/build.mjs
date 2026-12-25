// Copies the on-device AI runtime from npm into public/vendor, so the page loads no code from other sites.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const out = new URL("public/vendor/", import.meta.url);
const from = (p) => new URL(`node_modules/${p}`, import.meta.url);
mkdirSync(out, { recursive: true });
cpSync(from("@huggingface/transformers/dist/transformers.min.js"), new URL("transformers.min.js", out));
cpSync(from("onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs"), new URL("ort.mjs", out));
// Zipped because the raw file is just over Cloudflare's 25 MiB limit for one asset. on-device.js unzips it.
writeFileSync(new URL("ort.wasm.gz", out), gzipSync(readFileSync(from("onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm")), { level: 9 }));
