// Betriebsfestigkeit (Tiefen-Audit A8, Pakete P0-2, P1-5, P1-7) Ende zu Ende gegen eine
// Wegwerf-Datenbank — die Szenarien 10, 12 und 13 als Zeitreihen:
//   - Serverausfall 2 h: kein Alarmsturm beim Wiederanlauf, der wirklich tote Server alarmiert
//     15 min NACH dem Start
//   - Stromausfall beim Kunden, 200 Geräte: EIN Sammelalarm „Standort offline", keine Einzelalarme,
//     ein Ticket statt zehn; bei Rückkehr geschlossen
//   - Uhr ±3 h: Checks urteilen weiter, clock_skew schlägt an
//   - Restore mit rotiertem Credential: 401 sichtbar, Wiederanlauf über ein Einmal-Profil ohne
//     Freigabeschleife, das alte Credential bleibt tot
// Läuft nur mit TEST_DB=1 (siehe test-db.js).
"use strict";

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("resilienz-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
  const express = require("express");
  const rmmMonitor = require("./rmm/rmm-monitor");
  const alertTickets = require("./lib/alert-tickets");
  const clockSkew = require("./lib/clock-skew");
  const agentRecovery = require("./lib/agent-recovery");
  const agentApi = require("./rmm/agent-api");
  let db, server, base;
  const audit = [];
  const tickets = [];

  before(async () => {
    db = await freshDb();
    // Alarm → Ticket abhören statt zu senden: was der Check-Lauf melden WÜRDE.
    alertTickets.flush = async (_db, events) => { tickets.push(...events); return 0; };
    alertTickets.retryOutbox = async () => 0;
    const app = express();
    app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
    app.use("/api/rmm", express.json());
    agentApi.register(app, {
      pool: db.pool, express,
      deviceMatch: require("./device-match"),
      logAudit: async (_db, entry) => { audit.push(entry); },
      syncSuggestions: require("./sync-suggestions"),
      commandState: require("./rmm/command-state"),
      metrics: { inc() {}, observeRequest() {} },
      agentFileInfo: () => null,
    });
    ["get", "post"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
    });
    require("./rmm/rmm-routes").register(app, {
      pool: db.pool, requirePermission: () => true, hasPermission: () => true,
      logAudit: async (_db, entry) => { audit.push(entry); }, currentUser: () => "tester", isAdminReq: () => true,
    });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });
  // Jeder Test sieht nur seine eigene Flotte: was vorher angelegt wurde, ist außer Betrieb.
  beforeEach(async () => {
    await q(`UPDATE rmm_agents SET status = 'revoked'`);
    audit.length = 0;
    tickets.length = 0;
  });

  const q = (sql, params) => db.pool.query(sql, params);
  const MIN = 60000;
  const run = (now) => rmmMonitor.runChecks(db.pool, { logAudit: async (_db, e) => { audit.push(e); }, now });
  const ago = (min) => new Date(Date.now() - min * MIN);

  let seq = 0;
  async function customer(name) {
    return (await q(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name])).rows[0].id;
  }
  async function location(customerId, name) {
    return (await q(`INSERT INTO locations (customer_id, name) VALUES ($1, $2) RETURNING id`, [customerId, name])).rows[0].id;
  }
  async function device(customerId, { role = "windows-server", seen, locationId = null, name } = {}) {
    seq++;
    const n = name || `${role === "windows-server" ? "SRV" : "PC"}-${seq}`;
    const d = (await q(`INSERT INTO general_devices (customer_id, name, geraetetyp, location_id) VALUES ($1, $2, 'Server', $3) RETURNING id`,
      [customerId, n, locationId])).rows[0].id;
    const a = (await q(
      `INSERT INTO rmm_agents (customer_id, location_id, general_device_id, hostname, credential_hash, status, service_mode, role, last_seen_at, last_heartbeat_at)
       VALUES ($1, $2, $3, $4, $5, 'active', true, $6, $7, $7) RETURNING id`,
      [customerId, locationId, d, n, `hash-${seq}`, role, seen])).rows[0].id;
    return { id: d, agentId: a, name: n };
  }
  const beat = (devs, at) => q(`UPDATE rmm_agents SET last_seen_at = $2, last_heartbeat_at = $2 WHERE id = ANY($1::int[])`, [devs.map((d) => d.agentId), at]);
  async function offlineCheck(customerId, { createTicket = false } = {}) {
    return (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, scope_role, ticket_mode)
                     VALUES ($1, 'Server seit 15 min offline', 'agent_offline_minutes', '{"greaterThan":15}', 'critical', 1, 'any-server', $2) RETURNING id`,
      [customerId, createTicket ? "always" : "never"])).rows[0].id;
  }
  const openAlerts = (checkId) => q(`SELECT * FROM rmm_alerts WHERE check_id = $1 AND status IN ('open','acknowledged') ORDER BY id`, [checkId]).then((r) => r.rows);
  const siteAlerts = (customerId) => q(`SELECT * FROM rmm_alerts WHERE customer_id = $1 AND kind = 'site' ORDER BY id`, [customerId]).then((r) => r.rows);

  test("Serverausfall 2 h: beim Wiederanlauf kein Alarmsturm, der wirklich tote Server alarmiert 15 min nach dem Start", async () => {
    const c = await customer("Wiederanlauf GmbH");
    const check = await offlineCheck(c);
    const fleet = [];
    for (let i = 0; i < 6; i++) fleet.push(await device(c, { seen: ago(125) }));
    const dead = await device(c, { seen: ago(200), name: "SRV-SCHON-TOT" });
    // Der VPS war zwei Stunden weg; der Prozess ist vor einer Minute gestartet.
    rmmMonitor.resetIntake(ago(1));
    const last = await rmmMonitor.noteStartup(db.pool);
    assert.ok(Math.abs(new Date(last) - ago(125)) < 5000, "letztes Lebenszeichen vor dem Start");

    const first = await run(new Date());
    assert.equal((await openAlerts(check)).length, 0, "vorher: 7 kritische Fehl-Offline-Alarme beim ersten Lauf");
    assert.ok(first.heldByIntake >= 7);
    assert.ok(audit.some((e) => e.action === "intake-restart" && e.entityType === "rmm_intake"));
    assert.equal(rmmMonitor.intakeStatus().lastOutage.kind, "start");

    // Die sechs kommen in der ersten Minute zurück und melden weiter; der tote nicht.
    await beat(fleet, new Date(Date.now() + 15 * MIN));
    await run(new Date(Date.now() + 10 * MIN));
    assert.equal((await openAlerts(check)).length, 0, "10 min nach dem Start: noch innerhalb der Schwelle");
    await run(new Date(Date.now() + 16 * MIN));
    const open = await openAlerts(check);
    assert.deepEqual(open.map((a) => a.device_name), ["SRV-SCHON-TOT"]);
    assert.equal(open[0].general_device_id, dead.id);
  });

  test("Stromausfall beim Kunden, 200 Geräte: EIN Sammelalarm, keine Einzelalarme, ein Ticket, bei Rückkehr geschlossen", async () => {
    rmmMonitor.resetIntake(ago(24 * 60), ago(24 * 60 + 0.2));
    const c = await customer("Strom weg AG");
    const loc = await location(c, "Werk Nord");
    const check = await offlineCheck(c, { createTicket: true });
    const site = [];
    for (let i = 0; i < 10; i++) site.push(await device(c, { seen: ago(20), locationId: loc }));
    for (let i = 0; i < 190; i++) site.push(await device(c, { role: "windows-workstation", seen: ago(20), locationId: loc }));
    // Zwei andere Kunden laufen normal weiter — sonst wäre es eine Eingangslücke bei uns.
    const others = [];
    for (const n of ["Nachbar eins", "Nachbar zwei"]) {
      const oc = await customer(n);
      for (let i = 0; i < 3; i++) others.push(await device(oc, { seen: new Date() }));
    }

    const r = await run(new Date());
    assert.equal((await openAlerts(check)).length, 0, "vorher: zehn kritische Server-Alarme, zehn Tickets");
    const [sa] = await siteAlerts(c);
    assert.ok(sa, "Sammelalarm fehlt");
    assert.equal(sa.status, "open");
    assert.equal(sa.device_name, "Standort Werk Nord");
    assert.equal(sa.kind, "site");
    assert.equal(sa.location_id, loc);
    assert.equal(sa.severity, "critical");
    assert.match(sa.detail, /200 von 200 Agenten still/);
    assert.match(sa.detail, /Einzelalarme angehalten für: SRV-/);
    assert.equal(r.siteAlerts.opened, 1);
    // P7: der Sammelalarm trägt die stärkste Ticket-Regel seiner angehaltenen Checks (hier „immer“).
    assert.deepEqual(tickets.filter((t) => t.state === "firing"), [{ alertId: sa.id, state: "firing", mode: "always" }]);
    assert.equal(rmmMonitor.intakeStatus().gap, null);

    // Nächster Lauf: kein zweiter Sammelalarm, kein zweites Ticket.
    tickets.length = 0;
    await run(new Date(Date.now() + MIN));
    assert.equal((await siteAlerts(c)).filter((a) => a.status === "open").length, 1);
    assert.equal(tickets.length, 0);

    // Mitten im Stromausfall startet doku neu (5 min Pause): in der Schonfrist wird der
    // Sammelalarm weder geschlossen noch doppelt geöffnet.
    rmmMonitor.resetIntake(new Date(), ago(5));
    await beat(others, new Date(Date.now() + MIN));
    const restart = await run(new Date(Date.now() + MIN));
    assert.equal(restart.siteAlerts.resolved, 0);
    assert.equal((await siteAlerts(c)).filter((a) => a.status === "open").length, 1);
    assert.equal((await openAlerts(check)).length, 0);

    // Strom wieder da: alle bis auf einen Server melden sich.
    const slow = site[0];
    await beat(site.filter((d) => d !== slow), new Date(Date.now() + 4 * MIN));
    await beat(others, new Date(Date.now() + 4 * MIN));
    const back = await run(new Date(Date.now() + 4 * MIN));
    assert.equal(back.siteAlerts.resolved, 1);
    const [closed] = await siteAlerts(c);
    assert.equal(closed.status, "resolved");
    assert.match(closed.detail, /Standort meldet sich wieder/);
    assert.deepEqual(tickets.filter((t) => t.state === "resolved"), [{ alertId: sa.id, state: "resolved" }]);
    assert.equal((await openAlerts(check)).length, 0, "der langsame Server bekommt nach der Rückkehr seine 15 Minuten");
  });

  // Agent über die echte Agent-API: registrieren, mit Gerät verknüpfen.
  const hook = (method, path, token, body) => fetch(base + path, { method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  async function apiAgent(customerId, hostname) {
    const token = agentApi.newToken();
    await q(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash) VALUES ($1, 'p', $2)`, [customerId, agentApi.sha256(token)]);
    const out = await (await hook("POST", "/api/agent/v1/enroll", token, { hostname, machineGuid: `guid-${hostname}`, smbiosUuid: `uuid-${hostname}` })).json();
    const d = (await q(`INSERT INTO general_devices (customer_id, name, geraetetyp) VALUES ($1, $2, 'Server') RETURNING id`, [customerId, hostname])).rows[0].id;
    await q(`UPDATE rmm_agents SET general_device_id = $2, service_mode = true, role = 'windows-server', last_seen_at = now(), last_heartbeat_at = now() WHERE id = $1`, [out.agentId, d]);
    return { id: d, agentId: out.agentId, credential: out.credential };
  }
  const send = (a, collectedAt, extra = {}) => hook("POST", "/api/agent/v1/metrics", a.credential, { collectedAt: new Date(collectedAt).toISOString(), ...extra });

  test("Uhr geht 3 h nach bzw. 3 h vor: korrigierte Sammelzeit, Checks urteilen weiter, clock_skew meldet die Abweichung", async () => {
    rmmMonitor.resetIntake(ago(24 * 60), ago(24 * 60 + 0.2));
    clockSkew.clear();
    const c = await customer("Uhrzeit KG");
    const behind = await apiAgent(c, "SRV-NACH");
    const ahead = await apiAgent(c, "SRV-VOR");
    const cpu = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold)
                          VALUES ($1, 'CPU hoch', 'cpu_percent', '{"greaterThan":90}', 'warning', 1) RETURNING id`, [c])).rows[0].id;
    const clock = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold)
                            VALUES ($1, 'Uhrzeit weicht ab', 'clock_skew', '{"maxSkewMinutes":5}', 'warning', 1) RETURNING id`, [c])).rows[0].id;
    assert.equal((await send(behind, Date.now() - 3 * 3600000, { cpuPercent: 99 })).status, 200);
    assert.equal((await send(ahead, Date.now() + 3 * 3600000, { cpuPercent: 12 })).status, 200);
    const rows = (await q(`SELECT a.id, a.clock_offset_seconds, m.collected_at FROM rmm_agents a JOIN rmm_device_metrics m ON m.agent_id = a.id WHERE a.id = ANY($1::int[])`,
      [[behind.agentId, ahead.agentId]])).rows;
    for (const r of rows) assert.ok(Math.abs(new Date(r.collected_at) - Date.now()) < 60000, "gespeichert ist die Sammelzeit nach unserer Uhr");
    assert.ok(Math.abs(rows.find((r) => r.id === behind.agentId).clock_offset_seconds - 10800) < 60);
    assert.ok(Math.abs(rows.find((r) => r.id === ahead.agentId).clock_offset_seconds + 10800) < 60);

    await run(new Date());
    const cpuAlerts = await openAlerts(cpu);
    assert.deepEqual(cpuAlerts.map((a) => a.general_device_id), [behind.id], "vorher: „unbekannt: keine aktuellen Messwerte“, kein Alarm");
    const clockAlerts = await openAlerts(clock);
    assert.deepEqual(clockAlerts.map((a) => [a.general_device_id, a.detail]).sort(),
      [[behind.id, "Wert: geht ca. 3 h nach"], [ahead.id, "Wert: geht ca. 3 h vor"]].sort());
  });

  test("Agent leert eine 36-h-Warteschlange: alte Plattenwerte öffnen keinen Alarm, die Uhr gilt nicht als verstellt (H1/H2)", async () => {
    rmmMonitor.resetIntake(ago(24 * 60), ago(24 * 60 + 0.2));
    clockSkew.clear();   // wie nach einem Neustart von doku: nur der gespeicherte Wert zählt
    const c = await customer("Warteschlange GmbH");
    const a = await apiAgent(c, "SRV-QUEUE");
    await q(`UPDATE rmm_agents SET clock_offset_seconds = 8 WHERE id = $1`, [a.agentId]);
    const disk = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold)
                           VALUES ($1, 'C: fast voll', 'disk_free_percent', '{"drive":"C:","lessThan":10}', 'critical', 1) RETURNING id`, [c])).rows[0].id;
    const clock = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold)
                            VALUES ($1, 'Uhrzeit weicht ab', 'clock_skew', '{"maxSkewMinutes":5}', 'warning', 1) RETURNING id`, [c])).rows[0].id;
    // 36 h lang lag alles in der Warteschlange, die Platte war damals fast voll. Die Pakete kommen
    // Schlag auf Schlag; zwischendurch läuft der Check-Takt.
    const full = { disks: [{ drive: "C:", freeGb: 2, totalGb: 100 }] };
    for (let i = 0; i < 60; i++) {
      assert.equal((await send(a, Date.now() - 36 * 3600000 + i * 5 * MIN, full)).status, 200);
      if (i % 20 === 19) await run(new Date());
    }
    assert.equal((await openAlerts(disk)).length, 0, "nachgereichte 31–36 h alte Messung darf nicht urteilen");
    assert.equal((await openAlerts(clock)).length, 0, "die Warteschlange ist keine verstellte Uhr");
    assert.equal((await q(`SELECT clock_offset_seconds FROM rmm_agents WHERE id = $1`, [a.agentId])).rows[0].clock_offset_seconds, 8);
    const newest = (await q(`SELECT max(collected_at) AS t FROM rmm_device_metrics WHERE agent_id = $1`, [a.agentId])).rows[0].t;
    assert.ok(Date.now() - new Date(newest) > 30 * 3600000, "gespeichert mit der echten Sammelzeit");
    // Danach das aktuelle Paket: Platte inzwischen aufgeräumt — kein Alarm, Urteil wieder möglich.
    assert.equal((await send(a, Date.now(), { disks: [{ drive: "C:", freeGb: 60, totalGb: 100 }] })).status, 200);
    await run(new Date());
    assert.equal((await openAlerts(disk)).length, 0);
    assert.equal((await q(`SELECT last_value FROM rmm_check_state WHERE check_id = $1`, [disk])).rows[0].last_value, "60 %");
  });

  test("Restore mit rotiertem Credential: 401 sichtbar, Wiederanlauf per Einmal-Profil ohne Freigabeschleife, altes Credential bleibt tot", async () => {
    agentRecovery._reset();
    const c = await customer("Restore GmbH");
    const enrollToken = agentApi.newToken();
    await q(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash) VALUES ($1, 'p', $2)`, [c, agentApi.sha256(enrollToken)]);
    const identity = { hostname: "SRV-RESTORE", machineGuid: "guid-restore", smbiosUuid: "uuid-restore" };
    const enrolled = await (await hook("POST", "/api/agent/v1/enroll", enrollToken, identity)).json();
    assert.equal((await hook("POST", "/api/agent/v1/heartbeat", enrolled.credential, { agentVersion: "2.6.0", serviceMode: true })).status, 200);
    const other = await (await hook("POST", "/api/agent/v1/enroll", enrollToken, { hostname: "SRV-LEBT", machineGuid: "guid-lebt", smbiosUuid: "uuid-lebt" })).json();

    // Backup-Stand: SRV-RESTORE zuletzt vor 10 min gesehen. Danach hat er rotiert — das neue
    // Credential kennt die zurückgespielte Datenbank nicht.
    await q(`UPDATE rmm_agents SET last_seen_at = now() - interval '10 minutes', last_heartbeat_at = now() - interval '10 minutes' WHERE id = $1`, [enrolled.agentId]);
    const rotatedAfterBackup = agentApi.newToken();
    const denied = await hook("POST", "/api/agent/v1/heartbeat", rotatedAfterBackup, { agentVersion: "2.6.0", serviceMode: true });
    assert.equal(denied.status, 401);

    const rec = await (await hook("GET", `/api/rmm/recovery?since=${encodeURIComponent(ago(1).toISOString())}`)).json();
    assert.deepEqual(rec.agents.map((a) => a.hostname), ["SRV-RESTORE"]);
    assert.equal(rec.failures[0].hashPrefix, agentApi.sha256(rotatedAfterBackup).slice(0, 12));
    assert.equal(rec.failures[0].count, 1);
    assert.equal((await hook("GET", `/api/rmm/recovery?since=${encodeURIComponent(new Date(Date.now() + 3600000).toISOString())}`)).status, 400);

    const out = await (await hook("POST", "/api/rmm/recovery/reenroll", null, { agentIds: [enrolled.agentId, other.agentId] })).json();
    assert.equal(out.groups.length, 1);
    const g = out.groups[0];
    assert.equal(g.agents.length, 2);
    assert.ok(g.script.includes(g.token));
    const prof = (await q(`SELECT max_uses, token_enc, expires_at, purpose, recovery_agent_ids FROM rmm_enrollment_profiles WHERE id = $1`, [g.profileId])).rows[0];
    assert.equal(prof.max_uses, 2);
    assert.equal(prof.token_enc, "", "keine wiederherstellbare Kopie des Tokens");
    assert.ok(new Date(prof.expires_at) - Date.now() <= 4 * 3600000 + 5000, "4 Stunden");
    assert.equal(prof.purpose, "recovery");
    assert.deepEqual([...prof.recovery_agent_ids].sort(), [enrolled.agentId, other.agentId].sort());

    // M1: der Wiederanlauf-Token taugt für keinen anderen Rechner — weder neu noch bestehend.
    const stranger = await hook("POST", "/api/agent/v1/enroll", g.token, { hostname: "FREMD", machineGuid: "guid-fremd", smbiosUuid: "uuid-fremd" });
    assert.equal(stranger.status, 403);
    const third = await (await hook("POST", "/api/agent/v1/enroll", enrollToken, { hostname: "SRV-DRITT", machineGuid: "guid-dritt", smbiosUuid: "uuid-dritt" })).json();
    assert.ok(third.agentId);
    assert.equal((await hook("POST", "/api/agent/v1/enroll", g.token, { hostname: "SRV-DRITT", machineGuid: "guid-dritt", smbiosUuid: "uuid-dritt" })).status, 403);
    assert.ok(audit.some((e) => e.action === "enroll-denied" && /Wiederanlauf-Token/.test(e.detail)));

    // SRV-LEBT meldet sich NACH dem Ausstellen mit seinem gültigen Credential — er ist nicht
    // ausgesperrt, eine Wiederanmeldung auf ihn bleibt begründungsbedürftig (Freigabe).
    assert.equal((await hook("POST", "/api/agent/v1/heartbeat", other.credential, { agentVersion: "2.6.0", serviceMode: true })).status, 200);
    const pending = await hook("POST", "/api/agent/v1/enroll", g.token, { hostname: "SRV-LEBT", machineGuid: "guid-lebt", smbiosUuid: "uuid-lebt" });
    assert.equal(pending.status, 202);

    // Das MeshCentral-Skript auf SRV-RESTORE: dieselbe Identität, neues Credential, ohne Freigabe,
    // obwohl „zuletzt gesehen" (Backup-Stand) keine 24 h her ist.
    const again = await hook("POST", "/api/agent/v1/enroll", g.token, identity);
    assert.equal(again.status, 200);
    const fresh = await again.json();
    assert.equal(fresh.agentId, enrolled.agentId, "derselbe Agent, Gerät und Verlauf bleiben");
    assert.equal((await hook("POST", "/api/agent/v1/heartbeat", fresh.credential, { agentVersion: "2.6.0", serviceMode: true })).status, 200);
    assert.equal((await hook("POST", "/api/agent/v1/heartbeat", enrolled.credential, { agentVersion: "2.6.0", serviceMode: true })).status, 401,
      "das Credential aus dem Backup gilt nach der Wiederanmeldung nicht mehr");
    assert.ok(audit.some((e) => e.action === "credential-rotated" && /Wiederanlauf über MeshCentral/.test(e.detail)));
    // Zweimal geht nicht: der Agent ist aus der Bindung gefallen.
    assert.deepEqual((await q(`SELECT recovery_agent_ids FROM rmm_enrollment_profiles WHERE id = $1`, [g.profileId])).rows[0].recovery_agent_ids, [other.agentId]);
    const twice = await hook("POST", "/api/agent/v1/enroll", g.token, identity);
    assert.equal(twice.status, 403);
    const hb = await (await hook("POST", "/api/agent/v1/heartbeat", fresh.credential, { agentVersion: "2.6.0", serviceMode: true })).json();
    assert.ok(Math.abs(new Date(hb.serverTime) - Date.now()) < 5000, "Heartbeat liefert die Serverzeit");
  });
}
