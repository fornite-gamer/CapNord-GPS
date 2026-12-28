"use strict";
/* CapNord GPS v6 — coquille hors ligne et mises à jour fiables.
   Les fichiers de l'app sont demandés au réseau d'abord afin qu'une PWA
   installée ne reste pas coincée sur un ancien JavaScript. Le cache ne sert
   que de repli hors ligne. Tuiles et APIs restent toujours au réseau. */
const CACHE = "capnord-gps-v11";
const SHELL = [
  "./",
  "./index.html",
  "./css/app.css?v=11",
  "./js/config.js?v=11",
  "./js/app.js?v=11",
  "./js/i18n.js?v=11",
  "./manifest.webmanifest",
  "./confidentialite.html",
  "./conditions.html",
  "./suppression-donnees.html",
  "./legal.css?v=11",
  "./legal.js?v=11",
  "./icons/icon.svg",
  "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css",
  "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js",
  "https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css",
  "https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js"
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.allSettled(SHELL.map((u) => c.add(u))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== "capnord-offline-v1").map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (e) => {
  if (e.data && e.data.type === "SKIP_WAITING") self.skipWaiting();
});

function isLiveApi(url) {
  return url.hostname.endsWith("tile.openstreetmap.org") ||
    url.hostname === "nominatim.openstreetmap.org" ||
    url.hostname === "photon.komoot.io" ||
    url.hostname === "routing.openstreetmap.de" ||
    url.hostname === "overpass-api.de" ||
    url.hostname.endsWith(".workers.dev");
}

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  if (url.hostname === "tiles.openfreemap.org") {
    e.respondWith(caches.open("capnord-offline-v1").then(async (cache) => {
      const hit = await cache.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    }));
    return;
  }
  if (isLiveApi(url)) return;

  if (e.request.mode === "navigate") {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put("./index.html", copy));
          return res;
        })
        .catch(() => caches.match("./index.html", { ignoreSearch: true }))
    );
    return;
  }

  if (url.origin === self.location.origin) {
    // Réseau d'abord pour HTML/CSS/JS/manifest : les correctifs arrivent
    // sans devoir désinstaller la PWA. Repli cache si hors ligne.
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(e.request, copy));
          }
          return res;
        })
        .catch(() => caches.match(e.request, { ignoreSearch: true }))
    );
    return;
  }

  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      if (res.ok || res.type === "opaque") {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
      }
      return res;
    }))
  );
});
