// Migration 074 (SMS-Kanal, Kundengruppen-Spiegel) und der Takt mit SMS-Regeln gegen echtes Postgres.
// Läuft nur mit TEST_DB=1 (test-db.js).
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("sms-kundengruppen-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "d".repeat(64);
  const notifier = require("./lib/alert-notifier");
  let db, cust, ruleId, alertId;
  const q = (sql, p) => db.pool.query(sql, p);

  before(async () => {
    db = await freshDb();
    cust = (await q(`INSERT INTO customers (name) VALUES ('Muster GmbH') RETURNING id`)).rows[0].id;
    ruleId = (await q(
      `INSERT INTO rmm_notification_rules (name, channel, recipients, min_severity, repeat_minutes, created_at)
       VALUES ('SMS-Bereitschaft', 'sms', '+491701234567', 'error', 15, now() - interval '1 day') RETURNING id`)).rows[0].id;
    alertId = (await q(
      `INSERT INTO rmm_alerts (customer_id, device_name, title, severity, status, opened_at)
       VALUES ($1, 'SRV-01', 'Festplatte voll', 'critical', 'open', now()) RETURNING id`, [cust])).rows[0].id;
  });
  after(async () => { if (db) await db.drop(); });

  test("074: CHECK kennt sms, lehnt Unbekanntes ab; Protokoll hat skipped (Vorgabe false)", async () => {
    await assert.rejects(q(`INSERT INTO rmm_notification_rules (name, channel, recipients) VALUES ('x', 'fax', '1')`), /check/i);
    const row = (await q(`INSERT INTO rmm_notification_log (rule_id, kind, ok, detail) VALUES ($1, 'test', true, '') RETURNING skipped`, [ruleId])).rows[0];
    assert.equal(row.skipped, false);
    const tables = (await q(`SELECT table_name FROM information_schema.tables WHERE table_name IN ('customer_groups', 'customer_group_members', 'customer_groups_sync')`)).rows;
    assert.equal(tables.length, 3);
    assert.equal((await q(`SELECT version FROM customer_groups_sync WHERE id = 1`)).rows[0].version, 0);
  });

  test("Takt ohne Gateway: SMS wird als übersprungen protokolliert, einmal, kein Fehlversuch", async () => {
    const env = process.env.SMS_GATEWAY_URL;
    delete process.env.SMS_GATEWAY_URL;
    try {
      const deps = { openSecret: () => ({}), stackMail: null, baseUrl: "" };
      const r1 = await notifier.run(db.pool, deps);
      assert.equal(r1.sent, 0);
      await notifier.run(db.pool, deps); // zweiter Takt: nichts Neues
      const rows = (await q(`SELECT kind, ok, skipped, detail FROM rmm_notification_log WHERE alert_id = $1`, [alertId])).rows;
      assert.equal(rows.length, 1);
      assert.deepEqual([rows[0].kind, rows[0].ok, rows[0].skipped], ["opened", false, true]);
      assert.match(rows[0].detail, /nicht eingerichtet/);
    } finally {
      if (env !== undefined) process.env.SMS_GATEWAY_URL = env;
    }
  });

  test("Tagesdeckel: ist er erreicht, geht die SMS nicht raus, der Grund steht im Protokoll", async () => {
    const aid = (await q(
      `INSERT INTO rmm_alerts (customer_id, device_name, title, severity, status, opened_at)
       VALUES ($1, 'SRV-02', 'Dienst gestoppt', 'critical', 'open', now()) RETURNING id`, [cust])).rows[0].id;
    for (let i = 0; i < 2; i++) await q(`INSERT INTO rmm_notification_log (rule_id, kind, ok, detail) VALUES ($1, 'test', true, 'x')`, [ruleId]);
    const old = { url: process.env.SMS_GATEWAY_URL, cap: process.env.SMS_DAILY_CAP };
    process.env.SMS_GATEWAY_URL = "https://gateway.example.test/sms";
    process.env.SMS_DAILY_CAP = "2";
    try {
      await notifier.run(db.pool, { openSecret: () => ({}), stackMail: null, baseUrl: "" });
      const row = (await q(`SELECT ok, skipped, detail FROM rmm_notification_log WHERE alert_id = $1`, [aid])).rows[0];
      assert.deepEqual([row.ok, row.skipped], [false, true]);
      assert.match(row.detail, /Tagesdeckel erreicht \(2 /);
    } finally {
      if (old.url === undefined) delete process.env.SMS_GATEWAY_URL; else process.env.SMS_GATEWAY_URL = old.url;
      if (old.cap === undefined) delete process.env.SMS_DAILY_CAP; else process.env.SMS_DAILY_CAP = old.cap;
    }
  });
}
