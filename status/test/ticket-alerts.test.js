// Störung → Ticket (Paket alarm-ticket): der Scheduler meldet einen Zustandswechsel an tickets,
// wenn der Monitor „Ticket anlegen bei Störung" trägt — nicht bei ausgeschaltetem Schalter, nicht
// im Wartungsfenster, nicht für Folgestörungen, nicht ohne Geheimnis. Heartbeat-Monitore brauchen
// kein Netz (heartbeatFreshness ist rein); der Aufruf an tickets ist per setFetch ersetzt.
"use strict";
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-ticket-alerts-"));
process.env.INTERNAL_SECRET = "app-secret";
process.env.CUSTOMERS_INTERNAL_SECRET = "";
process.env.PUBLIC_BASE_URL = "https://status.example.test";
process.env.TICKETS_URL = "http://tickets.test:3000";
process.env.TICKETS_ALERTS_SECRET = "alerts-secret";
delete process.env.SETTINGS_INTERNAL_SECRET;
delete process.env.STATUS_SMTP_HOST;

const { getDb } = require("../lib/db");
const { evaluateMonitor } = require("../lib/scheduler");
const ticketAlerts = require("../lib/ticket-alerts");
const { createApp } = require("../server");

const db = getDb();
db.prepare("UPDATE monitors SET active = 0 WHERE locked = 1").run();

let calls = [];
let reply = { status: 200, body: { ok: true, action: "created", ticket: { id: 7, number: 1007, label: "T-1007", url: "https://tickets.example.test/#/tickets/7" } } };
beforeEach(() => {
  calls = [];
  ticketAlerts.setFetch(async (url, opts) => {
    calls.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
    if (reply instanceof Error) throw reply;
    return { ok: reply.status < 400, status: reply.status, json: async () => reply.body };
  });
});

const customerId = db.prepare("INSERT INTO customers (name, central_id, active, created_at) VALUES ('Kunde T', 'cent-t', 1, 0)").run().lastInsertRowid;

function insertMonitor(name, { createTicket = 1, dependsOnId = null, kind = "heartbeat" } = {}) {
  const now = Date.now();
  const config = kind === "heartbeat" ? JSON.stringify({ heartbeatIntervalSec: 3600, heartbeatGraceSec: 60 }) : "{}";
  const id = db
    .prepare(
      `INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, depends_on_id, create_ticket, created_at, updated_at)
       VALUES (?, ?, ?, NULL, ?, 300, 1, 1, 0, 0, ?, ?, ?, ?)`
    )
    .run(kind, name, customerId, config, dependsOnId, createTicket, now, now).lastInsertRowid;
  db.prepare("INSERT INTO monitor_state (monitor_id) VALUES (?)").run(id);
  return id;
}
function beat(id, at = Date.now()) {
  db.prepare("INSERT INTO heartbeat_state (monitor_id, last_beat_at) VALUES (?, ?) ON CONFLICT(monitor_id) DO UPDATE SET last_beat_at = excluded.last_beat_at").run(id, at);
}

