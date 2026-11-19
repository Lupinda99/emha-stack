// Migrationen (Architektur-Review M3, 2026-11-19): ein Runner, ein Format, eine Prüfung.
//
// 1. Jede App mit Datenbank ruft den gemeinsamen Runner auf (@emha/stack-core/migrate).
// 2. <app>/migrations/ enthält neben den eingefrorenen doku-Altdateien nur YYYYMMDDHHMM_name.sql|js,
//    Zeitstempel gültig, Name (ohne Zeitstempel) je App eindeutig.
// 3. Die alten Mechanismen sind eingefroren: doku/migrations/NNN_*.sql (Liste + Prüfsumme), die
//    MIGRATIONS-Arrays (Versionsliste) und die schema.sql von go/know/profile. Wer dort etwas
//    ergänzt, legt stattdessen eine Datei im neuen Format an. Stand in fixtures/migrations-frozen.json.
// Dass bereits AUSGEROLLTE neue Dateien unverändert bleiben, prüft scripts/ci.sh mit git (gegen
// origin/main) und gegen die laufende Datenbank; der Runner selbst bricht beim Start ab.
//
// Manifest neu schreiben (nur bewusst, z. B. wenn ein Altmechanismus ganz entfernt wird):
//   MIGRATIONS_FREEZE=1 node scripts/test/migrations.test.js
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { listMigrations, validateMigrations, checksumOf } = require("../../packages/stack-core/migrate");

const REPO = path.join(__dirname, "..", "..");
const FROZEN_FILE = path.join(__dirname, "fixtures", "migrations-frozen.json");
const DOKU_LEGACY = /^\d{3}_.+\.sql$/;

// App → Datei, die den Runner aufruft (Altmechanismus läuft dort unmittelbar davor).
const DB_APPS = {
  customers: "customers/lib/db.js",
  tickets: "tickets/lib/db.js",
  portal: "portal/lib/db.js",
  settings: "settings/lib/db.js",
  emergency: "emergency/lib/db.js",
  status: "status/lib/db.js",
  runbooks: "runbooks/lib/db.js",
  pass: "pass/lib/db.js",
  speak: "speak/db.js",
  lookup: "lookup/lib/history-db.js",
  doku: "doku/server.js",
  go: "go/lib/db.js",
  know: "know/server.js",
  profile: "profile/server.js",
};
const LEGACY_ARRAYS = ["customers", "tickets", "portal", "settings", "emergency", "status", "runbooks", "lookup"];
const SCHEMA_SQL = ["go/schema.sql", "know/schema.sql", "profile/schema.sql"];

const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

function legacyVersions(app) {
  const src = read(DB_APPS[app]);
  const i = src.indexOf("const MIGRATIONS = [");
  assert.ok(i >= 0, `${DB_APPS[app]}: const MIGRATIONS = [ nicht gefunden`);
  const region = src.slice(i, src.indexOf("\n];", i));
  return [...region.matchAll(/\b(?:version|id):\s*(\d+)\b/g)].map((m) => Number(m[1]));
}

function currentState() {
  const dokuDir = path.join(REPO, "doku", "migrations");
  const doku = {};
  for (const f of fs.readdirSync(dokuDir).filter((f) => DOKU_LEGACY.test(f)).sort()) {
    doku[f] = checksumOf(fs.readFileSync(path.join(dokuDir, f), "utf8"));
  }
  return {
    dokuLegacy: doku,
    legacyVersions: Object.fromEntries(LEGACY_ARRAYS.map((a) => [a, legacyVersions(a)])),
    schemaSql: Object.fromEntries(SCHEMA_SQL.map((f) => [f, checksumOf(read(f))])),
  };
}

if (process.env.MIGRATIONS_FREEZE === "1") {
  fs.writeFileSync(FROZEN_FILE, JSON.stringify(currentState(), null, 2) + "\n");
  console.log(`geschrieben: ${path.relative(REPO, FROZEN_FILE)}`);
}
const frozen = JSON.parse(fs.readFileSync(FROZEN_FILE, "utf8"));
const now = currentState();

test("jede App mit Datenbank ruft den gemeinsamen Runner auf", () => {
  for (const [app, file] of Object.entries(DB_APPS)) {
    const src = read(file);
    assert.match(src, /require\("@emha\/stack-core\/migrate"\)/, `${file} lädt @emha/stack-core/migrate nicht`);
    assert.match(src, /\bmigrate(Sqlite|Postgres)\(/, `${file} ruft den Runner nicht auf`);
    assert.ok(!src.includes("schema_migrations") || app === "doku" || app === "lookup", `${file}: neue Buchführung gehört in stack_migrations`);
  }
});

test("migrations/-Ordner: nur YYYYMMDDHHMM_name.sql|js, gültig und eindeutig; nur in Apps mit Runner", () => {
  for (const e of fs.readdirSync(REPO, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith(".") || e.name === "node_modules") continue;
    const dir = path.join(REPO, e.name, "migrations");
    if (!fs.existsSync(dir)) continue;
    assert.ok(DB_APPS[e.name], `${e.name}/migrations/ ohne Runner-Anbindung (DB_APPS in diesem Test)`);
    let list;
    assert.doesNotThrow(() => { list = listMigrations(dir, { legacy: e.name === "doku" ? DOKU_LEGACY : null }); }, `${e.name}/migrations/`);
    assert.deepEqual(validateMigrations(list), [], `${e.name}/migrations/`);
  }
});

test("doku/migrations/NNN_*.sql eingefroren: keine neue, keine geänderte, keine gelöschte Datei", () => {
  const added = Object.keys(now.dokuLegacy).filter((f) => !(f in frozen.dokuLegacy));
  assert.deepEqual(added, [], "neue Migration im alten Format — bitte als YYYYMMDDHHMM_name.sql anlegen (docs/betrieb/migrationen.md)");
  for (const [f, sum] of Object.entries(frozen.dokuLegacy)) {
    assert.ok(f in now.dokuLegacy, `${f} gelöscht oder umbenannt`);
    assert.equal(now.dokuLegacy[f], sum, `${f} nach Anwendung verändert`);
  }
});

test("MIGRATIONS-Arrays eingefroren: neue Schritte nur noch als Datei in <app>/migrations/", () => {
  for (const app of LEGACY_ARRAYS) {
    assert.deepEqual(now.legacyVersions[app], frozen.legacyVersions[app],
      `${DB_APPS[app]}: MIGRATIONS verändert — neue Schemaänderung als ${app}/migrations/YYYYMMDDHHMM_name.sql|js anlegen`);
  }
});

test("schema.sql von go/know/profile eingefroren", () => {
  for (const f of SCHEMA_SQL) {
    assert.equal(now.schemaSql[f], frozen.schemaSql[f],
      `${f} verändert — neue Schemaänderung als ${f.split("/")[0]}/migrations/YYYYMMDDHHMM_name.sql anlegen`);
  }
});
