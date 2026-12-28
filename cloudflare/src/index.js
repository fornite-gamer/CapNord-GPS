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
const RATE_LIMITS = { create: 12, vote: 120, abuse: 30, delete: 60, block: 60 };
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
     action TEXT NOT NULL CHECK (action IN ('create','vote','abuse','delete','block')),
     created_at INTEGER NOT NULL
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
     ON community_report_rate_events (actor_hash, action, created_at DESC)`
];

export function ensureSchema(db) {
  if (!schemaPromises.has(db)) {
    const ready = (async () => {
      await db.batch(SCHEMA.map((sql) => db.prepare(sql)));
      // Migration douce : les anciennes bases n'autorisaient pas l'action
      // anti-spam "block". Recréer seulement cette table technique si requis.
      const reportCols = await db.prepare("PRAGMA table_info(community_reports)").all();
      const colNames = (reportCols.results || []).map((c) => c.name);
      if (!colNames.includes("creator_device_hash")) {
        await db.prepare("ALTER TABLE community_reports ADD COLUMN creator_device_hash TEXT").run();
      }
      const row = await db.prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'community_report_rate_events'"
      ).first();
      if (row && !String(row.sql || "").includes("'block'")) {
        await db.batch([
          db.prepare(`CREATE TABLE community_report_rate_events_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            actor_hash TEXT NOT NULL,
            action TEXT NOT NULL CHECK (action IN ('create','vote','abuse','delete','block')),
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
function cleanDescription(value) {
  if (value == null) return "";
  if (typeof value !== "string") return null;
  const description = value.trim().replace(/\s+/g, " ");
  if (description.length > 80 || /[\u0000-\u001f\u007f]/.test(description) ||
      /(https?:\/\/|www\.)/i.test(description) ||
      /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(description) ||
      /(\+?[0-9][0-9 .()-]{7,}[0-9])/.test(description)) return null;
  return description;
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

export async function cleanup(env, now = Date.now()) {
  await ensureSchema(env.DB);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM community_report_rate_events WHERE created_at < ?").bind(now - 7 * 86400000),
    env.DB.prepare("DELETE FROM community_reports WHERE expires_at < ?").bind(now - 30 * 86400000),
    env.DB.prepare("DELETE FROM capnord_moderation_log WHERE created_at < ?").bind(now - 90 * 86400000),
    env.DB.prepare("DELETE FROM community_report_blocks WHERE created_at < ?").bind(now - 365 * 86400000)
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
        return json(request, env, 200, { ok: true, service: "capnord-gps-alertes", version: 5 });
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
      return fail(request, env, 404, "not_found");
    } catch (err) {
      return fail(request, env, 500, "server_error");
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(cleanup(env));
  }
};
