"use strict";
/* CapNord GPS — API de signalements communautaires.
   Cloudflare Worker + D1. Aucun compte automobiliste, aucun secret côté
   navigateur : l'app envoie seulement un identifiant d'appareil aléatoire,
   haché ici avec l'IP et un sel aléatoire conservé uniquement dans D1. */

export const REPORT_TYPES = {
  construction: 7 * 24 * 60,
  police: 45,
  accident: 120,
  closure: 24 * 60,
  traffic: 45,
  hazard: 240,
  stopped: 60,
  weather: 180
};
const RATE_LIMITS = {
  create: 12, vote: 120, abuse: 30, delete: 60, block: 60,
  // Partage de position en direct : création rare, mises à jour fréquentes
  // (720/heure = une toutes les 5 secondes), arrêt, et échecs de lecture
  // par lien/code (anti-force-brute; les lectures réussies ne comptent pas).
  live_create: 12, live_update: 720, live_stop: 60, live_read: 60,
  // Prix de carburant communautaires.
  fuel_create: 30, fuel_confirm: 120, fuel_abuse: 30
};
const RATE_ACTIONS = Object.keys(RATE_LIMITS);
export const FUEL_TYPES = ["regular", "premium", "diesel", "electric"];
const FUEL_UNITS = { l: "l", gal: "gal", kwh: "kWh" };
// Devises à petits montants : borne de prix réaliste par litre/gallon/kWh.
// Les autres devises ISO (JPY, KRW, VND…) gardent une borne large.
const SMALL_PRICE_CURRENCIES = new Set([
  "AUD", "BRL", "CAD", "CHF", "CNY", "DKK", "EUR", "GBP", "HKD", "ILS",
  "MXN", "NZD", "PLN", "SGD", "TRY", "USD", "ZAR"
]);
let ISO_CURRENCIES = null;
try { ISO_CURRENCIES = new Set(Intl.supportedValuesOf("currency")); } catch (e) { /* repli regex */ }
const LIVE_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // sans I, L, O, 0, 1
const DEFAULT_ORIGIN = "https://fornite-gamer.github.io";
const MAX_BODY_BYTES = 2048;
const schemaPromises = new WeakMap();

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS capnord_meta (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS community_reports (
     id TEXT PRIMARY KEY,
     report_type TEXT NOT NULL CHECK (report_type IN ('construction','police','accident','closure','traffic','hazard','stopped','weather')),
     lat REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
     lon REAL NOT NULL CHECK (lon BETWEEN -180 AND 180),
     description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 80),
     status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','gone','pending_review','removed')),
     creator_hash TEXT NOT NULL,
     creator_device_hash TEXT,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS community_report_owners (
     report_id TEXT PRIMARY KEY REFERENCES community_reports(id) ON DELETE CASCADE,
     owner_token_hash TEXT NOT NULL,
     created_at INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS community_report_votes (
     report_id TEXT NOT NULL REFERENCES community_reports(id) ON DELETE CASCADE,
     actor_hash TEXT NOT NULL,
     vote TEXT NOT NULL CHECK (vote IN ('still','gone')),
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     PRIMARY KEY (report_id, actor_hash)
   )`,
  `CREATE TABLE IF NOT EXISTS community_report_abuse (
     report_id TEXT NOT NULL REFERENCES community_reports(id) ON DELETE CASCADE,
     actor_hash TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     PRIMARY KEY (report_id, actor_hash)
   )`,
  `CREATE TABLE IF NOT EXISTS community_report_blocks (
     blocker_hash TEXT NOT NULL,
     blocked_creator_hash TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     PRIMARY KEY (blocker_hash, blocked_creator_hash)
   )`,
  `CREATE TABLE IF NOT EXISTS community_report_rate_events (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     actor_hash TEXT NOT NULL,
     action TEXT NOT NULL CHECK (action IN ('create','vote','abuse','delete','block','live_create','live_update','live_stop','live_read','fuel_create','fuel_confirm','fuel_abuse')),
     created_at INTEGER NOT NULL
   )`,
  // Partage de position temporaire et consenti : une seule ligne par session,
  // chaque mise à jour écrase la position précédente (aucun historique).
  // lat/lon sont NULLables pour effacer la position à l'arrêt/expiration.
  `CREATE TABLE IF NOT EXISTS live_share_sessions (
     id TEXT PRIMARY KEY,
     code TEXT NOT NULL UNIQUE,
     label TEXT NOT NULL DEFAULT '' CHECK (length(label) <= 40),
     lat REAL CHECK (lat IS NULL OR lat BETWEEN -90 AND 90),
     lon REAL CHECK (lon IS NULL OR lon BETWEEN -180 AND 180),
     accuracy REAL CHECK (accuracy IS NULL OR accuracy BETWEEN 0 AND 10000),
     heading REAL CHECK (heading IS NULL OR heading BETWEEN 0 AND 360),
     speed REAL CHECK (speed IS NULL OR speed BETWEEN 0 AND 150),
     status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','stopped','expired')),
     owner_token_hash TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL,
     stopped_at INTEGER
   )`,
  `CREATE TABLE IF NOT EXISTS fuel_prices (
     id TEXT PRIMARY KEY,
     place_key TEXT NOT NULL CHECK (length(place_key) BETWEEN 1 AND 80),
     name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
     description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 80),
     lat REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
     lon REAL NOT NULL CHECK (lon BETWEEN -180 AND 180),
     fuel_type TEXT NOT NULL CHECK (fuel_type IN ('regular','premium','diesel','electric')),
     price REAL NOT NULL CHECK (price > 0 AND price <= 100000),
     currency TEXT NOT NULL CHECK (length(currency) = 3),
     unit TEXT NOT NULL CHECK (unit IN ('l','gal','kWh')),
     status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','hidden')),
     creator_hash TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS fuel_price_confirmations (
     price_id TEXT NOT NULL REFERENCES fuel_prices(id) ON DELETE CASCADE,
     actor_hash TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     PRIMARY KEY (price_id, actor_hash)
   )`,
  `CREATE TABLE IF NOT EXISTS fuel_price_abuse (
     price_id TEXT NOT NULL REFERENCES fuel_prices(id) ON DELETE CASCADE,
     actor_hash TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     PRIMARY KEY (price_id, actor_hash)
   )`,
  `CREATE TABLE IF NOT EXISTS capnord_moderation_log (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     report_id TEXT,
     action TEXT NOT NULL,
     note TEXT NOT NULL DEFAULT '',
     created_at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS community_reports_geo_idx
     ON community_reports (status, expires_at, lat, lon)`,
  `CREATE INDEX IF NOT EXISTS community_reports_type_idx
     ON community_reports (report_type, status, expires_at)`,
  `CREATE INDEX IF NOT EXISTS community_report_rate_idx
     ON community_report_rate_events (actor_hash, action, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS live_share_expiry_idx
     ON live_share_sessions (status, expires_at)`,
  `CREATE INDEX IF NOT EXISTS fuel_prices_geo_idx
     ON fuel_prices (status, expires_at, lat, lon)`,
  `CREATE INDEX IF NOT EXISTS fuel_prices_place_idx
     ON fuel_prices (place_key, fuel_type, status, updated_at DESC)`
];

export function ensureSchema(db) {
  if (!schemaPromises.has(db)) {
    const ready = (async () => {
      await db.batch(SCHEMA.map((sql) => db.prepare(sql)));
      // Migration douce : les anciennes bases n'autorisaient pas toutes les
      // actions anti-spam (block, live_*, fuel_*). Recréer seulement cette
      // table technique si requis, en préservant les événements existants;
      // les nouvelles tables (live_share_sessions, fuel_prices…) sont créées
      // ci-dessus en CREATE TABLE IF NOT EXISTS, sans toucher aux anciennes.
      const reportCols = await db.prepare("PRAGMA table_info(community_reports)").all();
      const colNames = (reportCols.results || []).map((c) => c.name);
      if (!colNames.includes("creator_device_hash")) {
        await db.prepare("ALTER TABLE community_reports ADD COLUMN creator_device_hash TEXT").run();
      }
      const row = await db.prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'community_report_rate_events'"
      ).first();
      const rateSql = String((row && row.sql) || "");
      if (row && RATE_ACTIONS.some((action) => !rateSql.includes("'" + action + "'"))) {
        await db.batch([
          db.prepare(`CREATE TABLE community_report_rate_events_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            actor_hash TEXT NOT NULL,
            action TEXT NOT NULL CHECK (action IN ('create','vote','abuse','delete','block','live_create','live_update','live_stop','live_read','fuel_create','fuel_confirm','fuel_abuse')),
            created_at INTEGER NOT NULL
          )`),
          db.prepare(`INSERT INTO community_report_rate_events_new (id, actor_hash, action, created_at)
            SELECT id, actor_hash, action, created_at FROM community_report_rate_events`),
          db.prepare("DROP TABLE community_report_rate_events"),
          db.prepare("ALTER TABLE community_report_rate_events_new RENAME TO community_report_rate_events"),
          db.prepare(`CREATE INDEX IF NOT EXISTS community_report_rate_idx
            ON community_report_rate_events (actor_hash, action, created_at DESC)`)
        ]);
      }
    })();
    schemaPromises.set(db, ready.catch((err) => { schemaPromises.delete(db); throw err; }));
  }
  return schemaPromises.get(db);
}

function allowedOrigin(request, env) {
  const expected = String(env.ALLOWED_ORIGIN || DEFAULT_ORIGIN).replace(/\/+$/, "");
  const origin = request.headers.get("Origin");
  return origin === expected ? origin : null;
}
function corsHeaders(origin) {
  return origin ? {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-CapNord-Device",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  } : { "Vary": "Origin" };
}
function json(request, env, status, body, extraHeaders) {
  return new Response(JSON.stringify(body), {
    status,
    headers: Object.assign({
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer"
    }, corsHeaders(allowedOrigin(request, env)), extraHeaders || {})
  });
}
function fail(request, env, status, code) {
  return json(request, env, status, { error: code });
}
async function readJson(request) {
  const type = request.headers.get("Content-Type") || "";
  if (!/^application\/json\b/i.test(type)) throw new Error("invalid_content_type");
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) throw new Error("body_too_large");
  try { return JSON.parse(text || "{}"); } catch (e) { throw new Error("invalid_json"); }
}
function validDeviceToken(value) {
  return typeof value === "string" && /^[A-Za-z0-9._-]{16,128}$/.test(value);
}
function round5(value) { return Math.round(value * 100000) / 100000; }
function validCoords(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) &&
    lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}
function cleanText(value, maxLength) {
  if (value == null) return "";
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/\s+/g, " ");
  if (text.length > maxLength || /[\u0000-\u001f\u007f]/.test(text) ||
      /(https?:\/\/|www\.)/i.test(text) ||
      /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text) ||
      /(\+?[0-9][0-9 .()-]{7,}[0-9])/.test(text)) return null;
  return text;
}
function cleanDescription(value) { return cleanText(value, 80); }
function parseNumber(value) {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return NaN;
}
function parseCoords(body) {
  const lat = parseNumber(body.lat), lon = parseNumber(body.lon);
  if (!validCoords(lat, lon)) return null;
  return { lat: round5(lat), lon: round5(lon) };
}
export function distanceM(aLat, aLon, bLat, bLon) {
  const rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad;
  const dLon = (bLon - aLon) * rad;
  const x = Math.sin(dLat / 2) ** 2 +
    Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLon / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}
function bbox(lat, lon, radiusM) {
  const latDelta = radiusM / 111320;
  const lonDelta = radiusM / (111320 * Math.max(0.01, Math.cos(lat * Math.PI / 180)));
  return {
    minLat: Math.max(-90, lat - latDelta), maxLat: Math.min(90, lat + latDelta),
    minLon: Math.max(-180, lon - lonDelta), maxLon: Math.min(180, lon + lonDelta)
  };
}
async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
async function actorSalt(env) {
  let row = await env.DB.prepare("SELECT value FROM capnord_meta WHERE key = 'actor_salt'").first();
  if (!row) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    const salt = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    await env.DB.prepare("INSERT OR IGNORE INTO capnord_meta (key, value) VALUES ('actor_salt', ?)")
      .bind(salt).run();
    row = await env.DB.prepare("SELECT value FROM capnord_meta WHERE key = 'actor_salt'").first();
  }
  return row.value;
}
async function actorHash(request, env, deviceToken) {
  const ip = request.headers.get("CF-Connecting-IP") || "";
  return sha256(await actorSalt(env) + ":" + deviceToken + ":" + ip);
}
async function deviceHash(env, deviceToken) {
  // Stable même si l'IP change (Wi-Fi/données mobiles) : sert au blocage.
  return sha256(await actorSalt(env) + ":device:" + deviceToken);
}
async function ownerTokenHash(env, ownerToken) {
  return sha256(await actorSalt(env) + ":owner:" + ownerToken);
}
async function liveOwnerTokenHash(env, ownerToken) {
  // Domaine séparé des signalements : un même jeton ne relie pas les deux.
  return sha256(await actorSalt(env) + ":live-owner:" + ownerToken);
}
function randomHex(byteCount) {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
function randomLiveCode() {
  // 8 caractères sans ambiguïté visuelle (~40 bits), formatés XXXX-XXXX.
  let code = "";
  while (code.length < 8) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    for (const b of bytes) {
      if (b < 248 && code.length < 8) code += LIVE_CODE_ALPHABET[b % LIVE_CODE_ALPHABET.length];
    }
  }
  return code;
}
function formatLiveCode(code) { return code.slice(0, 4) + "-" + code.slice(4); }
function normalizeLiveCode(value) {
  const code = String(value || "").toUpperCase().replace(/[\s-]/g, "");
  return /^[A-HJ-KM-NP-Z2-9]{8}$/.test(code) ? code : null;
}
function goneThreshold(stillCount) { return Math.max(2, Number(stillCount || 0) + 1); }
async function isReportOwner(env, report, actor, ownerToken) {
  if (report.creator_hash === actor) return true;
  if (!validDeviceToken(ownerToken)) return false;
  const row = await env.DB.prepare(
    "SELECT owner_token_hash FROM community_report_owners WHERE report_id = ?"
  ).bind(report.id).first();
  return Boolean(row && row.owner_token_hash === await ownerTokenHash(env, ownerToken));
}
async function removeReport(env, report, now, note) {
  await env.DB.batch([
    env.DB.prepare("UPDATE community_reports SET status = 'removed', expires_at = ?, updated_at = ? WHERE id = ?").bind(now, now, report.id),
    env.DB.prepare("INSERT INTO capnord_moderation_log (report_id, action, note, created_at) VALUES (?, 'removed', ?, ?)").bind(report.id, note, now)
  ]);
}
async function checkRate(env, actor, action, now) {
  const inserted = await env.DB.prepare(
    "INSERT INTO community_report_rate_events (actor_hash, action, created_at) VALUES (?, ?, ?)"
  ).bind(actor, action, now).run();
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM community_report_rate_events WHERE actor_hash = ? AND action = ? AND created_at > ?"
  ).bind(actor, action, now - 3600000).first();
  if (Number(row.n) > RATE_LIMITS[action]) {
    const id = inserted.meta && inserted.meta.last_row_id;
    if (id) await env.DB.prepare("DELETE FROM community_report_rate_events WHERE id = ?").bind(id).run();
    return false;
  }
  return true;
}
function publicReport(row, actorVote, distance) {
  const out = {
    id: row.id,
    type: row.report_type,
    lat: row.lat,
    lon: row.lon,
    description: row.description || "",
    status: row.status,
    created_at: new Date(row.created_at).toISOString(),
    expires_at: new Date(row.expires_at).toISOString(),
    still_count: Number(row.still_count || 0),
    gone_count: Number(row.gone_count || 0),
    abuse_count: Number(row.abuse_count || 0),
    my_vote: actorVote || row.my_vote || null,
    mine: Boolean(row.mine),
    gone_needed: goneThreshold(row.still_count),
    gone_remaining: row.status === "active" ?
      Math.max(0, goneThreshold(row.still_count) - Number(row.gone_count || 0)) : 0,
    removed: row.status !== "active",
    merged: Boolean(row.merged)
  };
  if (distance != null) out.distance_m = Math.round(distance);
  return out;
}
async function reportWithCounts(env, id, actor) {
  return env.DB.prepare(`
    SELECT r.*,
      (SELECT COUNT(*) FROM community_report_votes v WHERE v.report_id = r.id AND v.vote = 'still') AS still_count,
      (SELECT COUNT(*) FROM community_report_votes v WHERE v.report_id = r.id AND v.vote = 'gone') AS gone_count,
      (SELECT COUNT(*) FROM community_report_abuse a WHERE a.report_id = r.id) AS abuse_count,
      (SELECT v.vote FROM community_report_votes v WHERE v.report_id = r.id AND v.actor_hash = ?) AS my_vote,
      (r.creator_hash = ?) AS mine
    FROM community_reports r WHERE r.id = ?
  `).bind(actor, actor, id).first();
}
function extendedExpiry(row, now) {
  const duration = REPORT_TYPES[row.report_type] * 60000;
  return Math.max(row.expires_at, Math.min(now + duration, row.created_at + duration * 3));
}

async function listReports(request, env, url) {
  // Lecture volontairement sans compteur anti-spam création/vote/abus/retrait.
  const deviceToken = request.headers.get("X-CapNord-Device") || "";
  if (!validDeviceToken(deviceToken)) return fail(request, env, 400, "invalid_device_token");
  const lat = Number(url.searchParams.get("lat"));
  const lon = Number(url.searchParams.get("lon"));
  const radius = Math.min(50000, Math.max(100, Number(url.searchParams.get("radius_m")) || 25000));
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 100));
  if (!validCoords(lat, lon)) return fail(request, env, 400, "invalid_coordinates");
  const actor = await actorHash(request, env, deviceToken);
  const blocker = await deviceHash(env, deviceToken);
  const box = bbox(lat, lon, radius);
  const result = await env.DB.prepare(`
    SELECT r.*,
      (SELECT COUNT(*) FROM community_report_votes v WHERE v.report_id = r.id AND v.vote = 'still') AS still_count,
      (SELECT COUNT(*) FROM community_report_votes v WHERE v.report_id = r.id AND v.vote = 'gone') AS gone_count,
      (SELECT COUNT(*) FROM community_report_abuse a WHERE a.report_id = r.id) AS abuse_count,
      (SELECT v.vote FROM community_report_votes v WHERE v.report_id = r.id AND v.actor_hash = ?) AS my_vote,
      (r.creator_hash = ?) AS mine
    FROM community_reports r
    WHERE r.status = 'active' AND r.expires_at > ?
      AND r.lat BETWEEN ? AND ? AND r.lon BETWEEN ? AND ?
      AND NOT EXISTS (
        SELECT 1 FROM community_report_blocks b
        WHERE b.blocker_hash = ?
          AND (b.blocked_creator_hash = r.creator_hash
               OR b.blocked_creator_hash = r.creator_device_hash)
      )
    ORDER BY r.created_at DESC
    LIMIT 500
  `).bind(actor, actor, Date.now(), box.minLat, box.maxLat, box.minLon, box.maxLon, blocker).all();
  const reports = (result.results || [])
    .map((row) => ({ row, distance: distanceM(lat, lon, row.lat, row.lon) }))
    .filter((x) => x.distance <= radius)
    .sort((a, b) => a.distance - b.distance || b.row.created_at - a.row.created_at)
    .slice(0, limit)
    .map((x) => publicReport(x.row, null, x.distance));
  return json(request, env, 200, { reports });
}

async function createReport(request, env) {
  let body;
  try { body = await readJson(request); }
  catch (e) { return fail(request, env, e.message === "body_too_large" ? 413 : 400, e.message); }
  const type = body.type;
  const lat = Number(body.lat), lon = Number(body.lon);
  const description = cleanDescription(body.description);
  if (!Object.prototype.hasOwnProperty.call(REPORT_TYPES, type)) return fail(request, env, 400, "invalid_report_type");
  if (!validCoords(lat, lon)) return fail(request, env, 400, "invalid_coordinates");
  if (description === null) return fail(request, env, 400, "invalid_description");
  if (!validDeviceToken(body.deviceToken)) return fail(request, env, 400, "invalid_device_token");
  if (body.ownerToken != null && !validDeviceToken(body.ownerToken)) return fail(request, env, 400, "invalid_owner_token");

  const now = Date.now();
  const actor = await actorHash(request, env, body.deviceToken);
  if (!await checkRate(env, actor, "create", now)) return fail(request, env, 429, "create_rate_limited");

  const roundedLat = round5(lat), roundedLon = round5(lon);
  const box = bbox(roundedLat, roundedLon, 300);
  const nearby = await env.DB.prepare(`
    SELECT * FROM community_reports
    WHERE report_type = ? AND status = 'active' AND expires_at > ?
      AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?
    ORDER BY created_at DESC LIMIT 50
  `).bind(type, now, box.minLat, box.maxLat, box.minLon, box.maxLon).all();
  const existing = (nearby.results || [])
    .map((row) => ({ row, distance: distanceM(roundedLat, roundedLon, row.lat, row.lon) }))
    .filter((x) => x.distance <= 250)
    .sort((a, b) => a.distance - b.distance)[0];

  let id, merged = false;
  if (existing) {
    merged = true;
    id = existing.row.id;
    if (existing.row.creator_hash !== actor) {
      await env.DB.prepare(`
        INSERT INTO community_report_votes (report_id, actor_hash, vote, created_at, updated_at)
        VALUES (?, ?, 'still', ?, ?)
        ON CONFLICT(report_id, actor_hash) DO UPDATE SET vote = 'still', updated_at = excluded.updated_at
      `).bind(id, actor, now, now).run();
    }
    await env.DB.prepare("UPDATE community_reports SET expires_at = ?, updated_at = ? WHERE id = ?")
      .bind(extendedExpiry(existing.row, now), now, id).run();
    if (existing.row.creator_hash === actor && validDeviceToken(body.ownerToken)) {
      await env.DB.prepare(`
        INSERT INTO community_report_owners (report_id, owner_token_hash, created_at) VALUES (?, ?, ?)
        ON CONFLICT(report_id) DO UPDATE SET owner_token_hash = excluded.owner_token_hash
      `).bind(id, await ownerTokenHash(env, body.ownerToken), now).run();
    }
  } else {
    id = crypto.randomUUID();
    await env.DB.prepare(`
      INSERT INTO community_reports
        (id, report_type, lat, lon, description, status, creator_hash, creator_device_hash, created_at, updated_at, expires_at)
      VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)
    `).bind(id, type, roundedLat, roundedLon, description, actor,
      await deviceHash(env, body.deviceToken), now, now,
      now + REPORT_TYPES[type] * 60000).run();
    if (validDeviceToken(body.ownerToken)) {
      await env.DB.prepare(
        "INSERT INTO community_report_owners (report_id, owner_token_hash, created_at) VALUES (?, ?, ?)"
      ).bind(id, await ownerTokenHash(env, body.ownerToken), now).run();
    }
  }
  const row = await reportWithCounts(env, id, actor);
  row.merged = merged;
  return json(request, env, merged ? 200 : 201, { report: publicReport(row) });
}

async function voteReport(request, env, id) {
  let body;
  try { body = await readJson(request); }
  catch (e) { return fail(request, env, e.message === "body_too_large" ? 413 : 400, e.message); }
  if (!["still", "gone"].includes(body.vote)) return fail(request, env, 400, "invalid_vote");
  if (!validDeviceToken(body.deviceToken)) return fail(request, env, 400, "invalid_device_token");
  if (body.ownerToken != null && !validDeviceToken(body.ownerToken)) return fail(request, env, 400, "invalid_owner_token");
  const now = Date.now();
  const actor = await actorHash(request, env, body.deviceToken);
  if (!await checkRate(env, actor, "vote", now)) return fail(request, env, 429, "vote_rate_limited");
  const report = await env.DB.prepare("SELECT * FROM community_reports WHERE id = ?").bind(id).first();
  if (!report || report.status !== "active" || report.expires_at <= now) {
    return fail(request, env, 404, "report_not_active");
  }
  if (body.vote === "gone" && await isReportOwner(env, report, actor, body.ownerToken)) {
    await removeReport(env, report, now, "retire par le createur");
    const removed = await reportWithCounts(env, id, actor);
    removed.mine = true;
    return json(request, env, 200, { report: publicReport(removed, body.vote) });
  }
  await env.DB.prepare(`
    INSERT INTO community_report_votes (report_id, actor_hash, vote, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(report_id, actor_hash) DO UPDATE SET vote = excluded.vote, updated_at = excluded.updated_at
  `).bind(id, actor, body.vote, now, now).run();
  let row = await reportWithCounts(env, id, actor);
  if (body.vote === "still") {
    await env.DB.prepare("UPDATE community_reports SET expires_at = ?, updated_at = ? WHERE id = ?")
      .bind(extendedExpiry(report, now), now, id).run();
  } else if (Number(row.gone_count) >= goneThreshold(row.still_count)) {
    await removeReport(env, report, now, "retire par votes plus la");
  }
  row = await reportWithCounts(env, id, actor);
  return json(request, env, 200, { report: publicReport(row, body.vote) });
}

async function deleteReport(request, env, id) {
  let body;
  try { body = await readJson(request); }
  catch (e) { return fail(request, env, e.message === "body_too_large" ? 413 : 400, e.message); }
  if (!validDeviceToken(body.deviceToken)) return fail(request, env, 400, "invalid_device_token");
  if (body.ownerToken != null && !validDeviceToken(body.ownerToken)) return fail(request, env, 400, "invalid_owner_token");
  const now = Date.now();
  const actor = await actorHash(request, env, body.deviceToken);
  if (!await checkRate(env, actor, "delete", now)) return fail(request, env, 429, "delete_rate_limited");
  const report = await env.DB.prepare("SELECT * FROM community_reports WHERE id = ?").bind(id).first();
  if (!report || report.status !== "active" || report.expires_at <= now) {
    return fail(request, env, 404, "report_not_active");
  }
  if (!await isReportOwner(env, report, actor, body.ownerToken)) {
    return fail(request, env, 403, "not_report_owner");
  }
  await removeReport(env, report, now, "retire par le createur");
  const row = await reportWithCounts(env, id, actor);
  row.mine = true;
  return json(request, env, 200, { report: publicReport(row) });
}

async function abuseReport(request, env, id) {
  let body;
  try { body = await readJson(request); }
  catch (e) { return fail(request, env, e.message === "body_too_large" ? 413 : 400, e.message); }
  if (!validDeviceToken(body.deviceToken)) return fail(request, env, 400, "invalid_device_token");
  const now = Date.now();
  const actor = await actorHash(request, env, body.deviceToken);
  if (!await checkRate(env, actor, "abuse", now)) return fail(request, env, 429, "abuse_rate_limited");
  const report = await env.DB.prepare("SELECT * FROM community_reports WHERE id = ?").bind(id).first();
  if (!report) return fail(request, env, 404, "report_not_found");
  await env.DB.prepare(
    "INSERT OR IGNORE INTO community_report_abuse (report_id, actor_hash, created_at) VALUES (?, ?, ?)"
  ).bind(id, actor, now).run();
  const countRow = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM community_report_abuse WHERE report_id = ?"
  ).bind(id).first();
  const count = Number(countRow.n);
  let status = report.status;
  if (count >= 3 && status === "active") {
    status = "pending_review";
    await env.DB.batch([
      env.DB.prepare("UPDATE community_reports SET status = 'pending_review', updated_at = ? WHERE id = ?").bind(now, id),
      env.DB.prepare("INSERT INTO capnord_moderation_log (report_id, action, note, created_at) VALUES (?, 'auto_pending_review', '3 signalements abus distincts', ?)").bind(id, now)
    ]);
  }
  return json(request, env, 200, { report: { id, status, abuse_count: count } });
}

async function blockReporter(request, env, id) {
  let body;
  try { body = await readJson(request); }
  catch (e) { return fail(request, env, e.message === "body_too_large" ? 413 : 400, e.message); }
  if (!validDeviceToken(body.deviceToken)) return fail(request, env, 400, "invalid_device_token");
  const now = Date.now();
  const actor = await actorHash(request, env, body.deviceToken);
  if (!await checkRate(env, actor, "block", now)) return fail(request, env, 429, "block_rate_limited");
  const report = await env.DB.prepare("SELECT * FROM community_reports WHERE id = ?").bind(id).first();
  if (!report) return fail(request, env, 404, "report_not_found");
  const blocker = await deviceHash(env, body.deviceToken);
  if (report.creator_hash === actor || report.creator_device_hash === blocker) {
    return fail(request, env, 400, "cannot_block_self");
  }
  await env.DB.prepare(
    "INSERT OR IGNORE INTO community_report_blocks (blocker_hash, blocked_creator_hash, created_at) VALUES (?, ?, ?)"
  ).bind(blocker, report.creator_device_hash || report.creator_hash, now).run();
  return json(request, env, 200, { blocked: true, report: { id, status: report.status } });
}

async function readBody(request, env) {
  try {
    const body = await readJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return { response: fail(request, env, 400, "invalid_body") };
    }
    return { body };
  } catch (e) {
    return { response: fail(request, env, e.message === "body_too_large" ? 413 : 400, e.message) };
  }
}

/* ---------- Partage de position en direct, temporaire et consenti ----------
   Le propriétaire crée une session avec son jeton secret (haché en base) ;
   l'id aléatoire (lien secret) ou le code court donnent la lecture seule.
   Aucun historique : chaque mise à jour écrase la position précédente, et
   l'arrêt ou l'expiration efface la position stockée. */
function parseTelemetry(body) {
  // Champ absent = inchangé (mise à jour) / inconnu (création) ;
  // champ null = effacé. speed en m/s, heading en degrés, accuracy en mètres.
  const specs = [
    ["accuracy", 0, 10000, 10], ["heading", 0, 360, 10], ["speed", 0, 150, 100]
  ];
  const out = {};
  for (const [field, min, max, factor] of specs) {
    if (!Object.prototype.hasOwnProperty.call(body, field)) { out[field] = undefined; continue; }
    if (body[field] == null) { out[field] = null; continue; }
    const value = parseNumber(body[field]);
    if (!Number.isFinite(value) || value < min || value > max) return null;
    out[field] = Math.round(value * factor) / factor;
  }
  if (out.heading === 360) out.heading = 0;
  return out;
}
function publicLiveSession(row, includeCode) {
  const session = {
    id: row.id,
    label: row.label || "",
    lat: row.lat, lon: row.lon,
    accuracy: row.accuracy, heading: row.heading, speed: row.speed,
    status: row.status,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
    expires_at: new Date(row.expires_at).toISOString()
  };
  if (includeCode) session.code = formatLiveCode(row.code);
  if (row.stopped_at) session.stopped_at = new Date(row.stopped_at).toISOString();
  return session;
}
function liveEnded(request, env, row) {
  // Session terminée : aucun détail de position ni d'étiquette.
  return json(request, env, 410, {
    error: "live_share_ended",
    session: {
      id: row.id, status: row.status,
      expires_at: new Date(row.expires_at).toISOString(),
      ended_at: new Date(row.stopped_at || row.expires_at).toISOString()
    }
  });
}
async function expireLiveIfNeeded(env, row, now) {
  if (row && row.status === "active" && row.expires_at <= now) {
    await env.DB.prepare(
      `UPDATE live_share_sessions
       SET status = 'expired', lat = NULL, lon = NULL, accuracy = NULL,
           heading = NULL, speed = NULL, updated_at = ?
       WHERE id = ?`
    ).bind(now, row.id).run();
    row.status = "expired";
    row.lat = row.lon = row.accuracy = row.heading = row.speed = null;
  }
  return row;
}
async function createLiveShare(request, env) {
  const { body, response } = await readBody(request, env);
  if (response) return response;
  if (!validDeviceToken(body.deviceToken)) return fail(request, env, 400, "invalid_device_token");
  if (!validDeviceToken(body.ownerToken)) return fail(request, env, 400, "invalid_owner_token");
  const coords = parseCoords(body);
  if (!coords) return fail(request, env, 400, "invalid_coordinates");
  const telemetry = parseTelemetry(body);
  if (!telemetry) return fail(request, env, 400, "invalid_telemetry");
  const label = cleanText(body.label, 40);
  if (label === null) return fail(request, env, 400, "invalid_label");
  const duration = body.durationMinutes == null ? 60 : parseNumber(body.durationMinutes);
  if (!Number.isInteger(duration) || duration < 15 || duration > 480) {
    return fail(request, env, 400, "invalid_duration");
  }
  const now = Date.now();
  const actor = await actorHash(request, env, body.deviceToken);
  if (!await checkRate(env, actor, "live_create", now)) {
    return fail(request, env, 429, "live_create_rate_limited");
  }
  const ownerHash = await liveOwnerTokenHash(env, body.ownerToken);
  let row = null;
  for (let attempt = 0; attempt < 5 && !row; attempt++) {
    const id = randomHex(24); // lien secret : 192 bits aléatoires
    const code = randomLiveCode();
    try {
      await env.DB.prepare(`
        INSERT INTO live_share_sessions
          (id, code, label, lat, lon, accuracy, heading, speed, status,
           owner_token_hash, created_at, updated_at, expires_at, stopped_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, NULL)
      `).bind(id, code, label, coords.lat, coords.lon,
        telemetry.accuracy ?? null, telemetry.heading ?? null, telemetry.speed ?? null,
        ownerHash, now, now, now + duration * 60000).run();
      row = await env.DB.prepare("SELECT * FROM live_share_sessions WHERE id = ?").bind(id).first();
    } catch (err) {
      if (!/unique|constraint/i.test(String(err && err.message))) throw err;
    }
  }
  if (!row) return fail(request, env, 500, "server_error");
  return json(request, env, 201, { session: publicLiveSession(row, true) });
}
async function liveShareForOwner(request, env, id, body, action) {
  // Renvoie {row} ou {response}. Le jeton propriétaire (haché) fait foi ;
  // deviceToken sert seulement à l'anti-spam, comme pour les signalements.
  if (!validDeviceToken(body.deviceToken)) return { response: fail(request, env, 400, "invalid_device_token") };
  if (!validDeviceToken(body.ownerToken)) return { response: fail(request, env, 400, "invalid_owner_token") };
  const now = Date.now();
  const actor = await actorHash(request, env, body.deviceToken);
  if (!await checkRate(env, actor, action, now)) {
    return { response: fail(request, env, 429, action + "_rate_limited") };
  }
  const row = await env.DB.prepare("SELECT * FROM live_share_sessions WHERE id = ?").bind(id).first();
  if (!row) return { response: fail(request, env, 404, "live_share_not_found") };
  if (row.owner_token_hash !== await liveOwnerTokenHash(env, body.ownerToken)) {
    return { response: fail(request, env, 403, "not_live_share_owner") };
  }
  await expireLiveIfNeeded(env, row, now);
  return { row, now };
}
async function updateLiveShare(request, env, id) {
  const { body, response } = await readBody(request, env);
  if (response) return response;
  const coords = parseCoords(body);
  if (!coords) return fail(request, env, 400, "invalid_coordinates");
  const telemetry = parseTelemetry(body);
  if (!telemetry) return fail(request, env, 400, "invalid_telemetry");
  let label;
  if (Object.prototype.hasOwnProperty.call(body, "label")) {
    label = cleanText(body.label, 40);
    if (label === null) return fail(request, env, 400, "invalid_label");
  }
  const found = await liveShareForOwner(request, env, id, body, "live_update");
  if (found.response) return found.response;
  const { row, now } = found;
  if (row.status !== "active") return liveEnded(request, env, row);
  // Écrase la position précédente : aucune ligne d'historique n'est créée.
  // La durée n'est pas prolongée par les mises à jour.
  await env.DB.prepare(`
    UPDATE live_share_sessions
    SET lat = ?, lon = ?, accuracy = ?, heading = ?, speed = ?, label = ?, updated_at = ?
    WHERE id = ? AND status = 'active'
  `).bind(coords.lat, coords.lon,
    telemetry.accuracy === undefined ? row.accuracy : telemetry.accuracy,
    telemetry.heading === undefined ? row.heading : telemetry.heading,
    telemetry.speed === undefined ? row.speed : telemetry.speed,
    label === undefined ? row.label : label, now, id).run();
  const updated = await env.DB.prepare("SELECT * FROM live_share_sessions WHERE id = ?").bind(id).first();
  return json(request, env, 200, { session: publicLiveSession(updated, true) });
}
async function stopLiveShare(request, env, id) {
  const { body, response } = await readBody(request, env);
  if (response) return response;
  const found = await liveShareForOwner(request, env, id, body, "live_stop");
  if (found.response) return found.response;
  const { row, now } = found;
  if (row.status === "expired") return liveEnded(request, env, row);
  if (row.status === "active") {
    // Révocation immédiate et effacement de la position stockée.
    await env.DB.prepare(`
      UPDATE live_share_sessions
      SET status = 'stopped', lat = NULL, lon = NULL, accuracy = NULL,
          heading = NULL, speed = NULL, stopped_at = ?, updated_at = ?
      WHERE id = ?
    `).bind(now, now, id).run();
  }
  const stopped = await env.DB.prepare("SELECT * FROM live_share_sessions WHERE id = ?").bind(id).first();
  return json(request, env, 200, { session: publicLiveSession(stopped, true) });
}
async function getLiveShare(request, env, selector) {
  // Lecture par lien secret (id) ou code court, sans compte ni jeton.
  // Seuls les échecs comptent dans l'anti-force-brute (par IP hachée).
  const now = Date.now();
  const ip = request.headers.get("CF-Connecting-IP") || "";
  const reader = await sha256(await actorSalt(env) + ":live-read:" + ip);
  const failures = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM community_report_rate_events WHERE actor_hash = ? AND action = 'live_read' AND created_at > ?"
  ).bind(reader, now - 3600000).first();
  if (Number(failures.n) >= RATE_LIMITS.live_read) {
    return fail(request, env, 429, "live_read_rate_limited");
  }
  let row = null;
  if (selector.code !== undefined) {
    const code = normalizeLiveCode(selector.code);
    if (code) row = await env.DB.prepare("SELECT * FROM live_share_sessions WHERE code = ?").bind(code).first();
  } else {
    row = await env.DB.prepare("SELECT * FROM live_share_sessions WHERE id = ?").bind(selector.id).first();
  }
  if (!row) {
    await env.DB.prepare(
      "INSERT INTO community_report_rate_events (actor_hash, action, created_at) VALUES (?, 'live_read', ?)"
    ).bind(reader, now).run();
    return fail(request, env, 404, "live_share_not_found");
  }
  await expireLiveIfNeeded(env, row, now);
  if (row.status !== "active") return liveEnded(request, env, row);
  return json(request, env, 200, { session: publicLiveSession(row, false) });
}

/* ---------- Prix de carburant / recharge communautaires ----------
   Prix déclarés par les automobilistes, expirés après 7 jours, confirmés
   ou signalés par d'autres appareils ; 3 abus distincts masquent le prix. */
function parseFuelPrice(body) {
  const placeKey = typeof body.placeKey === "string" ? body.placeKey.trim() : "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/.test(placeKey) || placeKey.includes("://")) return null;
  const name = cleanText(body.name, 80);
  if (!name) return null;
  const description = cleanText(body.description, 80);
  if (description === null) return null;
  const coords = parseCoords(body);
  if (!coords) return null;
  if (!FUEL_TYPES.includes(body.fuelType)) return null;
  const unit = FUEL_UNITS[String(body.unit || "").trim().toLowerCase()];
  if (!unit) return null;
  // Cohérence type/unité : électricité en kWh, carburants en l ou gal.
  if ((body.fuelType === "electric") !== (unit === "kWh")) return null;
  const currency = String(body.currency || "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency) || (ISO_CURRENCIES && !ISO_CURRENCIES.has(currency))) return null;
  const rawPrice = parseNumber(body.price);
  const maxPrice = SMALL_PRICE_CURRENCIES.has(currency)
    ? (unit === "gal" ? 30 : body.fuelType === "electric" ? 10 : 20)
    : 100000;
  if (!Number.isFinite(rawPrice) || rawPrice <= 0 || rawPrice > maxPrice) return null;
  const price = Math.round(rawPrice * 100000) / 100000;
  if (price <= 0) return null;
  return {
    placeKey, name, description, lat: coords.lat, lon: coords.lon,
    fuelType: body.fuelType, price, currency, unit
  };
}
function publicFuelPrice(row, distance, now) {
  const out = {
    id: row.id,
    place_key: row.place_key,
    name: row.name,
    description: row.description || "",
    lat: row.lat, lon: row.lon,
    fuel_type: row.fuel_type,
    price: row.price,
    currency: row.currency,
    unit: row.unit,
    status: row.status,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
    expires_at: new Date(row.expires_at).toISOString(),
    age_seconds: Math.max(0, Math.floor(((now || Date.now()) - row.updated_at) / 1000)),
    confirmation_count: Number(row.confirmation_count || 0),
    abuse_count: Number(row.abuse_count || 0),
    last_confirmed_at: row.last_confirmed_at
      ? new Date(row.last_confirmed_at).toISOString() : null
  };
  if (distance != null) out.distance_m = Math.round(distance);
  return out;
}
async function fuelPriceWithCounts(env, id) {
  return env.DB.prepare(`
    SELECT p.*,
      (SELECT COUNT(*) FROM fuel_price_confirmations c WHERE c.price_id = p.id) AS confirmation_count,
      (SELECT MAX(c.created_at) FROM fuel_price_confirmations c WHERE c.price_id = p.id) AS last_confirmed_at,
      (SELECT COUNT(*) FROM fuel_price_abuse a WHERE a.price_id = p.id) AS abuse_count
    FROM fuel_prices p WHERE p.id = ?
  `).bind(id).first();
}
async function createFuelPrice(request, env) {
  const { body, response } = await readBody(request, env);
  if (response) return response;
  if (!validDeviceToken(body.deviceToken)) return fail(request, env, 400, "invalid_device_token");
  const parsed = parseFuelPrice(body);
  if (!parsed) return fail(request, env, 400, "invalid_fuel_price");
  const now = Date.now();
  const actor = await actorHash(request, env, body.deviceToken);
  if (!await checkRate(env, actor, "fuel_create", now)) {
    return fail(request, env, 429, "fuel_create_rate_limited");
  }
  const expiresAt = now + 7 * 86400000;
  // Même appareil + même lieu/type : met à jour son prix au lieu d'empiler
  // des doublons. Un prix masqué par abus ne peut pas être republié ainsi.
  const own = await env.DB.prepare(`
    SELECT * FROM fuel_prices
    WHERE creator_hash = ? AND place_key = ? AND fuel_type = ? AND expires_at > ?
    ORDER BY updated_at DESC LIMIT 1
  `).bind(actor, parsed.placeKey, parsed.fuelType, now).first();
  if (own && own.status === "hidden") return fail(request, env, 409, "fuel_price_hidden");
  let id, updated = false;
  if (own) {
    updated = true;
    id = own.id;
    const priceChanged = own.price !== parsed.price ||
      own.currency !== parsed.currency || own.unit !== parsed.unit;
    const statements = [env.DB.prepare(`
      UPDATE fuel_prices
      SET name = ?, description = ?, lat = ?, lon = ?, price = ?, currency = ?,
          unit = ?, updated_at = ?, expires_at = ?
      WHERE id = ?
    `).bind(parsed.name, parsed.description, parsed.lat, parsed.lon, parsed.price,
      parsed.currency, parsed.unit, now, expiresAt, id)];
    // Les confirmations portaient sur l'ancien prix ; les abus restent.
    if (priceChanged) {
      statements.push(env.DB.prepare("DELETE FROM fuel_price_confirmations WHERE price_id = ?").bind(id));
    }
    await env.DB.batch(statements);
  } else {
    id = crypto.randomUUID();
    await env.DB.prepare(`
      INSERT INTO fuel_prices
        (id, place_key, name, description, lat, lon, fuel_type, price, currency,
         unit, status, creator_hash, created_at, updated_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)
    `).bind(id, parsed.placeKey, parsed.name, parsed.description, parsed.lat, parsed.lon,
      parsed.fuelType, parsed.price, parsed.currency, parsed.unit, actor,
      now, now, expiresAt).run();
  }
  const row = await fuelPriceWithCounts(env, id);
  return json(request, env, updated ? 200 : 201,
    { fuelPrice: publicFuelPrice(row, null, now), updated });
}
async function listFuelPrices(request, env, url) {
  const latParam = url.searchParams.get("lat"), lonParam = url.searchParams.get("lon");
  const lat = latParam == null ? NaN : Number(latParam);
  const lon = lonParam == null ? NaN : Number(lonParam);
  if (!validCoords(lat, lon)) return fail(request, env, 400, "invalid_coordinates");
  const fuelType = url.searchParams.get("fuelType") || "";
  if (fuelType && !FUEL_TYPES.includes(fuelType)) return fail(request, env, 400, "invalid_fuel_type");
  const radius = Math.min(50000, Math.max(100, Number(url.searchParams.get("radius_m")) || 25000));
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 100));
  const now = Date.now();
  const box = bbox(lat, lon, radius);
  const result = await env.DB.prepare(`
    SELECT p.*,
      (SELECT COUNT(*) FROM fuel_price_confirmations c WHERE c.price_id = p.id) AS confirmation_count,
      (SELECT MAX(c.created_at) FROM fuel_price_confirmations c WHERE c.price_id = p.id) AS last_confirmed_at,
      (SELECT COUNT(*) FROM fuel_price_abuse a WHERE a.price_id = p.id) AS abuse_count
    FROM fuel_prices p
    WHERE p.status = 'active' AND p.expires_at > ?
      AND p.lat BETWEEN ? AND ? AND p.lon BETWEEN ? AND ?
      AND (? = '' OR p.fuel_type = ?)
    ORDER BY p.updated_at DESC, p.created_at DESC
    LIMIT 1000
  `).bind(now, box.minLat, box.maxLat, box.minLon, box.maxLon, fuelType, fuelType).all();
  // Dernier prix visible par lieu et type (un prix masqué laisse réapparaître
  // le précédent encore valide), puis tri par distance.
  const seen = new Set();
  const prices = [];
  for (const row of result.results || []) {
    const distance = distanceM(lat, lon, row.lat, row.lon);
    if (distance > radius) continue;
    const key = row.place_key + "\u0000" + row.fuel_type;
    if (seen.has(key)) continue;
    seen.add(key);
    prices.push({ row, distance });
  }
  prices.sort((a, b) => a.distance - b.distance || b.row.updated_at - a.row.updated_at);
  return json(request, env, 200, {
    prices: prices.slice(0, limit).map((x) => publicFuelPrice(x.row, x.distance, now))
  });
}
async function confirmFuelPrice(request, env, id) {
  const { body, response } = await readBody(request, env);
  if (response) return response;
  if (!validDeviceToken(body.deviceToken)) return fail(request, env, 400, "invalid_device_token");
  const now = Date.now();
  const actor = await actorHash(request, env, body.deviceToken);
  if (!await checkRate(env, actor, "fuel_confirm", now)) {
    return fail(request, env, 429, "fuel_confirm_rate_limited");
  }
  const row = await env.DB.prepare("SELECT * FROM fuel_prices WHERE id = ?").bind(id).first();
  if (!row || row.status !== "active" || row.expires_at <= now) {
    return fail(request, env, 404, "fuel_price_not_found");
  }
  if (row.creator_hash === actor) return fail(request, env, 400, "cannot_confirm_own_fuel_price");
  await env.DB.prepare(
    "INSERT OR IGNORE INTO fuel_price_confirmations (price_id, actor_hash, created_at) VALUES (?, ?, ?)"
  ).bind(id, actor, now).run();
  const updated = await fuelPriceWithCounts(env, id);
  return json(request, env, 200, { fuelPrice: publicFuelPrice(updated, null, now) });
}
async function abuseFuelPrice(request, env, id) {
  const { body, response } = await readBody(request, env);
  if (response) return response;
  if (!validDeviceToken(body.deviceToken)) return fail(request, env, 400, "invalid_device_token");
  const now = Date.now();
  const actor = await actorHash(request, env, body.deviceToken);
  if (!await checkRate(env, actor, "fuel_abuse", now)) {
    return fail(request, env, 429, "fuel_abuse_rate_limited");
  }
  const row = await env.DB.prepare("SELECT * FROM fuel_prices WHERE id = ?").bind(id).first();
  if (!row || row.status !== "active" || row.expires_at <= now) {
    return fail(request, env, 404, "fuel_price_not_found");
  }
  await env.DB.prepare(
    "INSERT OR IGNORE INTO fuel_price_abuse (price_id, actor_hash, created_at) VALUES (?, ?, ?)"
  ).bind(id, actor, now).run();
  const countRow = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM fuel_price_abuse WHERE price_id = ?"
  ).bind(id).first();
  if (Number(countRow.n) >= 3) {
    await env.DB.batch([
      env.DB.prepare("UPDATE fuel_prices SET status = 'hidden', updated_at = ? WHERE id = ?").bind(now, id),
      env.DB.prepare(
        "INSERT INTO capnord_moderation_log (report_id, action, note, created_at) VALUES (?, 'fuel_auto_hidden', '3 signalements abus distincts', ?)"
      ).bind(id, now)
    ]);
  }
  const updated = await fuelPriceWithCounts(env, id);
  return json(request, env, 200, { fuelPrice: publicFuelPrice(updated, null, now) });
}

export async function cleanup(env, now = Date.now()) {
  await ensureSchema(env.DB);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM community_report_rate_events WHERE created_at < ?").bind(now - 7 * 86400000),
    env.DB.prepare("DELETE FROM community_reports WHERE expires_at < ?").bind(now - 30 * 86400000),
    env.DB.prepare("DELETE FROM capnord_moderation_log WHERE created_at < ?").bind(now - 90 * 86400000),
    env.DB.prepare("DELETE FROM community_report_blocks WHERE created_at < ?").bind(now - 365 * 86400000),
    // Sessions live expirées : effacer la position, garder une trace
    // « terminée » 7 jours (réponse 410), puis supprimer.
    env.DB.prepare(
      `UPDATE live_share_sessions
       SET status = 'expired', lat = NULL, lon = NULL, accuracy = NULL,
           heading = NULL, speed = NULL, updated_at = ?
       WHERE status = 'active' AND expires_at <= ?`
    ).bind(now, now),
    env.DB.prepare(
      "DELETE FROM live_share_sessions WHERE status != 'active' AND COALESCE(stopped_at, expires_at) < ?"
    ).bind(now - 7 * 86400000),
    // Prix expirés (7 jours) et leurs confirmations/abus.
    env.DB.prepare(
      "DELETE FROM fuel_price_confirmations WHERE price_id IN (SELECT id FROM fuel_prices WHERE expires_at <= ?)"
    ).bind(now),
    env.DB.prepare(
      "DELETE FROM fuel_price_abuse WHERE price_id IN (SELECT id FROM fuel_prices WHERE expires_at <= ?)"
    ).bind(now),
    env.DB.prepare("DELETE FROM fuel_prices WHERE expires_at <= ?").bind(now)
  ]);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    if (request.method === "OPTIONS") {
      if (!allowedOrigin(request, env)) return fail(request, env, 403, "origin_not_allowed");
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }
    if (origin && !allowedOrigin(request, env)) return fail(request, env, 403, "origin_not_allowed");
    if (!env.DB) return fail(request, env, 503, "database_not_configured");
    try {
      await ensureSchema(env.DB);
      if (request.method === "GET" && url.pathname === "/health") {
        return json(request, env, 200, { ok: true, service: "capnord-gps-alertes", version: 6 });
      }
      if (request.method === "GET" && url.pathname === "/v1/reports") return listReports(request, env, url);
      if (request.method === "POST" && url.pathname === "/v1/reports") return createReport(request, env);
      const vote = url.pathname.match(/^\/v1\/reports\/([A-Za-z0-9-]{8,64})\/vote$/);
      if (request.method === "POST" && vote) return voteReport(request, env, vote[1]);
      const del = url.pathname.match(/^\/v1\/reports\/([A-Za-z0-9-]{8,64})\/delete$/);
      if (request.method === "POST" && del) return deleteReport(request, env, del[1]);
      const abuse = url.pathname.match(/^\/v1\/reports\/([A-Za-z0-9-]{8,64})\/abuse$/);
      if (request.method === "POST" && abuse) return abuseReport(request, env, abuse[1]);
      const block = url.pathname.match(/^\/v1\/reports\/([A-Za-z0-9-]{8,64})\/block$/);
      if (request.method === "POST" && block) return blockReporter(request, env, block[1]);
      if (request.method === "POST" && url.pathname === "/v1/live-share") return createLiveShare(request, env);
      const liveCode = url.pathname.match(/^\/v1\/live-share\/code\/([^/]{1,32})$/);
      if (request.method === "GET" && liveCode) {
        return getLiveShare(request, env, { code: decodeURIComponent(liveCode[1]) });
      }
      const liveUpdate = url.pathname.match(/^\/v1\/live-share\/([A-Za-z0-9_-]{8,64})\/update$/);
      if (request.method === "POST" && liveUpdate) return updateLiveShare(request, env, liveUpdate[1]);
      const liveStop = url.pathname.match(/^\/v1\/live-share\/([A-Za-z0-9_-]{8,64})\/stop$/);
      if (request.method === "POST" && liveStop) return stopLiveShare(request, env, liveStop[1]);
      const liveGet = url.pathname.match(/^\/v1\/live-share\/([A-Za-z0-9_-]{8,64})$/);
      if (request.method === "GET" && liveGet) return getLiveShare(request, env, { id: liveGet[1] });
      if (request.method === "GET" && url.pathname === "/v1/fuel-prices") return listFuelPrices(request, env, url);
      if (request.method === "POST" && url.pathname === "/v1/fuel-prices") return createFuelPrice(request, env);
      const fuelConfirm = url.pathname.match(/^\/v1\/fuel-prices\/([A-Za-z0-9-]{8,64})\/confirm$/);
      if (request.method === "POST" && fuelConfirm) return confirmFuelPrice(request, env, fuelConfirm[1]);
      const fuelAbuse = url.pathname.match(/^\/v1\/fuel-prices\/([A-Za-z0-9-]{8,64})\/abuse$/);
      if (request.method === "POST" && fuelAbuse) return abuseFuelPrice(request, env, fuelAbuse[1]);
      return fail(request, env, 404, "not_found");
    } catch (err) {
      return fail(request, env, 500, "server_error");
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(cleanup(env));
  }
};
