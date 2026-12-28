"use strict";
/* CapNord GPS — coquille hors ligne.
   On met en cache l'application elle-même, pas les tuiles de carte du monde :
   la carte, la recherche et les itinéraires demandent Internet. */
const CACHE = "capnord-gps-v2";
const SHELL = [
  "./",
  "./index.html",
  "./css/app.css",
  "./js/app.js",
  "./js/i18n.js",
  "./manifest.webmanifest",
  "./icons/icon.svg",
  "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css",
  "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js"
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
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // Tuiles et APIs : toujours le réseau, jamais de fausse donnée en cache.
  if (url.hostname.endsWith("tile.openstreetmap.org") ||
      url.hostname === "nominatim.openstreetmap.org" ||
      url.hostname === "photon.komoot.io" ||
      url.hostname === "routing.openstreetmap.de" ||
      url.hostname === "overpass-api.de") {
    return;
  }
  if (e.request.mode === "navigate") {
    e.respondWith(
      fetch(e.request).catch(() => caches.match("./index.html"))
    );
    return;
  }
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return res;
    }))
  );
});
