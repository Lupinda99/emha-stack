// Demo-Kunden (Marke rmm_demo im Prüfprotokoll, lib/demo-customers.js) lösen nichts nach außen aus:
// kein Offline-Alarm im Check-Lauf, keine Alarm-Benachrichtigung, keine Fristen-Mail. Ein echter
// Kunde daneben schon. Läuft nur mit TEST_DB=1 (test-db.js).
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("demo-customers-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "d".repeat(64);
  const demoCustomers = require("./lib/demo-customers");
  const rmmMonitor = require("./rmm-monitor");
  const notifier = require("./lib/alert-notifier");
  const reminder = require("./lib/deadline-reminder");
  let db, demo, real;

  before(async () => {
    db = await freshDb();
    const q = (sql, p) => db.pool.query(sql, p);
    demo = (await q(`INSERT INTO customers (name) VALUES ('Demo AG') RETURNING id`)).rows[0].id;
    real = (await q(`INSERT INTO customers (name) VALUES ('Echt GmbH') RETURNING id`)).rows[0].id;
    await q(`INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
             VALUES ($1, 'Demo AG', 'rmm_demo', 'RMM-Demo', 'created', '', 'seed-demo')`, [demo]);
    for (const [cid, name] of [[demo, "DEMO-PC"], [real, "ECHT-PC"]]) {
      const gd = (await q(`INSERT INTO general_devices (customer_id, name, os) VALUES ($1, $2, 'Windows 11 Pro') RETURNING id`, [cid, name])).rows[0].id;
      await q(`INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, last_seen_at, last_heartbeat_at, service_mode, os)
               VALUES ($1, $2, $3, md5($3), now() - interval '3 hours', now() - interval '3 hours', true, 'Windows 11 Pro')`, [cid, gd, name]);
    }
    demoCustomers.reset();
  });
  after(async () => {
    demoCustomers.reset();
    if (db) await db.drop();
  });

  test("among() erkennt genau die Kunden mit Marke — auch eine erst später gesetzte", async () => {
    assert.deepEqual([...(await demoCustomers.among(db.pool, [demo, real, 999999]))], [demo]);
    // Ein anderer Prozess (Seed per docker exec) markiert einen weiteren Kunden: sofort sichtbar,
    // kein zwischengespeichertes „nein".
    const late = (await db.pool.query(`INSERT INTO customers (name) VALUES ('Spät-Demo') RETURNING id`)).rows[0].id;
    assert.equal((await demoCustomers.among(db.pool, [late])).size, 0);
    await db.pool.query(`INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
                         VALUES ($1, 'Spät-Demo', 'rmm_demo', 'RMM-Demo', 'created', '', 'seed-demo')`, [late]);
    assert.deepEqual([...(await demoCustomers.among(db.pool, [late, real]))], [late]);
    // Die Abfrage läuft über den Kunden-Index, nicht als Vollscan.
    await db.pool.query("SET enable_seqscan = off");
    const plan = (await db.pool.query(`EXPLAIN SELECT DISTINCT customer_id FROM audit_log
      WHERE customer_id = ANY($1::int[]) AND actor = 'seed-demo' AND entity_type = 'rmm_demo'`, [[late]])).rows.map((r) => r["QUERY PLAN"]).join(" | ");
    await db.pool.query("RESET enable_seqscan");
    assert.match(plan, /idx_audit_customer/);
  });

  test("der Check-Lauf öffnet für Demo-Agenten keinen Offline-Alarm, für echte schon", async () => {
    // Prozess läuft seit einer Stunde und hat zuletzt vor 3 h etwas gehört (kein Wiederanlauf-Schutz).
    rmmMonitor.resetIntake(new Date(Date.now() - 4 * 3600000), new Date(Date.now() - 3 * 3600000));
    await rmmMonitor.runChecks(db.pool, { logAudit: async () => {} });
    const rows = (await db.pool.query(`SELECT customer_id FROM rmm_alerts WHERE status = 'open'`)).rows.map((r) => r.customer_id);
    assert.ok(rows.includes(real), "echter Kunde bekommt seinen Offline-Alarm");
    assert.ok(!rows.includes(demo), "Demo-Kunde bekommt keinen");
  });

  test("Alarm-Benachrichtigungen übergehen Demo-Kunden", async () => {
    await db.pool.query(`INSERT INTO rmm_notification_rules (name, channel, recipients, min_severity, created_at)
                         VALUES ('Alle', 'email', 'tool-doku', 'info', now() - interval '1 day')`);
    await db.pool.query(`INSERT INTO rmm_alerts (customer_id, device_name, title, severity) VALUES ($1, 'DEMO-PC', 'Demo-Alarm', 'error')`, [demo]);
    const sent = [];
    const stackMail = { notify: async (m) => { sent.push(m.subject); return { ok: true }; } };
    await notifier.run(db.pool, { openSecret: () => ({}), stackMail, baseUrl: "" });
    assert.ok(sent.length > 0, "echter Alarm wird gemeldet");
    assert.ok(sent.every((s) => !s.includes("Demo AG")), `Demo gemeldet: ${sent.join(" | ")}`);
  });

  test("Fristen-Erinnerung übergeht Demo-Kunden", async () => {
    process.env.SETTINGS_INTERNAL_SECRET = "x";
    const date = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
    const item = (cid, id) => ({ kind: "license", id, fieldKey: "ablaufdatum", customerId: cid, customer: cid === demo ? "Demo AG" : "Echt GmbH", title: "Lizenz", field: "Ablauf", date });
    const mails = [];
    const job = reminder.createReminderJob({
      pool: db.pool, collectDeps: { collect: async () => [item(demo, 1), item(real, 2)] },
      notify: async (p) => { mails.push(p.text); return { ok: true }; }, baseUrl: "", brandName: "",
    });
    await job.runOnce({ force: true });
    delete process.env.SETTINGS_INTERNAL_SECRET;
    assert.equal(mails.length, 1);
    assert.match(mails[0], /Echt GmbH/);
    assert.doesNotMatch(mails[0], /Demo AG/);
    const logged = (await db.pool.query(`SELECT record_id FROM doku_reminder_log`)).rows.map((r) => r.record_id);
    assert.ok(logged.length > 0 && logged.every((id) => id === 2), `protokolliert: ${logged.join(",")}`);
  });
}
