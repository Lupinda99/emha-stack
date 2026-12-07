// Störung → Ticket (Paket alarm-ticket): der Scheduler meldet einen Zustandswechsel an tickets,
// wenn der Monitor „Ticket anlegen bei Störung" trägt — nicht bei ausgeschaltetem Schalter, nicht
// im Wartungsfenster, nicht für Folgestörungen, nicht ohne Geheimnis. Heartbeat-Monitore brauchen
// kein Netz (heartbeatFreshness ist rein); der Aufruf an tickets ist per setFetch ersetzt.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["customers", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "settings", "share", "sites", "speak"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-ticket-alerts-"));
process.env.INTERNAL_SECRET = "app-secret";
require("@emha/stack-core/service-auth-testkit").off("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
process.env.PUBLIC_BASE_URL = "https://status.example.test";
process.env.TICKETS_URL = "http://tickets.test:3000";
require("@emha/stack-core/service-auth-testkit").on("status", "tickets", "doku");
require("@emha/stack-core/service-auth-testkit").off("status", "settings");
delete process.env.STATUS_SMTP_HOST;

const { getDb } = require("../lib/db");
const { evaluateMonitor, releaseConsequences } = require("../lib/scheduler");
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

function insertMonitor(name, { ticketMode = "always", dependsOnId = null, kind = "heartbeat" } = {}) {
  const now = Date.now();
  const config = kind === "heartbeat" ? JSON.stringify({ heartbeatIntervalSec: 3600, heartbeatGraceSec: 60 }) : "{}";
  const id = db
    .prepare(
      `INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, depends_on_id, ticket_mode, created_at, updated_at)
       VALUES (?, ?, ?, NULL, ?, 300, 1, 1, 0, 0, ?, ?, ?, ?)`
    )
    .run(kind, name, customerId, config, dependsOnId, ticketMode, now - 30 * 86400000, now).lastInsertRowid;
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
  assert.match(String(c.headers["X-Service-Token"] || c.headers["x-service-token"] || ""), /^v1\./);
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

test("Stufe „nie“: keine Meldung", async () => {
  const id = insertMonitor("Ohne Ticket", { ticketMode: "never" });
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
  const parent = insertMonitor("Firewall", { ticketMode: "never", kind: "internal" });
  db.prepare("UPDATE monitor_state SET state = 'down' WHERE monitor_id = ?").run(parent);
  const child = insertMonitor("Server hinter Firewall", { dependsOnId: parent });
  await evaluateMonitor(db, { id: child }, Date.now(), []);
  assert.equal(db.prepare("SELECT state FROM monitor_state WHERE monitor_id = ?").get(child).state, "down");
  assert.equal(calls.length, 0);
  beat(child);
  await evaluateMonitor(db, { id: child }, Date.now(), []);
  assert.equal(calls.length, 0);
});

test("tickets nicht erreichbar: Warteschlange, Wiederholung mit Backoff, Reihenfolge bleibt (resolved verschluckt firing nicht)", async () => {
  const ok = reply;
  reply = new Error("connect ECONNREFUSED");
  const id = insertMonitor("Unerreichbar");
  const t0 = Date.now();
  await evaluateMonitor(db, { id }, t0, []);
  assert.equal(calls.length, 1);
  const log = db.prepare("SELECT success, detail FROM alert_log WHERE monitor_id = ? AND kind = 'ticket_auto'").get(id);
  assert.equal(log.success, 0);
  assert.match(log.detail, /ECONNREFUSED/);
  const head = () => db.prepare("SELECT * FROM ticket_outbox_queue WHERE external_id = ? ORDER BY id ASC").all(`monitor:${id}`);
  let box = head()[0];
  assert.equal(box.state, "firing");
  assert.equal(box.attempts, 1);
  assert.equal(box.next_at, t0 + ticketAlerts.backoffMs(1));

  // Noch nicht fällig: nichts. Fällig, weiter kaputt: Versuch 2, doppelter Abstand.
  assert.equal(await ticketAlerts.retryPending(db, t0 + 1000), 0);
  assert.equal(calls.length, 1);
  await ticketAlerts.retryPending(db, box.next_at);
  assert.equal(calls.length, 2);
  box = head()[0];
  assert.equal(box.attempts, 2);

  // Re-Audit R3 S-R1: Erholung, während noch firing wartet — reiht sich DAHINTER ein, ersetzt nicht.
  beat(id);
  await evaluateMonitor(db, { id }, Date.now(), []);
  assert.equal(calls.length, 2, "kein Überholen der wartenden Meldung");
  assert.deepEqual(head().map((r) => r.state), ["firing", "resolved"]);
  assert.equal(head()[0].attempts, 2, "die wartende firing-Meldung behält ihren Takt");

  // tickets wieder da: erst firing (Ticket entsteht), dann resolved — im selben Lauf, in Reihenfolge.
  reply = ok;
  assert.equal(await ticketAlerts.retryPending(db, Date.now() + ticketAlerts.backoffMs(3)), 2);
  assert.deepEqual(calls.slice(-2).map((c) => c.body.state), ["firing", "resolved"]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_outbox_queue").get().n, 0);
});

test("Ablehnung (4xx) wird nicht wiederholt", async () => {
  const ok = reply;
  reply = { status: 400, body: { error: "title fehlt" } };
  const id = insertMonitor("Abgelehnt");
  await evaluateMonitor(db, { id }, Date.now(), []);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_outbox_queue").get().n, 0);
  assert.match(db.prepare("SELECT detail FROM alert_log WHERE monitor_id = ? AND kind = 'ticket_auto'").get(id).detail, /abgelehnt.*title fehlt/);
  reply = ok;
});

test("ohne TICKETS_ALERTS_SECRET ist die Meldung aus", async () => {
  const saved = (require("@emha/stack-core/service-auth").isReady() ? "1" : undefined);
  require("@emha/stack-core/service-auth-testkit").off("status", "tickets", "doku");
  try {
    const id = insertMonitor("Ohne Geheimnis");
    await evaluateMonitor(db, { id }, Date.now(), []);
    assert.equal(calls.length, 0);
    assert.equal(ticketAlerts.enabled(), false);
  } finally {
    require("@emha/stack-core/service-auth-testkit").on("status", "tickets", "doku");
  }
});

test("Routen: alter Schalter createTicket (an → immer, aus → Kundenvorgabe), beim Pausieren erhalten, ungültig → 400; Link-Ticket von Hand löscht den Link", async () => {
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
    assert.equal(m.ticketMode, "always");
    // Pausieren schickt die Stufe nicht mit — sie bleibt.
    assert.equal((await call("PUT", `/api/monitors/${created.id}`, { name: m.name, customerId: null, config: m.config, intervalSeconds: 300, retriesBeforeDown: 2, active: false })).status, 200);
    m = await (await call("GET", `/api/monitors/${created.id}`)).json();
    assert.equal(m.ticketMode, "always");
    assert.equal((await call("PUT", `/api/monitors/${created.id}`, { name: m.name, customerId: null, config: m.config, intervalSeconds: 300, retriesBeforeDown: 2, createTicket: false })).status, 200);
    m = await (await call("GET", `/api/monitors/${created.id}`)).json();
    assert.equal(m.ticketMode, "inherit");
    db.prepare("UPDATE monitors SET ticket_ref = 'T-1', ticket_url = 'https://tickets.example.test/#/tickets/1' WHERE id = ?").run(created.id);
    assert.equal((await call("POST", `/api/monitors/${created.id}/link-ticket`, { ticketRef: "T-2" })).status, 200);
    const row = db.prepare("SELECT ticket_ref, ticket_url FROM monitors WHERE id = ?").get(created.id);
    assert.equal(row.ticket_ref, "T-2");
    assert.equal(row.ticket_url, null);
  } finally {
    server.close();
  }
});

// --- Re-Audit R3 S-R1: Abhängigkeiten, Wartung, Einschalten bei offener Störung -------------------

test("S-R1: Kind bleibt gestört, Eltern-Monitor erholt sich → Folge-Markierung gelöst, Alarm + Ticket nachgeholt", async () => {
  const parent = insertMonitor("Firewall S-R1", { ticketMode: "never", kind: "internal" });
  db.prepare("UPDATE monitor_state SET state = 'down', last_change_at = ? WHERE monitor_id = ?").run(Date.now() - 600000, parent);
  const child = insertMonitor("Server S-R1", { dependsOnId: parent });
  const t0 = Date.now() - 300000;
  await evaluateMonitor(db, { id: child }, t0, []);
  assert.equal(calls.length, 0, "beim Öffnen Folge — still");
  const inc = db.prepare("SELECT * FROM incidents WHERE monitor_id = ? AND resolved_at IS NULL").get(child);
  assert.equal(inc.consequence_of_id, parent);

  // Eltern-Monitor wieder da; noch keine Prüfung des Kinds danach → noch nichts.
  const tUp = Date.now() - 120000;
  db.prepare("UPDATE monitor_state SET state = 'up', last_change_at = ? WHERE monitor_id = ?").run(tUp, parent);
  assert.deepEqual(await releaseConsequences(db, Date.now(), []), []);
  assert.equal(calls.length, 0);

  // Kind prüft danach weiter fehlerhaft (kein Zustandswechsel) → im Takt gelöst und gemeldet.
  await evaluateMonitor(db, { id: child }, tUp + 60000, []);
  assert.equal(calls.length, 0, "kein Wechsel, also nichts aus evaluateMonitor");
  assert.deepEqual(await releaseConsequences(db, Date.now(), []), [child]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.state, "firing");
  assert.match(calls[0].body.text, /Firewall S-R1/);
  assert.ok(db.prepare("SELECT consequence_released_at FROM incidents WHERE id = ?").get(inc.id).consequence_released_at);
  assert.ok(db.prepare("SELECT 1 FROM alert_log WHERE monitor_id = ? AND kind = 'consequence_released'").get(child));
  assert.deepEqual(await releaseConsequences(db, Date.now(), []), [], "nur einmal");

  // Erholung des Kinds wird jetzt wieder gemeldet (resolved).
  beat(child);
  await evaluateMonitor(db, { id: child }, Date.now(), []);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.state, "resolved");
});

test("S-R1: Wartung am Eltern-Monitor gilt für abhängige — kein Wechsel, kein Ticket", async () => {
  const parent = insertMonitor("Firewall Patchday", { ticketMode: "never", kind: "internal" });
  const child = insertMonitor("Server Patchday", { dependsOnId: parent });
  const grandchild = insertMonitor("Dienst Patchday", { dependsOnId: child });
  const now = Date.now();
  const windows = [{ monitorId: parent, customerId: null, kind: "once", startTs: now - 60000, endTs: now + 60000 }];
  await evaluateMonitor(db, { id: child }, now, windows);
  await evaluateMonitor(db, { id: grandchild }, now, windows);
  assert.equal(calls.length, 0);
  assert.notEqual(db.prepare("SELECT state FROM monitor_state WHERE monitor_id = ?").get(child).state, "down");
  assert.equal(db.prepare("SELECT counted FROM checks_raw WHERE monitor_id = ? ORDER BY id DESC").get(child).counted, 0, "zählt nicht für die Verfügbarkeit");
  // Nach dem Fenster: normal.
  await evaluateMonitor(db, { id: child }, now + 120000, windows);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.state, "firing");
});

