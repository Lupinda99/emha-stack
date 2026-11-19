// Was im Kundenstamm gelöscht wird, verschwindet überall — Papierkorb (active = 0) blendet Listen/
// Kennzahlen/Auswahlfelder/Hintergrundjobs/öffentliche Seiten aus, endgültiges Löschen (purgedAt im
// Pull) entfernt Kunde und alle Kinddaten. Siehe docs/superpowers/plans/
// 2026-09-21-kundenstamm-papierkorb-app-auftrag.md.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-customers-trash-"));
process.env.INTERNAL_SECRET = "app-secret";

const { getDb } = require("../lib/db");
const { createApp } = require("../server");
const { tick } = require("../lib/scheduler");

// getDb() seedet feste, gesperrte Monitore (Stack-Dienste, Zertifikate, Backup-Heartbeat) — die
// würden ein echtes tick() in diesem Test mit echten Netzwerk-/TLS-Versuchen gegen nicht
// existierende Hosts ausbremsen. Sie sind hier irrelevant, also gleich deaktivieren: die
// Tick-Tests sollen nur die Papierkorb-Filterung prüfen, nicht die Checker selbst.
getDb().prepare("UPDATE monitors SET active = 0 WHERE locked = 1").run();

function userHeaders() {
  return {
    "X-Authentik-Username": "a.schmidt",
    "X-Authentik-Name": "Anna Schmidt",
    "X-Authentik-Email": "a.schmidt@example.com",
    "X-Authentik-Groups": "admins",
  };
}
async function listenApp() {
  const app = createApp();
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return { app, server, base: `http://127.0.0.1:${server.address().port}` };
}
async function call(base, method, p) {
  const headers = { "X-Internal-Auth": "app-secret", ...userHeaders() };
  const res = await fetch(base + p, { method, headers });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

function insertCustomer(db, name, { active = 1, centralId = null } = {}) {
  const info = db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, ?, ?, ?)").run(name, centralId, null, active, Date.now());
  return info.lastInsertRowid;
}
function insertMonitor(db, customerId, { kind = "http", name = "Website", target = "https://example.com", active = 1 } = {}) {
  const now = Date.now();
  const info = db
    .prepare(
      `INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, '{}', 300, 2, ?, 0, 0, ?, ?)`
    )
    .run(kind, name, customerId, target, active, now, now);
  db.prepare("INSERT INTO monitor_state (monitor_id) VALUES (?)").run(info.lastInsertRowid);
  return info.lastInsertRowid;
}

// --- Stub für die Purge-Prüfung (der Kundenstamm läuft im status-Image nicht mit) -----------------
function startStub(routes) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const url = new URL(req.url, "http://stub");
        const route = routes.find((r) => r.method === req.method && r.test(url));
        const body = raw ? JSON.parse(raw) : {};
        if (!route) {
          res.writeHead(404, { "content-type": "application/json" });
          return res.end("{}");
        }
        route.handle(res, url, body);
      });
    });
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}
function stubBase(server) {
  return `http://127.0.0.1:${server.address().port}`;
}
function jsonRoute(status, body) {
  return (res) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
}

