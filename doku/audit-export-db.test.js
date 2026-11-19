// Zentrales Protokoll (P12) gegen eine Wegwerf-Datenbank: die echte Abfrage der Export-Quelle
// (lib/audit-source.js) — Kunde zentral über customers.central_id, Wartezeit über now(), Cursor.
//
// Läuft nur mit TEST_DB=1 und erreichbarem Postgres (siehe test-db.js); sonst übersprungen.
// WICHTIG für die CI: scripts/ci.sh mountet diese Datei mit eigener Zeile und führt sie in der
// Liste der Testdateien.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Zentrales Protokoll, Export-Abfrage (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const { auditSources } = require("./lib/audit-source");
  const L = require("@emha/stack-core/audit-export");
  let db;

  before(async () => {
    db = await freshDb();
    const c = await db.pool.query(`INSERT INTO customers (name, central_id) VALUES ('Musterbau GmbH', 'kunde-zentral-1') RETURNING id`);
    const ins = `INSERT INTO audit_log (customer_id, entity_type, entity_name, action, detail, actor, source_ip, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`;
    await db.pool.query(ins, [c.rows[0].id, "device", "Drucker", "update", "IP 10.0.0.5", "a.schmidt@example.test", "198.51.100.23", new Date(Date.now() - 3600 * 1000)]);
    await db.pool.query(ins, [null, "credential", "Router", "secret-revealed", "", "b.keller@example.test", "", new Date(Date.now() - 1800 * 1000)]);
    await db.pool.query(ins, [c.rows[0].id, "device", "Neu", "create", "", "a.schmidt@example.test", "", new Date()]);
  });
  after(async () => {
    await db.drop();
  });

  test("echte Abfrage: abgeschlossene Zeilen, Kunde zentral, junge Zeile wartet", async () => {
    const handler = L.createExportHandler({ app: "doku", sources: auditSources(() => db.pool) });
    const out = {};
    const res = { status(s) { out.status = s; return this; }, set() { return this; }, json(b) { out.body = b; return this; }, end() { return this; } };
    await handler({ query: {}, get: (h) => (h === "X-Stack-Caller" ? "settings" : "") }, res, (err) => { throw err; });
    assert.deepEqual(out.body.entries.map((e) => e.detail.name), ["Drucker", "Router"]);
    assert.equal(out.body.entries[0].customerCentralId, "kunde-zentral-1");
    assert.equal(out.body.entries[0].detail.text, "IP 10.0.0.0/24");
    assert.equal(out.body.entries[0].detail.ip, "198.51.100.0/24");
    assert.equal(out.body.entries[1].customerCentralId, null);
    const router = await db.pool.query(`SELECT id FROM audit_log WHERE entity_name = 'Router'`);
    assert.deepEqual(L.decodeCursor(out.body.cursor), { audit_log: router.rows[0].id });
  });
}