test("S-R1: „Ticket anlegen“ auf einem gestörten Monitor einschalten meldet sofort", async () => {
  const id = insertMonitor("Später eingeschaltet", { ticketMode: "never" });
  await evaluateMonitor(db, { id }, Date.now(), []);
  assert.equal(db.prepare("SELECT state FROM monitor_state WHERE monitor_id = ?").get(id).state, "down");
  assert.equal(calls.length, 0);
  const app = createApp();
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { "Content-Type": "application/json", "X-Internal-Auth": "app-secret", "X-Authentik-Groups": "admins", "X-Authentik-Username": "moh" };
  try {
    const m = await (await fetch(`${base}/api/monitors/${id}`, { headers })).json();
    const put = await fetch(`${base}/api/monitors/${id}`, {
      method: "PUT", headers,
      body: JSON.stringify({ name: m.name, customerId: m.customerId ?? null, config: m.config, intervalSeconds: 300, retriesBeforeDown: 1, createTicket: true }),
    });
    assert.equal(put.status, 200, await put.text());
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.state, "firing");
    assert.equal(calls[0].body.externalId, `monitor:${id}`);
  } finally {
    server.close();
  }
});

test("S-R1: Migration 13 zieht wartende Outbox-Zeilen in die Warteschlange um", () => {
  const Database = require("better-sqlite3");
  const { migrate, MIGRATIONS } = require("../lib/db");
  const mem = new Database(":memory:");
  mem.exec("CREATE TABLE schema_version (version INTEGER PRIMARY KEY)");
  mem.prepare("INSERT INTO schema_version (version) VALUES (13)").run(); // Stand „bis 12“
  migrate(mem);
  const now = Date.now();
  const mid = mem.prepare("INSERT INTO monitors (kind, name, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at) VALUES ('http', 'm', 'https://x', '{}', 60, 1, 1, 0, 0, ?, ?)").run(now, now).lastInsertRowid;
  mem.prepare("INSERT INTO ticket_outbox (external_id, monitor_id, state, event_at, attempts, next_at, created_at) VALUES (?, ?, 'firing', ?, 2, ?, ?)").run(`monitor:${mid}`, mid, now, now, now);
  MIGRATIONS.find((m) => m.version === 13).up(mem);
  const q = mem.prepare("SELECT * FROM ticket_outbox_queue").all();
  assert.equal(q.length, 1);
  assert.equal(q[0].state, "firing");
  assert.equal(q[0].attempts, 2);
  assert.equal(mem.prepare("SELECT COUNT(*) AS n FROM ticket_outbox").get().n, 0);
  assert.ok(mem.prepare("PRAGMA table_info(incidents)").all().some((c) => c.name === "consequence_released_at"));
});

