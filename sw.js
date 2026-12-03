// Service worker: guarda o app para abrir offline e guarda os mapas já vistos.
const VERSION = "rota-v10";
const SHELL = [
  "./",
  "index.html",
  "style.css",
  "app.js",
  "manifest.webmanifest",
  "vendor/xlsx.full.min.js",
  "vendor/leaflet/leaflet.js",
  "vendor/leaflet/leaflet.css",
  "icons/icon-192.png",
  "icons/icon-512.png",
];
const TILES = "rota-tiles-v1";
const MAX_TILES = 800;

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(VERSION)
      .then((c) => c.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((ks) =>
        Promise.all(
          ks
            .filter((k) => k !== VERSION && k !== TILES)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});
async function trim(cache) {
  const keys = await cache.keys();
  if (keys.length > MAX_TILES)
    await Promise.all(
      keys.slice(0, keys.length - MAX_TILES).map((k) => cache.delete(k)),
    );
}
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.hostname.endsWith("tile.openstreetmap.org")) {
    e.respondWith(
      caches.open(TILES).then(async (c) => {
        const hit = await c.match(req);
        if (hit) return hit;
        try {
          const r = await fetch(req);
          if (r.ok) {
            c.put(req, r.clone());
            trim(c);
          }
          return r;
        } catch (err) {
          return new Response("", { status: 504 });
        }
      }),
    );
    return;
  }
  if (url.origin === location.origin) {
    e.respondWith(
      caches.match(req, { ignoreSearch: true }).then((hit) => {
        const net = fetch(req)
          .then((r) => {
            if (r.ok) caches.open(VERSION).then((c) => c.put(req, r.clone()));
            return r;
          })
          .catch(() => hit);
        return hit || net;
      }),
    );
  }
});
