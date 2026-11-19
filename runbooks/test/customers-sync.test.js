// Zusammenspiel mit dem zentralen Kundenstamm (customers): Adoption, Anlegen (central_id/number),
// 409-Dublette, 503 bei nicht erreichbarem Dienst, Soft-Delete, und der Cockpit-Endpunkt
// /api/internal/customers/:centralId/summary. Kein echter Kundenstamm nötig — ein kleiner
// HTTP-Stub in dieser Datei beantwortet die vereinbarten /api/internal/customers-Routen
// (match/since/create/rename/remove), wie in der Auftragsdatei für die Seed-Adoption verlangt.
require("@emha/stack-core/service-auth-testkit").install("runbooks", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const express = require("express");

process.env.RUNBOOKS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "runbooks-sync-"));
process.env.INTERNAL_SECRET = "test";

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const { run: seedRun, DEMO_CUSTOMERS } = require("../seed-demo");

const CENTRAL_SECRET = "central-secret";

// --- Stub für den zentralen Kundenstamm --------------------------------------------------------
function createCentralStub() {
  const customers = new Map(); // central id -> { id, name, number, version, deletedAt }
  let version = 0;
  let nextNumber = 1001;

  function wire(c) {
    return { id: c.id, name: c.name, number: c.number, version: c.version, deletedAt: c.deletedAt || null, mergedInto: null, purgedAt: c.purgedAt || null };
  }
  function byName(name) {
    const norm = String(name).trim().toLowerCase();
    return [...customers.values()].find((c) => !c.deletedAt && c.name.trim().toLowerCase() === norm);
  }
  function create(name) {
    version++;
    const c = { id: `central-${customers.size + 1}`, name: String(name).trim(), number: `K-${nextNumber++}`, version };
    customers.set(c.id, c);
    return c;
  }
  // Endgültiges Löschen (30 Tage Papierkorb abgelaufen): der nächste Pull sieht purgedAt und räumt
  // lokal auf (adapter.purge — siehe customers-sync.js).
  function purge(id) {
    const c = customers.get(id);
    if (!c) return;
    version++;
    c.version = version;
    c.purgedAt = Date.now();
  }

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    if (!require("@emha/stack-core/service-auth-testkit").accepts(req)) return res.status(403).json({ error: "Forbidden" });
    next();
  });

  app.get("/api/internal/customers", (req, res) => {
    const since = Number(req.query.since) || 0;
    const list = [...customers.values()].filter((c) => c.version > since);
    res.json({ version, customers: list.map(wire), contacts: [] });
  });

  app.post("/api/internal/customers/match", (req, res) => {
    let c = byName(req.body && req.body.name);
    let created = false;
    if (!c) {
      c = create(req.body && req.body.name);
      created = true;
    }
    res.json({ customer: wire(c), created });
  });

  app.post("/api/internal/customers", (req, res) => {
    const name = String((req.body && req.body.name) || "").trim();
    const dup = byName(name);
    if (dup) return res.status(409).json({ error: "Ein Kunde mit diesem Namen existiert bereits", existing: { id: dup.id, name: dup.name } });
    res.status(201).json({ customer: wire(create(name)) });
  });

  app.put("/api/internal/customers/:id", (req, res) => {
    const c = customers.get(req.params.id);
    if (!c) return res.status(404).json({ error: "Nicht gefunden" });
    if (req.body && req.body.name !== undefined) c.name = String(req.body.name).trim();
    version++;
    c.version = version;
    res.json({ customer: wire(c) });
  });

  app.delete("/api/internal/customers/:id", (req, res) => {
    const c = customers.get(req.params.id);
    if (!c) return res.status(404).json({ error: "Nicht gefunden" });
    version++;
    c.version = version;
    c.deletedAt = Date.now();
    res.status(204).end();
  });

  return { app, customers, preload: create, purge };
}

async function listen(app) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

let stub, stubHandle, appInstance, appHandle, db;

