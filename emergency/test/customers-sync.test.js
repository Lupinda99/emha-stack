// Integration mit dem zentralen Kundenstamm (Variante A, siehe docs/superpowers/plans/
// 2026-09-21-kundenstamm-integration-auftrag.md und docs/module/customers.md). Die echte
// customers/server.js ist im Image nicht verfügbar — hier steht ein kleiner HTTP-Stub, der
// GET …/customers?since=, POST …/customers, POST …/customers/match, PUT/DELETE …/customers/:id
// so beantwortet, wie es customers-sync.js erwartet.
require("@emha/stack-core/service-auth-testkit").install("emergency", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.EMERGENCY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "emergency-sync-"));
process.env.INTERNAL_SECRET = "test";
const STUB_SECRET = "kundenstamm-test-secret";
require("@emha/stack-core/service-auth-testkit").on("emergency", "customers", "doku", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status", "tickets");

function createCentralStub() {
  const customers = new Map();
  let version = 0;
  let nextNumber = 1001;
  function bump(c) {
    version++;
    c.version = version;
    return c;
  }
  function findActiveByName(name) {
    const norm = name.trim().toLowerCase();
    return [...customers.values()].find((c) => !c.deletedAt && c.name.trim().toLowerCase() === norm);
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
        const list = [...customers.values()].filter((c) => c.version > since);
        return send(200, { version, customers: list, contacts: [] });
      }
      if (req.method === "POST" && u.pathname === "/api/internal/customers") {
        const name = String(json.name || "").trim();
        if (!name) return send(400, { error: "Name erforderlich" });
        const dup = findActiveByName(name);
        if (dup) return send(409, { error: "Ein Kunde mit diesem Namen existiert bereits", existing: { id: dup.id, name: dup.name } });
        const id = "central-" + (customers.size + 1);
        const c = bump({ id, name, number: `K-${nextNumber++}`, deletedAt: null, mergedInto: null });
        customers.set(id, c);
        return send(201, { customer: c });
      }
      if (req.method === "POST" && u.pathname === "/api/internal/customers/match") {
        const name = String(json.name || "").trim();
        let found = findActiveByName(name);
        let created = false;
        if (!found) {
          const id = "central-" + (customers.size + 1);
          found = bump({ id, name, number: `K-${nextNumber++}`, deletedAt: null, mergedInto: null });
          customers.set(found.id, found);
          created = true;
        }
        return send(200, { customer: found, created });
      }
      const idMatch = /^\/api\/internal\/customers\/([^/]+)$/.exec(u.pathname);
      if (req.method === "PUT" && idMatch) {
        const c = customers.get(decodeURIComponent(idMatch[1]));
        if (!c) return send(404, { error: "Kunde nicht gefunden" });
        if (json.name) c.name = json.name;
        bump(c);
        return send(200, { customer: c });
      }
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
let stubBase;

// Ein lokaler Bestandskunde ohne central_id — angelegt, bevor die Anwendung (und damit sync.start())
// zum ersten Mal läuft, damit die Übernahme (adopt) beim Start ihn erfassen kann.
const { getDb } = require("../lib/db");
const preDb = getDb();
const ADOPT_NAME = "Adoptions GmbH";
preDb.prepare("INSERT INTO customers (name, address, notes, created_at) VALUES (?, '', '', ?)").run(ADOPT_NAME, Date.now());

const { createApp } = require("../server");

let server;
let base;
let app;

// Ein einziger before()-Hook, bewusst nicht zwei: node:test führt mehrere Top-Level-before()-Hooks
// PARALLEL aus, nicht nacheinander — sonst liefe createApp() (und damit sync.start()) los, bevor
// CUSTOMERS_URL überhaupt auf den Stub zeigt, und liefe ins 5s-Timeout ("nicht erreichbar").
before(async () => {
  stub = createCentralStub();
  await new Promise((resolve) => stub.server.listen(0, "127.0.0.1", resolve));
  stubBase = `http://127.0.0.1:${stub.server.address().port}`;
  process.env.CUSTOMERS_URL = stubBase;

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

async function call(method, urlPath, body, extraHeaders = {}) {
  const res = await fetch(base + urlPath, {
    method,
    headers: { ...AUTH_HEADERS, ...(body ? { "content-type": "application/json" } : {}), ...extraHeaders },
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

test("Adoption ordnet einen lokalen Bestandskunden ohne central_id beim Start dem Kundenstamm zu", () => {
  const row = preDb.prepare("SELECT * FROM customers WHERE name = ?").get(ADOPT_NAME);
  assert.ok(row.central_id, "central_id wurde beim adopt() gesetzt");
  assert.ok(row.number, "Nummer wurde übernommen");
  assert.ok(stub.customers.has(row.central_id), "Kundenstamm kennt den übernommenen Kunden");
});

test("GET /api/kinds meldet customersSyncEnabled", async () => {
  const r = await call("GET", "/api/kinds");
  assert.equal(r.data.customersSyncEnabled, true);
});

test("POST /api/customers legt zentral an und speichert central_id/number lokal", async () => {
  const created = await call("POST", "/api/customers", { name: "Sync-Kunde GmbH", notes: "Testnotiz" });
  assert.equal(created.status, 201);
  assert.ok(created.data.centralId);
  assert.match(created.data.number, /^K-\d+$/);

  const row = preDb.prepare("SELECT * FROM customers WHERE id = ?").get(created.data.id);
  assert.equal(row.central_id, created.data.centralId);
  assert.equal(row.number, created.data.number);
  assert.equal(row.notes, "Testnotiz", "App-eigenes Feld wurde lokal ergänzt");
  assert.ok(row.created_at, "created_at wurde von der Anlegen-Route gesetzt (Befund: Bibliothek liefert es nicht)");
  assert.ok(stub.customers.has(created.data.centralId));
});

test("409: Namensdublette im Kundenstamm liefert existing", async () => {
  await call("POST", "/api/customers", { name: "Dublette GmbH" });
  const dup = await call("POST", "/api/customers", { name: "Dublette GmbH" });
  assert.equal(dup.status, 409);
  assert.ok(dup.data.existing);
  assert.equal(dup.data.existing.name, "Dublette GmbH");
});

test("503: nicht erreichbarer Kundenstamm liefert 'Kundenstamm nicht erreichbar'", async () => {
  const savedUrl = process.env.CUSTOMERS_URL;
  process.env.CUSTOMERS_URL = "http://127.0.0.1:1"; // niemand hört hier zu
  const unreachableApp = createApp();
  await unreachableApp.locals.customerSyncReady;
  const unreachableServer = unreachableApp.listen(0);
  await new Promise((resolve) => unreachableServer.once("listening", resolve));
  const unreachableBase = `http://127.0.0.1:${unreachableServer.address().port}`;
  try {
    const res = await fetch(unreachableBase + "/api/customers", {
      method: "POST",
      headers: { ...AUTH_HEADERS, "content-type": "application/json" },
      body: JSON.stringify({ name: "Unerreichbar GmbH" }),
    });
    assert.equal(res.status, 503);
    const data = await res.json();
    assert.equal(data.error, "Kundenstamm nicht erreichbar");
  } finally {
    unreachableApp.locals.customerSync?.stop();
    unreachableServer.close();
    process.env.CUSTOMERS_URL = savedUrl;
  }
});

// Papierkorb-Verhalten (Auftrag 2026-09-21, Nachfolger): active = 0 lässt die Zeilen in der
// Datenbank stehen (Restore aus dem Kundenstamm muss sie wiederfinden), aber die API behandelt sie
// wie nicht vorhanden — Details dazu in test/customers-trash.test.js.
test("Kunde löschen (mit Kundenstamm) ist ein Soft-Delete: Zeilen bleiben in der DB, API zeigt sie nicht mehr", async () => {
  const created = await call("POST", "/api/customers", { name: "Löschbar GmbH" });
  await call("POST", `/api/customers/${created.data.id}/contacts`, { role: "Bereitschaft", name: "Hotline", phone: "0731 1" });
  const del = await call("DELETE", `/api/customers/${created.data.id}`);
  assert.equal(del.status, 200);

  const after = await call("GET", `/api/customers/${created.data.id}`);
  assert.equal(after.status, 404);
  assert.equal(after.data.error, "Kunde im Papierkorb");

  const row = preDb.prepare("SELECT * FROM customers WHERE id = ?").get(created.data.id);
  assert.equal(row.active, 0);
  assert.equal(preDb.prepare("SELECT COUNT(*) AS n FROM contacts WHERE customer_id = ?").get(created.data.id).n, 1, "Notfalldaten bleiben in der DB erhalten");
});

// --- /api/internal/customers/:centralId/summary -------------------------------------------------
test("summary: ohne konfiguriertes CUSTOMERS_INTERNAL_SECRET 404", async () => {
  const savedSecret = (require("@emha/stack-core/service-auth").isReady() ? "1" : undefined);
  require("@emha/stack-core/service-auth-testkit").off("emergency", "customers", "doku", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status", "tickets");
  const noSecretApp = createApp();
  await noSecretApp.locals.customerSyncReady;
  const noSecretServer = noSecretApp.listen(0);
  await new Promise((resolve) => noSecretServer.once("listening", resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${noSecretServer.address().port}/api/internal/customers/irgendwas/summary`, {
      headers: { "X-Internal-Auth": STUB_SECRET },
    });
    assert.equal(res.status, 404);
  } finally {
    noSecretApp.locals.customerSync?.stop();
    noSecretServer.close();
    require("@emha/stack-core/service-auth-testkit").on("emergency", "customers", "doku", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status", "tickets");
  }
});

test("summary: falsches Secret 404 (nie 403, Wunsch 2), unbekannte central_id 404, richtiges Secret 200 mit uuid-Deep-Link", async () => {
  const created = await call("POST", "/api/customers", { name: "Cockpit GmbH" });

  const wrong = await fetch(`${base}/api/internal/customers/${created.data.centralId}/summary`, { headers: { "X-Internal-Auth": "falsch" } });
  assert.equal(wrong.status, 404);

  const unknown = await fetch(`${base}/api/internal/customers/gibt-es-nicht/summary`, { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("customers", "emergency") } });
  assert.equal(unknown.status, 404);

  const ok = await fetch(`${base}/api/internal/customers/${created.data.centralId}/summary`, { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("customers", "emergency") } });
  assert.equal(ok.status, 200);
  const data = await ok.json();
  assert.ok(Array.isArray(data.items) && data.items.length >= 2 && data.items.length <= 4);
  for (const item of data.items) {
    assert.ok(item.label);
    assert.equal(item.kind, "count");
    assert.match(item.url, new RegExp(`^https://emergency\\.localhost/#/kunden\\?customer=${created.data.centralId}$`));
  }
});

// --- /api/internal/attention + /api/internal/search ----------------------------------------------
test("attention: falsches/leeres Secret 404, unvollständiges Handbuch + nie geprüfte Notfallkarte melden sich als info", async () => {
  const created = await call("POST", "/api/customers", { name: "Attention GmbH" });

  const wrong = await fetch(`${base}/api/internal/attention`, { headers: { "X-Internal-Auth": "falsch" } });
  assert.equal(wrong.status, 404);

  const res = await fetch(`${base}/api/internal/attention`, { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("customers", "emergency") } });
  assert.equal(res.status, 200);
  const data = await res.json();
  const mine = data.items.filter((i) => i.customer && i.customer.id === created.data.centralId);
  assert.ok(mine.some((i) => /unvollständig/.test(i.problem)));
  assert.ok(mine.some((i) => /nie geprüft/.test(i.problem)));
  assert.ok(mine.every((i) => i.severity === "info" && i.module === "emergency"));
  // Vertrag 2.3: nie geprüft hat keine Frist (bleibt in der Queue, nicht in „Heute").
  const never = mine.find((i) => /nie geprüft/.test(i.problem));
  assert.equal(never.kind, "pruefung");
  assert.equal(never.dueAt, null);
});

test("search: unter 2 Zeichen leer, Treffer nach Name mit uuid-Deep-Link", async () => {
  await call("POST", "/api/customers", { name: "Suchbar GmbH" });

  const short = await fetch(`${base}/api/internal/search?q=s`, { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("customers", "emergency") } });
  assert.deepEqual((await short.json()).results, []);

  const hit = await fetch(`${base}/api/internal/search?q=suchbar`, { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("customers", "emergency") } });
  const data = await hit.json();
  assert.ok(data.results.some((r) => r.label.includes("Suchbar GmbH") && /\?customer=/.test(r.url)));
});
