import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import worker, { cleanup } from "../src/index.js";

class Statement {
  constructor(db, sql, params = []) { this.db = db; this.sql = sql; this.params = params; }
  bind(...params) { return new Statement(this.db, this.sql, params); }
  async first() { return this.db.prepare(this.sql).get(...this.params) || null; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.params) }; }
  async run() {
    const r = this.db.prepare(this.sql).run(...this.params);
    return { success: true, meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } };
  }
}
class MockD1 {
  constructor() { this.db = new DatabaseSync(":memory:"); this.db.exec("PRAGMA foreign_keys = ON"); }
  prepare(sql) { return new Statement(this.db, sql); }
  async batch(statements) {
    const out = [];
    for (const s of statements) out.push(await s.run());
    return out;
  }
}
const env = () => ({ DB: new MockD1(), ALLOWED_ORIGIN: "https://fornite-gamer.github.io" });
const origin = { Origin: "https://fornite-gamer.github.io" };
const post = (path, body, headers = {}) => new Request("https://capnord.test" + path, {
  method: "POST",
  headers: { ...origin, "Content-Type": "application/json", ...headers },
  body: JSON.stringify(body)
});
const token = (n) => "device-token-000000" + n;

test("CORS exact, santé et origine refusée", async () => {
  const e = env();
  const ok = await worker.fetch(new Request("https://capnord.test/health", { headers: origin }), e);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("Access-Control-Allow-Origin"), origin.Origin);
  const bad = await worker.fetch(new Request("https://capnord.test/health", {
    headers: { Origin: "https://example.com" }
  }), e);
  assert.equal(bad.status, 403);
  const preflight = await worker.fetch(new Request("https://capnord.test/v1/reports", {
    method: "OPTIONS", headers: origin
  }), e);
  assert.equal(preflight.status, 204);
});

test("création, fusion 250 m, liste géo, votes et abus", async () => {
  const e = env();
  const created = await worker.fetch(post("/v1/reports", {
    type: "construction", lat: 45.501234, lon: -73.567891,
    description: "Voie fermée", deviceToken: token(1)
  }), e);
  assert.equal(created.status, 201);
  const first = (await created.json()).report;
  assert.equal(first.lat, 45.50123);
  assert.equal(first.merged, false);

  const mergedRes = await worker.fetch(post("/v1/reports", {
    type: "construction", lat: 45.5018, lon: -73.5678,
    description: "", deviceToken: token(2)
  }), e);
  const merged = (await mergedRes.json()).report;
  assert.equal(merged.id, first.id);
  assert.equal(merged.merged, true);
  assert.equal(merged.still_count, 1);

  const list = await worker.fetch(new Request(
    "https://capnord.test/v1/reports?lat=45.5&lon=-73.57&radius_m=5000",
    { headers: { ...origin, "X-CapNord-Device": token(2) } }
  ), e);
  assert.equal(list.status, 200);
  const reports = (await list.json()).reports;
  assert.equal(reports.length, 1);
  assert.equal(reports[0].my_vote, "still");

  for (const n of [3, 4, 5]) {
    const abuse = await worker.fetch(post(`/v1/reports/${first.id}/abuse`, { deviceToken: token(n) }), e);
    assert.equal(abuse.status, 200);
  }
  const hidden = await worker.fetch(new Request(
    "https://capnord.test/v1/reports?lat=45.5&lon=-73.57&radius_m=5000",
    { headers: { ...origin, "X-CapNord-Device": token(2) } }
  ), e);
  assert.equal((await hidden.json()).reports.length, 0);
});

