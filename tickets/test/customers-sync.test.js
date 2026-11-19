// Anbindung an den zentralen Kundenstamm (customers-sync.js). Der echte Dienst (customers/) ist
// im fertigen Image nicht daneben verfügbar — deshalb baut diese Datei einen kleinen HTTP-Stub,
// der genau die Pfade beantwortet, die lib/customers-sync.js und lib/customer-lookup.js anfragen
// (siehe docs/superpowers/specs/2026-09-21-kundenstamm-design.md, Abschnitt "Interne API").
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const express = require("express");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-custsync-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.CUSTOMERS_URL;
require("@emha/stack-core/service-auth-testkit").off("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");

const { createApp } = require("../server");
const { getDb, openDb, migrate, UNASSIGNED_CUSTOMER, deactivateUnassignedCentrally } = require("../lib/db");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example", "X-Authentik-Groups": "admins|tool-tickets" };
const CUSTOMERS_SECRET = "kundenstamm-geheim";

// --- Stub des zentralen Kundenstamms --------------------------------------------------------------
function createStub() {
  const store = new Map(); // id -> { id, number, name, status, deletedAt, mergedInto, version }
  let version = 0;
  let numSeq = 1001;
  function out(c) {
    return { id: c.id, number: c.number, name: c.name, status: c.status, deletedAt: c.deletedAt || null, mergedInto: c.mergedInto || null, version: c.version };
  }
  function findByName(name) {
    const norm = String(name || "").trim().toLowerCase();
    for (const c of store.values()) if (!c.deletedAt && c.name.trim().toLowerCase() === norm) return c;
    return null;
  }
  function createCustomer(name) {
    version += 1;
    const c = { id: `c-${store.size + 1}`, number: `K-${numSeq++}`, name, status: "aktiv", version };
    store.set(c.id, c);
    return c;
  }

  const app = express();
  app.use(express.json());
  app.post("/api/internal/customers/match", (req, res) => {
    const name = String((req.body || {}).name || "").trim();
    if (!name) return res.status(400).json({ error: "Name erforderlich" });
    let c = findByName(name);
    let created = false;
    if (!c) { c = createCustomer(name); created = true; }
    res.json({ customer: out(c), created });
  });
  app.post("/api/internal/customers", (req, res) => {
    const name = String((req.body || {}).name || "").trim();
    if (!name) return res.status(400).json({ error: "Name erforderlich" });
    const existing = findByName(name);
    if (existing) return res.status(409).json({ error: "Kunde mit diesem Namen existiert bereits", existing: { id: existing.id, name: existing.name, number: existing.number } });
    res.status(201).json({ customer: out(createCustomer(name)) });
  });
  app.get("/api/internal/customers", (req, res) => {
    const since = Number(req.query.since) || 0;
    const customers = [...store.values()].filter((c) => c.version > since).map(out);
    res.json({ version, customers, contacts: [] });
  });
  app.get("/api/internal/customers/:id", (req, res) => {
    const c = store.get(req.params.id);
    if (!c) return res.status(404).json({ error: "Nicht gefunden" });
    res.json({ customer: out(c), contacts: [] });
  });
  app.put("/api/internal/customers/:id", (req, res) => {
    const c = store.get(req.params.id);
    if (!c) return res.status(404).json({ error: "Nicht gefunden" });
    version += 1;
    if (req.body.name !== undefined) c.name = req.body.name;
    if (req.body.status !== undefined) c.status = req.body.status;
    c.version = version;
    res.json({ customer: out(c) });
  });
  app.delete("/api/internal/customers/:id", (req, res) => {
    const c = store.get(req.params.id);
    if (!c) return res.status(404).json({ error: "Nicht gefunden" });
    version += 1;
    c.deletedAt = Date.now();
    c.status = "inaktiv";
    c.version = version;
    res.status(204).end();
  });
  app.get("/api/internal/lookup", (req, res) => res.status(404).json({ error: "Nicht gefunden" }));
  return { app, store, seed: (name) => createCustomer(name) };
}

let stub;
let stubServer;
let stubBase;

before(async () => {
  stub = createStub();
  stubServer = stub.app.listen(0);
  await new Promise((r) => stubServer.once("listening", r));
  stubBase = `http://127.0.0.1:${stubServer.address().port}`;
});
after(() => stubServer.close());

