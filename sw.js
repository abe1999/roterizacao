// Service worker do Rota: guarda o app para abrir sem internet.
// Troque o número da VERSION a cada atualização de qualquer arquivo.
const VERSION = "rota-v23";
const TILES = "rota-tiles";
const SHELL = [
  "./",
  "index.html",
  "app.js",
  "style.css",
  "manifest.webmanifest",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "vendor/fonts/inter-latin.woff2",
  "vendor/xlsx.full.min.js",
  "vendor/leaflet/leaflet.js",
  "vendor/leaflet/leaflet-rotate.js",
  "vendor/leaflet/leaflet.css",
  "vendor/leaflet/images/layers.png",
  "vendor/leaflet/images/layers-2x.png",
  "vendor/leaflet/images/marker-icon.png",
  "vendor/leaflet/images/marker-icon-2x.png",
  "vendor/leaflet/images/marker-shadow.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(VERSION)
      .then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => {}))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== VERSION && k !== TILES)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Mapa (OpenStreetMap): usa o que já foi visto; baixa e guarda o que for novo.
  if (url.hostname.endsWith("tile.openstreetmap.org")) {
    e.respondWith(
      (async () => {
        const cache = await caches.open(TILES);
        const hit = await cache.match(req);
        if (hit) return hit;
        try {
          const r = await fetch(req);
          if (r && r.ok) cache.put(req, r.clone());
          return r;
        } catch (err) {
          return hit || Response.error();
        }
      })(),
    );
    return;
  }

  // Cálculo de rotas (OSRM) e outros sites: sempre pela rede, sem guardar.
  if (url.origin !== location.origin) return;

  // Arquivos do app: rede primeiro (pega sempre a versão nova);
  // se estiver sem internet ou lento, usa o que está guardado.
  e.respondWith(
    (async () => {
      const cache = await caches.open(VERSION);
      try {
        const r = await Promise.race([
          fetch(req, { cache: "no-cache" }),
          new Promise((_, rej) =>
            setTimeout(() => rej(new Error("lento")), 4000),
          ),
        ]);
        if (r && r.ok) {
          cache.put(req, r.clone());
          return r;
        }
        throw new Error("http");
      } catch (err) {
        const hit = await caches.match(req, { ignoreSearch: true });
        return hit || fetch(req);
      }
    })(),
  );
});
