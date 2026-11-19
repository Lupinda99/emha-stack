// A7-Audit (server.js:878-885 — "Bibliothekseintrag wird hart gelöscht, ohne Papierkorb und ohne
// Protokoll"): DELETE /api/library/:id legt einen Eintrag jetzt für 30 Tage in einen Papierkorb
// statt Zeile und WAV-Datei sofort und ohne Rückweg zu entfernen. Diese Datei prüft die neuen
// Routen auf HTTP-Ebene, mit einer echten WAV-Datei auf der Platte (damit die Datei-Löschung bei
// purge tatsächlich geprüft wird) — anders als customer-trash-http.test.js, die keine Datei
// braucht.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const LIBRARY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "speak-item-trash-http-"));
process.env.SPEAK_LIBRARY_DIR = LIBRARY_DIR;
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").off("speak", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "status", "tickets");
delete process.env.CUSTOMERS_URL;

const { app, db } = require("../server");
const libraryDb = require("../library");

let server;
let base;
let item;

function wavPath(id) {
  return path.join(LIBRARY_DIR, `${id}.wav`);
}

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  item = libraryDb.insertLibraryItem(db, {
    name: "Willkommensansage",
    text: "Willkommen bei Beispiel GmbH.",
    engine: "piper",
    voice: "de_DE-thorsten-high",
    bitDepth: "16",
    speed: 1,
    volume: 1,
    preset: "generic",
    tags: [],
  });
  fs.writeFileSync(wavPath(item.id), "fake-wav-content");
});
after(() => server.close());

async function call(method, p) {
  const res = await fetch(base + p, { method, headers: { "X-Internal-Auth": "test" } });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

test("DELETE /api/library/:id legt in den Papierkorb: Zeile UND WAV-Datei bleiben erhalten", async () => {
  const before = await call("GET", "/api/library");
  assert.ok(before.data.items.some((i) => i.id === item.id));

  const del = await call("DELETE", `/api/library/${item.id}`);
  assert.equal(del.status, 204);

  assert.ok(fs.existsSync(wavPath(item.id)), "WAV-Datei muss beim Trashen erhalten bleiben");
  const row = libraryDb.getLibraryItem(db, item.id);
  assert.ok(row.deleted_at, "die Zeile bleibt bestehen, nur deleted_at wird gesetzt");

  const after = await call("GET", "/api/library");
  assert.ok(!after.data.items.some((i) => i.id === item.id), "verschwindet aus der normalen Liste");
});

test("GET /api/library/trash zeigt den getrashten Eintrag", async () => {
  const trash = await call("GET", "/api/library/trash");
  assert.equal(trash.status, 200);
  assert.ok(trash.data.items.some((i) => i.id === item.id));
});

test("Ein getrashter Eintrag ist über die normalen Routen nicht mehr erreichbar (404, eigene Meldung)", async () => {
  const dl = await call("GET", `/api/library/${item.id}/download`);
  assert.equal(dl.status, 404);
  assert.equal(dl.data.error, libraryDb.ITEM_TRASHED_MESSAGE);

  const del2 = await call("DELETE", `/api/library/${item.id}`);
  assert.equal(del2.status, 404);
  assert.equal(del2.data.error, libraryDb.ITEM_TRASHED_MESSAGE);
});

test("POST /api/library/:id/restore holt den Eintrag zurück", async () => {
  const restore = await call("POST", `/api/library/${item.id}/restore`);
  assert.equal(restore.status, 200);
  assert.equal(restore.data.item.id, item.id);

  const row = libraryDb.getLibraryItem(db, item.id);
  assert.equal(row.deleted_at, null);

  const list = await call("GET", "/api/library");
  assert.ok(list.data.items.some((i) => i.id === item.id), "steht wieder in der normalen Liste");

  const trash = await call("GET", "/api/library/trash");
  assert.ok(!trash.data.items.some((i) => i.id === item.id), "steht nicht mehr im Papierkorb");
});

test("POST /api/library/:id/restore auf einen NICHT getrashten Eintrag -> 404", async () => {
  const r = await call("POST", `/api/library/${item.id}/restore`);
  assert.equal(r.status, 404);
});

test("DELETE /api/library/:id/purge löscht endgültig — Zeile UND WAV-Datei", async () => {
  await call("DELETE", `/api/library/${item.id}`); // erst in den Papierkorb
  assert.ok(fs.existsSync(wavPath(item.id)));

  const purge = await call("DELETE", `/api/library/${item.id}/purge`);
  assert.equal(purge.status, 204);

  assert.equal(libraryDb.getLibraryItem(db, item.id), undefined, "Zeile ist wirklich weg");
  assert.equal(fs.existsSync(wavPath(item.id)), false, "WAV-Datei ist wirklich weg");

  const trash = await call("GET", "/api/library/trash");
  assert.ok(!trash.data.items.some((i) => i.id === item.id));
});

test("DELETE /api/library/:id/purge auf einen nicht getrashten oder unbekannten Eintrag -> 404, nichts wird gelöscht", async () => {
  const other = libraryDb.insertLibraryItem(db, {
    name: "Nicht getrasht",
    text: "Text.",
    engine: "piper",
    voice: "de_DE-thorsten-high",
    bitDepth: "16",
    speed: 1,
    volume: 1,
    preset: "generic",
    tags: [],
  });
  fs.writeFileSync(wavPath(other.id), "fake");
  const r = await call("DELETE", `/api/library/${other.id}/purge`);
  assert.equal(r.status, 404);
  assert.ok(fs.existsSync(wavPath(other.id)), "Datei eines nicht getrashten Eintrags darf nicht verschwinden");
  assert.ok(libraryDb.getLibraryItem(db, other.id), "Zeile eines nicht getrashten Eintrags darf nicht verschwinden");

  const missing = await call("DELETE", "/api/library/does-not-exist/purge");
  assert.equal(missing.status, 404);
});
