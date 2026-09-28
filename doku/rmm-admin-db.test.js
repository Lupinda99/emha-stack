// RMM-Verwaltung (rmm-admin-routes.js summary) gegen eine Wegwerf-Datenbank: jede Abfrage läuft
// gegen das echte Schema, global und je Kunde. Läuft nur mit TEST_DB=1.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("rmm-admin-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const admin = require("./rmm-admin-routes");
  let db;
  const q = (sql, params) => db.pool.query(sql, params);

  before(async () => { db = await freshDb(); });
  after(async () => { if (db) await db.drop(); });

  test("Zähler global und je Kunde, Stufe aus Global + Kunde", async () => {
    const a = (await q(`INSERT INTO customers (name) VALUES ('Admin A') RETURNING id`)).rows[0].id;
    const b = (await q(`INSERT INTO customers (name) VALUES ('Admin B') RETURNING id`)).rows[0].id;
    await q(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, '{"remoteLevel":"full"}')`, [a]);
    await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, enabled, created_by)
             VALUES (NULL, 'global', 'offline', '{}', 'warning', 1, true, 't'), ($1, 'eigen', 'offline', '{}', 'warning', 1, true, 't'),
                    ($2, 'fremd', 'offline', '{}', 'warning', 1, false, 't')`, [a, b]);
    await q(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled, updated_by) VALUES ('patch_rollout', 'customer', $1, false, 't')`, [b]);
    const loc = (await q(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Lager') RETURNING id`, [a])).rows[0].id;
    await q(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled, updated_by) VALUES ('agent_commands', 'location', $1, false, 't')`, [loc]);
    // Kunde im Papierkorb zählt nicht.
    const gone = (await q(`INSERT INTO customers (name, deleted_at) VALUES ('Weg', now()) RETURNING id`)).rows[0].id;
    await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, enabled, created_by)
             VALUES ($1, 'weg', 'offline', '{}', 'warning', 1, true, 't')`, [gone]);

    const g = await admin.summary(db.pool, null);
    assert.equal(g.policy.level, "standard");
    assert.equal(g.policy.customers, 1);
    assert.equal(g.checks.global, 1);
    assert.equal(g.checks.customers, 1);            // der deaktivierte zählt nicht
    assert.equal(g.stops.length, 2);
    assert.ok(g.stops.some((x) => x.flag === "patch_rollout" && x.customerName === "Admin B"));
    assert.equal(g.profiles, null);

    const s = await admin.summary(db.pool, a);
    assert.equal(s.policy.level, "full");
    assert.equal(s.policy.customerOverrides, 1);
    assert.equal(s.checks.own, 1);
    // Die Bremse von B betrifft A nicht, der Notaus an As Standort schon.
    assert.deepEqual(s.stops.map((x) => [x.flag, x.scope, x.where]), [["agent_commands", "location", "Lager"]]);
    assert.deepEqual(s.profiles, { active: 0, total: 0 });
    assert.equal(s.bedenkzeit, false);
  });
}
