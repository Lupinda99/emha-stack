// Integration einer eigenen Kundentabelle mit dem zentralen Kundenstamm (Variante A, siehe
// docs/superpowers/plans/2026-09-21-kundenstamm-integration-auftrag.md und
// docs/superpowers/specs/2026-09-21-kundenstamm-design.md). status hat keinen echten
// Kundenstamm-Prozess im Test-Image zur Verfügung (`customers/server.js` ist nicht Teil dieses
// Images) — deshalb simuliert ein kleiner HTTP-Stub in dieser Datei die interne API
// (match/since/create), gegen den lib/customers-sync.js wie gegen den echten Dienst spricht.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

// STATUS_DATA_DIR wird von lib/db.js beim ersten getDb() gelesen, muss also vor dem require unten
// gesetzt sein — eigene, isolierte SQLite-Datei statt des echten /data-Pfads.
process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-customers-sync-"));
process.env.INTERNAL_SECRET = "app-secret";

const { getDb, migrate, MIGRATIONS } = require("../lib/db");
const { createApp } = require("../server");

function userHeaders({ admin = true } = {}) {
  return {
    "X-Authentik-Username": "a.schmidt",
    "X-Authentik-Name": "Anna Schmidt",
    "X-Authentik-Email": "a.schmidt@example.com",
    "X-Authentik-Groups": admin ? "admins" : "",
  };
}

async function listenApp() {
  const app = createApp();
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return { app, server, base: `http://127.0.0.1:${server.address().port}` };
}

