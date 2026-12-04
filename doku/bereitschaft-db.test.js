// Migration 202612041200_rmm_bereitschaft und die Eskalationskette im echten Takt
// (lib/alert-notifier.js run → lib/escalation.js) gegen Postgres. Läuft nur mit TEST_DB=1 (test-db.js).
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("bereitschaft-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "d".repeat(64);
  const notifier = require("./lib/alert-notifier");
  let db, cust, ruleId, planId, alertId;
  const q = (sql, p) => db.pool.query(sql, p);
  const mails = [];
  const audits = [];
  const deps = (now) => ({
    openSecret: () => ({}), baseUrl: "", now,
    stackMail: { sendMail: async (m) => { mails.push(m); return { ok: true }; }, notify: async () => ({ ok: true, sent: 1 }) },
    logAudit: async (_db, a) => { audits.push(a); },
    haltState: async () => ({ all: false, scripts: false }),
  });

  before(async () => {
    db = await freshDb();
    cust = (await q(`INSERT INTO customers (name) VALUES ('Muster GmbH') RETURNING id`)).rows[0].id;
    // Regel mit eigener Zustellung an eine Gruppe; die Kette kommt dazu.
    ruleId = (await q(
      `INSERT INTO rmm_notification_rules (name, channel, recipients, min_severity, created_at)
       VALUES ('Kritisch', 'email', 'team@firma.test', 'error', now() - interval '1 day') RETURNING id`)).rows[0].id;
    planId = (await q(`INSERT INTO rmm_oncall_plans (name) VALUES ('Technik') RETURNING id`)).rows[0].id;
    // Rund um die Uhr, jeden Tag: 00:00–00:00 = 24 Stunden.
    await q(`INSERT INTO rmm_oncall_shifts (plan_id, person_name, email, weekdays, start_minute, end_minute)
             VALUES ($1, 'Anna', 'anna@firma.test', '{1,2,3,4,5,6,7}', 0, 0)`, [planId]);
    await q(`INSERT INTO rmm_notification_stages (rule_id, stage_no, delay_minutes, channel, target, plan_id) VALUES ($1, 1, 0, 'email', 'oncall', $2)`, [ruleId, planId]);
    await q(`INSERT INTO rmm_notification_stages (rule_id, stage_no, delay_minutes, channel, target, recipients) VALUES ($1, 2, 15, 'email', 'fixed', 'chef@firma.test')`, [ruleId]);
    alertId = (await q(
      `INSERT INTO rmm_alerts (customer_id, device_name, title, severity, status, opened_at)
       VALUES ($1, 'SRV-01', 'Festplatte voll', 'critical', 'open', now()) RETURNING id`, [cust])).rows[0].id;
  });
  after(async () => { if (db) await db.drop(); });

  test("Migration: Prüfungen der Stufen, Plan in Benutzung nicht löschbar, Auslösung eindeutig", async () => {
    await assert.rejects(q(`INSERT INTO rmm_notification_stages (rule_id, stage_no, delay_minutes, channel, target, recipients) VALUES ($1, 3, 0, 'email', 'fixed', 'x@y.de')`, [ruleId]), /check/i);
    await assert.rejects(q(`INSERT INTO rmm_notification_stages (rule_id, stage_no, delay_minutes, channel, target, recipients) VALUES ($1, 6, 5, 'email', 'fixed', 'x@y.de')`, [ruleId]), /check/i);
    await assert.rejects(q(`INSERT INTO rmm_notification_stages (rule_id, stage_no, delay_minutes, channel, target) VALUES ($1, 3, 5, 'email', 'oncall')`, [ruleId]), /check/i);
    await assert.rejects(q(`DELETE FROM rmm_oncall_plans WHERE id = $1`, [planId]), /foreign key/i);
    await assert.rejects(q(`INSERT INTO rmm_oncall_shifts (plan_id, person_name, weekdays, start_minute, end_minute) VALUES ($1, 'x', '{8}', 0, 60)`, [planId]), /check/i);
    await assert.rejects(q(`INSERT INTO rmm_oncall_plans (name) VALUES ('TECHNIK')`), /unique|duplicate/i);
  });

  test("Takt: Stufe 1 an den Dienst, kein Doppel nach „Neustart“, Bestätigen stoppt Stufe 2", async () => {
    const t0 = new Date();
    await notifier.run(db.pool, deps(t0));
    await notifier.run(db.pool, deps(new Date(t0.getTime() + 60000)));
    const stage1 = mails.filter((m) => /Eskalation Stufe 1/.test(m.subject));
    assert.equal(stage1.length, 1);
    assert.deepEqual(stage1[0].to, ["anna@firma.test"]);
    const fires = (await q(`SELECT stage_no, kind, status FROM rmm_escalation_fires WHERE alert_id = $1`, [alertId])).rows;
    assert.deepEqual(fires, [{ stage_no: 1, kind: "stage", status: "sent" }]);
    const log = (await q(`SELECT kind FROM rmm_notification_log WHERE alert_id = $1 ORDER BY id`, [alertId])).rows.map((r) => r.kind);
    assert.deepEqual(log, ["opened", "stage"], "eigene Zustellung der Regel unverändert, Stufe zusätzlich");
    assert.ok(audits.some((a) => a.action === "alert-escalation-stage" && a.detail.includes(`(Alarm #${alertId})`)));
    await q(`UPDATE rmm_alerts SET status = 'acknowledged' WHERE id = $1`, [alertId]);
    await notifier.run(db.pool, deps(new Date(t0.getTime() + 30 * 60000)));
    assert.equal(mails.filter((m) => /Eskalation Stufe 2/.test(m.subject)).length, 0);
  });

  test("Auflösen: Entwarnung an die zugestellte Stufe genau einmal", async () => {
    await q(`UPDATE rmm_alerts SET status = 'resolved', resolved_at = now() WHERE id = $1`, [alertId]);
    const before = mails.length;
    await notifier.run(db.pool, deps(new Date(Date.now() + 31 * 60000)));
    await notifier.run(db.pool, deps(new Date(Date.now() + 32 * 60000)));
    const resolved = mails.slice(before).filter((m) => /^\[Behoben\]/.test(m.subject));
    assert.deepEqual(resolved.map((m) => m.to).sort(), [["anna@firma.test"], ["team@firma.test"]]);
  });
}
