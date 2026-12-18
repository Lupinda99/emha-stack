// DB-Tests für die Automatik „Ereignis → Bedingung → Aktionen“ (Paket P5, Migration 075):
// Routen und Rechte, Kundenbindung, Geheimnisse, Engine (Bedingungen, Abstand/Deckel/Idempotenz,
// Schleifenschutz, Schrittfolge mit Befehlsende, skipped-Gründe, Richtlinie), Trockenlauf.
// Läuft nur mit TEST_DB=1 (siehe test-db.js).
"use strict";
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("automation-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
  const express = require("express");
  const engine = require("./lib/automation-engine");
  const dokuEvents = require("./lib/doku-events");
  const demoCustomers = require("./lib/demo-customers");
  let db, server, base;
  const audit = [];
  const tickets = [];
  const sent = [];
  let perms = new Set();
  const ALL = ["rmm.view", "rmm.automation.edit", "rmm.script.run", "rmm.command.service", "rmm.service.control", "rmm.jobs.edit",
    "rmm.alerts.ack", "rmm.notifications.edit", "doku.write", "rmm.power.wake", "rmm.mass.unlimited"];
  const q = (sql, params) => db.pool.query(sql, params);

  before(async () => {
    db = await freshDb();
    const app = express();
    app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
    app.use(express.json());
    const logAudit = async (_db, e) => { audit.push(e); };
    require("./rmm/automation-routes").register(app, {
      pool: db.pool, logAudit, currentUser: () => "tester@example.com",
      hasPermission: (_req, p) => perms.has(p),
      requirePermission: (_req, res, p) => (perms.has(p) ? true : (res.status(403).json({ error: `Recht fehlt: ${p}` }), false)),
    });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
    engine.configure({
      pool: db.pool, logAudit, baseUrl: "https://doku.example.test",
      groupMembers: async (_db, group) => (await q(`SELECT id FROM general_devices WHERE name = ANY($1::text[])`, [group.rules.names || []])).rows,
      alertTickets: { enabled: () => true, report: async (_db, alert, state) => { tickets.push({ alert, state }); return { ok: true, ticket: { label: `T-${tickets.length}` } }; } },
      notifier: {
        sendTo: async (rule, secret, msg) => { sent.push({ kind: "notify", rule, secret, msg }); return "ok"; },
        guardedPost: async (url, payload, headers) => { sent.push({ kind: "webhook", url, payload, headers }); return 200; },
      },
      stackMail: {},
    });
  });
  after(async () => {
    engine.reset();
    await new Promise((r) => server.close(r));
    await db.drop();
  });
  beforeEach(() => {
    perms = new Set(ALL);
    audit.length = 0;
    tickets.length = 0;
    sent.length = 0;
    demoCustomers.reset();
  });

  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  let seq = 0;
  async function customer(name = "Kunde") {
    seq += 1;
    return (await q(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [`${name} ${seq}`])).rows[0].id;
  }
  async function agent(customerId, { name, role = "windows-workstation", version = "2.7.4" } = {}) {
    seq += 1;
    const hostname = name || `PC-${seq}`;
    const d = (await q(`INSERT INTO general_devices (customer_id, name, os) VALUES ($1, $2, 'Windows 11 Pro') RETURNING id`, [customerId, hostname])).rows[0].id;
    return (await q(
      `INSERT INTO rmm_agents (customer_id, hostname, credential_hash, status, service_mode, agent_version, last_seen_at, last_heartbeat_at, general_device_id, role, mac_address)
       VALUES ($1, $2, $3, 'active', true, $4, now(), now(), $5, $6, '00:11:22:33:44:55') RETURNING *`, [customerId, hostname, `h-${seq}`, version, d, role])).rows[0];
  }
  async function script(customerId = null, parameters = []) {
    const s = (await q(`INSERT INTO rmm_scripts (customer_id, name, language) VALUES ($1, 'Aufräumen', 'powershell') RETURNING id`, [customerId])).rows[0].id;
    return (await q(`INSERT INTO rmm_script_versions (script_id, version, body, sha256, parameters) VALUES ($1, 1, 'Write-Output 1', $2, $3::jsonb) RETURNING *`,
      [s, "a".repeat(64), JSON.stringify(parameters)])).rows[0];
  }
  async function alarm(a, { checkType = "service_running", params = { service: "Spooler" }, title = "Dienst Spooler läuft nicht" } = {}) {
    const check = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold) VALUES ($1, 'C', $2, $3::jsonb, 'error', 1) RETURNING id`,
      [a.customer_id, checkType, JSON.stringify(params)])).rows[0].id;
    return (await q(
      `INSERT INTO rmm_alerts (customer_id, general_device_id, check_id, device_name, title, severity, status)
       VALUES ($1, $2, $3, $4, $5, 'error', 'open') RETURNING *`, [a.customer_id, a.general_device_id, check, a.hostname, title])).rows[0];
  }
  const raised = (a, al, over = {}) => ({
    type: "alarm.raised", eventId: `e-${++seq}`, customerId: a.customer_id, deviceId: a.general_device_id, agentId: null,
    subject: { type: "device", id: String(a.general_device_id) }, data: { alarm: al.title, alarmId: al.id, severity: "error" }, source: "", ...over,
  });
  async function rule(customerId, over = {}) {
    const body = {
      name: "Dienst starten", customerId, trigger: { event: "alarm.raised" },
      conditions: [{ field: "alarm.check_type", op: "equals", value: "service_running" }],
      actions: [{ kind: "create_ticket", params: { title: "Testticket" } }], ...over,
    };
    const r = await call("POST", "/api/rmm/automation/rules", body);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.id;
  }
  const runsOf = async (ruleId) => (await q(`SELECT * FROM rmm_automation_runs WHERE rule_id = $1 ORDER BY id`, [ruleId])).rows;
  const enableFlag = (flag, on = true) => q(
    `INSERT INTO rmm_feature_flags (flag, scope, enabled) VALUES ($1, 'global', $2)
     ON CONFLICT DO NOTHING`, [flag, on]).then(() => q(`UPDATE rmm_feature_flags SET enabled = $2 WHERE flag = $1 AND scope = 'global'`, [flag, on]));

  // --- Migration und Routen ---------------------------------------------------------------------
  test("Migration 075: Tabellen, Spalte am Befehl, UNIQUE (rule_id, event_ref), Deckel als CHECK", async () => {
    const t = (await q(`SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'rmm_automation_%' ORDER BY 1`)).rows.map((r) => r.table_name);
    assert.deepEqual(t, ["rmm_automation_events", "rmm_automation_rules", "rmm_automation_runs"]);
    const col = (await q(`SELECT 1 FROM information_schema.columns WHERE table_name = 'rmm_commands' AND column_name = 'automation_run_id'`)).rows;
    assert.equal(col.length, 1);
    const c = await customer();
    await assert.rejects(q(`INSERT INTO rmm_automation_rules (customer_id, name, trigger, cooldown_minutes) VALUES ($1, 'x', '{"event":"alarm.raised"}', 4)`, [c]));
    await assert.rejects(q(`INSERT INTO rmm_automation_rules (customer_id, name, trigger, max_per_hour) VALUES ($1, 'x', '{"event":"alarm.raised"}', 101)`, [c]));
    const r = (await q(`INSERT INTO rmm_automation_rules (customer_id, name, trigger) VALUES ($1, 'x', '{"event":"alarm.raised"}') RETURNING id`, [c])).rows[0].id;
    await q(`INSERT INTO rmm_automation_runs (rule_id, customer_id, event_type, event_ref) VALUES ($1, $2, 'alarm.raised', 'ref-1')`, [r, c]);
    await assert.rejects(q(`INSERT INTO rmm_automation_runs (rule_id, customer_id, event_type, event_ref) VALUES ($1, $2, 'alarm.raised', 'ref-1')`, [r, c]));
  });

  test("Routen: Lesen mit rmm.view, Schreiben nur mit rmm.automation.edit, Audit ohne Geheimnis", async () => {
    const c = await customer();
    perms = new Set(["rmm.view"]);
    assert.equal((await call("POST", "/api/rmm/automation/rules", { name: "x", customerId: c, trigger: { event: "alarm.raised" }, actions: [{ kind: "create_ticket" }] })).status, 403);
    assert.equal((await call("GET", "/api/rmm/automation/rules")).status, 200);
    perms = new Set();
    assert.equal((await call("GET", "/api/rmm/automation/rules")).status, 403);
    assert.equal((await call("GET", "/api/rmm/automation/meta")).status, 403);
    perms = new Set(ALL);
    const id = await rule(c, { actions: [{ kind: "webhook", secrets: { url: "https://hooks.example.org/geheim-123", token: "tok-geheim" } }] });
    const one = await call("GET", `/api/rmm/automation/rules/${id}`);
    assert.equal(one.status, 200);
    assert.equal(one.body.secret_args, undefined);
    assert.deepEqual(one.body.actions[0].storedSecrets.sort(), ["token", "url"]);
    assert.equal(one.body.actions[0].params.host, "hooks.example.org");
    const blob = JSON.stringify(one.body) + JSON.stringify(audit);
    assert.ok(!blob.includes("geheim-123") && !blob.includes("tok-geheim"), "kein Geheimnis in Antwort oder Audit");
    const row = (await q(`SELECT secret_args, actions FROM rmm_automation_rules WHERE id = $1`, [id])).rows[0];
    assert.ok(row.secret_args && !row.secret_args.includes("geheim"), "verschlüsselt gespeichert");
    assert.ok(!JSON.stringify(row.actions).includes("geheim"));
    assert.equal(audit.find((a) => a.action === "automation-rule-created").entityType, "rmm_automation_rules");
    // Bearbeiten ohne neue Adresse behält sie (gleicher Schlüssel).
    const key = one.body.actions[0].key;
    const upd = await call("PUT", `/api/rmm/automation/rules/${id}`, { name: "Neu", customerId: c, trigger: { event: "alarm.raised" }, actions: [{ key, kind: "webhook", secrets: {} }] });
    assert.equal(upd.status, 200, JSON.stringify(upd.body));
    const again = (await q(`SELECT * FROM rmm_automation_rules WHERE id = $1`, [id])).rows[0];
    assert.equal(engine.openSecrets(again)[key].url, "https://hooks.example.org/geheim-123");
    // Schalter und Löschen
    assert.equal((await call("POST", `/api/rmm/automation/rules/${id}/enabled`, { enabled: false })).body.enabled, false);
    assert.equal((await call("DELETE", `/api/rmm/automation/rules/${id}`)).status, 200);
    assert.equal((await call("GET", `/api/rmm/automation/rules/${id}`)).status, 404);
  });

  test("Rechte je Aktion und „alle Kunden“ nur mit rmm.mass.unlimited", async () => {
    const c = await customer();
    perms = new Set(["rmm.view", "rmm.automation.edit", "rmm.alerts.ack"]);
    const noScript = await call("POST", "/api/rmm/automation/rules", { name: "x", customerId: c, trigger: { event: "alarm.raised" }, actions: [{ kind: "restart_service", params: { service: "Spooler" } }] });
    assert.equal(noScript.status, 403);
    assert.match(noScript.body.error, /rmm\.service\.control/);
    const global = await call("POST", "/api/rmm/automation/rules", { name: "x", trigger: { event: "alarm.raised" }, actions: [{ kind: "create_ticket" }] });
    assert.equal(global.status, 403);
    assert.match(global.body.error, /Massen-Neustarts ohne Obergrenze/);
    perms.add("rmm.mass.unlimited");
    const ok = await call("POST", "/api/rmm/automation/rules", { name: "x", trigger: { event: "alarm.raised" }, actions: [{ kind: "create_ticket" }] });
    assert.equal(ok.status, 201);
    // Ohne das Recht auch nicht ändern oder löschen.
    perms.delete("rmm.mass.unlimited");
    assert.equal((await call("POST", `/api/rmm/automation/rules/${ok.body.id}/enabled`, { enabled: false })).status, 403);
    assert.equal((await call("DELETE", `/api/rmm/automation/rules/${ok.body.id}`)).status, 403);
    // Aufräumen: eine Regel für alle Kunden träfe sonst jeden folgenden Test.
    await q(`DELETE FROM rmm_automation_rules WHERE id = $1`, [ok.body.id]);
  });

  test("Einschalten prüft die Rechte der Aktionen wie Ändern (Review rl-w1); Ausschalten geht immer", async () => {
    const c = await customer();
    const made = await call("POST", "/api/rmm/automation/rules", {
      name: "Dienst", customerId: c, enabled: false, trigger: { event: "alarm.raised" }, actions: [{ kind: "restart_service", params: { service: "Spooler" } }],
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    perms = new Set(["rmm.view", "rmm.automation.edit"]);
    const on = await call("POST", `/api/rmm/automation/rules/${made.body.id}/enabled`, { enabled: true });
    assert.equal(on.status, 403, "ohne rmm.service.control keine Regel mit „Dienst starten“ einschalten");
    assert.match(on.body.error, /rmm\.service\.control/);
    assert.equal((await q(`SELECT enabled FROM rmm_automation_rules WHERE id = $1`, [made.body.id])).rows[0].enabled, false);
    assert.equal((await call("POST", `/api/rmm/automation/rules/${made.body.id}/enabled`, { enabled: false })).status, 200);
    perms = new Set(ALL);
    assert.equal((await call("POST", `/api/rmm/automation/rules/${made.body.id}/enabled`, { enabled: true })).body.enabled, true);
    await q(`DELETE FROM rmm_automation_rules WHERE id = $1`, [made.body.id]);
  });

  test("Audit C1: „Job starten“ verlangt das Recht jedes Job-Schritts — beim Anlegen und beim Einschalten", async () => {
    const c = await customer();
    const job = (await q(
      `INSERT INTO rmm_jobs (customer_id, name, steps, target, schedule) VALUES ($1, 'PS', '[{"type":"RUN_POWERSHELL","params":{"command":"Get-Date"}}]', '{"customerId":${c}}', '{"kind":"manual"}') RETURNING id`,
      [c])).rows[0].id;
    const body = { name: "PS bei Alarm", customerId: c, trigger: { event: "alarm.raised" }, actions: [{ kind: "run_job", params: { jobId: job } }] };
    const denied = await call("POST", "/api/rmm/automation/rules", body);
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.match(denied.body.error, /rmm\.terminal\.powershell/);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_automation_rules WHERE name = 'PS bei Alarm'`)).rows[0].n, 0);
    // Ältere, ausgeschaltete Regel: Einschalten ohne das Schrittrecht → 403.
    const legacy = (await q(
      `INSERT INTO rmm_automation_rules (customer_id, name, trigger, actions, enabled) VALUES ($1, 'Alt PS', '{"event":"alarm.raised"}', $2::jsonb, false) RETURNING id`,
      [c, JSON.stringify([{ key: "abcdef02", kind: "run_job", params: { jobId: job } }])])).rows[0].id;
    const on = await call("POST", `/api/rmm/automation/rules/${legacy}/enabled`, { enabled: true });
    assert.equal(on.status, 403);
    assert.match(on.body.error, /rmm\.terminal\.powershell/);
    // Mit dem Recht geht beides (bisheriges Verhalten).
    perms.add("rmm.terminal.powershell");
    const ok = await call("POST", "/api/rmm/automation/rules", body);
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal((await call("POST", `/api/rmm/automation/rules/${legacy}/enabled`, { enabled: true })).status, 200);
    await q(`DELETE FROM rmm_automation_rules WHERE id = ANY($1::int[])`, [[ok.body.id, legacy]]);
  });

  test("Audit C2: ein ausgeschalteter Job startet nicht über eine Regel (kein Joblauf, Schritt übersprungen)", async () => {
    const c = await customer();
    const a = await agent(c);
    const job = (await q(`INSERT INTO rmm_jobs (customer_id, name, steps, target, schedule) VALUES ($1, 'J', '[]', $2::jsonb, '{"kind":"manual"}') RETURNING id`,
      [c, JSON.stringify({ customerId: c })])).rows[0].id;
    const rid = await rule(c, { actions: [{ kind: "run_job", params: { jobId: job } }] });
    await q(`UPDATE rmm_jobs SET enabled = false, paused_reason = 'Bedenkzeit abgebrochen' WHERE id = $1`, [job]);
    await engine.handleEvent(raised(a, await alarm(a)));
    const [run] = await runsOf(rid);
    assert.equal(run.steps[0].status, "skipped");
    assert.match(run.steps[0].error, /ausgeschaltet/);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_job_runs WHERE job_id = $1`, [job])).rows[0].n, 0);
  });

  test("Kundenbindung: kundeneigenes Skript, fremder Job, fremde Benachrichtigungsregel → abgelehnt", async () => {
    const a = await customer("Eigner");
    const b = await customer("Fremd");
    const v = await script(a);
    const bad = await call("POST", "/api/rmm/automation/rules", { name: "x", customerId: b, trigger: { event: "alarm.raised" }, actions: [{ kind: "run_script", params: { scriptVersionId: v.id } }] });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /kundeneigenes Skript/);
    const job = (await q(`INSERT INTO rmm_jobs (customer_id, name, steps, target, schedule) VALUES ($1, 'J', '[]', '{}', '{"kind":"manual"}') RETURNING id`, [a])).rows[0].id;
    assert.match((await call("POST", "/api/rmm/automation/rules", { name: "x", customerId: b, trigger: { event: "alarm.raised" }, actions: [{ kind: "run_job", params: { jobId: job } }] })).body.error, /kundeneigener Job/);
    const nr = (await q(`INSERT INTO rmm_notification_rules (name, customer_id, channel, recipients) VALUES ('N', $1, 'email', 'techniker') RETURNING id`, [a])).rows[0].id;
    assert.match((await call("POST", "/api/rmm/automation/rules", { name: "x", customerId: b, trigger: { event: "alarm.raised" }, actions: [{ kind: "notify", params: { ruleId: nr } }] })).body.error, /Benachrichtigungsregel/);
    // Freitext statt Bibliotheksversion geht nie.
    assert.equal((await call("POST", "/api/rmm/automation/rules", { name: "x", customerId: a, trigger: { event: "alarm.raised" }, actions: [{ kind: "run_script", params: { command: "Remove-Item C:\\ -Recurse" } }] })).status, 400);
  });

  test("Skript-Aktion: geheime Parameter verschlüsselt je Schlüssel, nicht in actions", async () => {
    const c = await customer();
    const v = await script(c, [{ name: "Pin", type: "secret", required: true }, { name: "Ziel", type: "string", required: false }]);
    const id = await rule(c, { actions: [{ kind: "run_script", params: { scriptVersionId: v.id, args: { Pin: "1234-geheim", Ziel: "C:\\Temp" } } }] });
    const row = (await q(`SELECT * FROM rmm_automation_rules WHERE id = $1`, [id])).rows[0];
    assert.ok(!JSON.stringify(row.actions).includes("1234-geheim"));
    assert.deepEqual(row.actions[0].params.args, { Ziel: "C:\\Temp" });
    assert.equal(row.actions[0].params.sha256, "a".repeat(64));
    assert.deepEqual(engine.openSecrets(row)[row.actions[0].key], { Pin: "1234-geheim" });
    // Fehlender Pflicht-Geheimwert → abgelehnt.
    const miss = await call("POST", "/api/rmm/automation/rules", { name: "x", customerId: c, trigger: { event: "alarm.raised" }, actions: [{ kind: "run_script", params: { scriptVersionId: v.id, args: {} } }] });
    assert.equal(miss.status, 400);
  });

  // --- Engine -----------------------------------------------------------------------------------
  test("Ereignis → Bedingung → Ticket: ein Lauf, Audit beim Start, stabile externe ID", async () => {
    const c = await customer();
    const a = await agent(c);
    const al = await alarm(a);
    const id = await rule(c);
    const out = await engine.handleEvent(raised(a, al));
    assert.equal(out.started, 1);
    const [run] = await runsOf(id);
    assert.equal(run.status, "success");
    assert.equal(run.general_device_id, a.general_device_id);
    assert.equal(run.agent_id, a.id);
    assert.equal(run.steps[0].status, "success");
    assert.equal(run.steps[0].ticket, "T-1");
    assert.equal(tickets[0].alert.ticket_external_id, `automation:${id}:device:${a.general_device_id}`);
    assert.ok(audit.some((e) => e.action === "automation-run-started" && /Ticket anlegen/.test(e.detail)));
    // Bedingung passt nicht → kein Lauf.
    const disk = await alarm(a, { checkType: "disk_free_percent", params: { drive: "C:", lessThan: 10 }, title: "Platte" });
    assert.equal((await engine.handleEvent(raised(a, disk))).started, 0);
    assert.equal((await runsOf(id)).length, 1);
  });

  test("Idempotenz, Abstand je Gerät und Deckel je Regel", async () => {
    const c = await customer();
    const a = await agent(c);
    const b = await agent(c);
    const al = await alarm(a);
    const id = await rule(c, { cooldownMinutes: 5, maxPerHour: 2 });
    await engine.handleEvent(raised(a, al));
    // Dasselbe Ereignis (gleicher Alarm) noch einmal: keine zweite Zeile.
    assert.equal((await engine.handleEvent(raised(a, al))).duplicate, 1);
    // Neuer Alarm am selben Gerät innerhalb des Abstands → skipped mit Grund.
    const al2 = await alarm(a);
    await engine.handleEvent(raised(a, al2));
    let runs = await runsOf(id);
    assert.equal(runs.length, 2);
    assert.equal(runs[1].status, "skipped");
    assert.match(runs[1].reason, /Abstand/);
    // Anderes Gerät: läuft (2. Lauf der Stunde), danach greift der Deckel.
    await engine.handleEvent(raised(b, await alarm(b)));
    const c3 = await agent(c);
    await engine.handleEvent(raised(c3, await alarm(c3)));
    runs = await runsOf(id);
    assert.deepEqual(runs.map((r) => r.status), ["success", "skipped", "success", "skipped"]);
    assert.match(runs[3].reason, /Deckel/);
  });

  test("Schleifenschutz: Ereignisse aus einer Automatik und fremde Arten lösen nichts aus", async () => {
    const c = await customer();
    const a = await agent(c);
    const al = await alarm(a);
    const id = await rule(c);
    assert.equal((await engine.handleEvent(raised(a, al, { source: "automation" }))).ignored, "automation");
    assert.equal((await engine.handleEvent({ ...raised(a, al), type: "credential.viewed" })).ignored, "type");
    assert.equal((await runsOf(id)).length, 0);
    // Über die echte Ereignisquelle: was in asAutomation entsteht, kommt mit source automation an.
    const seen = [];
    const off = dokuEvents.subscribe((ev) => seen.push(ev));
    try {
      await dokuEvents.asAutomation(() => dokuEvents.fromAlerts(db.pool, [{ alertId: al.id, state: "firing" }]));
      await new Promise((r) => setImmediate(r));
      assert.equal(seen[0].source, "automation");
      assert.equal((await engine.handleEvent(seen[0])).ignored, "automation");
    } finally {
      off();
    }
  });

  test("Anbindung: attach() an doku-events — ein Alarmwechsel startet die Regel ohne Polling", async () => {
    const c = await customer();
    const a = await agent(c);
    const al = await alarm(a);
    const id = await rule(c);
    dokuEvents.useForTests({ emitter: null, pool: db.pool });
    const off = engine.attach(dokuEvents);
    try {
      await dokuEvents.fromAlerts(db.pool, [{ alertId: al.id, state: "firing" }]);
      for (let i = 0; i < 50 && !(await runsOf(id)).length; i++) await new Promise((r) => setTimeout(r, 20));
      for (let i = 0; i < 50 && (await runsOf(id))[0]?.status !== "success"; i++) await new Promise((r) => setTimeout(r, 20));
      const [run] = await runsOf(id);
      assert.equal(run.status, "success");
      assert.equal(run.event_ref, `alarm.raised:alarm:${al.id}`);
    } finally {
      off();
    }
  });

  test("Schrittfolge: Dienst starten wartet auf das Befehlsende; Fehlschlag → zweiter Versuch und Ticket (Vorlage 1)", async () => {
    await enableFlag("service_restart_command");
    const c = await customer();
    const a = await agent(c);
    const al = await alarm(a);
    const id = await rule(c, {
      actions: [
        { kind: "restart_service", params: { service: "", mode: "start" } },
        { kind: "restart_service", params: { service: "", mode: "start" }, onlyIf: "previous_failed" },
        { kind: "create_ticket", params: {}, onlyIf: "previous_failed" },
      ],
    });
    await engine.handleEvent(raised(a, al));
    let [run] = await runsOf(id);
    assert.equal(run.status, "running");
    assert.equal(run.steps[0].status, "running");
    let cmd = (await q(`SELECT * FROM rmm_commands WHERE id = $1`, [run.steps[0].commandId])).rows[0];
    assert.equal(cmd.type, "SERVICE_START");
    assert.deepEqual(cmd.params, { service: "Spooler" }, "Dienst aus dem Check des Alarms");
    assert.equal(cmd.source, "automation");
    assert.equal(Number(cmd.automation_run_id), Number(run.id));
    assert.match(cmd.created_by, /^Automatik: /);
    // Befehl scheitert → Hook schaltet weiter: zweiter Start wird eingereiht.
    await q(`UPDATE rmm_commands SET status = 'failed', finished_at = now() WHERE id = $1`, [cmd.id]);
    await engine.onCommandFinished({ ...cmd, status: "failed" });
    [run] = await runsOf(id);
    assert.equal(run.steps[0].status, "failed");
    assert.equal(run.steps[1].status, "running");
    assert.equal(tickets.length, 0, "Ticket erst nach dem zweiten Fehlschlag");
    // Zweiter scheitert ebenfalls; diesmal holt tick() das Ende nach (Hook verpasst).
    cmd = (await q(`SELECT * FROM rmm_commands WHERE id = $1`, [run.steps[1].commandId])).rows[0];
    await q(`UPDATE rmm_commands SET status = 'failed', finished_at = now() WHERE id = $1`, [cmd.id]);
    await q(`UPDATE rmm_automation_runs SET started_at = now() - interval '2 minutes' WHERE id = $1`, [run.id]);
    await engine.tick();
    [run] = await runsOf(id);
    assert.deepEqual(run.steps.map((s) => s.status), ["failed", "failed", "success"]);
    assert.equal(tickets.length, 1);
    assert.equal(run.status, "failed", "der zweite Fehlschlag ist nicht mehr behandelt — das Ticket meldet ihn");
  });

  test("Schrittfolge: erster Start gelingt → Rest übersprungen, Lauf erfolgreich", async () => {
    await enableFlag("service_restart_command");
    const c = await customer();
    const a = await agent(c);
    const id = await rule(c, {
      actions: [
        { kind: "restart_service", params: { service: "Spooler", mode: "start" } },
        { kind: "create_ticket", params: {}, onlyIf: "previous_failed" },
      ],
    });
    await engine.handleEvent(raised(a, await alarm(a)));
    let [run] = await runsOf(id);
    await q(`UPDATE rmm_commands SET status = 'success', finished_at = now() WHERE id = $1`, [run.steps[0].commandId]);
    await engine.onCommandFinished({ id: run.steps[0].commandId, automation_run_id: run.id, status: "success" });
    [run] = await runsOf(id);
    assert.equal(run.status, "success");
    assert.deepEqual(run.steps.map((s) => s.status), ["success", "skipped"]);
    assert.equal(tickets.length, 0);
  });

  test("stop_on_error: nach einem Fehler werden die übrigen Aktionen übersprungen", async () => {
    const c = await customer();
    const a = await agent(c);
    const id = await rule(c, { stopOnError: true, actions: [{ kind: "run_job", params: { jobId: 999999 } }, { kind: "create_ticket", params: {} }] }).catch(() => null);
    assert.equal(id, null, "nicht vorhandener Job wird schon beim Anlegen abgelehnt");
    const job = (await q(`INSERT INTO rmm_jobs (customer_id, name, steps, target, schedule) VALUES ($1, 'J', '[]', '{}', '{"kind":"manual"}') RETURNING id`, [c])).rows[0].id;
    const rid = await rule(c, { stopOnError: true, actions: [{ kind: "run_job", params: { jobId: job } }, { kind: "create_ticket", params: {} }] });
    await q(`DELETE FROM rmm_jobs WHERE id = $1`, [job]);
    await engine.handleEvent(raised(a, await alarm(a)));
    const [run] = await runsOf(rid);
    assert.equal(run.status, "failed");
    assert.deepEqual(run.steps.map((s) => s.status), ["failed", "skipped"]);
    assert.match(run.steps[1].error, /abgebrochen nach Fehler/);
    assert.match(run.reason, /Job/);
  });

  test("Richtlinie lehnt ab → Schritt failed mit Grund (Skripte aus)", async () => {
    const c = await customer();
    await q(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, '{"scriptsEnabled": false}')`, [c]);
    const a = await agent(c);
    const v = await script(c);
    const id = await rule(c, { actions: [{ kind: "run_script", params: { scriptVersionId: v.id } }] });
    await engine.handleEvent(raised(a, await alarm(a)));
    const [run] = await runsOf(id);
    assert.equal(run.status, "failed");
    assert.match(run.steps[0].error, /Richtlinie/);
  });

  test("skipped-Gründe: Wartung (außer „auch in Wartung“), Notaus, Vorfall-Modus", async () => {
    const c = await customer();
    const a = await agent(c);
    const id = await rule(c);
    await q(`INSERT INTO rmm_maintenance (scope, customer_id, general_device_id, ends_at, reason) VALUES ('device', $1, $2, now() + interval '1 hour', 'Umzug')`, [c, a.general_device_id]);
    await engine.handleEvent(raised(a, await alarm(a)));
    let runs = await runsOf(id);
    assert.equal(runs[0].status, "skipped");
    assert.match(runs[0].reason, /Wartung/);
    assert.equal(runs[0].steps[0].status, "skipped");
    assert.equal(tickets.length, 0);
    // „auch in Wartung" → läuft.
    const id2 = await rule(c, { runInMaintenance: true });
    await engine.handleEvent(raised(a, await alarm(a)));
    assert.equal((await runsOf(id2))[0].status, "success");
    await q(`UPDATE rmm_maintenance SET ended_at = now() WHERE customer_id = $1`, [c]);

    // Notaus-Stufe „Skripte und Automatik" für diesen Kunden: die Regel mit Geräte-Aktion wird
    // übersprungen, die reine Ticketregel läuft weiter (Entscheidung Hauptsitzung 2026-10-05).
    const c2 = await customer();
    const b = await agent(c2);
    const id3 = await rule(c2, { actions: [{ kind: "restart_service", params: { service: "Spooler" } }, { kind: "create_ticket", params: {}, onlyIf: "previous_failed" }] });
    const id3b = await rule(c2);
    await q(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('automation_commands', 'customer', $1, false)`, [c2]);
    await engine.handleEvent(raised(b, await alarm(b)));
    runs = await runsOf(id3);
    assert.equal(runs[0].status, "skipped");
    assert.match(runs[0].reason, /Skripte und Automatik.*Geräte-Aktion/);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_commands WHERE agent_id = $1`, [b.id])).rows[0].n, 0, "kein Befehl");
    assert.equal((await runsOf(id3b))[0].status, "success", "reine Ticketregel läuft im Notaus weiter");
    // Notaus „Befehle ausliefern" (beide Stufen): dasselbe Bild.
    const c2b = await customer();
    const b2 = await agent(c2b);
    const id3c = await rule(c2b, { actions: [{ kind: "add_tag", params: { tag: "Notaus" } }] });
    const id3d = await rule(c2b, { actions: [{ kind: "webhook", secrets: { url: "https://hooks.example.org/x" } }] });
    await q(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('agent_commands', 'customer', $1, false)`, [c2b]);
    await engine.handleEvent(raised(b2, await alarm(b2)));
    assert.match((await runsOf(id3c))[0].reason, /Notaus: Befehlsauslieferung angehalten/);
    assert.equal((await runsOf(id3d))[0].status, "success");

    // Vorfall-Modus am Gerät.
    const c3 = await customer();
    const d = await agent(c3);
    const id4 = await rule(c3);
    await q(`INSERT INTO rmm_incidents (customer_id, general_device_id, device_name, kind, status, automation_paused, opened_by) VALUES ($1, $2, 'PC', 'malware', 'open', true, 't')`, [c3, d.general_device_id]);
    await engine.handleEvent(raised(d, await alarm(d)));
    assert.match((await runsOf(id4))[0].reason, /Vorfall/);
  });

  test("Demo-Kunde: nichts nach außen (Ticket/Webhook skipped), interne Aktionen laufen", async () => {
    const c = await customer("Demo");
    await q(`INSERT INTO audit_log (customer_id, entity_type, entity_name, action, detail, actor) VALUES ($1, $2, 'Demo', 'created', '', 'seed-demo')`, [c, demoCustomers.MARKER_TYPE]);
    const a = await agent(c);
    const id = await rule(c, { actions: [
      { kind: "create_ticket", params: {} },
      { kind: "webhook", secrets: { url: "https://hooks.example.org/x" } },
      { kind: "add_tag", params: { tag: "Automatik" } },
    ] });
    await engine.handleEvent(raised(a, await alarm(a)));
    const [run] = await runsOf(id);
    assert.deepEqual(run.steps.map((s) => s.status), ["skipped", "skipped", "success"]);
    assert.match(run.steps[0].error, /Demo-Kunde/);
    assert.equal(tickets.length + sent.length, 0);
    const tags = (await q(`SELECT t.name FROM tag_assignments ta JOIN tags t ON t.id = ta.tag_id WHERE ta.entity_type = 'general_device' AND ta.entity_id = $1`, [a.general_device_id])).rows;
    assert.deepEqual(tags.map((t) => t.name), ["Automatik"]);
  });

  test("Aktionen: Tag entfernen, Wartung über validateWindow, Webhook mit Ereignis+Gerät, Benachrichtigung über Regel", async () => {
    const c = await customer();
    const a = await agent(c);
    const nr = (await q(`INSERT INTO rmm_notification_rules (name, customer_id, channel, recipients) VALUES ('N', $1, 'email', 'techniker') RETURNING id`, [c])).rows[0].id;
    const id = await rule(c, { actions: [
      { kind: "add_tag", params: { tag: "Prüfen" } },
      { kind: "remove_tag", params: { tag: "prüfen" } },
      { kind: "set_maintenance", params: { minutes: 30, reason: "Automatik-Test" } },
      { kind: "webhook", secrets: { url: "https://hooks.example.org/w", token: "abc" } },
      { kind: "notify", params: { ruleId: nr } },
    ] });
    await engine.handleEvent(raised(a, await alarm(a)));
    const [run] = await runsOf(id);
    assert.equal(run.status, "success", JSON.stringify(run.steps));
    const tags = (await q(`SELECT 1 FROM tag_assignments WHERE entity_type = 'general_device' AND entity_id = $1`, [a.general_device_id])).rows;
    assert.equal(tags.length, 0);
    const m = (await q(`SELECT * FROM rmm_maintenance WHERE general_device_id = $1`, [a.general_device_id])).rows[0];
    assert.equal(m.reason, "Automatik-Test");
    assert.match(m.created_by, /^Automatik: /);
    const hook = sent.find((s) => s.kind === "webhook");
    assert.equal(hook.url, "https://hooks.example.org/w");
    assert.equal(hook.headers.Authorization, "Bearer abc");
    assert.equal(hook.payload.event.type, "alarm.raised");
    assert.equal(hook.payload.device.id, a.general_device_id);
    assert.ok(!JSON.stringify(hook.payload).includes("abc"), "Token nicht in der Nutzlast");
    const note = sent.find((s) => s.kind === "notify");
    assert.equal(note.rule.id, nr);
    assert.match(note.msg.title, /^Automatik/);
  });

  test("Bedingungen auf Gerätefeldern: Rolle, Tag, Gruppe, Standort", async () => {
    const c = await customer();
    const a = await agent(c, { name: "SRV-DC", role: "domain-controller" });
    const b = await agent(c, { name: "PC-X" });
    const g = (await q(`INSERT INTO rmm_device_groups (customer_id, name, rules) VALUES ($1, 'Server', $2::jsonb) RETURNING id`, [c, JSON.stringify({ all: [{ field: "name", operator: "contains", value: "SRV" }], names: ["SRV-DC"] })])).rows[0].id;
    const id = await rule(c, { conditions: [{ field: "device.group", op: "equals", value: String(g) }, { field: "device.role", op: "equals", value: "domain-controller" }] });
    await engine.handleEvent(raised(b, await alarm(b)));
    assert.equal((await runsOf(id)).length, 0);
    await engine.handleEvent(raised(a, await alarm(a)));
    assert.equal((await runsOf(id)).length, 1);
  });

  test("Kundenbindung der Engine: Regel eines anderen Kunden läuft nie, Regel für alle Kunden schon", async () => {
    const c = await customer();
    const other = await customer();
    const a = await agent(c);
    const foreign = await rule(other);
    const all = await rule(null);
    await engine.handleEvent(raised(a, await alarm(a)));
    assert.equal((await runsOf(foreign)).length, 0);
    assert.equal((await runsOf(all)).length, 1);
    await q(`UPDATE rmm_automation_rules SET enabled = false WHERE id = $1`, [all]);
  });

  test("Trockenlauf: die letzten Ereignisse, welche gepasst hätten — ohne Aktionen", async () => {
    const c = await customer();
    const a = await agent(c);
    await engine.handleEvent(raised(a, await alarm(a)));
    await engine.handleEvent(raised(a, await alarm(a, { checkType: "disk_free_percent", params: { drive: "C:", lessThan: 10 }, title: "Platte voll" })));
    const before = tickets.length;
    const r = await call("POST", "/api/rmm/automation/dry-run", { customerId: c, trigger: { event: "alarm.raised" }, conditions: [{ field: "alarm.check_type", op: "equals", value: "disk_free_percent" }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.total, 2);
    assert.equal(r.body.matched, 1);
    assert.equal(r.body.items[0].matched, true);
    assert.equal(r.body.items[1].matched, false);
    assert.match(r.body.items[1].why, /Check-Art/);
    assert.equal(tickets.length, before, "keine Aktion");
    assert.equal((await call("POST", "/api/rmm/automation/dry-run", { trigger: { event: "help.requested" } })).status, 400);
  });

  test("Liste: Läufe 24 h, Fehler, letzter Lauf, Notaus-Hinweis; Verlauf je Regel", async () => {
    const c = await customer();
    const a = await agent(c);
    const id = await rule(c);
    await engine.handleEvent(raised(a, await alarm(a)));
    const list = await call("GET", `/api/rmm/automation/rules?customerId=${c}`);
    const item = list.body.items.find((x) => x.id === id);
    assert.equal(item.runs_24h, 1);
    assert.equal(item.failed_24h, 0);
    assert.equal(item.last_status, "success");
    assert.equal(item.actionsText, "Ticket anlegen");
    assert.equal(item.triggerLabel, "Alarm ausgelöst");
    assert.equal(list.body.flagHint, "");
    const runs = await call("GET", `/api/rmm/automation/rules/${id}/runs`);
    assert.equal(runs.body.total, 1);
    assert.equal(runs.body.items[0].steps[0].status, "success");
    assert.equal(runs.body.items[0].eventLabel, "Alarm ausgelöst");
    await enableFlag("automation_commands", false);
    try {
      assert.match((await call("GET", "/api/rmm/automation/rules")).body.flagHint, /Skripte und Automatik/);
    } finally {
      await enableFlag("automation_commands", true);
    }
  });

  test("Vorlagen: Temp-Aufräumen nur mit übernommenem Bibliotheksskript", async () => {
    let meta = (await call("GET", "/api/rmm/automation/meta")).body;
    const disk = () => meta.templates.find((t) => t.id === "disk-cleanup");
    assert.equal(disk().available, false);
    assert.match(disk().hint, /Bibliotheksskript/);
    const s = (await q(`INSERT INTO rmm_scripts (customer_id, name, language, library_id, library_version) VALUES (NULL, 'Temp', 'powershell', 'temp-cleanup', 1) RETURNING id`)).rows[0].id;
    const v = (await q(`INSERT INTO rmm_script_versions (script_id, version, body, sha256, parameters) VALUES ($1, 1, 'x', $2, '[{"name":"Apply","type":"boolean"}]') RETURNING id`, [s, "b".repeat(64)])).rows[0].id;
    meta = (await call("GET", "/api/rmm/automation/meta")).body;
    assert.equal(disk().available, true);
    assert.equal(disk().rule.actions[0].params.scriptVersionId, v);
    assert.equal(meta.templates.length, 3);
  });

  // --- Paket rp-automatik (Review rl-w1, Befunde 4–9 und Bedenkzeit) -----------------------------
  const rmmHold = require("./lib/rmm-hold");
  const holdNotices = [];
  async function fakeRun(ruleId, c, a, steps, status = "running") {
    return (await q(
      `INSERT INTO rmm_automation_runs (rule_id, customer_id, general_device_id, agent_id, event_type, event_ref, status, steps)
       VALUES ($1, $2, $3, $4, 'alarm.raised', $5, $6, $7::jsonb) RETURNING *`,
      [ruleId, c, a.general_device_id, a.id, `test:${++seq}`, status, JSON.stringify(steps)])).rows[0];
  }
  const ruleRow = async (id) => (await q(`SELECT * FROM rmm_automation_rules WHERE id = $1`, [id])).rows[0];
  const runRow = async (id) => (await q(`SELECT * FROM rmm_automation_runs WHERE id = $1`, [id])).rows[0];

  test("Migration 078: Schritt-Schlüssel am Befehl eindeutig je Lauf, Antragsart automation_rule, hold_id an der Regel", async () => {
    const c = await customer();
    const a = await agent(c);
    const id = await rule(c);
    const run = await fakeRun(id, c, a, []);
    const ins = (step) => q(`INSERT INTO rmm_commands (customer_id, agent_id, type, expires_at, automation_run_id, automation_step) VALUES ($1, $2, 'RUN_INVENTORY', now() + interval '1 hour', $3, $4)`, [c, a.id, run.id, step]);
    await ins("k1");
    await assert.rejects(ins("k1"), /idx_commands_automation_step|duplicate/);
    await ins("k2");
    await ins(null);
    await ins(null);
    const h = (await q(`INSERT INTO rmm_holds (customer_id, kind, risk_class, requested_by, hold_until) VALUES ($1, 'automation_rule', 'automation-rule', 't', now()) RETURNING id`, [c])).rows[0].id;
    await q(`UPDATE rmm_automation_rules SET hold_id = $2 WHERE id = $1`, [id, h]);
    await assert.rejects(q(`INSERT INTO rmm_holds (customer_id, kind, risk_class, requested_by, hold_until) VALUES ($1, 'unbekannt', 'x', 't', now())`, [c]));
    await q(`DELETE FROM rmm_holds WHERE id = $1`, [h]);
    assert.equal((await ruleRow(id)).hold_id, null, "ON DELETE SET NULL");
  });

  test("Befund 4: Absturz zwischen Einreihen und Speichern → kein zweiter Befehl (Schlüssel wiedergefunden, sonst genau einmal)", async () => {
    await enableFlag("service_restart_command");
    const c = await customer();
    const a = await agent(c);
    const id = await rule(c, { actions: [{ kind: "restart_service", params: { service: "Spooler" } }, { kind: "webhook", secrets: { url: "https://hooks.example.org/w" } }] });
    const keys = (await ruleRow(id)).actions.map((x) => x.key);
    const step = (i, status) => ({ key: keys[i], kind: i ? "webhook" : "restart_service", label: "x", onlyIf: "always", status });
    // a) Der Befehl kam an, der Schritt blieb auf „sending“: wiederfinden statt neu anlegen.
    let run = await fakeRun(id, c, a, [step(0, "sending"), step(1, "pending")]);
    const cmdId = (await q(`INSERT INTO rmm_commands (customer_id, agent_id, type, params, expires_at, source, automation_run_id, automation_step)
       VALUES ($1, $2, 'SERVICE_START', '{"service":"Spooler"}', now() + interval '1 hour', 'automation', $3, $4) RETURNING id`, [c, a.id, run.id, keys[0]])).rows[0].id;
    await engine.advance(run.id);
    run = await runRow(run.id);
    assert.equal(run.steps[0].status, "running");
    assert.equal(run.steps[0].commandId, cmdId);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_commands WHERE automation_run_id = $1`, [run.id])).rows[0].n, 1);
    // b) Das Einreihen kam nie an: genau ein neuer Befehl mit Schlüssel; ein zweiter Takt legt keinen weiteren an.
    let run2 = await fakeRun(id, c, a, [step(0, "sending"), step(1, "pending")]);
    await engine.advance(run2.id);
    await engine.advance(run2.id);
    const cmds = (await q(`SELECT id, automation_step FROM rmm_commands WHERE automation_run_id = $1`, [run2.id])).rows;
    assert.equal(cmds.length, 1);
    assert.equal(cmds[0].automation_step, keys[0]);
    run2 = await runRow(run2.id);
    assert.equal(run2.steps[0].commandId, cmds[0].id);
    // c) Ein Webhook auf „sending“ ist nicht feststellbar: nicht wiederholen, failed mit Grund.
    sent.length = 0;
    let run3 = await fakeRun(id, c, a, [step(0, "success"), step(1, "sending")]);
    await engine.advance(run3.id);
    run3 = await runRow(run3.id);
    assert.equal(run3.steps[1].status, "failed");
    assert.match(run3.steps[1].error, /nicht wiederholt, damit nichts doppelt passiert/);
    assert.equal(sent.length, 0);
    assert.equal(run3.status, "failed");
    // Neue Läufe tragen den Schlüssel von Anfang an (anderes Gerät — für dieses gilt noch der Abstand).
    const a2 = await agent(c);
    await engine.handleEvent(raised(a2, await alarm(a2)));
    const fresh = (await runsOf(id)).filter((r) => !String(r.event_ref).startsWith("test:"))[0];
    const c1 = (await q(`SELECT automation_step FROM rmm_commands WHERE id = $1`, [fresh.steps[0].commandId])).rows[0];
    assert.equal(c1.automation_step, keys[0]);
  });

  test("Bedenkzeit: Regel mit Geräte-Aktion wartet beim Anlegen, Ändern der Aktionen und Einschalten; reine Ticketregel nicht", async () => {
    rmmHold.configure({ pool: db.pool, notify: async (p) => { holdNotices.push(p); return { ok: true }; }, logAudit: async (_db, e) => { audit.push(e); } });
    holdNotices.length = 0;
    await enableFlag("service_restart_command");
    const c = await customer("Mit Bedenkzeit");
    const a = await agent(c);
    await q(`INSERT INTO rmm_hold_settings (customer_id, enabled) VALUES ($1, true)`, [c]);
    const body = { name: "Dienst", customerId: c, trigger: { event: "alarm.raised" }, actions: [{ kind: "restart_service", params: { service: "Spooler" } }] };
    const r = await call("POST", "/api/rmm/automation/rules", body);
    assert.equal(r.status, 202, JSON.stringify(r.body));
    assert.equal(r.body.held, true);
    assert.match(r.body.message, /Bedenkzeit/);
    const id = r.body.id;
    let row = await ruleRow(id);
    assert.ok(row.hold_id, "gleich MIT hold_id geschrieben");
    const hold = (await q(`SELECT * FROM rmm_holds WHERE id = $1`, [row.hold_id])).rows[0];
    assert.equal(hold.kind, "automation_rule");
    assert.equal(hold.customer_id, c);
    await new Promise((res) => setTimeout(res, 50));
    assert.equal(holdNotices.length, 1);
    assert.deepEqual(holdNotices[0].recipients, { groups: ["admins", "tool-doku"] });
    assert.equal(holdNotices[0].event, "doku.rmm_hold");
    // Während der Bedenkzeit löst nichts die Regel aus; die Liste zeigt den Stand.
    await engine.handleEvent(raised(a, await alarm(a)));
    assert.equal((await runsOf(id)).length, 0);
    const list = (await call("GET", `/api/rmm/automation/rules?customerId=${c}`)).body.items.find((x) => x.id === id);
    assert.ok(list.hold_id && list.hold_until);
    // Reine Ticketregel beim selben Kunden: sofort aktiv.
    assert.equal((await call("POST", "/api/rmm/automation/rules", { ...body, name: "Nur Ticket", actions: [{ kind: "create_ticket" }] })).status, 201);
    // Name ändern hält nicht neu (dieselbe Bedenkzeit bleibt); Aktionen ändern ersetzt sie.
    const key = row.actions[0].key;
    assert.equal((await call("PUT", `/api/rmm/automation/rules/${id}`, { ...body, name: "Dienst neu", actions: [{ key, kind: "restart_service", params: { service: "Spooler" } }] })).status, 200);
    assert.equal((await ruleRow(id)).hold_id, row.hold_id);
    const upd = await call("PUT", `/api/rmm/automation/rules/${id}`, { ...body, actions: [{ key, kind: "restart_service", params: { service: "Spooler", mode: "restart" } }] });
    assert.equal(upd.status, 202);
    const old = (await q(`SELECT status, cancel_reason FROM rmm_holds WHERE id = $1`, [row.hold_id])).rows[0];
    assert.deepEqual(old, { status: "cancelled", cancel_reason: "durch eine neuere Änderung ersetzt" });
    row = await ruleRow(id);
    assert.ok(row.hold_id && row.enabled);
    // Ablauf: freigegeben → läuft.
    await q(`UPDATE rmm_holds SET hold_until = now() - interval '1 second' WHERE id = $1`, [row.hold_id]);
    await rmmHold.releaseDue(db.pool);
    assert.equal((await ruleRow(id)).hold_id, null);
    await engine.handleEvent(raised(a, await alarm(a)));
    assert.equal((await runsOf(id)).length, 1);
    // Ausschalten und wieder einschalten: Einschalten wartet erneut; Ausschalten bricht ab.
    assert.equal((await call("POST", `/api/rmm/automation/rules/${id}/enabled`, { enabled: false })).status, 200);
    const on = await call("POST", `/api/rmm/automation/rules/${id}/enabled`, { enabled: true });
    assert.equal(on.status, 202);
    row = await ruleRow(id);
    assert.ok(row.enabled && row.hold_id);
    assert.equal((await call("POST", `/api/rmm/automation/rules/${id}/enabled`, { enabled: false })).status, 200);
    assert.equal((await q(`SELECT status FROM rmm_holds WHERE id = $1`, [row.hold_id])).rows[0].status, "cancelled");
    assert.equal((await ruleRow(id)).hold_id, null);
    // Abbruch in der Bedenkzeit schaltet die Regel aus.
    assert.equal((await call("POST", `/api/rmm/automation/rules/${id}/enabled`, { enabled: true })).status, 202);
    row = await ruleRow(id);
    const cancelled = await rmmHold.cancelHold(db.pool, row.hold_id, { user: "admin@example.test", reason: "nicht gewollt" });
    assert.equal(cancelled.status, 200);
    row = await ruleRow(id);
    assert.equal(row.enabled, false);
    assert.equal(row.hold_id, null);
    assert.equal(rmmHold.cancelPermission({ kind: "automation_rule" }), "rmm.automation.edit");
    // Kunde ohne Bedenkzeit: sofort; Regel für alle Kunden: wartet, weil ein Kunde die Bedenkzeit an hat.
    const free = await customer("Ohne Bedenkzeit");
    assert.equal((await call("POST", "/api/rmm/automation/rules", { ...body, customerId: free })).status, 201);
    const all = await call("POST", "/api/rmm/automation/rules", { ...body, customerId: null, name: "Alle" });
    assert.equal(all.status, 202);
    // Löschen bricht eine wartende Bedenkzeit ab.
    const allRow = await ruleRow(all.body.id);
    assert.equal((await call("DELETE", `/api/rmm/automation/rules/${all.body.id}`)).status, 200);
    assert.equal((await q(`SELECT status FROM rmm_holds WHERE id = $1`, [allRow.hold_id])).rows[0].status, "cancelled");
    await q(`DELETE FROM rmm_hold_settings WHERE customer_id = $1`, [c]);
  });

  test("Bedenkzeit während eines Laufs: eine gehaltene Fassung führt keine weitere Aktion aus", async () => {
    const c = await customer();
    const a = await agent(c);
    const id = await rule(c, { actions: [{ kind: "create_ticket" }, { kind: "add_tag", params: { tag: "Neu" } }] });
    const keys = (await ruleRow(id)).actions.map((x) => x.key);
    const h = (await q(`INSERT INTO rmm_holds (customer_id, kind, risk_class, requested_by, hold_until) VALUES ($1, 'automation_rule', 'automation-rule', 't', now() + interval '10 minutes') RETURNING id`, [c])).rows[0].id;
    await q(`UPDATE rmm_automation_rules SET hold_id = $2 WHERE id = $1`, [id, h]);
    let run = await fakeRun(id, c, a, [{ key: keys[0], kind: "create_ticket", status: "success" }, { key: keys[1], kind: "add_tag", status: "pending", onlyIf: "always" }]);
    await engine.advance(run.id);
    run = await runRow(run.id);
    assert.equal(run.steps[1].status, "skipped");
    assert.match(run.steps[1].error, /Bedenkzeit/);
    assert.equal((await q(`SELECT count(*)::int AS n FROM tag_assignments WHERE entity_id = $1`, [a.general_device_id])).rows[0].n, 0);
  });

  test("Befund 6: Agent ohne Doku-Gerät — Befehl über die Agent-ID, Tag scheitert mit verständlichem Grund", async () => {
    await enableFlag("service_restart_command");
    const c = await customer();
    const a = await agent(c);
    await q(`UPDATE rmm_agents SET general_device_id = NULL WHERE id = $1`, [a.id]);
    const id = await rule(c, {
      trigger: { event: "patch.failed" }, conditions: [],
      actions: [{ kind: "restart_service", params: { service: "wuauserv" } }, { kind: "add_tag", params: { tag: "Updates kaputt" } }],
    });
    await engine.handleEvent({ type: "patch.failed", eventId: `p-${++seq}`, customerId: c, deviceId: null, agentId: a.id, subject: { type: "agent", id: String(a.id) }, data: { count: 2 }, source: "" });
    let [run] = await runsOf(id);
    assert.ok(run, "Lauf für den Agenten ohne Gerät");
    assert.equal(run.general_device_id, null);
    assert.equal(run.agent_id, a.id);
    assert.equal(run.steps[0].status, "running", run.steps[0].error);
    const cmd = (await q(`SELECT * FROM rmm_commands WHERE id = $1`, [run.steps[0].commandId])).rows[0];
    assert.equal(cmd.agent_id, a.id);
    assert.deepEqual(cmd.params, { service: "wuauserv" });
    await q(`UPDATE rmm_commands SET status = 'success', finished_at = now() WHERE id = $1`, [cmd.id]);
    await engine.onCommandFinished({ ...cmd, status: "success" });
    [run] = await runsOf(id);
    assert.equal(run.steps[0].status, "success");
    assert.equal(run.steps[1].status, "failed");
    assert.match(run.steps[1].error, /braucht ein Gerät in der Doku.*Agent ohne Gerät/);
  });

  test("Befund 7: Neustart-Schleife — Skript braucht 24 h Abstand, Job mit Neustart abgelehnt, ältere Regeln halten die Sperrfrist ein", async () => {
    const c = await customer();
    const a = await agent(c);
    const v = await script(null);
    const base = { name: "Nach Neustart", customerId: c, trigger: { event: "device.rebooted" }, conditions: [] };
    let r = await call("POST", "/api/rmm/automation/rules", { ...base, actions: [{ kind: "run_script", params: { scriptVersionId: v.id } }], cooldownMinutes: 60 });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Schleifenschutz/);
    r = await call("POST", "/api/rmm/automation/rules", { ...base, actions: [{ kind: "run_script", params: { scriptVersionId: v.id } }], cooldownMinutes: 1440 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const job = (await q(`INSERT INTO rmm_jobs (customer_id, name, steps, target, schedule) VALUES ($1, 'Neustart', '[{"type":"REBOOT","params":{}}]', '{}', '{"kind":"manual"}') RETURNING id`, [c])).rows[0].id;
    perms.add("rmm.command.reboot"); // Schrittrecht des Jobs (Audit C1) — geprüft wird hier der Schleifenschutz
    r = await call("POST", "/api/rmm/automation/rules", { ...base, trigger: { event: "device.online" }, actions: [{ kind: "run_job", params: { jobId: job } }], cooldownMinutes: 1440 });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Neustart-Schleife.*Neustart/);
    // Ältere Regel (vor der Prüfung gespeichert, Abstand 60): die Engine hält trotzdem 24 h ein.
    const legacy = (await q(
      `INSERT INTO rmm_automation_rules (customer_id, name, trigger, actions, cooldown_minutes, enabled) VALUES ($1, 'Alt', '{"event":"device.rebooted"}', $2::jsonb, 60, true) RETURNING id`,
      [c, JSON.stringify([{ key: "abcdef01", kind: "run_script", params: { scriptVersionId: v.id, sha256: v.sha256, args: {} }, onlyIf: "always" }])])).rows[0].id;
    await q(`INSERT INTO rmm_automation_runs (rule_id, customer_id, general_device_id, agent_id, event_type, event_ref, status, started_at, finished_at)
             VALUES ($1, $2, $3, $4, 'device.rebooted', 'alt-1', 'success', now() - interval '2 hours', now() - interval '2 hours')`, [legacy, c, a.general_device_id, a.id]);
    await engine.handleEvent({ type: "device.rebooted", eventId: `r-${++seq}`, customerId: c, deviceId: a.general_device_id, agentId: null, subject: { type: "device", id: String(a.general_device_id) }, data: {}, source: "" });
    const runs = (await runsOf(legacy)).filter((x) => x.event_ref !== "alt-1");
    assert.equal(runs[0].status, "skipped");
    assert.match(runs[0].reason, /Schleifenschutz.*24 Stunden/);
    // Einschalten einer solchen älteren Regel wird abgelehnt.
    await q(`UPDATE rmm_automation_rules SET enabled = false WHERE id = $1`, [legacy]);
    const on = await call("POST", `/api/rmm/automation/rules/${legacy}/enabled`, { enabled: true });
    assert.equal(on.status, 400);
    assert.match(on.body.error, /Schleifenschutz/);
  });

  test("Befund 9: Ticket-Anlage mit Wiederholung über die Lauf-Schritte (Abstand, dann Erfolg)", async () => {
    const answers = [{ ok: false, retry: true, error: "tickets antwortet mit HTTP 503" }, { ok: true, ticket: { label: "T-77" } }];
    let calls = 0;
    engine.configure({ alertTickets: { enabled: () => true, report: async () => { calls++; return answers.shift(); }, backoffMs: () => 60000 } });
    try {
      const c = await customer();
      const a = await agent(c);
      const id = await rule(c);
      await engine.handleEvent(raised(a, await alarm(a)));
      let [run] = await runsOf(id);
      assert.equal(run.status, "running");
      assert.equal(run.steps[0].status, "running");
      assert.equal(run.steps[0].attempts, 1);
      assert.ok(Date.parse(run.steps[0].retryAt) > Date.now() + 30000);
      assert.match(run.steps[0].error, /HTTP 503 — neuer Versuch um/);
      await engine.advance(run.id);
      assert.equal(calls, 1, "vor dem Abstand kein zweiter Versuch");
      await q(`UPDATE rmm_automation_runs SET steps = jsonb_set(steps, '{0,retryAt}', to_jsonb(to_char((now() - interval '1 second') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))), started_at = now() - interval '2 minutes' WHERE id = $1`, [run.id]);
      await engine.tick();
      [run] = await runsOf(id);
      assert.equal(calls, 2);
      assert.equal(run.status, "success");
      assert.equal(run.steps[0].ticket, "T-77");
      assert.equal(run.steps[0].retryAt, undefined);
      assert.equal(run.steps[0].error, undefined);
    } finally {
      engine.configure({ alertTickets: { enabled: () => true, report: async (_db, alert, state) => { tickets.push({ alert, state }); return { ok: true, ticket: { label: `T-${tickets.length}` } }; } } });
    }
  });
}
