// Demo-Kunden (Marke rmm_demo im Prüfprotokoll, lib/demo-customers.js) lösen nichts nach außen aus:
// kein Offline-Alarm im Check-Lauf, keine Alarm-Benachrichtigung, keine Fristen-Mail. Ein echter
// Kunde daneben schon. Läuft nur mit TEST_DB=1 (test-db.js).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("demo-customers-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "d".repeat(64);
  const demoCustomers = require("./lib/demo-customers");
  const rmmMonitor = require("./rmm/rmm-monitor");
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
    require("@emha/stack-core/service-auth-testkit").install("doku");
    const date = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
    const item = (cid, id) => ({ kind: "license", id, fieldKey: "ablaufdatum", customerId: cid, customer: cid === demo ? "Demo AG" : "Echt GmbH", title: "Lizenz", field: "Ablauf", date });
    const mails = [];
    const job = reminder.createReminderJob({
      pool: db.pool, collectDeps: { collect: async () => [item(demo, 1), item(real, 2)] },
      notify: async (p) => { mails.push(p.text); return { ok: true }; }, baseUrl: "", brandName: "",
    });
    await job.runOnce({ force: true });
    require("@emha/stack-core/service-auth-testkit").uninstall("doku");
    assert.equal(mails.length, 1);
    assert.match(mails[0], /Echt GmbH/);
    assert.doesNotMatch(mails[0], /Demo AG/);
    const logged = (await db.pool.query(`SELECT record_id FROM doku_reminder_log`)).rows.map((r) => r.record_id);
    assert.ok(logged.length > 0 && logged.every((id) => id === 2), `protokolliert: ${logged.join(",")}`);
  });

  // Nachzug rp, Befund F4: der Nachzug Inventar-Tiefe gab dem ECHTEN Rechner DESKTOP-4DNMTAB (Agent 2.7.4, bei Musterbau
  // eingeschrieben) einen erfundenen Hardware-Block. Erfundene Daten nur noch an Demo-Agenten (MachineGuid aus demoGuid),
  // und die Bereinigung löscht Demo-Hardware an echten Agenten — idempotent, --dry-run nur lesend.
  test("Demo-Seed und echte Agenten im Demo-Kunden (Befund F4): nichts Erfundenes am echten Rechner, Bereinigung idempotent", async () => {
    const rmmSeed = require("./seed-demo-rmm");
    const seed = require("./seed-demo");
    const hw = require("./lib/hardware-inventory");
    const q = (sql, p) => db.pool.query(sql, p);
    const c = { name: "Musterbau GmbH" };
    const cid = (await q(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [c.name])).rows[0].id;
    await q(`INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
             VALUES ($1, $2, 'rmm_demo', 'RMM-Demo', 'created', '', 'seed-demo')`, [cid, c.name]);
    const agent = async (host, guid, version = "2.7.0") => {
      const gd = (await q(`INSERT INTO general_devices (customer_id, name) VALUES ($1, $2) RETURNING id`, [cid, host])).rows[0].id;
      return (await q(
        `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, machine_guid, credential_hash, status, agent_version, last_seen_at, last_heartbeat_at, service_mode)
         VALUES ($1, $2, $3, $4, md5($3), 'active', $5, now(), now(), true) RETURNING *`, [cid, gd, host, guid, version])).rows[0];
    };
    const demo = {};
    for (const host of ["PC-WEBER", "PC-EMPFANG", "NB-SCHMITT", "SRV-DC01"]) demo[host] = await agent(host, rmmSeed.demoGuid(`${c.name}/${host}/mg`));
    const real = await agent("DESKTOP-ECHT", "{4d3c2b1a-0000-4000-8000-123456789abc}", "2.7.4");
    // Ein echter Rechner unter dem Namen eines Demo-Rechners: auch er ist echt (MachineGuid passt nicht).
    const twin = await agent("PC-VOGEL", "{aaaaaaaa-0000-4000-8000-000000000001}", "2.9.0");
    assert.equal(rmmSeed.isDemoAgent(c, demo["PC-WEBER"]), true);
    assert.equal(rmmSeed.isDemoAgent(c, real), false);
    assert.equal(rmmSeed.isDemoAgent(c, twin), false);
    assert.equal(rmmSeed.isDemoAgent({ name: "Anderer Kunde" }, demo["PC-WEBER"]), false);
    assert.deepEqual([...(await rmmSeed.loadDemoAgents(db.pool, c, cid)).keys()].sort(), ["NB-SCHMITT", "PC-EMPFANG", "PC-WEBER", "SRV-DC01"]);
    const hwOf = async (a) => (await q(`SELECT data FROM rmm_device_hardware WHERE agent_id = $1`, [a.id])).rows[0];

    // Nachzüge: Hardware, Ereignisse, Gesundheitsverlauf nur an Demo-Agenten.
    const client = await db.pool.connect();
    try {
      assert.equal((await rmmSeed.seedHardwareForCustomer(client, c, cid)).skipped, undefined);
      await rmmSeed.seedTimelineForCustomer(client, c, cid);
      await rmmSeed.seedHealthForCustomer(client, c, cid);
    } finally {
      client.release();
    }
    for (const a of Object.values(demo)) assert.ok(await hwOf(a), `${a.hostname} hat Demo-Hardware`);
    for (const a of [real, twin]) {
      assert.equal(await hwOf(a), undefined, `${a.hostname}: keine erfundene Hardware`);
      assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_device_events WHERE agent_id = $1`, [a.id])).rows[0].n, 0, `${a.hostname}: keine erfundenen Ereignisse`);
      assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_health_daily WHERE agent_id = $1`, [a.id])).rows[0].n, 0, `${a.hostname}: kein erfundener Verlauf`);
    }
    // Der alte Arbeitsplatz ohne TPM bleibt der zweite DEMO-Arbeitsplatz — der echte Rechner verschiebt nichts.
    assert.equal((await hwOf(demo["PC-WEBER"])).data.secureBoot, false);
    assert.equal((await hwOf(demo["PC-EMPFANG"])).data.secureBoot, true);

    // Altbestand wie auf Produktion: der echte Rechner trägt einen Demo-Block; ein zweiter echter meldet echte Hardware.
    const legacy = hw.normalizeHardware(rmmSeed.demoHardware("DESKTOP-ECHT", { customer: c.name, index: 0 }));
    const { collectedAt, ...legacyData } = legacy;
    await q(`INSERT INTO rmm_device_hardware (agent_id, data, collected_at) VALUES ($1, $2::jsonb, $3)`, [real.id, JSON.stringify(legacyData), collectedAt]);
    const genuine = { ...legacyData, disks: [{ model: "Samsung SSD 990 PRO 1TB", serial: "S6Z1NJ0W123456", sizeGb: 954, mediaType: "NVMe", busType: "NVMe", firmware: "4B2QJXD7" }] };
    await q(`INSERT INTO rmm_device_hardware (agent_id, data, collected_at) VALUES ($1, $2::jsonb, now())`, [twin.id, JSON.stringify(genuine)]);

    // Trockenlauf: zeigt genau den echten Rechner mit Demo-Block, löscht nichts.
    assert.deepEqual(await rmmSeed.cleanupDemoHardware(db.pool, c, cid, { dryRun: true }), [{ id: real.id, hostname: "DESKTOP-ECHT" }]);
    assert.ok(await hwOf(real));
    const dry = await seed.runNachzugBereinigung(db.pool, { dryRun: true });
    assert.deepEqual(dry.hardware, [{ customer: c.name, id: real.id, hostname: "DESKTOP-ECHT" }]);
    assert.ok(await hwOf(real), "Trockenlauf löscht nichts");

    // Schreiblauf: nur der Demo-Block am echten Rechner verschwindet; zweiter Lauf findet nichts mehr.
    const done = await seed.runNachzugBereinigung(db.pool);
    assert.deepEqual(done.hardware.map((h) => h.hostname), ["DESKTOP-ECHT"]);
    assert.equal(await hwOf(real), undefined);
    assert.equal((await hwOf(twin)).data.disks[0].serial, "S6Z1NJ0W123456", "echte Hardware bleibt");
    for (const a of Object.values(demo)) assert.ok(await hwOf(a), `${a.hostname}: Demo-Hardware am Demo-Agenten bleibt`);
    assert.deepEqual((await seed.runNachzugBereinigung(db.pool)).hardware, []);
    // Danach legt auch ein erneuter Nachzug dem echten Rechner nichts an (Demo-Agenten haben ihren Block schon).
    assert.equal((await rmmSeed.seedHardwareForCustomer(db.pool, c, cid)).skipped, "schon vorhanden");
    assert.equal(await hwOf(real), undefined);
  });

  // Hinweis c (Nachzug rp): die Demo-Regel „Gesundheit unter 40“ hatte den Auslöser „Gesundheitsscore unter 60“.
  test("Demo-Automatik-Regel: alte Seed-Zeile heißt wie ihr Auslöser, von Hand geänderte bleibt, idempotent", async () => {
    const rmmSeed = require("./seed-demo-rmm");
    const q = (sql, p) => db.pool.query(sql, p);
    const c = { name: "Musterbau GmbH" };
    const cid = (await q(`SELECT id FROM customers WHERE name = $1 ORDER BY id LIMIT 1`, [c.name])).rows[0].id;
    const sc = rmmSeed.AUTOMATION[c.name].inactive;
    assert.equal(sc.name, "Gesundheit unter 60: Tag „prüfen“");
    assert.deepEqual(sc.conditions, []);
    const id = (await q(
      `INSERT INTO rmm_automation_rules (customer_id, name, description, enabled, trigger, conditions, actions)
       VALUES ($1, $2, 'Demo-Regel (frei erfunden)', false, $3::jsonb, $4::jsonb, $5::jsonb) RETURNING id`,
      [cid, sc.legacy.name, JSON.stringify({ event: sc.event }), JSON.stringify(sc.legacy.conditions), JSON.stringify(sc.actions)])).rows[0].id;
    const row = async () => (await q(`SELECT name, conditions FROM rmm_automation_rules WHERE id = $1`, [id])).rows[0];
    // Von Hand geändert (andere Schwelle): bleibt.
    await q(`UPDATE rmm_automation_rules SET conditions = '[{"field":"health.score","op":"less_than","value":"30"}]'::jsonb WHERE id = $1`, [id]);
    assert.equal(await rmmSeed.fixDemoAutomationRule(db.pool, c, cid, { dryRun: true }), 0);
    assert.equal(await rmmSeed.fixDemoAutomationRule(db.pool, c, cid), 0);
    assert.equal((await row()).name, sc.legacy.name);
    // Wie gesät: umbenannt, ohne Bedingung; Trockenlauf zählt nur; zweiter Lauf ändert nichts.
    await q(`UPDATE rmm_automation_rules SET conditions = $2::jsonb WHERE id = $1`, [id, JSON.stringify(sc.legacy.conditions)]);
    assert.equal(await rmmSeed.fixDemoAutomationRule(db.pool, c, cid, { dryRun: true }), 1);
    assert.equal((await row()).name, sc.legacy.name);
    assert.equal(await rmmSeed.fixDemoAutomationRule(db.pool, c, cid), 1);
    assert.deepEqual(await row(), { name: sc.name, conditions: [] });
    assert.equal(await rmmSeed.fixDemoAutomationRule(db.pool, c, cid), 0);
    // Der Nachzug legt die Regeln danach nicht ein zweites Mal an.
    assert.equal((await rmmSeed.seedAutomationForCustomer(db.pool, c, cid)).skipped, "schon vorhanden");
  });
}
