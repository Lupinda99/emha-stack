const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createDb } = require("../db");
const lib = require("../library");
const musicBeds = require("../music-beds");

function freshDb() {
  return createDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "speak-music-")), "speak.db"));
}

test("createMusicBed + listMusicBeds (global)", () => {
  const db = freshDb();
  const bed = musicBeds.createMusicBed(db, { name: "Klassik leise", filename: "abc.mp3", durationSeconds: 120 });
  const list = musicBeds.listMusicBeds(db, {});
  assert.equal(list.length, 1);
  assert.equal(list[0].id, bed.id);
  assert.equal(list[0].customer_id, null);
});

test("listMusicBeds(customerId) liefert globale UND die Betten dieses Kunden, nicht die eines anderen", () => {
  const db = freshDb();
  const custA = lib.createCustomer(db, "Kunde A");
  const custB = lib.createCustomer(db, "Kunde B");
  musicBeds.createMusicBed(db, { name: "Global", filename: "g.mp3" });
  musicBeds.createMusicBed(db, { customerId: custA.id, name: "A-Bett", filename: "a.mp3" });
  musicBeds.createMusicBed(db, { customerId: custB.id, name: "B-Bett", filename: "b.mp3" });

  const forA = musicBeds.listMusicBeds(db, { customerId: custA.id });
  assert.deepEqual(forA.map((b) => b.name).sort(), ["A-Bett", "Global"]);

  const globalOnly = musicBeds.listMusicBeds(db, {});
  assert.deepEqual(globalOnly.map((b) => b.name), ["Global"]);
});

test("createMusicBed lehnt fehlenden Namen und unbekannte customerId ab", () => {
  const db = freshDb();
  assert.throws(() => musicBeds.createMusicBed(db, { name: "", filename: "x.mp3" }), /Name fehlt/);
  assert.throws(() => musicBeds.createMusicBed(db, { customerId: "nope", name: "x", filename: "x.mp3" }), /Kunde nicht gefunden/);
});

test("deleteMusicBed entfernt die Zeile", () => {
  const db = freshDb();
  const bed = musicBeds.createMusicBed(db, { name: "X", filename: "x.mp3" });
  assert.ok(musicBeds.deleteMusicBed(db, bed.id));
  assert.equal(musicBeds.getMusicBed(db, bed.id), undefined);
});
