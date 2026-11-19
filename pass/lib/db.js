// SQLite storage for pass.emha.app's Einmal-Geheimnis-Link. One table: the server only ever
// sees ciphertext (see lib/crypto-envelope.js for the format) plus bookkeeping — it never has
// the AES-GCM key, which stays in the share link's URL fragment and is never sent in any request.
const path = require("path");
const fs = require("fs");
const Database = require("better-sqlite3");
const { migrateSqlite } = require("@emha/stack-core/migrate");

const DATA_DIR = process.env.PASS_DATA_DIR || "/data";
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const SCHEMA = `
CREATE TABLE IF NOT EXISTS secrets (
  id TEXT PRIMARY KEY,
  ciphertext TEXT,
  iv TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  max_reads INTEGER NOT NULL,
  read_count INTEGER NOT NULL DEFAULT 0,
  passphrase_hash TEXT,
  passphrase_salt TEXT,
  passphrase_attempts INTEGER NOT NULL DEFAULT 0,
  revoked_at INTEGER,
  revoked_by TEXT,
  consumed_at INTEGER,
  destroyed_reason TEXT,
  label TEXT,
  created_by TEXT NOT NULL,
  created_by_uid TEXT
);
CREATE INDEX IF NOT EXISTS idx_secrets_expires ON secrets(expires_at);
CREATE INDEX IF NOT EXISTS idx_secrets_created_by ON secrets(created_by);
`;

// Nur fuer eine BRANDNEUE DB greift das oben: CREATE TABLE IF NOT EXISTS tut auf einer schon
// bestehenden Tabelle nichts, und SQLite kann eine NOT-NULL-Constraint nicht per ALTER TABLE
// rueckwirkend entfernen. Jede vor diesem Fix angelegte DB (origin/main-Schema: ciphertext/iv
// NOT NULL, ohne consumed_at/destroyed_reason) hat also weiterhin NOT-NULL-Spalten — reveal()s
// "UPDATE secrets SET ciphertext = NULL, iv = NULL, ..." beim letzten Abruf wuerde daran mit
// SQLITE_CONSTRAINT scheitern (500 bei jedem letzten Abruf). rebuildIfCiphertextNotNull() unten
// baut die Tabelle in dem Fall einmalig komplett neu auf.
function rebuildIfCiphertextNotNull(db) {
  const cols = db.prepare("PRAGMA table_info(secrets)").all();
  if (cols.length === 0) return; // Tabelle existiert noch nicht -- SCHEMA oben legt sie gleich neu (und schon nullable) an.
  const ciphertextCol = cols.find((c) => c.name === "ciphertext");
  if (!ciphertextCol || ciphertextCol.notnull === 0) return; // schon nullable -- nichts zu tun.

  const oldColNames = new Set(cols.map((c) => c.name));
  // Nur Spalten kopieren, die die Alt-Tabelle tatsaechlich hat; consumed_at/destroyed_reason
  // (falls dort noch nicht vorhanden) bleiben in der neuen Tabelle NULL -- der korrekte
  // Ausgangszustand "noch nicht konsumiert".
  const sharedCols = [
    "id", "ciphertext", "iv", "created_at", "expires_at", "max_reads", "read_count",
    "passphrase_hash", "passphrase_salt", "passphrase_attempts", "revoked_at",
    "consumed_at", "destroyed_reason", "created_by",
  ].filter((c) => oldColNames.has(c));

  // Neue Tabelle anlegen, Daten umkopieren, alte loeschen, neue umbenennen -- alles in einer
  // Transaktion (DDL ist in SQLite transaktional), damit bei einem Fehler mittendrin die Alt-
  // Tabelle unangetastet bleibt statt halb migriert.
  const rebuild = db.transaction(() => {
    db.exec(`
      CREATE TABLE secrets_rebuild (
        id TEXT PRIMARY KEY,
        ciphertext TEXT,
        iv TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        max_reads INTEGER NOT NULL,
        read_count INTEGER NOT NULL DEFAULT 0,
        passphrase_hash TEXT,
        passphrase_salt TEXT,
        passphrase_attempts INTEGER NOT NULL DEFAULT 0,
        revoked_at INTEGER,
        consumed_at INTEGER,
        destroyed_reason TEXT,
        created_by TEXT NOT NULL
      )
    `);
    db.exec(`INSERT INTO secrets_rebuild (${sharedCols.join(", ")}) SELECT ${sharedCols.join(", ")} FROM secrets`);
    db.exec("DROP TABLE secrets");
    db.exec("ALTER TABLE secrets_rebuild RENAME TO secrets");
    db.exec("CREATE INDEX IF NOT EXISTS idx_secrets_expires ON secrets(expires_at)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_secrets_created_by ON secrets(created_by)");
  });
  rebuild();
}

// Additiv: bestehende DBs, die den Rebuild oben schon hinter sich haben (oder eine DB zwischen
// den beiden Fixes), bekommen fehlende Spalten nachgezogen. Nach dem Rebuild oben ist das ein
// No-Op (die Spalten sind dann schon da) — bleibt als eigener, robuster Schritt bestehen.
function migrate(db) {
  const cols = db.prepare("PRAGMA table_info(secrets)").all().map((c) => c.name);
  if (!cols.includes("consumed_at")) db.exec("ALTER TABLE secrets ADD COLUMN consumed_at INTEGER");
  if (!cols.includes("destroyed_reason")) db.exec("ALTER TABLE secrets ADD COLUMN destroyed_reason TEXT");
  // Re-Audit R4, Paket pass-1 (Nachweis-Aufbewahrung und Bezeichnung): `label` ist im UI Pflicht,
  // bleibt in der Spalte aber nullable — Zeilen aus der Zeit vor diesem Paket haben keine und
  // sollen nicht an einer NOT-NULL-Migration scheitern. `revoked_by` ist das Gegenstueck zu
  // `destroyed_reason`/`consumed_at` fuer den Widerruf (wer, nicht nur wann). `created_by_uid`
  // ist die stabile Authentik-UID zusaetzlich zur E-Mail (server.js:97-Bug: die E-Mail allein
  // verwaist "eigene" Links, wenn sich die Adresse in Authentik aendert).
  if (!cols.includes("label")) db.exec("ALTER TABLE secrets ADD COLUMN label TEXT");
  if (!cols.includes("revoked_by")) db.exec("ALTER TABLE secrets ADD COLUMN revoked_by TEXT");
  if (!cols.includes("created_by_uid")) db.exec("ALTER TABLE secrets ADD COLUMN created_by_uid TEXT");
}

let dbInstance = null;
function getDb(file) {
  if (dbInstance && !file) return dbInstance;
  const db = new Database(file || path.join(DATA_DIR, "pass.db"));
  db.pragma("journal_mode = WAL");
  db.exec(SCHEMA);
  rebuildIfCiphertextNotNull(db);
  migrate(db);
  // migrate() oben ist eingefroren (Architektur-Review M3): neue Schemaänderungen als Datei in
  // pass/migrations/ (YYYYMMDDHHMM_name.sql|js), siehe docs/betrieb/migrationen.md.
  migrateSqlite(db, { dir: path.join(__dirname, "..", "migrations") });
  if (!file) dbInstance = db;
  return db;
}

module.exports = { getDb, DATA_DIR };
