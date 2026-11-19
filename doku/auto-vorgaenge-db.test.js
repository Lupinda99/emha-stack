// Paket P7 auto-vorgaenge gegen eine Wegwerf-Datenbank: Migration 061 (create_ticket an/aus →
// ticket_mode always/inherit, alte Spalte weg, CHECK), Auflösung beim Alarm über flush() mit echten
// Zeilen (3 Stufen × Kundenschalter an/aus × customers nicht erreichbar), Schalter je Check
// (PUT …/ticket-rule), Kundenschalter für den Editor (GET /api/rmm/customer-automation) und der
// Gerätezustand für tickets (keine Doppel-Tickets). Läuft nur mit TEST_DB=1 (test-db.js).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb, applyMigration } = require("./test-db");

if (!enabled) {
  test("auto-vorgaenge-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
  process.env.TICKETS_URL = "http://tickets.test:3000";
  require("@emha/stack-core/service-auth-testkit").install("doku");
  process.env.PUBLIC_BASE_URL = "https://doku.example.test";
  const express = require("express");
  const alertTickets = require("./lib/alert-tickets");
  const statusInternal = require("./lib/rmm-status-internal");

  // --- Migration 061 auf einem Altbestand -------------------------------------------------------------
  test("Migration 061: an → immer, aus → Kundenvorgabe, create_ticket entfernt, CHECK greift", async () => {
    const old = await freshDb({ upto: "060" });
    try {
      const q = (sql, p) => old.pool.query(sql, p);
      const c = (await q(`INSERT INTO customers (name) VALUES ('Alt GmbH') RETURNING id`)).rows[0].id;
      const on = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, create_ticket) VALUES ($1, 'an', 'cpu_percent', '{}', 'warning', true) RETURNING id`, [c])).rows[0].id;
      const off = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity) VALUES ($1, 'aus', 'cpu_percent', '{}', 'warning') RETURNING id`, [c])).rows[0].id;
      const global = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, create_ticket) VALUES (NULL, 'alle', 'cpu_percent', '{}', 'warning', true) RETURNING id`)).rows[0].id;
      await applyMigration(old.pool, "061");
      const mode = async (id) => (await q(`SELECT ticket_mode FROM rmm_checks WHERE id = $1`, [id])).rows[0].ticket_mode;
      assert.equal(await mode(on), "always");
      assert.equal(await mode(off), "inherit");
      assert.equal(await mode(global), "always");
      const cols = (await q(`SELECT column_name FROM information_schema.columns WHERE table_name = 'rmm_checks'`)).rows.map((r) => r.column_name);
      assert.ok(cols.includes("ticket_mode"));
      assert.ok(!cols.includes("create_ticket"), "alte Spalte weg");
      await assert.rejects(q(`UPDATE rmm_checks SET ticket_mode = 'manchmal' WHERE id = $1`, [on]), /rmm_checks_ticket_mode_check/);
      const fresh = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity) VALUES ($1, 'neu', 'cpu_percent', '{}', 'warning') RETURNING ticket_mode`, [c])).rows[0];
      assert.equal(fresh.ticket_mode, "inherit", "Vorgabe für neue Checks: Kundenvorgabe");
    } finally {
      await old.drop();
    }
  });

  // --- Auflösung mit echten Zeilen ------------------------------------------------------------------------
  let db, server, base;
  let calls = [];
  const lookups = [];

  before(async () => {
    db = await freshDb();
    const app = express();
    app.use(express.json());
    alertTickets.register(app, { pool: db.pool, requirePermission: () => true, logAudit: async () => {}, currentUser: () => "tester" });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
    alertTickets.setAutomation({
      async get(id) {
        lookups.push(id);
        if (id.startsWith("cent-on")) return { autoTickets: true, autoResolve: true, source: "fresh" };
        if (id.startsWith("cent-off")) return { autoTickets: false, autoResolve: false, source: "fresh" };
        return { autoTickets: true, autoResolve: true, source: "default" };
      },
    });
  });
  after(async () => {
    alertTickets.setFetch(null);
    alertTickets.setAutomation(null);
    await new Promise((r) => server.close(r));
    await db.drop();
  });
  beforeEach(() => {
    calls = [];
    lookups.length = 0;
    alertTickets.setFetch(async (url, opts) => {
      calls.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ ok: true, action: "created", ticket: { id: 1, number: 1, label: "T-1", url: "https://tickets.example.test/#/tickets/1" } }) };
    });
  });

  const q = (sql, params) => db.pool.query(sql, params);
  const http = (method, url, body) => fetch(base + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

  let seq = 0;
  async function customer(central) {
    seq += 1;
    const id = (await q(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [`Kunde ${seq} ${central || "ohne"}`])).rows[0].id;
    // central_id ist eindeutig: Kennung je Kunde, Präfix sagt dem Schalter-Stub, wie er steht.
    if (central) await q(`UPDATE customers SET central_id = $2 WHERE id = $1`, [id, `${central}-${seq}`]);
    return id;
  }
  async function alertFor(customerId, mode) {
    const check = (await q(`INSERT INTO rmm_checks (customer_id, name, type, params, severity, ticket_mode) VALUES ($1, $2, 'cpu_percent', '{}', 'error', $3) RETURNING id`, [customerId, `Check ${mode}`, mode])).rows[0].id;
    const dev = (await q(`INSERT INTO general_devices (customer_id, name, geraetetyp) VALUES ($1, $2, 'Server') RETURNING id`, [customerId, `SRV-${++seq}`])).rows[0].id;
    const alert = (await q(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, check_id, title, detail, severity) VALUES ($1, $2, 'SRV', $3, 'CPU', '', 'error') RETURNING id`, [customerId, dev, check])).rows[0].id;
    return { check, dev, alert };
  }
  const fire = async (alertId, ev = {}) => alertTickets.flush(db.pool, [{ alertId, state: "firing", ...ev }]);

  test("3 Stufen × Kundenschalter an/aus × customers nicht erreichbar", async () => {
    const on = await customer("cent-on");
    const off = await customer("cent-off");
    const down = await customer("cent-down");
    const expected = { always: [1, 1, 1], never: [0, 0, 0], inherit: [1, 0, 1] };
    for (const [mode, [eOn, eOff, eDown]] of Object.entries(expected)) {
      assert.equal(await fire((await alertFor(on, mode)).alert), eOn, `${mode} × an`);
      assert.equal(await fire((await alertFor(off, mode)).alert), eOff, `${mode} × aus`);
      assert.equal(await fire((await alertFor(down, mode)).alert), eDown, `${mode} × nicht erreichbar`);
    }
    assert.deepEqual([...new Set(lookups.map((id) => id.replace(/-\d+$/, "")))].sort(), ["cent-down", "cent-off", "cent-on"], "nur „Kundenvorgabe“ fragt den Kundenstamm");
    assert.equal(lookups.length, 3);
    // Kunde ohne zentrale Kennung: Vorgabe an.
    assert.equal(await fire((await alertFor(await customer(null), "inherit")).alert), 1);
  });

  test("Backup/Virenschutz ohne Check: Richtlinie an → Kundenvorgabe, aus → nie", async () => {
    const off = await customer("cent-off");
    const on = await customer("cent-on");
    const mk = async (c) => (await q(`INSERT INTO rmm_alerts (customer_id, device_name, title, detail, severity, kind, ticket_external_id) VALUES ($1, 'SRV', 'Backup', '', 'error', 'backup', $2) RETURNING id`, [c, `backup:job:${++seq}`])).rows[0].id;
    assert.equal(await fire(await mk(on), { mode: "inherit" }), 1);
    assert.equal(await fire(await mk(off), { mode: "inherit" }), 0);
    assert.equal(await fire(await mk(on), { mode: "never" }), 0);
  });

  test("PUT …/ticket-rule: Dreistufe, alter Wahrheitswert, ungültig 400, unbekannt 404", async () => {
    const c = await customer("cent-on");
    const { check } = await alertFor(c, "inherit");
    let r = await http("PUT", `/api/rmm/checks/${check}/ticket-rule`, { mode: "never" });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { id: check, ticket_mode: "never", intake: true });
    r = await http("PUT", `/api/rmm/checks/${check}/ticket-rule`, { enabled: true });
    assert.equal((await r.json()).ticket_mode, "always");
    assert.equal((await http("PUT", `/api/rmm/checks/${check}/ticket-rule`, { mode: "manchmal" })).status, 400);
    assert.equal((await http("PUT", `/api/rmm/checks/${check}/ticket-rule`, {})).status, 400);
    assert.equal((await http("PUT", "/api/rmm/checks/999999/ticket-rule", { mode: "always" })).status, 404);
    assert.equal((await q(`SELECT ticket_mode FROM rmm_checks WHERE id = $1`, [check])).rows[0].ticket_mode, "always");
  });

  test("GET /api/rmm/customer-automation: Schalter des Kunden für „Kundenvorgabe (derzeit an/aus)“", async () => {
    const on = await customer("cent-on");
    const off = await customer("cent-off");
    const plain = await customer(null);
    assert.deepEqual(await (await http("GET", `/api/rmm/customer-automation?customer=${on}`)).json(), { customerId: on, autoTickets: true, source: "fresh" });
    assert.deepEqual(await (await http("GET", `/api/rmm/customer-automation?customer=${off}`)).json(), { customerId: off, autoTickets: false, source: "fresh" });
    assert.deepEqual(await (await http("GET", `/api/rmm/customer-automation?customer=${plain}`)).json(), { customerId: plain, autoTickets: true, source: "none" });
    assert.deepEqual(await (await http("GET", "/api/rmm/customer-automation")).json(), { customerId: null, autoTickets: null, source: "none" });
    assert.equal((await http("GET", "/api/rmm/customer-automation?customer=abc")).status, 400);
    assert.equal((await http("GET", "/api/rmm/customer-automation?customer=999999")).status, 404);
  });

  test("Gerätezustand für tickets: Checks, die der Alarm-Weg selbst meldet, fehlen", async () => {
    const on = await customer("cent-on");
    const off = await customer("cent-off");
    const failing = async (c, mode) => {
      const { check, dev } = await alertFor(c, mode);
      await q(`INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, service_mode, last_seen_at, last_heartbeat_at)
               VALUES ($1, $2, $3, $4, 'active', true, now(), now())`, [c, dev, `host-${dev}`, `hash-${dev}`]);
      await q(`UPDATE rmm_checks SET failure_threshold = 1 WHERE id = $1`, [check]);
      await q(`INSERT INTO rmm_check_state (check_id, general_device_id, consecutive_failures) VALUES ($1, $2, 3)`, [check, dev]);
      return { check, dev };
    };
    const cases = {
      onInherit: await failing(on, "inherit"), offInherit: await failing(off, "inherit"),
      onAlways: await failing(on, "always"), onNever: await failing(on, "never"),
    };
    const devices = await statusInternal.loadDevices(db.pool, Date.now(), {
      customerAuto: async (central) => String(central).startsWith("cent-on"),
    });
    const failedOf = (dev) => (devices.find((d) => d.deviceId === dev) || { failedChecks: [] }).failedChecks.map((f) => f.checkId);
    assert.deepEqual(failedOf(cases.onInherit.dev), [], "Kundenvorgabe bei Schalter an: kommt als Alarm-Ticket");
    assert.deepEqual(failedOf(cases.offInherit.dev), [cases.offInherit.check], "Schalter aus: tickets-Regeln sehen den Check");
    assert.deepEqual(failedOf(cases.onAlways.dev), []);
    assert.deepEqual(failedOf(cases.onNever.dev), [cases.onNever.check]);
    const alertsOf = (dev) => (devices.find((d) => d.deviceId === dev) || { openAlerts: [] }).openAlerts.length;
    assert.equal(alertsOf(cases.onInherit.dev), 0);
    assert.equal(alertsOf(cases.offInherit.dev), 1);
  });
}