test("Störung meldet firing, Erholung resolved; Ticketnummer und Link stehen danach am Monitor", async () => {
  const id = insertMonitor("Backup Server");
  await evaluateMonitor(db, { id }, Date.now(), []);
  assert.equal(calls.length, 1);
  const c = calls[0];
  assert.equal(c.url, "http://tickets.test:3000/api/internal/alerts");
  assert.equal(c.headers["X-Internal-Auth"], "alerts-secret");
  assert.equal(c.body.source, "status");
  assert.equal(c.body.externalId, `monitor:${id}`);
  assert.equal(c.body.state, "firing");
  assert.equal(c.body.severity, "critical");
  assert.equal(c.body.customerCentralId, "cent-t");
  assert.equal(c.body.url, `https://status.example.test/#/monitors?monitor=${id}`);
  const m = db.prepare("SELECT ticket_ref, ticket_url FROM monitors WHERE id = ?").get(id);
  assert.equal(m.ticket_ref, "T-1007");
  assert.equal(m.ticket_url, "https://tickets.example.test/#/tickets/7");
  const log = db.prepare("SELECT kind, success, detail FROM alert_log WHERE monitor_id = ? AND kind = 'ticket_auto'").all(id);
  assert.equal(log.length, 1);
  assert.match(log[0].detail, /Ticket angelegt: T-1007/);

  // Weiterhin gestört: kein weiterer Aufruf (nur Wechsel melden).
  await evaluateMonitor(db, { id }, Date.now(), []);
  assert.equal(calls.length, 1);

  reply = { status: 200, body: { ok: true, action: "resolved", ticket: { id: 7, number: 1007, label: "T-1007", url: "https://tickets.example.test/#/tickets/7" } } };
  beat(id);
  await evaluateMonitor(db, { id }, Date.now(), []);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.state, "resolved");
  assert.equal(calls[1].body.externalId, `monitor:${id}`);
  reply = { status: 200, body: { ok: true, action: "created", ticket: { id: 7, number: 1007, label: "T-1007", url: "https://tickets.example.test/#/tickets/7" } } };
});

test("Schalter aus (Vorgabe): keine Meldung", async () => {
  const id = insertMonitor("Ohne Ticket", { createTicket: 0 });
  await evaluateMonitor(db, { id }, Date.now(), []);
  assert.equal(db.prepare("SELECT state FROM monitor_state WHERE monitor_id = ?").get(id).state, "down");
  assert.equal(calls.length, 0);
});

test("Wartungsfenster: kein Wechsel, keine Meldung", async () => {
  const id = insertMonitor("In Wartung");
  const now = Date.now();
  const windows = [{ monitorId: id, customerId: null, kind: "once", startTs: now - 60000, endTs: now + 60000 }];
  await evaluateMonitor(db, { id }, now, windows);
  assert.equal(calls.length, 0);
});

test("Folgestörung (Eltern-Monitor gestört): keine Meldung, auch nicht bei der Erholung", async () => {
  const parent = insertMonitor("Firewall", { createTicket: 0, kind: "internal" });
  db.prepare("UPDATE monitor_state SET state = 'down' WHERE monitor_id = ?").run(parent);
  const child = insertMonitor("Server hinter Firewall", { dependsOnId: parent });
  await evaluateMonitor(db, { id: child }, Date.now(), []);
  assert.equal(db.prepare("SELECT state FROM monitor_state WHERE monitor_id = ?").get(child).state, "down");
  assert.equal(calls.length, 0);
  beat(child);
  await evaluateMonitor(db, { id: child }, Date.now(), []);
  assert.equal(calls.length, 0);
});

test("tickets nicht erreichbar: Outbox, Wiederholung mit Backoff, neuere Meldung ersetzt die ältere", async () => {
  const ok = reply;
  reply = new Error("connect ECONNREFUSED");
  const id = insertMonitor("Unerreichbar");
  const t0 = Date.now();
  await evaluateMonitor(db, { id }, t0, []);
  assert.equal(calls.length, 1);
  const log = db.prepare("SELECT success, detail FROM alert_log WHERE monitor_id = ? AND kind = 'ticket_auto'").get(id);
  assert.equal(log.success, 0);
  assert.match(log.detail, /ECONNREFUSED/);
  let box = db.prepare("SELECT * FROM ticket_outbox WHERE external_id = ?").get(`monitor:${id}`);
  assert.equal(box.state, "firing");
  assert.equal(box.attempts, 1);
  assert.equal(box.next_at, t0 + ticketAlerts.backoffMs(1));

  // Noch nicht fällig: nichts. Fällig, weiter kaputt: Versuch 2, doppelter Abstand.
  assert.equal(await ticketAlerts.retryPending(db, t0 + 1000), 0);
  assert.equal(calls.length, 1);
  await ticketAlerts.retryPending(db, box.next_at);
  assert.equal(calls.length, 2);
  box = db.prepare("SELECT * FROM ticket_outbox WHERE external_id = ?").get(`monitor:${id}`);
  assert.equal(box.attempts, 2);

  // Erholung, während noch eine Meldung wartet: reiht sich ein (ersetzt), sendet nicht vorbei.
  beat(id);
  await evaluateMonitor(db, { id }, Date.now(), []);
  assert.equal(calls.length, 2, "kein Überholen der wartenden Meldung");
  box = db.prepare("SELECT * FROM ticket_outbox WHERE external_id = ?").get(`monitor:${id}`);
  assert.equal(box.state, "resolved");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_outbox WHERE external_id = ?").get(`monitor:${id}`).n, 1);

  // tickets wieder da: Zustellung, Outbox leer.
  reply = ok;
  assert.equal(await ticketAlerts.retryPending(db, Date.now() + 10), 1);
  assert.equal(calls[calls.length - 1].body.state, "resolved");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_outbox").get().n, 0);
});