test("validation et anti-spam création", async () => {
  const e = env();
  const invalid = await worker.fetch(post("/v1/reports", {
    type: "police", lat: 45.5, lon: -73.5,
    description: "Voir https://example.com", deviceToken: token(1)
  }), e);
  assert.equal(invalid.status, 400);
  for (let i = 0; i < 12; i++) {
    const r = await worker.fetch(post("/v1/reports", {
      type: "hazard", lat: 45 + i, lon: -73, description: "", deviceToken: token(9)
    }), e);
    assert.equal(r.status, 201);
  }
  const limited = await worker.fetch(post("/v1/reports", {
    type: "hazard", lat: 58, lon: -73, description: "", deviceToken: token(9)
  }), e);
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error, "create_rate_limited");
  // La lecture ne doit jamais être bloquée par la limite de création.
  for (let i = 0; i < 25; i++) {
    const list = await worker.fetch(new Request(
      "https://capnord.test/v1/reports?lat=45&lon=-73&radius_m=5000",
      { headers: { ...origin, "X-CapNord-Device": token(9) } }
    ), e);
    assert.equal(list.status, 200);
  }
});

test("deux votes plus là retirent, avec nombre restant clair", async () => {
  const e = env();
  const created = await worker.fetch(post("/v1/reports", {
    type: "police", lat: 45.5, lon: -73.5, description: "", deviceToken: token(1)
  }), e);
  const report = (await created.json()).report;
  assert.equal(report.mine, true);
  assert.equal(report.gone_remaining, 2);
  const first = await worker.fetch(post(`/v1/reports/${report.id}/vote`, {
    vote: "gone", deviceToken: token(2)
  }), e);
  const firstReport = (await first.json()).report;
  assert.equal(firstReport.status, "active");
  assert.equal(firstReport.gone_remaining, 1);
  const second = await worker.fetch(post(`/v1/reports/${report.id}/vote`, {
    vote: "gone", deviceToken: token(3)
  }), e);
  const secondReport = (await second.json()).report;
  assert.equal(secondReport.status, "removed");
  assert.equal(secondReport.removed, true);
  assert.equal(secondReport.gone_remaining, 0);
});

test("créateur existant sans jeton retire immédiatement, autre appareil refusé", async () => {
  const e = env();
  const created = await worker.fetch(post("/v1/reports", {
    type: "hazard", lat: 0, lon: 0, description: "", deviceToken: token(1)
  }), e);
  const report = (await created.json()).report;
  const forbidden = await worker.fetch(post(`/v1/reports/${report.id}/delete`, {
    deviceToken: token(2)
  }), e);
  assert.equal(forbidden.status, 403);
  const removed = await worker.fetch(post(`/v1/reports/${report.id}/delete`, {
    deviceToken: token(1)
  }), e);
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).report.status, "removed");
});

test("jeton créateur haché permet retrait depuis autre appareil/IP, Plus là créateur immédiat", async () => {
  const e = env();
  const ownerToken = "owner-token-secret-0001";
  const created = await worker.fetch(post("/v1/reports", {
    type: "hazard", lat: 0, lon: 0, description: "", deviceToken: token(1), ownerToken
  }), e);
  const report = (await created.json()).report;
  const stored = e.DB.db.prepare("SELECT owner_token_hash FROM community_report_owners WHERE report_id = ?").get(report.id);
  assert.ok(stored.owner_token_hash);
  assert.notEqual(stored.owner_token_hash, ownerToken);
  const removed = await worker.fetch(post(`/v1/reports/${report.id}/delete`, {
    deviceToken: token(8), ownerToken
  }, { "CF-Connecting-IP": "203.0.113.8" }), e);
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).report.removed, true);

  const created2 = await worker.fetch(post("/v1/reports", {
    type: "traffic", lat: 1, lon: 1, description: "", deviceToken: token(1)
  }), e);
  const report2 = (await created2.json()).report;
  const gone = await worker.fetch(post(`/v1/reports/${report2.id}/vote`, {
    vote: "gone", deviceToken: token(1)
  }), e);
  assert.equal((await gone.json()).report.status, "removed");
});


