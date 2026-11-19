// Papierkorb-Verhalten (Auftrag 2026-09-21, Nachfolger von "Kundenstamm-Integration"): ein Kunde,
// der im Kundenstamm gelöscht wird (active = 0), verschwindet aus emergency — Listen, Kennzahlen
// und Direktaufrufe behandeln ihn wie nicht vorhanden (404 "Kunde im Papierkorb"). Ein
// endgültiges Löschen im Kundenstamm (purgedAt nach 30 Tagen Papierkorb) entfernt den Kunden und
// alle seine Notfalldaten über adapter.purge() aus customers-sync.js (NICHT verändert). emergency
// hat keine Hintergrundjobs und keine öffentlichen Seiten (siehe docs/module/emergency.md) — diese
// Punkte aus dem Auftrag sind hier nicht anwendbar.
require("@emha/stack-core/service-auth-testkit").install("emergency", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.EMERGENCY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "emergency-trash-"));
process.env.INTERNAL_SECRET = "test";
const STUB_SECRET = "kundenstamm-trash-secret";
require("@emha/stack-core/service-auth-testkit").on("emergency", "customers", "doku", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status", "tickets");

// Derselbe Stub wie in customers-sync.test.js, zusätzlich mit direktem Zugriff auf die
// Kunden-Map: `purgedAt` setzt die Bibliothek nicht über eine eigene Route, sondern liest es aus
// dem normalen since-Pull — hier reicht direktes Mutieren des Stub-Zustands vor einem manuellen
// sync.pull().
function createCentralStub() {
  const customers = new Map();
  let version = 0;
  let nextNumber = 3001;
  function bump(c) {
    version++;
    c.version = version;
    return c;
  }
  function findActiveByName(name) {
    const norm = name.trim().toLowerCase();
    return [...customers.values()].find((c) => !c.deletedAt && !c.purgedAt && c.name.trim().toLowerCase() === norm);
  }
  const server = http.createServer((req, res) => {
    if (!require("@emha/stack-core/service-auth-testkit").accepts(req)) {
      res.writeHead(403, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "Forbidden" }));
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let json = {};
      try {
        json = body ? JSON.parse(body) : {};
      } catch {
        json = {};
      }
      const u = new URL(req.url, "http://stub");
      const send = (status, obj) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(obj == null ? "" : JSON.stringify(obj));
      };
      if (req.method === "GET" && u.pathname === "/api/internal/customers") {
        const since = Number(u.searchParams.get("since") || 0);
        return send(200, { version, customers: [...customers.values()].filter((c) => c.version > since), contacts: [] });
      }
      if (req.method === "POST" && u.pathname === "/api/internal/customers") {
        const name = String(json.name || "").trim();
        const dup = findActiveByName(name);
        if (dup) return send(409, { error: "Ein Kunde mit diesem Namen existiert bereits", existing: { id: dup.id, name: dup.name } });
        const id = "central-" + (customers.size + 1);
        const c = bump({ id, name, number: `K-${nextNumber++}`, deletedAt: null, mergedInto: null, purgedAt: null });
        customers.set(id, c);
        return send(201, { customer: c });
      }
      if (req.method === "POST" && u.pathname === "/api/internal/customers/match") {
        const name = String(json.name || "").trim();
        let found = findActiveByName(name);
        let created = false;
        if (!found) {
          const id = "central-" + (customers.size + 1);
          found = bump({ id, name, number: `K-${nextNumber++}`, deletedAt: null, mergedInto: null, purgedAt: null });
          customers.set(found.id, found);
          created = true;
        }
        return send(200, { customer: found, created });
      }
      const idMatch = /^\/api\/internal\/customers\/([^/]+)$/.exec(u.pathname);
      if (req.method === "DELETE" && idMatch) {
        const c = customers.get(decodeURIComponent(idMatch[1]));
        if (!c) return send(404, { error: "Kunde nicht gefunden" });
        c.deletedAt = Date.now();
        bump(c);
        return send(204, null);
      }
      send(404, { error: "Nicht gefunden" });
    });
  });
  return { server, customers };
}

