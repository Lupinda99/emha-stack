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

// --- Papierkorb für einzelne Einträge (A7-Audit: server.js:878-885 löschte bisher hart) ---
// Getrennt von den Tests oben, die den KUNDEN-Papierkorb (customers.active) prüfen — hier geht es
// um deleted_at auf der library-Zeile selbst.

test("trashLibraryItem setzt deleted_at, die Zeile bleibt in der DB (kein hartes Löschen)", () => {
  const db = freshDb();
  const item = lib.insertLibraryItem(db, baseEntry());
  assert.equal(lib.trashLibraryItem(db, item.id), true);
  const row = lib.getLibraryItem(db, item.id);
  assert.ok(row, "Zeile existiert weiterhin");
  assert.ok(row.deleted_at, "deleted_at ist gesetzt");
  // Nochmal trashen (schon getrasht) ändert nichts und meldet false.
  assert.equal(lib.trashLibraryItem(db, item.id), false);
});

test("ein getrashter Eintrag verschwindet aus listLibrary/distinctTags/listBySetId, visibleLibraryItem meldet reason 'item'", () => {
  const db = freshDb();
  const item = lib.insertLibraryItem(db, baseEntry({ tags: ["nur-dieser"] }));
  assert.equal(lib.listLibrary(db, {}).length, 1);
  lib.trashLibraryItem(db, item.id);
  assert.equal(lib.listLibrary(db, {}).length, 0);
  assert.deepEqual(lib.distinctTags(db), []);

  const result = lib.visibleLibraryItem(db, item.id);
  assert.equal(result.item, null);
  assert.equal(result.trashed, true);
  assert.equal(result.reason, "item");
});

test("listTrash zeigt nur getrashte Einträge, deleteLibraryItem (hartes Löschen) taucht dort nie auf", () => {
  const db = freshDb();
  const kept = lib.insertLibraryItem(db, baseEntry({ name: "Bleibt" }));
  const trashed = lib.insertLibraryItem(db, baseEntry({ name: "Getrasht" }));
  lib.trashLibraryItem(db, trashed.id);
  const trash = lib.listTrash(db);
  assert.equal(trash.length, 1);
  assert.equal(trash[0].id, trashed.id);
  assert.ok(!trash.some((r) => r.id === kept.id));
});

test("getTrashedItem liefert nur getrashte Einträge, restoreLibraryItem macht sie wieder normal sichtbar", () => {
  const db = freshDb();
  const item = lib.insertLibraryItem(db, baseEntry());
  assert.equal(lib.getTrashedItem(db, item.id), null, "noch nicht getrasht");
  lib.trashLibraryItem(db, item.id);
  assert.ok(lib.getTrashedItem(db, item.id));

  assert.equal(lib.restoreLibraryItem(db, item.id), true);
  assert.equal(lib.getTrashedItem(db, item.id), null, "nach dem Wiederherstellen nicht mehr im Papierkorb");
  assert.equal(lib.listLibrary(db, {}).length, 1);
  // Ein zweites Wiederherstellen desselben (nicht mehr getrashten) Eintrags ändert nichts.
  assert.equal(lib.restoreLibraryItem(db, item.id), false);
});

test("purgeLibraryItem löscht nur einen TATSÄCHLICH getrashten Eintrag endgültig", () => {
  const db = freshDb();
  const notTrashed = lib.insertLibraryItem(db, baseEntry());
  assert.equal(lib.purgeLibraryItem(db, notTrashed.id), false, "ein nicht getrashter Eintrag wird nicht gepurged");
  assert.ok(lib.getLibraryItem(db, notTrashed.id), "…und bleibt bestehen");

  const trashed = lib.insertLibraryItem(db, baseEntry());
  lib.trashLibraryItem(db, trashed.id);
  assert.equal(lib.purgeLibraryItem(db, trashed.id), true);
  assert.equal(lib.getLibraryItem(db, trashed.id), undefined);
});

test("Trashen der neuesten Version macht die Version davor wieder zum Head (umkehrbar, anders als deleteLibraryItem)", () => {
  const db = freshDb();
  const v1 = lib.insertLibraryItem(db, baseEntry({ name: "Ansage" }));
  const v2 = lib.insertLibraryItem(db, baseEntry({ name: "Ansage", parentId: v1.id }));
  lib.trashLibraryItem(db, v2.id);
  const heads = lib.listLibrary(db, {});
  assert.equal(heads.length, 1);
  assert.equal(heads[0].id, v1.id);

  // Und umkehrbar: restore macht v2 wieder zum Head.
  lib.restoreLibraryItem(db, v2.id);
  const headsAfterRestore = lib.listLibrary(db, {});
  assert.equal(headsAfterRestore.length, 1);
  assert.equal(headsAfterRestore[0].id, v2.id);
});

test("purgeExpiredLibraryItems entfernt nur Einträge, deren Papierkorb-Frist abgelaufen ist, und meldet ihre IDs", () => {
  const db = freshDb();
  const fresh = lib.insertLibraryItem(db, baseEntry({ name: "Frisch getrasht" }));
  const old = lib.insertLibraryItem(db, baseEntry({ name: "Alt getrasht" }));
  lib.trashLibraryItem(db, fresh.id);
  lib.trashLibraryItem(db, old.id);
  // "alt" künstlich auf vor 31 Tagen zurückdatieren.
  const longAgo = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare("UPDATE library SET deleted_at = ? WHERE id = ?").run(longAgo, old.id);

  const purgedIds = lib.purgeExpiredLibraryItems(db);
  assert.deepEqual(purgedIds, [old.id]);
  assert.equal(lib.getLibraryItem(db, old.id), undefined, "abgelaufener Eintrag ist wirklich weg");
  assert.ok(lib.getTrashedItem(db, fresh.id), "frisch getrashter Eintrag bleibt im Papierkorb stehen");
});

// Review-Nachbesserung (NIEDRIG): itemCount (Kundenübersicht/Kundenstamm) zählte getrashte
// Ansagen bisher mit, obwohl sie in der Bibliothek selbst schon verschwunden waren.
test("listCustomers.itemCount schließt getrashte Ansagen aus, zeigt aber die Version davor wieder als Kopf", () => {
  const db = freshDb();
  const cust = lib.createCustomer(db, "Zähl GmbH");
  const v1 = lib.insertLibraryItem(db, baseEntry({ customerId: cust.id, name: "Ansage" }));
  lib.insertLibraryItem(db, baseEntry({ customerId: cust.id, name: "Andere Ansage" }));
  const v2 = lib.insertLibraryItem(db, baseEntry({ customerId: cust.id, name: "Ansage", parentId: v1.id }));
  assert.equal(lib.listCustomers(db).find((c) => c.id === cust.id).itemCount, 2, "zwei Köpfe: v2 und die andere Ansage");

  lib.trashLibraryItem(db, v2.id);
  assert.equal(
    lib.listCustomers(db).find((c) => c.id === cust.id).itemCount,
    2,
    "v1 wird als neuer Kopf gezählt, sobald v2 getrasht ist — Gesamtzahl bleibt 2, nicht 3 und nicht 1"
  );

  lib.trashLibraryItem(db, v1.id);
  assert.equal(lib.listCustomers(db).find((c) => c.id === cust.id).itemCount, 1, "nur noch 'Andere Ansage' zählt");
});