test("limites séparées : vote, abus et retrait ne bloquent pas la lecture", async () => {
  const e = env();
  const created = await worker.fetch(post("/v1/reports", {
    type: "hazard", lat: 0, lon: 0, description: "", deviceToken: token(1)
  }), e);
  const report = (await created.json()).report;
  // Même après des votes/abus, la liste reste lisible et le créateur peut retirer.
  const vote = await worker.fetch(post(`/v1/reports/${report.id}/vote`, {
    vote: "still", deviceToken: token(2)
  }), e);
  assert.equal(vote.status, 200);
  const abuse = await worker.fetch(post(`/v1/reports/${report.id}/abuse`, { deviceToken: token(3) }), e);
  assert.equal(abuse.status, 200);
  const list = await worker.fetch(new Request(
    "https://capnord.test/v1/reports?lat=0&lon=0&radius_m=5000",
    { headers: { ...origin, "X-CapNord-Device": token(1) } }
  ), e);
  assert.equal(list.status, 200);
  assert.equal((await list.json()).reports[0].mine, true);
  const removed = await worker.fetch(post(`/v1/reports/${report.id}/delete`, { deviceToken: token(1) }), e);
  assert.equal(removed.status, 200);
});


test("blocage d'un signaleur masque ses signalements pour le bloqueur seulement", async () => {
  const e = env();
  const created = await worker.fetch(post("/v1/reports", {
    type: "hazard", lat: 0, lon: 0, description: "", deviceToken: token(1)
  }), e);
  const report = (await created.json()).report;
  const selfBlock = await worker.fetch(post(`/v1/reports/${report.id}/block`, { deviceToken: token(1) }), e);
  assert.equal(selfBlock.status, 400);
  const blocked = await worker.fetch(post(`/v1/reports/${report.id}/block`, { deviceToken: token(2) }), e);
  assert.equal(blocked.status, 200);
  assert.equal((await blocked.json()).blocked, true);
  const listBlocker = await worker.fetch(new Request(
    "https://capnord.test/v1/reports?lat=0&lon=0&radius_m=5000",
    { headers: { ...origin, "X-CapNord-Device": token(2) } }
  ), e);
  assert.equal((await listBlocker.json()).reports.length, 0);
  const listOther = await worker.fetch(new Request(
    "https://capnord.test/v1/reports?lat=0&lon=0&radius_m=5000",
    { headers: { ...origin, "X-CapNord-Device": token(3) } }
  ), e);
  assert.equal((await listOther.json()).reports.length, 1);
  const health = await worker.fetch(new Request("https://capnord.test/health", { headers: origin }), e);
  assert.equal((await health.clone().json()).version, 6);
});

const get = (path, headers = {}) => new Request("https://capnord.test" + path, {
  headers: { ...origin, ...headers }
});
const owner = "owner-token-live-000001";

