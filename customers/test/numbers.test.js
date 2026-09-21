const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.CUSTOMERS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "customers-num-"));
process.env.INTERNAL_SECRET = "test";

const { getDb, newId, nextVersion } = require("../lib/db");
const { normalizeName } = require("../lib/normalize");
const { nextNumber, numberPrefix, setNumberPrefix, validatePrefix, DEFAULT_PREFIX, START } = require("../lib/numbers");

const db = getDb();

function add(name, number) {
  const now = Date.now();
  db.prepare(
    `INSERT INTO customers (id, number, name, name_norm, status, country, tags_json, custom_json, created_at, updated_at, version)
     VALUES (?, ?, ?, ?, 'aktiv', 'DE', '[]', '{}', ?, ?, ?)`
  ).run(newId(), number, name, normalizeName(name), now, now, nextVersion(db));
}

test("Vorgabe-Präfix ist K-, erste Nummer K-1001", () => {
  assert.equal(numberPrefix(db), DEFAULT_PREFIX);
  assert.equal(START, 1001);
  const first = nextNumber(db);
  assert.equal(first, "K-1001");
  add("Erster Kunde", first);
});

test("Nummern laufen fortlaufend weiter", () => {
  const a = nextNumber(db);
  add("Zweiter Kunde", a);
  const b = nextNumber(db);
  add("Dritter Kunde", b);
  assert.equal(a, "K-1002");
  assert.equal(b, "K-1003");
});

test("Gelöschte Nummern werden nicht wiederverwendet", () => {
  db.prepare("DELETE FROM customers WHERE number = 'K-1003'").run();
  const next = nextNumber(db);
  assert.equal(next, "K-1004");
  add("Vierter Kunde", next);
});

test("Präfix aus den Einstellungen wirkt auf neue Nummern, alte bleiben", () => {
  assert.equal(setNumberPrefix(db, "KD").value, "KD");
  assert.equal(numberPrefix(db), "KD");
  const next = nextNumber(db);
  assert.equal(next, "KD1005");
  add("Fünfter Kunde", next);
  assert.equal(db.prepare("SELECT number FROM customers WHERE name = 'Erster Kunde'").get().number, "K-1001");
});

test("Eine belegte Nummer wird übersprungen", () => {
  setNumberPrefix(db, "K-");
  add("Import mit eigener Nummer", "K-1006");
  const next = nextNumber(db);
  assert.equal(next, "K-1007");
});

test("Präfix wird geprüft", () => {
  assert.equal(validatePrefix("").value, "");
  assert.equal(validatePrefix("K-").value, "K-");
  assert.match(validatePrefix("viel zu langes praefix").error, /höchstens 8 Zeichen/);
  assert.match(validatePrefix("K;").error, /Buchstaben/);
});
