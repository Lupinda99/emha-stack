// Papierkorb (Auftrag 2026-09-21) auf Routen-Ebene: Direktaufruf eines Datensatzes eines Kunden im
// Papierkorb (active = 0) per ID -> 404 "Kunde im Papierkorb" statt der generischen 404 oder gar
// der echten Datei. Ohne CUSTOMERS_INTERNAL_SECRET bleibt der Kundenstamm-Abgleich aus (siehe
// customers-sync-disabled.test.js) — Anlegen von Kunden bleibt rein lokal, `active` wird hier
// direkt in der DB umgeschaltet (das ist genau der Zustand, den ein zentrales `deletedAt`/
// Wiederherstellen über den Pull am Ende auch erzeugt — die Sichtbarkeitsregeln selbst hängen
// nicht davon ab, WIE active auf 0/1 gesetzt wurde).
//
// speak hat keine Hintergrundjobs, die Kundendaten anfassen (nur der unabhängige TMP-Sweep für
// Downloads), und keine öffentliche, unauthentifizierte Seite — die dafür im Auftrag vorgesehenen
// Testfälle entfallen für diese App; siehe Abgabe-Notiz.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.SPEAK_LIBRARY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "speak-trash-http-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").off("speak", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "status", "tickets");
delete process.env.CUSTOMERS_URL;

const { app, db } = require("../server");
const libraryDb = require("../library");

let server;
let base;
let customerId;
let item;

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  const created = await call("POST", "/api/customers", { name: "HTTP Papierkorb GmbH" });
  customerId = created.data.item.id;
  // Ansage direkt in der DB anlegen (kein Netzwerk-/ffmpeg-Aufruf über /api/library nötig).
  item = libraryDb.insertLibraryItem(db, {
    customerId,
    name: "Begrüßung",
    text: "Willkommen.",
    engine: "piper",
    voice: "de_DE-thorsten-high",
    bitDepth: "16",
    speed: 1,
    volume: 1,
    preset: "generic",
    tags: [],
  });
});
after(() => server.close());

async function call(method, p, body) {
  const res = await fetch(base + p, {
    method,
    headers: { "content-type": "application/json", "X-Internal-Auth": "test" },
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

function setActive(active) {
  db.prepare("UPDATE customers SET active = ? WHERE id = ?").run(active, customerId);
}

test("vorher: Ansage steht in der Bibliothek", async () => {
  const list = await call("GET", "/api/library");
  assert.ok(list.data.items.find((i) => i.id === item.id));
});

test("Kunde in den Papierkorb legen: Bibliotheksliste blendet seine Ansage aus", async () => {
  setActive(0);
  const list = await call("GET", "/api/library");
  assert.ok(!list.data.items.find((i) => i.id === item.id));
});

test("GET /api/customers blendet den Papierkorb-Kunden standardmäßig aus, includeInactive zeigt ihn", async () => {
  const list = await call("GET", "/api/customers");
  assert.ok(!list.data.items.find((c) => c.id === customerId));
  const all = await call("GET", "/api/customers?includeInactive=1");
  const found = all.data.items.find((c) => c.id === customerId);
  assert.ok(found, "im Papierkorb muss der Kunde mit includeInactive weiterhin auffindbar sein");
  assert.equal(found.active, 0);
});

test("GET /api/library/:id/download -> 404 Kunde im Papierkorb", async () => {
  const r = await call("GET", `/api/library/${item.id}/download`);
  assert.equal(r.status, 404);
  assert.equal(r.data.error, "Kunde im Papierkorb");
});

test("GET /api/library/:id/versions -> 404 Kunde im Papierkorb", async () => {
  const r = await call("GET", `/api/library/${item.id}/versions`);
  assert.equal(r.status, 404);
  assert.equal(r.data.error, "Kunde im Papierkorb");
});

test("DELETE /api/library/:id -> 404 Kunde im Papierkorb, Zeile bleibt erhalten", async () => {
  const r = await call("DELETE", `/api/library/${item.id}`);
  assert.equal(r.status, 404);
  assert.equal(r.data.error, "Kunde im Papierkorb");
  assert.ok(libraryDb.getLibraryItem(db, item.id), "darf durch den blockierten Aufruf nicht gelöscht worden sein");
});

test("GET /api/customers/:id/zip -> 404 Kunde im Papierkorb", async () => {
  const r = await call("GET", `/api/customers/${customerId}/zip`);
  assert.equal(r.status, 404);
  assert.equal(r.data.error, "Kunde im Papierkorb");
});

test("POST /api/library mit customerId eines Papierkorb-Kunden -> 400, kein Synthese-Aufruf", async () => {
  const r = await call("POST", "/api/library", {
    name: "Neue Ansage",
    text: "Text",
    engine: "piper",
    voice: "de_DE-thorsten-high",
    customerId,
  });
  assert.equal(r.status, 400);
  assert.equal(r.data.error, "Kunde nicht gefunden");
});

test("Restore (active = 1): Ansage und Kunde wieder sichtbar, Direktaufruf kommt wieder durch", async () => {
  setActive(1);

  const list = await call("GET", "/api/library");
  assert.ok(list.data.items.find((i) => i.id === item.id));

  const customersList = await call("GET", "/api/customers");
  assert.ok(customersList.data.items.find((c) => c.id === customerId));

  // Kommt jetzt an der Papierkorb-Prüfung vorbei — 404 "Datei fehlt" statt "Kunde im Papierkorb"
  // beweist das (es wurde nie eine echte .wav-Datei geschrieben).
  const dl = await call("GET", `/api/library/${item.id}/download`);
  assert.equal(dl.status, 404);
  assert.equal(dl.data.error, "Datei fehlt");

  const versions = await call("GET", `/api/library/${item.id}/versions`);
  assert.equal(versions.status, 200);

  const zip = await call("GET", `/api/customers/${customerId}/zip`);
  assert.equal(zip.status, 200);
});
