const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createDb } = require("../db");
const lib = require("../library");
const store = require("../pronunciation-store");

function freshDb() {
  return createDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "speak-pron-")), "speak.db"));
}

test("createEntry + listGlobal roundtrip", () => {
  const db = freshDb();
  const entry = store.createEntry(db, { word: "emha", replacement: "Emm-Ha", caseSensitive: false });
  assert.equal(entry.word, "emha");
  assert.equal(entry.caseSensitive, false);
  const list = store.listGlobal(db);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, entry.id);
});

test("createEntry lehnt fehlendes Wort/Sprechweise ab", () => {
  const db = freshDb();
  assert.throws(() => store.createEntry(db, { word: "", replacement: "x" }), /Wort fehlt/);
  assert.throws(() => store.createEntry(db, { word: "x", replacement: "" }), /Sprechweise fehlt/);
});

test("createEntry lehnt eckige Klammern im Wort ab (Kollision mit Pausen-Markern)", () => {
  const db = freshDb();
  assert.throws(() => store.createEntry(db, { word: "[pause", replacement: "x" }), /eckigen Klammern/);
});

test("Duplikat im selben Geltungsbereich (global) wird abgelehnt, case-insensitiv", () => {
  const db = freshDb();
  store.createEntry(db, { word: "GmbH", replacement: "G m b H" });
  assert.throws(() => store.createEntry(db, { word: "gmbh", replacement: "irgendwas" }), /DUPLICATE|bereits hinterlegt/);
});

test("dasselbe Wort ist global UND je Kunde separat erlaubt", () => {
  const db = freshDb();
  const cust = lib.createCustomer(db, "Kunde A");
  store.createEntry(db, { word: "Support", replacement: "Ssapport" });
  const custEntry = store.createEntry(db, { customerId: cust.id, word: "Support", replacement: "Andere Aussprache" });
  assert.equal(store.listGlobal(db).length, 1);
  assert.equal(store.listForCustomer(db, cust.id).length, 1);
  assert.equal(custEntry.customer_id, cust.id);
});

test("createEntry mit unbekannter customerId schlägt fehl", () => {
  const db = freshDb();
  assert.throws(() => store.createEntry(db, { customerId: "does-not-exist", word: "a", replacement: "b" }), /Kunde nicht gefunden/);
});

test("effectiveEntries: Kunden-Eintrag überschreibt den globalen mit demselben Wort", () => {
  const db = freshDb();
  const cust = lib.createCustomer(db, "Kunde B");
  store.createEntry(db, { word: "emha", replacement: "Emm-Ha global" });
  store.createEntry(db, { customerId: cust.id, word: "EMHA", replacement: "Emm-Ha Kunde" });
  store.createEntry(db, { word: "GmbH", replacement: "G m b H" });

  const effective = store.effectiveEntries(db, { customerId: cust.id });
  assert.equal(effective.length, 2); // "emha" (Kunde) + "GmbH" (global), nicht dreifach
  const emha = effective.find((e) => e.word.toLowerCase() === "emha");
  assert.equal(emha.replacement, "Emm-Ha Kunde");
  assert.ok(effective.some((e) => e.word === "GmbH"));
});

test("effectiveEntries ohne customerId liefert nur die globalen Einträge", () => {
  const db = freshDb();
  const cust = lib.createCustomer(db, "Kunde C");
  store.createEntry(db, { word: "a", replacement: "A" });
  store.createEntry(db, { customerId: cust.id, word: "b", replacement: "B" });
  const effective = store.effectiveEntries(db, {});
  assert.deepEqual(effective.map((e) => e.word), ["a"]);
});

test("deleteEntry entfernt den Eintrag, ein zweites Löschen liefert false", () => {
  const db = freshDb();
  const entry = store.createEntry(db, { word: "a", replacement: "A" });
  assert.ok(store.deleteEntry(db, entry.id));
  assert.equal(store.deleteEntry(db, entry.id), false);
  assert.equal(store.listGlobal(db).length, 0);
});
