// Vorfall-Modus gegen eine Wegwerf-Datenbank (Tiefen-Audit A8, P1-1, Szenario 1 „Ransomware-
// Verdacht"): Vorfall öffnen → Beweise + Isolieren (Bibliotheksskripte, erhaltene Serveradressen)
// → kritisches Ticket mit Notfallhandbuch → Automatik aus → Ergebnis des Agenten füllt die
// Zeitleiste → Aufheben → Abschluss. Dazu die Vorlage „Sicherheit" (Prüfskripte aus der
// Bibliothek). Läuft nur mit TEST_DB=1 (test-db.js).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("incident-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
  process.env.DOMAIN = "emha.test";
  process.env.REMOTE_HOST = "remote.emha.test";
  process.env.TICKETS_URL = "http://tickets.test:3000";
  // Seit vf-w3b-auth ist der Pflichten-Client mit Dienst-Schlüssel aktiv: emergency gibt es hier
  // nicht, die Verbindung soll sofort scheitern statt bis zum Zeitlimit zu hängen.
  process.env.EMERGENCY_URL = "http://127.0.0.1:9";
  require("@emha/stack-core/service-auth-testkit").install("doku");
  delete process.env.PUBLIC_BASE_URL;
  delete process.env.INCIDENT_ALLOW_HOSTS;
  const express = require("express");
  const agentApi = require("./rmm/agent-api");
  const commandQueue = require("./rmm/command-queue");
  const alertTickets = require("./lib/alert-tickets");
  let db, server, base;
  const audit = [];
  const ticketCalls = [];
  const remoteRevoked = [];

  before(async () => {
    db = await freshDb();
    const app = express();
    app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
    const channels = agentApi.register(app, {
      pool: db.pool, express, deviceMatch: require("./device-match"),
      logAudit: async (_db, e) => { audit.push(e); },
      syncSuggestions: require("./sync-suggestions"), commandState: require("./rmm/command-state"),
      metrics: { inc() {}, observeRequest() {} }, agentFileInfo: () => null,
    });
    void channels;
    app.use(express.json());
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
    });
    // Ein fester Benutzer; mit Kopfzeile x-deny fehlt ihm genau dieses Recht.
    const sso = {
      pool: db.pool, logAudit: async (_db, e) => { audit.push(e); }, currentUser: () => "anna@example.com", isAdminReq: () => true,
      requirePermission: (req, res, p) => { if (req.headers["x-deny"] === p) { res.status(403).json({ error: "Keine Berechtigung." }); return false; } return true; },
      hasPermission: (req, p) => req.headers["x-deny"] !== p,
    };
    require("./incident-routes").register(app, { ...sso, revokeRemote: (deviceId, actor) => remoteRevoked.push({ deviceId, actor }) });
    require("./rmm/rmm-routes").register(app, sso);
    app.use((err, _req, res, _next) => { res.status(500).json({ error: err.message }); });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
    alertTickets.setFetch(async (url, opts) => {
      ticketCalls.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ ok: true, action: "created", ticket: { id: 9001, label: "T-9001", url: "https://tickets.emha.test/#/tickets/9001" } }) };
    });
  });
  after(async () => {
    alertTickets.setFetch(null);
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const q = (sql, params) => db.pool.query(sql, params);
  const http = (method, url, body, headers = {}) => fetch(base + url, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const agentCall = (method, path, token, body) =>
    fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

  let seq = 0;
  async function setup(name, settings = { scriptsEnabled: true, toolsEnabled: true }) {
    seq += 1;
    const c = (await q(`INSERT INTO customers (name, central_id) VALUES ($1, $2) RETURNING id`, [name, `cust-${seq}`])).rows[0].id;
    const deviceId = (await q(`INSERT INTO general_devices (customer_id, name, machine_guid) VALUES ($1, $2, $3) RETURNING id`, [c, `SRV-FS0${seq}`, `G-${seq}`])).rows[0].id;
    const token = agentApi.newToken();
    await q(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash) VALUES ($1, 'p', $2)`, [c, agentApi.sha256(token)]);
    const enrolled = await (await agentCall("POST", "/api/agent/v1/enroll", token, { hostname: `SRV-FS0${seq}`, machineGuid: `G-${seq}`, smbiosUuid: `U-${seq}` })).json();
    await agentCall("POST", "/api/agent/v1/heartbeat", enrolled.credential, { agentVersion: "2.6.0", serviceMode: true });
    await q(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, $2)`, [c, JSON.stringify(settings)]);
    const agent = (await q(`SELECT * FROM rmm_agents WHERE id = $1`, [enrolled.agentId])).rows[0];
    assert.equal(agent.general_device_id, deviceId, "Agent hängt am Gerät");
    return { customerId: c, deviceId, name: `SRV-FS0${seq}`, agent, credential: enrolled.credential };
  }

  // Der Agent meldet ein Ergebnis (wie echt: erst zugestellt, dann fertig).
  async function agentResult(credential, commandId, status, output, data) {
    await q(`UPDATE rmm_commands SET status = 'delivered', delivered_at = now() WHERE id = $1 AND status = 'queued'`, [commandId]);
    const r = await agentCall("POST", `/api/agent/v1/commands/${commandId}/result`, credential,
      { resultId: `r-${commandId}-${status}`, status, exitCode: status === "success" ? 0 : status === "warning" ? 1 : 2, output, ...(data ? { data } : {}) });
    assert.equal(r.status, 200, await r.text());
  }

  test("Szenario 1: Vorfall öffnen isoliert (Server bleibt erreichbar), sichert Beweise, legt ein kritisches Ticket an", async () => {
    const s = await setup("Kanzlei Ransom");
    // Ohne eigenes Recht nichts.
    assert.equal((await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.name }, { "x-deny": "rmm.incident" })).status, 403);
    // Bestätigung: Gerätename.
    const wrong = await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: "SRV-FALSCH" });
    assert.equal(wrong.status, 400);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_incidents`)).rows[0].n, 0);

    const r = await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.name.toLowerCase(), summary: "Dateien auf F: heißen *.locked" });
    assert.equal(r.status, 201, await r.clone().text());
    const { id, notes } = await r.json();
    assert.deepEqual(notes, []);
    const inc = (await q(`SELECT * FROM rmm_incidents WHERE id = $1`, [id])).rows[0];
    assert.equal(inc.isolation, "requested");
    assert.equal(inc.automation_paused, true);
    assert.equal(inc.ticket_label, "T-9001");

    const cmds = (await q(`SELECT c.*, v.script_id FROM rmm_commands c LEFT JOIN rmm_script_versions v ON v.id = c.script_version_id WHERE c.agent_id = $1 ORDER BY c.created_at, c.id`, [s.agent.id])).rows;
    assert.ok(cmds.every((c) => c.source === "incident"), "alle Befehle des Vorfalls tragen source incident");
    assert.deepEqual(cmds.map((c) => c.type).sort(), ["EVENTLOG_QUERY", "EVENTLOG_QUERY", "EVENTLOG_QUERY", "PROCESS_LIST", "RUN_SCRIPT", "RUN_SCRIPT"]);
    const libOf = async (c) => (await q(`SELECT library_id, customer_id FROM rmm_scripts WHERE id = $1`, [c.script_id])).rows[0];
    const scriptsRun = await Promise.all(cmds.filter((c) => c.type === "RUN_SCRIPT").map(async (c) => ({ c, lib: await libOf(c) })));
    const iso = scriptsRun.find((x) => x.lib.library_id === "isolate-device");
    assert.ok(iso, "Isolier-Skript aus der Bibliothek");
    assert.equal(iso.lib.customer_id, null, "global übernommen");
    assert.deepEqual(iso.c.params.args, { Apply: true, AllowHosts: "doku.emha.test,remote.emha.test", StopShares: true, TestPort: 443, DeadmanHours: 24 });
    assert.ok(scriptsRun.some((x) => x.lib.library_id === "incident-snapshot"));

    // Alarm + Ticket: kritisch, mit Notfallhandbuch-Link.
    const alert = (await q(`SELECT * FROM rmm_alerts WHERE id = $1`, [inc.alert_id])).rows[0];
    assert.equal(alert.kind, "incident");
    assert.equal(alert.severity, "critical");
    assert.equal(ticketCalls.length, 1);
    assert.equal(ticketCalls[0].severity, "critical");
    assert.match(ticketCalls[0].text, /https:\/\/emergency\.emha\.test\/\?customer=cust-1/);
    assert.match(ticketCalls[0].text, /#\/rmm\/vorfaelle\//);

    // Zweiter Vorfall am selben Gerät: 409 mit Verweis.
    const again = await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.name });
    assert.equal(again.status, 409);
    assert.equal((await again.json()).id, id);

    // Automatik angehalten, Werkzeuge von Hand nicht.
    const job = await commandQueue.enqueue(db.pool, { agent: s.agent, type: "RUN_INVENTORY", params: {}, createdBy: "Job", source: "job" });
    assert.match(job.error, /Vorfall-Modus/);
    const patch = await commandQueue.enqueue(db.pool, { agent: s.agent, type: "PATCH_SCAN", params: {}, createdBy: "Patch", source: "patch" });
    assert.match(patch.error, /Vorfall-Modus/);
    const manual = await commandQueue.enqueue(db.pool, { agent: s.agent, type: "RUN_INVENTORY", params: {}, createdBy: "anna", source: "manual" });
    assert.ok(manual.id, manual.error);

    // Banner in der Geräteakte.
    const banner = await (await http("GET", `/api/devices/${s.deviceId}/incident`)).json();
    assert.equal(banner.incident.id, id);
    assert.equal(banner.incident.isolationLabel, "Isolierung beauftragt");
  });

  test("Szenario 1 komplett: isolieren → Beweise → aufheben → abschließen, Automatik wieder an", async () => {
    const s = await setup("Praxis Verdacht");
    const { id } = await (await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.name, ticket: false })).json();
    const events = async () => (await q(`SELECT * FROM rmm_incident_events WHERE incident_id = $1 ORDER BY id`, [id])).rows;
    const cmdOf = async (role) => (await events()).find((e) => e.role === role).command_id;

    await agentResult(s.credential, await cmdOf("isolate"), "success", "ERGEBNIS: Geraet isoliert - erreichbar nur noch 203.0.113.10\n\nDetails:");
    let inc = (await q(`SELECT * FROM rmm_incidents WHERE id = $1`, [id])).rows[0];
    assert.equal(inc.isolation, "isolated");
    assert.ok(inc.isolated_at);
    await agentResult(s.credential, await cmdOf("processes"), "success", "", { processes: [{ pid: 4242, name: "evil.exe", path: "C:\\Users\\Public\\evil.exe" }] });
    await agentResult(s.credential, await cmdOf("snapshot"), "warning", "ERGEBNIS: Auffaellig: 3 moegliche Erpresserschreiben");

    const detail = await (await http("GET", `/api/rmm/incidents/${id}`)).json();
    const iso = detail.timeline.find((t) => t.kind === "isolation");
    assert.equal(iso.title, "isoliert");
    const proc = detail.timeline.find((t) => t.role === "processes");
    assert.equal(proc.status, "success");
    assert.equal(proc.hasData, true);
    const ev = await (await http("GET", `/api/rmm/incidents/${id}/evidence/${proc.id.slice(1)}`)).json();
    assert.equal(ev.data.result.processes[0].name, "evil.exe", "Beweis kopiert — überlebt das Leeren von rmm_commands.result");
    await q(`UPDATE rmm_commands SET result = NULL`);
    assert.equal((await (await http("GET", `/api/rmm/incidents/${id}/evidence/${proc.id.slice(1)}`)).json()).data.result.processes[0].pid, 4242);
    assert.equal(detail.timeline.find((t) => t.role === "snapshot").status, "warning");

    // Abschluss verlangt Aufheben (oder ausdrücklich isoliert lassen).
    assert.equal((await http("POST", `/api/rmm/incidents/${id}/close`, { note: "Fehlalarm" })).status, 409);
    assert.equal((await http("POST", `/api/rmm/incidents/${id}/release`, {})).status, 200);
    const rel = (await events()).find((e) => e.role === "release");
    const relCmd = (await q(`SELECT c.params, s.library_id FROM rmm_commands c JOIN rmm_script_versions v ON v.id = c.script_version_id JOIN rmm_scripts s ON s.id = v.script_id WHERE c.id = $1`, [rel.command_id])).rows[0];
    assert.equal(relCmd.library_id, "unisolate-device");
    assert.deepEqual(relCmd.params.args, { Apply: true });
    await agentResult(s.credential, rel.command_id, "success", "ERGEBNIS: Isolierung aufgehoben");
    inc = (await q(`SELECT * FROM rmm_incidents WHERE id = $1`, [id])).rows[0];
    assert.equal(inc.isolation, "released");

    assert.equal((await http("POST", `/api/rmm/incidents/${id}/close`, { note: "" })).status, 400);
    assert.equal((await http("POST", `/api/rmm/incidents/${id}/close`, { note: "Fehlalarm: Backup-Software benennt um" })).status, 200);
    inc = (await q(`SELECT * FROM rmm_incidents WHERE id = $1`, [id])).rows[0];
    assert.equal(inc.status, "closed");
    assert.equal(inc.automation_paused, false);
    assert.equal((await q(`SELECT status FROM rmm_alerts WHERE id = $1`, [inc.alert_id])).rows[0].status, "resolved");
    const job = await commandQueue.enqueue(db.pool, { agent: s.agent, type: "RUN_INVENTORY", params: {}, createdBy: "Job", source: "job" });
    assert.ok(job.id, "Automatik läuft nach dem Abschluss wieder");
    assert.ok(audit.some((a) => a.action === "incident-opened") && audit.some((a) => a.action === "incident-closed") && audit.some((a) => a.action === "incident-isolated"));
    // Nach dem Abschluss keine Aktionen mehr.
    assert.equal((await http("POST", `/api/rmm/incidents/${id}/isolate`, {})).status, 409);
  });

  test("Gescheiterte Isolierung (Selbsttest nahm zurück) steht als gescheitert da", async () => {
    const s = await setup("Firma Proxy");
    const { id } = await (await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.name, ticket: false, snapshot: false })).json();
    const e = (await q(`SELECT command_id FROM rmm_incident_events WHERE incident_id = $1 AND role = 'isolate'`, [id])).rows[0];
    await agentResult(s.credential, e.command_id, "failed", "ERGEBNIS: Isolierung ZURUECKGENOMMEN - Server danach nicht mehr erreichbar");
    const inc = (await q(`SELECT isolation FROM rmm_incidents WHERE id = $1`, [id])).rows[0];
    assert.equal(inc.isolation, "failed");
    // Erneut versuchen, diesmal mit Proxy.
    const again = await http("POST", `/api/rmm/incidents/${id}/isolate`, { extraHosts: "proxy.firma.local" });
    assert.equal(again.status, 200);
    const last = (await q(`SELECT c.params FROM rmm_incident_events e JOIN rmm_commands c ON c.id = e.command_id WHERE e.incident_id = $1 AND e.role = 'isolate' ORDER BY e.id DESC LIMIT 1`, [id])).rows[0];
    assert.equal(last.params.args.AllowHosts, "doku.emha.test,remote.emha.test,proxy.firma.local");
  });

  test("Gerät aus: verfallener Isolier-Befehl gilt als gescheitert (ohne DB-Schreiben im GET); Beweise nur mit rmm.incident", async () => {
    const s = await setup("Gerät aus");
    const { id } = await (await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.name, ticket: false })).json();
    await q(`UPDATE rmm_commands SET status = 'expired', finished_at = now() WHERE agent_id = $1`, [s.agent.id]);
    const before = (await q(`SELECT isolation, (SELECT count(*)::int FROM rmm_incident_events WHERE incident_id = $1) AS n FROM rmm_incidents WHERE id = $1`, [id])).rows[0];
    const d = await (await http("GET", `/api/rmm/incidents/${id}`)).json();
    assert.equal(d.incident.isolation, "failed");
    const after = (await q(`SELECT isolation, (SELECT count(*)::int FROM rmm_incident_events WHERE incident_id = $1) AS n FROM rmm_incidents WHERE id = $1`, [id])).rows[0];
    assert.deepEqual(after, before, "GET schreibt nichts");
    assert.equal(before.isolation, "requested");
    // Erneut isolieren geht, weil der wirksame Stand „gescheitert" ist.
    assert.equal((await http("POST", `/api/rmm/incidents/${id}/isolate`, {})).status, 200);
    assert.equal(d.timeline.find((t) => t.role === "processes").status, "expired");
    // Beweise lesen: rmm.incident oder Prozesse ansehen.
    const ev = (await q(`SELECT id FROM rmm_incident_events WHERE incident_id = $1 LIMIT 1`, [id])).rows[0];
    await q(`UPDATE rmm_incident_events SET data = '{"output":"x"}' WHERE id = $1`, [ev.id]);
    assert.equal((await http("GET", `/api/rmm/incidents/${id}/evidence/${ev.id}`)).status, 200);
    const denied = await fetch(`${base}/api/rmm/incidents/${id}/evidence/${ev.id}`, { headers: { "x-deny": "rmm.incident" } });
    assert.equal(denied.status, 403, "ohne rmm.incident keine Beweise");
  });

  test("Notaus „Skripte und Automatik“ aktiv: Vorfall-Befehle werden als Ausnahme zugestellt, mit Hinweis", async () => {
    const s = await setup("Notaus-Kunde");
    await q(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('automation_commands', 'customer', $1, false)`, [s.customerId]);
    const r = await (await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.name, ticket: false })).json();
    assert.match(r.notes.join(" "), /Notaus aktiv .*Ausnahme/);
    // Ein normales Skript von Hand stünde jetzt still; die Vorfall-Befehle kommen an.
    const man = await commandQueue.enqueue(db.pool, { agent: s.agent, type: "RUN_INVENTORY", params: {}, createdBy: "anna" });
    assert.ok(man.id);
    const got = await (await agentCall("GET", "/api/agent/v1/commands", s.credential)).json();
    const types = got.commands.map((c) => c.type).sort();
    assert.ok(types.includes("RUN_SCRIPT"), "Isolieren/Snapshot trotz Notaus-Stufe zugestellt");
    assert.ok(types.includes("EVENTLOG_QUERY"));
    // Vor-Ort-Rücknahme-Skript: nur mit rmm.incident, Apply gesetzt.
    const dl = await http("GET", "/api/rmm/incidents/rollback-script");
    assert.equal(dl.status, 200);
    const text = await dl.text();
    assert.match(text, /\$Apply = \$true/);
    assert.match(text, /Remove-NetFirewallRule/);
    assert.equal((await http("GET", "/api/rmm/incidents/rollback-script", undefined, { "x-deny": "rmm.incident" })).status, 403);
  });

  test("Ohne Skript-Richtlinie: klarer Hinweis statt stiller Fehlschlag, Ticket trotzdem", async () => {
    const s = await setup("Ohne Skripte", { scriptsEnabled: false });
    const r = await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.name });
    assert.equal(r.status, 201);
    const out = await r.json();
    assert.match(out.notes.join(" "), /scriptsEnabled/);
    const inc = (await q(`SELECT * FROM rmm_incidents WHERE id = $1`, [out.id])).rows[0];
    assert.equal(inc.isolation, "failed");
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_commands WHERE agent_id = $1 AND type = 'RUN_SCRIPT'`, [s.agent.id])).rows[0].n, 0);
    assert.equal(inc.ticket_label, "T-9001");
    const prep = await (await http("GET", `/api/devices/${s.deviceId}/incident`)).json();
    assert.equal(prep.incident.id, out.id);
  });

  test("Vorlage „Sicherheit“: Prüfskripte werden aus der Bibliothek übernommen, Bedrohung mit Ticket, idempotent", async () => {
    const s = await setup("Vorlagenkunde");
    const r = await http("POST", "/api/rmm/check-templates/security/apply", { customer_id: s.customerId });
    assert.equal(r.status, 200, await r.clone().text());
    const out = await r.json();
    assert.equal(out.created, 10);
    const rows = (await q(`SELECT * FROM rmm_checks WHERE customer_id = $1 ORDER BY id`, [s.customerId])).rows;
    const av = rows.find((c) => c.template_key === "sec-av-status");
    const v = (await q(`SELECT s.library_id, s.customer_id FROM rmm_script_versions v JOIN rmm_scripts s ON s.id = v.script_id WHERE v.id = $1`, [av.params.versionId])).rows[0];
    assert.deepEqual(v, { library_id: "defender-status-check", customer_id: null });
    assert.equal(rows.find((c) => c.template_key === "sec-defender-threat").ticket_mode, "always");
    assert.equal(rows.find((c) => c.template_key === "sec-defender-off").ticket_mode, "inherit");
    assert.equal((await (await http("POST", "/api/rmm/check-templates/security/apply", { customer_id: s.customerId })).json()).created, 0);
    // Backup-Vorlage nutzt dasselbe globale Übernahme-Verfahren, ohne neue Skriptkopien anzulegen.
    const b = await (await http("POST", "/api/rmm/check-templates/backup/apply", { customer_id: s.customerId })).json();
    assert.equal(b.created, 6);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_scripts WHERE library_id = 'defender-status-check'`)).rows[0].n, 1);
  });

  // --- Re-Audit R1: Vorfall konsequent (S3) -------------------------------------------------------

  // Ein Befehl, wie ihn ein Zeitplan kurz vor dem Vorfall angelegt hätte (ohne die Prüfung beim Anlegen).
  const rawCommand = async (s, type, source) => (await q(
    `INSERT INTO rmm_commands (customer_id, agent_id, type, params, created_by, expires_at, source)
     VALUES ($1, $2, $3, '{}', 'Zeitplan', now() + interval '1 hour', $4) RETURNING id`, [s.customerId, s.agent.id, type, source])).rows[0].id;
  const statusOf = async (id) => (await q(`SELECT status FROM rmm_commands WHERE id = $1`, [id])).rows[0].status;
  const heartbeat = async (s) => (await agentCall("POST", "/api/agent/v1/heartbeat", s.credential, { agentVersion: "2.6.0", serviceMode: true })).json();

  test("N3: Vorfall storniert wartende Automatik und hält Eingereihtes auch beim Ausliefern zurück", async () => {
    const s = await setup("Automatik-Kunde");
    const before = await commandQueue.enqueue(db.pool, { agent: s.agent, type: "RUN_INVENTORY", params: {}, createdBy: "Job", source: "job" });
    assert.ok(before.id, before.error);
    const r = await (await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.name, ticket: false, snapshot: false, isolate: false })).json();
    assert.equal(await statusOf(before.id), "cancelled", "wartender Job-Befehl beim Öffnen storniert");
    const ev = (await q(`SELECT title FROM rmm_incident_events WHERE incident_id = $1 AND kind = 'automation'`, [r.id])).rows.map((e) => e.title);
    assert.ok(ev.some((t) => /1 wartender Automatik-Befehl storniert/.test(t)), ev.join(" | "));

    // Ein Befehl, der zwischen Prüfung und Öffnen noch eingereiht wurde (Zeitplan, Wartungsfenster):
    const late = await rawCommand(s, "PATCH_SCAN", "patch");
    const hand = await commandQueue.enqueue(db.pool, { agent: s.agent, type: "RUN_INVENTORY", params: {}, createdBy: "anna", source: "manual" });
    const got = await (await agentCall("GET", "/api/agent/v1/commands", s.credential)).json();
    assert.ok(got.commands.some((c) => c.id === hand.id), "der Handbefehl geht raus");
    assert.ok(!got.commands.some((c) => c.id === late), "die Automatik nicht");
    assert.equal(await statusOf(late), "queued", "Automatik bleibt liegen");

    // Automatik wieder an → Zustellung geht weiter.
    assert.equal((await http("POST", `/api/rmm/incidents/${r.id}/automation`, { paused: false })).status, 200);
    const later = await (await agentCall("GET", "/api/agent/v1/commands", s.credential)).json();
    assert.ok(later.commands.some((c) => c.id === late));
  });

  test("N13: Agent in Quarantäne lässt sich isolieren und Beweise sichern — nur Vorfall-Befehle kommen an", async () => {
    const s = await setup("Quarantäne-Kunde");
    await q(`UPDATE rmm_agents SET status = 'quarantined' WHERE id = $1`, [s.agent.id]);
    const stale = await rawCommand(s, "RUN_INVENTORY", "manual");
    assert.equal((await heartbeat(s)).quarantined, true, "ohne Vorfall-Befehl bleibt die Quarantäne");

    const prep = await (await http("GET", `/api/devices/${s.deviceId}/incident`)).json();
    assert.equal(prep.prepare.scripts, true, "Isolieren angeboten");
    assert.match(prep.prepare.haltNote, /Quarantäne/);
    const r = await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.name, ticket: false });
    assert.equal(r.status, 201);
    const { id } = await r.json();
    const incCmds = (await q(`SELECT id FROM rmm_commands WHERE agent_id = $1 AND source = 'incident'`, [s.agent.id])).rows.map((x) => x.id);
    assert.equal(incCmds.length, 6, "Isolieren, Snapshot und vier Werkzeuge");
    // Von Hand geht an einen Agenten in Quarantäne weiterhin nichts.
    assert.match((await commandQueue.enqueue(db.pool, { agent: { ...s.agent, status: "quarantined" }, type: "RUN_INVENTORY", params: {}, createdBy: "anna" })).error, /in Quarantäne/);

    const hb = await heartbeat(s);
    assert.equal(hb.quarantined, false, "Heartbeat lässt den Agenten abfragen");
    assert.equal(hb.agentQuarantined, false);
    const got = await (await agentCall("GET", "/api/agent/v1/commands", s.credential)).json();
    assert.deepEqual(got.commands.map((c) => c.id).sort(), [...incCmds].sort());
    assert.equal(await statusOf(stale), "queued", "anderes bleibt in der Quarantäne liegen");
    const iso = (await q(`SELECT command_id FROM rmm_incident_events WHERE incident_id = $1 AND role = 'isolate'`, [id])).rows[0].command_id;
    await agentResult(s.credential, iso, "success", "ERGEBNIS: Geraet isoliert");
    assert.equal((await q(`SELECT isolation FROM rmm_incidents WHERE id = $1`, [id])).rows[0].isolation, "isolated");
    // Alles erledigt → wieder Quarantäne.
    await q(`UPDATE rmm_commands SET status = 'success', finished_at = now() WHERE agent_id = $1 AND source = 'incident' AND status IN ('queued', 'delivered')`, [s.agent.id]);
    assert.equal((await heartbeat(s)).quarantined, true);
    assert.equal((await q(`SELECT status FROM rmm_agents WHERE id = $1`, [s.agent.id])).rows[0].status, "quarantined", "Quarantäne nie still aufgehoben");
  });

  test("N13: ein Agent, der auf Freigabe wartet, bekommt auch im Vorfall nichts", async () => {
    const s = await setup("Freigabe-Kunde");
    await q(`UPDATE rmm_agents SET status = 'quarantined', approval_pending_at = now() WHERE id = $1`, [s.agent.id]);
    const prep = await (await http("GET", `/api/devices/${s.deviceId}/incident`)).json();
    assert.equal(prep.prepare.scripts, false);
    assert.match(prep.prepare.reason, /wartet auf Freigabe/);
    const out = await (await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.name, ticket: false })).json();
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_commands WHERE agent_id = $1`, [s.agent.id])).rows[0].n, 0);
    assert.equal((await q(`SELECT isolation FROM rmm_incidents WHERE id = $1`, [out.id])).rows[0].isolation, "failed");
    assert.equal((await heartbeat(s)).quarantined, true);
  });

  test("Totmannschalter: Vorgabe 24 h, abschaltbar (0), Grenze 168 h — auch beim erneuten Isolieren", async () => {
    const s = await setup("Totmann-Kunde");
    assert.equal((await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.name, ticket: false, deadmanHours: 200 })).status, 400);
    const { id } = await (await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.name, ticket: false, snapshot: false, deadmanHours: 0 })).json();
    const argsOf = async () => (await q(`SELECT c.params FROM rmm_incident_events e JOIN rmm_commands c ON c.id = e.command_id
      WHERE e.incident_id = $1 AND e.role = 'isolate' ORDER BY e.id DESC LIMIT 1`, [id])).rows[0].params.args;
    assert.equal((await argsOf()).DeadmanHours, 0);
    const e = (await q(`SELECT command_id FROM rmm_incident_events WHERE incident_id = $1 AND role = 'isolate'`, [id])).rows[0];
    // Exit 1 = isoliert, nur der Totmannschalter ließ sich nicht einrichten.
    await agentResult(s.credential, e.command_id, "warning", "ERGEBNIS: Geraet isoliert - HINWEIS: Totmannschalter nicht eingerichtet");
    assert.equal((await q(`SELECT isolation FROM rmm_incidents WHERE id = $1`, [id])).rows[0].isolation, "isolated");
    await q(`UPDATE rmm_incidents SET isolation = 'failed' WHERE id = $1`, [id]);
    assert.equal((await http("POST", `/api/rmm/incidents/${id}/isolate`, { deadmanHours: "abc" })).status, 400);
    assert.equal((await http("POST", `/api/rmm/incidents/${id}/isolate`, { deadmanHours: 12 })).status, 200);
    assert.equal((await argsOf()).DeadmanHours, 12);
  });

  test("N9: Abschluss des Vorfalls meldet dem Ticket den Ausgang (resolved mit Notiz)", async () => {
    const s = await setup("Ticket-Kunde");
    const { id } = await (await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.name, isolate: false, snapshot: false })).json();
    const n = ticketCalls.length;
    assert.equal((await http("POST", `/api/rmm/incidents/${id}/close`, { note: "Fehlalarm, Backup benennt um" })).status, 200);
    const sent = ticketCalls.slice(n);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].state, "resolved");
    assert.match(sent[0].note, /Vorfall abgeschlossen von anna@example\.com: Fehlalarm/);
  });

  test("Review S5: Vorfall öffnen entzieht die Fernsteuerung am Gerät", async () => {
    const s = await setup("Fernsteuer-Kunde");
    const n = remoteRevoked.length;
    await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.name, ticket: false, snapshot: false, isolate: false });
    assert.deepEqual(remoteRevoked.slice(n), [{ deviceId: s.deviceId, actor: "anna@example.com" }]);
  });

  test("Review M: Stand vor Ort prüfen — der Totmannschalter hat aufgehoben → Zeitleiste und Stand; nach Stille automatisch", async () => {
    const s = await setup("Totmann-Rückmeldung");
    const { id } = await (await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.name, ticket: false, snapshot: false })).json();
    const iso = (await q(`SELECT command_id FROM rmm_incident_events WHERE incident_id = $1 AND role = 'isolate'`, [id])).rows[0].command_id;
    await agentResult(s.credential, iso, "success", "ERGEBNIS: Geraet isoliert");
    assert.equal((await http("POST", `/api/rmm/incidents/${id}/verify`, {})).status, 200);
    const ev = (await q(`SELECT e.command_id, c.params FROM rmm_incident_events e JOIN rmm_commands c ON c.id = e.command_id WHERE e.incident_id = $1 AND e.role = 'verify'`, [id])).rows[0];
    assert.deepEqual(ev.params.args, { Apply: false }, "nur lesen, nichts ändern");
    await agentResult(s.credential, ev.command_id, "warning", "ERGEBNIS: Geraet ist nicht isoliert - der Totmannschalter hat die Isolierung am 2026-09-27T03:00:00 aufgehoben");
    const inc = (await q(`SELECT isolation, released_at FROM rmm_incidents WHERE id = $1`, [id])).rows[0];
    assert.equal(inc.isolation, "released");
    assert.ok(inc.released_at);
    const titles = (await q(`SELECT title FROM rmm_incident_events WHERE incident_id = $1 AND kind = 'isolation'`, [id])).rows.map((r) => r.title);
    assert.ok(titles.includes("Vom Totmannschalter aufgehoben (vor Ort geprüft)"), titles.join(" | "));

    // Automatisch: Agent meldet sich nach über einer Stunde Stille zurück, Gerät laut Vorfall isoliert.
    const s2 = await setup("Totmann-Stille");
    const r2 = await (await http("POST", "/api/rmm/incidents", { deviceId: s2.deviceId, confirmName: s2.name, ticket: false, snapshot: false })).json();
    const iso2 = (await q(`SELECT command_id FROM rmm_incident_events WHERE incident_id = $1 AND role = 'isolate'`, [r2.id])).rows[0].command_id;
    await agentResult(s2.credential, iso2, "success", "ERGEBNIS: Geraet isoliert");
    const verifies = async () => (await q(`SELECT count(*)::int AS n FROM rmm_incident_events WHERE incident_id = $1 AND role = 'verify'`, [r2.id])).rows[0].n;
    const incidentRoutes = require("./incident-routes");
    const agentRow = async () => (await q(`SELECT * FROM rmm_agents WHERE id = $1`, [s2.agent.id])).rows[0];
    assert.equal(await incidentRoutes.verifyAfterSilence(db.pool, await agentRow(), new Date(Date.now() - 5 * 60000)), null, "kurze Pause: nichts");
    const out = await incidentRoutes.verifyAfterSilence(db.pool, await agentRow(), new Date(Date.now() - 3 * 3600000));
    assert.ok(out && out.id, "nach Stille: Prüfung beauftragt");
    assert.equal(await verifies(), 1);
    assert.equal(await incidentRoutes.verifyAfterSilence(db.pool, await agentRow(), new Date(Date.now() - 3 * 3600000)), null, "nicht doppelt");
    assert.equal(await verifies(), 1);
    // Über den Heartbeat: letzter Heartbeat liegt Stunden zurück → Prüfung kommt (im Hintergrund).
    await q(`UPDATE rmm_commands SET status = 'success', finished_at = now() WHERE agent_id = $1 AND status IN ('queued', 'delivered')`, [s2.agent.id]);
    await q(`UPDATE rmm_agents SET last_heartbeat_at = now() - interval '3 hours' WHERE id = $1`, [s2.agent.id]);
    await agentCall("POST", "/api/agent/v1/heartbeat", s2.credential, { agentVersion: "2.6.0", serviceMode: true });
    for (let i = 0; i < 40 && (await verifies()) < 2; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(await verifies(), 2);
  });

  test("N4: Zusammenführen hängt Vorfall, Wartung, Ausnahme und Notaus je Gerät um; zwei offene Vorfälle = Konflikt", async () => {
    const deviceMerge = require("./device-merge");
    const s = await setup("Merge-Kunde");
    const keep = (await q(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'SRV-NEU') RETURNING id`, [s.customerId])).rows[0].id;
    const { id } = await (await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.name, ticket: false, snapshot: false, isolate: false })).json();
    await q(`INSERT INTO rmm_maintenance (scope, customer_id, general_device_id, ends_at, reason) VALUES ('device', $1, $2, now() + interval '2 days', 'Umzug')`, [s.customerId, s.deviceId]);
    const check = (await q(`INSERT INTO rmm_checks (customer_id, name, type) VALUES ($1, 'Platte', 'disk_free') RETURNING id`, [s.customerId])).rows[0].id;
    await q(`INSERT INTO rmm_check_overrides (check_id, general_device_id, mode) VALUES ($1, $2, 'exclude')`, [check, s.deviceId]);
    await q(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('agent_commands', 'device', $1, false)`, [s.deviceId]);
    await q(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('agent_commands', 'device', $1, true)`, [keep]);

    const r = await deviceMerge.mergeDevicesTx(db.pool, { customerId: s.customerId, keepId: keep, dropIds: [s.deviceId], actor: "tester" });
    assert.match(deviceMerge.movedSummary(r.moved), /1 Vorfall.*1 Wartungsfenster.*1 Check-Ausnahme/);
    assert.equal((await q(`SELECT general_device_id FROM rmm_incidents WHERE id = $1`, [id])).rows[0].general_device_id, keep);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_maintenance WHERE general_device_id = $1`, [keep])).rows[0].n, 1);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_check_overrides WHERE general_device_id = $1`, [keep])).rows[0].n, 1);
    const flags = (await q(`SELECT scope_id, enabled FROM rmm_feature_flags WHERE flag = 'agent_commands' AND scope = 'device' AND scope_id IN ($1, $2)`, [keep, s.deviceId])).rows;
    assert.deepEqual(flags, [{ scope_id: keep, enabled: false }], "Notaus des entfernten Geräts gewinnt, nichts verwaist");
    // Automatikpause und Aufheben gehen weiter über den Behalter.
    assert.ok(await require("./lib/incidents").automationPausedFor(db.pool, keep));
    const banner = await (await http("GET", `/api/devices/${keep}/incident`)).json();
    assert.equal(banner.incident.id, id);

    // Zwei offene Vorfälle: 409 vor dem ersten Schreibschritt.
    const s2 = await setup("Merge-Konflikt");
    const other = await setup("Merge-Konflikt-2");
    await q(`UPDATE general_devices SET customer_id = $1 WHERE id = $2`, [s2.customerId, other.deviceId]);
    await q(`UPDATE rmm_agents SET general_device_id = NULL WHERE id = $1`, [other.agent.id]);
    for (const x of [s2, { ...other, name: other.name }]) {
      await q(`INSERT INTO rmm_incidents (customer_id, general_device_id, device_name, kind, opened_by) VALUES ($1, $2, $3, 'malware', 't')`, [s2.customerId, x.deviceId, x.name]);
    }
    await assert.rejects(
      deviceMerge.mergeDevicesTx(db.pool, { customerId: s2.customerId, keepId: s2.deviceId, dropIds: [other.deviceId], actor: "tester" }),
      (err) => err instanceof deviceMerge.MergeConflictError && /offenen Vorfall/.test(err.message));
  });

  // --- Nahtstellen R3 -------------------------------------------------------------------------------

  test("B2: vom Vorfall stornierter Job-Schritt steht sofort auf „Wegen Vorfall abgebrochen“, nicht auf „läuft“", async () => {
    const jobEngine = require("./rmm/job-engine");
    const s = await setup("Job-Vorfall");
    const job = {
      id: null, customer_id: s.customerId, name: "Nachtlauf", window_minutes: 60, secret_args: "",
      steps: [{ type: "RUN_INVENTORY", params: {} }, { type: "RUN_METRICS", params: {} }], target: { agentIds: [s.agent.id] },
    };
    const { run } = await jobEngine.startRun(db.pool, { ...job, steps: job.steps.map((st) => ({ ...st, continueOnError: true })) }, { trigger: "schedule", startedBy: "t" });
    const before = (await q(`SELECT status FROM rmm_job_run_targets WHERE run_id = $1`, [run.id])).rows[0];
    assert.equal(before.status, "running");
    const r = await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.name, ticket: false, snapshot: false, isolate: false });
    assert.equal(r.status, 201);
    const t = (await q(`SELECT status, detail, step_index FROM rmm_job_run_targets WHERE run_id = $1`, [run.id])).rows[0];
    assert.deepEqual([t.status, t.detail, t.step_index], ["cancelled", "Wegen Vorfall abgebrochen", 0], "kein nächster Schritt, auch nicht mit continueOnError");
    assert.ok((await q(`SELECT finished_at FROM rmm_job_runs WHERE id = $1`, [run.id])).rows[0].finished_at, "Lauf ist fertig");
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_commands WHERE job_run_id = $1`, [run.id])).rows[0].n, 1, "Schritt 2 nie eingereicht");
    // „Fehlgeschlagene wiederholen" nimmt das Gerät nicht mit.
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_job_run_targets WHERE run_id = $1 AND status IN ('failed', 'expired')`, [run.id])).rows[0].n, 0);
  });

  test("B3: Agent in Sicherheits-Quarantäne bekommt kein Update-Angebot, auch wenn ein Vorfall-Befehl wartet", async () => {
    const s = await setup("Update-Quarantäne");
    await q(`INSERT INTO rmm_agent_releases (version, channel, sha256, size, manifest, signature, rollout_ring)
             VALUES ('9.8.7', 'stable', 'x', 1, '{}', 'sig', 3)`);
    try {
      assert.equal((await heartbeat(s)).agentUpdate.version, "9.8.7", "aktiv: Angebot");
      await q(`UPDATE rmm_agents SET status = 'quarantined' WHERE id = $1`, [s.agent.id]);
      assert.equal((await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.name, ticket: false })).status, 201);
      const hb = await heartbeat(s);
      assert.equal(hb.quarantined, false, "Vorfall-Befehl wartet: Agent fragt ab");
      assert.equal(hb.agentUpdate, null, "aber kein Selbstupdate");
      assert.equal(hb.update, null);
    } finally {
      await q(`DELETE FROM rmm_agent_releases WHERE version = '9.8.7'`);
    }
  });

  test("B5: zwei Heartbeats nach Stille gleichzeitig reihen genau EINE Prüfung ein", async () => {
    const s = await setup("Stille-Doppelt");
    const r = await (await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.name, ticket: false, snapshot: false })).json();
    const iso = (await q(`SELECT command_id FROM rmm_incident_events WHERE incident_id = $1 AND role = 'isolate'`, [r.id])).rows[0].command_id;
    await agentResult(s.credential, iso, "success", "ERGEBNIS: Geraet isoliert");
    const incidentRoutes = require("./incident-routes");
    const agent = (await q(`SELECT * FROM rmm_agents WHERE id = $1`, [s.agent.id])).rows[0];
    const quiet = new Date(Date.now() - 3 * 3600000);
    const outs = await Promise.all(Array.from({ length: 4 }, () => incidentRoutes.verifyAfterSilence(db.pool, agent, quiet)));
    assert.equal(outs.filter((o) => o && o.id).length, 1);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_incident_events WHERE incident_id = $1 AND role = 'verify'`, [r.id])).rows[0].n, 1);
  });
}