function userHeaders({ username = "mmustermann", name = "Max Mustermann", email = "max@example.com", groups = "admins|tool-runbooks" } = {}) {
  const enc = (v) => Buffer.from(v, "utf8").toString("latin1");
  return { "X-Authentik-Username": enc(username), "X-Authentik-Name": enc(name), "X-Authentik-Email": enc(email), "X-Authentik-Groups": enc(groups) };
}
async function call(base, method, p, body) {
  const res = await fetch(base + p, {
    method,
    headers: { "content-type": "application/json", "X-Internal-Auth": "test", ...userHeaders() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
function fetchSummary(centralId, headers = {}) {
  return fetch(`${appHandle.base}/api/internal/customers/${centralId}/summary`, { headers });
}

before(async () => {
  stub = createCentralStub();
  // Ein Kunde existiert im Kundenstamm schon VOR der Adoption, unter einem der drei Demo-Namen —
  // deckt den "matched" statt "created" Zweig der Adoption ab.
  stub.preload(DEMO_CUSTOMERS[0]);
  stubHandle = await listen(stub.app);

  process.env.CUSTOMERS_URL = stubHandle.base;
  require("@emha/stack-core/service-auth-testkit").on("runbooks", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "share", "sites", "speak", "status", "tickets");

  db = getDb();
  // seed-demo legt Kunden rein lokal an (läuft auch ohne Kundenstamm) — die drei liegen jetzt ohne
  // central_id in der DB, wie nach einem echten Seed-Lauf vor dem ersten sync.start().
  seedRun();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM customers WHERE central_id IS NULL").get().n, DEMO_CUSTOMERS.length);

  appInstance = createApp();
  await appInstance.locals.sync.start();
  appHandle = await listen(appInstance);
});

after(() => {
  appInstance.locals.sync.stop();
  appHandle.server.close();
  stubHandle.server.close();
});

test("Adoption ordnet die Seed-Kunden ohne central_id dem Kundenstamm zu", () => {
  const rows = db.prepare("SELECT * FROM customers WHERE name IN (?, ?, ?)").all(...DEMO_CUSTOMERS);
  assert.equal(rows.length, DEMO_CUSTOMERS.length);
  for (const r of rows) {
    assert.ok(r.central_id, `${r.name} hat central_id`);
    assert.match(r.number, /^K-\d+$/, `${r.name} hat eine Nummer`);
    assert.equal(r.active, 1);
  }
  // Der vorab im Stub angelegte Kunde wurde gefunden (matched), nicht doppelt angelegt.
  assert.equal(stub.customers.size, DEMO_CUSTOMERS.length);
});

let createdLocalId;
let createdCentralId;
test("POST /api/customers legt zentral an und speichert central_id/number lokal", async () => {
  const r = await call(appHandle.base, "POST", "/api/customers", { name: "Neu angebundene GmbH" });
  assert.equal(r.status, 201);
  assert.ok(r.data.centralId);
  assert.match(r.data.number, /^K-\d+$/);
  assert.equal(r.data.active, true);
  createdLocalId = r.data.id;
  createdCentralId = r.data.centralId;

  const row = db.prepare("SELECT * FROM customers WHERE id = ?").get(createdLocalId);
  assert.equal(row.central_id, createdCentralId);
  assert.equal(row.number, r.data.number);
});

test("409-Dublette beim Anlegen meldet existing", async () => {
  const dup = await call(appHandle.base, "POST", "/api/customers", { name: "Neu angebundene GmbH" });
  assert.equal(dup.status, 409);
  assert.equal(dup.data.existing.id, createdCentralId);
});

test("Umbenennen läuft über den Kundenstamm", async () => {
  const r = await call(appHandle.base, "PUT", `/api/customers/${createdLocalId}`, { name: "Neu angebundene GmbH & Co. KG" });
  assert.equal(r.status, 200);
  assert.equal(r.data.name, "Neu angebundene GmbH & Co. KG");
  assert.equal(stub.customers.get(createdCentralId).name, "Neu angebundene GmbH & Co. KG");
});

test("Löschen deaktiviert lokal (Soft-Delete) statt die Zeile zu entfernen", async () => {
  const del = await call(appHandle.base, "DELETE", `/api/customers/${createdLocalId}`);
  assert.equal(del.status, 200);
  const row = db.prepare("SELECT * FROM customers WHERE id = ?").get(createdLocalId);
  assert.ok(row, "Zeile bleibt erhalten");
  assert.equal(row.active, 0);
  const list = await call(appHandle.base, "GET", "/api/customers");
  const found = list.data.customers.find((c) => c.id === createdLocalId);
  assert.equal(found.active, false);
});

test("503 bei nicht erreichbarem Kundenstamm", async () => {
  const deadServer = http.createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => deadServer.once("listening", resolve));
  const deadPort = deadServer.address().port;
  await new Promise((resolve) => deadServer.close(resolve)); // Port frei, aber niemand lauscht mehr

  process.env.CUSTOMERS_URL = `http://127.0.0.1:${deadPort}`;
  const unreachableApp = createApp();
  const handle = await listen(unreachableApp);
  try {
    const r = await call(handle.base, "POST", "/api/customers", { name: "Unerreichbar GmbH" });
    assert.equal(r.status, 503);
    assert.match(r.data.error, /Kundenstamm nicht erreichbar/);
  } finally {
    unreachableApp.locals.sync.stop();
    handle.server.close();
    process.env.CUSTOMERS_URL = stubHandle.base; // für nachfolgende Tests wiederherstellen
  }
});

// --- Kunden-Cockpit: /api/internal/customers/:centralId/summary --------------------------------
test("Cockpit-Summary: 404 ohne Secret, 404 mit App-eigenem Secret, 404 bei unbekannter central_id", async () => {
  const noAuth = await fetchSummary(createdCentralId);
  assert.equal(noAuth.status, 404);

  // Das App-eigene INTERNAL_SECRET zählt hier nicht — nur CUSTOMERS_INTERNAL_SECRET.
  const wrongSecret = await fetchSummary(createdCentralId, { "X-Internal-Auth": "test" });
  assert.equal(wrongSecret.status, 404);

  const unknown = await fetchSummary("does-not-exist", require("@emha/stack-core/service-auth-testkit").headers("customers", "runbooks"));
  assert.equal(unknown.status, 404);
});

test("Cockpit-Summary: mit CUSTOMERS_INTERNAL_SECRET und bekannter central_id → Zahlen und Deep-Links", async () => {
  // Kunde + Vorlage + Durchlauf anlegen, damit "Offene Durchläufe" > 0 ist.
  const demo = db.prepare("SELECT * FROM customers WHERE name = ?").get(DEMO_CUSTOMERS[0]);
  const tpl = await call(appHandle.base, "POST", "/api/templates", { name: "Cockpit-Test", steps: [{ title: "Schritt 1" }] });
  await call(appHandle.base, "POST", "/api/runs", { templateId: tpl.data.id, customerId: demo.id, subject: "Cockpit" });

  const res = await fetchSummary(demo.central_id, require("@emha/stack-core/service-auth-testkit").headers("customers", "runbooks"));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(Array.isArray(data.items) && data.items.length >= 2 && data.items.length <= 4);
  // Seit der Ops-Console-Runde: Kachel "Laufende Durchläufe" mit "offen/gesamt", kind:"runbook",
  // Deep-Link mit der zentralen ID (?customer=<uuid>) statt der lokalen (customerId=).
  const laufend = data.items.find((i) => i.label === "Laufende Durchläufe");
  assert.ok(laufend, "Kachel 'Laufende Durchläufe' fehlt");
  assert.equal(laufend.kind, "runbook");
  assert.match(String(laufend.value), /^[1-9]\d*\/\d+$/);
  assert.ok(laufend.url.includes(`customer=${demo.central_id}`));
  assert.ok(!laufend.url.includes("customerId="));
});

// --- Endgültiges Löschen (Papierkorb-Frist abgelaufen) --------------------------------------------
test("Endgültiges Löschen über den Pull (purgedAt) entfernt Kunde und alle Durchläufe samt Schritten", async () => {
  // createdLocalId/createdCentralId (oben bereits per Soft-Delete inaktiv) braucht für diesen Test
  // noch mindestens einen Durchlauf mit Schritten, wie ein Kunde ihn vor dem Löschen hätte — kurz
  // wieder aktivieren, über die normale API anlegen, dann wieder auf inaktiv (wie nach Soft-Delete).
  db.prepare("UPDATE customers SET active = 1 WHERE id = ?").run(createdLocalId);
  const tpl = await call(appHandle.base, "POST", "/api/templates", { name: "Papierkorb-Test", steps: [{ title: "Schritt A" }, { title: "Schritt B" }] });
  const run = await call(appHandle.base, "POST", "/api/runs", { templateId: tpl.data.id, customerId: createdLocalId, subject: "Vor dem endgültigen Löschen" });
  assert.equal(run.status, 201);
  db.prepare("UPDATE customers SET active = 0 WHERE id = ?").run(createdLocalId);

  const customersBefore = db.prepare("SELECT COUNT(*) AS n FROM customers WHERE id = ?").get(createdLocalId).n;
  const runsBefore = db.prepare("SELECT COUNT(*) AS n FROM runs WHERE customer_id = ?").get(createdLocalId).n;
  const stepsBefore = db.prepare("SELECT COUNT(*) AS n FROM run_steps WHERE run_id = ?").get(run.data.id).n;
  assert.equal(customersBefore, 1);
  assert.equal(runsBefore, 1);
  assert.equal(stepsBefore, 2);

  stub.purge(createdCentralId);
  const result = await appInstance.locals.sync.pull();
  assert.equal(result.purges, 1);

  const customersAfter = db.prepare("SELECT COUNT(*) AS n FROM customers WHERE id = ?").get(createdLocalId).n;
  const runsAfter = db.prepare("SELECT COUNT(*) AS n FROM runs WHERE customer_id = ?").get(createdLocalId).n;
  const stepsAfter = db.prepare("SELECT COUNT(*) AS n FROM run_steps WHERE run_id = ?").get(run.data.id).n;
  assert.equal(customersAfter, 0, "Kunde ist endgültig entfernt");
  assert.equal(runsAfter, 0, "Durchläufe des Kunden sind mit entfernt");
  assert.equal(stepsAfter, 0, "Schritte hängen per ON DELETE CASCADE an runs und sind mit entfernt, ohne in refs zu stehen");
});
