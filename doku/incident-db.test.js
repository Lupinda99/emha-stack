// Vorfall-Modus gegen eine Wegwerf-Datenbank (Tiefen-Audit A8, P1-1, Szenario 1 „Ransomware-
// Verdacht"): Vorfall öffnen → Beweise + Isolieren (Bibliotheksskripte, erhaltene Serveradressen)
// → kritisches Ticket mit Notfallhandbuch → Automatik aus → Ergebnis des Agenten füllt die
// Zeitleiste → Aufheben → Abschluss. Dazu die Vorlage „Sicherheit" (Prüfskripte aus der
// Bibliothek). Läuft nur mit TEST_DB=1 (test-db.js).
"use strict";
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
  process.env.TICKETS_ALERTS_SECRET = "alerts-secret";
  delete process.env.PUBLIC_BASE_URL;
  delete process.env.INCIDENT_ALLOW_HOSTS;
  const express = require("express");
  const agentApi = require("./agent-api");
  const commandQueue = require("./command-queue");
  const alertTickets = require("./lib/alert-tickets");
  let db, server, base;
  const audit = [];
  const ticketCalls = [];

  before(async () => {
    db = await freshDb();
    const app = express();
    const channels = agentApi.register(app, {
      pool: db.pool, express, deviceMatch: require("./device-match"),
      logAudit: async (_db, e) => { audit.push(e); },
      syncSuggestions: require("./sync-suggestions"), commandState: require("./command-state"),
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
    require("./incident-routes").register(app, sso);
    require("./rmm-routes").register(app, sso);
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
    assert.deepEqual(iso.c.params.args, { Apply: true, AllowHosts: "doku.emha.test,remote.emha.test", StopShares: true, TestPort: 443 });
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
    const s = await setup("Ohne Skripte", {});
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
    assert.equal(rows.find((c) => c.template_key === "sec-defender-threat").create_ticket, true);
    assert.equal(rows.find((c) => c.template_key === "sec-defender-off").create_ticket, false);
    assert.equal((await (await http("POST", "/api/rmm/check-templates/security/apply", { customer_id: s.customerId })).json()).created, 0);
    // Backup-Vorlage nutzt dasselbe globale Übernahme-Verfahren, ohne neue Skriptkopien anzulegen.
    const b = await (await http("POST", "/api/rmm/check-templates/backup/apply", { customer_id: s.customerId })).json();
    assert.equal(b.created, 6);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_scripts WHERE library_id = 'defender-status-check'`)).rows[0].n, 1);
  });
}