// Baut eine tickets-App und lässt sie auf einem eigenen Port horchen. `env` überschreibt
// CUSTOMERS_URL/CUSTOMERS_INTERNAL_SECRET nur für diesen Aufruf von createApp() — server.js liest
// beide innerhalb von createApp() (nicht auf Modulebene), genau damit Tests das durchreichen können.
async function bootApp(env = {}) {
  if (env.customersUrl !== undefined) process.env.CUSTOMERS_URL = env.customersUrl;
  else delete process.env.CUSTOMERS_URL;
  if (env.customersSecret !== undefined) require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
  else require("@emha/stack-core/service-auth-testkit").off("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
  const app = createApp();
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    app,
    base,
    async close() {
      if (app.customerSync) app.customerSync.stop();
      await new Promise((r) => server.close(r));
    },
  };
}

async function call(base, method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

// --- 1) Migration idempotent -----------------------------------------------------------------------
test("Migration ist idempotent und ergänzt die Sync-Spalten additiv", () => {
  const db = openDb(":memory:");
  migrate(db);
  const cols = db.prepare("PRAGMA table_info(customers)").all().map((c) => c.name);
  for (const col of ["central_id", "number", "active", "central_version"]) assert.ok(cols.includes(col), `Spalte ${col} fehlt`);
  const unassigned = db.prepare("SELECT active FROM customers WHERE name = ?").get(UNASSIGNED_CUSTOMER);
  assert.equal(unassigned.active, 1);
  // Zweiter Durchlauf (z. B. Neustart des Containers): darf nicht erneut versuchen, Schritt 3
  // anzuwenden, und nichts kaputt machen.
  assert.doesNotThrow(() => migrate(db));
  const versions = db.prepare("SELECT version FROM schema_version ORDER BY version").all().map((r) => r.version);
  // Schritt 4 ist die Ausbaustufe 2 (public_token, device_ref_json), Schritt 5 die Tätigkeiten
  // (Zeitarten, Spalten an time_entries/contracts), 7 Reisezeit, 8 Materialien, 9 Planung, 10 Einsatz-
  // protokoll, 11 gespeicherte Ansichten, 12 Textvorlagen, 13 know_entry_id/-url (Paket B
  // "know-aus-ticket"), 14 Kundenportal (portal_ref/contact_central_id/attachments.public), 15
  // portal_visible (Review 2026-09-24, Befund 1 "Stichtag"), 16 categories.portal_visible (Kunden-
  // portal Schritt 3), 17 ticket_comments.origin (Kundenportal Schritt 3), 18
  // ticket_comments.origin_contact_id (Review 2026-09-24, §12 Befund 2+8) — alle rein additiv.
  assert.deepEqual(versions, require("../lib/db").MIGRATIONS.map((m) => m.version));
  const ticketCols = db.prepare("PRAGMA table_info(tickets)").all().map((c) => c.name);
  for (const col of ["public_token", "device_ref_json"]) assert.ok(ticketCols.includes(col), `Spalte ${col} fehlt`);
});

// --- 2) Sync aus ohne Secret --------------------------------------------------------------------
test("Ohne CUSTOMERS_INTERNAL_SECRET bleibt der Abgleich aus, die App läuft lokal weiter", async () => {
  const boot = await bootApp({ customersUrl: stubBase });
  try {
    assert.equal(boot.app.customerSync.status().reachable, false);
    assert.equal(boot.app.customerSync.status().lastPullAt, 0);
    const list = await call(boot.base, "GET", "/api/customers");
    assert.equal(list.status, 200);
    assert.ok(list.data.customers.some((c) => c.name === UNASSIGNED_CUSTOMER && c.active === true && c.centralId === null));
  } finally {
    await boot.close();
  }
});

// --- 3) summary: nie 403, nur mit korrektem Secret + bekannter central_id --------------------------
test("summary-Endpunkt ist 403-frei: ohne Header, ohne konfiguriertes Secret und mit falschem Secret kommt 404", async () => {
  const noSecretBoot = await bootApp({ customersUrl: stubBase }); // CUSTOMERS_INTERNAL_SECRET unset
  try {
    const r = await call(noSecretBoot.base, "GET", "/api/internal/customers/irgendwas/summary", { headers: {} });
    assert.equal(r.status, 404);
  } finally {
    await noSecretBoot.close();
  }

  const boot = await bootApp({ customersUrl: stubBase, customersSecret: CUSTOMERS_SECRET });
  try {
    const noHeader = await call(boot.base, "GET", "/api/internal/customers/irgendwas/summary", { headers: {} });
    assert.equal(noHeader.status, 404);
    const wrongHeader = await call(boot.base, "GET", "/api/internal/customers/irgendwas/summary", { headers: { "X-Internal-Auth": "falsch" } });
    assert.equal(wrongHeader.status, 404);
  } finally {
    await boot.close();
  }
});

test("summary: unbekannte central_id liefert 404, bekannte liefert Zahlen mit Deep-Links", async () => {
  const boot = await bootApp({ customersUrl: stubBase, customersSecret: CUSTOMERS_SECRET });
  try {
    const unknown = await call(boot.base, "GET", "/api/internal/customers/central-does-not-exist/summary", { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("customers", "tickets") } });
    assert.equal(unknown.status, 404);

    const created = await call(boot.base, "POST", "/api/customers", { body: { name: "Summary-Kunde GmbH" } });
    assert.equal(created.status, 201);
    const centralId = created.data.centralId;
    assert.ok(centralId);
    const r = await call(boot.base, "GET", `/api/internal/customers/${centralId}/summary`, { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("customers", "tickets") } });
    assert.equal(r.status, 200);
    // Seit dem Console-Vertrag (2026-09-22, Abschnitt 2.2): jedes Element hat ein `kind`, und der
    // Deep-Link trägt die ZENTRALE Kennung (uuid), nicht mehr die lokale Zahl.
    assert.ok(Array.isArray(r.data.items) && r.data.items.length >= 2);
    for (const item of r.data.items) {
      assert.equal(typeof item.label, "string");
      assert.ok(["ticket", "count", "contract"].includes(item.kind), `unerwartetes kind: ${item.kind}`);
      assert.ok(item.value !== undefined && item.value !== null);
      assert.match(item.url, /#\/(tickets|contracts)(\/\d+)?\?customer=/);
      assert.ok(item.url.includes(`customer=${encodeURIComponent(centralId)}`), "Deep-Link muss die zentrale Kennung tragen");
    }
    assert.ok(r.data.items.some((i) => i.kind === "count" && i.label === "Offene Tickets"));
  } finally {
    await boot.close();
  }
});