test("Ausblenden: inaktiver Kunde verschwindet aus der Monitor-Liste und den Kennzahlen", async () => {
  require("@emha/stack-core/service-auth-testkit").off("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
  const db = getDb();
  const active = insertCustomer(db, "Aktiv GmbH", { active: 1 });
  const trashed = insertCustomer(db, "Papierkorb GmbH", { active: 0 });
  insertMonitor(db, active, { name: "Website aktiv" });
  insertMonitor(db, trashed, { name: "Website Papierkorb" });

  const { server, base } = await listenApp();
  try {
    const monitors = await call(base, "GET", "/api/monitors");
    const names = monitors.data.monitors.map((m) => m.name);
    assert.ok(names.includes("Website aktiv"));
    assert.ok(!names.includes("Website Papierkorb"), "der Monitor des Papierkorb-Kunden erscheint nicht in der Liste");

    const customers = await call(base, "GET", "/api/customers");
    const trashedRow = customers.data.customers.find((c) => c.id === trashed);
    assert.equal(trashedRow.active, false, "der Kunden-Reiter kennt den Kunden weiterhin, nur als inaktiv");
  } finally {
    server.close();
  }
});

test("404 bei Direktaufruf: ein Monitor eines Papierkorb-Kunden ist per ID nicht erreichbar", async () => {
  const db = getDb();
  const trashed = insertCustomer(db, "Direktaufruf Papierkorb GmbH", { active: 0 });
  const monitorId = insertMonitor(db, trashed, { name: "Direktaufruf Monitor" });

  const { server, base } = await listenApp();
  try {
    const r = await call(base, "GET", `/api/monitors/${monitorId}`);
    assert.equal(r.status, 404);
    assert.equal(r.data.error, "Kunde im Papierkorb");

    const missing = await call(base, "GET", "/api/monitors/999999");
    assert.equal(missing.status, 404);
    assert.equal(missing.data.error, "Nicht gefunden", "eine wirklich unbekannte ID meldet sich anders als eine versteckte");
  } finally {
    server.close();
  }
});

test("Öffentliche Statusseite eines Papierkorb-Kunden antwortet 404", async () => {
  const db = getDb();
  const active = insertCustomer(db, "Öffentlich aktiv GmbH", { active: 1 });
  const trashed = insertCustomer(db, "Öffentlich Papierkorb GmbH", { active: 0 });
  const activeMonitor = insertMonitor(db, active, { name: "Aktive Seite Monitor" });
  const trashedMonitor = insertMonitor(db, trashed, { name: "Papierkorb Seite Monitor" });

  const activeToken = "tok-aktiv-1";
  const trashedToken = "tok-papierkorb-1";
  const activePage = db.prepare("INSERT INTO public_pages (customer_id, token, title, created_at) VALUES (?, ?, ?, ?)").run(active, activeToken, "Aktive Seite", Date.now()).lastInsertRowid;
  const trashedPage = db.prepare("INSERT INTO public_pages (customer_id, token, title, created_at) VALUES (?, ?, ?, ?)").run(trashed, trashedToken, "Papierkorb Seite", Date.now()).lastInsertRowid;
  db.prepare("INSERT INTO public_page_monitors (public_page_id, monitor_id, display_name) VALUES (?, ?, NULL)").run(activePage, activeMonitor);
  db.prepare("INSERT INTO public_page_monitors (public_page_id, monitor_id, display_name) VALUES (?, ?, NULL)").run(trashedPage, trashedMonitor);

  const { server, base } = await listenApp();
  try {
    // /api/public/:token ist fuer Endkunden unauthentifiziert erreichbar, aber im Stack setzt
    // Caddy vor jeder Weiterleitung an die App X-Internal-Auth (Netzwerk-Vertrauensgrenze
    // Caddy<->App, nicht Benutzer-Anmeldung) — deshalb auch hier im Test, wie jede andere Route.
    const ok = await fetch(`${base}/api/public/${activeToken}`, { headers: { "X-Internal-Auth": "app-secret" } });
    assert.equal(ok.status, 200);

    const gone = await fetch(`${base}/api/public/${trashedToken}`, { headers: { "X-Internal-Auth": "app-secret" } });
    assert.equal(gone.status, 404);
  } finally {
    server.close();
  }
});

test("Hintergrundjob (Scheduler-Tick) überspringt Monitore eines Papierkorb-Kunden", async () => {
  const db = getDb();
  const active = insertCustomer(db, "Tick aktiv GmbH", { active: 1 });
  const trashed = insertCustomer(db, "Tick Papierkorb GmbH", { active: 0 });
  const activeHb = insertMonitor(db, active, { kind: "heartbeat", name: "Heartbeat aktiv", target: null });
  const trashedHb = insertMonitor(db, trashed, { kind: "heartbeat", name: "Heartbeat Papierkorb", target: null });

  await tick(db);

  const activeState = db.prepare("SELECT last_check_at FROM monitor_state WHERE monitor_id = ?").get(activeHb);
  const trashedState = db.prepare("SELECT last_check_at FROM monitor_state WHERE monitor_id = ?").get(trashedHb);
  assert.ok(activeState.last_check_at != null, "der Tick wertet den Monitor des aktiven Kunden aus");
  assert.equal(trashedState.last_check_at, null, "der Tick lässt den Monitor des Papierkorb-Kunden unangetastet");

  const checksForTrashed = db.prepare("SELECT COUNT(*) AS n FROM checks_raw WHERE monitor_id = ?").get(trashedHb).n;
  assert.equal(checksForTrashed, 0, "kein Check-Datensatz für den übersprungenen Monitor");
});

test("Restore: active = 1 macht Liste, Direktaufruf und Tick wieder sichtbar", async () => {
  const db = getDb();
  const customerId = insertCustomer(db, "Restore GmbH", { active: 0 });
  const monitorId = insertMonitor(db, customerId, { kind: "heartbeat", name: "Restore Monitor", target: null });

  const { server: before, base: baseBefore } = await listenApp();
  const hiddenBefore = await call(baseBefore, "GET", `/api/monitors/${monitorId}`);
  before.close();
  assert.equal(hiddenBefore.status, 404);

  db.prepare("UPDATE customers SET active = 1 WHERE id = ?").run(customerId);

  const { server, base } = await listenApp();
  try {
    const visible = await call(base, "GET", `/api/monitors/${monitorId}`);
    assert.equal(visible.status, 200);
    const list = await call(base, "GET", "/api/monitors");
    assert.ok(list.data.monitors.some((m) => m.id === monitorId));

    await tick(db);
    const state = db.prepare("SELECT last_check_at FROM monitor_state WHERE monitor_id = ?").get(monitorId);
    assert.ok(state.last_check_at != null, "nach der Wiederherstellung wertet der Tick den Monitor wieder aus");
  } finally {
    server.close();
  }
});

test("Purge über den Pull entfernt den Kunden und alle Kinddaten (Zähler vorher/nachher)", async () => {
  const db = getDb();
  const customerId = insertCustomer(db, "Purge GmbH", { active: 1, centralId: "central-purge-1" });
  const monitorId = insertMonitor(db, customerId, { name: "Purge Monitor" });
  db.prepare("INSERT INTO checks_raw (monitor_id, ts, up, latency_ms, detail, meta, counted) VALUES (?, ?, 1, 10, NULL, NULL, 1)").run(monitorId, Date.now());
  db.prepare("INSERT INTO maintenance_windows (monitor_id, customer_id, title, kind, start_ts, end_ts, created_at) VALUES (?, ?, 'Wartung', 'once', ?, ?, ?)").run(monitorId, customerId, Date.now(), Date.now() + 1000, Date.now());
  const incidentId = db.prepare("INSERT INTO manual_incidents (customer_id, title, status, created_at, updated_at) VALUES (?, 'Ausfall', 'investigating', ?, ?)").run(customerId, Date.now(), Date.now()).lastInsertRowid;
  db.prepare("INSERT INTO manual_incident_updates (incident_id, status, message, ts) VALUES (?, 'investigating', NULL, ?)").run(incidentId, Date.now());
  const pageId = db.prepare("INSERT INTO public_pages (customer_id, token, title, created_at) VALUES (?, 'tok-purge-1', 'Purge Seite', ?)").run(customerId, Date.now()).lastInsertRowid;
  db.prepare("INSERT INTO public_page_monitors (public_page_id, monitor_id, display_name) VALUES (?, ?, NULL)").run(pageId, monitorId);

  const before = {
    customers: db.prepare("SELECT COUNT(*) AS n FROM customers WHERE id = ?").get(customerId).n,
    monitors: db.prepare("SELECT COUNT(*) AS n FROM monitors WHERE customer_id = ?").get(customerId).n,
    monitor_state: db.prepare("SELECT COUNT(*) AS n FROM monitor_state WHERE monitor_id = ?").get(monitorId).n,
    checks_raw: db.prepare("SELECT COUNT(*) AS n FROM checks_raw WHERE monitor_id = ?").get(monitorId).n,
    maintenance_windows: db.prepare("SELECT COUNT(*) AS n FROM maintenance_windows WHERE customer_id = ?").get(customerId).n,
    manual_incidents: db.prepare("SELECT COUNT(*) AS n FROM manual_incidents WHERE customer_id = ?").get(customerId).n,
    manual_incident_updates: db.prepare("SELECT COUNT(*) AS n FROM manual_incident_updates WHERE incident_id = ?").get(incidentId).n,
    public_pages: db.prepare("SELECT COUNT(*) AS n FROM public_pages WHERE customer_id = ?").get(customerId).n,
    public_page_monitors: db.prepare("SELECT COUNT(*) AS n FROM public_page_monitors WHERE public_page_id = ?").get(pageId).n,
  };
  assert.deepEqual(before, {
    customers: 1, monitors: 1, monitor_state: 1, checks_raw: 1, maintenance_windows: 1,
    manual_incidents: 1, manual_incident_updates: 1, public_pages: 1, public_page_monitors: 1,
  });

  const stub = await startStub([
    {
      method: "GET",
      test: (u) => u.pathname === "/api/internal/customers",
      handle: jsonRoute(200, { version: 1, customers: [{ id: "central-purge-1", purgedAt: Date.now(), version: 1 }], contacts: [] }),
    },
  ]);
  require("@emha/stack-core/service-auth-testkit").on("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
  process.env.CUSTOMERS_URL = stubBase(stub);
  const { app, server } = await listenApp();
  try {
    const result = await app.locals.sync.pull();
    assert.equal(result.purges, 1);

    const after = {
      customers: db.prepare("SELECT COUNT(*) AS n FROM customers WHERE id = ?").get(customerId).n,
      monitors: db.prepare("SELECT COUNT(*) AS n FROM monitors WHERE customer_id = ?").get(customerId).n,
      monitor_state: db.prepare("SELECT COUNT(*) AS n FROM monitor_state WHERE monitor_id = ?").get(monitorId).n,
      checks_raw: db.prepare("SELECT COUNT(*) AS n FROM checks_raw WHERE monitor_id = ?").get(monitorId).n,
      maintenance_windows: db.prepare("SELECT COUNT(*) AS n FROM maintenance_windows WHERE customer_id = ?").get(customerId).n,
      manual_incidents: db.prepare("SELECT COUNT(*) AS n FROM manual_incidents WHERE customer_id = ?").get(customerId).n,
      manual_incident_updates: db.prepare("SELECT COUNT(*) AS n FROM manual_incident_updates WHERE incident_id = ?").get(incidentId).n,
      public_pages: db.prepare("SELECT COUNT(*) AS n FROM public_pages WHERE customer_id = ?").get(customerId).n,
      public_page_monitors: db.prepare("SELECT COUNT(*) AS n FROM public_page_monitors WHERE public_page_id = ?").get(pageId).n,
    };
    assert.deepEqual(after, {
      customers: 0, monitors: 0, monitor_state: 0, checks_raw: 0, maintenance_windows: 0,
      manual_incidents: 0, manual_incident_updates: 0, public_pages: 0, public_page_monitors: 0,
    });
  } finally {
    app.locals.sync.stop();
    server.close();
    stub.close();
  }
});
