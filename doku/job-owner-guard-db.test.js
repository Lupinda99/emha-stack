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

  test("Audit C3: Automatik-Regeln deaktivierter Verantwortlicher gehen aus; wer sie zuletzt geändert hat, zählt", async () => {
    const c = (await q(`INSERT INTO customers (name) VALUES ('Offboarding-Regeln GmbH') RETURNING id`)).rows[0].id;
    const rule = async (name, createdBy, updatedBy = "") => (await q(
      `INSERT INTO rmm_automation_rules (customer_id, name, enabled, trigger, actions, created_by, updated_by)
       VALUES ($1, $2, true, '{"event":"alarm.raised"}', '[{"key":"k","kind":"webhook","params":{}}]', $3, $4) RETURNING id`,
      [c, name, createdBy, updatedBy])).rows[0].id;
    const byCarol = await rule("Webhook Carol", "carol@example.test");
    const takenOver = await rule("Von Dave übernommen", "carol", "dave");
    const byDave = await rule("Daves Regel", "dave");
    const directory = [
      { uid: "3", username: "carol", email: "carol@example.test", name: "Carol", active: false },
      { uid: "4", username: "dave", email: "dave@example.test", name: "Dave", active: true },
    ];
    audits.length = 0;
    const out = await guard.pauseJobsOfInactiveOwners(db.pool, directory, { logAudit });
    assert.deepEqual(out.pausedRules.map((r) => r.id), [byCarol]);
    const rows = new Map((await q(`SELECT id, enabled, updated_by FROM rmm_automation_rules WHERE customer_id = $1`, [c])).rows.map((r) => [r.id, r]));
    assert.equal(rows.get(byCarol).enabled, false);
    assert.equal(rows.get(byCarol).updated_by, guard.ACTOR);
    assert.equal(rows.get(takenOver).enabled, true);
    assert.equal(rows.get(byDave).enabled, true);
    assert.ok(audits.some((a) => a.entityType === "rmm_automation_rules" && a.action === "automation-rule-disabled"));
    // Ein aktiver Techniker schaltet sie wieder ein (updated_by = er) → sie bleibt an.
    await q(`UPDATE rmm_automation_rules SET enabled = true, updated_by = 'dave' WHERE id = $1`, [byCarol]);
    assert.equal((await guard.pauseJobsOfInactiveOwners(db.pool, directory, { logAudit })).pausedRules.length, 0);
  });

  test("Audit C3: Checks mit Behebung deaktivierter Verantwortlicher gehen aus; Checks ohne Behebung bleiben an", async () => {
    const c = (await q(`INSERT INTO customers (name) VALUES ('Offboarding-Checks GmbH') RETURNING id`)).rows[0].id;
    const rem = JSON.stringify({ type: "SERVICE_RESTART", params: { name: "Spooler" } });
    const check = async (name, createdBy, updatedBy, remediation) => (await q(
      `INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, enabled, created_by, updated_by, remediation)
       VALUES ($1, $2, 'cpu_percent', '{"greaterThan":90}', 'warning', 2, true, $3, $4, $5::jsonb) RETURNING id`,
      [c, name, createdBy, updatedBy, remediation])).rows[0].id;
    const withRem = await check("Dienst neu starten (Carol)", "carol@example.test", "", rem);
    const watchOnly = await check("Nur beobachten (Carol)", "carol", "", null);
    const takenOver = await check("Von Dave übernommen", "carol", "dave", rem);
    const directory = [
      { uid: "3", username: "carol", email: "carol@example.test", name: "Carol", active: false },
      { uid: "4", username: "dave", email: "dave@example.test", name: "Dave", active: true },
    ];
    audits.length = 0;
    const out = await guard.pauseJobsOfInactiveOwners(db.pool, directory, { logAudit });
    assert.deepEqual(out.pausedChecks.map((r) => r.id), [withRem]);
    const rows = new Map((await q(`SELECT id, enabled, updated_by FROM rmm_checks WHERE customer_id = $1`, [c])).rows.map((r) => [r.id, r]));
    assert.equal(rows.get(withRem).enabled, false);
    assert.equal(rows.get(withRem).updated_by, guard.ACTOR);
    assert.equal(rows.get(watchOnly).enabled, true, "ohne Behebung bleibt die Überwachung");
    assert.equal(rows.get(takenOver).enabled, true);
    assert.ok(audits.some((a) => a.entityType === "rmm_checks" && a.action === "check-disabled"));
    // Ein aktiver Techniker schaltet ihn wieder ein (updated_by = er) → er bleibt an.
    await q(`UPDATE rmm_checks SET enabled = true, updated_by = 'dave' WHERE id = $1`, [withRem]);
    assert.equal((await guard.pauseJobsOfInactiveOwners(db.pool, directory, { logAudit })).pausedChecks.length, 0);
  });
}
