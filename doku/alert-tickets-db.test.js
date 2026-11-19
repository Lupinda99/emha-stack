// RMM-Alarm → Ticket gegen eine Wegwerf-Datenbank (Paket alarm-ticket): Migration 039, Auto-Regel
// je Check im Check-Lauf (firing beim Öffnen, resolved bei der Erholung), Knopf am Alarm, Schalter
// je Check. Der Aufruf an tickets ist per setFetch ersetzt. Läuft nur mit TEST_DB=1 (test-db.js).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const svcHeaders = (from) => require("@emha/stack-core/service-auth-testkit").headers(from, "doku");

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("alert-tickets-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
  process.env.TICKETS_URL = "http://tickets.test:3000";
  require("@emha/stack-core/service-auth-testkit").install("doku");
  process.env.PUBLIC_BASE_URL = "https://doku.example.test";
  const express = require("express");
  const rmmMonitor = require("./rmm/rmm-monitor");
  const alertTickets = require("./lib/alert-tickets");
  let db, server, base;
  let calls = [];
  let nextNumber = 5000;

  before(async () => {
    db = await freshDb();
    const app = express();
    app.use(express.json());
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
    });
    alertTickets.register(app, { pool: db.pool, requirePermission: () => true, logAudit: async () => {}, currentUser: () => "tester" });
    app.use("/api/internal/rmm/alert-ticket-closed", alertTickets.ticketClosedRouter({ express, getPool: () => db.pool }));
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    alertTickets.setFetch(null);
    await new Promise((r) => server.close(r));
    await db.drop();
  });
  beforeEach(() => {
    calls = [];
    alertTickets.setFetch(async (url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push({ url, headers: opts.headers, body });
      const n = ++nextNumber;
      const action = body.state === "resolved" ? "resolved" : "created";
      return { ok: true, status: 200, json: async () => ({ ok: true, action, ticket: { id: n, number: n, label: `T-${n}`, url: `https://tickets.example.test/#/tickets/${n}` } }) };
    });
  });

  const q = (sql, params) => db.pool.query(sql, params);
  const run = () => rmmMonitor.runChecks(db.pool, { logAudit: async () => {} });
  const http = (method, url, body) => fetch(base + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

  let seq = 0;
  async function device(customerId, name) {
    seq += 1;
    const d = (await q(`INSERT INTO general_devices (customer_id, name, geraetetyp) VALUES ($1, $2, 'Server') RETURNING id`, [customerId, name])).rows[0].id;
    const agentId = (await q(
      `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, service_mode, last_seen_at, last_heartbeat_at)
       VALUES ($1, $2, $3, $4, 'active', true, now(), now()) RETURNING id`, [customerId, d, name, `hash-at-${seq}`])).rows[0].id;
    return { id: d, agentId };
  }
  const metric = (dev, cpu, minutesAgo) => q(
    `INSERT INTO rmm_device_metrics (general_device_id, agent_id, collected_at, cpu_percent) VALUES ($1, $2, now() - ($3 || ' minutes')::interval, $4)`,
    [dev.id, dev.agentId, String(minutesAgo), cpu]);
  const alertsOf = (dev, checkId) => q(`SELECT * FROM rmm_alerts WHERE general_device_id = $1 AND check_id = $2 ORDER BY id`, [dev.id, checkId]).then((r) => r.rows);
  const mine = (checkId) => calls.filter((c) => c.body.externalId.startsWith(`check:${checkId}:`));

  test("Migration 039/061: Ticket-Regel standardmäßig Kundenvorgabe, Ticketspalten leer", async () => {
    const c = (await q(`INSERT INTO customers (name) VALUES ('Spalten GmbH') RETURNING id`)).rows[0].id;
    const check = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity) VALUES ($1, 'x', 'cpu_percent', '{"greaterThan":90}', 'warning') RETURNING *`, [c])).rows[0];
    assert.equal(check.ticket_mode, "inherit");
    const cols = (await q(`SELECT column_name FROM information_schema.columns WHERE table_name = 'rmm_alerts' AND column_name LIKE 'ticket_%'`)).rows.map((r) => r.column_name).sort();
    // ticket_external_id seit Migration 050 (Nahtstellen R3, B4: Ticket-ID nach Zusammenführung).
    assert.deepEqual(cols, ["ticket_external_id", "ticket_label", "ticket_url"]);
  });

  test("Auto-Regel: Öffnen meldet firing mit Gerät und Kunde, Erholung meldet resolved; Ticketnummer steht am Alarm", async () => {
    const c = (await q(`INSERT INTO customers (name, central_id) VALUES ('Auto GmbH', 'cent-auto') RETURNING id`)).rows[0].id;
    const dev = await device(c, "SRV-AUTO");
    const check = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, ticket_mode)
                            VALUES ($1, 'CPU hoch', 'cpu_percent', '{"greaterThan":90}', 'critical', 1, 'always') RETURNING id`, [c])).rows[0].id;
    await metric(dev, 99, 2);
    const r = await run();
    const [a] = await alertsOf(dev, check);
    assert.equal(a.status, "open");
    const fired = mine(check);
    assert.equal(fired.length, 1);
    const b = fired[0].body;
    assert.equal(fired[0].url, "http://tickets.test:3000/api/internal/alerts");
    assert.match(String(fired[0].headers["X-Service-Token"] || fired[0].headers["x-service-token"] || ""), /^v1\./);
    assert.equal(b.source, "doku-rmm");
    assert.equal(b.state, "firing");
    assert.equal(b.externalId, `check:${check}:device:${dev.id}`);
    assert.equal(b.severity, "critical");
    assert.equal(b.customerCentralId, "cent-auto");
    assert.deepEqual(b.deviceRef, { deviceId: String(dev.id), key: `g${dev.id}`, name: "SRV-AUTO", source: "general" });
    assert.equal(b.url, `https://doku.example.test/#/kunden/${c}/geraete/${dev.id}`);
    assert.ok(r.tickets >= 1);
    const [after1] = await alertsOf(dev, check);
    assert.match(after1.ticket_label, /^T-\d+$/);
    assert.match(after1.ticket_url, /^https:\/\/tickets\.example\.test\/#\/tickets\/\d+$/);

    calls = [];
    await run();
    assert.equal(mine(check).length, 0, "Alarm steht weiter: keine zweite Meldung");

    await metric(dev, 10, 0);
    await run();
    const resolved = mine(check);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].body.state, "resolved");
    assert.equal((await alertsOf(dev, check))[0].status, "resolved");
  });

  test("Ticket-Regel „nie“: kein Ticket; Knopf am Alarm legt eins an, danach wird auch die Erholung gemeldet", async () => {
    const c = (await q(`INSERT INTO customers (name, central_id) VALUES ('Knopf GmbH', 'cent-knopf') RETURNING id`)).rows[0].id;
    const dev = await device(c, "PC-KNOPF");
    const check = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, ticket_mode)
                            VALUES ($1, 'CPU Knopf', 'cpu_percent', '{"greaterThan":90}', 'warning', 1, 'never') RETURNING id`, [c])).rows[0].id;
    await metric(dev, 99, 2);
    await run();
    const [a] = await alertsOf(dev, check);
    assert.equal(a.status, "open");
    assert.equal(mine(check).length, 0);

    const res = await http("POST", `/api/rmm/alerts/${a.id}/ticket`, {});
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.action, "created");
    assert.match(data.ticket.label, /^T-\d+$/);
    assert.equal((await alertsOf(dev, check))[0].ticket_label, data.ticket.label);
    assert.equal(mine(check)[0].body.state, "firing");

    calls = [];
    await metric(dev, 10, 0);
    await run();
    assert.equal(mine(check).length, 1);
    assert.equal(mine(check)[0].body.state, "resolved");
    // Aufgelöst: der Knopf lehnt ab.
    assert.equal((await http("POST", `/api/rmm/alerts/${a.id}/ticket`, {})).status, 409);
    assert.equal((await http("POST", `/api/rmm/alerts/999999/ticket`, {})).status, 404);
  });

  test("Schalter je Check: prüft den Wert, 404 für unbekannte Checks, speichert", async () => {
    const check = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params) VALUES (NULL, 'Global', 'cpu_percent', '{"greaterThan":95}') RETURNING id`)).rows[0].id;
    assert.equal((await http("PUT", `/api/rmm/checks/${check}/ticket-rule`, { enabled: "ja" })).status, 400);
    assert.equal((await http("PUT", `/api/rmm/checks/999999/ticket-rule`, { enabled: true })).status, 404);
    const r = await http("PUT", `/api/rmm/checks/${check}/ticket-rule`, { enabled: true });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.ticket_mode, "always", "alter Wahrheitswert an → immer");
    assert.equal(body.intake, true);
    assert.equal((await q(`SELECT ticket_mode FROM rmm_checks WHERE id = $1`, [check])).rows[0].ticket_mode, "always");
    await q(`UPDATE rmm_checks SET enabled = false WHERE id = $1`, [check]);
  });

  test("Meldung erst nach Freigabe der Check-Sperre; bei Fehler Outbox, Wiederholung im nächsten Lauf", async () => {
    const c = (await q(`INSERT INTO customers (name, central_id) VALUES ('Outbox GmbH', 'cent-ob') RETURNING id`)).rows[0].id;
    const dev = await device(c, "SRV-OB");
    const check = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, ticket_mode)
                            VALUES ($1, 'CPU Outbox', 'cpu_percent', '{"greaterThan":90}', 'warning', 1, 'always') RETURNING id`, [c])).rows[0].id;
    let lockFree = null;
    alertTickets.setFetch(async (url, opts) => {
      // Während der Meldung ist die Check-Sperre frei (M4).
      const other = await db.pool.connect();
      try {
        lockFree = (await other.query(`SELECT pg_try_advisory_lock(7741) AS ok`)).rows[0].ok;
        if (lockFree) await other.query(`SELECT pg_advisory_unlock(7741)`);
      } finally { other.release(); }
      calls.push({ url, body: JSON.parse(opts.body) });
      throw new Error("ECONNREFUSED");
    });
    await metric(dev, 99, 2);
    await run();
    assert.equal(lockFree, true, "Check-Sperre ist beim Senden schon frei");
    const key = `check:${check}:device:${dev.id}`;
    let box = (await q(`SELECT * FROM rmm_ticket_outbox WHERE external_id = $1`, [key])).rows[0];
    assert.equal(box.state, "firing");
    assert.equal(box.attempts, 1);
    assert.ok(new Date(box.next_at) > new Date(), "Backoff: noch nicht fällig");
    calls = [];
    await run();
    assert.equal(mine(check).length, 0, "vor Ablauf des Backoffs kein neuer Versuch");

    // Fällig und tickets wieder da: Zustellung, Outbox leer, Ticketnummer am Alarm.
    await q(`UPDATE rmm_ticket_outbox SET next_at = now() - interval '1 second' WHERE external_id = $1`, [key]);
    alertTickets.setFetch(async (url, opts) => {
      calls.push({ url, body: JSON.parse(opts.body) });
      return { ok: true, status: 200, json: async () => ({ ok: true, action: "created", ticket: { id: 1, number: 1, label: "T-OB", url: "https://tickets.example.test/#/tickets/1" } }) };
    });
    await run();
    assert.equal(mine(check).length, 1);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_ticket_outbox WHERE external_id = $1`, [key])).rows[0].n, 0);
    assert.equal((await alertsOf(dev, check))[0].ticket_label, "T-OB");
  });

  test("ohne TICKETS_ALERTS_SECRET: Knopf antwortet 409, der Check-Lauf meldet nichts", async () => {
    const saved = (require("@emha/stack-core/service-auth").isReady() ? "1" : undefined);
    require("@emha/stack-core/service-auth-testkit").uninstall("doku");
    try {
      const c = (await q(`INSERT INTO customers (name) VALUES ('Ohne GmbH') RETURNING id`)).rows[0].id;
      const dev = await device(c, "PC-OHNE");
      const check = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, failure_threshold, ticket_mode)
                              VALUES ($1, 'CPU ohne', 'cpu_percent', '{"greaterThan":90}', 'warning', 1, 'always') RETURNING id`, [c])).rows[0].id;
      await metric(dev, 99, 1);
      await run();
      assert.equal(calls.length, 0);
      const [a] = await alertsOf(dev, check);
      assert.equal((await http("POST", `/api/rmm/alerts/${a.id}/ticket`, {})).status, 409);
    } finally {
      require("@emha/stack-core/service-auth-testkit").install("doku");
    }
  });

  // --- Re-Audit R1 (S4) -------------------------------------------------------------------------

  test("N9 Rückkanal: Ticket gelöst → normale Alarme aufgelöst, Sonderalarme bleiben; ohne Geheimnis 404", async () => {
    const c = (await q(`INSERT INTO customers (name) VALUES ('Rückkanal GmbH') RETURNING id`)).rows[0].id;
    const dev = await device(c, "PC-RK");
    const check = (await q(`INSERT INTO rmm_checks (customer_id, name, type) VALUES ($1, 'Platte', 'disk_free') RETURNING id`, [c])).rows[0].id;
    const ins = async (cols) => (await q(
      `INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, check_id, title, severity, kind, location_id)
       VALUES ($1, $2, 'PC-RK', $3, $4, 'error', $5, NULL) RETURNING id`, [c, cols.device ?? null, cols.check ?? null, cols.title, cols.kind || ""])).rows[0].id;
    const normal = await ins({ device: dev.id, check, title: "Platte voll" });
    // Wie agent-extras.js sie anlegt (seit Migration 046 kind 'help'; Nahtstellen R3, B1).
    const help = await ins({ device: dev.id, title: "Hilfe angefordert von Petra", kind: "help" });
    const site = await ins({ title: "Standort offline", kind: "site" });
    const body = { externalIds: [`check:${check}:device:${dev.id}`, `help:device:${dev.id}`, `site:${c}:0`], status: "geloest", ticketLabel: "T-77", actor: "anna" };
    const post = (headers) => fetch(`${base}/api/internal/rmm/alert-ticket-closed`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

    assert.equal((await post({})).status, 404, "ohne Geheimnis");
    assert.equal((await post({ "X-Internal-Auth": "falsch" })).status, 404);
    const bad = await fetch(`${base}/api/internal/rmm/alert-ticket-closed`, { method: "POST", headers: { "content-type": "application/json", ...svcHeaders("tickets") }, body: JSON.stringify({ externalIds: ["x"], status: "geloest" }) });
    assert.equal(bad.status, 400);
    const res = await post(svcHeaders("tickets"));
    assert.equal(res.status, 200);
    const out = await res.json();
    assert.equal(out.resolved, 2);
    assert.equal(out.skipped.length, 1);
    assert.match(out.skipped[0].reason, /Standort offline/);
    const st = async (id) => (await q(`SELECT status, resolved_by, detail FROM rmm_alerts WHERE id = $1`, [id])).rows[0];
    assert.equal((await st(normal)).status, "resolved");
    assert.match((await st(normal)).resolved_by, /Ticket T-77 \(anna\)/);
    assert.match((await st(normal)).detail, /aufgelöst: Ticket T-77/);
    assert.equal((await st(help)).status, "resolved");
    assert.equal((await st(site)).status, "open", "Standort-Alarm schließt nur mit dem Standort");
    assert.equal(calls.length, 0, "keine Meldung zurück an tickets");
  });

  test("B1: Hilfe-Alarm aus dem Tray (kind 'help') und Altbestand (kind '') schließen über den Rückkanal", async () => {
    const c = (await q(`INSERT INTO customers (name) VALUES ('Hilfe GmbH') RETURNING id`)).rows[0].id;
    const dev = await device(c, "PC-HILFE");
    const ins = (kind) => q(
      `INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, severity, kind)
       VALUES ($1, $2, 'PC-HILFE', 'Hilfe angefordert von Petra', 'warning', $3) RETURNING id`, [c, dev.id, kind]).then((r) => r.rows[0].id);
    const now = await ins("help");
    const legacy = await ins("");
    const out = await alertTickets.resolveForTicket(db.pool, { externalIds: [`help:device:${dev.id}`], status: "geloest", ticketLabel: "T-5", actor: "anna" });
    assert.equal(out.resolved, 2);
    const st = (await q(`SELECT id, status FROM rmm_alerts WHERE id = ANY($1::int[]) ORDER BY id`, [[now, legacy]])).rows;
    assert.deepEqual(st.map((r) => r.status), ["resolved", "resolved"]);
  });

  test("B4: Zusammenführung — der gewanderte Alarm meldet und schließt weiter unter der Ticket-ID des alten Geräts", async () => {
    const deviceMerge = require("./device-merge");
    const c = (await q(`INSERT INTO customers (name) VALUES ('Merge-Ticket GmbH') RETURNING id`)).rows[0].id;
    const keep = await device(c, "PC-NEU");
    const old = (await q(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'PC-ALT') RETURNING id`, [c])).rows[0].id;
    const check = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, ticket_mode) VALUES ($1, 'Platte', 'disk_free_percent', '{}', 'error', 'always') RETURNING id`, [c])).rows[0].id;
    const withTicket = (cols) => q(
      `INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, check_id, title, severity, kind, ticket_label, ticket_url)
       VALUES ($1, $2, 'PC-ALT', $3, $4, 'error', $5, 'T-9', 'https://tickets.example.test/#/tickets/9') RETURNING id`,
      [c, old, cols.check ?? null, cols.title, cols.kind || ""]).then((r) => r.rows[0].id);
    const disk = await withTicket({ check, title: "Platte" });
    const help = await withTicket({ title: "Hilfe angefordert von Petra", kind: "help" });
    const noTicket = (await q(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, severity) VALUES ($1, $2, 'PC-ALT', 'x', 'warning') RETURNING id`, [c, old])).rows[0].id;

    await deviceMerge.mergeDevicesTx(db.pool, { customerId: c, keepId: keep.id, dropIds: [old], actor: "tester" });
    const rows = (await q(`SELECT id, general_device_id, ticket_external_id FROM rmm_alerts WHERE id = ANY($1::int[]) ORDER BY id`, [[disk, help, noTicket]])).rows;
    assert.deepEqual(rows.map((r) => r.general_device_id), [keep.id, keep.id, keep.id], "alle Alarme wandern");
    assert.deepEqual(rows.map((r) => r.ticket_external_id), [`check:${check}:device:${old}`, `help:device:${old}`, ""], "nur Alarme mit Ticket merken sich die ID");

    // Die nächste Meldung geht an dasselbe Ticket, nicht an ein neues unter g<neu>.
    await alertTickets.flush(db.pool, [{ alertId: disk, state: "resolved" }]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.externalId, `check:${check}:device:${old}`);

    // Ticket gelöst → tickets meldet die alten IDs; beide Alarme schließen.
    const out = await alertTickets.resolveForTicket(db.pool, { externalIds: [`check:${check}:device:${old}`, `help:device:${old}`], status: "geloest", ticketLabel: "T-9", actor: "anna" });
    assert.equal(out.resolved, 2);
    // Die abgeleitete neue ID trifft den gewanderten Alarm nicht (er gehört zum alten Ticket).
    const again = (await q(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, check_id, title, severity, ticket_external_id) VALUES ($1, $2, 'PC-NEU', $3, 'Platte', 'error', 'check:1:device:1') RETURNING id`, [c, keep.id, check])).rows[0].id;
    assert.equal((await alertTickets.resolveForTicket(db.pool, { externalIds: [`check:${check}:device:${keep.id}`], status: "geloest" })).resolved, 0);
    await q(`UPDATE rmm_alerts SET status = 'resolved' WHERE id = $1`, [again]);
  });

  test("Migration 047: die Outbox hält auch „stale“ (Zustand unbekannt), anderes weiter nicht", async () => {
    const c = (await q(`INSERT INTO customers (name) VALUES ('Outbox GmbH') RETURNING id`)).rows[0].id;
    const a = (await q(`INSERT INTO rmm_alerts (customer_id, device_name, title, severity) VALUES ($1, 'x', 'y', 'warning') RETURNING id`, [c])).rows[0].id;
    await q(`INSERT INTO rmm_ticket_outbox (external_id, alert_id, state, attempts, next_at) VALUES ('alert:999001', $1, 'stale', 1, now())`, [a]);
    await assert.rejects(q(`INSERT INTO rmm_ticket_outbox (external_id, alert_id, state, attempts, next_at) VALUES ('alert:999002', $1, 'kaputt', 1, now())`, [a]), /check/i);
    await q(`DELETE FROM rmm_ticket_outbox WHERE external_id = 'alert:999001'`);
  });
}
