// Backup-Überwachung gegen eine Wegwerf-Datenbank (Welle 2, 2026-09-30): Takt reiht das
// Bibliotheksskript backup-monitor ein (nur Server bzw. nach Richtlinie, nicht offline, nicht beim
// Demo-Kunden, nicht doppelt), Ergebnis → Jobs/Läufe (idempotent), Fehler/Überfällig/Warnungen →
// Alarm kind 'backup' mit stabiler Ticket-ID, Erholung schließt, von Hand aufgelöst öffnet nicht
// neu, gelöschte Jobs, fremde Befehle, Routen mit Rechten. Läuft nur mit TEST_DB=1 (test-db.js).
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("backup-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
  const express = require("express");
  const crypto = require("crypto");
  const engine = require("./rmm/backup-engine");
  const parse = require("./lib/backup-parse");
  const alertTickets = require("./lib/alert-tickets");
  let db, server, base;
  const audit = [];
  let allow = () => true;

  before(async () => {
    db = await freshDb();
    const app = express();
    app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
    app.use(express.json());
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
    });
    const requirePermission = (req, res, perm) => {
      if (allow(perm)) return true;
      res.status(403).json({ error: `Recht fehlt: ${perm}` });
      return false;
    };
    require("./rmm/backup-routes").register(app, { pool: db.pool, requirePermission, logAudit: async (_db, e) => { audit.push(e); }, currentUser: () => "anna@example.com" });
    app.use((err, _req, res, _next) => { res.status(500).json({ error: err.message }); });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const q = (sql, params) => db.pool.query(sql, params);
  const http = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const logAudit = async (_db, e) => { audit.push(e); };
  const u = (ms) => Math.floor(ms / 1000);
  const HOUR = 3600000;
  const line = (o) => `${parse.MARKER}${JSON.stringify(o)}`;
  // Fester Bezugspunkt: dieselben Läufe kommen bei jeder Abfrage mit derselben Startzeit wieder.
  const T0 = new Date(Date.now() - 60000);

  let seq = 0;
  async function customer(name, settings = null) {
    const c = (await q(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name])).rows[0].id;
    if (settings) await q(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, $2)`, [c, JSON.stringify(settings)]);
    return c;
  }
  async function agent(customerId, { role = "windows-server", online = true } = {}) {
    seq += 1;
    const d = (await q(`INSERT INTO general_devices (customer_id, name) VALUES ($1, $2) RETURNING id`, [customerId, `SRV-${seq}`])).rows[0].id;
    const seen = online ? "now()" : "now() - interval '2 hours'";
    return (await q(
      `INSERT INTO rmm_agents (customer_id, hostname, credential_hash, status, service_mode, agent_version, last_seen_at, last_heartbeat_at, general_device_id, role)
       VALUES ($1, $2, $3, 'active', true, '2.7.0', ${seen}, ${seen}, $4, $5) RETURNING *`, [customerId, `SRV-${seq}`, `h-${seq}`, d, role])).rows[0];
  }
  const backupCommands = async (a) => (await q(
    `SELECT c.* FROM rmm_commands c JOIN rmm_script_versions v ON v.id = c.script_version_id JOIN rmm_scripts s ON s.id = v.script_id
      WHERE c.agent_id = $1 AND c.type = 'RUN_SCRIPT' AND s.library_id = 'backup-monitor' ORDER BY c.created_at`, [a.id])).rows;
  const jobsOf = async (a) => (await q(`SELECT * FROM rmm_backup_jobs WHERE agent_id = $1 ORDER BY name`, [a.id])).rows;
  const alertsOf = async (a) => (await q(`SELECT * FROM rmm_alerts WHERE kind = 'backup' AND general_device_id = $1 ORDER BY id`, [a.general_device_id])).rows;

  // Ausgabe wie vom Skript: drei Veeam-Jobs (ok, Fehler, drei Warnungen) und die Windows-Server-Sicherung (seit 3 Tagen nichts).
  function output(now, { failedJob = "Failed", extraJobs = [], withEnd = true, omit = [] } = {}) {
    const t = now.getTime();
    const run = (hoursAgo, r, minutes = 30) => ({ s: u(t - hoursAgo * HOUR), e: u(t - hoursAgo * HOUR + minutes * 60000), r, st: "Stopped", b: 1000 });
    const jobs = [
      { k: "job", p: "veeam_br", n: "Server täglich", t: "Backup", tg: "NAS", en: true, runs: [run(10, "Success"), run(34, "Success")] },
      { k: "job", p: "veeam_br", n: "Exchange", t: "Backup", tg: "NAS", en: true, runs: [run(9, failedJob), run(33, "Success")] },
      { k: "job", p: "veeam_br", n: "SQL", t: "Backup", tg: "NAS", en: true, runs: [run(8, "Warning"), run(32, "Warning"), run(56, "Warning"), run(80, "Success")] },
      { k: "job", p: "wsb", n: "Windows-Server-Sicherung", t: "Zeitplan", tg: "USB", ls: u(t - 75 * HOUR), runs: [{ s: u(t - 75 * HOUR), hr: 0 }] },
      ...extraJobs,
    ].filter((j) => !omit.includes(j.n));
    return [
      "ERGEBNIS: …",
      line({ k: "hdr", v: 1, host: "SRV", products: { veeam_br: { state: "ok" }, veeam_agent: { state: "not_installed" }, wsb: { state: "ok" } } }),
      ...jobs.map(line),
      ...(withEnd ? [line({ k: "end", jobs: jobs.length })] : []),
    ].join("\n");
  }
  // Einen eigenen Befehl vortäuschen (als hätte der Takt ihn eingereiht) und sein Ergebnis melden.
  async function report(a, out, { status = "success" } = {}) {
    const id = crypto.randomUUID();
    await q(`INSERT INTO rmm_commands (id, customer_id, agent_id, type, params, created_by, expires_at, source, status)
             VALUES ($1, $2, $3, 'RUN_SCRIPT', '{}', 'test', now() + interval '1 hour', 'check', $4)`, [id, a.customer_id, a.id, status]);
    await q(`INSERT INTO rmm_backup_agents (agent_id, last_command_id) VALUES ($1, $2)
             ON CONFLICT (agent_id) DO UPDATE SET last_command_id = EXCLUDED.last_command_id`, [a.id, id]);
    return engine.ingestIfOwn(db.pool, a, { id, status, output: out, exit_code: 0 }, { logAudit });
  }

  let kunde, srv, pc, offline;
  test("Takt: Server bekommt backup-monitor als RUN_SCRIPT (source check), Arbeitsplatz einmal am Tag, offline nicht, nicht doppelt", async () => {
    engine._resetLibraryCache();
    kunde = await customer("Musterfirma");
    srv = await agent(kunde);
    pc = await agent(kunde, { role: "windows-workstation" });
    offline = await agent(kunde, { online: false });
    const r = await engine.tick(db.pool, { logAudit });
    assert.equal(r.polls, 2, "Server und Arbeitsplatz (Suche), nicht das Gerät offline");
    const cmds = await backupCommands(srv);
    assert.equal(cmds.length, 1);
    assert.equal(cmds[0].source, "check");
    assert.equal(cmds[0].created_by, engine.CREATED_BY);
    assert.deepEqual(Object.keys(cmds[0].params).sort(), ["sha256", "versionId"], "keine Argumente");
    assert.equal((await backupCommands(offline)).length, 0);
    const st = (await q(`SELECT * FROM rmm_backup_agents WHERE agent_id = $1`, [pc.id])).rows[0];
    const hours = (new Date(st.next_due_at) - Date.now()) / HOUR;
    assert.ok(hours > 23 && hours <= 24, `Arbeitsplatz ohne Sicherungsprogramm: nächste Suche in 24 h (${hours})`);
    await q(`UPDATE rmm_backup_agents SET next_due_at = now() - interval '1 minute' WHERE agent_id = $1`, [srv.id]);
    assert.equal((await engine.tick(db.pool, { logAudit })).polls, 0, "offener Befehl → kein zweiter");
    assert.equal((await backupCommands(srv)).length, 1);
  });

  test("Ergebnis → Jobs und Läufe; Fehler und Überfällig alarmieren sofort, Warnung nach 3× — mit stabiler Ticket-ID", async () => {
    const r = await report(srv, output(T0), {});
    assert.equal(r.ok, true);
    assert.equal(r.jobs, 4);
    const jobs = await jobsOf(srv);
    const byName = (a, b) => (a[0] < b[0] ? -1 : 1);
    assert.deepEqual(jobs.map((j) => [j.name, j.last_result, j.fail_streak, j.warn_streak]).sort(byName), [
      ["Exchange", "failed", 1, 0], ["SQL", "warning", 0, 3], ["Server täglich", "success", 0, 0], ["Windows-Server-Sicherung", "success", 0, 0],
    ]);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_backup_runs r JOIN rmm_backup_jobs j ON j.id = r.job_id WHERE j.agent_id = $1`, [srv.id])).rows[0].n, 9);
    const alerts = await alertsOf(srv);
    assert.deepEqual(alerts.map((a) => [a.title, a.severity, a.status]).sort(), [
      ["Datensicherung: Exchange", "error", "open"],
      ["Datensicherung: SQL", "warning", "open"],
      ["Datensicherung: Windows-Server-Sicherung", "error", "open"],
    ]);
    const ex = jobs.find((j) => j.name === "Exchange");
    const exAlert = alerts.find((a) => a.title === "Datensicherung: Exchange");
    assert.equal(exAlert.ticket_external_id, `backup:job:${ex.id}`);
    assert.equal(alertTickets.externalIdOf(exAlert), `backup:job:${ex.id}`);
    assert.equal(ex.alert_state, "failed");
    assert.match(alerts.find((a) => /Windows-Server/.test(a.title)).detail, /^Überfällig: letzte erfolgreiche Sicherung vor 3 Tagen \(erlaubt: 26 h\)/);
    const st = (await q(`SELECT * FROM rmm_backup_agents WHERE agent_id = $1`, [srv.id])).rows[0];
    assert.equal(st.products.veeam_br.state, "ok");
    assert.ok(st.last_result_at);
    assert.equal(st.last_error, "");
  });

  test("dasselbe Ergebnis noch einmal: keine doppelten Läufe, kein zweiter Alarm; Takt öffnet nichts neu", async () => {
    await report(srv, output(T0));
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_backup_runs r JOIN rmm_backup_jobs j ON j.id = r.job_id WHERE j.agent_id = $1`, [srv.id])).rows[0].n, 9);
    assert.equal((await alertsOf(srv)).length, 3);
    await engine.tick(db.pool, { logAudit });
    assert.equal((await alertsOf(srv)).length, 3);
  });

  test("von Hand aufgelöst: kein Wiederöffnen, solange sich der Grund nicht ändert; Erholung schließt; neuer Fehler öffnet neu", async () => {
    const ex = (await jobsOf(srv)).find((j) => j.name === "Exchange");
    await q(`UPDATE rmm_alerts SET status = 'resolved', resolved_at = now(), resolved_by = 'anna' WHERE ticket_external_id = $1`, [engine.externalId(ex.id)]);
    await engine.tick(db.pool, { logAudit });
    await report(srv, output(T0));
    assert.equal((await alertsOf(srv)).filter((a) => a.ticket_external_id === engine.externalId(ex.id) && a.status === "open").length, 0);
    // Exchange läuft wieder, SQL wieder sauber → beide Alarme schließen sich.
    const now = T0;
    const out = output(T0, { failedJob: "Success" }).replace(/"n":"SQL".*?"runs":\[/, (m) => `${m}${JSON.stringify({ s: u(now.getTime() - HOUR), e: u(now.getTime() - HOUR / 2), r: "Success" })},`);
    await report(srv, out);
    const jobs = await jobsOf(srv);
    assert.equal(jobs.find((j) => j.name === "Exchange").alert_state, "");
    assert.equal(jobs.find((j) => j.name === "SQL").alert_state, "");
    const sqlAlert = (await alertsOf(srv)).find((a) => a.title === "Datensicherung: SQL");
    assert.equal(sqlAlert.status, "resolved");
    assert.match(sqlAlert.detail, /geschlossen: Erfolgreich/);
    // Neuer Fehlschlag → neuer Alarm, dieselbe Ticket-ID (landet im offenen Ticket).
    const later = new Date(T0.getTime() + 1000);
    const failOut = output(T0).replace(/"n":"Exchange".*?"runs":\[/, (m) => `${m}${JSON.stringify({ s: u(later.getTime() - HOUR / 4), e: u(later.getTime() - HOUR / 8), r: "Failed" })},`);
    await report(srv, failOut);
    const exAlerts = (await alertsOf(srv)).filter((a) => a.ticket_external_id === engine.externalId(ex.id));
    assert.equal(exAlerts.length, 2);
    assert.equal(exAlerts[1].status, "open");
  });

  test("gelöschter Job: bei vollständigem Ergebnis „nicht überwacht“ und Alarm zu; bei gekürztem nicht", async () => {
    await report(srv, output(T0, { omit: ["Windows-Server-Sicherung"], withEnd: false }));
    assert.equal((await jobsOf(srv)).find((j) => j.product === "wsb").missing, false, "unvollständig: nichts gilt als gelöscht");
    await report(srv, output(T0, { omit: ["Windows-Server-Sicherung"] }));
    const wsb = (await jobsOf(srv)).find((j) => j.product === "wsb");
    assert.equal(wsb.missing, true);
    assert.equal(wsb.alert_state, "");
    assert.equal((await alertsOf(srv)).find((a) => a.ticket_external_id === engine.externalId(wsb.id)).status, "resolved");
    await report(srv, output(T0));
    assert.equal((await jobsOf(srv)).find((j) => j.product === "wsb").missing, false, "taucht wieder auf");
  });

  test("fremde oder unbrauchbare Ergebnisse: nichts ausgewertet, Grund am Gerät", async () => {
    assert.equal(await engine.ingestIfOwn(db.pool, srv, { id: crypto.randomUUID(), status: "success", output: output(T0) }), null, "nicht der eigene Befehl");
    const bad = await report(srv, "ERGEBNIS: irgendwas");
    assert.equal(bad.ok, false);
    const st = (await q(`SELECT * FROM rmm_backup_agents WHERE agent_id = $1`, [srv.id])).rows[0];
    assert.match(st.last_error, /Kein auswertbares Ergebnis/);
    const missing = await report(pc, "Get-VBRJob : The term 'Get-VBRJob' is not recognized as the name of a cmdlet");
    assert.equal(missing.ok, true);
    assert.equal((await q(`SELECT products FROM rmm_backup_agents WHERE agent_id = $1`, [pc.id])).rows[0].products.veeam_br.state, "not_installed");
    await report(srv, output(T0));
  });

  test("Routen: Übersicht je Kunde/Gerät, Detail, Schwelle je Job (Recht), Jetzt abfragen (Recht), Lagebild", async () => {
    const list = await http("GET", `/api/rmm/backups?customerId=${kunde}`);
    assert.equal(list.status, 200);
    assert.equal(list.body.jobs.length, 4);
    const ex = list.body.jobs.find((j) => j.name === "Exchange");
    assert.equal(ex.statusLabel, "Fehler");
    assert.ok(ex.strip.length >= 2 && ex.strip.every((x) => x.sign && x.label));
    assert.equal(list.body.policy.maxAgeHours, 26);
    assert.equal(list.body.counts.problems, list.body.counts.failed + list.body.counts.overdue + list.body.counts.warning);
    const dev = await http("GET", `/api/rmm/backups?deviceId=${srv.general_device_id}`);
    assert.equal(dev.body.jobs.length, 4);
    assert.equal(dev.body.agents.length, 1);
    const detail = await http("GET", `/api/rmm/backups/jobs/${ex.id}`);
    assert.equal(detail.status, 200);
    assert.ok(detail.body.runs.length >= 2);
    assert.ok(detail.body.alerts.length >= 1);

    const sql = list.body.jobs.find((j) => j.name === "Server täglich");
    allow = (p) => p !== "rmm.checks.edit";
    assert.equal((await http("PATCH", `/api/rmm/backups/jobs/${sql.id}`, { maxAgeHours: 48 })).status, 403);
    allow = () => true;
    assert.equal((await http("PATCH", `/api/rmm/backups/jobs/${sql.id}`, { maxAgeHours: 0 })).status, 400);
    assert.equal((await http("PATCH", `/api/rmm/backups/jobs/${sql.id}`, { monitored: "ja" })).status, 400);
    const ok = await http("PATCH", `/api/rmm/backups/jobs/${sql.id}`, { maxAgeHours: 48 });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.job.maxAgeHours, 48);
    assert.ok(audit.some((e) => e.entityType === "rmm_backup_jobs" && /Schwelle 48 h/.test(e.detail)));
    // Aus der Überwachung nehmen schließt den offenen Alarm sofort.
    const off = await http("PATCH", `/api/rmm/backups/jobs/${ex.id}`, { monitored: false });
    assert.equal(off.body.job.status, "off");
    assert.equal((await alertsOf(srv)).filter((a) => a.ticket_external_id === engine.externalId(ex.id) && a.status === "open").length, 0);
    await http("PATCH", `/api/rmm/backups/jobs/${ex.id}`, { monitored: true, maxAgeHours: null });

    allow = (p) => p !== "rmm.command.inventory";
    assert.equal((await http("POST", "/api/rmm/backups/poll", { customerId: kunde })).status, 403);
    allow = () => true;
    await q(`UPDATE rmm_commands SET status = 'success', finished_at = now() WHERE agent_id = ANY($1::int[])`, [[srv.id, pc.id, offline.id]]);
    const poll = await http("POST", "/api/rmm/backups/poll", { customerId: kunde });
    assert.equal(poll.status, 200);
    assert.equal(poll.body.queued, 2);
    assert.equal(poll.body.offline, 1);
    const again = await http("POST", "/api/rmm/backups/poll", { deviceId: srv.general_device_id });
    assert.equal(again.body.running, 1, "läuft schon — kein zweiter Befehl");

    const sum = await http("GET", "/api/rmm/backups/summary");
    assert.equal(sum.status, 200);
    const mine = sum.body.customers.find((c) => c.id === kunde);
    assert.ok(mine && mine.jobs === 4 && mine.problems >= 1);
    assert.equal((await http("GET", "/api/rmm/backups?customerId=999999")).status, 404);
    allow = (p) => p !== "rmm.view";
    assert.equal((await http("GET", `/api/rmm/backups?customerId=${kunde}`)).status, 403);
    allow = () => true;
  });

  test("Richtlinie aus: kein Befehl, offene Alarme schließen; Notaus „Skripte und Automatik“ verhindert den Befehl mit Grund", async () => {
    const k2 = await customer("Aus GmbH", { backupMonitor: "off" });
    const a2 = await agent(k2);
    await report(a2, output(T0));
    assert.equal((await alertsOf(a2)).filter((a) => a.status === "open").length, 0, "Richtlinie aus: keine Alarme");
    await engine.tick(db.pool, { logAudit });
    assert.equal((await backupCommands(a2)).length, 0);

    const k3 = await customer("Notaus GmbH");
    const a3 = await agent(k3);
    await q(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('automation_commands', 'customer', $1, false)`, [k3]);
    await engine.tick(db.pool, { logAudit });
    assert.equal((await backupCommands(a3)).length, 0);
    assert.match((await q(`SELECT last_error FROM rmm_backup_agents WHERE agent_id = $1`, [a3.id])).rows[0].last_error, /^Abfrage nicht gestartet: /);
  });

  test("Demo-Kunde: keine Befehle, keine Alarme, „Jetzt abfragen“ abgelehnt", async () => {
    const demo = await customer("Demo GmbH");
    await q(`INSERT INTO audit_log (customer_id, entity_type, entity_name, action, detail, actor) VALUES ($1, $2, 'Demo', 'created', '', 'seed-demo')`,
      [demo, require("./lib/demo-customers").MARKER_TYPE]);
    const a = await agent(demo);
    await engine.tick(db.pool, { logAudit });
    assert.equal((await backupCommands(a)).length, 0);
    assert.equal((await http("POST", "/api/rmm/backups/poll", { customerId: demo })).status, 409);
  });

  test("Demo fortschreiben: ok bleibt erfolgreich, Warnung bleibt Warnung, überfällig bleibt überfällig — [Demo]-markiert, nur Demo-Kunden", async () => {
    const demo = await customer("Demo Fortschreiben GmbH");
    await q(`INSERT INTO audit_log (customer_id, entity_type, entity_name, action, detail, actor) VALUES ($1, $2, 'Demo', 'created', '', 'seed-demo')`,
      [demo, require("./lib/demo-customers").MARKER_TYPE]);
    const a = await agent(demo, { online: false });
    await q(`INSERT INTO rmm_backup_agents (agent_id, products, last_result_at) VALUES ($1, '{"veeam_br":{"state":"ok","detail":""}}', now() - interval '3 days')`, [a.id]);
    const mk = async (name, hoursAgo, result, extra = {}) => {
      const j = (await q(`INSERT INTO rmm_backup_jobs (agent_id, job_key, product, name, alert_state, max_age_hours, next_run_at, first_seen_at)
                          VALUES ($1, $2, 'veeam_br', $3, $4, $5, now() - interval '1 hour', now() - interval '40 days') RETURNING id`,
        [a.id, `veeam_br:${name.toLowerCase()}`, name, extra.alertState || "", extra.maxAge || null])).rows[0].id;
      await q(`INSERT INTO rmm_backup_runs (job_id, started_at, ended_at, result, duration_seconds, size_bytes, message)
               VALUES ($1, now() - ($2 || ' hours')::interval, now() - ($2 || ' hours')::interval + interval '30 minutes', $3, 1800, 5, $4)`,
        [j, String(hoursAgo), result, extra.message || ""]);
      await engine.refreshJob(db.pool, j);
      return j;
    };
    const ok = await mk("Täglich", 70, "success");
    const warn = await mk("Mit Warnung", 70, "warning", { message: "Log nicht gekürzt", alertState: "warning" });
    const overdue = await mk("Offsite", 79, "success", { alertState: "overdue", maxAge: 48 });
    const real = (await jobsOf(srv)).find((j) => j.name === "Server täglich");
    const realRuns = (await q(`SELECT count(*)::int AS n FROM rmm_backup_runs WHERE job_id = $1`, [real.id])).rows[0].n;

    const r = await engine.tick(db.pool, { logAudit });
    assert.equal(r.demoRuns, 4, "je zwei Tage nachgeholt für die beiden laufenden Jobs");
    const runs = async (id) => (await q(`SELECT * FROM rmm_backup_runs WHERE job_id = $1 ORDER BY started_at`, [id])).rows;
    const okRuns = await runs(ok);
    assert.equal(okRuns.length, 3);
    assert.ok(okRuns.slice(1).every((x) => x.result === "success" && x.message.startsWith(engine.DEMO_PREFIX)));
    const warnRuns = await runs(warn);
    assert.deepEqual(warnRuns.map((x) => x.result), ["warning", "warning", "warning"]);
    assert.equal(warnRuns[2].message, "[Demo] Log nicht gekürzt");
    assert.equal((await runs(overdue)).length, 1, "das Überfällig-Szenario bekommt keinen Lauf");
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_backup_runs WHERE job_id = $1`, [real.id])).rows[0].n, realRuns, "echter Kunde unberührt");
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_backup_runs WHERE message LIKE '[Demo]%' AND job_id IN (SELECT j.id FROM rmm_backup_jobs j JOIN rmm_agents x ON x.id = j.agent_id WHERE x.customer_id <> $1)`, [demo])).rows[0].n, 0);

    const view = (await http("GET", `/api/rmm/backups?customerId=${demo}`)).body;
    const st = Object.fromEntries(view.jobs.map((j) => [j.name, j.status]));
    assert.deepEqual(st, { "Täglich": "ok", "Mit Warnung": "warning", "Offsite": "overdue" }, "kein „Unbekannt“ trotz alter Abfrage");
    assert.equal((await engine.tick(db.pool, { logAudit })).demoRuns, 0, "einmal täglich — nicht je Takt");
    assert.equal(await engine.refreshDemo(db.pool, [kunde]), 0, "echter Kunde: nie");

    // Schwelle/Überwachung an einem Demo-Job ändern: Werte gespeichert, aber keine Neubewertung —
    // kein Alarm (und damit kein Ticket) für den erfundenen Kunden.
    const before = (await q(`SELECT count(*)::int AS n FROM rmm_alerts WHERE customer_id = $1`, [demo])).rows[0].n;
    const p1 = await http("PATCH", `/api/rmm/backups/jobs/${ok}`, { maxAgeHours: 1 });
    assert.equal(p1.status, 200);
    assert.equal((await q(`SELECT max_age_hours FROM rmm_backup_jobs WHERE id = $1`, [ok])).rows[0].max_age_hours, 1);
    const p2 = await http("PATCH", `/api/rmm/backups/jobs/${warn}`, { monitored: false });
    assert.equal(p2.status, 200);
    assert.equal((await q(`SELECT monitored, alert_state FROM rmm_backup_jobs WHERE id = $1`, [warn])).rows[0].alert_state, "warning", "alert_state unverändert");
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_alerts WHERE customer_id = $1`, [demo])).rows[0].n, before, "kein Alarm für den Demo-Kunden");
  });

  test("doppelt überwacht: die alte Vorlage „Backup-Überwachung Server“ schweigt auf Geräten mit Datensicherung, sonst alarmiert sie", async () => {
    const rmmMonitor = require("./rmm/rmm-monitor");
    // Frisches Ergebnis für srv (überwacht); pc hat keine Jobs.
    await report(srv, output(T0));
    await q(`UPDATE rmm_backup_jobs SET monitored = true WHERE agent_id = $1`, [srv.id]);
    const covered = await engine.coveredDevices(db.pool);
    assert.ok(covered.has(srv.general_device_id));
    assert.ok(!covered.has(pc.general_device_id));
    // Echter Vorlageneintrag (so legt rmm-routes.js „Vorlage anwenden“ ihn an: template_key =
    // Schlüssel des Eintrags), dazu eine Messung, in der das Ereignis vorkommt.
    const checks = require("./rmm/checks");
    const t = checks.CHECK_TEMPLATES.backup.checks.find((c) => c.key === "bak-wsb-failed");
    const params = checks.normalizeParams(t.type, t.params);
    const check = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, template_key)
                            VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [kunde, t.name, t.type, JSON.stringify(params), t.severity, t.failure_threshold, t.key])).rows[0].id;
    const probe = checks.probeKey({ type: t.type, params });
    for (const a of [srv, pc]) {
      await q(`INSERT INTO rmm_device_metrics (general_device_id, agent_id, collected_at, watch) VALUES ($1, $2, now(), $3)`,
        [a.general_device_id, a.id, JSON.stringify({ services: {}, processes: {}, probes: { [probe]: { n: 1, last: "Sicherung fehlgeschlagen" } } })]);
    }
    await rmmMonitor.runChecks(db.pool, { logAudit });
    const alertsFor = async (a) => (await q(`SELECT * FROM rmm_alerts WHERE check_id = $1 AND general_device_id = $2 AND status = 'open'`, [check, a.general_device_id])).rows;
    assert.equal((await alertsFor(srv)).length, 0, "überwachtes Gerät: kein zweiter Alarm");
    assert.equal((await alertsFor(pc)).length, 1, "Gerät ohne Datensicherung: alter Check alarmiert");
    const st = (await q(`SELECT last_value FROM rmm_check_state WHERE check_id = $1 AND general_device_id = $2`, [check, srv.general_device_id])).rows[0];
    assert.match(st.last_value, /^unterdrückt: /, "sichtbarer Hinweis am Check");
    const view = (await http("GET", `/api/rmm/backups?customerId=${kunde}`)).body;
    assert.deepEqual(view.legacy, { checks: 1, suppressedDevices: 1 });
    // Richtlinie aus → der alte Check darf wieder.
    await q(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, '{"backupMonitor":"off"}')`, [kunde]);
    await engine.tick(db.pool, { logAudit });
    assert.ok(!(await engine.coveredDevices(db.pool)).has(srv.general_device_id));
    await q(`DELETE FROM rmm_policies WHERE scope = 'customer' AND customer_id = $1`, [kunde]);
    await q(`UPDATE rmm_checks SET enabled = false WHERE id = $1`, [check]);
  });

  test("Wettlauf Takt und Ergebnis: das Ergebnis wartet auf die Takt-Sperre, je Job genau ein Alarm; der Index verbietet Doppelte", async () => {
    const k = await customer("Wettlauf Backup");
    const a = await agent(k);
    const holder = await db.pool.connect();
    try {
      await holder.query("SELECT pg_advisory_lock($1)", [engine.LOCK]); // hält die Sperre wie der Takt
      let done = false;
      const pending = report(a, output(new Date())).then((r) => { done = true; return r; });
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(done, false, "die Auswertung wartet auf die Sperre des Takts");
      assert.equal((await alertsOf(a)).length, 0);
      assert.ok((await engine.evaluateAgent(holder, a, { events: [] })).opened >= 1);
      await holder.query("SELECT pg_advisory_unlock($1)", [engine.LOCK]);
      assert.equal((await pending).ok, true);
    } finally {
      holder.release();
    }
    const open = (await alertsOf(a)).filter((x) => ["open", "acknowledged", "suppressed"].includes(x.status));
    const perJob = new Map();
    for (const al of open) perJob.set(al.ticket_external_id, (perJob.get(al.ticket_external_id) || 0) + 1);
    assert.ok(open.length >= 1);
    assert.ok([...perJob.values()].every((n) => n === 1), "kein Job mit zwei offenen Alarmen");
    await assert.rejects(
      q(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, detail, severity, kind, ticket_external_id)
         VALUES ($1, $2, 'x', 'x', '', 'error', 'backup', $3)`, [k, a.general_device_id, open[0].ticket_external_id]),
      (err) => err.code === "23505", "zweiter offener Alarm mit derselben Ticket-ID scheitert am Index (Migration 055)");
  });
}
