// Musikbett-Mischung + zweisprachige Sets (Paket O, 2026-09-24): sieben zusätzliche Spalten an
// library plus zwei neue Tabellen (pronunciation_dictionary, music_beds), additiv per ADD COLUMN,
// idempotent — gleiches Muster wie test/customers-migration.test.js.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createDb, migrateLibraryMixColumns } = require("../db");
const lib = require("../library");

function tmpDbPath() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "speak-libmix-mig-")), "speak.db");
}

test("Migration ergänzt language/set_id/music_* und ist idempotent", () => {
  const p = tmpDbPath();
  const db1 = createDb(p);
  const cols1 = db1.prepare("PRAGMA table_info(library)").all().map((c) => c.name);
  for (const name of ["language", "set_id", "music_bed_id", "music_db", "music_lead_in", "music_lead_out", "music_fade"]) {
    assert.ok(cols1.includes(name), `Spalte ${name} fehlt nach der Migration`);
  }
  const item = lib.insertLibraryItem(db1, {
    name: "Alte Ansage",
    text: "Text",
    engine: "piper",
    voice: "de_DE-thorsten-high",
    bitDepth: "16",
    speed: 1,
    volume: 1,
    preset: "generic",
    tags: [],
  });
  assert.equal(item.language, "de"); // Default für Bestandszeilen ohne explizite Sprache
  db1.close();

  // Zweites Öffnen: ALTER TABLE darf nicht erneut versucht werden (sonst "duplicate column name").
  const db2 = createDb(p);
  const cols2 = db2.prepare("PRAGMA table_info(library)").all().map((c) => c.name);
  assert.deepEqual(cols2.slice().sort(), cols1.slice().sort());
  const reloaded = lib.getLibraryItem(db2, item.id);
  assert.equal(reloaded.name, "Alte Ansage");
  assert.equal(reloaded.set_id, null);
  assert.equal(reloaded.music_bed_id, null);

  migrateLibraryMixColumns(db2);
  migrateLibraryMixColumns(db2);
  db2.close();
});

test("neue Tabellen pronunciation_dictionary und music_beds existieren nach createDb", () => {
  const db = createDb(tmpDbPath());
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='pronunciation_dictionary'").get());
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='music_beds'").get());
  db.close();
});

test("insertLibraryItem speichert Sprache, Set-Zugehörigkeit und Musikbett-Einstellungen", () => {
  const db = createDb(tmpDbPath());
  const bedId = "11111111-1111-1111-1111-111111111111";
  db.prepare("INSERT INTO music_beds (id, name, filename, created_at) VALUES (?, 'Bett', 'b.mp3', ?)").run(bedId, new Date().toISOString());

  const entry = lib.insertLibraryItem(db, {
    name: "Öffnungszeiten",
    text: "Text",
    engine: "azure",
    voice: "de-DE-ConradNeural",
    bitDepth: "16",
    speed: 1,
    volume: 1,
    preset: "generic",
    tags: [],
    language: "en",
    setId: "set-123",
    musicBedId: bedId,
    musicDb: -18,
    musicLeadIn: 1.5,
    musicLeadOut: 1.5,
    musicFade: 1,
  });
  assert.equal(entry.language, "en");
  assert.equal(entry.set_id, "set-123");
  assert.equal(entry.music_bed_id, bedId);
  assert.equal(entry.music_db, -18);

  const reloaded = lib.getLibraryItem(db, entry.id);
  assert.equal(reloaded.set_id, "set-123");
  assert.equal(reloaded.music_lead_in, 1.5);
  db.close();
});