test("partage live : création, lecture lien/code, mise à jour écrasante, arrêt", async () => {
  const e = env();
  const created = await worker.fetch(post("/v1/live-share", {
    deviceToken: token(1), ownerToken: owner,
    lat: 45.501234, lon: -73.567891, accuracy: 8.26, heading: 90.04, speed: 12.345,
    label: "  En   route  ", durationMinutes: 60
  }), e);
  assert.equal(created.status, 201);
  const session = (await created.json()).session;
  assert.match(session.id, /^[0-9a-f]{48}$/);
  assert.match(session.code, /^[A-HJ-KM-NP-Z2-9]{4}-[A-HJ-KM-NP-Z2-9]{4}$/);
  assert.equal(session.lat, 45.50123);
  assert.equal(session.lon, -73.56789);
  assert.equal(session.label, "En route");
  assert.equal(session.status, "active");
  assert.ok(Math.abs(Date.parse(session.expires_at) - Date.now() - 3600000) < 10000);
  assert.equal(session.owner_token_hash, undefined);
  const stored = e.DB.db.prepare("SELECT * FROM live_share_sessions WHERE id = ?").get(session.id);
  assert.ok(stored.owner_token_hash);
  assert.notEqual(stored.owner_token_hash, owner);
  assert.equal(stored.code, session.code.replace("-", ""));

  // Lecture par lien secret et par code (insensible casse/tiret), sans code renvoyé.
  const byId = await worker.fetch(get(`/v1/live-share/${session.id}`), e);
  assert.equal(byId.status, 200);
  assert.equal((await byId.json()).session.code, undefined);
  const byCode = await worker.fetch(get(`/v1/live-share/code/${session.code.toLowerCase().replace("-", "")}`), e);
  assert.equal(byCode.status, 200);
  assert.equal((await byCode.clone().json()).session.id, session.id);
  const unknown = await worker.fetch(get("/v1/live-share/code/AAAA-AAAA"), e);
  assert.equal(unknown.status, 404);

  // Mauvais propriétaire refusé ; bonne mise à jour écrase, sans historique.
  const forbidden = await worker.fetch(post(`/v1/live-share/${session.id}/update`, {
    deviceToken: token(2), ownerToken: "owner-token-live-999999", lat: 1, lon: 1
  }), e);
  assert.equal(forbidden.status, 403);
  const updated = await worker.fetch(post(`/v1/live-share/${session.id}/update`, {
    deviceToken: token(1), ownerToken: owner, lat: 45.6, lon: -73.6, accuracy: null
  }), e);
  assert.equal(updated.status, 200);
  const updatedSession = (await updated.json()).session;
  assert.equal(updatedSession.lat, 45.6);
  assert.equal(updatedSession.accuracy, null); // effacée explicitement
  assert.equal(updatedSession.heading, 90); // absente = inchangée
  assert.equal(updatedSession.label, "En route");
  assert.equal(updatedSession.expires_at, session.expires_at); // pas de prolongation
  assert.equal(e.DB.db.prepare("SELECT COUNT(*) AS n FROM live_share_sessions").get().n, 1);

  // Arrêt par le propriétaire : position effacée, lecture 410 sans position.
  const stopForbidden = await worker.fetch(post(`/v1/live-share/${session.id}/stop`, {
    deviceToken: token(2), ownerToken: "owner-token-live-999999"
  }), e);
  assert.equal(stopForbidden.status, 403);
  const stopped = await worker.fetch(post(`/v1/live-share/${session.id}/stop`, {
    deviceToken: token(1), ownerToken: owner
  }), e);
  assert.equal(stopped.status, 200);
  assert.equal((await stopped.json()).session.status, "stopped");
  const after = e.DB.db.prepare("SELECT * FROM live_share_sessions WHERE id = ?").get(session.id);
  assert.equal(after.lat, null);
  assert.equal(after.lon, null);
  const gone = await worker.fetch(get(`/v1/live-share/${session.id}`), e);
  assert.equal(gone.status, 410);
  const goneBody = await gone.json();
  assert.equal(goneBody.error, "live_share_ended");
  assert.equal(goneBody.session.lat, undefined);
  const updateGone = await worker.fetch(post(`/v1/live-share/${session.id}/update`, {
    deviceToken: token(1), ownerToken: owner, lat: 45.7, lon: -73.7
  }), e);
  assert.equal(updateGone.status, 410);
});

