// Offboarding-Automatik für Jobs (S1-Audit S6/N14, Migration 050) gegen eine Wegwerf-Datenbank:
// Jobs mit Zeitplan deaktivierter Besitzer gehen aus, alles andere bleibt. Läuft nur mit TEST_DB=1.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");
const guard = require("./lib/job-owner-guard");

test("inactiveKeys: Anmeldename und Mail deaktivierter Konten, nie ein Schlüssel eines aktiven", () => {
  const keys = guard.inactiveKeys([
    { username: "alice", email: "Alice@Example.test", active: false },
    { username: "bob", email: "bob@example.test", active: true },
    { username: "bob.alt", email: "bob@example.test", active: false }, // Mail an ein aktives Konto weitergegeben
    null,
  ]);
  assert.deepEqual([...keys.keys()].sort(), ["alice", "alice@example.test", "bob.alt"]);
});

if (!enabled) {
  test("job-owner-guard-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  let db;
  const audits = [];
  const logAudit = async (dbc, e) => { audits.push(e); };
  before(async () => { db = await freshDb(); });
  after(async () => { await db.drop(); });
  const q = (sql, params) => db.pool.query(sql, params);

  test("S6: Jobs mit Zeitplan deaktivierter Besitzer gehen aus — mit Grund und Protokoll", async () => {
    const c = (await q(`INSERT INTO customers (name) VALUES ('Offboarding-Auto GmbH') RETURNING id`)).rows[0].id;
    const job = async (name, cols) => (await q(
      `INSERT INTO rmm_jobs (customer_id, name, steps, target, schedule, created_by, owner, enabled) VALUES ($1, $2, '[]', '{}', $3, $4, $5, $6) RETURNING id`,
      [c, name, JSON.stringify(cols.schedule || { kind: "daily", time: "02:00" }), cols.createdBy || "", cols.owner || "", cols.enabled !== false])).rows[0].id;
    const byAlice = await job("Nachtwartung", { createdBy: "alice" });
    const byMail = await job("Backup-Prüfung", { createdBy: "ALICE@example.test" });
    const handedOver = await job("Übergeben", { createdBy: "alice", owner: "bob" });
    const toAlice = await job("An Alice übergeben", { createdBy: "bob", owner: "alice" });
    const manual = await job("Von Hand", { createdBy: "alice", schedule: { kind: "manual" } });
    const unknown = await job("Import", { createdBy: "Altsystem" });
    const directory = [
      { uid: "1", username: "alice", email: "alice@example.test", name: "Alice Ausscheid", active: false },
      { uid: "2", username: "bob", email: "bob@example.test", name: "Bob", active: true },
    ];

    assert.deepEqual((await guard.pauseJobsOfInactiveOwners(db.pool, null, { logAudit })).paused, [], "Verzeichnis unbekannt: nichts");
    const out = await guard.pauseJobsOfInactiveOwners(db.pool, directory, { logAudit });
    assert.deepEqual(out.paused.map((j) => j.id).sort((a, b) => a - b), [byAlice, byMail, toAlice].sort((a, b) => a - b));
    const rows = new Map((await q(`SELECT id, enabled, paused_reason, updated_by FROM rmm_jobs WHERE customer_id = $1`, [c])).rows.map((r) => [r.id, r]));
    assert.equal(rows.get(byAlice).enabled, false);
    assert.match(rows.get(byAlice).paused_reason, /Besitzer alice ist deaktiviert/);
    assert.equal(rows.get(byAlice).updated_by, guard.ACTOR);
    for (const id of [handedOver, manual, unknown]) assert.equal(rows.get(id).enabled, true, `Job ${id} bleibt an`);
    assert.equal(audits.filter((a) => a.action === "job-paused").length, 3);
    assert.match(audits[0].detail, /Alice Ausscheid ist in Authentik deaktiviert/);

    // Idempotent: ein zweiter Lauf findet nichts mehr.
    assert.equal((await guard.pauseJobsOfInactiveOwners(db.pool, directory, { logAudit })).paused.length, 0);
  });
}
