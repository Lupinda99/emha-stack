// Check-Engine und "Alle Geräte" gegen eine Wegwerf-Datenbank (Tiefe-Runde R2/R3, 2026-09-26):
// runChecks() zählt Messungen statt Minuten, schreibt nur bei Änderung, öffnet Alarme wieder,
// schließt sie bei "unbekannt" nach 24 h; PATCH eines Checks mit kundeneigener Behebung auf einen
// anderen Kunden wird abgelehnt; die Geräteliste filtert und blättert auf dem Server.
// Läuft nur mit TEST_DB=1 (siehe test-db.js).
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("check-engine-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
  const express = require("express");
  const rmmMonitor = require("./rmm/rmm-monitor");
  const { queryDeviceFileItemsAllCustomers } = require("./device-file-routes");
  let db, server, base;
  let denied = new Set(); // Rechte, die der Testnutzer NICHT hat (Audit C5)
  const audit = [];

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
    require("./rmm/software-routes").register(app, {
      pool: db.pool, requirePermission: () => true, logAudit: async () => {}, currentUser: () => "tester",
    });
    require("./rmm/rmm-routes").register(app, {
      pool: db.pool, requirePermission: () => true, hasPermission: (_req, p) => !denied.has(p),
      logAudit: async () => {}, currentUser: () => "tester", isAdminReq: () => true,
    });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const q = (sql, params) => db.pool.query(sql, params);
  const logAudit = async (_db, e) => { audit.push(e); };
  const run = () => rmmMonitor.runChecks(db.pool, { logAudit });

  let seq = 0;
  async function device(customerId, name, extra = {}) {
    seq += 1;
    const d = (await q(`INSERT INTO general_devices (customer_id, name, geraetetyp, ip_adresse, serial, warranty_until)
                        VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [customerId, name, extra.kind || "Client", extra.ip || "", extra.serial || "", extra.warranty || ""])).rows[0].id;
    let agentId = null;
    if (extra.agent !== false) {
      agentId = (await q(
        `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, service_mode, last_seen_at, last_heartbeat_at, heartbeat_state)
         VALUES ($1, $2, $3, $4, 'active', true, $5, $5, $6) RETURNING id`,
        [customerId, d, name, `hash-${seq}`, extra.seen === undefined ? new Date() : extra.seen, extra.heartbeatState || ""])).rows[0].id;
    }
    return { id: d, agentId };
  }
  const metric = (dev, cpu, minutesAgo = 0) => q(
    `INSERT INTO rmm_device_metrics (general_device_id, agent_id, collected_at, cpu_percent) VALUES ($1, $2, now() - ($3 || ' minutes')::interval, $4)`,
    [dev.id, dev.agentId, String(minutesAgo), cpu]);
  // Nur die Alarme des eigenen Checks — Migration 011 legt globale Standard-Checks an, die hier mitlaufen.
  const alerts = (dev, checkId) => q(`SELECT * FROM rmm_alerts WHERE general_device_id = $1 AND check_id = $2 ORDER BY id`, [dev.id, checkId]).then((r) => r.rows);
  const stateOf = (checkId, dev) => q(`SELECT * FROM rmm_check_state WHERE check_id = $1 AND general_device_id = $2`, [checkId, dev.id]).then((r) => r.rows[0]);

  test("Messwert-Check: dieselbe Messung zählt einmal, Alarm nach zwei neuen Messungen, kein Schreiben ohne Änderung", async () => {
    const c = (await q(`INSERT INTO customers (name) VALUES ('Zählen GmbH') RETURNING id`)).rows[0].id;
    const dev = await device(c, "PC-ZAEHLEN");
    const check = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold)
                            VALUES ($1, 'CPU hoch', 'cpu_percent', '{"greaterThan":90}', 'warning', 2) RETURNING id`, [c])).rows[0].id;
    await metric(dev, 99, 2);
    await run();
    assert.equal((await stateOf(check, dev)).consecutive_failures, 1);
    const r2 = await run();
    await run();
    assert.equal((await stateOf(check, dev)).consecutive_failures, 1, "keine neue Messung → kein Zählerschritt");
    assert.equal(r2.written, 0, "nichts geändert → nichts geschrieben");
    assert.equal((await alerts(dev, check)).length, 0);
    await metric(dev, 99, 0);
    await run();
    const [a] = await alerts(dev, check);
    assert.equal(a.status, "open");

    // Von Hand auflösen: dieselbe Messung öffnet nichts, die nächste Fehl-Messung einen neuen Alarm.
    await q(`UPDATE rmm_alerts SET status = 'resolved', resolved_at = now(), resolved_by = 'tester' WHERE id = $1`, [a.id]);
    await run();
    assert.equal((await alerts(dev, check)).filter((x) => x.status === "open").length, 0);
    await q(`UPDATE rmm_device_metrics SET collected_at = collected_at - interval '1 minute' WHERE general_device_id = $1`, [dev.id]);
    await metric(dev, 98, 0);
    await run();
    const after = await alerts(dev, check);
    assert.equal(after.length, 2);
    assert.equal(after[1].status, "open");

    // Unterdrückung abgelaufen, Fehler besteht → derselbe Alarm wieder offen, mit Audit.
    await q(`UPDATE rmm_alerts SET status = 'suppressed', suppressed_until = now() - interval '1 minute' WHERE id = $1`, [after[1].id]);
    await run();
    assert.equal((await alerts(dev, check))[1].status, "open");
    assert.ok(audit.some((e) => e.action === "alert-reopened" && e.deviceId === dev.id));
  });

  test("Gerät aus: Zustand unbekannt, Alarm bleibt, nach 24 h unbekannt automatisch geschlossen", async () => {
    const c = (await q(`INSERT INTO customers (name) VALUES ('Aus GmbH') RETURNING id`)).rows[0].id;
    const dev = await device(c, "PC-AUS", { seen: new Date(Date.now() - 60 * 60000) });
    const check = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold)
                            VALUES ($1, 'CPU hoch', 'cpu_percent', '{"greaterThan":90}', 'warning', 1) RETURNING id`, [c])).rows[0].id;
    await metric(dev, 99, 40);   // älter als 15 min → unbekannt
    await q(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, check_id, title, severity) VALUES ($1, $2, 'PC-AUS', $3, 'CPU hoch', 'warning')`, [c, dev.id, check]);
    await run();
    const st = await stateOf(check, dev);
    assert.ok(st.unknown_since, "unknown_since gesetzt");
    assert.match(st.last_value, /unbekannt/);
    assert.equal((await alerts(dev, check))[0].status, "open");
    await q(`UPDATE rmm_check_state SET unknown_since = now() - interval '25 hours' WHERE check_id = $1`, [check]);
    await run();
    const [a] = await alerts(dev, check);
    assert.equal(a.status, "resolved");
    assert.equal(a.resolved_by, "auto");
    assert.match(a.detail, /unbekannt/);
  });

  test("PATCH: Check mit kundeneigenem Behebungsskript auf anderen Kunden oder alle → 400", async () => {
    const a = (await q(`INSERT INTO customers (name) VALUES ('Eigner AG') RETURNING id`)).rows[0].id;
    const b = (await q(`INSERT INTO customers (name) VALUES ('Fremd AG') RETURNING id`)).rows[0].id;
    const s = (await q(`INSERT INTO rmm_scripts (customer_id, name, language) VALUES ($1, 'Aufräumen', 'powershell') RETURNING id`, [a])).rows[0].id;
    const v = (await q(`INSERT INTO rmm_script_versions (script_id, version, body, sha256, parameters) VALUES ($1, 1, 'Write-Output 1', $2, '[]') RETURNING id`,
      [s, "a".repeat(64)])).rows[0].id;
    const check = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, remediation)
                            VALUES ($1, 'Platte', 'disk_free_percent', '{"drive":"C:","lessThan":10}', 'warning', 1, $2) RETURNING id`,
      [a, JSON.stringify({ type: "RUN_SCRIPT", params: { versionId: v, sha256: "a".repeat(64) } })])).rows[0].id;
    const patch = (body) => fetch(`${base}/api/rmm/checks/${check}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

    let res = await patch({ customer_id: b });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /kundeneigene Skript „Aufräumen“ von „Eigner AG“/);
    res = await patch({ customer_id: null });
    assert.equal(res.status, 400);
    assert.equal((await q(`SELECT customer_id FROM rmm_checks WHERE id = $1`, [check])).rows[0].customer_id, a, "unverändert");
    // Umschalten ohne Kundenwechsel geht weiter.
    res = await patch({ enabled: false });
    assert.equal(res.status, 200);
    // Mit entfernter Behebung ist der Wechsel erlaubt.
    res = await patch({ customer_id: b, remediation: null });
    assert.equal(res.status, 200);
    assert.equal((await q(`SELECT remediation FROM rmm_checks WHERE id = $1`, [check])).rows[0].remediation, null);
  });

  test("Alle Geräte: Suche, RMM-Filter und Seiten über den ganzen Bestand", async () => {
    const c = (await q(`INSERT INTO customers (name) VALUES ('Liste KG') RETURNING id`)).rows[0].id;
    const trash = (await q(`INSERT INTO customers (name, deleted_at) VALUES ('Weg KG', now()) RETURNING id`)).rows[0].id;
    await device(trash, "LST-WEG");
    for (let i = 0; i < 7; i++) await device(c, `LST-PC-${i}`, { ip: `10.9.0.${i}` });
    const off = await device(c, "LST-OFFLINE", { seen: new Date(Date.now() - 2 * 3600000), kind: "Server", serial: "SN-4711" });
    const reboot = await device(c, "LST-REBOOT", { heartbeatState: "pending_reboot" });
    await device(c, "LST-OHNE", { agent: false, warranty: "2020-01-01" });
    const r = (await q(`INSERT INTO racks (customer_id, name, height_u) VALUES ($1, 'Schrank 1', 42) RETURNING id`, [c])).rows[0].id;
    await q(`INSERT INTO devices (rack_id, name, type, position_u) VALUES ($1, 'LST-SWITCH', 'Switch', 1)`, [r]);
    await q(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, severity) VALUES ($1, $2, 'LST-REBOOT', 'x', 'warning')`, [c, reboot.id]);

    const list = (o) => queryDeviceFileItemsAllCustomers(db.pool, { customer: c, ...o });
    const all = await list({});
    assert.equal(all.total, 11);   // 7 + offline + reboot + ohne + Schrankgerät; Papierkorb raus
    assert.ok(!all.items.some((i) => i.name === "LST-WEG"));
    assert.ok(all.types.includes("Switch") && all.types.includes("Server"));

    const p1 = await list({ pageSize: 4, page: 1 });
    const p3 = await list({ pageSize: 4, page: 3 });
    assert.equal(p1.items.length, 4);
    assert.equal(p3.items.length, 3);
    assert.equal(p3.total, 11);
    const past = await list({ pageSize: 4, page: 9 });
    assert.equal(past.items.length, 0);
    assert.equal(past.total, 11);

    assert.deepEqual((await list({ agent: "offline" })).items.map((i) => i.name), ["LST-OFFLINE"]);
    assert.deepEqual((await list({ agent: "none" })).items.map((i) => i.name), ["LST-OHNE", "LST-SWITCH"]);
    assert.deepEqual((await list({ reboot: true })).items.map((i) => i.name), ["LST-REBOOT"]);
    assert.deepEqual((await list({ alerts: true })).items.map((i) => i.openAlerts), [1]);
    assert.deepEqual((await list({ q: "sn-47" })).items.map((i) => i.key), [`g${off.id}`]);
    assert.deepEqual((await list({ q: "10.9.0.3" })).items.map((i) => i.name), ["LST-PC-3"]);
    assert.equal((await list({ q: "100%_" })).total, 0, "Platzhalter werden maskiert");
    assert.deepEqual((await list({ type: "Switch" })).items.map((i) => i.source), ["rack"]);
    const problems = (await list({ problems: true })).items.map((i) => i.name).sort();
    assert.deepEqual(problems, ["LST-OFFLINE", "LST-OHNE", "LST-REBOOT"]);   // offline · Garantie abgelaufen · Alarm
  });

  test("Katalogpaket: Kundenwechsel bei Nutzung durch fremde Behebung → 409; WINGET_INSTALL fremder Katalogpakete gesperrt", async () => {
    const a = (await q(`INSERT INTO customers (name) VALUES ('Paket A') RETURNING id`)).rows[0].id;
    const b = (await q(`INSERT INTO customers (name) VALUES ('Paket B') RETURNING id`)).rows[0].id;
    const cat = (await q(`INSERT INTO rmm_software_catalog (customer_id, name, winget_id) VALUES (NULL, '7-Zip', '7zip.7zip') RETURNING id`)).rows[0].id;
    await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, remediation)
             VALUES ($1, 'x', 'pending_reboot', '{}', 'info', 1, $2)`, [b, JSON.stringify({ type: "WINGET_INSTALL", params: { packageId: "7zip.7zip" }, catalogId: cat })]);
    const put = (customerId) => fetch(`${base}/api/rmm/software-catalog/${cat}`, { method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ customerId, name: "7-Zip", wingetId: "7zip.7zip" }) });
    let res = await put(a);
    assert.equal(res.status, 409, await res.text());
    res = await put(b);
    assert.equal(res.status, 200, await res.text());

    // Paket gehört jetzt nur Kunde B → nicht auf ein Gerät von A.
    const commandQueue = require("./rmm/command-queue");
    const devA = await device(a, "PC-PAKET-A");
    await q(`UPDATE rmm_agents SET agent_version = '2.6.0' WHERE id = $1`, [devA.agentId]);
    await q(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, '{"softwareEnabled":true}')`, [a]);
    const agent = (await q(`SELECT * FROM rmm_agents WHERE id = $1`, [devA.agentId])).rows[0];
    const out = await commandQueue.enqueue(db.pool, { agent, type: "WINGET_INSTALL", params: { packageId: "7zip.7zip" }, createdBy: "t" });
    assert.match(out.error || "", /Katalogpaket passt nicht/);
  });

  // --- Agent 2.9 (Inventar-Tiefe, Migration 080): Hardware-Check über loadSnapshots ---------------------------------
  test("Hardware-Check tpm_missing: Alarm aus dem gespeicherten Block, Gruppenfeld hw.tpm im Schnappschuss; Gerät ohne Block bleibt still", async () => {
    const hw = require("./lib/hardware-inventory");
    const c = (await q(`INSERT INTO customers (name) VALUES ('TPM GmbH') RETURNING id`)).rows[0].id;
    const alt = await device(c, "PC-ALT-TPM");
    const neu = await device(c, "PC-ALT-28");
    const check = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold)
                            VALUES ($1, 'Kein TPM', 'tpm_missing', '{}', 'warning', 1) RETURNING id`, [c])).rows[0].id;
    await require("./lib/hardware-store").save(db.pool, alt.agentId,
      hw.normalizeHardware({ tpm: { present: false }, secureBoot: false, collectedAt: new Date(Date.now() - 3600000).toISOString() }));
    const snaps = await rmmMonitor.loadSnapshots(db.pool, c);
    const s = snaps.find((x) => x.id === alt.id);
    assert.equal(s.hw.tpm, "fehlt");
    assert.equal(s.hw.secureBoot, false);
    assert.equal(s.hardware.tpm.present, false);
    assert.deepEqual(snaps.find((x) => x.id === neu.id).hw, {});
    await run();
    assert.equal((await alerts(alt, check)).length, 1, "Alarm am Gerät ohne TPM");
    assert.equal((await alerts(neu, check)).length, 0, "Agent ohne Block: kein Alarm");
    assert.equal((await stateOf(check, neu)).last_value, "nicht gemeldet (ab Agent 2.9)");
    await run();
    assert.equal((await alerts(alt, check)).length, 1, "dasselbe Inventar zählt einmal");
  });

  test("Audit C5: PATCH mit nur rmm.checks.edit erweitert keine gespeicherte Behebung und kein Prüfskript; Ausschalten bleibt frei", async () => {
    const c = (await q(`INSERT INTO customers (name) VALUES ('Reichweite AG') RETURNING id`)).rows[0].id;
    const check = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, remediation)
                            VALUES ($1, 'Spooler', 'service_running', '{"service":"Spooler"}', 'warning', 3, $2) RETURNING id`,
      [c, JSON.stringify({ type: "RUN_POWERSHELL", params: { command: "Restart-Service Spooler" } })])).rows[0].id;
    const s = (await q(`INSERT INTO rmm_scripts (name, language) VALUES ('Prüfen C5', 'powershell') RETURNING id`)).rows[0].id;
    const v = (await q(`INSERT INTO rmm_script_versions (script_id, version, body, sha256, parameters) VALUES ($1, 1, 'exit 0', $2, '[]') RETURNING id`, [s, "b".repeat(64)])).rows[0].id;
    const sc = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, enabled)
                         VALUES ($1, 'Skript', 'script_check', $2::jsonb, 'warning', 3, false) RETURNING id`, [c, JSON.stringify({ versionId: v, intervalMinutes: 15 })])).rows[0].id;
    const patch = (id, body) => fetch(`${base}/api/rmm/checks/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    denied = new Set(["rmm.automation.edit", "rmm.terminal.powershell", "rmm.script.run"]);
    try {
      let res = await patch(check, { customer_id: null });
      assert.equal(res.status, 403, "Behebung auf alle Kunden");
      res = await patch(check, { scope_role: "any-server" });
      assert.equal(res.status, 403, "Geltungsbereich geändert");
      res = await patch(check, { failure_threshold: 1 });
      assert.equal(res.status, 403, "Schwelle verschärft");
      assert.equal((await q(`SELECT customer_id FROM rmm_checks WHERE id = $1`, [check])).rows[0].customer_id, c, "unverändert");
      res = await patch(check, { name: "Spooler neu" });
      assert.equal(res.status, 200, "Umbenennen bleibt frei");
      res = await patch(check, { enabled: false });
      assert.equal(res.status, 200, "Ausschalten bleibt frei");
      res = await patch(check, { enabled: true });
      assert.equal(res.status, 403, "Wiedereinschalten mit Behebung");
      res = await patch(sc, { enabled: true });
      assert.equal(res.status, 403, "Prüfskript einschalten ohne rmm.script.run");
      assert.equal((await q(`SELECT enabled FROM rmm_checks WHERE id = $1`, [sc])).rows[0].enabled, false);
      denied = new Set();
      res = await patch(check, { enabled: true, scope_role: "any-server" });
      assert.equal(res.status, 200, "mit den Rechten wie bisher");
    } finally {
      denied = new Set();
    }
  });

  test("Audit C6: Gruppenregeln mit Zeitplan-Job darauf ändert nur, wer den Job ändern dürfte; Umbenennen bleibt frei", async () => {
    const c = (await q(`INSERT INTO customers (name) VALUES ('Gruppen KG') RETURNING id`)).rows[0].id;
    const rules = { all: [{ field: "name", operator: "contains", value: "WS-01" }] };
    const g = (await q(`INSERT INTO rmm_device_groups (customer_id, name, rules) VALUES ($1, 'Ein PC', $2::jsonb) RETURNING id`, [c, JSON.stringify(rules)])).rows[0].id;
    await q(`INSERT INTO rmm_jobs (customer_id, name, steps, target, schedule, enabled) VALUES ($1, 'Nachts PS', $2::jsonb, $3::jsonb, '{"kind":"daily","time":"02:00"}', true)`,
      [c, JSON.stringify([{ type: "RUN_POWERSHELL", params: { command: "Get-Date" } }]), JSON.stringify({ groupId: g })]);
    const patch = (body) => fetch(`${base}/api/rmm/groups/${g}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const wider = { all: [{ field: "name", operator: "contains", value: "" }] };
    try {
      denied = new Set(["rmm.jobs.edit", "rmm.terminal.powershell"]);
      let res = await patch({ rules: wider });
      assert.equal(res.status, 403);
      assert.match((await res.json()).error, /Nachts PS/);
      denied = new Set(["rmm.terminal.powershell"]);
      res = await patch({ rules: wider });
      assert.equal(res.status, 403, "Schrittrecht fehlt");
      assert.deepEqual((await q(`SELECT rules FROM rmm_device_groups WHERE id = $1`, [g])).rows[0].rules, rules, "unverändert");
      res = await patch({ name: "Ein PC (Büro)" });
      assert.equal(res.status, 200, "Umbenennen bleibt frei");
      denied = new Set();
      res = await patch({ rules: wider });
      assert.equal(res.status, 200, "mit den Rechten wie bisher");
    } finally {
      denied = new Set();
    }
  });

  test("Audit K5: Prüfungen vom Gerät aus verlangen das Werkzeugrecht (Ereignisprotokoll, Netz)", async () => {
    const c = (await q(`INSERT INTO customers (name) VALUES ('Probe KG') RETURNING id`)).rows[0].id;
    const post = (body) => fetch(`${base}/api/rmm/checks`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ severity: "warning", customer_id: c, ...body }) });
    const ev = { name: "Anmeldungen", type: "eventlog_match", params: { log: "System", minCount: 1, minutes: 15 } };
    const ping = { name: "Ping intern", type: "ping_host", params: { host: "10.0.0.1", maxMs: 50 } };
    try {
      denied = new Set(["rmm.eventlog.read", "rmm.network.scan"]);
      let res = await post(ev);
      assert.equal(res.status, 403);
      assert.match((await res.json()).error, /rmm\.eventlog\.read/);
      res = await post(ping);
      assert.equal(res.status, 403);
      assert.match((await res.json()).error, /rmm\.network\.scan/);
      res = await post({ name: "Platte", type: "disk_free_percent", params: { drive: "C:", lessThan: 10 } });
      assert.equal(res.status, 200, "Messwert-Checks wie bisher");
      const disk = (await res.json()).id;
      res = await fetch(`${base}/api/rmm/checks/${disk}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(ping) });
      assert.equal(res.status, 403, "Umstellen auf eine Netz-Prüfung");
      denied = new Set();
      res = await post(ev);
      assert.equal(res.status, 200, "mit dem Recht wie bisher");
    } finally {
      denied = new Set();
    }
  });

  test("Audit K5: Checks für alle Kunden nur mit dem Massenrecht; Ausschalten bleibt frei", async () => {
    const c = (await q(`INSERT INTO customers (name) VALUES ('Global KG') RETURNING id`)).rows[0].id;
    const disk = { name: "Platte überall", type: "disk_free_percent", severity: "warning", params: { drive: "C:", lessThan: 10 } };
    const post = (body) => fetch(`${base}/api/rmm/checks`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const patch = (id, body) => fetch(`${base}/api/rmm/checks/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      denied = new Set(["rmm.mass.unlimited"]);
      let res = await post({ ...disk, customer_id: null });
      assert.equal(res.status, 403);
      assert.match((await res.json()).error, /Massen-Neustarts ohne Obergrenze/);
      res = await post({ ...disk, name: "Platte Kunde", customer_id: c });
      assert.equal(res.status, 200, "kundengebunden wie bisher");
      const own = (await res.json()).id;
      res = await patch(own, { customer_id: null });
      assert.equal(res.status, 403, "auf alle Kunden umstellen");
      denied = new Set();
      res = await post({ ...disk, customer_id: null });
      assert.equal(res.status, 200, "mit dem Recht");
      const global = (await res.json()).id;
      assert.equal((await q(`SELECT updated_by FROM rmm_checks WHERE id = $1`, [global])).rows[0].updated_by, "tester");
      denied = new Set(["rmm.mass.unlimited"]);
      res = await patch(global, { failure_threshold: 3 });
      assert.equal(res.status, 403, "globalen Check ändern");
      res = await patch(global, { enabled: false });
      assert.equal(res.status, 200, "Ausschalten bleibt frei");
      res = await patch(global, { enabled: true });
      assert.equal(res.status, 403, "Wiedereinschalten nicht");
    } finally {
      denied = new Set();
    }
  });

  test("Audit C6: wird eine Gruppe erweitert, wartet ein riskanter Zeitplan-Job darauf in der Bedenkzeit", async () => {
    const rmmHold = require("./lib/rmm-hold");
    rmmHold.configure({ logAudit: async () => {}, pool: db.pool, notify: async () => ({ ok: true }) });
    const c = (await q(`INSERT INTO customers (name) VALUES ('Bedenkzeit Gruppe AG') RETURNING id`)).rows[0].id;
    await q(`INSERT INTO rmm_hold_settings (customer_id, enabled, updated_by) VALUES ($1, true, 'tester')`, [c]);
    for (let i = 1; i <= rmmHold.MASS_LIMIT + 2; i++) await device(c, `BZ-PC-${String(i).padStart(2, "0")}`);
    const narrow = { all: [{ field: "name", operator: "contains", value: "BZ-PC-01" }] };
    const wide = { all: [{ field: "name", operator: "contains", value: "BZ-PC-" }] };
    const g = (await q(`INSERT INTO rmm_device_groups (customer_id, name, rules) VALUES ($1, 'BZ', $2::jsonb) RETURNING id`, [c, JSON.stringify(narrow)])).rows[0].id;
    const job = (await q(`INSERT INTO rmm_jobs (customer_id, name, steps, target, schedule, enabled) VALUES ($1, 'BZ nachts', $2::jsonb, $3::jsonb, '{"kind":"daily","time":"02:00"}', true) RETURNING id`,
      [c, JSON.stringify([{ type: "RUN_POWERSHELL", params: { command: "Get-Date" } }]), JSON.stringify({ groupId: g })])).rows[0].id;
    const manual = (await q(`INSERT INTO rmm_jobs (customer_id, name, steps, target, schedule, enabled) VALUES ($1, 'BZ von Hand', $2::jsonb, $3::jsonb, '{"kind":"manual"}', true) RETURNING id`,
      [c, JSON.stringify([{ type: "RUN_POWERSHELL", params: { command: "Get-Date" } }]), JSON.stringify({ groupId: g })])).rows[0].id;
    const patch = (body) => fetch(`${base}/api/rmm/groups/${g}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const holdOf = async (id) => (await q(`SELECT hold_id FROM rmm_jobs WHERE id = $1`, [id])).rows[0].hold_id;

    let res = await patch({ name: "BZ (umbenannt)" });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).heldJobs, undefined, "Umbenennen hält nichts");
    res = await patch({ rules: wide });
    assert.equal(res.status, 200, "die Gruppe selbst wird gespeichert");
    const body = await res.json();
    assert.deepEqual(body.rules, wide);
    assert.equal(body.heldJobs.length, 1);
    assert.equal(body.heldJobs[0].id, job);
    assert.equal(body.heldJobs[0].held, true);
    const holdId = await holdOf(job);
    assert.ok(holdId, "Job trägt die Bedenkzeit");
    assert.equal(await holdOf(manual), null, "Job nur von Hand bleibt frei");
    const hold = (await q(`SELECT kind, status, job_id, customer_id FROM rmm_holds WHERE id = $1`, [holdId])).rows[0];
    assert.deepEqual({ kind: hold.kind, status: hold.status, job_id: hold.job_id, customer_id: hold.customer_id }, { kind: "job", status: "waiting", job_id: job, customer_id: c });
    // Verkleinern und erneutes Speichern derselben Regeln halten nichts Neues.
    res = await patch({ rules: narrow });
    assert.equal((await res.json()).heldJobs, undefined);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_holds WHERE job_id = $1`, [job])).rows[0].n, 1);
  });
}
