// Kunden-Starter (Plan docs/superpowers/plans/2026-11-20-kunden-starter.md, Welle 1): Migration und
// Entwurfs-API gegen eine Wegwerf-Datenbank. Ohne TEST_DB=1 übersprungen (siehe test-db.js).
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Kunden-Starter DB (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  let db;
  before(async () => { db = await freshDb(); });
  after(async () => { if (db) await db.drop(); });

  test("migration adds location address columns and starter_drafts", async () => {
    const c = await db.pool.query(`INSERT INTO customers (name) VALUES ('Starter Migration GmbH') RETURNING id`);
    const loc = await db.pool.query(
      `INSERT INTO locations (customer_id, name, street, zip, city, access_notes, workplaces)
       VALUES ($1, 'Zentrale', 'Hauptstr. 1', '89077', 'Ulm', 'Schlüssel beim Empfang', 12)
       RETURNING street, zip, city, access_notes, workplaces`,
      [c.rows[0].id]
    );
    assert.deepEqual(loc.rows[0], { street: "Hauptstr. 1", zip: "89077", city: "Ulm", access_notes: "Schlüssel beim Empfang", workplaces: 12 });

    const d = await db.pool.query(`INSERT INTO starter_drafts (created_by, title) VALUES ('tester', 'Test') RETURNING status, version, payload`);
    assert.equal(d.rows[0].status, "entwurf");
    assert.equal(d.rows[0].version, 1);
    assert.deepEqual(d.rows[0].payload, {});

    await assert.rejects(
      db.pool.query(`INSERT INTO starter_drafts (created_by, status) VALUES ('tester', 'foo')`),
      /check constraint/i
    );
  });
}
