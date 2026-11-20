// Ein Migrationsrunner für alle Apps (Architektur-Review M3, 2026-11-19).
//
// Neue Schemaänderungen liegen als Dateien in <app>/migrations/:
//   YYYYMMDDHHMM_name.sql   SQL, wird unverändert ausgeführt
//   YYYYMMDDHHMM_name.js    module.exports = { up(db, ctx) }  (SQLite synchron, Postgres async)
// Der Zeitstempel ersetzt die fortlaufende Nummer: parallele Arbeitsstände kollidieren nicht mehr,
// die Reihenfolge ergibt sich aus dem Dateinamen.
//
// Buchführung in der Tabelle stack_migrations (name, checksum, applied_at). Nicht schema_migrations:
// den Namen belegen doku (Postgres) und lookup (SQLite) schon mit anderen Spalten.
//
// Regeln, die der Runner durchsetzt:
//   - jede Migration genau einmal, in genau einer Transaktion zusammen mit ihrem Eintrag
//     (bricht sie ab, fehlt beides, der nächste Start versucht es erneut);
//   - eine angewendete Datei ist unveränderlich: weicht ihre Prüfsumme ab, bricht der Start ab;
//   - Postgres: pg_advisory_lock, damit zwei gleichzeitig startende Prozesse nicht doppelt anwenden;
//   - SQLite: BEGIN IMMEDIATE, danach wird der Eintrag erneut geprüft.
// Alte Mechanismen der Apps (schema_version, doku/migrations/NNN_*.sql …) sind eingefroren und laufen
// VOR diesem Runner unverändert weiter — siehe docs/betrieb/migrationen.md.
//
// Treiber werden übergeben (better-sqlite3, node:sqlite oder ein pg-Pool), das Paket selbst hat
// keine Abhängigkeiten.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const TABLE = "stack_migrations";
const NAME_RE = /^(\d{12})_([a-z0-9][a-z0-9_]*)\.(sql|js)$/;
// Fester Schlüssel für pg_advisory_lock. Advisory-Locks gelten je Datenbank, jede App hat ihre eigene.
const PG_LOCK_KEY = 4_731_820_311;
// Stummes Protokoll für Tests und Prüfskripte (log: quiet).
const quiet = { log() {}, warn() {} };

// Prüfsumme über den Inhalt mit vereinheitlichten Zeilenenden: ein Windows-Checkout (CRLF) soll
// nicht als „geänderte Datei" gelten.
function checksumOf(text) {
  return crypto.createHash("sha256").update(String(text).replace(/\r\n/g, "\n")).digest("hex");
}

// Dateien im neuen Format, sortiert. legacy: RegExp der eingefrorenen Altdateien im selben Ordner
// (doku: /^\d{3}_.+\.sql$/), die hier übergangen werden. Jede andere .sql/.js-Datei ist ein Fehler —
// lieber beim Start anhalten, als eine falsch benannte Migration still zu übergehen.
function listMigrations(dir, { legacy = null } = {}) {
  if (!dir || !fs.existsSync(dir)) return [];
  const out = [];
  for (const file of fs.readdirSync(dir).sort()) {
    if (!/\.(sql|js)$/.test(file) || /\.test\.js$/.test(file)) continue;
    if (legacy && legacy.test(file)) continue;
    const m = NAME_RE.exec(file);
    if (!m) {
      throw new Error(`Migration ${file}: falsches Format (erwartet YYYYMMDDHHMM_name.sql|js, Name klein mit _)`);
    }
    const full = path.join(dir, file);
    const text = fs.readFileSync(full, "utf8");
    out.push({ name: file, stamp: m[1], slug: m[2], kind: m[3], file: full, text, checksum: checksumOf(text) });
  }
  return out;
}

// Prüfungen, die nicht den Start anhalten müssen, aber in der CI rot sind: gültiger Zeitstempel,
// eindeutiger Name (ohne Zeitstempel) je App.
function validateMigrations(list) {
  const problems = [];
  const seen = new Map();
  for (const m of list) {
    const part = (from, to) => Number(m.stamp.slice(from, to));
    const [year, month, day, hour, minute] = [part(0, 4), part(4, 6), part(6, 8), part(8, 10), part(10, 12)];
    if (year < 2026 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
      problems.push(`${m.name}: ungültiger Zeitstempel`);
    }
    if (seen.has(m.slug)) problems.push(`${m.name}: Name „${m.slug}" doppelt (auch in ${seen.get(m.slug)})`);
    else seen.set(m.slug, m.name);
  }
  return problems;
}

