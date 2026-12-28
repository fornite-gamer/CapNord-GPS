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
  for (let i = 0; i < 6; i++) {
    const r = await worker.fetch(post("/v1/reports", {
      type: "hazard", lat: 45 + i, lon: -73, description: "", deviceToken: token(9)
    }), e);
    assert.equal(r.status, 201);
  }
  const limited = await worker.fetch(post("/v1/reports", {
    type: "hazard", lat: 52, lon: -73, description: "", deviceToken: token(9)
  }), e);
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error, "rate_limit_exceeded");
});

test("trois votes plus là retirent une alerte", async () => {
  const e = env();
  const created = await worker.fetch(post("/v1/reports", {
    type: "police", lat: 45.5, lon: -73.5, description: "", deviceToken: token(1)
  }), e);
  const report = (await created.json()).report;
  let last;
  for (const n of [2, 3, 4]) {
    last = await worker.fetch(post(`/v1/reports/${report.id}/vote`, {
      vote: "gone", deviceToken: token(n)
    }), e);
    assert.equal(last.status, 200);
  }
  assert.equal((await last.json()).report.status, "gone");
});
