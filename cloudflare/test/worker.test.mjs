import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.js";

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
  assert.equal((await health.clone().json()).version, 5);
});