// Tiefe-Audit S3 (Paket lookup-go-tiefe): Fehlprüfungen des Kinds IM Wartungsfenster des Eltern-
// Monitors zählen nicht für das Lösen der Folge-Markierung — sonst fiel sie direkt nach Fensterende.
test("S3: Folge-Markierung löst erst nach Fehlprüfungen außerhalb der Wartung", async () => {
  const parent = insertMonitor("Router S3", { ticketMode: "never", kind: "internal" });
  const now = Date.now();
  db.prepare("UPDATE monitor_state SET state = 'down', last_change_at = ? WHERE monitor_id = ?").run(now - 900000, parent);
  const child = insertMonitor("Server S3", { dependsOnId: parent });
  await evaluateMonitor(db, { id: child }, now - 800000, []);
  const inc = db.prepare("SELECT * FROM incidents WHERE monitor_id = ? AND resolved_at IS NULL").get(child);
  assert.equal(inc.consequence_of_id, parent);
  // Eltern-Monitor wieder da (alter Stempel), danach Wartungsfenster, in dem das Kind fehlschlägt.
  db.prepare("UPDATE monitor_state SET state = 'up', last_change_at = ? WHERE monitor_id = ?").run(now - 700000, parent);
  const windows = [{ monitorId: parent, customerId: null, kind: "once", startTs: now - 600000, endTs: now - 60000 }];
  await evaluateMonitor(db, { id: child }, now - 300000, windows);
  assert.equal(db.prepare("SELECT counted FROM checks_raw WHERE monitor_id = ? ORDER BY id DESC").get(child).counted, 0);
  calls = [];
  assert.deepEqual(await releaseConsequences(db, now, []), [], "Fehlprüfung aus dem Fenster zählt nicht");
  assert.equal(calls.length, 0);
  // Erste Fehlprüfung nach dem Fenster → jetzt gelöst.
  await evaluateMonitor(db, { id: child }, now - 30000, []);
  assert.deepEqual(await releaseConsequences(db, now, []), [child]);
});
