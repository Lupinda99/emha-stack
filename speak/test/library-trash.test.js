// Papierkorb (Auftrag 2026-09-21): Datensätze eines Kunden mit active = 0 gelten in Listen,
// Kennzahlen und Auswahlfeldern als nicht vorhanden — zentraler Filter in library.js
// (VISIBLE_CUSTOMER_SQL/isCustomerActive/visibleLibraryItem) statt verstreuter Bedingungen.
// Diese Datei prüft die Filterung direkt auf dem library.js-Modul (kein HTTP-Server nötig, siehe
// test/customer-trash-http.test.js für die Routen-Ebene).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createDb } = require("../db");
const lib = require("../library");

function freshDb() {
  return createDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "speak-trash-")), "speak.db"));
}

function baseEntry(overrides = {}) {
  return {
    name: "Begrüßung",
    text: "Willkommen bei Beispiel GmbH.",
    engine: "azure",
    voice: "de-DE-ConradNeural",
    bitDepth: "16",
    speed: 1,
    volume: 1,
    preset: "generic",
    tags: [],
    ...overrides,
  };
}

function setActive(db, customerId, active) {
  db.prepare("UPDATE customers SET active = ? WHERE id = ?").run(active, customerId);
}

test("inaktiver Kunde verschwindet aus Liste, Tag-Auswahl und Kundenliste (Kennzahlen)", () => {
  const db = freshDb();
  const trashed = lib.createCustomer(db, "Papierkorb GmbH");
  const kept = lib.createCustomer(db, "Bleibt GmbH");
  lib.insertLibraryItem(db, baseEntry({ name: "Trashed Ansage", customerId: trashed.id, tags: ["nur-trashed"] }));
  lib.insertLibraryItem(db, baseEntry({ name: "Bleibt Ansage", customerId: kept.id, tags: ["bleibt"] }));

  // Vorher: beide sichtbar.
  assert.equal(lib.listLibrary(db, {}).length, 2);
  assert.deepEqual(lib.distinctTags(db), ["bleibt", "nur-trashed"]);
  assert.equal(lib.listCustomers(db).length, 2);

  setActive(db, trashed.id, 0);

  // Liste: die Ansage des inaktiven Kunden ist weg, die des anderen Kunden bleibt.
  const visible = lib.listLibrary(db, {});
  assert.equal(visible.length, 1);
  assert.equal(visible[0].name, "Bleibt Ansage");

  // Auswahlfeld (Tags): ein Tag, das nur auf der ausgeblendeten Ansage steht, taucht nicht mehr auf.
  assert.deepEqual(lib.distinctTags(db), ["bleibt"]);

  // Kennzahlen/Liste der Kunden: der Papierkorb-Kunde fehlt standardmäßig …
  const customersDefault = lib.listCustomers(db);
  assert.equal(customersDefault.length, 1);
  assert.equal(customersDefault[0].name, "Bleibt GmbH");
  // … taucht aber mit includeInactive weiterhin auf (für den "Inaktive anzeigen"-Bereich).
  const customersAll = lib.listCustomers(db, { includeInactive: true });
  assert.equal(customersAll.length, 2);
  assert.ok(customersAll.find((c) => c.id === trashed.id && c.active === 0));
});

test("explizite Filterung nach der ID eines inaktiven Kunden liefert trotzdem nichts", () => {
  const db = freshDb();
  const trashed = lib.createCustomer(db, "Gefiltert GmbH");
  lib.insertLibraryItem(db, baseEntry({ customerId: trashed.id }));
  setActive(db, trashed.id, 0);
  assert.equal(lib.listLibrary(db, { customerId: trashed.id }).length, 0);
});

test("visibleLibraryItem meldet trashed=true für einen Datensatz eines Kunden im Papierkorb", () => {
  const db = freshDb();
  const trashed = lib.createCustomer(db, "Direktaufruf GmbH");
  const item = lib.insertLibraryItem(db, baseEntry({ customerId: trashed.id }));
  setActive(db, trashed.id, 0);

  const result = lib.visibleLibraryItem(db, item.id);
  assert.equal(result.item, null);
  assert.equal(result.trashed, true);

  // Unbekannte ID: nicht gefunden, aber nicht "trashed" (andere Fehlermeldung nötig).
  const missing = lib.visibleLibraryItem(db, "does-not-exist");
  assert.equal(missing.item, null);
  assert.equal(missing.trashed, false);
});

test("isCustomerActive: Datensätze ohne Kunden sind nie betroffen, ein unbekannter Kunde gilt als inaktiv", () => {
  const db = freshDb();
  assert.equal(lib.isCustomerActive(db, null), true);
  assert.equal(lib.isCustomerActive(db, undefined), true);
  assert.equal(lib.isCustomerActive(db, "does-not-exist"), false);
});

test("Restore (active = 1) macht Kunde und Ansagen überall wieder sichtbar", () => {
  const db = freshDb();
  const cust = lib.createCustomer(db, "Wiederhergestellt GmbH");
  const item = lib.insertLibraryItem(db, baseEntry({ customerId: cust.id, tags: ["wichtig"] }));
  setActive(db, cust.id, 0);
  assert.equal(lib.listLibrary(db, {}).length, 0);
  assert.equal(lib.listCustomers(db).length, 0);
  assert.equal(lib.visibleLibraryItem(db, item.id).trashed, true);

  setActive(db, cust.id, 1);

  const list = lib.listLibrary(db, {});
  assert.equal(list.length, 1);
  assert.equal(list[0].id, item.id);
  assert.deepEqual(lib.distinctTags(db), ["wichtig"]);
  assert.equal(lib.listCustomers(db).length, 1);
  const restored = lib.visibleLibraryItem(db, item.id);
  assert.equal(restored.trashed, false);
  assert.equal(restored.item.id, item.id);
});