function loadJs(m) {
  delete require.cache[require.resolve(m.file)];
  const mod = require(m.file);
  const up = typeof mod === "function" ? mod : mod && mod.up;
  if (typeof up !== "function") throw new Error(`Migration ${m.name}: exportiert keine Funktion up()`);
  return up;
}

// Bereits angewendete Dateien gegen das Verzeichnis prüfen. Geänderte Prüfsumme → Abbruch.
// Ein Eintrag ohne Datei (älteres Image nach Rollback) ist kein Fehler, nur eine Warnung.
function checkApplied(files, applied, log) {
  const byName = new Map(files.map((m) => [m.name, m]));
  for (const [name, checksum] of applied) {
    const m = byName.get(name);
    if (!m) {
      log.warn(`Migration ${name} ist angewendet, die Datei fehlt aber (älteres Image?).`);
      continue;
    }
    if (checksum !== m.checksum) {
      throw new Error(
        `Migration ${name} wurde nach ihrer Anwendung verändert (Prüfsumme weicht ab). ` +
          `Angewendete Migrationen sind unveränderlich — die Änderung gehört in eine neue Datei.`
      );
    }
  }
}

// SQLite (better-sqlite3 oder node:sqlite). Synchron, gibt die Namen der neu angewendeten Dateien zurück.
// PRAGMA foreign_keys lässt sich in einer Transaktion nicht umschalten — solche Umbauten gehören
// nicht in eine Datei-Migration.
function migrateSqlite(db, { dir, legacy = null, ctx = {}, log = console } = {}) {
  const files = listMigrations(dir, { legacy });
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (name TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)`);
  const applied = db.prepare(`SELECT name, checksum FROM ${TABLE}`).all().map((r) => [r.name, r.checksum]);
  checkApplied(files, new Map(applied), log);
  const done = [];
  for (const m of files) {
    db.exec("BEGIN IMMEDIATE");
    try {
      // Erneut lesen: ein zweiter Prozess kann sie inzwischen angewendet haben.
      if (db.prepare(`SELECT 1 AS x FROM ${TABLE} WHERE name = ?`).get(m.name)) {
        db.exec("COMMIT");
        continue;
      }
      if (m.kind === "sql") {
        db.exec(m.text);
      } else {
        const result = loadJs(m)(db, ctx);
        if (result && typeof result.then === "function") throw new Error("SQLite-Migrationen laufen synchron, up() darf kein Promise liefern");
      }
      db.prepare(`INSERT INTO ${TABLE} (name, checksum, applied_at) VALUES (?, ?, ?)`).run(m.name, m.checksum, new Date().toISOString());
      db.exec("COMMIT");
      done.push(m.name);
      log.log(`Migration angewendet: ${m.name}`);
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch { /* Transaktion schon beendet */ }
      throw new Error(`Migration ${m.name} fehlgeschlagen: ${err.message}`);
    }
  }
  return done;
}

// Postgres über einen pg-Pool (oder etwas mit connect() → client.query/release).
async function migratePostgres(pool, { dir, legacy = null, ctx = {}, log = console } = {}) {
  const files = listMigrations(dir, { legacy });
  const client = await pool.connect();
  const done = [];
  try {
    await client.query("SELECT pg_advisory_lock($1)", [PG_LOCK_KEY]);
    try {
      await client.query(
        `CREATE TABLE IF NOT EXISTS ${TABLE} (name TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`
      );
      const { rows } = await client.query(`SELECT name, checksum FROM ${TABLE}`);
      const applied = new Map(rows.map((r) => [r.name, r.checksum]));
      checkApplied(files, applied, log);
      for (const m of files) {
        if (applied.has(m.name)) continue;
        try {
          await client.query("BEGIN");
          if (m.kind === "sql") await client.query(m.text);
          else await loadJs(m)(client, ctx);
          await client.query(`INSERT INTO ${TABLE} (name, checksum) VALUES ($1, $2)`, [m.name, m.checksum]);
          await client.query("COMMIT");
        } catch (err) {
          await client.query("ROLLBACK").catch(() => {});
          throw new Error(`Migration ${m.name} fehlgeschlagen: ${err.message}`);
        }
        done.push(m.name);
        log.log(`Migration angewendet: ${m.name}`);
      }
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [PG_LOCK_KEY]).catch(() => {});
    }
  } finally {
    client.release();
  }
  return done;
}

module.exports = { migrateSqlite, migratePostgres, listMigrations, validateMigrations, checksumOf, TABLE, NAME_RE, PG_LOCK_KEY, quiet };
