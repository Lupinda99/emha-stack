// RMM-Arbeitslisten gegen eine Wegwerf-Datenbank (Tiefe-Runde, Paket rmm-tiefe, Migration 038):
// Alarm-Arbeitsliste mit Filtern und Sammelaktionen (R4), Wartungsmodus (R6), Checks mit
// Geltungsbereich, Ausnahmen und Vorlagen (R5).
// Läuft nur mit TEST_DB=1 (siehe test-db.js).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("rmm-worklist-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
  const express = require("express");
  const rmmMonitor = require("./rmm/rmm-monitor");
  const notifier = require("./lib/alert-notifier");
  let db, server, base;
  const audit = [];
  // Wie server.js' logAudit, nur die Spalten, die der Verlauf (/api/alerts/:id/history) liest.
  const logAudit = async (dbc, e) => {
    audit.push(e);
    await dbc.query(`INSERT INTO audit_log (customer_id, entity_type, entity_name, action, detail, actor, device_id) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [e.customerId || null, e.entityType, e.entityName || "", e.action, e.detail || "", e.actor || "", Number.isInteger(e.deviceId) ? e.deviceId : null]);
  };

  before(async () => {
    db = await freshDb();
    // Die Standard-Checks aus Migration 011 laufen sonst bei jedem Gerät mit.
    await db.pool.query(`UPDATE rmm_checks SET enabled = false`);
    const app = express();
    app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
    app.use(express.json());
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
    });
    require("./rmm/rmm-routes").register(app, {
      pool: db.pool, requirePermission: () => true, hasPermission: () => true,
      logAudit, currentUser: () => "tester", isAdminReq: () => true,
    });
    require("./rmm/patch-routes").register(app, { pool: db.pool, requirePermission: () => true, logAudit, currentUser: () => "tester" });
    require("./rmm/jobs-routes").register(app, {
      pool: db.pool, requirePermission: () => true, hasPermission: () => true, logAudit, currentUser: () => "tester",
    });
    app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const q = (sql, params) => db.pool.query(sql, params);
  const run = () => rmmMonitor.runChecks(db.pool, { logAudit });
  async function call(method, path, body) {
    const r = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  }

  let seq = 0;
  async function customer(name) { return (await q(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name])).rows[0].id; }
  async function device(customerId, name, extra = {}) {
    seq += 1;
    const d = (await q(`INSERT INTO general_devices (customer_id, name, geraetetyp, os, location_id) VALUES ($1, $2, 'Client', $3, $4) RETURNING id`,
      [customerId, name, extra.os || "Windows 11 Pro", extra.locationId || null])).rows[0].id;
    const agentId = (await q(
      `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, service_mode, last_seen_at, last_heartbeat_at, os, role, agent_version)
       VALUES ($1, $2, $3, $4, 'active', true, now(), now(), $5, $6, '2.6.0') RETURNING id`,
      [customerId, d, name, `wl-hash-${seq}`, extra.os || "Windows 11 Pro", extra.role || ""])).rows[0].id;
    return { id: d, agentId };
  }
  const metric = (dev, cpu, minutesAgo = 0) => q(
    `INSERT INTO rmm_device_metrics (general_device_id, agent_id, collected_at, cpu_percent) VALUES ($1, $2, now() - ($3 || ' minutes')::interval, $4)`,
    [dev.id, dev.agentId, String(minutesAgo), cpu]);
  const cpuCheck = async (customerId, extra = {}) => (await q(
    `INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, scope_role)
     VALUES ($1, $2, 'cpu_percent', '{"greaterThan":90}', $3, 1, $4) RETURNING id`,
    [customerId, extra.name || "CPU hoch", extra.severity || "warning", extra.role || ""])).rows[0].id;
  const alertsOf = (dev, checkId) => q(`SELECT * FROM rmm_alerts WHERE general_device_id = $1 AND check_id = $2 ORDER BY id`, [dev.id, checkId]).then((r) => r.rows);

  test("Alarm-Arbeitsliste: Filter, Gesamtzahl, Sammelaktion mit Notiz, Verlauf", async () => {
    const c1 = await customer("Liste Eins GmbH");
    const c2 = await customer("Liste Zwei GmbH");
    const d1 = await device(c1, "PC-LISTE-1");
    const d2 = await device(c2, "PC-LISTE-2");
    const ck = await cpuCheck(null, { name: "CPU Liste", severity: "error" });
    await metric(d1, 99, 1);
    await metric(d2, 99, 1);
    await run();
    const all = await call("GET", `/api/rmm/alerts?check_type=cpu_percent&q=LISTE`);
    assert.equal(all.status, 200);
    assert.equal(all.body.total, 2);
    const only1 = await call("GET", `/api/rmm/alerts?customer_id=${c1}&severity=error,critical`);
    assert.equal(only1.body.total, 1);
    assert.equal(only1.body.items[0].general_device_id, d1.id);
    assert.equal((await call("GET", `/api/rmm/alerts?customer_id=${c1}&severity=warning`)).body.total, 0);
    assert.equal((await call("GET", `/api/rmm/alerts?customer_id=${c1}&age_hours=2`)).body.total, 0, "frisch geöffnet ist jünger als 2 h");

    const ids = all.body.items.map((a) => a.id);
    const ack = await call("POST", "/api/rmm/alerts/bulk", { ids, action: "ack", note: "Kunde informiert" });
    assert.deepEqual([ack.body.updated, ack.body.skipped], [2, 0]);
    const again = await call("POST", "/api/rmm/alerts/bulk", { ids, action: "ack" });
    assert.deepEqual([again.body.updated, again.body.skipped], [0, 2], "schon bestätigt → übersprungen");
    const acked = await call("GET", `/api/rmm/alerts?status=acknowledged&q=LISTE`);
    assert.equal(acked.body.total, 2);
    assert.ok(acked.body.items.every((a) => a.note === "Kunde informiert" && a.acknowledged_by === "tester"));

    const until = new Date(Date.now() + 3 * 3600000).toISOString();
    const sup = await call("POST", "/api/rmm/alerts/bulk", { ids: [ids[0]], action: "suppress", until });
    assert.equal(sup.body.updated, 1);
    const row = (await q(`SELECT status, suppressed_until FROM rmm_alerts WHERE id = $1`, [ids[0]])).rows[0];
    assert.equal(row.status, "suppressed");
    assert.ok(Math.abs(new Date(row.suppressed_until) - new Date(until)) < 5000);
    // Abnahme M2: active = offen + bestätigt, die Menge, die Seitenleiste, Reiter und Dashboard zählen; ein unterdrückter Alarm ruht.
    assert.equal((await call("GET", `/api/rmm/alerts?status=active&q=LISTE`)).body.total, 1, "active: ohne den unterdrückten");
    assert.equal((await call("GET", `/api/rmm/alerts?status=live&q=LISTE`)).body.total, 2, "live: mit unterdrückten");
    assert.equal((await call("GET", `/api/rmm/alerts?status=suppressed&q=LISTE`)).body.total, 1);
    assert.equal((await call("POST", "/api/rmm/alerts/bulk", { ids, action: "suppress", until: new Date(Date.now() + 40 * 86400000).toISOString() })).status, 400);

    const noted = await call("PATCH", `/api/alerts/${ids[1]}`, { assignee: "Moritz" });
    assert.equal(noted.body.assignee, "Moritz");
    assert.equal(noted.body.note, "Kunde informiert", "Zuständiger ändert die Notiz nicht");

    const hist = await call("GET", `/api/alerts/${ids[1]}/history`);
    assert.equal(hist.status, 200);
    const actions = hist.body.items.map((i) => i.action);
    assert.ok(actions.includes("alert-opened"), `Öffnen der Engine im Verlauf: ${actions}`);
    assert.ok(actions.includes("alert-acknowledged") && actions.includes("alert-noted"), `eigene Einträge im Verlauf: ${actions}`);
    assert.ok(audit.some((e) => e.action === "alert-acknowledged" && /Alarm #\d+.*Notiz: Kunde informiert/.test(e.detail)));

    const res = await call("POST", "/api/rmm/alerts/bulk", { ids, action: "resolve" });
    assert.equal(res.body.updated, 2);
    assert.equal((await call("GET", `/api/rmm/alerts?q=LISTE`)).body.total, 0, "Vorgabe: nur lebende");
    assert.equal((await call("GET", `/api/rmm/alerts?status=resolved&q=LISTE`)).body.total, 2);
    assert.equal((await call("POST", "/api/rmm/alerts/bulk", { ids: [], action: "ack" })).status, 400);
    assert.equal((await call("POST", "/api/rmm/alerts/bulk", { ids, action: "constructor" })).status, 400);
    await q(`UPDATE rmm_checks SET enabled = false WHERE id = $1`, [ck]);
  });

  test("N10/N9: Sonderalarme nicht von Hand auflösbar; von Hand aufgelöst meldet das Ticket mit Notiz", async () => {
    const alertTickets = require("./lib/alert-tickets");
    const sent = [];
    require("@emha/stack-core/service-auth-testkit").install("doku");
    alertTickets.setFetch(async (_url, opts) => {
      sent.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ ok: true, action: "resolved", ticket: { label: "T-1", url: "https://t.example.test/#/tickets/1" } }) };
    });
    try {
      const c = await customer("Sonder GmbH");
      const d = await device(c, "PC-SONDER");
      const mk = async (kind, title, ticket = "") => (await q(
        `INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, severity, kind, ticket_label, ticket_url)
         VALUES ($1, $2, 'PC-SONDER', $3, 'critical', $4, $5, $6) RETURNING id`,
        [c, kind === "site" ? null : d.id, title, kind, ticket ? "T-1" : "", ticket])).rows[0].id;
      const incident = await mk("incident", "Vorfall: Ransomware-Verdacht");
      const gate = await mk("patch-gate", "Update zurückgehalten");
      const site = await mk("site", "Standort offline");
      const normal = await mk("", "Dienst gestoppt", "https://t.example.test/#/tickets/1");

      for (const [id, re] of [[incident, /Vorfall/], [gate, /Halt aufheben/], [site, /Standort/]]) {
        const r = await call("POST", `/api/alerts/${id}/resolve`, {});
        assert.equal(r.status, 409);
        assert.equal(r.body.code, "special-alert");
        assert.match(r.body.error, re);
      }
      // Bestätigen und Unterdrücken bleiben erlaubt.
      assert.equal((await call("POST", `/api/alerts/${site}/ack`, {})).status, 200);

      const bulk = await call("POST", "/api/rmm/alerts/bulk", { ids: [incident, gate, site, normal], action: "resolve", note: "erledigt vor Ort" });
      assert.deepEqual([bulk.body.updated, bulk.body.skipped, bulk.body.special], [1, 3, 3]);
      const st = (await q(`SELECT id, status FROM rmm_alerts WHERE id = ANY($1::int[]) ORDER BY id`, [[incident, gate, site, normal]])).rows;
      assert.deepEqual(st.map((r) => r.status), ["open", "open", "acknowledged", "resolved"]);
      assert.equal(sent.length, 1, "nur der Alarm mit Ticket meldet");
      assert.equal(sent[0].state, "resolved");
      assert.match(sent[0].note, /Von Hand aufgelöst von tester: erledigt vor Ort/);
      // Die Arbeitsliste kennt den Vorfall zum Vorfall-Alarm (Folgeaktion statt „Auflösen").
      const inc = (await q(`INSERT INTO rmm_incidents (customer_id, general_device_id, device_name, kind, opened_by, alert_id) VALUES ($1, $2, 'PC-SONDER', 'ransomware', 't', $3) RETURNING id`, [c, d.id, incident])).rows[0].id;
      const list = await call("GET", `/api/rmm/alerts?customer_id=${c}`);
      assert.equal(list.body.items.find((a) => a.id === incident).incident_id, inc);
    } finally {
      alertTickets.setFetch(null);
      require("@emha/stack-core/service-auth-testkit").install("doku"); // Grundzustand der Datei wiederherstellen
    }
  });

  test("Wartungsmodus: kein Alarm während des Fensters, Zähler läuft, danach öffnet der Alarm; Benachrichtigung schweigt", async () => {
    const c = await customer("Wartung GmbH");
    const loc = (await q(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Werk 2') RETURNING id`, [c])).rows[0].id;
    const dev = await device(c, "SRV-WARTUNG", { locationId: loc });
    const ck = await cpuCheck(c, { name: "CPU Wartung" });
    const bad = await call("POST", "/api/rmm/maintenance", { scope: "location", locationId: loc, hours: 24 * 31 });
    assert.equal(bad.status, 400, "höchstens 30 Tage");
    const m = await call("POST", "/api/rmm/maintenance", { scope: "location", locationId: loc, hours: 2, reason: "Serverumzug" });
    assert.equal(m.status, 200);
    assert.ok(audit.some((e) => e.action === "maintenance-started" && /Serverumzug/.test(e.detail)));

    await metric(dev, 99, 1);
    const r = await run();
    assert.equal((await alertsOf(dev, ck)).length, 0, "in Wartung kein Alarm");
    assert.ok(r.heldByMaintenance >= 1);
    const st = (await q(`SELECT consecutive_failures FROM rmm_check_state WHERE check_id = $1 AND general_device_id = $2`, [ck, dev.id])).rows[0];
    assert.equal(st.consecutive_failures, 1, "der Zähler läuft trotzdem");

    const list = await call("GET", `/api/rmm/maintenance?device_id=${dev.id}`);
    assert.equal(list.body.items.length, 1);
    assert.equal(list.body.items[0].active, true);

    // Bestehender offener Alarm eines anderen Checks + Benachrichtigungsregel: schweigt in Wartung.
    const other = await q(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, severity) VALUES ($1, $2, 'SRV-WARTUNG', 'Alt', 'critical') RETURNING id`, [c, dev.id]);
    await q(`INSERT INTO rmm_notification_rules (name, channel, recipients, min_severity, created_at) VALUES ('Alle', 'email', 'a@b.de', 'info', now() - interval '1 day')`);
    const free = await device(c, "PC-FREI");
    await q(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, severity) VALUES ($1, $2, 'PC-FREI', 'Frei', 'critical')`, [c, free.id]);
    const sent = [];
    const stackMail = { sendMail: async (m) => { sent.push(m.subject); return { ok: true }; }, notify: async () => ({ ok: true, sent: 0 }) };
    await notifier.run(db.pool, { openSecret: () => ({}), stackMail, baseUrl: "" });
    assert.ok(sent.some((s) => s.includes("Frei")), "Gerät ohne Wartung wird gemeldet");
    assert.ok(!sent.some((s) => s.includes("Alt")), "keine Meldung für Geräte in Wartung");

    const end = await call("POST", `/api/rmm/maintenance/${m.body.ids[0]}/end`);
    assert.equal(end.status, 200);
    assert.equal((await call("POST", `/api/rmm/maintenance/${m.body.ids[0]}/end`)).status, 409);
    await metric(dev, 99, 0);
    await run();
    assert.equal((await alertsOf(dev, ck)).length, 1, "nach dem Fenster öffnet die nächste Fehl-Messung den Alarm");
    await q(`DELETE FROM rmm_alerts WHERE id = $1`, [other.rows[0].id]);
    await q(`UPDATE rmm_checks SET enabled = false WHERE id = $1`, [ck]);
  });

  test("Wartung für viele Geräte auf einmal (deviceIds)", async () => {
    const c = await customer("Viele GmbH");
    const a = await device(c, "PC-V1");
    const b = await device(c, "PC-V2");
    const out = await call("POST", "/api/rmm/maintenance", { deviceIds: [a.id, b.id], until: new Date(Date.now() + 3600000).toISOString() });
    assert.equal(out.body.created, 2);
    assert.equal((await call("POST", "/api/rmm/maintenance", { deviceIds: [999999], hours: 1 })).status, 404);
    // "Alle Geräte" markiert die Geräte in Wartung und liefert die Agent-ID für Sammelaktionen (R3).
    const { queryDeviceFileItemsAllCustomers } = require("./device-file-routes");
    const list = await queryDeviceFileItemsAllCustomers(db.pool, { customer: c });
    assert.deepEqual(list.items.map((i) => [i.name, i.inMaintenance, i.agentId]), [["PC-V1", true, a.agentId], ["PC-V2", true, b.agentId]]);
    // Geräterolle für viele Agenten ("Richtlinie zuweisen").
    const role = await call("POST", "/api/rmm/agents/role", { agentIds: [a.agentId, b.agentId], role: "windows-notebook" });
    assert.equal(role.body.updated, 2);
    assert.equal((await call("POST", "/api/rmm/agents/role", { agentIds: [a.agentId], role: "toaster" })).status, 400);
    assert.deepEqual((await q(`SELECT DISTINCT role FROM rmm_agents WHERE id = ANY($1::int[])`, [[a.agentId, b.agentId]])).rows.map((r) => r.role), ["windows-notebook"]);
  });

  test("Check-Geltungsbereich Rolle, Ausnahme je Gerät, eigene Schwelle, Treffer-Zahl", async () => {
    const c = await customer("Bereich GmbH");
    const srv = await device(c, "SRV-BEREICH", { os: "Windows Server 2022 Standard" });
    const pc = await device(c, "PC-BEREICH");
    const created = await call("POST", "/api/rmm/checks", {
      name: "CPU Server", type: "cpu_percent", params: { greaterThan: "90" }, severity: "warning", failure_threshold: 1,
      customer_id: c, scope_role: "any-server",
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const ck = created.body.id;
    assert.equal((await call("POST", "/api/rmm/checks", { name: "x", type: "cpu_percent", params: { greaterThan: 90 }, severity: "warning", failure_threshold: 1, scope_role: "quatsch" })).status, 400);
    const loc = (await q(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Fremd') RETURNING id`, [await customer("Fremd GmbH")])).rows[0].id;
    assert.equal((await call("POST", "/api/rmm/checks", { name: "x", type: "cpu_percent", params: { greaterThan: 90 }, severity: "warning", failure_threshold: 1, customer_id: c, scope_location_id: loc })).status, 400, "fremder Standort");

    const list = await call("GET", "/api/rmm/checks");
    assert.equal(list.body.items.find((x) => x.id === ck).matches, 1, "nur der Server");

    await metric(srv, 99, 1);
    await metric(pc, 99, 1);
    await run();
    assert.equal((await alertsOf(srv, ck)).length, 1);
    assert.equal((await alertsOf(pc, ck)).length, 0, "Arbeitsplatz ist nicht im Geltungsbereich");

    // Eigene Schwelle: 99 % liegt unter 100 → in Ordnung, der Alarm löst sich mit der nächsten Messung.
    assert.equal((await call("PUT", `/api/rmm/checks/${ck}/overrides/${srv.id}`, { mode: "threshold", params: { greaterThan: 100 } })).status, 200);
    assert.equal((await call("PUT", `/api/rmm/checks/${ck}/overrides/${srv.id}`, { mode: "threshold", params: { service: "x" } })).status, 400);
    await metric(srv, 99, 0);
    await run();
    assert.equal((await alertsOf(srv, ck)).filter((a) => a.status !== "resolved").length, 0);

    // Ausnehmen: der Check zählt das Gerät nicht mehr, ein lebender Alarm schließt sich.
    await q(`DELETE FROM rmm_check_overrides WHERE check_id = $1`, [ck]);
    await q(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, check_id, title, severity) VALUES ($1, $2, 'SRV-BEREICH', $3, 'CPU Server', 'warning')`, [c, srv.id, ck]);
    assert.equal((await call("PUT", `/api/rmm/checks/${ck}/overrides/${srv.id}`, { mode: "exclude", note: "Rendermaschine" })).status, 200);
    await run();
    assert.equal((await alertsOf(srv, ck)).filter((a) => a.status !== "resolved").length, 0, "ausgenommen → geschlossen");
    const after = await call("GET", "/api/rmm/checks");
    assert.equal(after.body.items.find((x) => x.id === ck).matches, 0);
    assert.equal((await call("GET", `/api/rmm/checks/${ck}/overrides`)).body.items[0].note, "Rendermaschine");
    assert.equal((await call("DELETE", `/api/rmm/checks/${ck}/overrides/${srv.id}`)).status, 204);

    // Rolle nachträglich auf Arbeitsplätze: der Server-Alarm (falls einer steht) schließt sich.
    await q(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, check_id, title, severity) VALUES ($1, $2, 'SRV-BEREICH', $3, 'CPU Server', 'warning')`, [c, srv.id, ck]);
    assert.equal((await call("PATCH", `/api/rmm/checks/${ck}`, { scope_role: "any-workstation" })).status, 200);
    await run();
    assert.equal((await alertsOf(srv, ck)).filter((a) => a.status !== "resolved").length, 0, "außerhalb des Geltungsbereichs → geschlossen");
    await q(`UPDATE rmm_checks SET enabled = false WHERE id = $1`, [ck]);
  });

  test("Leistungsverlauf: 24 h in 5-Minuten-Eimern, 7 Tage aus Stundenwerten + Rohwerten, Schwelle aus geltendem Check, Prognose", async () => {
    const c = await customer("Leistung GmbH");
    const dev = await device(c, "PC-LEISTUNG");
    for (let i = 0; i < 6; i++) {
      await q(`INSERT INTO rmm_device_metrics (general_device_id, agent_id, collected_at, cpu_percent, mem_percent, disks)
               VALUES ($1, $2, now() - ($3 || ' minutes')::interval, $4, 50, $5)`,
        [dev.id, dev.agentId, String(i * 10), 20 + i, JSON.stringify([{ drive: "C:", freeGb: 40, totalGb: 100 }])]);
    }
    // Stundenwerte: C: fällt über 5 Tage von 50 % auf 25 % → ~5 Tage bis voll.
    for (let d = 5; d >= 1; d--) {
      await q(`INSERT INTO rmm_device_metrics_hourly (general_device_id, hour, cpu_avg, mem_avg, disk_c_free_min, samples)
               VALUES ($1, date_trunc('hour', now()) - ($2 || ' days')::interval, 10, 40, $3, 12)`, [dev.id, String(d), 25 + d * 5]);
    }
    await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold) VALUES ($1, 'CPU streng', 'cpu_percent', '{"greaterThan":80}', 'warning', 1)`, [c]);
    await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, scope_role) VALUES ($1, 'CPU Server', 'cpu_percent', '{"greaterThan":50}', 'warning', 1, 'any-server')`, [c]);
    const day = await call("GET", `/api/devices/${dev.id}/metrics?range=24h`);
    assert.equal(day.status, 200);
    assert.ok(day.body.points.length >= 5 && day.body.points.length <= 6);
    assert.equal(day.body.points[day.body.points.length - 1].disk, 40);
    assert.equal(day.body.thresholds.cpu, 80, "der Server-Check gilt für den Arbeitsplatz nicht");
    // Geräteseite (2026-09-30): letzte Stunde in Minuten-Eimern — die sechs Rohwerte der letzten 50 Minuten.
    const hour = await call("GET", `/api/devices/${dev.id}/metrics?range=1h`);
    assert.equal(hour.body.range, "1h");
    assert.equal(hour.body.points.length, 6);
    assert.equal(hour.body.points[hour.body.points.length - 1].cpu, 20);
    const week = await call("GET", `/api/devices/${dev.id}/metrics?range=7d`);
    assert.ok(week.body.points.length >= 6, "Stundenwerte plus die jüngsten Rohwerte");
    assert.equal(typeof week.body.forecast.diskFullDays, "number");
    // 1 Jahr (Migration 040): Tageswerte, fehlende Tage aus den Stundenwerten.
    await q(`INSERT INTO rmm_device_metrics_daily (general_device_id, day, cpu_avg, mem_avg, disk_c_free_min, samples)
             VALUES ($1, (now() - interval '100 days')::date, 12, 40, 70, 288)`, [dev.id]);
    const year = await call("GET", `/api/devices/${dev.id}/metrics?range=1y`);
    assert.equal(year.status, 200, JSON.stringify(year.body));
    assert.equal(year.body.range, "1y");
    assert.ok(year.body.points.length >= 6, "ein Tageswert plus fünf Tage aus Stundenwerten");
    assert.equal(year.body.points[0].disk, 70);
    assert.equal((await call("GET", `/api/devices/999999/metrics`)).status, 404);
  });

  // --- R9: stufenweise Ausrollung, Abbrechen, Fehlgeschlagene erneut ---------------------------
  const jobEngine = require("./rmm/job-engine");
  const runTargets = (runId) => q(`SELECT agent_id, status, detail FROM rmm_job_run_targets WHERE run_id = $1 ORDER BY hostname`, [runId]).then((r) => r.rows);
  async function finishCommands(runId, status) {
    await q(`UPDATE rmm_commands SET status = $2, finished_at = now() WHERE job_run_id = $1 AND status IN ('queued', 'delivered', 'running')`, [runId, status]);
    await jobEngine.tick(db.pool, { logAudit });
  }

  test("Stufenweise Ausrollung: erst die Testgruppe, Rest wartet; Freigabe von Hand; Abbrechen zieht wartende Befehle zurück", async () => {
    const c = await customer("Rollout GmbH");
    const devs = [];
    for (const n of ["A", "B", "C", "D"]) devs.push(await device(c, `PC-ROLL-${n}`));
    const r = await call("POST", "/api/rmm/mass-action", {
      type: "RUN_METRICS", params: {}, customerId: c, target: { agentIds: devs.map((d) => d.agentId) },
      rollout: { testCount: 1, maxFailPercent: 0 },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    let t = await runTargets(r.body.runId);
    assert.deepEqual(t.map((x) => x.status), ["running", "held", "held", "held"], "PC-ROLL-A ist die Testgruppe");
    await finishCommands(r.body.runId, "success");
    const run = (await q(`SELECT rollout, finished_at FROM rmm_job_runs WHERE id = $1`, [r.body.runId])).rows[0];
    assert.equal(run.rollout.waiting, true, "ohne auto wartet der Lauf auf die Freigabe");
    assert.equal(run.finished_at, null);
    const rel = await call("POST", `/api/rmm/job-runs/${r.body.runId}/release`);
    assert.equal(rel.body.released, 3);
    t = await runTargets(r.body.runId);
    assert.deepEqual(t.map((x) => x.status), ["success", "running", "running", "running"]);
    const cancel = await call("POST", `/api/rmm/job-runs/${r.body.runId}/cancel`);
    assert.equal(cancel.status, 200);
    assert.equal(cancel.body.withdrawn, 3);
    t = await runTargets(r.body.runId);
    assert.deepEqual(t.map((x) => x.status), ["success", "cancelled", "cancelled", "cancelled"]);
    assert.ok((await q(`SELECT finished_at FROM rmm_job_runs WHERE id = $1`, [r.body.runId])).rows[0].finished_at, "abgebrochen = fertig");
    assert.equal((await call("POST", `/api/rmm/job-runs/${r.body.runId}/cancel`)).status, 409);
    assert.equal((await call("POST", "/api/rmm/mass-action", { type: "RUN_METRICS", params: {}, customerId: c, target: { agentIds: [devs[0].agentId] }, rollout: { testCount: 0 } })).status, 400);
    // M1: Testgruppe trifft kein Zielgerät bzw. alle → 400, nie still auf alle.
    const runsBefore = (await q(`SELECT count(*)::int AS n FROM rmm_job_runs`)).rows[0].n;
    const none = await call("POST", "/api/rmm/mass-action", { type: "RUN_METRICS", params: {}, customerId: c, target: { agentIds: devs.map((d) => d.agentId) }, rollout: { testAgentIds: [999999] } });
    assert.equal(none.status, 400);
    assert.match(none.body.error, /keines der Zielgeräte/);
    const all = await call("POST", "/api/rmm/mass-action", { type: "RUN_METRICS", params: {}, customerId: c, target: { agentIds: devs.map((d) => d.agentId) }, rollout: { testCount: 10 } });
    assert.equal(all.status, 400);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_job_runs`)).rows[0].n, runsBefore, "kein Lauf angelegt");
  });

  test("Abbruch zwischen Ergebnis und nächstem Schritt schaltet nichts weiter (M2)", async () => {
    const c = await customer("Race GmbH");
    const d = await device(c, "PC-RACE");
    const job = { id: null, customer_id: c, name: "Zwei Schritte", window_minutes: 60, secret_args: "",
      steps: [{ key: "aaaaaa1", type: "RUN_METRICS", params: {} }, { key: "aaaaaa2", type: "RUN_INVENTORY", params: {} }], target: { agentIds: [d.agentId] } };
    const { run } = await jobEngine.startRun(db.pool, job, {});
    // Abbruch "gleichzeitig": der Lauf ist abgebrochen, der Zieleintrag steht aber noch auf running.
    await q(`UPDATE rmm_job_runs SET cancelled_at = now(), cancelled_by = 'x' WHERE id = $1`, [run.id]);
    const cmd = (await q(`UPDATE rmm_commands SET status = 'success', finished_at = now() WHERE job_run_id = $1 RETURNING *`, [run.id])).rows[0];
    await jobEngine.onCommandFinished(db.pool, cmd, {});
    const t = await runTargets(run.id);
    assert.deepEqual(t.map((x) => x.status), ["cancelled"]);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_commands WHERE job_run_id = $1`, [run.id])).rows[0].n, 1, "kein zweiter Schritt eingereicht");
    assert.ok((await q(`SELECT finished_at FROM rmm_job_runs WHERE id = $1`, [run.id])).rows[0].finished_at);
    assert.match((await jobEngine.releaseHeld(db.pool, run.id)).error, /beendet/);
  });

  test("Stufenweise Ausrollung: zu viele Fehler in der Testgruppe stoppen den Rest; Fehlgeschlagene erneut nur für diese", async () => {
    const c = await customer("Stopp GmbH");
    const devs = [];
    for (const n of ["A", "B", "C"]) devs.push(await device(c, `PC-STOP-${n}`));
    const r = await call("POST", "/api/rmm/mass-action", {
      type: "RUN_METRICS", params: {}, customerId: c, target: { agentIds: devs.map((d) => d.agentId) },
      rollout: { testCount: 1, maxFailPercent: 0, auto: true },
    });
    await finishCommands(r.body.runId, "failed");
    const t = await runTargets(r.body.runId);
    assert.deepEqual(t.map((x) => x.status), ["failed", "cancelled", "cancelled"]);
    assert.match(t[1].detail, /gestoppt: 100 %/);
    const run = (await q(`SELECT rollout, finished_at FROM rmm_job_runs WHERE id = $1`, [r.body.runId])).rows[0];
    assert.equal(run.rollout.stage, "stopped");
    assert.ok(run.finished_at);
    const retry = await call("POST", `/api/rmm/job-runs/${r.body.runId}/retry`);
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    assert.equal(retry.body.targets, 1, "nur das fehlgeschlagene Gerät");
    assert.equal((await q(`SELECT retry_of, trigger FROM rmm_job_runs WHERE id = $1`, [retry.body.runId])).rows[0].retry_of, r.body.runId);
    assert.equal((await call("POST", `/api/rmm/job-runs/${retry.body.runId}/retry`)).status, 409, "läuft noch");
    const twice = await call("POST", `/api/rmm/job-runs/${r.body.runId}/retry`);
    assert.equal(twice.status, 409, "Doppelklick: zweite Wiederholung binnen 60 s abgelehnt");
    assert.equal(twice.body.runId, retry.body.runId);
    const list = await call("GET", "/api/rmm/job-runs?state=open&limit=5");
    assert.ok(list.body.items.some((x) => x.id === retry.body.runId));
    assert.ok(list.body.total >= 1);
  });

  test("Patches: Sammelfreigabe, Schnellregel (Ablehnung bleibt), Drill-down mit Klartext, Installieren je Gerät", async () => {
    const c = await customer("Patch GmbH");
    const a = await device(c, "PC-PATCH-A");
    const b = await device(c, "PC-PATCH-B");
    const U1 = "11111111-1111-1111-1111-111111111111", U2 = "22222222-2222-2222-2222-222222222222", U3 = "33333333-3333-3333-3333-333333333333";
    const ins = (agentId, u, sev, cats, status, result = "") => q(
      `INSERT INTO rmm_device_patches (agent_id, update_id, title, severity, categories, status, released_at, last_result)
       VALUES ($1, $2, $3, $4, $5, $6, now() - interval '3 days', $7)`, [agentId, u, `Update ${u.slice(0, 1)}`, sev, cats, status, result]);
    await ins(a.agentId, U1, "Critical", ["Security Updates"], "detected");
    await ins(b.agentId, U1, "Critical", ["Security Updates"], "failed", "Installation fehlgeschlagen: 0x80070070");
    await ins(a.agentId, U2, "", ["Definition Updates"], "detected");
    await ins(a.agentId, U3, "Important", ["Sicherheitsupdates"], "detected");
    // U3 ist für den Kunden abgelehnt — die Schnellregel darf das nicht überschreiben.
    await q(`INSERT INTO rmm_patch_approvals (update_id, customer_id, decision, decided_by) VALUES ($1, $2, 'declined', 'x')`, [U3, c]);

    const dry = await call("POST", "/api/rmm/patches/quick-approve", { customerId: c, dryRun: true });
    assert.deepEqual([dry.body.matching, dry.body.approved], [1, 0], "nur U1: U2 ist keine Sicherheit, U3 schon entschieden");
    const quick = await call("POST", "/api/rmm/patches/quick-approve", { customerId: c });
    assert.equal(quick.body.approved, 1);
    assert.equal((await q(`SELECT decision FROM rmm_patch_approvals WHERE update_id = $1 AND customer_id = $2`, [U3, c])).rows[0].decision, "declined");

    const bulk = await call("PUT", "/api/rmm/patches/approval-bulk", { updateIds: [U2, U3, "kaputt"], customerId: c, decision: "deferred", deferDays: 5 });
    assert.equal(bulk.body.updated, 2);
    assert.equal((await call("PUT", "/api/rmm/patches/approval-bulk", { updateIds: [U2], decision: "quatsch" })).status, 400);

    const drill = await call("GET", `/api/rmm/patches/${U1}/devices?customerId=${c}`);
    assert.deepEqual(drill.body.items.map((i) => [i.hostname, i.status]), [["PC-PATCH-B", "failed"], ["PC-PATCH-A", "detected"]]);
    assert.equal(drill.body.items[0].errorText, "Zu wenig Speicherplatz");

    const inst = await call("POST", `/api/rmm/patches/${U1}/install`, { agentIds: [a.agentId, b.agentId, 999999] });
    assert.equal(inst.status, 200);
    assert.equal(inst.body.queued + inst.body.skipped.length, 2, JSON.stringify(inst.body));
    assert.equal(inst.body.notPending, 1);
    // Abgelehnte Updates installiert auch die Sammelaktion nie (die Kundenentscheidung gewinnt).
    await call("PUT", "/api/rmm/patches/approval-bulk", { updateIds: [U2], customerId: c, decision: "declined" });
    const declined = await call("POST", `/api/rmm/patches/${U2}/install`, { agentIds: [a.agentId] });
    assert.equal(declined.body.queued, 0);
    assert.match(declined.body.skipped[0].reason, /abgelehnt/);
  });

  test("Patch-Übersicht: Kategorien unterschiedlicher Länge, Schwere nach Rang statt Alphabet (M3)", async () => {
    const c = await customer("Rang GmbH");
    const a = await device(c, "PC-RANG-A");
    const b = await device(c, "PC-RANG-B");
    const U = "44444444-4444-4444-4444-444444444444";
    await q(`INSERT INTO rmm_device_patches (agent_id, update_id, title, severity, categories, status, last_seen_at) VALUES ($1, $2, 'Rang', 'Low', '{Updates}', 'detected', now() - interval '1 hour')`, [a.agentId, U]);
    await q(`INSERT INTO rmm_device_patches (agent_id, update_id, title, severity, categories, status, last_seen_at) VALUES ($1, $2, 'Rang', 'Critical', '{"Security Updates","Windows 11"}', 'detected', now())`, [b.agentId, U]);
    const list = await call("GET", `/api/rmm/patches?customerId=${c}`);
    assert.equal(list.status, 200, JSON.stringify(list.body));
    const row = list.body.items.find((x) => x.update_id === U);
    assert.equal(row.severity, "Critical", "Critical schlägt Low, obwohl 'Low' > 'Critical' im Alphabet");
    assert.deepEqual(row.categories, ["Security Updates", "Windows 11"], "Kategorien der jüngsten Meldung");
    const dry = await call("POST", "/api/rmm/patches/quick-approve", { customerId: c, dryRun: true });
    assert.equal(dry.status, 200, JSON.stringify(dry.body));
    assert.equal(dry.body.matching, 1);
  });

  test("Agent-Lebenszyklus: veraltet, Dubletten über Kunden, außer Betrieb nehmen, Papierkorb, Wiederherstellen in Quarantäne", async () => {
    const c1 = await customer("Klon Eins GmbH");
    const c2 = await customer("Klon Zwei GmbH");
    const old = await device(c1, "PC-ALT");
    await q(`UPDATE rmm_agents SET last_seen_at = now() - interval '40 days', last_heartbeat_at = now() - interval '40 days' WHERE id = $1`, [old.agentId]);
    const k1 = await device(c1, "PC-KLON-1");
    const k2 = await device(c2, "PC-KLON-2");
    await q(`UPDATE rmm_agents SET machine_guid = 'GUID-KLON' WHERE id = ANY($1::int[])`, [[k1.agentId, k2.agentId]]);
    const lc = await call("GET", "/api/rmm/agents/lifecycle?days=30");
    assert.ok(lc.body.stale.some((a) => a.id === old.agentId));
    assert.ok(!lc.body.stale.some((a) => a.id === k1.agentId));
    const g = lc.body.duplicates.find((x) => x.value === "GUID-KLON");
    assert.deepEqual(g.agents.map((a) => a.id).sort(), [k1.agentId, k2.agentId].sort());

    const cmd = await q(`INSERT INTO rmm_commands (customer_id, agent_id, type, params, status, expires_at) VALUES ($2, $1, 'RUN_METRICS', '{}', 'queued', now() + interval '1 hour') RETURNING id`, [old.agentId, c1]);
    const ret = await call("POST", "/api/rmm/agents/retire", { agentIds: [old.agentId], reason: "Gerät verschrottet" });
    assert.equal(ret.body.retired, 1);
    assert.equal((await q(`SELECT status FROM rmm_commands WHERE id = $1`, [cmd.rows[0].id])).rows[0].status, "cancelled");
    const after = await call("GET", "/api/rmm/agents/lifecycle?days=30");
    assert.ok(!after.body.stale.some((a) => a.id === old.agentId), "gesperrt → nicht mehr veraltet");
    assert.ok(after.body.trash.some((a) => a.id === old.agentId && a.retired_by === "tester"));
    assert.ok(audit.some((e) => e.action === "retired" && /verschrottet/.test(e.detail)));

    assert.equal((await call("POST", `/api/rmm/agents/${k1.agentId}/restore`)).status, 409, "nicht im Papierkorb");
    assert.equal((await call("POST", `/api/rmm/agents/${old.agentId}/restore`)).status, 200);
    const back = (await q(`SELECT status, retired_at, revoked_at FROM rmm_agents WHERE id = $1`, [old.agentId])).rows[0];
    assert.deepEqual([back.status, back.retired_at, back.revoked_at], ["quarantined", null, null]);
  });

  // Tiefe-Runde P0-4: ein aktiver Agent je Gerät (Migration 040).
  test("Wiederherstellen auf ein inzwischen belegtes Gerät: ohne Gerät zurück, als Dublette sichtbar", async () => {
    const c = await customer("Tausch GmbH");
    const alt = await device(c, "PC-TAUSCH");
    assert.equal((await call("POST", "/api/rmm/agents/retire", { agentIds: [alt.agentId] })).body.retired, 1);
    const neu = (await q(
      `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, last_seen_at)
       VALUES ($1, $2, 'PC-TAUSCH-NEU', 'wl-hash-neu', now()) RETURNING id`, [c, alt.id])).rows[0].id;
    const r = await call("POST", `/api/rmm/agents/${alt.agentId}/restore`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.unlinked, true);
    const row = (await q(`SELECT status, general_device_id, link_conflict_device_id FROM rmm_agents WHERE id = $1`, [alt.agentId])).rows[0];
    assert.deepEqual([row.status, row.general_device_id, row.link_conflict_device_id], ["quarantined", null, alt.id]);
    const lc = await call("GET", "/api/rmm/agents/lifecycle?days=30");
    const g = lc.body.duplicates.find((x) => x.kind === "device" && x.value === String(alt.id));
    assert.ok(g, "Dublettengruppe je Gerät");
    assert.deepEqual(g.agents.map((a) => a.id).sort(), [alt.agentId, neu].sort());
    assert.ok(g.agents.every((a) => a.device_name === "PC-TAUSCH"));
  });

  test("Vorlage anwenden: legt an, zweimal anwenden legt nichts doppelt an", async () => {
    const c = await customer("Vorlage GmbH");
    const first = await call("POST", "/api/rmm/check-templates/workstation/apply", { customer_id: c });
    assert.equal(first.status, 200);
    assert.ok(first.body.created >= 3);
    const second = await call("POST", "/api/rmm/check-templates/workstation/apply", { customer_id: c });
    assert.equal(second.body.created, 0);
    const rows = (await q(`SELECT scope_role, template_key FROM rmm_checks WHERE customer_id = $1`, [c])).rows;
    assert.equal(rows.length, first.body.created);
    assert.ok(rows.every((r) => r.scope_role === "any-workstation" && r.template_key));
    assert.equal((await call("POST", "/api/rmm/check-templates/__proto__/apply", {})).status, 404);
  });

  // Re-Audit R1, N1/N2 (Paket S1): Wartung schaltet Sicherheits-Checks und Vorfall-/Hilfe-Alarme
  // nicht stumm.
  test("Wartung × Sicherheit: „immer melden“ öffnet und benachrichtigt, gewöhnliche Checks schweigen, Behebung ruht", async () => {
    const c = await customer("Migration Zwei Wochen GmbH");
    const dev = await device(c, "SRV-MIGRATION");
    // Vorlage Sicherheit setzt das Flag, ebenso Defender/Firewall im Grundschutz; Platte nicht.
    await call("POST", "/api/rmm/check-templates/security/apply", { customer_id: c });
    await call("POST", "/api/rmm/check-templates/workstation/apply", { customer_id: c });
    const flags = new Map((await q(`SELECT template_key, ignore_maintenance FROM rmm_checks WHERE customer_id = $1`, [c])).rows.map((r) => [r.template_key, r.ignore_maintenance]));
    assert.equal(flags.get("sec-defender-threat"), true);
    assert.equal(flags.get("sec-bitlocker"), true);
    assert.equal(flags.get("ws-defender"), true);
    assert.equal(flags.get("ws-disk-10"), false);
    await q(`UPDATE rmm_checks SET enabled = false WHERE customer_id = $1`, [c]);
    // Formular: Defender aus ohne Angabe → an; ausdrücklich aus bleibt aus; PATCH ohne Feld behält es.
    const def = await call("POST", "/api/rmm/checks", { name: "Defender aus (Kunde)", type: "defender_off", params: {}, severity: "error", failure_threshold: 1, customer_id: c,
      remediation: { type: "SERVICE_START", params: { service: "WinDefend" } } });
    assert.equal(def.status, 200, JSON.stringify(def.body));
    assert.equal(def.body.ignore_maintenance, true);
    const off = await call("POST", "/api/rmm/checks", { name: "Firewall egal", type: "firewall_off", params: {}, severity: "error", failure_threshold: 1, customer_id: c, ignore_maintenance: false });
    assert.equal(off.body.ignore_maintenance, false);
    const renamed = await call("PATCH", `/api/rmm/checks/${def.body.id}`, { name: "Defender aus" });
    assert.equal(renamed.body.ignore_maintenance, true);
    await q(`UPDATE rmm_checks SET enabled = false WHERE id = $1`, [off.body.id]);
    const cpu = await cpuCheck(c, { name: "CPU Migration", severity: "error" });

    await q(`INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled) VALUES ('auto_remediation', 'customer', $1, true)`, [c]);
    await call("POST", "/api/rmm/maintenance", { scope: "customer", customerId: c, hours: 24 * 14, reason: "Migration" });
    await q(`INSERT INTO rmm_device_metrics (general_device_id, agent_id, collected_at, cpu_percent, defender_ok) VALUES ($1, $2, now(), 99, false)`, [dev.id, dev.agentId]);
    const r = await run();
    assert.equal((await alertsOf(dev, cpu)).length, 0, "gewöhnlicher Check schweigt in Wartung");
    const sec = await alertsOf(dev, def.body.id);
    assert.equal(sec.length, 1, "Defender aus öffnet auch in Wartung");
    assert.ok(r.heldByMaintenance >= 1);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_commands WHERE agent_id = $1 AND source = 'automation'`, [dev.agentId])).rows[0].n, 0, "keine Behebung in Wartung");
    assert.equal(sec[0].remediation_command_id, null);

    // Vorfall- und Hilfe-Alarm auf demselben Gerät + ein gewöhnlicher offener Alarm.
    await q(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, severity, kind) VALUES ($1, $2, 'SRV-MIGRATION', 'Vorfall: Ransomware-Verdacht', 'critical', 'incident'),
             ($1, $2, 'SRV-MIGRATION', 'Hilfe angefordert von Max', 'warning', 'help'), ($1, $2, 'SRV-MIGRATION', 'Stumm in Wartung', 'critical', '')`, [c, dev.id]);
    await q(`DELETE FROM rmm_notification_rules`);
    await q(`INSERT INTO rmm_notification_rules (name, channel, recipients, min_severity, created_at) VALUES ('Alle', 'email', 'a@b.de', 'info', now() - interval '1 day')`);
    const sent = [];
    const stackMail = { sendMail: async (m) => { sent.push(m.subject); return { ok: true }; }, notify: async () => ({ ok: true, sent: 0 }) };
    await notifier.run(db.pool, { openSecret: () => ({}), stackMail, baseUrl: "" });
    const mine = sent.filter((s) => s.includes("SRV-MIGRATION"));
    assert.ok(mine.some((s) => /Defender aus/.test(s)), `Sicherheits-Alarm gemeldet: ${mine}`);
    assert.ok(mine.some((s) => /Vorfall/.test(s)), "Vorfall gemeldet");
    assert.ok(mine.some((s) => /Hilfe angefordert/.test(s)), "Hilfe-Anfrage gemeldet");
    assert.ok(!mine.some((s) => /Stumm in Wartung/.test(s)), "gewöhnlicher Alarm schweigt");
    await q(`UPDATE rmm_checks SET enabled = false WHERE customer_id = $1`, [c]);
    await q(`UPDATE rmm_checks SET enabled = false WHERE id = $1`, [cpu]);
  });
}
