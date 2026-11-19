// migrate.js (Architektur-Review M3): SQLite-Teil mit node:sqlite in-memory — läuft im nackten
// node:24-alpine der CI. better-sqlite3 hat dieselbe exec/prepare-Schnittstelle und wird über die
// App-Tests (customers, tickets …) mitgeprüft. Der Postgres-Teil steht in migrate-pg.test.js.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { migrateSqlite, listMigrations, validateMigrations, checksumOf, TABLE, quiet } = require("../migrate");

function tmpDir(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mig-"));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}
const tables = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((r) => r.name);
const run = (db, dir, opts = {}) => migrateSqlite(db, { dir, log: quiet, ...opts });

test("leere DB: SQL- und JS-Migrationen in Namensreihenfolge, je einmal", () => {
  const dir = tmpDir({
    "202611200900_zweite.js": "module.exports = { up(db) { db.exec(\"INSERT INTO a (v) VALUES ('js')\"); } };",
    "202611190800_erste.sql": "CREATE TABLE a (v TEXT);",
    "README.md": "kein SQL",
  });
  const db = new DatabaseSync(":memory:");
  assert.deepEqual(run(db, dir), ["202611190800_erste.sql", "202611200900_zweite.js"]);
  assert.deepEqual(db.prepare("SELECT v FROM a").all().map((r) => r.v), ["js"]);
  assert.deepEqual(run(db, dir), [], "zweiter Lauf wendet nichts an");
  const rows = db.prepare(`SELECT name, checksum, applied_at FROM ${TABLE} ORDER BY name`).all();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].checksum, checksumOf("CREATE TABLE a (v TEXT);"));
  assert.ok(rows[0].applied_at);
});

test("fehlender Ordner: nur die Buchführungstabelle, kein Fehler", () => {
  const db = new DatabaseSync(":memory:");
  assert.deepEqual(run(db, path.join(os.tmpdir(), "gibt-es-nicht-" + process.pid)), []);
  assert.deepEqual(tables(db), [TABLE]);
});

test("geänderte angewendete Datei → Abbruch, nichts Neues angewendet", () => {
  const dir = tmpDir({ "202611190800_a.sql": "CREATE TABLE a (v TEXT);" });
  const db = new DatabaseSync(":memory:");
  run(db, dir);
  fs.writeFileSync(path.join(dir, "202611190800_a.sql"), "CREATE TABLE a (v TEXT, w TEXT);");
  fs.writeFileSync(path.join(dir, "202611190900_b.sql"), "CREATE TABLE b (v TEXT);");
  assert.throws(() => run(db, dir), /verändert/);
  assert.ok(!tables(db).includes("b"));
});

test("CRLF statt LF gilt nicht als Änderung", () => {
  const dir = tmpDir({ "202611190800_a.sql": "CREATE TABLE a (v TEXT);\nSELECT 1;\n" });
  const db = new DatabaseSync(":memory:");
  run(db, dir);
  fs.writeFileSync(path.join(dir, "202611190800_a.sql"), "CREATE TABLE a (v TEXT);\r\nSELECT 1;\r\n");
  assert.deepEqual(run(db, dir), []);
});

test("fehlschlagende Migration: Transaktion zurückgerollt, kein Eintrag, vorherige bleiben", () => {
  const dir = tmpDir({
    "202611190800_ok.sql": "CREATE TABLE ok (v TEXT);",
    "202611190900_kaputt.sql": "CREATE TABLE halb (v TEXT); INSERT INTO gibt_es_nicht VALUES (1);",
  });
  const db = new DatabaseSync(":memory:");
  assert.throws(() => run(db, dir), /202611190900_kaputt\.sql fehlgeschlagen/);
  assert.ok(tables(db).includes("ok"));
  assert.ok(!tables(db).includes("halb"), "Teilzustand zurückgerollt");
  assert.deepEqual(db.prepare(`SELECT name FROM ${TABLE}`).all().map((r) => r.name), ["202611190800_ok.sql"]);
  // Repariert man die (noch nicht angewendete) Datei, läuft der nächste Start durch.
  fs.writeFileSync(path.join(dir, "202611190900_kaputt.sql"), "CREATE TABLE halb (v TEXT);");
  assert.deepEqual(run(db, dir), ["202611190900_kaputt.sql"]);
});

test("JS-Migration bekommt ctx; async up() wird bei SQLite abgelehnt", () => {
  const dir = tmpDir({ "202611190800_ctx.js": "module.exports = { up(db, ctx) { db.exec(`CREATE TABLE ${ctx.t} (v TEXT)`); } };" });
  const db = new DatabaseSync(":memory:");
  run(db, dir, { ctx: { t: "aus_ctx" } });
  assert.ok(tables(db).includes("aus_ctx"));
  const dir2 = tmpDir({ "202611190800_async.js": "module.exports = { async up(db) { db.exec('CREATE TABLE x (v TEXT)'); } };" });
  const db2 = new DatabaseSync(":memory:");
  assert.throws(() => run(db2, dir2), /synchron/);
  assert.ok(!tables(db2).includes("x"));
});

test("eingefrorene Altdateien (legacy) werden übergangen, falsch benannte sind ein Fehler", () => {
  const dir = tmpDir({ "001_baseline.sql": "SELECT 1;", "202611190800_neu.sql": "CREATE TABLE neu (v TEXT);" });
  assert.deepEqual(listMigrations(dir, { legacy: /^\d{3}_.+\.sql$/ }).map((m) => m.name), ["202611190800_neu.sql"]);
  assert.throws(() => listMigrations(dir), /falsches Format/);
  assert.throws(() => listMigrations(tmpDir({ "20261119_kurz.sql": "" })), /falsches Format/);
  assert.throws(() => listMigrations(tmpDir({ "202611190800_Gross.sql": "" })), /falsches Format/);
});

test("angewendet, aber Datei fehlt (Rollback auf älteres Image): Warnung, kein Abbruch", () => {
  const dir = tmpDir({ "202611190800_a.sql": "CREATE TABLE a (v TEXT);" });
  const db = new DatabaseSync(":memory:");
  run(db, dir);
  fs.unlinkSync(path.join(dir, "202611190800_a.sql"));
  const warnings = [];
  migrateSqlite(db, { dir, log: { log() {}, warn: (m) => warnings.push(m) } });
  assert.match(warnings.join(), /202611190800_a\.sql/);
});

test("validateMigrations: doppelter Name und ungültiger Zeitstempel", () => {
  const list = listMigrations(tmpDir({
    "202611190800_dings.sql": "", "202611200800_dings.js": "", "202613010000_monat.sql": "",
  }));
  const problems = validateMigrations(list);
  assert.ok(problems.some((p) => /doppelt/.test(p)));
  assert.ok(problems.some((p) => /202613010000_monat\.sql: ungültiger Zeitstempel/.test(p)));
  assert.deepEqual(validateMigrations(listMigrations(tmpDir({ "202611190800_a.sql": "" }))), []);
});
