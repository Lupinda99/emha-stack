// Mengenbremsen sind DB-gestützt (Spec §2.3): ein Neustart des Prozesses darf die Zähler nicht
// zurücksetzen -- anders als eine reine Prozessspeicher-Lösung. Simuliert einen Neustart, indem
// die Datenbankverbindung geschlossen und über denselben Dateipfad neu geöffnet wird.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "portal-ratelimit-"));
process.env.PORTAL_DATA_DIR = dataDir;

const { getDb, resetForTests } = require("../lib/db");
const RL = require("../lib/ratelimit");

test("Rate-Limit-Zähler überstehen einen Neustart (Datei bleibt, Prozessspeicher nicht)", () => {
  const db1 = getDb();
  const limits = [{ windowMs: 15 * 60 * 1000, limit: 3 }];
  assert.equal(RL.allow(db1, "restart-test", limits), true);
  assert.equal(RL.allow(db1, "restart-test", limits), true);
  assert.equal(RL.allow(db1, "restart-test", limits), true);
  assert.equal(RL.allow(db1, "restart-test", limits), false, "vor dem 'Neustart' schon am Limit");

  db1.close();
  resetForTests();

  const db2 = getDb();
  assert.notEqual(db1, db2, "das ist wirklich eine neue Verbindung, kein zwischengespeichertes Objekt");
  assert.equal(RL.allow(db2, "restart-test", limits), false, "der Zähler muss nach dem 'Neustart' weiter am Limit sein");
});
