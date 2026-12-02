// Audit E1 (Nachprüfung 2026-12-02): Beim endgültigen Löschen eines Kunden (Kundenstamm liefert
// `purgedAt`) verschwanden in speak nur die Zeilen — die WAV-Dateien der Ansagen und die
// Musikbett-Dateien blieben dauerhaft im Volume. lib/customer-adapter.js löscht sie jetzt mit.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createDb } = require("../db");
const libraryDb = require("../library");
const musicBedsDb = require("../music-beds");
const { createCustomerSync } = require("@emha/stack-core/customers-sync");
const { createCustomerAdapter } = require("../lib/customer-adapter");

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "speak-purge-files-"));
  const musicDir = path.join(dir, "music");
  fs.mkdirSync(musicDir);
  const db = createDb(path.join(dir, "speak.db"));
  return { dir, musicDir, db };
}

function entry(customerId, extra = {}) {
  return { name: "Begrüßung", text: "Willkommen.", engine: "azure", voice: "de-DE-ConradNeural", bitDepth: "16", speed: 1, volume: 1, preset: "generic", tags: [], customerId, ...extra };
}

function pull(customers) {
  return async () => ({ ok: true, status: 200, json: async () => ({ version: 99, customers, contacts: [] }) });
}

test("Purge löscht WAV-Dateien der Ansagen und Musikbett-Dateien des Kunden, andere bleiben", async () => {
  const { dir, musicDir, db } = setup();
  const gone = libraryDb.createCustomer(db, "Wird gelöscht GmbH");
  db.prepare("UPDATE customers SET central_id = ?, active = 1, central_version = 1 WHERE id = ?").run("central-gone", gone.id);
  const kept = libraryDb.createCustomer(db, "Bleibt GmbH");
  db.prepare("UPDATE customers SET central_id = ?, active = 1, central_version = 1 WHERE id = ?").run("central-kept", kept.id);

  const v1 = libraryDb.insertLibraryItem(db, entry(gone.id));
  const v2 = libraryDb.insertLibraryItem(db, entry(gone.id, { parentId: v1.id, text: "Version 2" }));
  const other = libraryDb.insertLibraryItem(db, entry(kept.id));
  for (const e of [v1, v2, other]) fs.writeFileSync(path.join(dir, `${e.id}.wav`), "RIFF");

  const bedGone = musicBedsDb.createMusicBed(db, { customerId: gone.id, name: "Kundenmusik", filename: "bett-gone.mp3", durationSeconds: 10 });
  const bedGlobal = musicBedsDb.createMusicBed(db, { customerId: null, name: "Global", filename: "bett-global.mp3", durationSeconds: 10 });
  fs.writeFileSync(path.join(musicDir, "bett-gone.mp3"), "ID3");
  fs.writeFileSync(path.join(musicDir, "bett-global.mp3"), "ID3");

  const sync = createCustomerSync({
    app: "speak",
    adapter: createCustomerAdapter(db, { libraryDir: dir, musicDir }),
    fetchImpl: pull([{ id: "central-gone", purgedAt: new Date().toISOString(), version: 99 }]),
  });
  assert.equal((await sync.pull()).purges, 1);

  assert.equal(fs.existsSync(path.join(dir, `${v1.id}.wav`)), false, "WAV Version 1 gelöscht");
  assert.equal(fs.existsSync(path.join(dir, `${v2.id}.wav`)), false, "WAV Version 2 gelöscht");
  assert.equal(fs.existsSync(path.join(musicDir, "bett-gone.mp3")), false, "Musikbett-Datei des Kunden gelöscht");
  assert.equal(musicBedsDb.getMusicBed(db, bedGone.id), undefined, "Musikbett-Zeile des Kunden gelöscht");

  assert.ok(fs.existsSync(path.join(dir, `${other.id}.wav`)), "Ansage des anderen Kunden bleibt");
  assert.ok(fs.existsSync(path.join(musicDir, "bett-global.mp3")), "globales Musikbett bleibt");
  assert.ok(musicBedsDb.getMusicBed(db, bedGlobal.id));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM library WHERE customer_id = ?").get(gone.id).n, 0);
  assert.equal(db.prepare("SELECT * FROM customers WHERE id = ?").get(gone.id), undefined);
});

test("Purge ohne vorhandene Dateien läuft ohne Fehler durch", async () => {
  const { dir, musicDir, db } = setup();
  const c = libraryDb.createCustomer(db, "Ohne Dateien GmbH");
  db.prepare("UPDATE customers SET central_id = ?, active = 1, central_version = 1 WHERE id = ?").run("central-x", c.id);
  libraryDb.insertLibraryItem(db, entry(c.id));
  const sync = createCustomerSync({
    app: "speak",
    adapter: createCustomerAdapter(db, { libraryDir: dir, musicDir }),
    fetchImpl: pull([{ id: "central-x", purgedAt: new Date().toISOString(), version: 99 }]),
  });
  assert.equal((await sync.pull()).purges, 1);
});
