// Kundenbericht (P10 monatsbericht) gegen eine Wegwerf-Datenbank: Alarme am Monatsende mit Berliner
// Monatsgrenze, Verdichtung des echten RMM-Monatsberichts, nur der eigene Kunde. Läuft nur mit
// TEST_DB=1 (siehe test-db.js).
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("customer-report-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const R = require("./lib/rmm-monthly-report");
  const CR = require("./lib/customer-report");
  const reconcile = require("./lib/rmm-reconcile");
  const routes = require("./rmm/rmm-monthly-report-routes");

  let db;
  const ids = {};
  const q = (sql, params) => db.pool.query(sql, params);
  let seq = 0;

  before(async () => {
    db = await freshDb();
    ids.A = (await q(`INSERT INTO customers (name) VALUES ('Musterbau GmbH') RETURNING id`)).rows[0].id;
    ids.B = (await q(`INSERT INTO customers (name) VALUES ('Fremd AG') RETURNING id`)).rows[0].id;
    const gdev = async (cid, name) => (await q(`INSERT INTO general_devices (customer_id, name, geraetetyp, os) VALUES ($1, $2, 'PC', 'Windows 11 Pro') RETURNING id`, [cid, name])).rows[0].id;
    const agent = async (cid, gid, host) => {
      seq += 1;
      return (await q(
        `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, os, agent_version, last_seen_at)
         VALUES ($1, $2, $3, $4, 'active', 'Windows 11 Pro', '2.7.3', now()) RETURNING id`, [cid, gid, host, `cr-hash-${seq}`])).rows[0].id;
    };
    ids.g1 = await gdev(ids.A, "PC-1");
    ids.g2 = await gdev(ids.A, "PC-2");
    ids.g3 = await gdev(ids.A, "PC-3"); // ohne Agent: verwaist
    ids.gB = await gdev(ids.B, "PC-B");
    ids.a1 = await agent(ids.A, ids.g1, "PC-1");
    ids.a2 = await agent(ids.A, ids.g2, "PC-2");
    ids.aB = await agent(ids.B, ids.gB, "PC-B");
    const patch = (agentId, update, status, installedAt = null) => q(
      `INSERT INTO rmm_device_patches (agent_id, update_id, title, kb, status, installed_at) VALUES ($1, $2, 'Test', 'KB1', $3, $4)`, [agentId, update, status, installedAt]);
    await patch(ids.a1, "u-open", "detected");
    await patch(ids.a2, "u-done", "installed", "2026-09-15T10:00:00Z");
    await patch(ids.aB, "u-b", "detected");

    const alert = (cid, title, severity, status, openedAt, resolvedAt = null, kind = "") => q(
      `INSERT INTO rmm_alerts (customer_id, device_name, title, severity, status, opened_at, resolved_at, kind) VALUES ($1, 'PC', $2, $3, $4, $5, $6, $7)`,
      [cid, title, severity, status, openedAt, resolvedAt, kind]);
    await alert(ids.A, "A1 offen", "critical", "open", "2026-09-10T08:00:00Z");
    await alert(ids.A, "A2 gelöst im Monat", "warning", "resolved", "2026-09-10T08:00:00Z", "2026-09-15T08:00:00Z");
    // Nach Berliner Monatsende (30.09. 22:00 UTC) gelöst, aber noch vor Ende des UTC-Septembers:
    // zum Berliner Monatsende war er noch offen.
    await alert(ids.A, "A3 gelöst nach Berliner Monatsende", "warning", "resolved", "2026-09-20T08:00:00Z", "2026-09-30T22:30:00Z");
    // Erst im Oktober nach Berliner Zeit geöffnet.
    await alert(ids.A, "A4 im Oktober geöffnet", "error", "open", "2026-09-30T22:30:00Z");
    await alert(ids.A, "A5 zurückgestellt", "warning", "suppressed", "2026-09-10T08:00:00Z");
    await alert(ids.A, "A6 Vorfall intern", "critical", "open", "2026-09-10T08:00:00Z", null, "incident");
    await alert(ids.B, "B1 fremd", "critical", "open", "2026-09-10T08:00:00Z");
  });
  after(async () => { await db.drop(); });

  test("loadAlertsOpenAtMonthEnd: Berliner Monatsende, ohne Gelöstes, Zurückgestelltes, Internes und Fremdes", async () => {
    const r = await CR.loadAlertsOpenAtMonthEnd(db.pool, ids.A, R.berlinMonthBounds("2026-09"));
    assert.deepEqual(r, { total: 2, bySeverity: { critical: 1, warning: 1 } });
    // Der Vormonat hatte noch keinen dieser Alarme offen.
    const aug = await CR.loadAlertsOpenAtMonthEnd(db.pool, ids.A, R.berlinMonthBounds("2026-08"));
    assert.equal(aug.total, 0);
  });

  test("buildCustomerSummary mit dem echten RMM-Monatsbericht: Compliance, Geräte, Alarme, nur eigener Kunde", async () => {
    const s = await CR.buildCustomerSummary(db.pool, ids.A, "2026-09", {
      now: Date.parse("2026-10-02T08:00:00Z"),
      buildReport: routes.buildMonthlyReport,
      coverageFor: (id) => reconcile.coverageForCustomer(db.pool, id),
    });
    assert.equal(s.customer.name, "Musterbau GmbH");
    assert.equal(s.from, "2026-08-31T22:00:00.000Z");
    assert.equal(s.devices.agents, 2);
    assert.equal(s.devices.total, 3, "PC-1, PC-2 und das verwaiste PC-3");
    assert.equal(s.devices.withAgent, 2);
    assert.equal(s.devices.orphaned, 1);
    assert.equal(s.patching.devicesTotal, 2);
    assert.equal(s.patching.devicesCompliant, 1);
    assert.equal(s.patching.complianceRate, 50);
    assert.equal(s.patching.open, 1);
    assert.equal(s.patching.installedMonth, 1);
    assert.equal(s.alerts.openAtMonthEnd, 2);
    assert.equal(s.alerts.bySeverityOpen.critical, 1);
    assert.ok(s.backups === null || s.backups.jobs === 0, "kein überwachter Sicherungsjob angelegt");
  });

  test("buildCustomerSummary: unbekannter Kunde und ungültiger Monat liefern null", async () => {
    const deps = { buildReport: routes.buildMonthlyReport, coverageFor: async () => null };
    assert.equal(await CR.buildCustomerSummary(db.pool, 999999, "2026-09", deps), null);
    assert.equal(await CR.buildCustomerSummary(db.pool, ids.A, "quatsch", deps), null);
  });

  test("seedReportHistoryForCustomer: füllt den Vormonat in jedem Bereich, zweiter Lauf ändert nichts, nur INSERT", async () => {
    const seed = require("./seed-demo-rmm");
    const key = "2026-09";
    const now = Date.parse("2026-10-12T08:00:00Z"); // Vormonat = September
    const b = R.berlinMonthBounds(key);
    // Fixtures: ein überwachter Sicherungsjob und ein Virenschutz-Stand am ersten Agenten von Kunde C.
    ids.C = (await q(`INSERT INTO customers (name) VALUES ('Verlauf GmbH') RETURNING id`)).rows[0].id;
    const gC = (await q(`INSERT INTO general_devices (customer_id, name, geraetetyp, os) VALUES ($1, 'SRV-C', 'Server', 'Windows Server 2022') RETURNING id`, [ids.C])).rows[0].id;
    ids.aC = (await q(
      `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, os, agent_version, last_seen_at)
       VALUES ($1, $2, 'SRV-C', 'cr-hash-c', 'active', 'Windows Server 2022', '2.7.3', now()) RETURNING id`, [ids.C, gC])).rows[0].id;
    await q(`INSERT INTO rmm_backup_jobs (agent_id, job_key, product, name) VALUES ($1, 'veeam_br:server', 'veeam_br', 'Server täglich')`, [ids.aC]);
    await q(`INSERT INTO rmm_av_agents (agent_id) VALUES ($1)`, [ids.aC]);
    await q(`INSERT INTO rmm_device_patches (agent_id, update_id, title, kb, status, installed_at) VALUES ($1, 'u-alt', 'Alt', 'KB0', 'installed', '2026-01-10T10:00:00Z')`, [ids.aC]);

    const count = async () => ({
      runs: (await q(`SELECT count(*)::int AS n FROM rmm_backup_runs r JOIN rmm_backup_jobs j ON j.id = r.job_id WHERE j.agent_id = $1 AND r.started_at >= $2 AND r.started_at < $3`, [ids.aC, b.start, b.end])).rows[0].n,
      threats: (await q(`SELECT count(*)::int AS n FROM rmm_av_threats WHERE agent_id = $1 AND detected_at >= $2 AND detected_at < $3`, [ids.aC, b.start, b.end])).rows[0].n,
      patches: (await q(`SELECT count(*)::int AS n FROM rmm_device_patches WHERE agent_id = $1 AND installed_at >= $2 AND installed_at < $3`, [ids.aC, b.start, b.end])).rows[0].n,
      alerts: (await q(`SELECT count(*)::int AS n FROM rmm_alerts WHERE customer_id = $1 AND opened_at >= $2 AND opened_at < $3`, [ids.C, b.start, b.end])).rows[0].n,
    });
    assert.deepEqual(await count(), { runs: 0, threats: 0, patches: 0, alerts: 0 });
    const first = await seed.seedReportHistoryForCustomer(db.pool, ids.C, { now });
    assert.ok(!first.skipped);
    const after1 = await count();
    assert.equal(after1.runs, 30, "eine Sicherung je Nacht im September");
    assert.equal(after1.threats, 1);
    assert.equal(after1.patches, 3);
    assert.equal(after1.alerts, 2);
    await seed.seedReportHistoryForCustomer(db.pool, ids.C, { now });
    assert.deepEqual(await count(), after1, "idempotent");

    // Der Kundenbericht sieht die Werte: Update-Zahl, Alarm im Monat und der am Monatsende noch offene Alarm.
    const s = await CR.buildCustomerSummary(db.pool, ids.C, key, { now, buildReport: routes.buildMonthlyReport, coverageFor: async () => null });
    assert.equal(s.patching.installedMonth, 3);
    assert.equal(s.alerts.openedInMonth, 2);
    assert.equal(s.alerts.openAtMonthEnd, 1, "der zweite Alarm wurde erst im Oktober behoben");
    if (s.backups) assert.equal(s.backups.runs, 30);
    // Kunde ohne Agenten: nichts zu tun, kein Fehler.
    const leer = (await q(`INSERT INTO customers (name) VALUES ('Ohne Agenten') RETURNING id`)).rows[0].id;
    const none = await seed.seedReportHistoryForCustomer(db.pool, leer, { now });
    assert.equal(none.skipped, "keine Agenten");
  });
}