async function call(base, method, p, body) {
  const headers = { "content-type": "application/json", "X-Internal-Auth": "app-secret", ...userHeaders() };
  const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

// Kleiner In-Prozess-Stub, der genau die Routen beantwortet, die eine Testszenario braucht — der
// echte Kundenstamm-Server (customers/server.js) läuft im status-Image nicht mit.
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

test("Migration ist idempotent: central_id/number/active/central_version stehen an customers, ein zweiter Lauf wirft nichts", () => {
  const db = getDb();
  const cols = db.prepare("PRAGMA table_info(customers)").all().map((c) => c.name);
  assert.ok(cols.includes("central_id"));
  assert.ok(cols.includes("number"));
  assert.ok(cols.includes("active"));
  assert.ok(cols.includes("central_version"));
  assert.doesNotThrow(() => migrate(db));
  assert.doesNotThrow(() => migrate(db));
  const versions = db.prepare("SELECT version FROM schema_version ORDER BY version").all().map((r) => r.version);
  // P9 portal-eins: aus der Versionsliste abgeleitet statt fest verdrahtet -- parallele Pakete
  // vergeben ihre Nummern vorab (Lücken erlaubt), die Liste wächst dadurch nicht mehr in einer Zeile,
  // die jedes Paket ändern müsste. Schritt 3 läuft außerhalb der Liste (siehe lib/db.js).
  const listed = MIGRATIONS.map((m) => m.version);
  assert.equal(new Set(listed).size, listed.length, "jede Migrationsnummer steht nur einmal in der Liste");
  assert.deepEqual(listed, listed.slice().sort((a, b) => a - b), "Versionsliste aufsteigend");
  assert.deepEqual(versions, [...new Set([...listed, 3])].sort((a, b) => a - b), "schema_version bekommt jede Migration nur einmal");
  // customers.created_at bekam per Rebuild ein DEFAULT (siehe lib/db.js) — ein Insert wie
  // sqliteAdapter.insert() ihn ausführt (ohne created_at) darf nicht mehr scheitern.
  assert.doesNotThrow(() => db.prepare("INSERT INTO customers (name, central_id, number, active, central_version) VALUES (?, ?, ?, ?, ?)").run("Migrationstest GmbH", null, null, 1, null));
  const row = db.prepare("SELECT * FROM customers WHERE name = ?").get("Migrationstest GmbH");
  assert.ok(row.created_at > 0, "created_at wurde per DEFAULT gefüllt");
});

test("Ohne CUSTOMERS_INTERNAL_SECRET bleibt der Sync aus, die App läuft mit dem lokalen Kundenbestand weiter", async () => {
  require("@emha/stack-core/service-auth-testkit").off("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
  const { app, server, base } = await listenApp();
  try {
    assert.equal(app.locals.sync, null);
    const created = await call(base, "POST", "/api/customers", { name: "Ohne Kundenstamm GmbH" });
    assert.equal(created.status, 201);
    assert.ok(created.data.id);
    const list = await call(base, "GET", "/api/customers");
    const row = list.data.customers.find((c) => c.name === "Ohne Kundenstamm GmbH");
    assert.ok(row, "lokal angelegter Kunde erscheint in der Liste");
    assert.equal(row.centralId, null);
    assert.equal(row.active, true);
  } finally {
    server.close();
  }
});

test("Cockpit-Summary: ohne CUSTOMERS_INTERNAL_SECRET in der Umgebung antwortet die Route 404, nicht 403", async () => {
  require("@emha/stack-core/service-auth-testkit").off("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
  const { server, base } = await listenApp();
  try {
    const r = await fetch(`${base}/api/internal/customers/central-egal/summary`, { headers: { "X-Internal-Auth": "irgendwas" } });
    assert.equal(r.status, 404);
  } finally {
    server.close();
  }
});

test("Cockpit-Summary: 403-frei, aber nur mit korrektem CUSTOMERS_INTERNAL_SECRET erreichbar; unbekannte central_id bleibt 404", async () => {
  require("@emha/stack-core/service-auth-testkit").on("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
  process.env.CUSTOMERS_URL = "http://127.0.0.1:1"; // für diesen Test unerheblich, wird nicht angesprochen
  const { app, server, base } = await listenApp();
  try {
    const p = "/api/internal/customers/central-does-not-exist/summary";
    const noHeader = await fetch(base + p);
    assert.equal(noHeader.status, 404);

    const wrongSecret = await fetch(base + p, { headers: { "X-Internal-Auth": "app-secret" } }); // App-eigenes Secret, nicht das des Kundenstamms
    assert.equal(wrongSecret.status, 404);
    assert.notEqual(wrongSecret.status, 403, "die Route antwortet nie 403 — sie kennt nur CUSTOMERS_INTERNAL_SECRET");

    const rightSecret = await fetch(base + p, { headers: { "X-Internal-Auth": "cust-secret" } });
    assert.equal(rightSecret.status, 404, "unbekannte central_id bleibt 404, auch mit korrektem Secret");
  } finally {
    app.locals.sync.stop();
    server.close();
  }
});

// Seit der Ops-Console-Runde trägt jede Kachel ein `kind` (Vertrag 2.2) und der Deep-Link die
// zentrale uuid statt der lokalen Zahl; „Gestört: n" ist durch eine Kachel JE Alarm ersetzt.
test("Cockpit-Summary: bekannte central_id liefert Kennzahlen mit kind und uuid-Deep-Link", async () => {
  require("@emha/stack-core/service-auth-testkit").on("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
  process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
  const db = getDb();
  const custInfo = db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, ?, 1, ?)").run("Summary-Kunde GmbH", "central-summary-1", "K-5001", Date.now());
  const customerId = custInfo.lastInsertRowid;
  const now = Date.now();
  const monInfo = db
    .prepare(
      `INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at)
       VALUES ('http', 'Website', ?, 'https://example.com', '{}', 300, 2, 1, 0, 0, ?, ?)`
    )
    .run(customerId, now, now);
  db.prepare("INSERT INTO monitor_state (monitor_id, state) VALUES (?, 'down')").run(monInfo.lastInsertRowid);
  db.prepare("INSERT INTO manual_incidents (customer_id, title, status, created_at, updated_at) VALUES (?, 'Ausfall Internet', 'investigating', ?, ?)").run(customerId, now, now);

  const { app, server, base } = await listenApp();
  try {
    const r = await fetch(`${base}/api/internal/customers/central-summary-1/summary`, { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("customers", "status") } });
    assert.equal(r.status, 200);
    const data = await r.json();
    const byLabel = Object.fromEntries(data.items.map((i) => [i.label, i]));
    assert.equal(byLabel["Überwachte Dienste"].value, 1);
    assert.equal(byLabel["Überwachte Dienste"].kind, "count");
    assert.equal(byLabel["Offene Störungsmeldungen"].value, 1);
    assert.ok(
      byLabel["Überwachte Dienste"].url.includes("#/monitors?customer=central-summary-1"),
      "Deep-Link trägt die zentrale uuid, nicht die lokale Zahl"
    );
    assert.ok(!byLabel["Überwachte Dienste"].url.includes(`customer=${customerId}`), "keine lokale ID mehr im Link");
    // Der gestörte Monitor erscheint als eigene Alarm-Kachel, nicht mehr als Zahl „Gestört".
    const alarm = data.items.find((i) => i.kind === "alarm");
    assert.ok(alarm, "gestörter Monitor kommt als eigene Kachel");
    assert.equal(alarm.label, "Website");
    assert.equal(alarm.severity, "critical");
    assert.ok(alarm.url.includes("monitor="), "die Alarm-Kachel öffnet den Monitor direkt");
    assert.ok(data.items.every((i) => typeof i.kind === "string"), "jede Kachel hat ein kind");
  } finally {
    app.locals.sync.stop();
    server.close();
  }
});

test("POST /api/customers legt über den Stub zentral an und speichert central_id/number lokal", async () => {
  const stub = await startStub([
    {
      method: "POST",
      test: (u) => u.pathname === "/api/internal/customers",
      handle: (res, url, body) => jsonRoute(201, { customer: { id: "central-neu-1", name: body.name, number: "K-2001", version: 5 } })(res),
    },
  ]);
  require("@emha/stack-core/service-auth-testkit").on("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
  process.env.CUSTOMERS_URL = stubBase(stub);
  const { app, server, base } = await listenApp();
  try {
    const r = await call(base, "POST", "/api/customers", { name: "Neuer Kunde über Stub GmbH" });
    assert.equal(r.status, 201);
    assert.equal(r.data.centralId, "central-neu-1");
    assert.equal(r.data.number, "K-2001");
    const row = getDb().prepare("SELECT * FROM customers WHERE central_id = ?").get("central-neu-1");
    assert.ok(row);
    assert.equal(row.name, "Neuer Kunde über Stub GmbH");
    assert.equal(row.number, "K-2001");
    assert.equal(row.active, 1);
  } finally {
    app.locals.sync.stop();
    server.close();
    stub.close();
  }
});

test("409-Dublette: der Kundenstamm lehnt ab, die App antwortet 409 mit existing", async () => {
  const stub = await startStub([
    {
      method: "POST",
      test: (u) => u.pathname === "/api/internal/customers",
      handle: jsonRoute(409, { error: "Kunde existiert bereits", existing: { id: "central-dup", name: "Dublette GmbH" } }),
    },
  ]);
  require("@emha/stack-core/service-auth-testkit").on("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
  process.env.CUSTOMERS_URL = stubBase(stub);
  const { app, server, base } = await listenApp();
  try {
    const r = await call(base, "POST", "/api/customers", { name: "dublette gmbh" });
    assert.equal(r.status, 409);
    assert.equal(r.data.existing.name, "Dublette GmbH");
  } finally {
    app.locals.sync.stop();
    server.close();
    stub.close();
  }
});

test("Kundenstamm nicht erreichbar: POST /api/customers antwortet 503, kein stiller lokaler Kunde", async () => {
  require("@emha/stack-core/service-auth-testkit").on("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
  process.env.CUSTOMERS_URL = "http://127.0.0.1:1"; // kein Listener
  const { app, server, base } = await listenApp();
  try {
    const before = getDb().prepare("SELECT COUNT(*) AS n FROM customers WHERE name = ?").get("Nicht erreichbar GmbH").n;
    const r = await call(base, "POST", "/api/customers", { name: "Nicht erreichbar GmbH" });
    assert.equal(r.status, 503);
    const after = getDb().prepare("SELECT COUNT(*) AS n FROM customers WHERE name = ?").get("Nicht erreichbar GmbH").n;
    assert.equal(after, before, "kein stiller lokaler Kunde");
  } finally {
    app.locals.sync.stop();
    server.close();
  }
});

test("Adoption: ein Seed-Kunde ohne central_id bekommt über den Stub (match + since) eine central_id", async () => {
  const db = getDb();
  const info = db.prepare("INSERT INTO customers (name, created_at) VALUES (?, ?)").run("Seed Adoption GmbH", Date.now());
  const localId = info.lastInsertRowid;

  const centralIds = new Map();
  function centralIdFor(name) {
    const key = String(name).trim().toLowerCase();
    if (!centralIds.has(key)) centralIds.set(key, `central-adopt-${centralIds.size + 1}`);
    return centralIds.get(key);
  }
  const stub = await startStub([
    {
      method: "POST",
      test: (u) => u.pathname === "/api/internal/customers/match",
      handle: (res, url, body) => jsonRoute(200, { customer: { id: centralIdFor(body.name), name: body.name, number: "K-9001", version: 1 }, created: true })(res),
    },
    {
      method: "GET",
      test: (u) => u.pathname === "/api/internal/customers",
      handle: jsonRoute(200, { version: 1, customers: [], contacts: [] }),
    },
  ]);
  require("@emha/stack-core/service-auth-testkit").on("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
  process.env.CUSTOMERS_URL = stubBase(stub);
  const { app, server } = await listenApp();
  try {
    // Deterministisch statt auf den Hintergrundlauf von createApp() zu warten — adopt() ist
    // idempotent, ein zweiter Aufruf hier ist sicher.
    await app.locals.sync.adopt();
    const row = db.prepare("SELECT * FROM customers WHERE id = ?").get(localId);
    assert.ok(row.central_id && row.central_id.startsWith("central-adopt-"), "central_id wurde über den Stub zugeordnet");
    assert.equal(row.number, "K-9001");
    assert.equal(row.active, 1);
  } finally {
    app.locals.sync.stop();
    server.close();
    stub.close();
  }
});
