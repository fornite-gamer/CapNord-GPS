"use strict";
/* CapNord GPS — phase 1 réelle.
   Carte OpenStreetMap/Leaflet, recherche Photon/Nominatim, itinéraires OSRM (FOSSGIS),
   lieux Overpass. Aucun compte, aucune position codée en dur. */
(function () {
  const APP_VERSION = "11";
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const LS = {
    get(k, d) { try { const v = localStorage.getItem("capnord." + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem("capnord." + k, JSON.stringify(v)); } catch (e) {} }
  };

  const I18N = window.CAPNORD_I18N || {};
  const LANGS = window.CAPNORD_LANGS || [{ code: "fr", label: "Français", speech: "fr-CA" }];
  let lang = LS.get("lang", null);
  if (!lang || !I18N[lang]) {
    const nav = (navigator.language || "fr").slice(0, 2).toLowerCase();
    lang = I18N[nav] ? nav : "fr";
  }
  function t(key, vars) {
    let s = (I18N[lang] && I18N[lang][key]) || (I18N.fr && I18N.fr[key]) || key;
    if (vars) Object.keys(vars).forEach((k) => { s = s.replace("{" + k + "}", vars[k]); });
    return s;
  }
  function speechLang() {
    const l = LANGS.find((x) => x.code === lang);
    return l ? l.speech : "fr-CA";
  }

  const state = {
    me: null,            // {lat, lon, accuracy, speed, heading}
    lastKnown: LS.get("lastKnownPosition", null), // arrondie, locale seulement
    dest: null,          // {lat, lon, name}
    profile: "car",
    routes: [], routeIdx: 0,
    navigating: false,
    voice: LS.get("voice", true),
    watchId: null, follow: false,
    lastSpokenStep: -1, lastInstruction: "",
    favorites: LS.get("favorites", []),
    history: LS.get("history", []),
    stops: LS.get("stops", []),
    reports: LS.get("reports", []),
    communityReports: [],
    reportConsent: LS.get("reportConsent", false),
    reportPointSource: LS.get("reportPointSource", "me"),
    reportScope: LS.get("reportScope", "near"),
    reportVotes: LS.get("reportVotes", {}),
    reportAbuses: LS.get("reportAbuses", {}),
    reportOwnerTokens: LS.get("reportOwnerTokens", {}),
    reportTermsAccepted: LS.get("reportTermsAccepted", false),
    reportsLoading: false,
    trace: LS.get("trace", []),
    recording: false,
    sharing: false,
    poiActive: new Set()
  };

  /* ---------- Carte ---------- */
  const initialCenter = state.lastKnown && isFinite(state.lastKnown.lat) && isFinite(state.lastKnown.lon) &&
    Date.now() - Number(state.lastKnown.at || 0) < 7 * 86400000 ?
    [state.lastKnown.lat, state.lastKnown.lon] : [46.8, -71.2];
  const map = L.map("map", { zoomControl: true }).setView(initialCenter, initialCenter[0] === 46.8 ? 6 : 13);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(map);

  const meIcon = L.divIcon({ className: "", html: '<div class="me-icon"></div>', iconSize: [20, 20], iconAnchor: [10, 10] });
  const destIcon = L.divIcon({ className: "", html: '<div class="dest-icon">📍</div>', iconSize: [30, 30], iconAnchor: [15, 28] });
  let meMarker = null, meCircle = null, destMarker = null, routeLine = null, altLines = [];
  const poiLayer = L.layerGroup().addTo(map);
  const reportLayer = L.layerGroup().addTo(map);
  let traceLine = null, sharedMarker = null;

  function status(msg, isError) {
    const bar = $("#statusBar");
    if (!msg) { bar.hidden = true; return; }
    bar.textContent = msg;
    bar.className = isError ? "error" : "";
    bar.hidden = false;
    clearTimeout(status._timer);
    status._timer = setTimeout(() => { bar.hidden = true; }, 6000);
  }

  function fmtDist(m) {
    if (m == null || isNaN(m)) return "—";
    if (m < 1000) return Math.round(m / 10) * 10 + " " + t("meters");
    return (m / 1000).toFixed(m < 10000 ? 1 : 0).replace(".", lang === "en" ? "." : ",") + " " + t("km");
  }
  function fmtDur(s) {
    if (s == null || isNaN(s)) return "—";
    const mins = Math.round(s / 60);
    if (mins < 60) return mins + " " + t("min");
    return Math.floor(mins / 60) + " " + t("h") + " " + String(mins % 60).padStart(2, "0");
  }
  function haversine(a, b) {
    const R = 6371000, rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  /* ---------- Voix ---------- */
  function speak(text) {
    state.lastInstruction = text;
    if (!state.voice || !("speechSynthesis" in window)) return;
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = speechLang();
      const v = speechSynthesis.getVoices().find((x) => x.lang && x.lang.toLowerCase().startsWith(lang));
      if (v) u.voice = v;
      u.rate = 1.0;
      speechSynthesis.speak(u);
    } catch (e) {}
  }
  function renderVoiceBtn() {
    const b = $("#voiceToggle");
    b.textContent = state.voice ? "🔊" : "🔇";
    b.setAttribute("aria-pressed", String(state.voice));
    b.title = state.voice ? t("voiceOn") : t("voiceOff");
  }
  $("#voiceToggle").addEventListener("click", () => {
    state.voice = !state.voice;
    LS.set("voice", state.voice);
    renderVoiceBtn();
    if (!state.voice && "speechSynthesis" in window) speechSynthesis.cancel();
    status(state.voice ? t("voiceOn") : t("voiceOff"));
  });
  $("#listenBtn").addEventListener("click", () => {
    if (state.lastInstruction) { const keep = state.voice; state.voice = true; speak(state.lastInstruction); state.voice = keep; }
  });

  /* ---------- Position ---------- */
  function updateMe(pos) {
    const c = pos.coords;
    state.me = {
      lat: c.latitude, lon: c.longitude, accuracy: c.accuracy,
      speed: c.speed, heading: c.heading
    };
    state.lastKnown = {
      lat: Math.round(c.latitude * 1000) / 1000,
      lon: Math.round(c.longitude * 1000) / 1000,
      at: Date.now()
    };
    LS.set("lastKnownPosition", state.lastKnown);
    const ll = [c.latitude, c.longitude];
    if (!meMarker) {
      meMarker = L.marker(ll, { icon: meIcon }).addTo(map);
      meCircle = L.circle(ll, { radius: c.accuracy || 30, color: "#1e7bff", weight: 1, fillOpacity: 0.12 }).addTo(map);
    } else {
      meMarker.setLatLng(ll);
      meCircle.setLatLng(ll).setRadius(c.accuracy || 30);
    }
    let info = "◎ " + t("myPosition") + " · " + t("accuracy") + " ±" + Math.round(c.accuracy || 0) + " " + t("meters");
    if (c.speed != null && !isNaN(c.speed)) info += " · " + Math.round(c.speed * 3.6) + " " + t("kmh");
    if (c.heading != null && !isNaN(c.heading)) info += " · " + t("heading") + " " + Math.round(c.heading) + "°";
    meMarker.bindPopup(info);
    if (state.follow || state.navigating) map.panTo(ll);
    if (state.recording) recordPoint(state.me);
    checkReportVoiceAlerts();
    maybeRefreshReportsForMovement();
    if (state.navigating) navigationTick();
    if (window.__capnordLiveUpdate) window.__capnordLiveUpdate();
    return info;
  }
  function geoError(err) {
    status(err && err.code === 1 ? t("positionDenied") : t("positionUnavailable"), true);
  }
  function getPosition(options) {
    return new Promise((resolve, reject) => {
      if (!("geolocation" in navigator)) { reject(new Error("positionUnavailable")); return; }
      navigator.geolocation.getCurrentPosition(resolve, reject, options);
    });
  }
  function centerOnMe(zoom) {
    const point = state.me || state.lastKnown;
    if (!point) return false;
    map.invalidateSize();
    map.setView([point.lat, point.lon], Math.max(map.getZoom(), zoom || 15), { animate: true });
    return true;
  }
  async function locateOnce(center, options) {
    const opts = options || {};
    if (center !== false) centerOnMe(15);
    if (!("geolocation" in navigator)) {
      if (!opts.quiet) status(t("positionUnavailable"), true);
      return state.me || state.lastKnown || null;
    }
    if (!opts.quiet) status(t("locating"));
    try {
      let pos;
      try {
        pos = await getPosition({ enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
      } catch (firstErr) {
        if (firstErr && firstErr.code === 1) throw firstErr;
        pos = await getPosition({ enableHighAccuracy: false, timeout: 15000, maximumAge: 300000 });
      }
      const info = updateMe(pos);
      if (center !== false) centerOnMe(16);
      if (!opts.quiet) status(info);
      return state.me;
    } catch (err) {
      if (center !== false) centerOnMe(15);
      if (!opts.quiet) geoError(err);
      return state.me || state.lastKnown || null;
    }
  }
  async function refreshPositionIfPermitted(center) {
    if (state.me) { if (center) centerOnMe(15); return state.me; }
    try {
      if (!navigator.permissions || !navigator.permissions.query) return state.lastKnown || null;
      const permission = await navigator.permissions.query({ name: "geolocation" });
      if (permission.state !== "granted") return state.lastKnown || null;
      return await locateOnce(Boolean(center), { quiet: true });
    } catch (e) { return state.lastKnown || null; }
  }
  function startWatch() {
    if (state.watchId != null || !("geolocation" in navigator)) return;
    state.watchId = navigator.geolocation.watchPosition(updateMe, () => {},
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 2000 });
  }
  $("#locateBtn").addEventListener("click", async () => {
    state.follow = true;
    state.reportScope = "near";
    LS.set("reportScope", state.reportScope);
    $$("#reportScopeSeg button").forEach((b) => b.classList.toggle("active", b.dataset.scope === "near"));
    centerOnMe(15);
    const point = await locateOnce(true);
    startWatch();
    if (point && typeof fetchReports === "function") fetchReports(true, { center: point, scope: "near" });
  });

  /* ---------- Destination ---------- */
  function invalidateRoute() {
    const hadRoute = state.routes.length > 0 || state.navigating;
    state.routes = []; state.routeIdx = 0; state.lastSpokenStep = -1;
    state.navigating = false;
    altLines.forEach((l) => map.removeLayer(l)); altLines = [];
    routeLine = null;
    ["routeSummary", "tourSummary", "startBtn", "stopBtn", "navBanner"].forEach((id) => {
      const el = document.getElementById(id); if (el) el.hidden = true;
    });
    const alt = $("#alternatives"); if (alt) alt.innerHTML = "";
    const steps = $("#stepsList"); if (steps) steps.innerHTML = "";
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    return hadRoute;
  }
  function setDestination(lat, lon, name, center) {
    const previous = state.dest;
    const changed = !previous || Math.abs(previous.lat - lat) > 0.000001 ||
      Math.abs(previous.lon - lon) > 0.000001;
    const hadRoute = changed ? invalidateRoute() : false;
    state.dest = { lat: lat, lon: lon, name: name || t("selectedPlace") };
    if (hadRoute) status(t("destinationChanged"));
    if (destMarker) destMarker.setLatLng([lat, lon]);
    else destMarker = L.marker([lat, lon], { icon: destIcon }).addTo(map);
    destMarker.bindPopup(escapeHtml(state.dest.name));
    $("#destCard").hidden = false;
    $("#destName").textContent = state.dest.name;
    if (center) map.setView([lat, lon], Math.max(map.getZoom(), 14));
  }
  let reverseTimer = null;
  map.on("click", (e) => {
    const lat = e.latlng.lat, lon = e.latlng.lng;
    setDestination(lat, lon, t("fromMap"), false);
    clearTimeout(reverseTimer);
    reverseTimer = setTimeout(() => {
      fetch("https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&accept-language=" +
            encodeURIComponent(lang) + "&lat=" + lat + "&lon=" + lon)
        .then((r) => r.json())
        .then((d) => { if (d && d.display_name && state.dest && state.dest.lat === lat) setDestination(lat, lon, d.display_name, false); })
        .catch(() => {});
    }, 400);
  });

  /* ---------- Recherche robuste : Photon + Nominatim ----------
     Photon (Komoot, données OSM) sert aux suggestions pendant la frappe.
     Nominatim n'est appelé qu'à la recherche explicite, au plus ~1 req/s,
     avec requêtes structurées puis replis. La position de biais est arrondie
     à 2 décimales (~1 km) et seulement si l'utilisateur l'a déjà activée. */
  let searchTimer = null, searchSeq = 0, lastNominatimAt = 0;
  const searchCache = new Map();

  function stripAccents(s) {
    return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }
  function cleanQuery(s) {
    return String(s || "").replace(/\s+/g, " ").replace(/\s*,\s*/g, ", ").trim();
  }
  const ABBREV = {
    r: "rue", boul: "boulevard", bd: "boulevard", blvd: "boulevard",
    av: "avenue", ave: "avenue", ch: "chemin", rte: "route", mtee: "montée",
    imp: "impasse", pl: "place", sq: "square", ste: "sainte",
    rd: "road", ln: "lane", ct: "court", hwy: "highway", pkwy: "parkway",
    cres: "crescent", terr: "terrace", str: "strasse", c: "calle", cl: "calle"
  };
  function expandAbbreviations(s) {
    let out = " " + cleanQuery(s).replace(/\./g, " ") + " ";
    Object.keys(ABBREV).forEach((abbr) => {
      out = out.replace(new RegExp("\\b" + abbr + "\\b", "gi"), ABBREV[abbr]);
    });
    // Directions cardinales en fin de segment (ex. « Saint-Joseph E, Québec »)
    if (lang === "fr") {
      out = out.replace(/\bE(?=\s*(,|$))/g, "Est").replace(/\bO(?=\s*(,|$))/g, "Ouest")
               .replace(/\bN(?=\s*(,|$))/g, "Nord").replace(/\bS(?=\s*(,|$))/g, "Sud");
    }
    return cleanQuery(out);
  }
  function parseAddress(q) {
    const segments = cleanQuery(q).split(",").map((x) => x.trim()).filter(Boolean);
    const first = segments[0] || "";
    let civic = null, street = first;
    let m = first.match(/^(\d{1,6}[A-Za-z]?)\s+(.+)$/);
    if (m) { civic = m[1]; street = m[2]; }
    else {
      m = first.match(/^(.+?)\s+(\d{1,6}[A-Za-z]?)$/);
      if (m && /[A-Za-zÀ-ÿ]/.test(m[1])) { street = m[1]; civic = m[2]; }
    }
    return {
      civic: civic, street: street,
      city: segments.length > 1 ? segments[segments.length - 1] : "",
      region: segments.length > 2 ? segments[segments.length - 2] : "",
      segments: segments
    };
  }
  function queryVariants(q) {
    const original = cleanQuery(q);
    const expanded = expandAbbreviations(original);
    const variants = [original, expanded, stripAccents(expanded)];
    // « St » ambigu : saint (fr) ou street (en); « Dr » : docteur ou drive.
    if (/\bst\b/i.test(original)) {
      variants.push(expandAbbreviations(original.replace(/\bst\b/gi, "saint")));
      variants.push(expandAbbreviations(original.replace(/\bst\b/gi, "street")));
    }
    if (/\bdr\b/i.test(original)) {
      variants.push(expandAbbreviations(original.replace(/\bdr\b/gi, "docteur")));
      variants.push(expandAbbreviations(original.replace(/\bdr\b/gi, "drive")));
    }
    const parsed = parseAddress(expanded);
    if (parsed.civic) {
      // Repli sans numéro civique : rue + ville (résultat marqué approximatif)
      variants.push(cleanQuery([parsed.street, parsed.city].filter(Boolean).join(", ")));
      variants.push(stripAccents(cleanQuery([parsed.street, parsed.city].filter(Boolean).join(", "))));
    }
    const seen = new Set();
    return variants.filter((v) => {
      const k = stripAccents(v).toLowerCase();
      if (!v || v.length < 3 || seen.has(k)) return false;
      seen.add(k); return true;
    });
  }
  function biasPoint() {
    if (!state.me) return null;
    return { lat: Math.round(state.me.lat * 100) / 100, lon: Math.round(state.me.lon * 100) / 100 };
  }
  function fetchJson(url, timeoutMs) {
    const ctl = ("AbortController" in window) ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs || 9000) : null;
    return fetch(url, ctl ? { signal: ctl.signal } : {})
      .then((r) => { if (!r.ok) throw new Error("http " + r.status); return r.json(); })
      .finally(() => { if (timer) clearTimeout(timer); });
  }
  function photonResult(feature, parsed) {
    const p = feature.properties || {};
    const coords = (feature.geometry && feature.geometry.coordinates) || [];
    if (!isFinite(coords[0]) || !isFinite(coords[1])) return null;
    const streetLine = [p.housenumber, p.street].filter(Boolean).join(" ");
    const title = p.name && p.name !== p.street ? p.name : (streetLine || p.name || p.city || "");
    const parts = [streetLine && streetLine !== title ? streetLine : "", p.city, p.state, p.country]
      .filter(Boolean);
    const name = [title].concat(parts.filter((x) => x !== title)).join(", ");
    return {
      lat: coords[1], lon: coords[0], name: name, title: title || name,
      housenumber: p.housenumber || null, street: p.street || "",
      city: p.city || "", source: "photon",
      approximate: Boolean(parsed.civic && !p.housenumber)
    };
  }
  function photonSearch(q, parsed) {
    const params = new URLSearchParams({ q: q, limit: "8" });
    if (["fr", "en", "de", "it"].includes(lang)) params.set("lang", lang);
    const bias = biasPoint();
    if (bias) { params.set("lat", bias.lat); params.set("lon", bias.lon); }
    return fetchJson("https://photon.komoot.io/api/?" + params.toString())
      .then((d) => (d.features || []).map((f) => photonResult(f, parsed)).filter(Boolean));
  }
  function nominatimResult(row, parsed) {
    const a = row.address || {};
    const lat = parseFloat(row.lat), lon = parseFloat(row.lon);
    if (!isFinite(lat) || !isFinite(lon)) return null;
    return {
      lat: lat, lon: lon, name: row.display_name,
      title: row.name || String(row.display_name).split(",")[0],
      housenumber: a.house_number || null,
      street: a.road || a.pedestrian || a.footway || "",
      city: a.city || a.town || a.village || a.municipality || "",
      source: "nominatim",
      approximate: Boolean(parsed.civic && !a.house_number)
    };
  }
  function nominatimSearch(params, parsed) {
    const wait = Math.max(0, 1100 - (Date.now() - lastNominatimAt));
    return new Promise((resolve) => setTimeout(resolve, wait)).then(() => {
      lastNominatimAt = Date.now();
      const p = new URLSearchParams(Object.assign({
        format: "jsonv2", limit: "6", addressdetails: "1", "accept-language": lang
      }, params));
      const bias = biasPoint();
      if (bias) {
        p.set("viewbox", [bias.lon - 0.5, bias.lat + 0.5, bias.lon + 0.5, bias.lat - 0.5].join(","));
        p.set("bounded", "0");
      }
      return fetchJson("https://nominatim.openstreetmap.org/search?" + p.toString())
        .then((rows) => (rows || []).map((r) => nominatimResult(r, parsed)).filter(Boolean));
    });
  }
  function resultScore(r, parsed) {
    let score = 0;
    const hay = stripAccents((r.name + " " + r.street + " " + r.city)).toLowerCase();
    if (parsed.civic && r.housenumber &&
        stripAccents(String(r.housenumber)).toLowerCase() === stripAccents(parsed.civic).toLowerCase()) score += 100;
    stripAccents(parsed.street).toLowerCase().split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2)
      .forEach((w) => { if (hay.includes(w)) score += 8; });
    if (parsed.city && hay.includes(stripAccents(parsed.city).toLowerCase())) score += 30;
    if (r.approximate) score -= 25;
    if (state.me) score -= Math.min(30, Math.log10(1 + haversine(state.me, r) / 1000) * 8);
    return score;
  }
  function mergeResults(lists, parsed) {
    const byKey = new Map();
    lists.flat().forEach((r) => {
      const key = r.lat.toFixed(4) + "," + r.lon.toFixed(4) + "|" +
        stripAccents(r.title).toLowerCase();
      const old = byKey.get(key);
      if (!old || resultScore(r, parsed) > resultScore(old, parsed)) byKey.set(key, r);
    });
    return Array.from(byKey.values())
      .sort((a, b) => resultScore(b, parsed) - resultScore(a, parsed))
      .slice(0, 8);
  }
  function hasExact(results, parsed) {
    return !parsed.civic || results.some((r) => !r.approximate && r.housenumber);
  }
  async function searchPlaces(q, exhaustive, seq, onInterim) {
    const parsed = parseAddress(expandAbbreviations(q));
    const variants = queryVariants(q);
    const bias = biasPoint();
    const cacheKey = [lang, exhaustive ? "full" : "suggest",
      stripAccents(cleanQuery(q)).toLowerCase(),
      bias ? bias.lat + "," + bias.lon : ""].join("|");
    if (searchCache.has(cacheKey)) return searchCache.get(cacheKey);

    const lists = [];
    let failures = 0, attempts = 0;
    const photonVariants = variants.slice(0, exhaustive ? 4 : 2);
    for (const variant of photonVariants) {
      if (seq != null && seq !== searchSeq) return mergeResults(lists, parsed);
      attempts++;
      try {
        const rows = await photonSearch(variant, parsed);
        if (rows.length) lists.push(rows);
        if (hasExact(mergeResults(lists, parsed), parsed) && lists.length) break;
        if (!exhaustive && lists.length) break;
      } catch (e) { failures++; }
    }
    let results = mergeResults(lists, parsed);
    if (onInterim && seq === searchSeq) onInterim(results);

    // Repli automatique même pendant les suggestions : Photon -> Nominatim
    // structuré -> rue/ville sans numéro. Le seq annule les anciennes frappes.
    if (!results.length || !hasExact(results, parsed)) {
      const jobs = [];
      if (parsed.civic && parsed.city) {
        jobs.push({ street: parsed.civic + " " + parsed.street, city: parsed.city,
                    state: parsed.region || undefined });
      }
      if (parsed.city) jobs.push({ street: parsed.street, city: parsed.city });
      variants.slice(0, 3).forEach((v) => jobs.push({ q: v }));
      if (parsed.civic) {
        const withoutNumber = cleanQuery([parsed.street, parsed.city].filter(Boolean).join(", "));
        if (withoutNumber) jobs.push({ q: withoutNumber });
        const stripped = cleanQuery(expandAbbreviations(q).replace(/^\d{1,6}[A-Za-z]?\s+/, ""));
        if (stripped && stripped !== withoutNumber) jobs.push({ q: stripped });
      }
      for (const job of jobs.slice(0, 6)) {
        if (seq != null && seq !== searchSeq) return results;
        Object.keys(job).forEach((k) => { if (!job[k]) delete job[k]; });
        attempts++;
        try {
          const rows = await nominatimSearch(job, parsed);
          if (rows.length) lists.push(rows);
          results = mergeResults(lists, parsed);
          if (hasExact(results, parsed) && results.length) break;
        } catch (e) { failures++; }
      }
    }
    if (!results.length && attempts && failures === attempts) throw new Error("search service");
    searchCache.set(cacheKey, results);
    if (searchCache.size > 40) searchCache.delete(searchCache.keys().next().value);
    return results;
  }
  function renderSearchResults(results) {
    const list = $("#searchResults");
    list.innerHTML = "";
    if (!results.length) {
      list.innerHTML = "<li>" + escapeHtml(t("noResultsAdvice")) + "</li>";
      return;
    }
    results.forEach((r) => {
      const li = document.createElement("li");
      li.className = "clickable";
      const dist = state.me ? " · " + fmtDist(haversine(state.me, r)) : "";
      const approx = r.approximate ? " · 📍 " + t("approxAddress") : "";
      li.innerHTML = "<strong>" + escapeHtml(r.title) + "</strong>" +
        '<span class="sub">' + escapeHtml(r.name + dist + approx) + "</span>";
      li.addEventListener("click", () => {
        setDestination(r.lat, r.lon, r.name, true);
        $("#searchInput").value = r.name;
        status("📍 " + r.name);
        pushHistory({ lat: r.lat, lon: r.lon, name: r.name });
        list.innerHTML = "";
      });
      list.appendChild(li);
    });
  }
  function doSearch(q, exhaustive) {
    q = cleanQuery(q);
    const list = $("#searchResults");
    if (q.length < 3) { searchSeq++; list.innerHTML = ""; return; }
    const seq = ++searchSeq;
    list.innerHTML = '<li class="loading">' + escapeHtml(t("searching")) + "</li>";
    searchPlaces(q, Boolean(exhaustive), seq, (interim) => {
      if (seq !== searchSeq) return;
      if (interim.length) {
        renderSearchResults(interim);
        const note = document.createElement("li");
        note.className = "loading";
        note.textContent = t("searchingMore");
        list.appendChild(note);
      } else {
        list.innerHTML = '<li class="loading">' + escapeHtml(t("searchingMore")) + "</li>";
      }
    })
      .then((results) => { if (seq === searchSeq) renderSearchResults(results); })
      .catch(() => {
        if (seq === searchSeq) {
          list.innerHTML = '<li class="search-error">' + escapeHtml(t("searchError")) + "</li>";
        }
      });
  }
  $("#searchInput").addEventListener("input", (e) => {
    clearTimeout(searchTimer);
    const q = e.target.value;
    if (cleanQuery(q).length < 3) { searchSeq++; $("#searchResults").innerHTML = ""; return; }
    $("#searchResults").innerHTML = '<li class="loading">' + escapeHtml(t("searching")) + "</li>";
    searchTimer = setTimeout(() => doSearch(q, false), 350);
  });
  $("#searchBtn").addEventListener("click", () => doSearch($("#searchInput").value, true));
  $("#searchInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") doSearch(e.target.value, true);
  });
  window.__capnordSearch = { stripAccents, expandAbbreviations, parseAddress, queryVariants, searchPlaces, setDestination, invalidateRoute, state, version: APP_VERSION };

  /* ---------- Favoris / historique ---------- */
  function pushHistory(place) {
    state.history = [place].concat(state.history.filter((h) => h.name !== place.name)).slice(0, 10);
    LS.set("history", state.history);
    renderPlaces();
  }
  function renderPlaces() {
    const fav = $("#favList"), hist = $("#historyList");
    fav.innerHTML = state.favorites.length ? "" : "<li>" + escapeHtml(t("noFavorites")) + "</li>";
    state.favorites.forEach((f, i) => {
      const li = document.createElement("li");
      li.className = "clickable";
      li.innerHTML = "⭐ " + escapeHtml(f.name) + ' <button type="button" aria-label="' + escapeHtml(t("remove")) + '">✕</button>';
      li.addEventListener("click", () => setDestination(f.lat, f.lon, f.name, true));
      li.querySelector("button").addEventListener("click", (e) => {
        e.stopPropagation();
        state.favorites.splice(i, 1); LS.set("favorites", state.favorites); renderPlaces();
      });
      fav.appendChild(li);
    });
    hist.innerHTML = state.history.length ? "" : "<li>" + escapeHtml(t("noHistory")) + "</li>";
    state.history.forEach((h) => {
      const li = document.createElement("li");
      li.className = "clickable";
      li.textContent = "🕘 " + h.name;
      li.addEventListener("click", () => setDestination(h.lat, h.lon, h.name, true));
      hist.appendChild(li);
    });
  }
  $("#favBtn").addEventListener("click", () => {
    if (!state.dest) return;
    if (!state.favorites.some((f) => f.name === state.dest.name)) {
      state.favorites.unshift({ lat: state.dest.lat, lon: state.dest.lon, name: state.dest.name });
      LS.set("favorites", state.favorites);
      renderPlaces();
    }
    status("⭐ " + state.dest.name);
  });

  /* ---------- Itinéraires OSRM ---------- */
  const OSRM = {
    car: "https://routing.openstreetmap.de/routed-car/route/v1/driving/",
    truck: "https://routing.openstreetmap.de/routed-car/route/v1/driving/",
    bike: "https://routing.openstreetmap.de/routed-bike/route/v1/driving/",
    foot: "https://routing.openstreetmap.de/routed-foot/route/v1/driving/"
  };
  function fetchRoute(points, alternatives) {
    const coords = points.map((p) => p.lon.toFixed(6) + "," + p.lat.toFixed(6)).join(";");
    const base = OSRM[state.profile] + coords +
      "?overview=full&geometries=geojson&steps=true" + (alternatives ? "&alternatives=3" : "");
    const excludes = [];
    if (state.profile === "car" || state.profile === "truck") {
      const vs = LS.get("vehicleSettings", {});
      if (vs.avoidTolls) excludes.push("toll");
      if (vs.avoidMotorways) excludes.push("motorway");
      if (vs.avoidFerries) excludes.push("ferry");
    }
    const load = (url) => fetch(url).then((r) => r.json()).then((d) => {
      if (!d || d.code !== "Ok" || !d.routes || !d.routes.length) throw new Error("no route");
      return d.routes;
    });
    if (!excludes.length) return load(base);
    return load(base + "&exclude=" + excludes.join(",")).catch(() => {
      status(t("routeExcludeFallback"), true);
      return load(base);
    });
  }
  function stepText(step) {
    const m = step.maneuver || {};
    const type = m.type, mod = m.modifier || "";
    let base;
    if (type === "depart") base = t("depart");
    else if (type === "arrive") base = t("arrive");
    else if (type === "roundabout" || type === "rotary") base = t("roundabout", { n: m.exit || 1 });
    else if (type === "merge") base = t("merge");
    else if (type === "on ramp" || type === "off ramp") base = t("ramp");
    else if (type === "fork") base = t("fork", { side: mod.includes("left") ? t("left") : t("right") });
    else if (mod === "uturn") base = t("uturn");
    else if (mod === "left") base = t("turnLeft");
    else if (mod === "right") base = t("turnRight");
    else if (mod === "slight left") base = t("turnSlightLeft");
    else if (mod === "slight right") base = t("turnSlightRight");
    else if (mod === "sharp left") base = t("turnSharpLeft");
    else if (mod === "sharp right") base = t("turnSharpRight");
    else base = t("continueStraight");
    const road = [step.name, step.ref ? "(" + step.ref + ")" : ""].filter(Boolean).join(" ");
    let txt = base;
    if (road && type !== "arrive") txt += " " + t("onto") + " " + road;
    if (step.exits) txt += " · " + t("toward") + " " + step.exits;
    else if (step.destinations) txt += " · " + t("toward") + " " + step.destinations;
    return txt;
  }
  function stepArrow(step) {
    const m = (step && step.maneuver) || {};
    const mod = m.modifier || "";
    if (m.type === "arrive") return "🏁";
    if (m.type === "roundabout" || m.type === "rotary") return "🔄";
    if (mod === "uturn") return "↩️";
    if (mod.includes("left")) return mod.includes("slight") ? "↖️" : "⬅️";
    if (mod.includes("right")) return mod.includes("slight") ? "↗️" : "➡️";
    return "⬆️";
  }
  function drawRoute() {
    altLines.forEach((l) => map.removeLayer(l)); altLines = [];
    if (routeLine) { map.removeLayer(routeLine); routeLine = null; }
    state.routes.forEach((r, i) => {
      const latlngs = r.geometry.coordinates.map((c) => [c[1], c[0]]);
      if (i === state.routeIdx) {
        routeLine = L.polyline(latlngs, { color: "#1e7bff", weight: 7, opacity: 0.95 }).addTo(map);
        const overlay = L.polyline(latlngs, { color: "#ff2b3a", weight: 2, opacity: 0.9 }).addTo(map);
        overlay.bringToFront();
        altLines.push(routeLine, overlay);
      } else {
        const alt = L.polyline(latlngs, { color: "#5b7bb4", weight: 5, opacity: 0.55 }).addTo(map);
        alt.on("click", () => { state.routeIdx = i; drawRoute(); renderRoute(); });
        altLines.push(alt);
      }
    });
    if (routeLine) map.fitBounds(routeLine.getBounds(), { padding: [30, 30] });
  }
  function renderRoute() {
    const r = state.routes[state.routeIdx];
    const sum = $("#routeSummary");
    if (!r) { sum.hidden = true; $("#stepsList").innerHTML = ""; $("#startBtn").hidden = true; return; }
    const eta = new Date(Date.now() + r.duration * 1000);
    sum.hidden = false;
    sum.innerHTML =
      "<strong>" + fmtDur(r.duration) + "</strong> · " + fmtDist(r.distance) +
      "<br><span class='hint'>" + escapeHtml(t("arrival")) + " ≈ " +
      eta.toLocaleTimeString(speechLang(), { hour: "2-digit", minute: "2-digit" }) + "</span>";
    const altBox = $("#alternatives");
    altBox.innerHTML = "";
    if (state.routes.length > 1) {
      state.routes.forEach((a, i) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "chip" + (i === state.routeIdx ? " active" : "");
        b.textContent = (i === 0 ? "⚡ " + t("fastest") : t("alternative", { n: i + 1 })) +
                        " · " + fmtDur(a.duration) + " · " + fmtDist(a.distance);
        b.addEventListener("click", () => { state.routeIdx = i; drawRoute(); renderRoute(); });
        altBox.appendChild(b);
      });
    }
    const steps = [];
    r.legs.forEach((leg) => leg.steps.forEach((s) => steps.push(s)));
    r._steps = steps;
    const ol = $("#stepsList");
    ol.innerHTML = "";
    steps.forEach((s, i) => {
      const li = document.createElement("li");
      li.dataset.step = i;
      li.innerHTML = stepArrow(s) + " " + escapeHtml(stepText(s)) +
        (s.distance > 0 ? ' <span class="dist">' + fmtDist(s.distance) + "</span>" : "");
      ol.appendChild(li);
    });
    $("#startBtn").hidden = state.navigating;
  }
  function calculateRoute(fromRecalc) {
    if (!state.dest) { status(t("needDestination"), true); return Promise.reject(); }
    if (!state.me) {
      status(t("needPosition"), true);
      locateOnce(false);
      return Promise.reject();
    }
    if (!fromRecalc) status(t("calculating"));
    return fetchRoute([state.me, state.dest], true)
      .then((routes) => {
        state.routes = routes; state.routeIdx = 0; state.lastSpokenStep = -1;
        drawRoute(); renderRoute(); fetchReports(false);
        status("🧭 " + t("routeReady") + " · " + fmtDur(routes[0].duration) + " · " + fmtDist(routes[0].distance));
      })
      .catch(() => status(t("routeError"), true));
  }
  $("#routeBtn").addEventListener("click", () => calculateRoute(false));
  $$("#profileSeg button").forEach((b) => b.addEventListener("click", () => {
    $$("#profileSeg button").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    state.profile = b.dataset.profile;
    if (state.dest && state.me && state.routes.length) calculateRoute(false);
  }));

  /* ---------- Navigation en cours ---------- */
  let recalcCooldown = 0;
  function currentStepInfo() {
    const r = state.routes[state.routeIdx];
    if (!r || !r._steps || !state.me) return null;
    let best = null;
    r._steps.forEach((s, i) => {
      const loc = s.maneuver.location;
      const d = haversine(state.me, { lat: loc[1], lon: loc[0] });
      if (!best || d < best.dist) best = { step: s, idx: i, dist: d };
    });
    // Distance au tracé (échantillon des sommets)
    let off = Infinity;
    const coords = r.geometry.coordinates;
    for (let i = 0; i < coords.length; i += 2) {
      const d = haversine(state.me, { lat: coords[i][1], lon: coords[i][0] });
      if (d < off) off = d;
    }
    return { next: best, offRouteDist: off };
  }
  function navigationTick() {
    const info = currentStepInfo();
    if (!info) return;
    const r = state.routes[state.routeIdx];
    const steps = r._steps;
    // Prochaine manœuvre = premier pas pas encore dépassé (approximation par plus proche + suivant)
    let idx = Math.min(info.next.idx + (info.next.dist < 25 ? 1 : 0), steps.length - 1);
    const step = steps[idx];
    const loc = step.maneuver.location;
    const distTo = haversine(state.me, { lat: loc[1], lon: loc[0] });
    const instruction = t("inDistance", { d: fmtDist(distTo) }) + ", " + stepText(step).toLowerCase();
    $("#navArrow").textContent = stepArrow(step);
    $("#navInstruction").textContent = instruction;
    const after = steps[idx + 1];
    $("#navNext").textContent = after ? t("then") + " : " + stepText(after) : "";
    $$("#stepsList li").forEach((li) => li.classList.toggle("current", Number(li.dataset.step) === idx));
    if (idx !== state.lastSpokenStep && distTo < 400) {
      state.lastSpokenStep = idx;
      speak(instruction);
    } else {
      state.lastInstruction = instruction;
    }
    if (step.maneuver.type === "arrive" && distTo < 40) {
      speak(t("arrive"));
      stopNavigation();
      status("🏁 " + t("arrive"));
      return;
    }
    if (info.offRouteDist > 90 && Date.now() > recalcCooldown) {
      recalcCooldown = Date.now() + 30000;
      status(t("offRoute") + " " + t("recalculating"));
      speak(t("recalculating"));
      calculateRoute(true);
    }
  }
  function startNavigation() {
    if (!state.routes.length) { calculateRoute(false).then(startNavigation).catch(() => {}); return; }
    state.navigating = true; state.follow = true; state.lastSpokenStep = -1;
    startWatch();
    $("#navBanner").hidden = false;
    $("#startBtn").hidden = true;
    $("#stopBtn").hidden = false;
    status("🧭 " + t("navigating")); fetchReports(false);
    if (state.me) { map.setView([state.me.lat, state.me.lon], Math.max(map.getZoom(), 16)); navigationTick(); }
    const first = state.routes[state.routeIdx]._steps && state.routes[state.routeIdx]._steps[1];
    if (first) speak(stepText(first));
  }
  function stopNavigation() {
    state.navigating = false;
    $("#navBanner").hidden = true;
    $("#stopBtn").hidden = true;
    $("#startBtn").hidden = !state.routes.length;
    if ("speechSynthesis" in window) speechSynthesis.cancel();
  }
  $("#startBtn").addEventListener("click", startNavigation);
  $("#stopBtn").addEventListener("click", stopNavigation);

  /* ---------- Lieux réels (Overpass) ---------- */
  const POI = [
    { key: "police", icon: "🚔", q: '["amenity"="police"]' },
    { key: "hospital", icon: "🏥", q: '["amenity"="hospital"]' },
    { key: "pharmacy", icon: "💊", q: '["amenity"="pharmacy"]' },
    { key: "fuel", icon: "⛽", q: '["amenity"="fuel"]' },
    { key: "charging", icon: "🔌", q: '["amenity"="charging_station"]' },
    { key: "restaurant", icon: "🍽️", q: '["amenity"="restaurant"]' },
    { key: "cafe", icon: "☕", q: '["amenity"="cafe"]' },
    { key: "hotel", icon: "🏨", q: '["tourism"="hotel"]' },
    { key: "bank", icon: "🏦", q: '["amenity"="bank"]' },
    { key: "school", icon: "🏫", q: '["amenity"="school"]' },
    { key: "parking", icon: "🅿️", q: '["amenity"="parking"]' },
    { key: "transport", icon: "🚌", q: '["public_transport"="station"]' },
    { key: "park", icon: "🌳", q: '["leisure"="park"]' }
  ];
  function renderPoiChips() {
    const box = $("#poiChips");
    box.innerHTML = "";
    POI.forEach((p) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip" + (state.poiActive.has(p.key) ? " active" : "");
      b.textContent = p.icon + " " + t(p.key);
      b.addEventListener("click", () => {
        if (state.poiActive.has(p.key)) state.poiActive.delete(p.key);
        else state.poiActive.add(p.key);
        renderPoiChips();
      });
      box.appendChild(b);
    });
  }
  function loadPlaces() {
    const cats = POI.filter((p) => state.poiActive.has(p.key));
    if (!cats.length) { status(t("placesAround") + " : " + t("layers"), true); return; }
    const mc = map.getCenter();
    const c = state.me ? { lat: state.me.lat, lon: state.me.lon } : { lat: mc.lat, lon: mc.lng };
    const radius = 3000;
    const parts = cats.map((p) =>
      "node" + p.q + "(around:" + radius + "," + c.lat + "," + c.lon + ");" +
      "way" + p.q + "(around:" + radius + "," + c.lat + "," + c.lon + ");").join("");
    const query = "[out:json][timeout:25];(" + parts + ");out center 200;";
    status(t("loadingPlaces"));
    $("#loadPlacesBtn").disabled = true;
    fetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "data=" + encodeURIComponent(query)
    }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then((d) => {
        poiLayer.clearLayers();
        let n = 0;
        (d.elements || []).forEach((el) => {
          const lat = el.lat || (el.center && el.center.lat);
          const lon = el.lon || (el.center && el.center.lon);
          if (!lat || !lon) return;
          const tags = el.tags || {};
          const cat = cats.find((p) => {
            const m = p.q.match(/\["([^"]+)"="([^"]+)"\]/);
            return m && tags[m[1]] === m[2];
          }) || cats[0];
          const name = tags.name || t(cat.key);
          const icon = L.divIcon({ className: "", html: '<div class="poi-icon">' + cat.icon + "</div>", iconSize: [32, 32], iconAnchor: [16, 16] });
          const mk = L.marker([lat, lon], { icon: icon }).addTo(poiLayer);
          mk.bindPopup("<strong>" + cat.icon + " " + escapeHtml(name) + "</strong><br>" + escapeHtml(t(cat.key)) +
            (tags["addr:street"] ? "<br>" + escapeHtml([tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ")) : ""));
          mk.on("click", () => setDestination(lat, lon, name, false));
          n++;
        });
        status(t("placesFound", { n: n }));
      })
      .catch(() => status(t("placesError"), true))
      .finally(() => { $("#loadPlacesBtn").disabled = false; });
  }
  $("#loadPlacesBtn").addEventListener("click", loadPlaces);
  $("#layersBtn").addEventListener("click", () => {
    const p = $("#layersPanel");
    p.hidden = !p.hidden;
    if (!p.hidden) p.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  $("#layersClose").addEventListener("click", () => { $("#layersPanel").hidden = true; });

  /* ---------- Signalements communautaires ----------
     Avant activation Cloudflare : signalements privés sur l'appareil seulement.
     Après activation : API Cloudflare Worker + D1 bornée, aucun courriel,
     aucun suivi continu. Le point n'est envoyé qu'après consentement
     explicite et un toucher. */
  const REPORT_TYPES = {
    construction: { icon: "🚧", label: "reportConstruction", expiryMin: 7 * 24 * 60, voiceM: 1000 },
    police: { icon: "🚔", label: "reportPolice", expiryMin: 45, voiceM: 800 },
    accident: { icon: "💥", label: "reportAccident", expiryMin: 120, voiceM: 700 },
    closure: { icon: "⛔", label: "reportClosure", expiryMin: 24 * 60, voiceM: 1000 },
    traffic: { icon: "🚗", label: "reportTraffic", expiryMin: 45, voiceM: 800 },
    hazard: { icon: "⚠️", label: "reportHazard", expiryMin: 240, voiceM: 700 },
    stopped: { icon: "🛑", label: "reportStopped", expiryMin: 60, voiceM: 600 },
    weather: { icon: "🌧️", label: "reportWeather", expiryMin: 180, voiceM: 800 }
  };
  const REPORT_ICONS = Object.fromEntries(Object.entries(REPORT_TYPES).map(([k, v]) => [k, v.icon]));
  const spokenReportIds = new Set();
  let lastReportsFetchAt = 0, lastReportsFetchCenter = null, lastReportsFetchKey = "", reportsFetchSeq = 0, reportsInFlight = null, reportsInFlightKey = "";

  function reportDeviceToken() {
    let token = LS.get("reportDeviceToken", "");
    if (!token || String(token).length < 16) {
      token = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() :
        "capnord-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
      LS.set("reportDeviceToken", token);
    }
    return token;
  }
  function newOwnerToken() {
    return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() + "-" + Math.random().toString(36).slice(2) :
      "owner-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  }
  function backendConfig() {
    const c = window.CAPNORD_CONFIG || {};
    const url = String(c.reportsApiUrl || "").trim().replace(/\/+$/, "");
    // Seulement l'origine HTTPS publique du Worker; aucun secret côté app.
    if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(url)) return null;
    return { url: url };
  }
  function backendConfigured() { return Boolean(backendConfig()); }
  function reportsApi(path, options) {
    const c = backendConfig();
    if (!c) return Promise.reject(new Error("backend_not_configured"));
    const opts = options || {};
    return fetch(c.url + path, {
      method: opts.method || "GET",
      headers: Object.assign({
        "Accept": "application/json",
        "X-CapNord-Device": reportDeviceToken()
      }, opts.body ? { "Content-Type": "application/json" } : {}),
      body: opts.body ? JSON.stringify(opts.body) : undefined
    }).then(async (res) => {
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch (e) {}
      if (!res.ok) {
        const msg = (data && (data.error || data.message || data.code)) || ("HTTP " + res.status);
        throw new Error(String(msg).slice(0, 240));
      }
      return data;
    });
  }
  function normalizeReport(r, source) {
    const reportType = r && (r.type || r.report_type);
    if (!r || !REPORT_TYPES[reportType]) return null;
    const lat = Number(r.lat), lon = Number(r.lon);
    if (!isFinite(lat) || !isFinite(lon)) return null;
    const created = Number(r.created_at_ms || (r.created_at ? Date.parse(r.created_at) : r.at) || Date.now());
    const expiryMs = REPORT_TYPES[reportType].expiryMin * 60000;
    const expires = Number(r.expires_at_ms || (r.expires_at ? Date.parse(r.expires_at) : r.expires) || (created + expiryMs));
    return {
      id: String(r.id || r.report_id || ("local-" + created + "-" + Math.random().toString(36).slice(2, 8))),
      type: reportType, lat: lat, lon: lon,
      description: String(r.description || "").slice(0, 80),
      created_at: created, expires_at: expires,
      still_count: Number(r.still_count || 0), gone_count: Number(r.gone_count || 0),
      abuse_count: Number(r.abuse_count || 0),
      my_vote: r.my_vote || state.reportVotes[String(r.id || r.report_id || "")] || null,
      mine: Boolean(r.mine || state.reportOwnerTokens[String(r.id || r.report_id || "")]),
      gone_remaining: r.gone_remaining == null ? null : Number(r.gone_remaining),
      source: source || r.source || "local",
      merged: Boolean(r.merged)
    };
  }
  function pruneLocalReports() {
    const now = Date.now();
    const before = state.reports.length;
    state.reports = (state.reports || []).map((r) => normalizeReport(r, "local"))
      .filter((r) => r && r.expires_at > now).slice(-100);
    if (state.reports.length !== before) LS.set("reports", state.reports);
    return state.reports;
  }
  function allReports() {
    const byId = new Map();
    pruneLocalReports().forEach((r) => byId.set(r.id, r));
    (state.communityReports || []).map((r) => normalizeReport(r, "shared"))
      .filter((r) => r && r.expires_at > Date.now())
      .forEach((r) => byId.set(r.id, r));
    return Array.from(byId.values());
  }
  function pointSegmentDistance(p, a, b) {
    const rad = Math.PI / 180, kx = 6371000 * Math.cos(p.lat * rad) * rad, ky = 6371000 * rad;
    const px = p.lon * kx, py = p.lat * ky, ax = a.lon * kx, ay = a.lat * ky;
    const bx = b.lon * kx, by = b.lat * ky;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let u = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    u = Math.max(0, Math.min(1, u));
    return Math.hypot(px - (ax + u * dx), py - (ay + u * dy));
  }
  function routeDistance(report) {
    const route = state.routes[state.routeIdx];
    if (!route || !route.geometry || !route.geometry.coordinates || route.geometry.coordinates.length < 2) return null;
    const coords = route.geometry.coordinates;
    let best = Infinity;
    const step = coords.length > 1200 ? 2 : 1;
    for (let i = 0; i < coords.length - step; i += step) {
      const d = pointSegmentDistance(report,
        { lat: coords[i][1], lon: coords[i][0] },
        { lat: coords[i + step][1], lon: coords[i + step][0] });
      if (d < best) best = d;
      if (best < 20) break;
    }
    return best;
  }
  function reportDistances(r) {
    const mc = map.getCenter();
    const nearPoint = state.me || state.lastKnown || { lat: mc.lat, lon: mc.lng };
    return {
      fromMe: state.me ? haversine(state.me, r) : null,
      fromNear: haversine(nearPoint, r),
      fromRoute: routeDistance(r),
      inMap: map.getBounds().contains([r.lat, r.lon])
    };
  }
  function filteredReports() {
    const rows = allReports().map((r) => ({ report: r, dist: reportDistances(r) }));
    let out = rows;
    if (state.reportScope === "route") {
      out = rows.filter((x) => x.dist.fromRoute != null && x.dist.fromRoute <= 500);
      out.sort((a, b) => (a.dist.fromRoute - b.dist.fromRoute) || (a.dist.fromNear - b.dist.fromNear));
    } else if (state.reportScope === "map") {
      out = rows.filter((x) => x.dist.inMap);
      out.sort((a, b) => a.dist.fromNear - b.dist.fromNear);
    } else {
      out = rows.filter((x) => x.dist.fromNear <= 25000);
      out.sort((a, b) => a.dist.fromNear - b.dist.fromNear);
    }
    return out;
  }
  function formatAge(ms) {
    const mins = Math.max(0, Math.round(ms / 60000));
    if (mins < 1) return t("justNow");
    if (mins < 60) return t("agoMinutes", { n: mins });
    return t("agoHours", { n: Math.round(mins / 60) });
  }
  function formatExpiry(report) {
    const ms = report.expires_at - Date.now();
    if (ms <= 0) return t("gone");
    const mins = Math.ceil(ms / 60000);
    if (mins < 60) return t("expiresIn", { d: t("inMinutes", { n: mins }) });
    if (mins <= 48 * 60) return t("expiresIn", { d: t("inHours", { n: Math.round(mins / 60) }) });
    return t("expiresIn", { d: new Date(report.expires_at).toLocaleDateString(speechLang()) });
  }
  function reportMeta(r, dist) {
    const parts = [formatAge(Date.now() - r.created_at), formatExpiry(r)];
    if (dist.fromMe != null) parts.unshift(t("distanceAway", { d: fmtDist(dist.fromMe) }));
    if (dist.fromRoute != null && state.routes.length) parts.push(t("onRoute") + " · " + fmtDist(dist.fromRoute));
    parts.push(t("confirmations", { n: r.still_count || 0 }));
    return parts.join(" · ");
  }
  function makeReportActionButton(action, report, label, selected, disabled) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn" + (selected ? " selected" : "");
    b.textContent = label;
    b.disabled = Boolean(disabled);
    b.addEventListener("click", () => handleReportAction(action, report));
    return b;
  }
  function reportActionsElement(r) {
    const box = document.createElement("div");
    box.className = "report-actions";
    const myVote = r.my_vote || state.reportVotes[r.id];
    box.appendChild(makeReportActionButton("still", r, "✅ " + t("stillThere"), myVote === "still", false));
    box.appendChild(makeReportActionButton("gone", r, "❌ " + t("gone"), myVote === "gone", false));
    if (r.source === "local") {
      box.appendChild(makeReportActionButton("delete", r, "🗑️ " + t("deleteReport"), false, false));
    } else if (r.mine || state.reportOwnerTokens[r.id]) {
      box.appendChild(makeReportActionButton("removeMine", r, "🗑️ " + t("removeMyReport"), false, false));
    } else {
      box.appendChild(makeReportActionButton("abuse", r, "🚨 " + t("reportAbuse"), false, Boolean(state.reportAbuses[r.id])));
      box.appendChild(makeReportActionButton("block", r, "🚫 " + t("blockReporter"), false, false));
    }
    return box;
  }
  function renderReportsBackendStatus() {
    const box = $("#reportsBackendStatus");
    if (!box) return;
    const active = backendConfigured();
    box.className = "card report-status" + (active ? " active" : "");
    box.textContent = (active ? "🌐 " : "🔒 ") + t(active ? "sharingActive" : "sharingNotActive");
  }
  function renderReports() {
    renderReportsBackendStatus();
    reportLayer.clearLayers();
    const rows = filteredReports();
    rows.forEach(({ report: r, dist }) => {
      const meta = REPORT_TYPES[r.type];
      const icon = L.divIcon({ className: "", html: '<div class="poi-icon report-icon">' + meta.icon + "</div>", iconSize: [34, 34], iconAnchor: [17, 17] });
      const popup = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = meta.icon + " " + t(meta.label);
      popup.appendChild(title);
      const metaEl = document.createElement("div");
      metaEl.textContent = reportMeta(r, dist) + " · " + t(r.source === "local" ? "localPrivateReports" : "sharedReport");
      popup.appendChild(metaEl);
      if (r.description) {
        const d = document.createElement("div");
        d.textContent = r.description;
        popup.appendChild(d);
      }
      popup.appendChild(reportActionsElement(r));
      L.marker([r.lat, r.lon], { icon: icon }).addTo(reportLayer).bindPopup(popup);
    });

    const list = $("#reportsList");
    if (!list) return;
    list.innerHTML = "";
    if (state.reportsLoading) {
      const li = document.createElement("li");
      li.className = "loading";
      li.textContent = t("reportsLoading");
      list.appendChild(li);
    }
    if (state.reportScope === "route" && !state.routes.length) {
      const li = document.createElement("li");
      li.textContent = t("needRouteForReports");
      list.appendChild(li);
      return;
    }
    if (!rows.length && !state.reportsLoading) {
      const li = document.createElement("li");
      li.textContent = t("noReports");
      list.appendChild(li);
      return;
    }
    rows.forEach(({ report: r, dist }) => {
      const meta = REPORT_TYPES[r.type];
      const li = document.createElement("li");
      const head = document.createElement("div");
      head.className = "report-head";
      const title = document.createElement("span");
      title.className = "report-title";
      title.textContent = meta.icon + " " + t(meta.label);
      const badge = document.createElement("span");
      badge.className = "report-badge" + (r.source === "local" ? " local" : "");
      badge.textContent = t(r.source === "local" ? "localPrivateReports" : "sharedReport");
      head.appendChild(title); head.appendChild(badge);
      li.appendChild(head);
      const metaEl = document.createElement("div");
      metaEl.className = "report-meta";
      metaEl.textContent = reportMeta(r, dist);
      li.appendChild(metaEl);
      if (r.description) {
        const d = document.createElement("div");
        d.className = "report-desc";
        d.textContent = r.description;
        li.appendChild(d);
      }
      li.appendChild(reportActionsElement(r));
      li.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        map.setView([r.lat, r.lon], Math.max(map.getZoom(), 15));
      });
      list.appendChild(li);
    });
  }
  function reportsQueryCenterAndRadius() {
    const route = state.routes[state.routeIdx];
    if (state.reportScope === "route" && route && route.geometry && route.geometry.coordinates.length) {
      const coords = route.geometry.coordinates;
      const mid = coords[Math.floor(coords.length / 2)];
      return {
        center: { lat: mid[1], lon: mid[0] },
        radius: Math.min(50000, Math.max(10000, (route.distance || 0) / 2 + 5000))
      };
    }
    const mc = map.getCenter();
    const center = state.reportScope === "map" ? { lat: mc.lat, lon: mc.lng } :
      (state.me || state.lastKnown || null);
    return { center: center, radius: state.reportScope === "map" ? 50000 : 25000 };
  }
  function fetchReports(force, override) {
    if (!backendConfigured()) { renderReports(); return Promise.resolve([]); }
    const q = override && override.center ?
      { center: override.center, radius: override.radius || 25000 } : reportsQueryCenterAndRadius();
    if (!q.center) { renderReports(); return Promise.resolve(state.communityReports); }
    const key = [override && override.scope || state.reportScope,
      Math.round(q.center.lat * 1000), Math.round(q.center.lon * 1000), Math.round(q.radius)].join("|");
    const now = Date.now();
    const centerMoved = !lastReportsFetchCenter || haversine(q.center, lastReportsFetchCenter) > 1000;
    if (reportsInFlight && reportsInFlightKey === key) return reportsInFlight;
    if (!force && key === lastReportsFetchKey && now - lastReportsFetchAt < 20000) {
      renderReports(); return Promise.resolve(state.communityReports);
    }
    if (force && key === lastReportsFetchKey && !centerMoved && now - lastReportsFetchAt < 2000) {
      renderReports(); return Promise.resolve(state.communityReports);
    }
    const seq = ++reportsFetchSeq;
    state.reportsLoading = true;
    renderReports();
    const params = new URLSearchParams({
      lat: String(Math.round(q.center.lat * 1000) / 1000),
      lon: String(Math.round(q.center.lon * 1000) / 1000),
      radius_m: String(Math.round(q.radius)),
      limit: "200"
    });
    reportsInFlightKey = key;
    reportsInFlight = reportsApi("/v1/reports?" + params.toString()).then((data) => {
      const rows = data && data.reports;
      if (seq !== reportsFetchSeq) return state.communityReports;
      state.communityReports = Array.isArray(rows) ? rows : [];
      lastReportsFetchAt = Date.now();
      lastReportsFetchCenter = q.center;
      lastReportsFetchKey = key;
      return state.communityReports;
    }).catch(() => {
      // La lecture n'utilise aucun compteur création/vote. En cas d'échec,
      // garder les alertes déjà connues et afficher une erreur de lecture.
      if (seq === reportsFetchSeq) status(t("reportsReadError"), true);
      return state.communityReports;
    }).finally(() => {
      if (reportsInFlightKey === key) { reportsInFlight = null; reportsInFlightKey = ""; }
      if (seq === reportsFetchSeq) { state.reportsLoading = false; renderReports(); }
    });
    return reportsInFlight;
  }
  function maybeRefreshReportsForMovement() {
    if (!backendConfigured() || !state.me || document.hidden) return;
    const alertsOpen = $("#page-alerts") && $("#page-alerts").classList.contains("active");
    if (!state.navigating && !alertsOpen) return;
    if (Date.now() - lastReportsFetchAt < 60000) return;
    if (!lastReportsFetchCenter || haversine(state.me, lastReportsFetchCenter) > 3000) fetchReports(true);
  }
  function getReportPoint() {
    if (state.reportPointSource === "map") {
      const c = map.getCenter();
      return Promise.resolve({ lat: c.lat, lon: c.lng });
    }
    if (state.me) return Promise.resolve({ lat: state.me.lat, lon: state.me.lon });
    if (!("geolocation" in navigator)) return Promise.reject(new Error("position"));
    status(t("locating"));
    return new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition((pos) => {
        updateMe(pos);
        resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude });
      }, reject, { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 });
    });
  }
  function setReportButtonsDisabled(disabled) {
    $$("#reportBtns button").forEach((b) => { b.disabled = disabled; });
  }
  function createReport(type) {
    if (!REPORT_TYPES[type]) return;
    if (!$("#consentReport").checked) {
      status(t("consentRequired"), true);
      $("#consentReport").focus();
      return;
    }
    if (!$("#acceptReportTerms").checked) {
      status(t("reportTermsRequired"), true);
      $("#acceptReportTerms").focus();
      return;
    }
    const description = $("#reportDescription").value.trim().slice(0, 80);
    setReportButtonsDisabled(true);
    const ownerToken = newOwnerToken();
    getReportPoint().then((point) => {
      if (backendConfigured()) {
        return reportsApi("/v1/reports", {
          method: "POST",
          body: {
            type: type,
            lat: Math.round(point.lat * 100000) / 100000,
            lon: Math.round(point.lon * 100000) / 100000,
            description: description,
            deviceToken: reportDeviceToken(),
            ownerToken: ownerToken
          }
        }).then((data) => {
          const row = data && data.report;
          if (row && (row.mine || !row.merged)) {
            state.reportOwnerTokens[String(row.id)] = ownerToken;
            LS.set("reportOwnerTokens", state.reportOwnerTokens);
          }
          const report = normalizeReport(row, "shared");
          if (report) {
            state.communityReports = [report].concat(state.communityReports.filter((r) => r.id !== report.id));
            spokenReportIds.add(report.id);
          }
          $("#reportDescription").value = "";
          status(REPORT_TYPES[type].icon + " " + t(report && report.merged ? "reportDuplicate" : "reportSentShared"));
          renderReports();
          fetchReports(true);
        });
      }
      const now = Date.now();
      const report = normalizeReport({
        id: "local-" + now + "-" + Math.random().toString(36).slice(2, 9),
        type: type, lat: point.lat, lon: point.lon, description: description,
        created_at: now, expires_at: now + REPORT_TYPES[type].expiryMin * 60000,
        source: "local"
      }, "local");
      state.reports.unshift(report);
      state.reports = state.reports.slice(0, 100);
      LS.set("reports", state.reports);
      spokenReportIds.add(report.id);
      $("#reportDescription").value = "";
      status(REPORT_TYPES[type].icon + " " + t("reportSentLocal"));
      renderReports();
      return null;
    }).catch((err) => {
      const msg = String(err && err.message || "");
      if (/create_rate_limited/i.test(msg)) status(t("reportCreateRateLimited"), true);
      else if (/rate_limit|too_many/i.test(msg)) status(t("reportRateLimited"), true);
      else if (err && err.code === 1) status(t("positionDenied"), true);
      else status(t("reportsError"), true);
    }).finally(() => setReportButtonsDisabled(false));
  }
  function handleReportAction(action, report) {
    if (action === "delete" || (report.source === "local" && action === "gone")) {
      state.reports = pruneLocalReports().filter((r) => r.id !== report.id);
      LS.set("reports", state.reports);
      status(t("reportRemoved"));
      renderReports();
      return;
    }
    if (report.source === "local" && action === "still") {
      const now = Date.now();
      state.reports = pruneLocalReports().map((r) => {
        if (r.id !== report.id) return r;
        r.still_count = (r.still_count || 0) + 1;
        r.expires_at = Math.min(r.created_at + REPORT_TYPES[r.type].expiryMin * 60000 * 3,
          Math.max(r.expires_at, now + REPORT_TYPES[r.type].expiryMin * 30000));
        return r;
      });
      state.reportVotes[report.id] = "still";
      LS.set("reports", state.reports); LS.set("reportVotes", state.reportVotes);
      status(t("voteThanks"));
      renderReports();
      return;
    }
    if (!backendConfigured()) { status(t("sharingNotActive"), true); return; }
    const path = "/v1/reports/" + encodeURIComponent(report.id) +
      (action === "abuse" ? "/abuse" : action === "block" ? "/block" : action === "removeMine" ? "/delete" : "/vote");
    const ownerToken = state.reportOwnerTokens[report.id] || undefined;
    const payload = action === "abuse" || action === "block" ?
      { deviceToken: reportDeviceToken() } :
      action === "removeMine" ?
        { deviceToken: reportDeviceToken(), ownerToken: ownerToken } :
        { vote: action, deviceToken: reportDeviceToken(), ownerToken: ownerToken };
    reportsApi(path, { method: "POST", body: payload }).then((data) => {
      const row = data && data.report;
      if (action === "block") {
        state.communityReports = state.communityReports.filter((x) => String(x.id || x.report_id) !== report.id);
        status(t("reporterBlocked"));
      } else if (action === "abuse") {
        state.reportAbuses[report.id] = Date.now();
        LS.set("reportAbuses", state.reportAbuses);
        status(t("abuseThanks"));
      } else if (action === "removeMine" || (row && row.removed)) {
        delete state.reportOwnerTokens[report.id];
        LS.set("reportOwnerTokens", state.reportOwnerTokens);
        status(t("reportRemoved"));
      } else {
        state.reportVotes[report.id] = action;
        LS.set("reportVotes", state.reportVotes);
        if (action === "gone" && row && row.gone_remaining != null) {
          status(t("goneThanksRemaining", { n: row.gone_remaining }));
        } else status(t("voteThanks"));
      }
      if (row && row.status && row.status !== "active") {
        state.communityReports = state.communityReports.filter((r) => String(r.id || r.report_id) !== report.id);
      } else if (row) {
        const updated = normalizeReport(row, "shared");
        if (updated) state.communityReports = state.communityReports.map((r) =>
          String(r.id || r.report_id) === report.id ? updated : r);
      }
      renderReports();
      fetchReports(true);
    }).catch((err) => {
      const msg = String(err && err.message || "");
      status(/vote_rate_limited/i.test(msg) ? t("reportVoteRateLimited") :
        /abuse_rate_limited/i.test(msg) ? t("reportAbuseRateLimited") :
        /block_rate_limited/i.test(msg) ? t("blockRateLimited") :
        /delete_rate_limited/i.test(msg) ? t("reportDeleteRateLimited") :
        /rate_limit|too_many/i.test(msg) ? t("reportRateLimited") : t("reportsError"), true);
    });
  }
  function checkReportVoiceAlerts() {
    if (!state.navigating || !state.me || !state.voice) return;
    const candidates = allReports().map((r) => ({ report: r, dist: reportDistances(r) }))
      .filter((x) => !spokenReportIds.has(x.report.id) &&
        x.dist.fromMe != null && x.dist.fromMe <= REPORT_TYPES[x.report.type].voiceM &&
        (x.dist.fromRoute == null || x.dist.fromRoute <= 350))
      .sort((a, b) => a.dist.fromMe - b.dist.fromMe);
    if (!candidates.length) return;
    const first = candidates[0];
    spokenReportIds.add(first.report.id);
    speak(t("reportVoiceAlert", {
      type: t(REPORT_TYPES[first.report.type].label),
      d: fmtDist(first.dist.fromMe)
    }));
  }
  function setupReportsUI() {
    const consent = $("#consentReport");
    consent.checked = Boolean(state.reportConsent);
    consent.addEventListener("change", () => {
      state.reportConsent = consent.checked;
      LS.set("reportConsent", state.reportConsent);
    });
    const terms = $("#acceptReportTerms");
    terms.checked = Boolean(state.reportTermsAccepted);
    terms.addEventListener("change", () => {
      state.reportTermsAccepted = terms.checked;
      LS.set("reportTermsAccepted", state.reportTermsAccepted);
    });
    $$("#reportPointSeg button").forEach((b) => {
      b.classList.toggle("active", b.dataset.point === state.reportPointSource);
      b.addEventListener("click", () => {
        state.reportPointSource = b.dataset.point;
        LS.set("reportPointSource", state.reportPointSource);
        $$("#reportPointSeg button").forEach((x) => x.classList.toggle("active", x === b));
      });
    });
    $$("#reportScopeSeg button").forEach((b) => {
      b.classList.toggle("active", b.dataset.scope === state.reportScope);
      b.addEventListener("click", () => {
        state.reportScope = b.dataset.scope;
        LS.set("reportScope", state.reportScope);
        $$("#reportScopeSeg button").forEach((x) => x.classList.toggle("active", x === b));
        if (state.reportScope === "near") refreshPositionIfPermitted(false).then(() => fetchReports(true));
        else fetchReports(true);
      });
    });
    $$("#reportBtns button").forEach((b) => b.addEventListener("click", () => createReport(b.dataset.report)));
    $("#refreshReportsBtn").addEventListener("click", async () => {
      if (state.reportScope === "near") await refreshPositionIfPermitted(false);
      fetchReports(true);
    });
    const openAlerts = async () => {
      switchTab("alerts");
      $("#panel").scrollTo({ top: 0, behavior: "smooth" });
      if (state.reportScope === "near") await refreshPositionIfPermitted(true);
      fetchReports(false);
    };
    $("#quickReportBtn").addEventListener("click", openAlerts);
    const openBtn = $("#openAlertsBtn");
    if (openBtn) openBtn.addEventListener("click", openAlerts);
    map.on("moveend", () => { if (state.reportScope === "map") renderReports(); });
    setInterval(() => {
      pruneLocalReports();
      const alertsOpen = $("#page-alerts") && $("#page-alerts").classList.contains("active");
      if (!document.hidden && backendConfigured() && (alertsOpen || state.navigating)) fetchReports(true);
      else if (!document.hidden && alertsOpen) renderReports();
    }, 90000);
    window.__capnordReports = {
      version: APP_VERSION, backendConfigured: backendConfigured,
      allReports: allReports, filteredReports: filteredReports,
      fetchReports: fetchReports, createReport: createReport
    };
  }

  /* ---------- Partage de position (lien ponctuel, consentement) ---------- */
  $("#shareStartBtn").addEventListener("click", () => {
    if (!$("#consentShare").checked) { status(t("consentShare"), true); return; }
    const begin = () => {
      if (!state.me) { status(t("positionUnavailable"), true); return; }
      state.sharing = true;
      const url = location.origin + location.pathname +
        "?lat=" + state.me.lat.toFixed(6) + "&lon=" + state.me.lon.toFixed(6) + "&shared=1";
      $("#shareLink").value = url;
      $("#shareBox").hidden = false;
      status("📍 " + t("shareTitle"));
    };
    if (state.me) begin();
    else {
      status(t("locating"));
      navigator.geolocation.getCurrentPosition((pos) => { updateMe(pos); begin(); }, geoError,
        { enableHighAccuracy: true, timeout: 15000 });
    }
  });
  $("#shareCopyBtn").addEventListener("click", () => {
    const input = $("#shareLink");
    input.select();
    const done = () => status("📋 " + t("copied"));
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(input.value).then(done).catch(() => { document.execCommand("copy"); done(); });
    } else { document.execCommand("copy"); done(); }
    if (navigator.share) navigator.share({ title: "CapNord GPS", url: input.value }).catch(() => {});
  });
  $("#shareStopBtn").addEventListener("click", () => {
    state.sharing = false;
    $("#shareBox").hidden = true;
    $("#shareLink").value = "";
    $("#consentShare").checked = false;
    status(t("shareStop"));
  });
  (function readSharedLink() {
    const p = new URLSearchParams(location.search);
    const lat = parseFloat(p.get("lat")), lon = parseFloat(p.get("lon"));
    if (p.get("shared") === "1" && isFinite(lat) && isFinite(lon)) {
      sharedMarker = L.marker([lat, lon], { icon: destIcon }).addTo(map)
        .bindPopup("📍 " + escapeHtml(t("sharedPosition"))).openPopup();
      map.setView([lat, lon], 15);
      setDestination(lat, lon, t("sharedPosition"), false);
    }
  })();

  /* ---------- Livraison ---------- */
  function renderStops() {
    const ul = $("#stopsList");
    $("#noStopsHint").hidden = state.stops.length > 0;
    ul.innerHTML = "";
    state.stops.forEach((s, i) => {
      const li = document.createElement("li");
      if (s.done) li.className = "done";
      li.innerHTML = "<span class='title'><strong>" + (i + 1) + ".</strong> " + escapeHtml(s.name) + "</span>" +
        '<span class="sub"><button type="button" data-act="done">' + (s.done ? "↩️" : "✅ " + escapeHtml(t("markDelivered"))) + "</button>" +
        '<button type="button" data-act="up" aria-label="' + escapeHtml(t("moveUp")) + '">⬆️</button>' +
        '<button type="button" data-act="down" aria-label="' + escapeHtml(t("moveDown")) + '">⬇️</button>' +
        '<button type="button" data-act="del" aria-label="' + escapeHtml(t("remove")) + '">✕</button></span>';
      li.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
        const act = b.dataset.act;
        if (act === "done") s.done = !s.done;
        else if (act === "del") state.stops.splice(i, 1);
        else if (act === "up" && i > 0) { const x = state.stops[i - 1]; state.stops[i - 1] = s; state.stops[i] = x; }
        else if (act === "down" && i < state.stops.length - 1) { const x = state.stops[i + 1]; state.stops[i + 1] = s; state.stops[i] = x; }
        LS.set("stops", state.stops);
        renderStops();
      }));
      ul.appendChild(li);
    });
  }
  $("#addStopBtn").addEventListener("click", () => {
    if (!state.dest) return;
    state.stops.push({ lat: state.dest.lat, lon: state.dest.lon, name: state.dest.name, done: false });
    LS.set("stops", state.stops);
    renderStops();
    status("🚚 " + state.stops.length + " " + t("stops"));
  });
  $("#optimizeBtn").addEventListener("click", () => {
    const pending = state.stops.filter((s) => !s.done);
    const done = state.stops.filter((s) => s.done);
    let cur = state.me || map.getCenter();
    cur = { lat: cur.lat, lon: cur.lng || cur.lon };
    const ordered = [];
    while (pending.length) {
      let bi = 0, bd = Infinity;
      pending.forEach((s, i) => { const d = haversine(cur, s); if (d < bd) { bd = d; bi = i; } });
      cur = pending.splice(bi, 1)[0];
      ordered.push(cur);
    }
    state.stops = ordered.concat(done);
    LS.set("stops", state.stops);
    renderStops();
    status("🔀 " + t("optimize"));
  });
  $("#tourRouteBtn").addEventListener("click", () => {
    const pending = state.stops.filter((s) => !s.done);
    if (!pending.length) { status(t("noStops"), true); return; }
    if (!state.me) { status(t("needPosition"), true); locateOnce(false); return; }
    status(t("calculating"));
    fetchRoute([state.me].concat(pending), false)
      .then((routes) => {
        state.routes = routes; state.routeIdx = 0;
        drawRoute(); renderRoute();
        const sum = $("#tourSummary");
        sum.hidden = false;
        sum.innerHTML = "<strong>" + pending.length + " " + escapeHtml(t("stops")) + "</strong> · " +
          fmtDur(routes[0].duration) + " · " + fmtDist(routes[0].distance);
        switchTab("nav");
      })
      .catch(() => status(t("routeError"), true));
  });

  /* ---------- Sentiers / trace GPX ---------- */
  function traceDistance() {
    let d = 0;
    for (let i = 1; i < state.trace.length; i++) d += haversine(state.trace[i - 1], state.trace[i]);
    return d;
  }
  function renderTrace() {
    const box = $("#traceStats");
    box.innerHTML = (state.recording ? "🔴 <strong>" + escapeHtml(t("recording")) + "</strong><br>" : "") +
      state.trace.length + " " + escapeHtml(t("tracePoints")) + " · " + fmtDist(traceDistance());
    $("#recordBtn").innerHTML = state.recording
      ? "⏹️ <span>" + escapeHtml(t("recordStop")) + "</span>"
      : "● <span>" + escapeHtml(t("recordStart")) + "</span>";
    $("#recordBtn").className = "btn big " + (state.recording ? "danger" : "go");
    if (traceLine) { map.removeLayer(traceLine); traceLine = null; }
    if (state.trace.length > 1) {
      traceLine = L.polyline(state.trace.map((p) => [p.lat, p.lon]),
        { color: "#ff2b3a", weight: 5 }).addTo(map);
    }
  }
  function recordPoint(me) {
    const last = state.trace[state.trace.length - 1];
    if (last && haversine(last, me) < 5) return;
    state.trace.push({ lat: me.lat, lon: me.lon, at: Date.now() });
    LS.set("trace", state.trace);
    renderTrace();
  }
  $("#recordBtn").addEventListener("click", () => {
    state.recording = !state.recording;
    if (state.recording) {
      startWatch();
      if (state.me) recordPoint(state.me); else locateOnce(true);
      status("🔴 " + t("recording"));
    }
    renderTrace();
  });
  $("#clearTraceBtn").addEventListener("click", () => {
    state.trace = []; state.recording = false;
    LS.set("trace", state.trace);
    renderTrace();
  });
  $("#exportGpxBtn").addEventListener("click", () => {
    if (!state.trace.length) { status(t("noTrace"), true); return; }
    const pts = state.trace.map((p) =>
      '    <trkpt lat="' + p.lat.toFixed(6) + '" lon="' + p.lon.toFixed(6) + '"><time>' +
      new Date(p.at).toISOString() + "</time></trkpt>").join("\n");
    const gpx = '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="CapNord GPS" xmlns="http://www.topografix.com/GPX/1/1">\n  <trk><name>CapNord GPS</name><trkseg>\n' +
      pts + "\n  </trkseg></trk>\n</gpx>\n";
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([gpx], { type: "application/gpx+xml" }));
    a.download = "capnord-trace.gpx";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  });

  /* ---------- Onglets ---------- */
  function switchTab(name) {
    $$("#tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
    $$(".tabpage").forEach((p) => p.classList.toggle("active", p.id === "page-" + name));
    if (name === "alerts") {
      if (state.reportScope === "near") refreshPositionIfPermitted(true).then(() => fetchReports(false));
      else fetchReports(false);
    }
    setTimeout(() => map.invalidateSize(), 60);
  }
  $$("#tabs button").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));

  /* ---------- Langues ---------- */
  function applyI18n() {
    document.documentElement.lang = lang;
    $$("[data-i18n]").forEach((el) => { el.textContent = t(el.dataset.i18n); });
    $$("[data-i18n-ph]").forEach((el) => { el.placeholder = t(el.dataset.i18nPh); });
    $$("[data-i18n-aria]").forEach((el) => { el.setAttribute("aria-label", t(el.dataset.i18nAria)); });
    const legalLinks = { privacyPolicyLink:"confidentialite.html", termsLink:"conditions.html", reportTermsLink:"conditions.html", dataDeletionLink:"suppression-donnees.html" };
    Object.keys(legalLinks).forEach((id) => { const el = document.getElementById(id); if (el) el.href = legalLinks[id] + "?lang=" + lang; });
    renderVoiceBtn();
    renderPoiChips();
    renderPlaces();
    renderStops();
    renderTrace();
    renderReports();
    if (state.routes.length) renderRoute();
    if (state.dest) $("#destName").textContent = state.dest.name;
  }
  const langSelect = $("#langSelect");
  LANGS.forEach((l) => {
    const o = document.createElement("option");
    o.value = l.code; o.textContent = l.label;
    langSelect.appendChild(o);
  });
  langSelect.value = lang;
  langSelect.addEventListener("change", () => {
    lang = langSelect.value;
    LS.set("lang", lang);
    applyI18n();
  });

  /* ---------- Installation PWA ---------- */
  let deferredInstall = null;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstall = e;
    $("#installBtn").hidden = false;
  });
  $("#installBtn").addEventListener("click", () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    deferredInstall.userChoice.finally(() => { deferredInstall = null; $("#installBtn").hidden = true; });
  });
  $("#appVersion").textContent = APP_VERSION;
  let swRegistration = null, updateRequested = false, reloadingForUpdate = false;
  function showUpdateBanner() { $("#updateBanner").hidden = false; }
  function applyUpdate() {
    updateRequested = true;
    if (swRegistration && swRegistration.waiting) {
      swRegistration.waiting.postMessage({ type: "SKIP_WAITING" });
      setTimeout(() => { if (!reloadingForUpdate) location.reload(); }, 2500);
    } else {
      const url = new URL(location.href);
      url.searchParams.set("capnordVersion", APP_VERSION + "-" + Date.now());
      location.replace(url.toString());
    }
  }
  $("#updateNowBtn").addEventListener("click", applyUpdate);
  async function checkForUpdate(manual) {
    if (manual) status(t("checkingUpdate"));
    try {
      const res = await fetch("service-worker.js?check=" + Date.now(), { cache: "no-store" });
      const text = res.ok ? await res.text() : "";
      const m = text.match(/capnord-gps-v(\d+)/);
      if (m && Number(m[1]) > Number(APP_VERSION)) { showUpdateBanner(); return true; }
    } catch (e) {}
    if (swRegistration) {
      try { await swRegistration.update(); } catch (e) {}
      if (swRegistration.waiting) { showUpdateBanner(); return true; }
    }
    if (manual) status("✅ " + t("upToDate") + " (" + t("version") + " " + APP_VERSION + ")");
    return false;
  }
  $("#checkUpdateBtn").addEventListener("click", () => checkForUpdate(true));
  $("#clearLocalDataBtn").addEventListener("click", () => {
    if (!window.confirm(t("clearLocalConfirm"))) return;
    Object.keys(localStorage).filter((k) => k.startsWith("capnord.")).forEach((k) => localStorage.removeItem(k));
    status(t("localDataCleared"));
    setTimeout(() => location.reload(), 700);
  });
  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if ((hadController || updateRequested) && !reloadingForUpdate) {
        reloadingForUpdate = true;
        location.reload();
      }
    });
    navigator.serviceWorker.register("service-worker.js", { updateViaCache: "none" })
      .then((reg) => {
        swRegistration = reg;
        if (reg.waiting && navigator.serviceWorker.controller) showUpdateBanner();
        reg.addEventListener("updatefound", () => {
          const worker = reg.installing;
          if (!worker) return;
          worker.addEventListener("statechange", () => {
            if (worker.state === "installed" && navigator.serviceWorker.controller) showUpdateBanner();
          });
        });
        checkForUpdate(false);
        setInterval(() => checkForUpdate(false), 5 * 60 * 1000);
      }).catch(() => {});
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) checkForUpdate(false);
    });
    window.addEventListener("online", () => checkForUpdate(false));
    window.addEventListener("focus", () => checkForUpdate(false));
  }


  /* ---------- Version 11 : les 8 ajouts ---------- */
  const liveShare = { session: LS.get("liveShareSession", null), timer: null, lastSent: 0, viewerId: null, viewerTimer: null, viewerMarker: null };
  const vehicleSettings = Object.assign({ height: 3.2, width: 2.5, length: 8, weight: 7.5, avoidTolls: false, avoidMotorways: false, avoidFerries: false }, LS.get("vehicleSettings", {}));
  let weatherLayer = null, weatherTimer = null;
  let fuelPlaces = [], selectedFuelPlace = null, communityPrices = [];
  let offlineMap = null;

  function apiJson(path, method, body) { return reportsApi(path, { method: method || "GET", body: body }); }
  function fmtTime(v) { const d = new Date(v); return isNaN(d) ? "" : d.toLocaleTimeString(speechLang(), { hour: "2-digit", minute: "2-digit" }); }

  /* Maison / travail */
  function savedPlace(kind) { return LS.get(kind === "home" ? "homePlace" : "workPlace", null); }
  function savePlace(kind) {
    if (!state.dest) { status(t("needDestination"), true); return; }
    LS.set(kind === "home" ? "homePlace" : "workPlace", state.dest);
    status("🏠 " + t("savedPlace") + " · " + state.dest.name);
  }
  function goSavedPlace(kind) {
    const p = savedPlace(kind);
    if (!p) { status(t("noSavedPlace"), true); switchTab("nav"); return; }
    switchTab("nav"); setDestination(p.lat, p.lon, p.name, true);
    locateOnce(false, { quiet: true }).then(() => calculateRoute(false)).catch(() => {});
  }
  $("#saveHomeBtn").addEventListener("click", () => savePlace("home"));
  $("#saveWorkBtn").addEventListener("click", () => savePlace("work"));
  $("#goHomeBtn").addEventListener("click", () => goSavedPlace("home"));
  $("#goWorkBtn").addEventListener("click", () => goSavedPlace("work"));

  /* Véhicule camion/VR */
  function syncVehicleInputs() {
    $("#vehicleHeight").value = vehicleSettings.height; $("#vehicleWidth").value = vehicleSettings.width;
    $("#vehicleLength").value = vehicleSettings.length; $("#vehicleWeight").value = vehicleSettings.weight;
    $("#avoidTolls").checked = !!vehicleSettings.avoidTolls;
    $("#avoidMotorways").checked = !!vehicleSettings.avoidMotorways;
    $("#avoidFerries").checked = !!vehicleSettings.avoidFerries;
  }
  ["vehicleHeight","vehicleWidth","vehicleLength","vehicleWeight","avoidTolls","avoidMotorways","avoidFerries"].forEach((id) => {
    document.getElementById(id).addEventListener("change", () => {
      vehicleSettings.height = Number($("#vehicleHeight").value) || 3.2;
      vehicleSettings.width = Number($("#vehicleWidth").value) || 2.5;
      vehicleSettings.length = Number($("#vehicleLength").value) || 8;
      vehicleSettings.weight = Number($("#vehicleWeight").value) || 7.5;
      vehicleSettings.avoidTolls = $("#avoidTolls").checked;
      vehicleSettings.avoidMotorways = $("#avoidMotorways").checked;
      vehicleSettings.avoidFerries = $("#avoidFerries").checked;
      LS.set("vehicleSettings", vehicleSettings);
      if (state.dest && state.me && state.routes.length) calculateRoute(false);
    });
  });
  syncVehicleInputs();

  /* Commandes vocales */
  function normalizeSpeech(s) { return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""); }
  function handleVoiceCommand(raw) {
    const text = normalizeSpeech(raw);
    $("#voiceCommandStatus").textContent = t("voiceHeard", { text: raw }) + " · " + t("voiceSafety");
    const has = (words) => words.some((w) => text.includes(w));
    if (has(["maison","home","casa","zuhause","thuis","家"])) return goSavedPlace("home");
    if (has(["travail","work","trabajo","trabalho","arbeit","lavoro","werk","工作"])) return goSavedPlace("work");
    if (has(["arrete","stop","parar","stoppen","ferma","停止"])) return stopNavigation();
    if (has(["demarre","start","iniciar","iniciar","starten","avvia","开始","go","aller","va "])) {
      const destText = raw.replace(/^(va|aller|go|navigate|dirige|ir|vai|fahre|ga|去)\s+(a|à|to|para|nach|a|naar)?\s*/i, "").trim();
      if (destText && destText.length > 2 && !has(["maison","home","travail","work"])) {
        switchTab("nav"); $("#searchInput").value = destText; doSearch(destText, true); return;
      }
      return startNavigation();
    }
    if (has(["alerte","alert","warnung","avviso","waarschuwing","警报","police","chantier","construction"])) return switchTab("alerts");
    if (has(["meteo","weather","tiempo","tempo","wetter","meteo","weer","天气","radar","pluie","rain"])) {
      switchTab("nav"); const box = $("#weatherToggle"); box.checked = true; toggleWeather(true); return;
    }
    if (has(["essence","fuel","gasolina","combustivel","tanken","carburante","brandstof","加油","recharge","charging","laden","ricarica","充电"])) {
      $("#layersPanel").hidden = false; loadFuelPlaces(); return;
    }
    if (has(["sos","urgence","emergency","emergencia","notfall","emergenza","nood","紧急"])) return openSos();
    status(t("voiceUnknown"), true); speak(t("voiceUnknown"));
  }
  function startVoiceCommand() {
    const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Rec) { status(t("voiceUnsupported"), true); $("#voiceCommandStatus").textContent = t("voiceUnsupported"); return; }
    const rec = new Rec(); rec.lang = speechLang(); rec.interimResults = false; rec.maxAlternatives = 1;
    $("#voiceCommandStatus").textContent = "🎙️ " + t("voiceListening");
    rec.onresult = (e) => handleVoiceCommand(e.results[0][0].transcript);
    rec.onerror = () => { $("#voiceCommandStatus").textContent = t("voiceUnknown"); };
    try { rec.start(); } catch (e) { status(t("voiceUnsupported"), true); }
  }
  $("#voiceCommandBtn").addEventListener("click", startVoiceCommand);
  $("#voiceCommandMapBtn").addEventListener("click", startVoiceCommand);

  /* Radar météo RainViewer */
  async function toggleWeather(on) {
    if (!on) {
      if (weatherLayer) map.removeLayer(weatherLayer); weatherLayer = null;
      clearInterval(weatherTimer); $("#weatherStatus").textContent = ""; return;
    }
    $("#weatherStatus").textContent = t("weatherLoading");
    try {
      const d = await fetch("https://api.rainviewer.com/public/weather-maps.json").then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
      const frames = (d.radar && d.radar.past) || [];
      if (!frames.length) throw new Error("no frame");
      const frame = frames[frames.length - 1];
      if (weatherLayer) map.removeLayer(weatherLayer);
      weatherLayer = L.tileLayer(d.host + frame.path + "/256/{z}/{x}/{y}/2/1_1.png", {
        opacity: 0.65, maxNativeZoom: 7, maxZoom: 19,
        attribution: 'Weather data by <a href="https://www.rainviewer.com/">RainViewer</a>'
      }).addTo(map);
      $("#weatherStatus").textContent = "🌧️ " + t("weatherReady", { time: fmtTime(frame.time * 1000) });
      clearInterval(weatherTimer);
      weatherTimer = setInterval(() => { if ($("#weatherToggle").checked) toggleWeather(true); }, 10 * 60 * 1000);
    } catch (e) { $("#weatherStatus").textContent = t("weatherError"); }
  }
  $("#weatherToggle").addEventListener("change", (e) => toggleWeather(e.target.checked));

  /* Partage en temps réel */
  function renderLiveShare() {
    const active = liveShare.session && new Date(liveShare.session.expires_at).getTime() > Date.now();
    $("#liveShareStartBtn").hidden = !!active; $("#liveShareStopBtn").hidden = !active;
    $("#liveShareBox").hidden = !active;
    if (active) {
      $("#liveShareCodeText").textContent = liveShare.session.code;
      $("#liveShareLink").value = location.origin + location.pathname + "?live=" + encodeURIComponent(liveShare.session.id);
      $("#liveShareStatus").textContent = "📡 " + t("liveShareActive", { time: fmtTime(liveShare.session.expires_at) });
    }
  }
  async function sendLiveUpdate(force) {
    if (!liveShare.session || !state.me) return;
    if (new Date(liveShare.session.expires_at).getTime() <= Date.now()) {
      liveShare.session = null; LS.set("liveShareSession", null); renderLiveShare();
      status(t("liveShareExpired"), true); return;
    }
    if (!force && Date.now() - liveShare.lastSent < 10000) return;
    liveShare.lastSent = Date.now();
    try {
      const d = await apiJson("/v1/live-share/" + encodeURIComponent(liveShare.session.id) + "/update", "POST", {
        deviceToken: reportDeviceToken(), ownerToken: liveShare.session.ownerToken,
        lat: state.me.lat, lon: state.me.lon, accuracy: state.me.accuracy,
        heading: state.me.heading, speed: state.me.speed
      });
      if (d.session) { liveShare.session.expires_at = d.session.expires_at; LS.set("liveShareSession", liveShare.session); }
      renderLiveShare();
    } catch (e) { $("#liveShareStatus").textContent = t("liveShareError"); }
  }
  window.__capnordLiveUpdate = () => sendLiveUpdate(false);
  async function startLiveShare() {
    if (!$("#consentShare").checked) { status(t("consentShare"), true); switchTab("share"); return; }
    const point = state.me || await locateOnce(false);
    if (!point) { status(t("positionUnavailable"), true); return; }
    startWatch();
    const ownerToken = newOwnerToken();
    try {
      const d = await apiJson("/v1/live-share", "POST", {
        deviceToken: reportDeviceToken(), ownerToken: ownerToken,
        lat: point.lat, lon: point.lon, accuracy: point.accuracy, heading: point.heading, speed: point.speed,
        label: $("#liveShareLabel").value.trim(), durationMinutes: Number($("#liveShareDuration").value)
      });
      liveShare.session = Object.assign({}, d.session, { ownerToken: ownerToken });
      LS.set("liveShareSession", liveShare.session); liveShare.lastSent = Date.now();
      renderLiveShare(); status("📡 " + t("liveShareActive", { time: fmtTime(d.session.expires_at) }));
      clearInterval(liveShare.timer); liveShare.timer = setInterval(() => sendLiveUpdate(true), 15000);
    } catch (e) { status(t("liveShareError"), true); }
  }
  async function stopLiveShare() {
    if (!liveShare.session) return;
    try {
      await apiJson("/v1/live-share/" + encodeURIComponent(liveShare.session.id) + "/stop", "POST",
        { deviceToken: reportDeviceToken(), ownerToken: liveShare.session.ownerToken });
    } catch (e) {}
    liveShare.session = null; LS.set("liveShareSession", null); clearInterval(liveShare.timer);
    renderLiveShare(); status(t("liveShareStopped"));
  }
  $("#liveShareStartBtn").addEventListener("click", startLiveShare);
  $("#liveShareStopBtn").addEventListener("click", stopLiveShare);
  $("#liveShareCopyBtn").addEventListener("click", () => {
    const v = $("#liveShareLink").value;
    if (navigator.share) navigator.share({ title: "CapNord GPS", text: t("liveShareTitle") + " · " + liveShare.session.code, url: v }).catch(() => {});
    if (navigator.clipboard) navigator.clipboard.writeText(v).then(() => status("📋 " + t("copied")));
  });
  async function pollLiveViewer() {
    if (!liveShare.viewerId) return;
    try {
      const d = await apiJson("/v1/live-share/" + encodeURIComponent(liveShare.viewerId));
      const s = d.session;
      if (!liveShare.viewerMarker) liveShare.viewerMarker = L.marker([s.lat, s.lon], { icon: destIcon }).addTo(map);
      else liveShare.viewerMarker.setLatLng([s.lat, s.lon]);
      liveShare.viewerMarker.bindPopup("📡 " + escapeHtml(s.label || t("liveShareTitle")));
      map.panTo([s.lat, s.lon]);
      $("#liveShareViewerStatus").textContent = "📡 " + t("liveShareFollowing") + " " + t("liveShareUpdated", { time: fmtTime(s.updated_at) });
    } catch (e) {
      $("#liveShareViewerStatus").textContent = t("liveShareExpired");
      stopFollowingLive();
    }
  }
  function followLive(id) {
    liveShare.viewerId = id; $("#liveShareUnfollowBtn").hidden = false;
    switchTab("share"); pollLiveViewer();
    clearInterval(liveShare.viewerTimer); liveShare.viewerTimer = setInterval(pollLiveViewer, 10000);
  }
  function stopFollowingLive() {
    liveShare.viewerId = null; clearInterval(liveShare.viewerTimer);
    $("#liveShareUnfollowBtn").hidden = true;
    if (liveShare.viewerMarker) { map.removeLayer(liveShare.viewerMarker); liveShare.viewerMarker = null; }
  }
  $("#liveShareJoinBtn").addEventListener("click", async () => {
    const code = $("#liveShareJoinCode").value.trim().toUpperCase();
    if (!code) return;
    try {
      const d = await apiJson("/v1/live-share/code/" + encodeURIComponent(code));
      followLive(d.session.id);
    } catch (e) { $("#liveShareViewerStatus").textContent = t("liveShareExpired"); }
  });
  $("#liveShareUnfollowBtn").addEventListener("click", stopFollowingLive);
  renderLiveShare();
  if (liveShare.session) { startWatch(); liveShare.timer = setInterval(() => sendLiveUpdate(true), 15000); }
  (function readLiveLink() {
    const id = new URLSearchParams(location.search).get("live");
    if (id) followLive(id);
  })();

  /* Essence / recharge + prix communautaires */
  function fuelCenter() { const c = map.getCenter(); return state.me || { lat: c.lat, lon: c.lng }; }
  function priceFor(place) {
    return communityPrices.filter((p) => p.place_key === place.key)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  }
  function ageText(iso) {
    const mins = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    return mins < 60 ? mins + " min" : Math.round(mins / 60) + " h";
  }
  function renderFuelPlaces() {
    const ul = $("#fuelList"); ul.innerHTML = "";
    fuelPlaces.slice(0, 30).forEach((place) => {
      const li = document.createElement("li");
      const prices = priceFor(place);
      const priceHtml = prices.length ? prices.slice(0, 3).map((p) =>
        '<div class="fuel-price">⛽ ' + escapeHtml(t("fuel" + p.fuel_type.charAt(0).toUpperCase() + p.fuel_type.slice(1))) +
        " : " + Number(p.price).toFixed(3).replace(/0+$/, "").replace(/\.$/, "") + " " + escapeHtml(p.currency) + "/" + escapeHtml(p.unit) +
        ' <span class="hint">(' + escapeHtml(t("priceCommunity")) + ", " + escapeHtml(t("priceAge", { age: ageText(p.created_at) })) + ")</span> " +
        '<button type="button" class="btn small" data-confirm-price="' + escapeHtml(p.id) + '">✅ ' + escapeHtml(t("confirmPrice")) + "</button></div>").join("")
        : '<div class="hint">' + escapeHtml(t("noPrice")) + "</div>";
      li.innerHTML = "<div><strong>" + (place.kind === "charging" ? "🔌 " : "⛽ ") + escapeHtml(place.name) + "</strong>" +
        '<div class="hint">' + fmtDist(place.distance) + (place.detail ? " · " + escapeHtml(place.detail) : "") + "</div>" + priceHtml + "</div>";
      const go = document.createElement("button"); go.type = "button"; go.className = "btn primary"; go.textContent = "🧭";
      go.addEventListener("click", () => { setDestination(place.lat, place.lon, place.name, true); switchTab("nav"); });
      const priceBtn = document.createElement("button"); priceBtn.type = "button"; priceBtn.className = "btn"; priceBtn.textContent = "💲";
      priceBtn.addEventListener("click", () => {
        selectedFuelPlace = place; $("#fuelPriceBox").hidden = false;
        $("#fuelSelectedName").textContent = place.name;
        $("#fuelType").value = place.kind === "charging" ? "electric" : "regular";
        $("#fuelUnit").value = place.kind === "charging" ? "kWh" : "l";
        $("#fuelPriceBox").scrollIntoView({ behavior: "smooth" });
      });
      li.append(go, priceBtn);
      li.querySelectorAll("[data-confirm-price]").forEach((b) => b.addEventListener("click", async () => {
        try { await apiJson("/v1/fuel-prices/" + encodeURIComponent(b.dataset.confirmPrice) + "/confirm", "POST", { deviceToken: reportDeviceToken() }); status("✅ " + t("confirmPrice")); }
        catch (e) { status(t("placesError"), true); }
      }));
      ul.appendChild(li);
    });
  }
  async function loadFuelPlaces() {
    const c = fuelCenter(), radius = 5000;
    status(t("loadingPlaces")); $("#loadFuelBtn").disabled = true;
    const query = '[out:json][timeout:25];(node["amenity"="fuel"](around:' + radius + "," + c.lat + "," + c.lon + ');way["amenity"="fuel"](around:' + radius + "," + c.lat + "," + c.lon + ');node["amenity"="charging_station"](around:' + radius + "," + c.lat + "," + c.lon + ');way["amenity"="charging_station"](around:' + radius + "," + c.lat + "," + c.lon + "));out center 200;";
    try {
      const [osm, prices] = await Promise.all([
        fetch("https://overpass-api.de/api/interpreter", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "data=" + encodeURIComponent(query) }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }),
        apiJson("/v1/fuel-prices?lat=" + c.lat + "&lon=" + c.lon + "&radius_m=" + radius).catch(() => ({ prices: [] }))
      ]);
      communityPrices = prices.prices || [];
      fuelPlaces = (osm.elements || []).map((el) => {
        const lat = el.lat || (el.center && el.center.lat), lon = el.lon || (el.center && el.center.lon), tags = el.tags || {};
        if (!lat || !lon) return null;
        const kind = tags.amenity === "charging_station" ? "charging" : "fuel";
        const sockets = Object.keys(tags).filter((k) => k.startsWith("socket:")).map((k) => k.slice(7) + (tags[k] ? " ×" + tags[k] : ""));
        const detail = [tags.operator, tags.brand, sockets.join(", "), tags["socket:type2:output"] || tags.maxpower].filter(Boolean).join(" · ");
        return { key: el.type + "/" + el.id, kind: kind, lat: lat, lon: lon,
          name: tags.name || tags.brand || tags.operator || t(kind === "charging" ? "charging" : "fuel"),
          detail: detail, distance: haversine(c, { lat: lat, lon: lon }) };
      }).filter(Boolean).sort((a, b) => a.distance - b.distance);
      poiLayer.clearLayers();
      fuelPlaces.slice(0, 60).forEach((place) => {
        const icon = L.divIcon({ className: "", html: '<div class="poi-icon">' + (place.kind === "charging" ? "🔌" : "⛽") + "</div>", iconSize: [32, 32], iconAnchor: [16, 16] });
        L.marker([place.lat, place.lon], { icon: icon }).addTo(poiLayer)
          .bindPopup("<strong>" + escapeHtml(place.name) + "</strong>" + (place.detail ? "<br>" + escapeHtml(place.detail) : ""));
      });
      renderFuelPlaces(); status(t("placesFound", { n: fuelPlaces.length }));
    } catch (e) { status(t("placesError"), true); }
    finally { $("#loadFuelBtn").disabled = false; }
  }
  $("#loadFuelBtn").addEventListener("click", loadFuelPlaces);
  $("#fuelPriceSubmitBtn").addEventListener("click", async () => {
    if (!selectedFuelPlace) return;
    const price = Number($("#fuelPrice").value);
    if (!isFinite(price) || price <= 0) { status(t("price"), true); return; }
    try {
      await apiJson("/v1/fuel-prices", "POST", {
        deviceToken: reportDeviceToken(), placeKey: selectedFuelPlace.key, name: selectedFuelPlace.name,
        lat: selectedFuelPlace.lat, lon: selectedFuelPlace.lon, fuelType: $("#fuelType").value,
        price: price, currency: $("#fuelCurrency").value.trim().toUpperCase() || "CAD", unit: $("#fuelUnit").value
      });
      status("💲 " + t("pricePublished")); loadFuelPlaces();
    } catch (e) { status(t("placesError"), true); }
  });

  /* Cartes hors ligne OpenFreeMap (limites officielles respectées) */
  function tileXY(lat, lon, z) {
    const n = Math.pow(2, z), latRad = lat * Math.PI / 180;
    return { x: Math.floor((lon + 180) / 360 * n),
      y: Math.floor((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n) };
  }
  function offlineTileList(center, radiusKm) {
    const urls = [], latDelta = radiusKm / 111.32;
    const lonDelta = radiusKm / (111.32 * Math.max(0.2, Math.cos(center.lat * Math.PI / 180)));
    for (let z = 10; z <= 14; z++) {
      const a = tileXY(Math.min(85, center.lat + latDelta), center.lon - lonDelta, z);
      const b = tileXY(Math.max(-85, center.lat - latDelta), center.lon + lonDelta, z);
      for (let x = a.x; x <= b.x; x++) for (let y = a.y; y <= b.y; y++) urls.push({ z: z, x: x, y: y });
    }
    return urls;
  }
  function renderOfflineStatus() {
    const meta = LS.get("offlineArea", null);
    $("#offlineStatus").textContent = meta ?
      "🗺️ " + t("offlineReady", { n: meta.tiles, size: (meta.bytes / 1048576).toFixed(1) }) : t("offlineNone");
  }
  async function downloadOfflineArea() {
    if (!("caches" in window)) { status(t("offlineNone"), true); return; }
    const center = state.me || (() => { const c = map.getCenter(); return { lat: c.lat, lon: c.lng }; })();
    const radius = Number($("#offlineRadius").value);
    const tiles = offlineTileList(center, radius);
    if (tiles.length > 3000) { $("#offlineStatus").textContent = t("offlineTooLarge") + " (" + tiles.length + ")"; return; }
    $("#offlineDownloadBtn").disabled = true;
    try {
      const tileJson = await fetch("https://tiles.openfreemap.org/planet").then((r) => r.json());
      const template = tileJson.tiles[0];
      const cache = await caches.open("capnord-offline-v1");
      const assets = ["https://tiles.openfreemap.org/styles/dark", "https://tiles.openfreemap.org/planet",
        "https://tiles.openfreemap.org/sprites/ofm_f384/ofm.json", "https://tiles.openfreemap.org/sprites/ofm_f384/ofm.png",
        "https://tiles.openfreemap.org/sprites/ofm_f384/ofm@2x.json", "https://tiles.openfreemap.org/sprites/ofm_f384/ofm@2x.png"];
      [0,256,512,768,8192,8448].forEach((start) => {
        assets.push("https://tiles.openfreemap.org/fonts/Noto%20Sans%20Regular/" + start + "-" + (start + 255) + ".pbf");
      });
      let bytes = 0, done = 0;
      const urls = assets.concat(tiles.map((tile) => template.replace("{z}", tile.z).replace("{x}", tile.x).replace("{y}", tile.y)));
      let index = 0;
      async function worker() {
        while (index < urls.length) {
          const url = urls[index++];
          const res = await fetch(url);
          if (!res.ok) throw new Error("offline " + res.status);
          const blob = await res.clone().blob(); bytes += blob.size;
          if (bytes > 50 * 1048576) throw new Error("too_large");
          await cache.put(url, res); done++;
          if (done % 25 === 0 || done === urls.length)
            $("#offlineStatus").textContent = t("offlineDownloading", { n: done, total: urls.length });
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()]);
      LS.set("offlineArea", { lat: center.lat, lon: center.lon, radiusKm: radius, tiles: tiles.length, bytes: bytes, at: Date.now() });
      renderOfflineStatus(); status("🗺️ " + t("offlineReady", { n: tiles.length, size: (bytes / 1048576).toFixed(1) }));
    } catch (e) {
      $("#offlineStatus").textContent = e.message === "too_large" ? t("offlineTooLarge") : t("placesError");
    } finally { $("#offlineDownloadBtn").disabled = false; }
  }
  function openOfflineMap() {
    const meta = LS.get("offlineArea", null);
    $("#offlineMapOverlay").hidden = false;
    if (!window.maplibregl) { status(t("offlineNone"), true); return; }
    const center = meta || state.me || { lat: map.getCenter().lat, lon: map.getCenter().lng };
    if (!offlineMap) {
      offlineMap = new maplibregl.Map({ container: "offlineMap", style: "https://tiles.openfreemap.org/styles/dark",
        center: [center.lon, center.lat], zoom: 12, attributionControl: true });
      offlineMap.addControl(new maplibregl.NavigationControl(), "top-right");
      if (state.me) new maplibregl.Marker({ color: "#ff2b3a" }).setLngLat([state.me.lon, state.me.lat]).addTo(offlineMap);
    } else {
      offlineMap.setCenter([center.lon, center.lat]); offlineMap.resize();
    }
  }
  $("#offlineDownloadBtn").addEventListener("click", downloadOfflineArea);
  $("#offlineOpenBtn").addEventListener("click", openOfflineMap);
  $("#offlineCloseBtn").addEventListener("click", () => { $("#offlineMapOverlay").hidden = true; });
  $("#offlineDeleteBtn").addEventListener("click", async () => {
    if ("caches" in window) await caches.delete("capnord-offline-v1");
    LS.set("offlineArea", null); renderOfflineStatus(); status(t("offlineDeleted"));
  });
  renderOfflineStatus();

  /* SOS / assistance */
  const EMERGENCY = { CA:"911", US:"911", MX:"911", FR:"112", ES:"112", PT:"112", DE:"112", IT:"112", NL:"112", BE:"112", CH:"112", AT:"112", IE:"112", GB:"999", AU:"000", NZ:"111", JP:"119", KR:"119", CN:"120", IN:"112", BR:"190", AR:"911", CL:"133", CO:"123", ZA:"112", SG:"999", MY:"999", PH:"911" };
  const EU112 = new Set(["AT","BE","BG","HR","CY","CZ","DK","EE","FI","FR","DE","EL","HU","IE","IT","LV","LT","LU","MT","NL","PL","PT","RO","SK","SI","ES","SE"]);
  async function refreshSos() {
    const point = state.me || state.lastKnown;
    let number = "911", place = "";
    if (point) {
      $("#sosLocation").textContent = "📍 " + point.lat.toFixed(5) + ", " + point.lon.toFixed(5);
      try {
        const d = await fetch("https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=3&lat=" + point.lat + "&lon=" + point.lon).then((r) => r.json());
        const cc = d && d.address && d.address.country_code ? d.address.country_code.toUpperCase() : "";
        place = d && d.address ? (d.address.country || "") : "";
        number = EMERGENCY[cc] || (EU112.has(cc) ? "112" : "112");
        if (place) $("#sosLocation").textContent += " · " + place;
      } catch (e) {}
    }
    $("#sosNumber").textContent = number;
    $("#sosCallBtn").href = "tel:" + number;
    renderEmergencyContact();
  }
  function emergencyText() {
    const p = state.me || state.lastKnown;
    return "SOS CapNord GPS" + (p ? " · https://www.openstreetmap.org/?mlat=" + p.lat + "&mlon=" + p.lon + "#map=16/" + p.lat + "/" + p.lon : "");
  }
  function renderEmergencyContact() {
    const c = LS.get("emergencyContact", {});
    $("#emergencyContactName").value = c.name || ""; $("#emergencyContactPhone").value = c.phone || "";
    const has = Boolean(c.phone);
    $("#emergencyContactCallBtn").hidden = !has; $("#emergencyContactSmsBtn").hidden = !has;
    if (has) {
      $("#emergencyContactCallBtn").href = "tel:" + c.phone.replace(/[^+0-9]/g, "");
      $("#emergencyContactSmsBtn").href = "sms:" + c.phone.replace(/[^+0-9]/g, "") + "?&body=" + encodeURIComponent(emergencyText());
    }
  }
  function openSos() {
    switchTab("share");
    locateOnce(false, { quiet: true }).then(refreshSos);
    setTimeout(() => $("#sosCard").scrollIntoView({ behavior: "smooth" }), 100);
  }
  $("#sosMapBtn").addEventListener("click", openSos);
  $("#emergencyContactSaveBtn").addEventListener("click", () => {
    LS.set("emergencyContact", { name: $("#emergencyContactName").value.trim(), phone: $("#emergencyContactPhone").value.trim() });
    renderEmergencyContact(); status("🆘 " + t("savedPlace"));
  });
  $("#sosShareBtn").addEventListener("click", async () => {
    if (!state.me) await locateOnce(false);
    const text = emergencyText();
    if (navigator.share) navigator.share({ title: "SOS CapNord GPS", text: text }).catch(() => {});
    else if (navigator.clipboard) navigator.clipboard.writeText(text).then(() => status("📋 " + t("sosShared")));
    status("🆘 " + t("sosShared"));
  });
  renderEmergencyContact(); refreshSos();


  setupReportsUI();
  applyI18n();
  refreshPositionIfPermitted(false).then(() => fetchReports(false));
  setTimeout(() => map.invalidateSize(), 150);
})();
