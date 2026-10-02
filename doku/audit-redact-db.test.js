// Schwärzen im zentralen Protokoll (Paket H1, Punkt 3) gegen eine Wegwerf-Datenbank: Migration 068
// legt die Warteschlange an (mehrfach ausführbar), vormerken ist idempotent, ein Fehlversuch zählt,
// erst die Bestätigung von settings trägt aus — und die Kennung überlebt das Löschen des Kunden.
// Läuft nur mit TEST_DB=1 (ci.sh mountet die Datei und listet sie), sonst übersprungen.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb, applyMigration } = require("./test-db");

if (!enabled) {
  test("Schwärzen im zentralen Protokoll (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const R = require("./lib/audit-redact");
  const ID = "0f9a1c2d-3e4b-4a5c-8d9e-0a1b2c3d4e5f";
  const quiet = { warn() {} };
  let db;
  const q = (sql, params) => db.pool.query(sql, params);
  const queued = async () => (await q(`SELECT * FROM audit_redact_queue ORDER BY central_id`)).rows;

  let savedKey;
  before(async () => {
    db = await freshDb();
    savedKey = process.env.SERVICE_KEY_DOKU;
    const { privateKey } = require("node:crypto").generateKeyPairSync("ed25519");
    process.env.SERVICE_KEY_DOKU = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  });
  after(async () => {
    if (savedKey === undefined) delete process.env.SERVICE_KEY_DOKU; else process.env.SERVICE_KEY_DOKU = savedKey;
    if (db) await db.drop();
  });

  test("Migration 068 zweimal: Tabelle bleibt, nichts doppelt", async () => {
    await applyMigration(db.pool, "068");
    const cols = (await q(`SELECT column_name FROM information_schema.columns WHERE table_name = 'audit_redact_queue' ORDER BY column_name`)).rows.map((r) => r.column_name);
    assert.deepEqual(cols, ["attempts", "central_id", "last_error", "last_try_at", "queued_at"]);
  });

  test("vormerken ist idempotent und überlebt das endgültige Löschen des Kunden", async () => {
    const c = (await q(`INSERT INTO customers (name, central_id) VALUES ('Weg GmbH', $1) RETURNING id`, [ID])).rows[0].id;
    assert.equal(await R.queue(db.pool, ID), true);
    assert.equal(await R.queue(db.pool, ID), true);
    await q(`DELETE FROM customers WHERE id = $1`, [c]);
    const rows = await queued();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].central_id, ID);
    assert.equal(rows[0].attempts, 0);
  });

  test("settings antwortet nicht: bleibt vorgemerkt, Fehlversuch mit Grund", async () => {
    const r = await R.flush(db.pool, { fetchImpl: async () => new Response("", { status: 503 }), log: quiet });
    assert.deepEqual(r, { sent: 0, failed: 1, lastError: "http-503" });
    const [row] = await queued();
    assert.equal(row.attempts, 1);
    assert.equal(row.last_error, "http-503");
    assert.ok(row.last_try_at);
  });

  test("settings bestätigt: ausgetragen", async () => {
    const r = await R.flush(db.pool, { fetchImpl: async () => new Response(JSON.stringify({ redacted: 2, scope: "doku" }), { status: 200 }), log: quiet });
    assert.equal(r.sent, 1);
    assert.equal((await queued()).length, 0);
  });
}
