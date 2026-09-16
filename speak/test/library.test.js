const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createDb } = require("../db");
const lib = require("../library");

function freshDb() {
  return createDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "speak-lib-")), "speak.db"));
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

test("createCustomer + listCustomers roundtrip, itemCount starts at 0", () => {
  const db = freshDb();
  const c = lib.createCustomer(db, "Beispiel GmbH");
  const list = lib.listCustomers(db);
  assert.equal(list.length, 1);
  assert.equal(list[0].name, "Beispiel GmbH");
  assert.equal(list[0].itemCount, 0);
  assert.equal(c.name, "Beispiel GmbH");
});

test("createCustomer rejects empty name and duplicates", () => {
  const db = freshDb();
  assert.throws(() => lib.createCustomer(db, "  "), /BAD_INPUT|Name fehlt/);
  lib.createCustomer(db, "Firma A");
  assert.throws(() => lib.createCustomer(db, "Firma A"), /DUPLICATE|existiert/);
});

test("insertLibraryItem + listLibrary roundtrip with tags", () => {
  const db = freshDb();
  const item = lib.insertLibraryItem(db, baseEntry({ tags: ["support", "test"] }));
  const list = lib.listLibrary(db, {});
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].tags, ["support", "test"]);
  assert.equal(list[0].versionCount, 1);
  assert.equal(item.version, 1);
});

test("listLibrary filters by customerId, tag and free-text search", () => {
  const db = freshDb();
  const cust = lib.createCustomer(db, "Kunde A");
  lib.insertLibraryItem(db, baseEntry({ name: "Warteschleife", customerId: cust.id, tags: ["hold"] }));
  lib.insertLibraryItem(db, baseEntry({ name: "Feiertag Ostern", tags: ["holiday"] }));

  assert.equal(lib.listLibrary(db, { customerId: cust.id }).length, 1);
  assert.equal(lib.listLibrary(db, { tag: "holiday" }).length, 1);
  assert.equal(lib.listLibrary(db, { q: "warteschleife" }).length, 1);
  assert.equal(lib.listLibrary(db, { q: "beispiel gmbh" }).length, 2); // aus dem text beider Einträge
  assert.equal(lib.listLibrary(db, { customerId: "none" }).length, 1); // "Feiertag Ostern" hat keinen Kunden
});

test("customer itemCount reflects only head items, not old versions", () => {
  const db = freshDb();
  const cust = lib.createCustomer(db, "Kunde B");
  const v1 = lib.insertLibraryItem(db, baseEntry({ customerId: cust.id }));
  lib.insertLibraryItem(db, baseEntry({ customerId: cust.id, parentId: v1.id, text: "Neuer Text" }));
  assert.equal(lib.listCustomers(db).find((c) => c.id === cust.id).itemCount, 1);
});

test("new version replaces old as head, old still fetchable via listVersions", () => {
  const db = freshDb();
  const v1 = lib.insertLibraryItem(db, baseEntry({ name: "Ansage" }));
  const v2 = lib.insertLibraryItem(db, baseEntry({ name: "Ansage", text: "Neuer Text", parentId: v1.id }));
  assert.equal(v2.version, 2);

  const heads = lib.listLibrary(db, {});
  assert.equal(heads.length, 1);
  assert.equal(heads[0].id, v2.id);
  assert.equal(heads[0].versionCount, 2);

  const versions = lib.listVersions(db, v2.id);
  assert.equal(versions.length, 2);
  assert.equal(versions[0].id, v1.id);
  assert.equal(versions[1].id, v2.id);
});

test("deleting the latest version reveals the previous one as head again", () => {
  const db = freshDb();
  const v1 = lib.insertLibraryItem(db, baseEntry({ name: "Ansage" }));
  const v2 = lib.insertLibraryItem(db, baseEntry({ name: "Ansage", parentId: v1.id }));
  lib.deleteLibraryItem(db, v2.id);
  const heads = lib.listLibrary(db, {});
  assert.equal(heads.length, 1);
  assert.equal(heads[0].id, v1.id);
});

test("insertLibraryItem with unknown parentId throws NOT_FOUND", () => {
  const db = freshDb();
  assert.throws(() => lib.insertLibraryItem(db, baseEntry({ parentId: "does-not-exist" })), /nicht gefunden/);
});

test("deleteCustomer unassigns items instead of deleting them", () => {
  const db = freshDb();
  const cust = lib.createCustomer(db, "Kunde C");
  const item = lib.insertLibraryItem(db, baseEntry({ customerId: cust.id }));
  assert.ok(lib.deleteCustomer(db, cust.id));
  const reloaded = lib.getLibraryItem(db, item.id);
  assert.equal(reloaded.customer_id, null);
});

test("distinctTags flattens and sorts unique tags across all items", () => {
  const db = freshDb();
  lib.insertLibraryItem(db, baseEntry({ tags: ["b", "a"] }));
  lib.insertLibraryItem(db, baseEntry({ tags: ["a", "c"] }));
  assert.deepEqual(lib.distinctTags(db), ["a", "b", "c"]);
});