// --- 4) POST-Kunde geht über den Stub und speichert central_id/number ------------------------------
test("POST /api/customers legt zentral an und übernimmt central_id/number lokal", async () => {
  const boot = await bootApp({ customersUrl: stubBase, customersSecret: CUSTOMERS_SECRET });
  try {
    const r = await call(boot.base, "POST", "/api/customers", { body: { name: "Neue Firma GmbH", contactEmail: "info@neue-firma.example" } });
    assert.equal(r.status, 201);
    assert.match(r.data.centralId, /^c-/);
    assert.match(r.data.number, /^K-/);
    const list = await call(boot.base, "GET", "/api/customers");
    const row = list.data.customers.find((c) => c.id === r.data.id);
    assert.equal(row.centralId, r.data.centralId);
    assert.equal(row.number, r.data.number);
    assert.equal(row.active, true);
    // App-eigenes Feld (contactEmail) bleibt lokal gespeichert.
    assert.equal(row.contactEmail, "info@neue-firma.example");
  } finally {
    await boot.close();
  }
});

// --- 5) 503 bei nicht erreichbarem Kundenstamm ------------------------------------------------------
test("503, wenn der Kundenstamm nicht erreichbar ist", async () => {
  const boot = await bootApp({ customersUrl: "http://127.0.0.1:1", customersSecret: CUSTOMERS_SECRET });
  try {
    const r = await call(boot.base, "POST", "/api/customers", { body: { name: "Nicht erreichbar GmbH" } });
    assert.equal(r.status, 503);
    assert.equal(typeof r.data.error, "string");
  } finally {
    await boot.close();
  }
});

// --- 6) 409 bei Namensdublette im Kundenstamm --------------------------------------------------------
test("409 bei einer Namensdublette im Kundenstamm, inklusive existing", async () => {
  stub.seed("Dublette AG");
  const boot = await bootApp({ customersUrl: stubBase, customersSecret: CUSTOMERS_SECRET });
  try {
    const r = await call(boot.base, "POST", "/api/customers", { body: { name: "Dublette AG" } });
    assert.equal(r.status, 409);
    assert.equal(r.data.existing.name, "Dublette AG");
  } finally {
    await boot.close();
  }
});

