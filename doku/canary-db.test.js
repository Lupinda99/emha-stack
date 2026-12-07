// Köderdateien (Paket H4, Agent 2.8) über die ECHTEN Routen gegen eine Wegwerf-Datenbank: die Meldung des
// Agenten (POST /api/agent/v1/help mit kind "canary") wird ein Treffer, ein Vorfall mit angehaltener Automatik
// und ein kritischer Vorfall-Alarm — auch von einem Agenten in Quarantäne, einem, der auf Freigabe wartet, und
// einem ohne Doku-Gerät. Isolierung laut Agent im Vorfall, Aufheben über den Vorfall, Zeitleiste, Abschluss,
// Ereignis rmm.canary_triggered (nicht für Demo-Kunden), Karte der Geräteseite und der Block im Heartbeat.
// Läuft nur mit TEST_DB=1 (test-db.js), in der CI über scripts/ci.sh.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("canary-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
  process.env.DOMAIN = "example.test";
  process.env.REMOTE_HOST = "remote.example.test";
  process.env.TICKETS_URL = "http://tickets.test:3000";
  require("@emha/stack-core/service-auth-testkit").install("doku");
  delete process.env.PUBLIC_BASE_URL;
  delete process.env.INCIDENT_ALLOW_HOSTS;
  const express = require("express");
  const agentApi = require("./rmm/agent-api");
  const alertTickets = require("./lib/alert-tickets");
  const lib = require("@emha/stack-core/stack-events");
  const dokuEvents = require("./lib/doku-events");
  const demo = require("./lib/demo-customers");
  let db, server, base;
  const audit = [];
  const ticketCalls = [];
  const quiet = { log() {}, warn() {}, error() {} };
  const q = (sql, params) => db.pool.query(sql, params);

  before(async () => {
    db = await freshDb();
    const app = express();
    app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
    const logAudit = async (_db, e) => { audit.push(e); };
    const channels = agentApi.register(app, {
      pool: db.pool, express, deviceMatch: require("./device-match"), logAudit,
      syncSuggestions: require("./sync-suggestions"), commandState: require("./rmm/command-state"),
      metrics: { inc() {}, observeRequest() {} }, agentFileInfo: () => null,
    });
    require("./rmm/agent-extras").register(app, { pool: db.pool, express, requireAgent: channels.requireAgent, logAudit });
    app.use(express.json());
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (rq, rs, n) => Promise.resolve(h(rq, rs, n)).catch(n) : h)));
    });
    // Ein fester Benutzer; mit Kopfzeile x-deny fehlt ihm genau dieses Recht.
    const sso = {
      pool: db.pool, logAudit, currentUser: () => "anna@example.com", isAdminReq: () => true,
      requirePermission: (req, res, p) => { if (req.headers["x-deny"] === p) { res.status(403).json({ error: "Keine Berechtigung." }); return false; } return true; },
      hasPermission: (req, p) => req.headers["x-deny"] !== p,
    };
    require("./incident-routes").register(app, sso);
    require("./rmm/rmm-routes").register(app, sso);
    require("./lib/canary-routes").register(app, sso);
    app.use((err, _req, res, _next) => { res.status(500).json({ error: err.message }); });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
    alertTickets.setFetch(async (url, opts) => {
      ticketCalls.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ ok: true, action: "created", ticket: { id: 9100 + ticketCalls.length, label: `T-${9100 + ticketCalls.length}`, url: `https://tickets.example.test/#/tickets/${9100 + ticketCalls.length}` } }) };
    });
    const emitter = lib.createEventEmitter({ app: "doku", adapter: lib.pgOutbox(db.pool), log: quiet, reportIntervalMs: 0, fetchImpl: async () => { throw new Error("kein Kundenstamm"); } });
    await emitter.start();
    dokuEvents.useForTests({ emitter, pool: db.pool, base: "https://doku.example.test" });
  });
  after(async () => {
    alertTickets.setFetch(null);
    dokuEvents.useForTests({});
    demo.reset();
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const http = (method, url, body, headers = {}) =>
    fetch(base + url, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const agentCall = (method, path, token, body) =>
    fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function until(fn, ms = 3000) {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v || Date.now() > end) return v;
      await sleep(25);
    }
  }
  const events = async () => (await q("SELECT payload_json FROM event_outbox ORDER BY created_at, event_id")).rows
    .map((r) => JSON.parse(r.payload_json)).filter((e) => e.type === "rmm.canary_triggered");
  // Windows-Pfade im Test mit „/“ geschrieben und umgewandelt.
  const P = (s) => s.replace(/\//g, String.fromCharCode(92));
  const DOC = P("C:/Users/Public/Documents/!Archiv_Rechnungen_2023.xlsx");

  // Wie CanaryReport.Body im Agenten 2.8.
  const report = (over = {}) => ({
    user: "Köderdatei (Ransomware-Verdacht)",
    text: "KÖDERDATEI AUSGELÖST (Ransomware-Verdacht): … geändert",
    kind: "canary",
    canary: { event: "modified", path: DOC, at: new Date().toISOString(), process: "WINWORD.EXE", pid: 4711, loggedOnUser: "MUSTER\\anna", hits: 1, action: "alert", isolation: "none", ...over },
  });

  let seq = 0;
  async function setup(name, { settings = { scriptsEnabled: true, toolsEnabled: true }, linked = true, version = "2.8.0" } = {}) {
    seq += 1;
    const c = (await q(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [`${name} ${seq}`])).rows[0].id;
    const host = `PC-KOEDER${seq}`;
    const deviceId = linked
      ? (await q(`INSERT INTO general_devices (customer_id, name, machine_guid) VALUES ($1, $2, $3) RETURNING id`, [c, host, `K-${seq}`])).rows[0].id
      : null;
    const token = agentApi.newToken();
    await q(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash) VALUES ($1, 'p', $2)`, [c, agentApi.sha256(token)]);
    const enrolled = await (await agentCall("POST", "/api/agent/v1/enroll", token, { hostname: host, machineGuid: linked ? `K-${seq}` : `X-${seq}`, smbiosUuid: `KU-${seq}` })).json();
    await q(`UPDATE rmm_agents SET status = 'active', approval_pending_at = NULL WHERE id = $1`, [enrolled.agentId]);
    await agentCall("POST", "/api/agent/v1/heartbeat", enrolled.credential, { agentVersion: version, serviceMode: true });
    await q(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, $2)`, [c, JSON.stringify(settings)]);
    const agent = (await q(`SELECT * FROM rmm_agents WHERE id = $1`, [enrolled.agentId])).rows[0];
    assert.equal(agent.general_device_id, deviceId, linked ? "Agent hängt am Gerät" : "Agent ohne Gerät");
    return { customerId: c, deviceId, host, agent, credential: enrolled.credential };
  }
  const send = async (s, body) => {
    const r = await agentCall("POST", "/api/agent/v1/help", s.credential, body);
    return { status: r.status, body: await r.json() };
  };
  const hitsOf = async (agentId) => (await q(`SELECT * FROM rmm_canary_hits WHERE agent_id = $1 ORDER BY id`, [agentId])).rows;
  const incidentOf = async (id) => (await q(`SELECT * FROM rmm_incidents WHERE id = $1`, [id])).rows[0];
  const alertOf = async (id) => (await q(`SELECT * FROM rmm_alerts WHERE id = $1`, [id])).rows[0];

  test("Köderdatei eines aktiven Agenten: Treffer, Vorfall mit angehaltener Automatik, kritischer Vorfall-Alarm, Ereignis, Ticket — die nächste Meldung führt nach", async () => {
    const s = await setup("Kanzlei Köder");
    const before = (await events()).length;
    const r = await send(s, report());
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true }, "keine Kennungen an den Agenten");

    const [hit] = await hitsOf(s.agent.id);
    assert.equal(hit.event, "modified");
    assert.equal(hit.path, DOC);
    assert.equal(hit.process, "WINWORD.EXE");
    assert.equal(hit.pid, 4711);
    assert.equal(hit.logged_on_user, "MUSTER\\anna");
    assert.equal(hit.agent_state, "active");
    assert.equal(hit.general_device_id, s.deviceId);
    assert.ok(hit.alert_id && hit.incident_id);

    const inc = await incidentOf(hit.incident_id);
    assert.equal(inc.status, "open");
    assert.equal(inc.kind, "ransomware");
    assert.equal(inc.opened_by, "Agent (Köderdatei)");
    assert.equal(inc.automation_paused, true);
    assert.equal(inc.alert_id, hit.alert_id, "der Vorfall schließt sich über den Köder-Alarm");
    assert.equal(inc.agent_id, s.agent.id);
    assert.equal(inc.isolation, "none");
    const incEvents = (await q(`SELECT kind, title, actor FROM rmm_incident_events WHERE incident_id = $1 ORDER BY id`, [inc.id])).rows;
    assert.deepEqual(incEvents.slice(0, 2).map((e) => e.kind), ["opened", "automation"]);
    assert.match(incEvents[0].title, /Köderdatei/);

    const al = await alertOf(hit.alert_id);
    assert.equal(al.kind, "incident", "Sonderalarm: meldet auch im Wartungsfenster, schließt mit dem Vorfall");
    assert.equal(al.severity, "critical");
    assert.equal(al.title, "Köderdatei ausgelöst: Ransomware-Verdacht");
    assert.equal(al.ticket_external_id, `canary:agent:${s.agent.id}`);
    assert.equal(al.general_device_id, s.deviceId);
    assert.match(al.detail, /!Archiv_Rechnungen_2023\.xlsx geändert auf PC-KOEDER/);
    assert.match(al.detail, /Treffer bisher: 1\./);
    assert.match(al.detail, new RegExp(`Vorfall mit Zeitleiste: https://doku\\.example\\.test/#/rmm/vorfaelle/${inc.id}`));

    const ev = (await events()).slice(before);
    assert.equal(ev.length, 1);
    assert.equal(ev[0].subject.ref, `emha:doku:device:g${s.deviceId}`);
    assert.deepEqual(ev[0].data, { device: s.host, file: "!Archiv_Rechnungen_2023.xlsx", event: "modified", hits: 1, isolation: "none", process: "WINWORD.EXE" });
    assert.doesNotMatch(JSON.stringify(ev[0]), /anna|Users/, "weder Benutzer noch Pfad im Ereignis");

    // Nacharbeit im Hintergrund: Verlauf und Ticket (Kundenvorgabe an), Verweis am Vorfall.
    assert.ok(await until(async () => (await incidentOf(inc.id)).ticket_label), "Ticket am Vorfall");
    assert.equal(ticketCalls.filter((t) => t.externalId === `canary:agent:${s.agent.id}`).length, 1);
    assert.ok(audit.some((a) => a.action === "canary-triggered" && a.agentId === s.agent.id && a.actor === "agent"));

    // Zweite Meldung derselben Auslösung: derselbe Alarm, derselbe Vorfall, kein zweites Ereignis.
    assert.equal((await send(s, report({ hits: 2, event: "renamed", newPath: P("C:/Users/Public/Documents/x.locked") }))).status, 200);
    const hits = await hitsOf(s.agent.id);
    assert.equal(hits.length, 2);
    assert.equal(hits[1].alert_id, hit.alert_id);
    assert.equal(hits[1].incident_id, inc.id);
    assert.match((await alertOf(hit.alert_id)).detail, /Treffer bisher: 3\./);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_incidents WHERE agent_id = $1`, [s.agent.id])).rows[0].n, 1);
    assert.equal((await events()).length - before, 1);
  });

  test("Quarantäne, wartet auf Freigabe, ohne Doku-Gerät, kaputte Meldung: der Treffer kommt immer an — die Hilfe-Anfrage bleibt gesperrt", async () => {
    const qa = await setup("Quarantäne");
    await q(`UPDATE rmm_agents SET status = 'quarantined' WHERE id = $1`, [qa.agent.id]);
    assert.equal((await send(qa, report())).status, 200);
    assert.equal((await hitsOf(qa.agent.id))[0].agent_state, "quarantined");
    assert.equal((await send(qa, { user: "x", text: "Hilfe" })).status, 403, "Hilfe-Anfrage weiter gesperrt");

    const pend = await setup("Freigabe");
    await q(`UPDATE rmm_agents SET status = 'quarantined', approval_pending_at = now() WHERE id = $1`, [pend.agent.id]);
    assert.equal((await send(pend, report())).status, 200);
    const ph = (await hitsOf(pend.agent.id))[0];
    assert.equal(ph.agent_state, "pending");
    assert.match((await alertOf(ph.alert_id)).detail, /wartet noch auf Freigabe/);

    const free = await setup("Ohne Gerät", { linked: false });
    assert.equal((await send(free, { user: "x", text: "Hilfe" })).status, 409, "Hilfe-Anfrage braucht ein Gerät");
    assert.equal((await send(free, report())).status, 200);
    const fh = (await hitsOf(free.agent.id))[0];
    assert.equal(fh.general_device_id, null);
    assert.equal(fh.device_name, free.host);
    const finc = await incidentOf(fh.incident_id);
    assert.equal(finc.general_device_id, null);
    assert.equal(finc.agent_id, free.agent.id);
    const fal = await alertOf(fh.alert_id);
    assert.equal(fal.general_device_id, null);
    assert.equal(fal.device_name, free.host);
    assert.match(fal.detail, /keinem Doku-Gerät zugeordnet/);
    // Zweite Meldung ohne Gerät: derselbe Vorfall (über den Agenten gefunden).
    assert.equal((await send(free, report())).status, 200);
    assert.equal((await hitsOf(free.agent.id))[1].incident_id, finc.id);

    // Ohne Block canary (etwa ein abgeschnittener Text): trotzdem ein Treffer.
    assert.equal((await send(free, { kind: "canary", user: "Köderdatei (Ransomware-Verdacht)", text: "KÖDERDATEI AUSGELÖST" })).status, 200);
    const bare = (await hitsOf(free.agent.id))[2];
    assert.equal(bare.event, "unknown");
    assert.equal(bare.text, "KÖDERDATEI AUSGELÖST");
  });

  test("Isolierung laut Agent: wartet → beauftragt → isoliert (Zeitleiste, Titel, Ereignis); Aufheben über den Vorfall — auch ohne Doku-Gerät", async () => {
    const s = await setup("Isolier GmbH");
    const before = (await events()).length;
    assert.equal((await send(s, report({ action: "isolate", isolation: "waiting" }))).status, 200);
    const incId = (await hitsOf(s.agent.id))[0].incident_id;
    assert.equal((await incidentOf(incId)).isolation, "none", "wartet auf zweiten Köder ändert nichts");
    assert.equal((await send(s, report({ hits: 0, action: "isolate", isolation: "pending", isolateInSeconds: 120 }))).status, 200);
    assert.equal((await incidentOf(incId)).isolation, "requested");
    assert.equal((await send(s, report({ hits: 0, action: "isolate", isolation: "isolated", detail: "ERGEBNIS: isoliert, erreichbar: doku.example.test" }))).status, 200);
    const inc = await incidentOf(incId);
    assert.equal(inc.isolation, "isolated");
    assert.ok(inc.isolated_at);
    const iso = (await q(`SELECT title, detail, status, actor, role FROM rmm_incident_events WHERE incident_id = $1 AND kind = 'isolation' ORDER BY id`, [incId])).rows;
    assert.deepEqual(iso.map((e) => e.status), ["requested", "isolated"]);
    assert.equal(iso[1].title, "Isoliert durch Köderdatei (vom Agenten gemeldet)");
    assert.equal(iso[1].role, "canary");
    assert.equal(iso[1].actor, "Agent");
    assert.match(iso[1].detail, /ERGEBNIS: isoliert/);
    assert.equal((await alertOf(inc.alert_id)).title, "Köderdatei ausgelöst: Gerät isoliert");
    const ev = (await events()).slice(before);
    assert.deepEqual(ev.map((e) => e.data.isolation), ["waiting", "isolated"], "neue Auslösung und Wechsel auf isoliert");

    // Aufheben über den vorhandenen Weg: unisolate-device als Vorfall-Befehl.
    const rel = await http("POST", `/api/rmm/incidents/${incId}/release`, {});
    assert.equal(rel.status, 200, await rel.clone().text());
    assert.equal((await incidentOf(incId)).isolation, "release-requested");
    const cmd = (await q(
      `SELECT c.type, c.source, s.library_id FROM rmm_commands c JOIN rmm_script_versions v ON v.id = c.script_version_id JOIN rmm_scripts s ON s.id = v.script_id
        WHERE c.agent_id = $1 ORDER BY c.created_at DESC LIMIT 1`, [s.agent.id])).rows[0];
    assert.deepEqual(cmd, { type: "RUN_SCRIPT", source: "incident", library_id: "unisolate-device" });

    // Ohne Doku-Gerät: der Vorfall findet den Agenten selbst.
    const free = await setup("Isolier ohne Gerät", { linked: false });
    await send(free, report({ hits: 0, action: "isolate", isolation: "isolated" }));
    const fInc = (await hitsOf(free.agent.id))[0].incident_id;
    assert.equal((await incidentOf(fInc)).isolation, "isolated");
    const frel = await http("POST", `/api/rmm/incidents/${fInc}/release`, {});
    assert.equal(frel.status, 200, await frel.clone().text());
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_commands WHERE agent_id = $1 AND source = 'incident'`, [free.agent.id])).rows[0].n, 1);
  });

  test("Schon offener Vorfall: Treffer hängen daran, eigener Köder-Alarm mit Verweis; Zeitleiste mit Wort; Abschluss schließt beide Alarme", async () => {
    const s = await setup("Vorfall offen");
    const open = await http("POST", "/api/rmm/incidents", { deviceId: s.deviceId, confirmName: s.host, kind: "account", isolate: false, snapshot: false, ticket: false });
    assert.equal(open.status, 201, await open.clone().text());
    const { id } = await open.json();
    const manualAlert = (await incidentOf(id)).alert_id;
    assert.ok(manualAlert);

    assert.equal((await send(s, report())).status, 200);
    const hit = (await hitsOf(s.agent.id))[0];
    assert.equal(hit.incident_id, id, "kein zweiter Vorfall");
    assert.notEqual(hit.alert_id, manualAlert, "eigener Köder-Alarm — der Vorfall war schon gemeldet");
    assert.equal((await incidentOf(id)).alert_id, manualAlert, "der Vorfall behält seinen Alarm");

    // Arbeitsliste: der Köder-Alarm führt zum Vorfall; von Hand auflösen geht nicht (Sonderalarm).
    const list = await (await http("GET", "/api/rmm/alerts?limit=200")).json();
    assert.equal(list.items.find((a) => a.id === hit.alert_id).incident_id, id);
    assert.equal((await (await http("GET", `/api/alerts/${hit.alert_id}/history`)).json()).incidentId, id);
    const manual = await http("POST", `/api/alerts/${hit.alert_id}/resolve`, {});
    assert.equal(manual.status, 409);

    const detail = await (await http("GET", `/api/rmm/incidents/${id}`)).json();
    const k = detail.timeline.find((t) => t.source === "canary");
    assert.ok(k, "Treffer in der Zeitleiste");
    assert.equal(k.title, "Köderdatei geändert: !Archiv_Rechnungen_2023.xlsx");
    assert.equal(k.status, "none");
    assert.match(k.detail, /Prozess: WINWORD\.EXE \(PID 4711\); Benutzer: MUSTER\\anna/);

    const closed = await http("POST", `/api/rmm/incidents/${id}/close`, { note: "Fehlalarm: Benutzer hat die Datei geöffnet und gespeichert" });
    assert.equal(closed.status, 200, await closed.clone().text());
    assert.equal((await alertOf(manualAlert)).status, "resolved");
    assert.equal((await alertOf(hit.alert_id)).status, "resolved", "Köder-Alarm schließt mit dem Vorfall");

    // Danach: neue Auslösung → neuer Vorfall, neuer Alarm.
    assert.equal((await send(s, report())).status, 200);
    const next = (await hitsOf(s.agent.id))[1];
    assert.notEqual(next.incident_id, id);
    assert.notEqual(next.alert_id, hit.alert_id);
  });

  test("Karte der Geräteseite: Richtlinie, Agent-Version, Treffer mit Wort, offener Vorfall; Recht und Kundenbindung", async () => {
    const s = await setup("Karte", { settings: { scriptsEnabled: true, canaryEnabled: true, canaryAction: "isolate" } });
    const old = await setup("Karte alt", { settings: { canaryEnabled: true }, version: "2.7.4" });
    const free = await setup("Karte ohne Gerät", { linked: false });
    await send(s, report({ action: "isolate", isolation: "waiting" }));
    await send(free, report());

    const r = await http("GET", `/api/rmm/customers/${s.customerId}/canary?deviceId=${s.deviceId}`);
    assert.equal(r.status, 200);
    const card = await r.json();
    assert.deepEqual(card.policy, { enabled: true, action: "isolate", count: 3, paths: [], text: "an — melden und Gerät isolieren", source: card.policy.source });
    assert.match(card.policy.source, /Kunde/);
    assert.deepEqual(card.agent, { id: s.agent.id, version: "2.8.0", supported: true });
    assert.equal(card.hits.length, 1);
    assert.equal(card.hits[0].file, "!Archiv_Rechnungen_2023.xlsx");
    assert.equal(card.hits[0].eventWord, "geändert");
    assert.equal(card.hits[0].isolationWord, "Isolierung wartet auf einen zweiten Köder");
    assert.equal(card.incident.isolationLabel, "nicht isoliert");

    const oc = await (await http("GET", `/api/rmm/customers/${old.customerId}/canary?deviceId=${old.deviceId}`)).json();
    assert.equal(oc.agent.supported, false, "2.7.4 kennt keine Köder");
    assert.equal(oc.policy.enabled, true);
    assert.deepEqual(oc.hits, []);

    const fc = await http("GET", `/api/rmm/customers/${free.customerId}/canary?agentId=${free.agent.id}`);
    assert.equal(fc.status, 200);
    assert.equal((await fc.json()).hits.length, 1);

    assert.equal((await http("GET", `/api/rmm/customers/${s.customerId}/canary?deviceId=${s.deviceId}`, undefined, { "x-deny": "rmm.view" })).status, 403);
    assert.equal((await http("GET", `/api/rmm/customers/${old.customerId}/canary?deviceId=${s.deviceId}`)).status, 404, "fremdes Gerät");
    assert.equal((await http("GET", `/api/rmm/customers/${s.customerId}/canary?agentId=${s.agent.id}`)).status, 404, "agentId nur ohne Gerät");
    assert.equal((await http("GET", `/api/rmm/customers/${s.customerId}/canary?deviceId=abc`)).status, 400);
    assert.equal((await http("GET", `/api/rmm/customers/${s.customerId}/canary`)).status, 400);
  });

  test("Demo-Kunde: Treffer, Vorfall und Alarm ja — Ereignis nein", async () => {
    const s = await setup("Demo Köder");
    await q(`INSERT INTO audit_log (customer_id, entity_type, entity_name, action, detail, actor) VALUES ($1, $2, 'Demo', 'created', 'Demo', $3)`,
      [s.customerId, demo.MARKER_TYPE, demo.MARKER_ACTOR]);
    const before = (await events()).length;
    assert.equal((await send(s, report())).status, 200);
    assert.ok((await hitsOf(s.agent.id))[0].alert_id);
    assert.equal((await events()).length, before);
  });

  test("Heartbeat: die Richtlinie geht als EIN Block canary an den Agenten, Adressen wie im Vorfall-Modus", async () => {
    const s = await setup("Heartbeat", { settings: {
      scriptsEnabled: true, canaryEnabled: true, canaryAction: "isolate", canaryCount: 4, canaryPaths: [P("D:/Daten")],
      canaryIsolateDelaySeconds: 60, canaryAllowHosts: ["proxy.example.test"], canaryDeadmanHours: 12,
    } });
    const hb = await (await agentCall("POST", "/api/agent/v1/heartbeat", s.credential, { agentVersion: "2.8.0", serviceMode: true })).json();
    assert.deepEqual(hb.policy.canary, {
      enabled: true, action: "isolate", count: 4, paths: [P("D:/Daten")], isolateDelaySeconds: 60,
      allowHosts: ["doku.example.test", "remote.example.test", "proxy.example.test"], deadmanHours: 12,
    });
    assert.equal("canaryEnabled" in hb.policy, false);
  });
}
