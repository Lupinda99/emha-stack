// Virenschutz-Überwachung gegen eine Wegwerf-Datenbank (Welle 4, 2026-09-30): Takt reiht das
// Bibliotheksskript av-monitor ein (nicht offline, nicht beim Demo-Kunden, nicht doppelt), Ergebnis →
// Produkte/Erkennungen (idempotent), Zustandsalarm und Bedrohungsalarm (kind 'av', stabile
// Ticket-IDs, kein zweiter Alarm), Erholung schließt, fremde Befehle, Routen mit Rechten,
// Schnellscan über die Befehlswarteschlange, Demo fortschreiben, „Defender deaktiviert" schweigt.
// Läuft nur mit TEST_DB=1 (test-db.js).
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("av-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
  const express = require("express");
  const crypto = require("crypto");
  const engine = require("./rmm/av-engine");
  const parse = require("./lib/av-parse");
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
    require("./rmm/av-routes").register(app, { pool: db.pool, requirePermission, logAudit: async (_db, e) => { audit.push(e); }, currentUser: () => "anna@example.com" });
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
  const DAY = 86400000;
  const line = (o) => `${parse.MARKER}${JSON.stringify(o)}`;

  let seq = 0;
  async function customer(name, settings = null) {
    const c = (await q(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name])).rows[0].id;
    if (settings) await q(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, $2)`, [c, JSON.stringify(settings)]);
    return c;
  }
  async function markDemo(c) {
    await q(`INSERT INTO audit_log (customer_id, entity_type, entity_name, action, detail, actor) VALUES ($1, $2, 'Demo', 'created', '', 'seed-demo')`,
      [c, require("./lib/demo-customers").MARKER_TYPE]);
  }
  async function agent(customerId, { role = "windows-workstation", online = true } = {}) {
    seq += 1;
    const d = (await q(`INSERT INTO general_devices (customer_id, name) VALUES ($1, $2) RETURNING id`, [customerId, `PC-${seq}`])).rows[0].id;
    const seen = online ? "now()" : "now() - interval '2 hours'";
    return (await q(
      `INSERT INTO rmm_agents (customer_id, hostname, credential_hash, status, service_mode, agent_version, last_seen_at, last_heartbeat_at, general_device_id, role)
       VALUES ($1, $2, $3, 'active', true, '2.7.0', ${seen}, ${seen}, $4, $5) RETURNING *`, [customerId, `PC-${seq}`, `h-${seq}`, d, role])).rows[0];
  }
  const avCommands = async (a, lib = "av-monitor") => (await q(
    `SELECT c.* FROM rmm_commands c JOIN rmm_script_versions v ON v.id = c.script_version_id JOIN rmm_scripts s ON s.id = v.script_id
      WHERE c.agent_id = $1 AND c.type = 'RUN_SCRIPT' AND s.library_id = $2 ORDER BY c.created_at`, [a.id, lib])).rows;
  const alertsOf = async (a) => (await q(`SELECT * FROM rmm_alerts WHERE kind = 'av' AND general_device_id = $1 ORDER BY id`, [a.general_device_id])).rows;

  // Ausgabe wie vom Skript. def: Defender-Zeile (Teil), threats: Erkennungen.
  function output({ scState = 397568, def = {}, threats = [], sigAgeDays = 0 } = {}) {
    const now = Date.now();
    const thr = threats.map((t) => ({ k: "thr", id: t.id, tid: 1, n: t.name, sev: 5, st: t.st, ok: true, act: 2, t: u(now - (t.hoursAgo || 1) * 3600000), p: "file:_C:\\Users\\x\\Downloads\\a.exe", nres: 1 }));
    return [
      "ERGEBNIS: …",
      line({ k: "hdr", v: 1, host: "PC", at: u(now), os: "Windows 11 Pro", pt: 1, sc: { state: "ok", detail: "" }, partial: [] }),
      line({ k: "prod", n: "Windows Defender", ps: scState }),
      line({ k: "fw", profiles: { Domain: "True" }, prods: [] }),
      line({ k: "def", present: true, mode: "Normal", svc: true, av: true, rtp: true, tp: true, sigAge: sigAgeDays, sigAt: u(now - sigAgeDays * DAY - 3600000), qs: u(now - DAY), svcState: "Running", ...def }),
      ...thr.map(line),
      line({ k: "end", prods: 1, tps: 0, thr: thr.length, thrTotal: thr.length }),
    ].join("\n");
  }
  async function report(a, out, { status = "success" } = {}) {
    const id = crypto.randomUUID();
    await q(`INSERT INTO rmm_commands (id, customer_id, agent_id, type, params, created_by, expires_at, source, status)
             VALUES ($1, $2, $3, 'RUN_SCRIPT', '{}', 'test', now() + interval '1 hour', 'check', $4)`, [id, a.customer_id, a.id, status]);
    await q(`INSERT INTO rmm_av_agents (agent_id, last_command_id) VALUES ($1, $2)
             ON CONFLICT (agent_id) DO UPDATE SET last_command_id = EXCLUDED.last_command_id`, [a.id, id]);
    return engine.ingestIfOwn(db.pool, a, { id, status, output: out, exit_code: 0 }, { logAudit });
  }

  let kunde, pc, pc2, offline;
  test("Takt: av-monitor als RUN_SCRIPT (source check, ohne Argumente), offline nicht, nicht doppelt", async () => {
    engine._resetLibraryCache();
    kunde = await customer("Musterfirma AV");
    pc = await agent(kunde);
    pc2 = await agent(kunde, { role: "windows-server" });
    offline = await agent(kunde, { online: false });
    const r = await engine.tick(db.pool, { logAudit });
    assert.equal(r.polls, 2);
    const cmds = await avCommands(pc);
    assert.equal(cmds.length, 1);
    assert.equal(cmds[0].source, "check");
    assert.equal(cmds[0].created_by, engine.CREATED_BY);
    assert.deepEqual(Object.keys(cmds[0].params).sort(), ["sha256", "versionId"]);
    assert.equal((await avCommands(offline)).length, 0);
    const st = (await q(`SELECT * FROM rmm_av_agents WHERE agent_id = $1`, [pc.id])).rows[0];
    const hours = (new Date(st.next_due_at) - Date.now()) / 3600000;
    assert.ok(hours > 3.9 && hours <= 4, `Vorgabe alle 4 h (${hours})`);
    await q(`UPDATE rmm_av_agents SET next_due_at = now() - interval '1 minute' WHERE agent_id = $1`, [pc.id]);
    assert.equal((await engine.tick(db.pool, { logAudit })).polls, 0, "offener Befehl → kein zweiter");
  });

  test("Ergebnis: Defender aus → Alarm „Kein wirksamer Virenschutz“ mit stabiler Ticket-ID; dasselbe noch einmal → kein zweiter", async () => {
    const r = await report(pc, output({ scState: 393472, def: { av: false, rtp: false } }));
    assert.equal(r.ok, true);
    assert.equal(r.status, "none");
    const st = (await q(`SELECT * FROM rmm_av_agents WHERE agent_id = $1`, [pc.id])).rows[0];
    assert.equal(st.alert_state, "none");
    assert.equal(st.sc_state, "ok");
    assert.equal(st.products[0].key, "defender");
    assert.equal(st.last_scan_type, "Schnellscan");
    let alerts = await alertsOf(pc);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].title, "Virenschutz: Kein wirksamer Virenschutz");
    assert.equal(alerts[0].severity, "error");
    assert.equal(alerts[0].ticket_external_id, `av:agent:${pc.id}`);
    assert.equal(alertTickets.externalIdOf(alerts[0]), `av:agent:${pc.id}`);
    assert.deepEqual(alertTickets.validateTicketClosed({ externalIds: [`av:agent:${pc.id}`, "backup:job:3"], status: "geloest" }).error, undefined);
    await report(pc, output({ scState: 393472, def: { av: false, rtp: false } }));
    await engine.tick(db.pool, { logAudit });
    alerts = await alertsOf(pc);
    assert.equal(alerts.length, 1);
    // Echtzeitschutz aus: derselbe Alarm wird umgestellt (kein zweiter).
    await report(pc, output({ def: { rtp: false } }));
    alerts = await alertsOf(pc);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].title, "Virenschutz: Echtzeitschutz aus");
  });

  test("Erholung schließt; von Hand aufgelöst öffnet erst beim nächsten Wechsel; veraltete Signaturen → Warnung", async () => {
    await report(pc, output());
    let alerts = await alertsOf(pc);
    assert.equal(alerts[0].status, "resolved");
    assert.match(alerts[0].detail, /geschlossen: Geschützt/);
    await report(pc, output({ scState: 397584, sigAgeDays: 6 }));
    alerts = await alertsOf(pc);
    const warn = alerts.find((a) => a.status === "open");
    assert.equal(warn.title, "Virenschutz: Virensignaturen veraltet");
    assert.equal(warn.severity, "warning");
    await q(`UPDATE rmm_alerts SET status = 'resolved', resolved_at = now(), resolved_by = 'anna' WHERE id = $1`, [warn.id]);
    await engine.tick(db.pool, { logAudit });
    await report(pc, output({ scState: 397584, sigAgeDays: 6 }));
    assert.equal((await alertsOf(pc)).filter((a) => a.status === "open").length, 0, "von Hand aufgelöst: kein Wiederöffnen");
    await report(pc, output());
  });

  test("Bedrohungen: neue Erkennung → ein kritischer Alarm; dieselbe noch einmal → nichts; weitere → derselbe Alarm", async () => {
    await report(pc2, output({ threats: [{ id: "{AAA}", name: "Trojan:Win32/Test", st: 3 }] }));
    let alerts = (await alertsOf(pc2)).filter((a) => a.ticket_external_id === `av:threats:${pc2.id}`);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].severity, "critical");
    assert.equal(alerts[0].title, "Bedrohung erkannt: Trojan:Win32/Test");
    assert.match(alerts[0].detail, /in Quarantäne, C:\\…\\Downloads\\a\.exe/);
    const t = (await q(`SELECT * FROM rmm_av_threats WHERE agent_id = $1`, [pc2.id])).rows;
    assert.equal(t.length, 1);
    assert.equal(t[0].alerted, true);
    await report(pc2, output({ threats: [{ id: "{AAA}", name: "Trojan:Win32/Test", st: 3 }] }));
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_av_threats WHERE agent_id = $1`, [pc2.id])).rows[0].n, 1, "idempotent");
    await report(pc2, output({ threats: [{ id: "{AAA}", name: "Trojan:Win32/Test", st: 3 }, { id: "{BBB}", name: "Exploit:Demo", st: 1 }] }));
    alerts = (await alertsOf(pc2)).filter((a) => a.ticket_external_id === `av:threats:${pc2.id}`);
    assert.equal(alerts.length, 1, "neue Erkennung landet im offenen Alarm");
    assert.equal(alerts[0].title, "Bedrohung erkannt: Exploit:Demo");
    // Alte, schon beseitigte Erkennung aus der ersten Abfrage: nur Liste, kein Alarm.
    const k = await customer("Alt GmbH");
    const a = await agent(k);
    await report(a, output({ threats: [{ id: "{OLD}", name: "Alt", st: 4, hoursAgo: 10 * 24 }] }));
    assert.equal((await alertsOf(a)).length, 0);
  });

  test("fremde oder unbrauchbare Ergebnisse: nichts ausgewertet, Grund am Gerät", async () => {
    assert.equal(await engine.ingestIfOwn(db.pool, pc, { id: crypto.randomUUID(), status: "success", output: output() }), null);
    const bad = await report(pc, "ERGEBNIS: irgendwas");
    assert.equal(bad.ok, false);
    assert.match((await q(`SELECT last_error FROM rmm_av_agents WHERE agent_id = $1`, [pc.id])).rows[0].last_error, /Kein auswertbares Ergebnis/);
    await report(pc, output());
  });

  test("Routen: Übersicht je Kunde/Gerät, Detail, Jetzt abfragen (Recht), Schnellscan (Recht, nur mit Defender), Lagebild", async () => {
    const list = await http("GET", `/api/rmm/av?customerId=${kunde}`);
    assert.equal(list.status, 200);
    assert.equal(list.body.agents.length, 3);
    const mine = list.body.agents.find((x) => x.agentId === pc.id);
    assert.equal(mine.statusLabel, "Geschützt");
    assert.equal(mine.scan.possible, true);
    assert.equal(list.body.agents.find((x) => x.agentId === offline.id).reason, "noch nicht abgefragt");
    assert.equal(list.body.policy.maxSigAgeDays, 3);
    assert.equal(list.body.counts.threats, 2);
    const dev = await http("GET", `/api/rmm/av?deviceId=${pc2.general_device_id}`);
    assert.equal(dev.body.agents.length, 1);
    const detail = await http("GET", `/api/rmm/av/agents/${pc2.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.threats.length, 2);
    assert.ok(detail.body.alerts.length >= 1);
    assert.deepEqual(detail.body.firewall.profiles, { Domain: true });

    allow = (p) => p !== "rmm.command.inventory";
    assert.equal((await http("POST", "/api/rmm/av/poll", { customerId: kunde })).status, 403);
    allow = () => true;
    await q(`UPDATE rmm_commands SET status = 'success', finished_at = now() WHERE agent_id = ANY($1::int[])`, [[pc.id, pc2.id, offline.id]]);
    const poll = await http("POST", "/api/rmm/av/poll", { customerId: kunde });
    assert.equal(poll.status, 200);
    assert.equal(poll.body.queued, 2);
    assert.equal(poll.body.offline, 1);

    allow = (p) => p !== "rmm.command.service";
    assert.equal((await http("POST", `/api/rmm/av/agents/${pc.id}/quick-scan`)).status, 403);
    allow = () => true;
    const scan = await http("POST", `/api/rmm/av/agents/${pc.id}/quick-scan`);
    assert.equal(scan.status, 200, JSON.stringify(scan.body));
    const scans = await avCommands(pc, "defender-quick-scan");
    assert.equal(scans.length, 1);
    assert.equal(scans[0].source, "manual");
    assert.deepEqual(scans[0].params.args, { Apply: true });
    assert.equal(scans[0].created_by, "anna@example.com");
    const next = (await q(`SELECT next_due_at FROM rmm_av_agents WHERE agent_id = $1`, [pc.id])).rows[0].next_due_at;
    assert.ok(new Date(next) - Date.now() <= 30 * 60000 + 5000, "nächste Abfrage rückt nach dem Scan vor");
    // Sophos statt Defender: kein Schnellscan
    const sophos = await agent(kunde);
    await report(sophos, output({ scState: 393472, def: { mode: "Passive Mode", rtp: false } }).replace(
      line({ k: "prod", n: "Windows Defender", ps: 393472 }), `${line({ k: "prod", n: "Sophos Intercept X", ps: 266240 })}\n${line({ k: "prod", n: "Windows Defender", ps: 393472 })}`).replace('"prods":1', '"prods":2'));
    const refused = await http("POST", `/api/rmm/av/agents/${sophos.id}/quick-scan`);
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /nicht der aktive Virenschutz/);

    const sum = await http("GET", "/api/rmm/av/summary");
    assert.equal(sum.status, 200);
    const c = sum.body.customers.find((x) => x.id === kunde);
    assert.ok(c && c.devices >= 3 && c.threats === 2);
    assert.equal((await http("GET", "/api/rmm/av?customerId=999999")).status, 404);
    allow = (p) => p !== "rmm.view";
    assert.equal((await http("GET", `/api/rmm/av?customerId=${kunde}`)).status, 403);
    allow = () => true;
  });

  test("Richtlinie aus: kein Befehl, offener Alarm schließt; Notaus „Skripte und Automatik“ verhindert den Befehl mit Grund", async () => {
    const k2 = await customer("Aus AV GmbH", { avMonitor: "off" });
    const a2 = await agent(k2);
    await q(`INSERT INTO rmm_av_agents (agent_id, alert_state, last_result_at, products) VALUES ($1, 'none', now(), '[]')`, [a2.id]);
    await q(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, detail, severity, kind, ticket_external_id)
             VALUES ($1, $2, 'x', 'Virenschutz: Kein wirksamer Virenschutz', '', 'error', 'av', $3)`, [k2, a2.general_device_id, `av:agent:${a2.id}`]);
    await engine.tick(db.pool, { logAudit });
    assert.equal((await avCommands(a2)).length, 0);
    assert.equal((await alertsOf(a2)).filter((a) => a.status === "open").length, 0);

    const k3 = await customer("Notaus AV GmbH");
    const a3 = await agent(k3);
    await q(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('automation_commands', 'customer', $1, false)`, [k3]);
    await engine.tick(db.pool, { logAudit });
    assert.equal((await avCommands(a3)).length, 0);
    assert.match((await q(`SELECT last_error FROM rmm_av_agents WHERE agent_id = $1`, [a3.id])).rows[0].last_error, /^Abfrage nicht gestartet: /);
  });

  test("Demo-Kunde: keine Befehle, keine Alarme, Abfrage und Schnellscan abgelehnt; Fortschreiben verschiebt die Zeiten", async () => {
    const demo = await customer("Demo AV GmbH");
    await markDemo(demo);
    const a = await agent(demo);
    const old = await agent(demo, { online: false });
    await q(`INSERT INTO rmm_av_agents (agent_id, last_result_at, sig_updated_at, last_scan_at, products, defender, alert_state)
             VALUES ($1, now() - interval '3 days', now() - interval '12 days', now() - interval '4 days', $2, '{}', 'outdated')`,
      [old.id, JSON.stringify([{ key: "defender", label: "Microsoft Defender", active: true, rtp: true, state: "on", source: "defender" }])]);
    await q(`INSERT INTO rmm_av_threats (agent_id, detection_key, name, status, detected_at, alerted) VALUES ($1, 'x', 'Demo', 'quarantined', now() - interval '29 days', true)`, [old.id]);
    const before = (await q(`SELECT count(*)::int AS n FROM rmm_alerts WHERE customer_id = $1`, [demo])).rows[0].n;
    const r = await engine.tick(db.pool, { logAudit });
    assert.ok(r.demo >= 1);
    assert.equal((await avCommands(a)).length, 0);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_alerts WHERE customer_id = $1`, [demo])).rows[0].n, before);
    const st = (await q(`SELECT * FROM rmm_av_agents WHERE agent_id = $1`, [old.id])).rows[0];
    assert.ok(Date.now() - new Date(st.last_result_at) < 60000, "Stand frisch");
    const sigDays = (Date.now() - new Date(st.sig_updated_at)) / DAY;
    assert.ok(sigDays > 8.9 && sigDays < 9.1, `Signaturen bleiben 9 Tage alt (${sigDays})`);
    const th = (await q(`SELECT detected_at FROM rmm_av_threats WHERE agent_id = $1`, [old.id])).rows[0];
    assert.ok((Date.now() - new Date(th.detected_at)) / DAY < 26.1, "Erkennung wandert mit (fällt nicht aus den 30 Tagen)");
    const view = (await http("GET", `/api/rmm/av?customerId=${demo}`)).body;
    assert.equal(view.demo, true);
    assert.equal(view.agents.find((x) => x.agentId === old.id).status, "outdated");
    assert.equal((await http("POST", "/api/rmm/av/poll", { customerId: demo })).status, 409);
    assert.equal((await http("POST", `/api/rmm/av/agents/${old.id}/quick-scan`)).status, 409);
    assert.equal(await engine.refreshDemo(db.pool, [kunde]), 0, "echter Kunde: nie");
  });

  test("Check-Art „Defender deaktiviert“ schweigt auf überwachten Geräten, sonst alarmiert sie", async () => {
    const rmmMonitor = require("./rmm/rmm-monitor");
    await report(pc, output());
    const fresh = await agent(kunde);
    const covered = await engine.coveredDevices(db.pool);
    assert.ok(covered.has(pc.general_device_id));
    assert.ok(!covered.has(fresh.general_device_id));
    const check = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold)
                            VALUES ($1, 'Defender aus (Probe)', 'defender_off', '{}', 'error', 1) RETURNING id`, [kunde])).rows[0].id;
    for (const a of [pc, fresh]) {
      await q(`INSERT INTO rmm_device_metrics (general_device_id, agent_id, collected_at, defender_ok) VALUES ($1, $2, now(), false)`, [a.general_device_id, a.id]);
    }
    await rmmMonitor.runChecks(db.pool, { logAudit });
    const open = async (a) => (await q(`SELECT * FROM rmm_alerts WHERE check_id = $1 AND general_device_id = $2 AND status = 'open'`, [check, a.general_device_id])).rows;
    assert.equal((await open(pc)).length, 0, "überwachtes Gerät: kein Fehlalarm");
    assert.equal((await open(fresh)).length, 1, "Gerät ohne Virenschutz-Stand: Check alarmiert");
    const st = (await q(`SELECT last_value FROM rmm_check_state WHERE check_id = $1 AND general_device_id = $2`, [check, pc.general_device_id])).rows[0];
    assert.match(st.last_value, /^unterdrückt: /);

    // Ereignis-Check der Vorlage „Sicherheit“ (echter Vorlageneintrag, wie rmm-routes.js ihn anlegt)
    // alarmiert auch auf dem überwachten Gerät weiter — binnen 15 Minuten, nie später als vorher.
    const checks = require("./rmm/checks");
    const t = checks.CHECK_TEMPLATES.security.checks.find((c) => c.key === "sec-defender-threat");
    const params = checks.normalizeParams(t.type, t.params);
    const evCheck = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, template_key)
      VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [kunde, t.name, t.type, JSON.stringify(params), t.severity, t.failure_threshold, t.key])).rows[0].id;
    const probe = checks.probeKey({ type: t.type, params });
    await q(`INSERT INTO rmm_device_metrics (general_device_id, agent_id, collected_at, defender_ok, watch) VALUES ($1, $2, now(), true, $3)`,
      [pc.general_device_id, pc.id, JSON.stringify({ services: {}, processes: {}, probes: { [probe]: { n: 1, last: "Trojan:Win32/Ereignis" } } })]);
    await rmmMonitor.runChecks(db.pool, { logAudit });
    const evAlert = (await q(`SELECT * FROM rmm_alerts WHERE check_id = $1 AND general_device_id = $2 AND status = 'open'`, [evCheck, pc.general_device_id])).rows[0];
    assert.ok(evAlert, "Ereignis-Check alarmiert auf dem überwachten Gerät");
    const evState = (await q(`SELECT last_value FROM rmm_check_state WHERE check_id = $1 AND general_device_id = $2`, [evCheck, pc.general_device_id])).rows[0];
    assert.doesNotMatch(evState.last_value, /^unterdrückt/);

    // Fall 1: offener Ereignis-Alarm am Gerät → kein zweiter Alarm, Details landen dort.
    await report(pc, output({ threats: [{ id: "{EV1}", name: "Trojan:Win32/Ereignis", st: 3 }] }));
    assert.equal((await alertsOf(pc)).filter((a) => a.ticket_external_id === `av:threats:${pc.id}`).length, 0, "kein eigener Bedrohungsalarm");
    const detail = (await q(`SELECT detail FROM rmm_alerts WHERE id = $1`, [evAlert.id])).rows[0].detail;
    assert.match(detail, /Virenschutz-Überwachung: Trojan:Win32\/Ereignis \(in Quarantäne, C:\\…\\Downloads\\a\.exe\)/);
    assert.ok((await q(`SELECT bool_and(alerted) AS a FROM rmm_av_threats WHERE agent_id = $1`, [pc.id])).rows[0].a, "als gemeldet markiert");

    // Fall 2: kein offener Ereignis-Alarm am Gerät (Vorlage greift dort nicht) → eigener Alarm wie gebaut.
    await report(fresh, output({ threats: [{ id: "{EV2}", name: "Exploit:Ohne", st: 1 }] }));
    const own = (await alertsOf(fresh)).filter((a) => a.ticket_external_id === `av:threats:${fresh.id}`);
    assert.equal(own.length, 1);
    assert.equal(own[0].severity, "critical");
    assert.equal(own[0].title, "Bedrohung erkannt: Exploit:Ohne");
  });

  test("Monatsbericht: Virenschutz mit Stand je Gerät und den Erkennungen im Monat", async () => {
    const RR = require("./rmm/rmm-monthly-report-routes");
    const R = require("./lib/rmm-monthly-report");
    const now = new Date();
    const key = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    const bounds = R.monthBounds(key);
    await q(`INSERT INTO rmm_av_threats (agent_id, detection_key, name, status, detected_at) VALUES ($1, 'vormonat', 'Alt', 'removed', $2)`,
      [pc2.id, new Date(bounds.start.getTime() - DAY)]);
    const v = await RR.avStats(db.pool, kunde, bounds, Date.now());
    assert.ok(v.counts.devices >= 3);
    assert.equal(v.counts.protected + v.counts.noEffective + v.counts.outdated + v.counts.unknown, v.counts.devices);
    const inMonth = (await q(`SELECT count(*)::int AS n FROM rmm_av_threats t JOIN rmm_agents a ON a.id = t.agent_id
      WHERE a.customer_id = $1 AND t.detected_at >= $2 AND t.detected_at < $3`, [kunde, bounds.start, bounds.end])).rows[0].n;
    assert.equal(v.threats.length, inMonth, "nur Erkennungen des Monats");
    assert.ok(!v.threats.some((t) => t.name === "Alt"));
    const d2 = v.devices.find((d) => d.hostname === pc2.hostname);
    assert.equal(d2.threatsMonth, v.threats.filter((t) => t.hostname === pc2.hostname).length);
    const none = await RR.avStats(db.pool, await customer("Ohne AV GmbH"), bounds, Date.now());
    assert.equal(none.counts, null);
  });

  test("Wettlauf Takt und Ergebnis: das Ergebnis wartet auf die Takt-Sperre, genau ein Alarm; der Index verbietet Doppelte", async () => {
    const k = await customer("Wettlauf AV");
    const a = await agent(k);
    const holder = await db.pool.connect();
    try {
      await holder.query("SELECT pg_advisory_lock($1)", [engine.LOCK]); // hält die Sperre wie der Takt
      let done = false;
      const pending = report(a, output({ scState: 393472, def: { av: false, rtp: false } })).then((r) => { done = true; return r; });
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(done, false, "die Auswertung wartet auf die Sperre des Takts");
      assert.equal((await alertsOf(a)).length, 0);
      // Der Takt bewertet währenddessen denselben Agenten (das Ergebnis ist schon gespeichert).
      assert.equal((await engine.evaluateAgent(holder, a, { events: [] })).opened, 1);
      await holder.query("SELECT pg_advisory_unlock($1)", [engine.LOCK]);
      assert.equal((await pending).ok, true);
    } finally {
      holder.release();
    }
    const open = (await alertsOf(a)).filter((x) => ["open", "acknowledged", "suppressed"].includes(x.status));
    assert.equal(open.length, 1, "genau ein offener Alarm");
    await assert.rejects(
      q(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, detail, severity, kind, ticket_external_id)
         VALUES ($1, $2, 'x', 'x', '', 'error', 'av', $3)`, [k, a.general_device_id, engine.agentExternalId(a.id)]),
      (err) => err.code === "23505", "zweiter offener Alarm mit derselben Ticket-ID scheitert am Index (Migration 055)");
  });
}