test("partage live : validation durée/étiquette/télémétrie et expiration", async () => {
  const e = env();
  const base = { deviceToken: token(1), ownerToken: owner, lat: 45.5, lon: -73.5 };
  for (const bad of [
    { ...base, durationMinutes: 14 },
    { ...base, durationMinutes: 481 },
    { ...base, durationMinutes: 30.5 },
    { ...base, label: "x".repeat(41) },
    { ...base, label: "voir https://example.com" },
    { ...base, heading: 361 },
    { ...base, speed: -1 },
    { ...base, accuracy: 10001 },
    { ...base, lat: 91 },
    { deviceToken: token(1), lat: 45.5, lon: -73.5 } // ownerToken manquant
  ]) {
    const r = await worker.fetch(post("/v1/live-share", bad), e);
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  const created = await worker.fetch(post("/v1/live-share", { ...base, durationMinutes: 15 }), e);
  assert.equal(created.status, 201);
  const session = (await created.json()).session;
  // Expiration forcée : lecture 410 et position effacée en base.
  e.DB.db.prepare("UPDATE live_share_sessions SET expires_at = ? WHERE id = ?")
    .run(Date.now() - 1000, session.id);
  const expired = await worker.fetch(get(`/v1/live-share/code/${session.code}`), e);
  assert.equal(expired.status, 410);
  assert.equal((await expired.json()).session.status, "expired");
  assert.equal(e.DB.db.prepare("SELECT lat FROM live_share_sessions WHERE id = ?").get(session.id).lat, null);
});

test("partage live : anti-spam création et échecs de lecture", async () => {
  const e = env();
  for (let i = 0; i < 12; i++) {
    const r = await worker.fetch(post("/v1/live-share", {
      deviceToken: token(9), ownerToken: owner, lat: 45, lon: -73, durationMinutes: 15
    }), e);
    assert.equal(r.status, 201);
  }
  const limited = await worker.fetch(post("/v1/live-share", {
    deviceToken: token(9), ownerToken: owner, lat: 45, lon: -73, durationMinutes: 15
  }), e);
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error, "live_create_rate_limited");

  const e2 = env();
  for (let i = 0; i < 60; i++) {
    const r = await worker.fetch(get("/v1/live-share/code/AAAA-AAAA",
      { "CF-Connecting-IP": "203.0.113.9" }), e2);
    assert.equal(r.status, 404);
  }
  const blocked = await worker.fetch(get("/v1/live-share/code/AAAA-AAAA",
    { "CF-Connecting-IP": "203.0.113.9" }), e2);
  assert.equal(blocked.status, 429);
});

test("migration douce : ancienne table anti-spam préservée, nouvelles actions acceptées", async () => {
  const e = env();
  // Base d'avant la version 6 : contrainte sans block/live_*/fuel_*.
  e.DB.db.exec(`CREATE TABLE community_report_rate_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_hash TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('create','vote','abuse')),
    created_at INTEGER NOT NULL
  )`);
  e.DB.db.prepare("INSERT INTO community_report_rate_events (actor_hash, action, created_at) VALUES ('ancien', 'create', ?)")
    .run(Date.now());
  const created = await worker.fetch(post("/v1/live-share", {
    deviceToken: token(1), ownerToken: owner, lat: 45.5, lon: -73.5, durationMinutes: 30
  }), e);
  assert.equal(created.status, 201);
  const fuel = await worker.fetch(post("/v1/fuel-prices", {
    deviceToken: token(1), placeKey: "node/123", name: "Station Test",
    lat: 45.5, lon: -73.5, fuelType: "regular", price: 1.659, currency: "CAD", unit: "l"
  }), e);
  assert.equal(fuel.status, 201);
  const rows = e.DB.db.prepare("SELECT action FROM community_report_rate_events ORDER BY id").all();
  assert.deepEqual(rows.map((r) => r.action), ["create", "live_create", "fuel_create"]);
});