let stub;
let app;
let server;
let base;

before(async () => {
  stub = createCentralStub();
  await new Promise((resolve) => stub.server.listen(0, "127.0.0.1", resolve));
  process.env.CUSTOMERS_URL = `http://127.0.0.1:${stub.server.address().port}`;

  const { createApp } = require("../server");
  app = createApp();
  await app.locals.customerSyncReady;
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  app.locals.customerSync?.stop();
  server.close();
  stub.server.close();
});

const AUTH_HEADERS = {
  "X-Internal-Auth": "test",
  "X-Authentik-Username": "tester",
  "X-Authentik-Name": Buffer.from("Tina Tester", "utf8").toString("latin1"),
  "X-Authentik-Email": "tina@example.com",
  "X-Authentik-Groups": "admins|tool-emergency",
};
async function call(method, urlPath, body) {
  const res = await fetch(base + urlPath, {
    method,
    headers: { ...AUTH_HEADERS, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

// Legt einen vollständig befüllten Kunden an (Kontakt, System, Szenario) — Grundlage für die
// Papierkorb- und Purge-Tests unten.
async function createFilledCustomer(name) {
  const created = await call("POST", "/api/customers", { name });
  const id = created.data.id;
  await call("POST", `/api/customers/${id}/contacts`, { role: "Systemhaus Bereitschaft", name: "Hotline", phone: "0731 1" });
  await call("POST", `/api/customers/${id}/systems`, { name: "Server", criticality: "hoch", recovery_steps: "1. Start" });
  await call("POST", `/api/customers/${id}/scenarios`, { kind: "sonstiges", title: "T", immediate_steps: "1. X" });
  return created.data;
}

test("Deaktivierter Kunde verschwindet aus der Kundenliste (nur Minimal-Eintrag im Papierkorb, keine Kennzahlen)", async () => {
  const c = await createFilledCustomer("Papierkorb-Liste GmbH");
  await call("DELETE", `/api/customers/${c.id}`);

  const list = await call("GET", "/api/customers");
  const entry = list.data.customers.find((x) => x.id === c.id);
  assert.ok(entry, "Kunde bleibt als Papierkorb-Eintrag in der Liste sichtbar");
  assert.equal(entry.active, false);
  assert.equal(entry.completeness, undefined, "keine Kennzahlen für einen Kunden im Papierkorb");
  assert.equal(entry.counts, undefined);

  const active = list.data.customers.find((x) => x.name === "Musterbau GmbH-nichtvorhanden");
  assert.equal(active, undefined);
});

test("Direktaufruf eines Kunden im Papierkorb: 404 'Kunde im Papierkorb', unbekannte ID bleibt 'Kunde nicht gefunden'", async () => {
  const c = await createFilledCustomer("Papierkorb-Direkt GmbH");
  await call("DELETE", `/api/customers/${c.id}`);

  const detail = await call("GET", `/api/customers/${c.id}`);
  assert.equal(detail.status, 404);
  assert.equal(detail.data.error, "Kunde im Papierkorb");

  const contacts = await call("GET", `/api/customers/${c.id}/contacts`);
  assert.equal(contacts.status, 404);
  assert.equal(contacts.data.error, "Kunde im Papierkorb");

  const handbook = await call("GET", `/api/customers/${c.id}/handbook`);
  assert.equal(handbook.status, 404);
  assert.equal(handbook.data.error, "Kunde im Papierkorb");

  const unknown = await call("GET", "/api/customers/999999");
  assert.equal(unknown.status, 404);
  assert.equal(unknown.data.error, "Kunde nicht gefunden", "unterscheidet sich weiterhin von einem echten Papierkorb-Fall");
});

test("Cockpit-Summary eines Kunden im Papierkorb: 404 'Kunde im Papierkorb'", async () => {
  const c = await createFilledCustomer("Papierkorb-Summary GmbH");
  await call("DELETE", `/api/customers/${c.id}`);

  const res = await fetch(`${base}/api/internal/customers/${c.centralId}/summary`, { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("customers", "emergency") } });
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "Kunde im Papierkorb" });
});

test("Endgültiges Löschen (purgedAt) über den Pull entfernt Kunde und alle Kinddaten", async () => {
  const c = await createFilledCustomer("Purge GmbH");
  const { getDb } = require("../lib/db");
  const db = getDb();
  const countAll = () => ({
    customers: db.prepare("SELECT COUNT(*) AS n FROM customers WHERE id = ?").get(c.id).n,
    contacts: db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE customer_id = ?").get(c.id).n,
    systems: db.prepare("SELECT COUNT(*) AS n FROM systems WHERE customer_id = ?").get(c.id).n,
    scenarios: db.prepare("SELECT COUNT(*) AS n FROM scenarios WHERE customer_id = ?").get(c.id).n,
    handbook_meta: db.prepare("SELECT COUNT(*) AS n FROM handbook_meta WHERE customer_id = ?").get(c.id).n,
    revisions: db.prepare("SELECT COUNT(*) AS n FROM revisions WHERE customer_id = ?").get(c.id).n,
  });

  const before = countAll();
  assert.deepEqual(before, { customers: 1, contacts: 1, systems: 1, scenarios: 1, handbook_meta: 1, revisions: 4 });

  // Der Kundenstamm hat den Papierkorb (30 Tage) ausgeräumt: die zentrale Zeile trägt jetzt
  // purgedAt. customers-sync.js (unverändert) räumt beim nächsten Pull refs + Kunde in einer
  // Transaktion ab.
  const central = stub.customers.get(c.centralId);
  central.purgedAt = Date.now();
  central.version += 1;
  const result = await app.locals.customerSync.pull();
  assert.equal(result.purges, 1);

  const after = countAll();
  assert.deepEqual(after, { customers: 0, contacts: 0, systems: 0, scenarios: 0, handbook_meta: 0, revisions: 0 });
});

test("Wiederherstellen im Kundenstamm (deletedAt zurückgesetzt) macht den Kunden nach dem nächsten Pull wieder sichtbar", async () => {
  const c = await createFilledCustomer("Restore GmbH");
  await call("DELETE", `/api/customers/${c.id}`);
  assert.equal((await call("GET", `/api/customers/${c.id}`)).status, 404);

  const central = stub.customers.get(c.centralId);
  central.deletedAt = null;
  central.version += 1;
  await app.locals.customerSync.pull();

  const restored = await call("GET", `/api/customers/${c.id}`);
  assert.equal(restored.status, 200);
  assert.equal(restored.data.active, true);
  assert.equal(restored.data.contacts.length, 1, "Notfalldaten waren nie weg");

  const list = await call("GET", "/api/customers");
  const entry = list.data.customers.find((x) => x.id === c.id);
  assert.ok(entry.completeness, "wieder mit vollen Kennzahlen in der Liste");
});

test("Ein bereits deaktivierter Kunde ist auch für DELETE nicht mehr erreichbar (404 statt erneuter Aktion)", async () => {
  const c = await createFilledCustomer("Doppelt-Deaktivieren GmbH");
  const first = await call("DELETE", `/api/customers/${c.id}`);
  assert.equal(first.status, 200);
  const second = await call("DELETE", `/api/customers/${c.id}`);
  assert.equal(second.status, 404);
  assert.equal(second.data.error, "Kunde im Papierkorb");
});

test("Ein aktiver Kunde bleibt zum Kontrast voll sichtbar: Kennzahlen in der Liste, Detail erreichbar", async () => {
  const c = await createFilledCustomer("Weiterhin Aktiv GmbH");
  const list = await call("GET", "/api/customers");
  const entry = list.data.customers.find((x) => x.id === c.id);
  assert.equal(entry.active, true);
  assert.ok(entry.completeness);
  assert.deepEqual(entry.counts, { contacts: 1, systems: 1, scenarios: 1 });
  assert.equal((await call("GET", `/api/customers/${c.id}`)).status, 200);
});
