// Tiefe-Runde 2026-09-26 (Audit A6): Alarm-Hygiene (Quittierung/Wartung stoppen Eskalationen,
// Deep-Links), from-device/from-lookup (private IPs, Dubletten je Kunde), Regel-Validierung und
// PUT, Statusseite ohne Kunde, Kunden-/Monitor-Prüfung, Monitorliste mit Seitenbildung,
// Löschen im Änderungslog.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-a6-"));
process.env.INTERNAL_SECRET = "app-secret";
require("@emha/stack-core/service-auth-testkit").on("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://status.example.test";
require("@emha/stack-core/service-auth-testkit").off("status", "settings");
delete process.env.STATUS_SMTP_HOST;

const { getDb } = require("../lib/db");
const { createApp } = require("../server");
const { runEscalations } = require("../lib/scheduler");
const { buildMessage, genericEvent } = require("../lib/alerts");

const db = getDb();
db.prepare("UPDATE monitors SET active = 0 WHERE locked = 1").run();
const MIN = 60 * 1000;

function insertCustomer(name, centralId, active = 1) {
  return db.prepare("INSERT INTO customers (name, central_id, active, created_at) VALUES (?, ?, ?, ?)").run(name, centralId, active, Date.now()).lastInsertRowid;
}
function insertMonitor({ name = "m", target = "example.org", customerId = null, kind = "http" } = {}) {
  const id = db
    .prepare("INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, '{}', 300, 1, 1, 0, 0, 0, 0)")
    .run(kind, name, customerId, target).lastInsertRowid;
  db.prepare("INSERT INTO monitor_state (monitor_id) VALUES (?)").run(id);
  return id;
}

async function withApp(fn) {
  const app = createApp();
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try {
    await fn(`http://127.0.0.1:${server.address().port}`, app);
  } finally {
    server.close();
  }
}
const adminHeaders = { "Content-Type": "application/json", "X-Internal-Auth": "app-secret", "X-Authentik-Groups": "admins", "X-Authentik-Username": "moh", "X-Authentik-Name": "Moritz" };
const call = (base, method, url, body, headers = adminHeaders) => fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
const internal = (base, url, body) => call(base, "POST", url, body, require("@emha/stack-core/service-auth-testkit").headers(/from-device/.test(url) ? "doku" : "lookup", "status", { "Content-Type": "application/json" }));

// --- Eskalation -------------------------------------------------------------------------------
function downMonitorWithRule() {
  const id = insertMonitor({ name: `down-${Math.random()}` });
  const now = Date.now();
  db.prepare("UPDATE monitor_state SET state = 'down' WHERE monitor_id = ?").run(id);
  db.prepare("INSERT INTO incidents (monitor_id, started_at, cause) VALUES (?, ?, 'x')").run(id, now - 120 * MIN);
  const ch = db.prepare("INSERT INTO alert_channels (name, type, config, active, created_at) VALUES ('mail', 'email', '{\"to\":\"a@example.org\"}', 1, 0)").run().lastInsertRowid;
  db.prepare("INSERT INTO alert_rules (monitor_id, channel_id, repeat_minutes, created_at) VALUES (?, ?, 5, 0)").run(id, ch);
  return { id, now };
}
const escalations = (id) => db.prepare("SELECT COUNT(*) AS n FROM alert_log WHERE monitor_id = ? AND kind = 'escalation'").get(id).n;

test("Eskalation: ohne Quittierung wird wiederholt", async () => {
  const { id, now } = downMonitorWithRule();
  await runEscalations(db, now);
  assert.equal(escalations(id), 1);
});

test("Eskalation: quittiert (ohne Ablauf) → keine Wiederholung; abgelaufene Quittierung zählt nicht", async () => {
  const { id, now } = downMonitorWithRule();
  db.prepare("INSERT INTO alert_acks (monitor_id, acked_by, acked_at, until) VALUES (?, 'moh', ?, NULL)").run(id, now);
  await runEscalations(db, now);
  assert.equal(escalations(id), 0);
  db.prepare("UPDATE alert_acks SET until = ? WHERE monitor_id = ?").run(now - MIN, id);
  await runEscalations(db, now);
  assert.equal(escalations(id), 1);
});

test("Eskalation: im Wartungsfenster keine Wiederholung", async () => {
  const { id, now } = downMonitorWithRule();
  const windows = [{ monitorId: id, customerId: null, kind: "once", startTs: now - MIN, endTs: now + MIN }];
  await runEscalations(db, now, windows);
  assert.equal(escalations(id), 0);
});

test("Alarmtext trägt Deep-Link und Berliner Zeit, generischer Webhook alle Felder", () => {
  const ev = { kind: "down", monitorName: "Web", customerName: "Kunde", detail: "HTTP 500", ts: Date.UTC(2026, 6, 6, 0, 30), monitorId: 7, customerCentralId: "c-1", url: "https://status.example.test/#/monitors?monitor=7" };
  const { text } = buildMessage(ev);
  assert.ok(text.includes("Öffnen: https://status.example.test/#/monitors?monitor=7"));
  assert.ok(text.includes("06.07.26, 02:30"), text);
  const g = genericEvent(ev);
  assert.equal(g.monitorId, 7);
  assert.equal(g.customerCentralId, "c-1");
  assert.equal(g.url, ev.url);
  assert.equal(g.severity, "critical");
});

// --- from-device / from-lookup ----------------------------------------------------------------
test("from-device: private IP wird abgelehnt (422, Hinweis auf RMM), nichts angelegt", async () => {
  await withApp(async (base) => {
    const before = db.prepare("SELECT COUNT(*) AS n FROM monitors").get().n;
    const res = await internal(base, "/api/internal/monitors/from-device", { host: "192.168.1.1", deviceName: "Router" });
    assert.equal(res.status, 422);
    const body = await res.json();
    assert.equal(body.code, "private-target");
    assert.match(body.error, /RMM/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM monitors").get().n, before);
  });
});

test("from-device: nicht öffentlich auflösbarer Name wird abgelehnt", async () => {
  await withApp(async (base, app) => {
    app.locals.resolveTarget = async () => {
      const err = new Error("x");
      err.code = "EUNRESOLVED";
      throw err;
    };
    const res = await internal(base, "/api/internal/monitors/from-device", { host: "srv01.firma.intern" });
    assert.equal(res.status, 422);
  });
});

test("from-device: Dubletten je Kunde, nicht kundenübergreifend", async () => {
  insertCustomer("Kunde A", "dev-a");
  insertCustomer("Kunde B", "dev-b");
  await withApp(async (base) => {
    const a1 = await (await internal(base, "/api/internal/monitors/from-device", { host: "8.8.8.8", customerCentralId: "dev-a" })).json();
    const a2 = await (await internal(base, "/api/internal/monitors/from-device", { host: "8.8.8.8", customerCentralId: "dev-a" })).json();
    const b1 = await (await internal(base, "/api/internal/monitors/from-device", { host: "8.8.8.8", customerCentralId: "dev-b" })).json();
    assert.equal(a1.existing, false);
    assert.equal(a2.existing, true);
    assert.equal(a2.monitor.id, a1.monitor.id);
    assert.equal(b1.existing, false);
    assert.notEqual(b1.monitor.id, a1.monitor.id);
  });
});

test("from-lookup: Dubletten je Kunde; Kunde im Papierkorb wird abgelehnt", async () => {
  insertCustomer("Kunde C", "lk-c");
  insertCustomer("Kunde D", "lk-d");
  insertCustomer("Kunde E", "lk-e", 0);
  await withApp(async (base) => {
    const c = await (await internal(base, "/api/internal/monitors/from-lookup", { host: "shared.example.org", type: "ssl", customerCentralId: "lk-c" })).json();
    const d = await (await internal(base, "/api/internal/monitors/from-lookup", { host: "shared.example.org", type: "ssl", customerCentralId: "lk-d" })).json();
    assert.notEqual(c.monitor.id, d.monitor.id);
    const e = await internal(base, "/api/internal/monitors/from-lookup", { host: "shared.example.org", type: "ssl", customerCentralId: "lk-e" });
    assert.equal(e.status, 409);
  });
});

// --- Regeln -----------------------------------------------------------------------------------
test("Alarmregeln: unbekannter Kanal 400, Minuten 0 → 400, PUT ändert", async () => {
  const ch = db.prepare("INSERT INTO alert_channels (name, type, config, active, created_at) VALUES ('t', 'webhook_generic', '{}', 1, 0)").run().lastInsertRowid;
  await withApp(async (base) => {
    assert.equal((await call(base, "POST", "/api/alert-rules", { channelId: 99999 })).status, 400);
    assert.equal((await call(base, "POST", "/api/alert-rules", { channelId: ch, repeatMinutes: 0 })).status, 400);
    assert.equal((await call(base, "POST", "/api/alert-rules", { channelId: ch, monitorId: 99999 })).status, 400);
    const created = await (await call(base, "POST", "/api/alert-rules", { channelId: ch, repeatMinutes: 30 })).json();
    const put = await call(base, "PUT", `/api/alert-rules/${created.id}`, { channelId: ch, repeatMinutes: 60, escalateAfterMinutes: 15 });
    assert.equal(put.status, 200);
    const row = db.prepare("SELECT repeat_minutes, escalate_after_minutes FROM alert_rules WHERE id = ?").get(created.id);
    assert.deepEqual(row, { repeat_minutes: 60, escalate_after_minutes: 15 });
    assert.equal((await call(base, "PUT", `/api/alert-rules/${created.id}`, { channelId: ch, repeatMinutes: -5 })).status, 400);
  });
});

// --- Kunden-/Monitor-Prüfung, Statusseite ---------------------------------------------------------
test("customerId: unbekannt → 400, Papierkorb → 400 (Monitor, Wartung, Störung)", async () => {
  const trashed = insertCustomer("Alt", "old-1", 0);
  await withApp(async (base) => {
    const mon = { kind: "http", name: "x", target: "https://example.org", intervalSeconds: 300 };
    assert.equal((await call(base, "POST", "/api/monitors", { ...mon, customerId: 99999 })).status, 400);
    assert.equal((await call(base, "POST", "/api/monitors", { ...mon, customerId: trashed })).status, 400);
    assert.equal((await call(base, "POST", "/api/maintenance", { title: "w", kind: "once", startTs: 1, endTs: 2, customerId: 99999 })).status, 400);
    assert.equal((await call(base, "POST", "/api/maintenance", { title: "w", kind: "once", startTs: 1, endTs: 2, monitorId: 99999 })).status, 400);
    assert.equal((await call(base, "POST", "/api/incidents/manual", { title: "s", status: "investigating", customerId: 99999 })).status, 400);
  });
});

test("Wartungsfenster: neue wöchentliche Fenster bekommen Europe/Berlin", async () => {
  await withApp(async (base) => {
    const res = await call(base, "POST", "/api/maintenance", { title: "Patchday", kind: "weekly", weekday: 2, startMinute: 120, durationMinutes: 60 });
    const { id } = await res.json();
    assert.equal(db.prepare("SELECT tz FROM maintenance_windows WHERE id = ?").get(id).tz, "Europe/Berlin");
    assert.equal((await call(base, "POST", "/api/maintenance", { title: "x", kind: "weekly", weekday: 2, startMinute: 120, durationMinutes: 60, tz: "Mars/Base" })).status, 400);
  });
});

// UX-Tiefe-Runde 2026-09-26: Altbestand (Fenster ohne tz) auf Ortszeit umstellen -- Wochentag/
// Uhrzeit/Dauer bleiben Byte für Byte gleich, nur die Interpretation wechselt von UTC auf
// Europe/Berlin (GET /api/maintenance zeigt zuvor "UTC").
test("Wartungsfenster: Altbestand ohne tz auf Ortszeit umstellen, nicht doppelt, nicht bei einmaligen", async () => {
  const legacyWeekly = db
    .prepare("INSERT INTO maintenance_windows (monitor_id, customer_id, title, kind, weekday, start_minute, duration_minutes, created_at) VALUES (NULL, NULL, 'Alt', 'weekly', 2, 120, 60, 0)")
    .run().lastInsertRowid;
  const legacyOnce = db
    .prepare("INSERT INTO maintenance_windows (monitor_id, customer_id, title, kind, start_ts, end_ts, created_at) VALUES (NULL, NULL, 'Einmalig', 'once', 0, 1, 0)")
    .run().lastInsertRowid;
  await withApp(async (base) => {
    const before = await (await call(base, "GET", "/api/maintenance")).json();
    assert.equal(before.windows.find((w) => w.id === legacyWeekly).tz, "UTC");
    assert.equal((await call(base, "POST", `/api/maintenance/${legacyOnce}/localize`)).status, 400, "Einmalige Fenster haben keine Zeitzone");
    assert.equal((await call(base, "POST", "/api/maintenance/999999/localize")).status, 404);
    const ok = await call(base, "POST", `/api/maintenance/${legacyWeekly}/localize`);
    assert.equal(ok.status, 200);
    assert.equal(db.prepare("SELECT tz FROM maintenance_windows WHERE id = ?").get(legacyWeekly).tz, "Europe/Berlin");
    assert.equal((await call(base, "POST", `/api/maintenance/${legacyWeekly}/localize`)).status, 400, "schon umgestellt, kein zweites Mal");
    const after = await (await call(base, "GET", "/api/maintenance")).json();
    const row = after.windows.find((w) => w.id === legacyWeekly);
    assert.equal(row.tz, "Europe/Berlin");
    assert.equal(row.weekday, 2, "Wochentag bleibt unverändert");
    assert.equal(row.startMinute, 120, "Uhrzeit bleibt unverändert");
  });
});

test("Störungsmeldung eines Papierkorb-Kunden: Update → 404", async () => {
  const c = insertCustomer("Weg", "gone-1", 0);
  const inc = db.prepare("INSERT INTO manual_incidents (customer_id, title, status, created_at, updated_at) VALUES (?, 't', 'investigating', 0, 0)").run(c).lastInsertRowid;
  await withApp(async (base) => {
    assert.equal((await call(base, "POST", `/api/incidents/manual/${inc}/updates`, { status: "resolved" })).status, 404);
  });
});

test("Statusseite: Monitor eines anderen Kunden → 400; Seite ohne Kunde zeigt keine fremden Fenster", async () => {
  const k1 = insertCustomer("K1", "pp-1");
  const k2 = insertCustomer("K2", "pp-2");
  const m1 = insertMonitor({ name: "k1-web", customerId: k1 });
  const m2 = insertMonitor({ name: "k2-web", customerId: k2 });
  const shared = insertMonitor({ name: "infra" });
  // monitorbezogenes Fenster von K2 (customer_id NULL, monitor_id gesetzt)
  db.prepare("INSERT INTO maintenance_windows (monitor_id, customer_id, title, kind, start_ts, end_ts, created_at) VALUES (?, NULL, 'Geheim K2', 'once', 0, 1, 0)").run(m2);
  await withApp(async (base) => {
    assert.equal((await call(base, "POST", "/api/public-pages", { title: "K1", customerId: k1, monitorIds: [m1, m2] })).status, 400);
    const ok = await (await call(base, "POST", "/api/public-pages", { title: "K1", customerId: k1, monitorIds: [m1, shared] })).json();
    assert.ok(ok.token);
    const noCustomer = await (await call(base, "POST", "/api/public-pages", { title: "Stack", monitorIds: [shared] })).json();
    const page = await (await fetch(`${base}/api/public/${noCustomer.token}`, { headers: { "X-Internal-Auth": "app-secret" } })).json();
    assert.equal(page.maintenance.length, 0, JSON.stringify(page.maintenance));
  });
});

// --- Monitorliste, Löschen ---------------------------------------------------------------------
test("GET /api/monitors: Seitenbildung, Suche, Gesamtzahl, summary=0", async () => {
  for (let i = 0; i < 5; i++) insertMonitor({ name: `paging-${i}`, target: `p${i}.example.org` });
  await withApp(async (base) => {
    const page = await (await call(base, "GET", "/api/monitors?q=paging-&limit=2&offset=2")).json();
    assert.equal(page.total, 5);
    assert.equal(page.monitors.length, 2);
    assert.equal(page.monitors[0].name, "paging-2");
    assert.ok(page.monitors[0].availability && "d90" in page.monitors[0].availability);
    const lean = await (await call(base, "GET", "/api/monitors?q=p4.example&summary=0")).json();
    assert.equal(lean.monitors.length, 1);
    assert.equal(lean.monitors[0].availability, null);
    // LIKE-Platzhalter aus der Eingabe gelten wörtlich
    assert.equal((await (await call(base, "GET", "/api/monitors?q=%25")).json()).total, 0);
  });
});

test("Monitor löschen steht im Änderungslog (ohne Monitor-Bezug, überlebt das Löschen)", async () => {
  const id = insertMonitor({ name: "wird-geloescht", target: "del.example.org" });
  await withApp(async (base) => {
    assert.equal((await call(base, "DELETE", `/api/monitors/${id}`)).status, 200);
  });
  const row = db.prepare("SELECT * FROM alert_log WHERE kind = 'deleted' ORDER BY id DESC LIMIT 1").get();
  assert.ok(row);
  assert.equal(row.monitor_id, null);
  assert.match(row.detail, /wird-geloescht.*Moritz \(moh\)/);
});