// --- 7) Adoption ordnet lokale Kunden ohne central_id zu ---------------------------------------------
test("Adoption ordnet eine lokal angelegte Zeile ohne central_id dem Kundenstamm zu", async () => {
  const boot = await bootApp({ customersUrl: stubBase, customersSecret: CUSTOMERS_SECRET });
  try {
    const db = getDb();
    const info = db.prepare("INSERT INTO customers (name, contact_name, contact_email, notes, form_enabled, created_at) VALUES (?, NULL, NULL, NULL, 0, ?)").run("Altkunde ohne Zuordnung", Date.now());
    const localId = info.lastInsertRowid;
    await boot.app.customerSync.adopt();
    const row = db.prepare("SELECT * FROM customers WHERE id = ?").get(localId);
    assert.ok(row.central_id, "central_id sollte nach der Adoption gesetzt sein");
    assert.ok(row.number, "number sollte nach der Adoption gesetzt sein");
    assert.ok(stub.store.has(row.central_id));
    assert.equal(stub.store.get(row.central_id).name, "Altkunde ohne Zuordnung");
  } finally {
    await boot.close();
  }
});

// --- Zusatz: Sammelkunde "Unzugeordnet" wird im Kundenstamm inaktiv gesetzt -------------------------
test("Der Sammelkunde \"Unzugeordnet\" landet im Kundenstamm als Kunde mit Status inaktiv", async () => {
  const boot = await bootApp({ customersUrl: stubBase, customersSecret: CUSTOMERS_SECRET });
  try {
    const db = getDb();
    await boot.app.customerSync.adopt(); // holt u. a. "Unzugeordnet" in den Kundenstamm (falls noch nicht geschehen)
    const row = db.prepare("SELECT central_id FROM customers WHERE name = ?").get(UNASSIGNED_CUSTOMER);
    assert.ok(row.central_id);
    // Ausgangslage erzwingen (frühere Tests in dieser Datei können ihn über den Hintergrund-Start
    // bereits deaktiviert haben) — damit dieser Test unabhängig von der Reihenfolge beweist, dass
    // deactivateUnassignedCentrally tatsächlich etwas tut, nicht nur einen Zustand vorfindet.
    stub.store.get(row.central_id).status = "aktiv";

    await deactivateUnassignedCentrally(db, { baseUrl: stubBase, secret: CUSTOMERS_SECRET, log: { warn() {} } });
    assert.equal(stub.store.get(row.central_id).status, "inaktiv");

    // tickets selbst behält ihn als normalen, benutzbaren Sammelkunden (lokal weiterhin active=1).
    const local = db.prepare("SELECT active FROM customers WHERE name = ?").get(UNASSIGNED_CUSTOMER);
    assert.equal(local.active, 1);
  } finally {
    await boot.close();
  }
});

// --- Autosave (Nutzerentscheid 2026-09-29): Ansprechpartner/Notizen speichern sich selbst, der Name geht
// nur bei einer echten Umbenennung an den Kundenstamm — nicht mit jedem Zwischenstand.
test("PUT /api/customers/:id: Zwischenstände ohne neuen Namen stoßen keinen Abgleich an", async () => {
  const boot = await bootApp({ customersUrl: stubBase, customersSecret: CUSTOMERS_SECRET });
  try {
    const created = await call(boot.base, "POST", "/api/customers", { body: { name: "Autosave Sync GmbH" } });
    assert.equal(created.status, 201);
    const centralId = created.data.centralId;
    const v0 = stub.store.get(centralId).version;
    for (const contactName of ["A", "An", "Anna"]) {
      const r = await call(boot.base, "PUT", `/api/customers/${created.data.id}`, { body: { name: "Autosave Sync GmbH", contactName, contactEmail: "", notes: "" } });
      assert.equal(r.status, 200);
    }
    assert.equal(stub.store.get(centralId).version, v0, "kein Schreibzugriff auf den Kundenstamm");
    const renamed = await call(boot.base, "PUT", `/api/customers/${created.data.id}`, { body: { name: "Autosave Sync AG", contactName: "Anna", contactEmail: "", notes: "" } });
    assert.equal(renamed.status, 200);
    assert.equal(stub.store.get(centralId).name, "Autosave Sync AG");
    assert.ok(stub.store.get(centralId).version > v0);
  } finally {
    await boot.close();
  }
});
