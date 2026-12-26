// Local server: static files, /api/* and /lists/* behave as on Netlify, with the
// same Content-Security-Policy. PORT=8888 by default. The index is built on first
// use (about a minute) and kept in .netlify/index; until then the page falls back.
import http from "node:http";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, normalize, extname } from "node:path";
import { fileURLToPath } from "node:url";
import records from "../netlify/functions/records.mts";
import news from "../netlify/functions/news.mts";
import { createHandler } from "../netlify/functions/screen.mts";
import { build } from "../netlify/lib/snapshot.mts";

const root = fileURLToPath(new URL("../public", import.meta.url));
const toml = await readFile(new URL("../netlify.toml", import.meta.url), "utf8");
const csp = toml.match(/Content-Security-Policy = "(.*)"/)[1];
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8" };
const indexDir = fileURLToPath(new URL("../.netlify/index", import.meta.url));
const building = {};
const screen = createHandler(async (kind) => {
  const file = join(indexDir, kind);
  const age = Date.now() - (await stat(file).catch(() => ({ mtimeMs: 0 }))).mtimeMs;
  if (age > 12 * 3600_000) {
    building[kind] ??= (async () => { const b = await build(kind); await mkdir(indexDir, { recursive: true }); await writeFile(file, b); })()
      .catch((e) => console.warn(e.message)).finally(() => { delete building[kind]; });
    throw new Error(`building the ${kind} index`);
  }
  return { data: await readFile(file) };
});
const port = Number(process.env.PORT ?? 8888);

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const send = async (r) => {
    const body = Buffer.from(await r.arrayBuffer()); // read first: a failure here must still be able to send a 502
    res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "text/plain" }).end(body);
  };
  try {
    if (url.pathname === "/api/news" || url.pathname === "/api/records") {
      if (req.method !== "POST") { res.writeHead(405).end(); return; }
      const chunks = []; for await (const c of req) chunks.push(c);
      return await send(await (url.pathname === "/api/news" ? news : records)(new Request(url, { method: "POST", body: Buffer.concat(chunks) })));
    }
    if (url.pathname === "/api/screen" || url.pathname === "/api/search") {
      const chunks = []; for await (const c of req) chunks.push(c);
      return await send(await screen(new Request(url, req.method === "POST" ? { method: "POST", body: Buffer.concat(chunks) } : {})));
    }
    if (url.pathname.startsWith("/lists/")) return await send(await fetch("https://data.opensanctions.org/datasets/latest/" + url.pathname.slice(7) + url.search));
    let file = join(root, normalize(decodeURIComponent(url.pathname)));
    if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
    if (file.endsWith("/")) file += "index.html"; else if (!extname(file)) file += ".html";
    const body = await readFile(file);
    res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream", "content-security-policy": csp }).end(body);
  } catch (e) { res.writeHead(e.code === "ENOENT" ? 404 : 502).end(); }
}).listen(port, "127.0.0.1", () => console.log(`http://localhost:${port}`));
