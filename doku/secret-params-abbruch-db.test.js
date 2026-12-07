// Nachzug Welle 4 (Auftrag B + D4): Trigger rmm_commands_clear_secret gegen eine Wegwerf-Datenbank.
// Jeder Endzustand leert secret_params sofort (auch beim INSERT), Zwischenzustände nicht. Dazu die
// Abbruchwege mit eigener Funktion (Patch-Bremse) und die Anweisungen der übrigen Abbruchwege in
// ihrer Form (Sperren, Sammel-Außerbetriebnahme, Enroll-Guard, Gerät entfernt). Nur mit TEST_DB=1.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("secret-params-abbruch-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  let db, customer, agent;
  const q = (sql, p) => db.pool.query(sql, p);
  before(async () => {
    db = await freshDb();
    customer = (await q(`INSERT INTO customers (name) VALUES ('Geheim-Test') RETURNING id`)).rows[0].id;
    agent = (await q(`INSERT INTO rmm_agents (customer_id, hostname, credential_hash) VALUES ($1, 'PC-1', 'x') RETURNING id`, [customer])).rows[0].id;
  });
  after(async () => { if (db) await db.drop(); });

  const cmd = async (status, type = "LOCALUSER_PASSWORD") => (await q(
    `INSERT INTO rmm_commands (customer_id, agent_id, type, status, expires_at, secret_params)
     VALUES ($1, $2, $3, $4, now() + interval '1 hour', 'verschluesselt') RETURNING id`, [customer, agent, type, status])).rows[0].id;
  const secretOf = async (id) => (await q(`SELECT secret_params FROM rmm_commands WHERE id = $1`, [id])).rows[0].secret_params;

  test("jeder Endzustand leert, Zwischenzustände behalten das Geheimnis", async () => {
    for (const to of ["success", "failed", "warning", "expired", "cancelled"]) {
      const id = await cmd("queued");
      await q(`UPDATE rmm_commands SET status = $2, finished_at = now() WHERE id = $1`, [id, to]);
      assert.equal(await secretOf(id), "", to);
    }
    for (const to of ["delivered", "running", "held"]) {
      const id = await cmd("queued");
      await q(`UPDATE rmm_commands SET status = $2 WHERE id = $1`, [id, to]);
      assert.equal(await secretOf(id), "verschluesselt", to);
    }
    assert.equal(await secretOf(await cmd("failed")), "", "INSERT im Endzustand");
  });

  test("Patch-Bremse leert die abgebrochenen Befehle", async () => {
    const id = await cmd("queued", "PATCH_INSTALL");
    const r = await require("./lib/patch-brake").cancelQueuedInstalls(db.pool, { customerId: customer });
    assert.ok(r.cancelled >= 1);
    assert.equal(await secretOf(id), "");
  });

  test("Sperren, Sammel-Außerbetriebnahme, Enroll-Guard, Gerät entfernt: Anweisungsform leert", async () => {
    const held = await cmd("held");
    const queued = await cmd("queued");
    const running = await cmd("running");
    await q(`UPDATE rmm_commands SET status = CASE WHEN status = 'running' THEN 'expired' ELSE 'cancelled' END, finished_at = now()
              WHERE agent_id = $1 AND status IN ('held', 'queued', 'delivered', 'running')`, [agent]);
    for (const id of [held, queued, running]) assert.equal(await secretOf(id), "", `Befehl ${id}`);
  });
}
