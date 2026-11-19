// Mit CUSTOMERS_INTERNAL_SECRET gesetzt und einem erreichbaren Kundenstamm-Stub (siehe
// customers-stub.js): Adoption eines Bestandskunden, Anlegen über den Stub, 409-Dublette und das
// Cockpit (GET .../summary) mit dem RICHTIGEN Geheimnis.
//
// Reihenfolge ist wichtig: der Stub muss laufen und CUSTOMERS_URL gesetzt sein, BEVOR server.js
// geladen wird (liest die Umgebung beim require). Der Seed-Kunde ohne central_id wird direkt in
// die DB geschrieben, bevor sync.start() (Adoption + erster Pull) läuft.
require("@emha/stack-core/service-auth-testkit").install("speak", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { makeCustomersStub } = require("./customers-stub");

process.env.SPEAK_LIBRARY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "speak-sync-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("speak", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "status", "tickets");

let stub;
let server;
let base;
let serverModule;

before(async () => {
  stub = makeCustomersStub();
  stub.server.listen(0, "127.0.0.1");
  await new Promise((resolve) => stub.server.once("listening", resolve));
  process.env.CUSTOMERS_URL = `http://127.0.0.1:${stub.server.address().port}`;

  serverModule = require("../server");
  // Ein "alter" Kunde, wie er vor der Anbindung entstanden wäre (kein central_id) — muss durch
  // sync.start() (Adoption über POST .../match) einen central_id bekommen.
  serverModule.db
    .prepare("INSERT INTO customers (id, name, created_at) VALUES (?, ?, ?)")
    .run("seed-1", "Musterbau GmbH", new Date().toISOString());
  await serverModule.sync.start();

  server = serverModule.app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  stub.server.close();
});

async function call(method, p, body, headers) {
  const res = await fetch(base + p, {
    method,
    headers: { "content-type": "application/json", "X-Internal-Auth": "test", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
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

test("Adoption ordnet einen Seed-Kunden ohne central_id über den Stub zu", () => {
  const row = serverModule.db.prepare("SELECT * FROM customers WHERE id = ?").get("seed-1");
  assert.ok(row.central_id, "central_id sollte nach sync.start() gesetzt sein");
  assert.ok(row.number, "number sollte nach der Adoption gesetzt sein");
});

test("POST /api/customers legt über den Stub an und speichert central_id/number lokal", async () => {
  const r = await call("POST", "/api/customers", { name: "Neu-Kunde GmbH" });
  assert.equal(r.status, 201);
  assert.ok(r.data.item.centralId, "Antwort muss die centralId enthalten");
  assert.ok(r.data.item.number, "Antwort muss die Kundennummer enthalten");
  const row = serverModule.db.prepare("SELECT * FROM customers WHERE central_id = ?").get(r.data.item.centralId);
  assert.equal(row.name, "Neu-Kunde GmbH");
  assert.equal(row.active, 1);
});

test("409-Dublette liefert existing", async () => {
  await call("POST", "/api/customers", { name: "Doppelt GmbH" });
  const r = await call("POST", "/api/customers", { name: "Doppelt GmbH" });
  assert.equal(r.status, 409);
  assert.ok(r.data.existing);
  assert.equal(r.data.existing.name, "Doppelt GmbH");
});

test("GET /api/internal/customers/:centralId/summary mit richtigem Secret liefert 200, nie 403", async () => {
  const created = await call("POST", "/api/customers", { name: "Summary GmbH" });
  const res = await fetch(base + `/api/internal/customers/${created.data.item.centralId}/summary`, {
    headers: require("@emha/stack-core/service-auth-testkit").headers("customers", "speak"),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(Array.isArray(data.items) && data.items.length >= 2);
  // Deep-Link-Konvention (Z5): die URL trägt die zentrale ID, nicht speaks eigene lokale ID —
  // beide sind zufällig gleich geformt (uuid), deshalb hier ausdrücklich central_id prüfen.
  assert.ok(data.items[0].url.includes(created.data.item.centralId));
  assert.ok(!data.items[0].url.includes(created.data.item.id));
});

// Review-Nachbesserung (NIEDRIG): die Zähler in der Kundenübersicht schlossen getrashte Ansagen
// bisher nicht aus.
test("GET .../summary schließt getrashte Ansagen aus beiden Zählern aus", async () => {
  const created = await call("POST", "/api/customers", { name: "Papierkorb-Zähl GmbH" });
  const libraryDb = require("../library");
  const item = libraryDb.insertLibraryItem(serverModule.db, { customerId: created.data.item.id, name: "Wird getrasht", text: "…", engine: "piper", voice: "de" });

  const before = await fetch(base + `/api/internal/customers/${created.data.item.centralId}/summary`, { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("customers", "speak") } });
  const beforeData = await before.json();
  const beforeActive = beforeData.items.find((i) => i.label === "Ansagen in der Bibliothek").value;
  const beforeTotal = beforeData.items.find((i) => i.label === "Versionen insgesamt").value;
  assert.ok(beforeActive >= 1 && beforeTotal >= 1);

  libraryDb.trashLibraryItem(serverModule.db, item.id);

  const after = await fetch(base + `/api/internal/customers/${created.data.item.centralId}/summary`, { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("customers", "speak") } });
  const afterData = await after.json();
  assert.equal(afterData.items.find((i) => i.label === "Ansagen in der Bibliothek").value, beforeActive - 1);
  assert.equal(afterData.items.find((i) => i.label === "Versionen insgesamt").value, beforeTotal - 1);
});

test("GET .../summary bei unbekannter central_id -> 404", async () => {
  const res = await fetch(base + "/api/internal/customers/does-not-exist/summary", {
    headers: require("@emha/stack-core/service-auth-testkit").headers("customers", "speak"),
  });
  assert.equal(res.status, 404);
});

// customers/lib/console/modules.js deklariert speak mit capabilities: ["summary", "search"] — ohne
// diese Route bekäme jede Console-Suche ein 404 und speak landete dauerhaft in "degraded"
// (Review 1, Fachlogik-Befund 4).
test("GET /api/internal/search: falsches Secret 404, unter 2 Zeichen leer, Treffer mit ?customer=<centralId>", async () => {
  const created = await call("POST", "/api/customers", { name: "Ansagen GmbH" });
  const libraryDb = require("../library");
  libraryDb.insertLibraryItem(serverModule.db, { customerId: created.data.item.id, name: "Feiertagsansage Weihnachten", text: "…", engine: "piper", voice: "de" });

  const wrong = await fetch(base + "/api/internal/search?q=feiertag", { headers: { "X-Internal-Auth": "falsch" } });
  assert.equal(wrong.status, 404);

  const short = await fetch(base + "/api/internal/search?q=f", { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("customers", "speak") } });
  assert.deepEqual(await short.json(), { results: [] });

  const hit = await fetch(base + "/api/internal/search?q=feiertag", { headers: { ...require("@emha/stack-core/service-auth-testkit").headers("customers", "speak") } });
  assert.equal(hit.status, 200);
  const data = await hit.json();
  assert.ok(data.results.some((r) => r.type === "speak-announcement" && r.label === "Feiertagsansage Weihnachten"));
  const result = data.results.find((r) => r.type === "speak-announcement");
  assert.match(result.url, new RegExp(`\\?customer=${created.data.item.centralId}$`));
  assert.equal(result.customer.id, created.data.item.centralId);
});