test("prix carburant : création, dernier par lieu/type, confirmations, abus", async () => {
  const e = env();
  const created = await worker.fetch(post("/v1/fuel-prices", {
    deviceToken: token(1), placeKey: "node/123456", name: "  Station   du Coin ",
    description: "Près de la sortie", lat: 45.501234, lon: -73.567891,
    fuelType: "regular", price: 1.659, currency: "cad", unit: "L"
  }), e);
  assert.equal(created.status, 201);
  const first = (await created.json()).fuelPrice;
  assert.equal(first.name, "Station du Coin");
  assert.equal(first.lat, 45.50123);
  assert.equal(first.currency, "CAD");
  assert.equal(first.unit, "l");
  assert.equal(first.confirmation_count, 0);
  assert.ok(Math.abs(Date.parse(first.expires_at) - Date.now() - 7 * 86400000) < 10000);

  // Même appareil, même lieu/type : mise à jour, pas de doublon.
  const ownUpdate = await worker.fetch(post("/v1/fuel-prices", {
    deviceToken: token(1), placeKey: "node/123456", name: "Station du Coin",
    lat: 45.5012, lon: -73.5679, fuelType: "regular", price: 1.649, currency: "CAD", unit: "l"
  }), e);
  assert.equal(ownUpdate.status, 200);
  assert.equal((await ownUpdate.json()).fuelPrice.id, first.id);

  // Autre appareil, prix plus récent au même lieu : c'est lui qui ressort.
  const newer = await worker.fetch(post("/v1/fuel-prices", {
    deviceToken: token(2), placeKey: "node/123456", name: "Station du Coin",
    lat: 45.5012, lon: -73.5679, fuelType: "regular", price: 1.639, currency: "CAD", unit: "l"
  }), e);
  assert.equal(newer.status, 201);
  const latest = (await newer.json()).fuelPrice;
  const diesel = await worker.fetch(post("/v1/fuel-prices", {
    deviceToken: token(2), placeKey: "node/123456", name: "Station du Coin",
    lat: 45.5012, lon: -73.5679, fuelType: "diesel", price: 1.799, currency: "CAD", unit: "l"
  }), e);
  assert.equal(diesel.status, 201);

  const list = await worker.fetch(get("/v1/fuel-prices?lat=45.5&lon=-73.57&radius_m=5000"), e);
  assert.equal(list.status, 200);
  const prices = (await list.json()).prices;
  assert.equal(prices.length, 2); // regular (le plus récent) + diesel
  const regular = prices.find((p) => p.fuel_type === "regular");
  assert.equal(regular.id, latest.id);
  assert.equal(regular.price, 1.639);
  assert.ok(regular.age_seconds >= 0 && regular.age_seconds < 60);
  assert.ok(regular.distance_m < 5000);

  // Confirmations : pas soi-même, une par appareil, idempotent.
  const self = await worker.fetch(post(`/v1/fuel-prices/${latest.id}/confirm`, { deviceToken: token(2) }), e);
  assert.equal(self.status, 400);
  for (const n of [3, 3, 4]) {
    const c = await worker.fetch(post(`/v1/fuel-prices/${latest.id}/confirm`, { deviceToken: token(n) }), e);
    assert.equal(c.status, 200);
  }
  const afterConfirm = await worker.fetch(get("/v1/fuel-prices?lat=45.5&lon=-73.57&radius_m=5000"), e);
  const confirmed = (await afterConfirm.json()).prices.find((p) => p.id === latest.id);
  assert.equal(confirmed.confirmation_count, 2);
  assert.ok(confirmed.last_confirmed_at);

  // Trois abus distincts masquent le prix ; le précédent valide réapparaît.
  for (const n of [5, 6, 7]) {
    const a = await worker.fetch(post(`/v1/fuel-prices/${latest.id}/abuse`, { deviceToken: token(n) }), e);
    assert.equal(a.status, 200);
    if (n === 7) assert.equal((await a.json()).fuelPrice.status, "hidden");
  }
  const afterAbuse = await worker.fetch(get("/v1/fuel-prices?lat=45.5&lon=-73.57&radius_m=5000"), e);
  const visible = (await afterAbuse.json()).prices;
  assert.equal(visible.find((p) => p.fuel_type === "regular").id, first.id);
  const confirmHidden = await worker.fetch(post(`/v1/fuel-prices/${latest.id}/confirm`, { deviceToken: token(8) }), e);
  assert.equal(confirmHidden.status, 404);
  // Le créateur du prix masqué ne peut pas le republier tel quel.
  const republish = await worker.fetch(post("/v1/fuel-prices", {
    deviceToken: token(2), placeKey: "node/123456", name: "Station du Coin",
    lat: 45.5012, lon: -73.5679, fuelType: "regular", price: 1.629, currency: "CAD", unit: "l"
  }), e);
  assert.equal(republish.status, 409);
});