test("Ablehnung (4xx) wird nicht wiederholt", async () => {
  const ok = reply;
  reply = { status: 400, body: { error: "title fehlt" } };
  const id = insertMonitor("Abgelehnt");
  await evaluateMonitor(db, { id }, Date.now(), []);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_outbox").get().n, 0);
  assert.match(db.prepare("SELECT detail FROM alert_log WHERE monitor_id = ? AND kind = 'ticket_auto'").get(id).detail, /abgelehnt.*title fehlt/);
  reply = ok;
});

test("ohne TICKETS_ALERTS_SECRET ist die Meldung aus", async () => {
  const saved = process.env.TICKETS_ALERTS_SECRET;
  delete process.env.TICKETS_ALERTS_SECRET;
  try {
    const id = insertMonitor("Ohne Geheimnis");
    await evaluateMonitor(db, { id }, Date.now(), []);
    assert.equal(calls.length, 0);
    assert.equal(ticketAlerts.enabled(), false);
  } finally {
    process.env.TICKETS_ALERTS_SECRET = saved;
  }
});

test("Routen: createTicket anlegen, beim Pausieren erhalten, ungültig → 400; Link-Ticket von Hand löscht den Link", async () => {
  const app = createApp();
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { "Content-Type": "application/json", "X-Internal-Auth": "app-secret", "X-Authentik-Groups": "admins", "X-Authentik-Username": "moh" };
  const call = (method, url, body) => fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  try {
    const body = { kind: "heartbeat", name: "HB Route", intervalSeconds: 300, config: { heartbeatIntervalSec: 3600, heartbeatGraceSec: 300 } };
    assert.equal((await call("POST", "/api/monitors", { ...body, createTicket: "ja" })).status, 400);
    const created = await (await call("POST", "/api/monitors", { ...body, createTicket: true })).json();
    let m = await (await call("GET", `/api/monitors/${created.id}`)).json();
    assert.equal(m.createTicket, true);
    // Pausieren schickt createTicket nicht mit — der Schalter bleibt.
    assert.equal((await call("PUT", `/api/monitors/${created.id}`, { name: m.name, customerId: null, config: m.config, intervalSeconds: 300, retriesBeforeDown: 2, active: false })).status, 200);
    m = await (await call("GET", `/api/monitors/${created.id}`)).json();
    assert.equal(m.createTicket, true);
    assert.equal((await call("PUT", `/api/monitors/${created.id}`, { name: m.name, customerId: null, config: m.config, intervalSeconds: 300, retriesBeforeDown: 2, createTicket: false })).status, 200);
    m = await (await call("GET", `/api/monitors/${created.id}`)).json();
    assert.equal(m.createTicket, false);
    db.prepare("UPDATE monitors SET ticket_ref = 'T-1', ticket_url = 'https://tickets.example.test/#/tickets/1' WHERE id = ?").run(created.id);
    assert.equal((await call("POST", `/api/monitors/${created.id}/link-ticket`, { ticketRef: "T-2" })).status, 200);
    const row = db.prepare("SELECT ticket_ref, ticket_url FROM monitors WHERE id = ?").get(created.id);
    assert.equal(row.ticket_ref, "T-2");
    assert.equal(row.ticket_url, null);
  } finally {
    server.close();
  }
});
