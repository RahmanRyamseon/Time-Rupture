// Keeps the page itself working offline. The network wins when it is there, so updates show at once.
// The AI model is not here: transformers.js keeps it in its own cache.
const SHELL = ["/", "/app.js", "/logic.js", "/sheet.js", "/signs.js", "/guide.js", "/violations.js", "/checklist.js", "/on-device.js", "/ai-worker.js", "/tick.js", "/style.css", "/icon.svg", "/manifest.webmanifest",
  "/fonts/barlow-latin-400-normal.woff2", "/fonts/barlow-latin-600-normal.woff2",
  "/fonts/barlow-condensed-latin-600-normal.woff2", "/fonts/barlow-condensed-latin-700-normal.woff2"];

self.addEventListener("install", (e) => e.waitUntil(caches.open("shell").then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const { pathname, origin } = new URL(e.request.url);
  if (e.request.method !== "GET" || origin !== location.origin || !(SHELL.includes(pathname) || pathname.startsWith("/vendor/"))) return;
  e.respondWith((async () => {
    const cache = await caches.open("shell");
    const saved = await cache.match(pathname);
    const network = fetch(e.request).then((fresh) => {
      if (fresh.ok) e.waitUntil(cache.put(pathname, fresh.clone()));
      return fresh;
    });
    if (!saved) return network;
    const slow = new Promise((r) => setTimeout(r, 4000, saved));
    return Promise.race([network.catch(() => saved), slow]);
  })());
});