test("prix carburant : validation prix/devise/unité/type", async () => {
  const e = env();
  const base = {
    deviceToken: token(1), placeKey: "node/42", name: "Station",
    lat: 45.5, lon: -73.5, fuelType: "regular", price: 1.659, currency: "CAD", unit: "l"
  };
  for (const bad of [
    { ...base, price: 0 },
    { ...base, price: -1 },
    { ...base, price: 999 }, // irréaliste en CAD/litre
    { ...base, currency: "CA" },
    { ...base, currency: "ZZZ" }, // pas une devise ISO
    { ...base, unit: "ml" },
    { ...base, fuelType: "super" },
    { ...base, fuelType: "electric", unit: "l" }, // électricité = kWh
    { ...base, fuelType: "regular", unit: "kWh" },
    { ...base, placeKey: "https://example.com/x" },
    { ...base, name: "Station https://example.com" },
    { ...base, name: "   " },
    { ...base, description: "x".repeat(81) }
  ]) {
    const r = await worker.fetch(post("/v1/fuel-prices", bad), e);
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  // Devise à grands montants et recharge électrique : acceptés.
  const jpy = await worker.fetch(post("/v1/fuel-prices", {
    ...base, placeKey: "node/43", price: 175, currency: "JPY"
  }), e);
  assert.equal(jpy.status, 201);
  const ev = await worker.fetch(post("/v1/fuel-prices", {
    ...base, placeKey: "node/44", fuelType: "electric", price: 0.35, unit: "kwh"
  }), e);
  assert.equal(ev.status, 201);
  assert.equal((await ev.json()).fuelPrice.unit, "kWh");
  const noCoords = await worker.fetch(get("/v1/fuel-prices"), e);
  assert.equal(noCoords.status, 400);
});

test("nettoyage : sessions live et prix expirés supprimés/effacés", async () => {
  const e = env();
  const created = await worker.fetch(post("/v1/live-share", {
    deviceToken: token(1), ownerToken: owner, lat: 45.5, lon: -73.5, durationMinutes: 15
  }), e);
  const session = (await created.json()).session;
  const fuel = await worker.fetch(post("/v1/fuel-prices", {
    deviceToken: token(1), placeKey: "node/77", name: "Station",
    lat: 45.5, lon: -73.5, fuelType: "premium", price: 1.899, currency: "CAD", unit: "l"
  }), e);
  const price = (await fuel.json()).fuelPrice;
  const confirm = await worker.fetch(post(`/v1/fuel-prices/${price.id}/confirm`, { deviceToken: token(2) }), e);
  assert.equal(confirm.status, 200);

  const now = Date.now();
  // Session expirée depuis 8 jours, prix expiré : tout doit disparaître.
  e.DB.db.prepare("UPDATE live_share_sessions SET expires_at = ? WHERE id = ?")
    .run(now - 8 * 86400000, session.id);
  e.DB.db.prepare("UPDATE fuel_prices SET expires_at = ? WHERE id = ?").run(now - 1000, price.id);
  const listExpired = await worker.fetch(get("/v1/fuel-prices?lat=45.5&lon=-73.5&radius_m=5000"), e);
  assert.equal((await listExpired.json()).prices.length, 0);
  await cleanup(e, now);
  assert.equal(e.DB.db.prepare("SELECT COUNT(*) AS n FROM live_share_sessions").get().n, 0);
  assert.equal(e.DB.db.prepare("SELECT COUNT(*) AS n FROM fuel_prices").get().n, 0);
  assert.equal(e.DB.db.prepare("SELECT COUNT(*) AS n FROM fuel_price_confirmations").get().n, 0);

  // Session expirée récemment : position effacée, trace 410 conservée 7 jours.
  const created2 = await worker.fetch(post("/v1/live-share", {
    deviceToken: token(1), ownerToken: owner, lat: 45.5, lon: -73.5, durationMinutes: 15
  }), e);
  const session2 = (await created2.json()).session;
  e.DB.db.prepare("UPDATE live_share_sessions SET expires_at = ? WHERE id = ?")
    .run(now - 3600000, session2.id);
  await cleanup(e, now);
  const row = e.DB.db.prepare("SELECT * FROM live_share_sessions WHERE id = ?").get(session2.id);
  assert.equal(row.status, "expired");
  assert.equal(row.lat, null);
});
