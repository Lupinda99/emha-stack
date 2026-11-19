"use strict";

// Verlauf der Domain-Prüfungen in SQLite (Tiefe-Paket lookup-go-tiefe, L-2). Löst history.json ab:
// vorher lagen höchstens 500 Prüfungen als eine JSON-Datei im Speicher und wurden komplett
// zurückgeschrieben. Jetzt je Prüfung eine Zeile in /data/lookup.db — mit Filtern (Host, Art, Kunde,
// Nutzer), Seiten statt fester Obergrenze und einer Aufbewahrung von 180 Tagen.
//
// Datenbank: `node:sqlite` aus Node selbst (kein neues npm-Paket, keine native Übersetzung im
// Image). WAL-Modus, damit Lesen während eines Schreibvorgangs nicht wartet.
//
// Migrationen: nummeriert, nur additiv, einmal angewendete nie ändern (Tabelle schema_migrations).
// Der Altbestand aus history.json wird genau einmal übernommen (Merker `legacy_history_imported` in
// `meta`). Die Datei bleibt UNVERÄNDERT liegen: sie ist die Sicherung, und ein Rückfall auf das
// alte Image liest sie weiter (dann fehlen dort nur die Prüfungen seit der Umstellung).
// L-10 (Tiefe-Audit T1): 30 Tage nach der erfolgreichen Übernahme wird die Sicherung gelöscht
// (removeLegacyBackup) — sie enthielt Nutzer-E-Mails ohne jede Aufbewahrungsfrist. Endgültig
// gelöschte Kunden verlieren ihren Verlauf sofort (purgeCustomers), nicht erst nach 180 Tagen.

const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const path = require("node:path");
const { migrateSqlite } = require("@emha/stack-core/migrate");

const DAY_MS = 86400000;
const DEFAULT_RETENTION_DAYS = 180;
const LEGACY_BACKUP_DAYS = 30;

const MIGRATIONS = [
  {
    id: 1,
    name: "history",
    sql: `
      CREATE TABLE IF NOT EXISTS history (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        host TEXT NOT NULL,
        params TEXT NOT NULL DEFAULT '{}',
        user TEXT,
        ts TEXT NOT NULL,
        status TEXT,
        summary TEXT,
        result TEXT,
        customer_central_id TEXT,
        customer_name TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_history_ts ON history(ts DESC);
      CREATE INDEX IF NOT EXISTS idx_history_host ON history(host, ts DESC);
      CREATE INDEX IF NOT EXISTS idx_history_customer ON history(customer_central_id, ts DESC);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `,
  },
];

function migrate(db) {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
  const done = new Set(db.prepare("SELECT id FROM schema_migrations").all().map((r) => r.id));
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    db.exec("BEGIN");
    try {
      db.exec(m.sql);
      db.prepare("INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)").run(m.id, m.name, new Date().toISOString());
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
  // MIGRATIONS oben ist eingefroren (Architektur-Review M3): neue Schemaänderungen als Datei in
  // lookup/migrations/ (YYYYMMDDHHMM_name.sql|js), siehe docs/betrieb/migrationen.md.
  migrateSqlite(db, { dir: path.join(__dirname, "..", "migrations") });
}

function parseJson(text, fallback) {
  if (text == null) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function rowToEntry(row, { withResult = false } = {}) {
  const entry = {
    id: row.id,
    type: row.type,
    host: row.host,
    params: parseJson(row.params, {}),
    user: row.user,
    timestamp: row.ts,
    status: row.status,
    summary: row.summary,
    customerCentralId: row.customer_central_id || null,
    customerName: row.customer_name || null,
  };
  if (withResult) entry.result = parseJson(row.result, null);
  return entry;
}

function createHistoryDb({ file, legacyFile = null, retentionDays = DEFAULT_RETENTION_DAYS, now = () => Date.now(), log = console } = {}) {
  const db = new DatabaseSync(file);
  if (file !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");
  migrate(db);

  const insert = db.prepare(
    `INSERT OR IGNORE INTO history (id, type, host, params, user, ts, status, summary, result, customer_central_id, customer_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  function insertEntry(e) {
    insert.run(
      String(e.id),
      String(e.type || ""),
      String(e.host || ""),
      JSON.stringify(e.params || {}),
      e.user == null ? null : String(e.user),
      String(e.timestamp || new Date(now()).toISOString()),
      e.status == null ? null : String(e.status),
      e.summary == null ? null : String(e.summary),
      e.result === undefined ? null : JSON.stringify(e.result),
      e.customerCentralId ? String(e.customerCentralId) : null,
      e.customerName ? String(e.customerName) : null
    );
  }

  // Altbestand genau einmal übernehmen. Einträge ohne id/host/timestamp werden übersprungen.
  function importLegacy() {
    if (!legacyFile) return { imported: 0 };
    const marker = db.prepare("SELECT value FROM meta WHERE key = 'legacy_history_imported'").get();
    if (marker) return { imported: 0 };
    let list = [];
    if (fs.existsSync(legacyFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(legacyFile, "utf8"));
        list = Array.isArray(parsed) ? parsed : [];
      } catch (err) {
        log.error("history.json nicht lesbar, Übernahme übersprungen", err);
        return { imported: 0, error: "unreadable" };
      }
    }
    let imported = 0;
    db.exec("BEGIN");
    try {
      for (const e of list) {
        if (!e || !e.id || !e.host || !e.timestamp) continue;
        insertEntry(e);
        imported += 1;
      }
      db.prepare("INSERT INTO meta (key, value) VALUES ('legacy_history_imported', ?)").run(new Date(now()).toISOString());
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    return { imported };
  }

  // Sicherung history.json löschen, sobald die Übernahme mindestens `keepDays` zurückliegt. Ohne
  // Übernahme-Merker (Übernahme nie gelungen, z. B. Datei unlesbar) bleibt die Datei liegen.
  function removeLegacyBackup(keepDays = LEGACY_BACKUP_DAYS) {
    if (!legacyFile) return { removed: false };
    const marker = db.prepare("SELECT value FROM meta WHERE key = 'legacy_history_imported'").get();
    if (!marker) return { removed: false };
    const importedAt = Date.parse(marker.value);
    if (!Number.isFinite(importedAt) || now() - importedAt < keepDays * DAY_MS) return { removed: false };
    if (!fs.existsSync(legacyFile)) return { removed: false };
    fs.unlinkSync(legacyFile);
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('legacy_history_removed', ?)").run(new Date(now()).toISOString());
    return { removed: true };
  }

  // Verlauf endgültig gelöschter Kunden entfernen (Kennungen aus customersProxy.purgedIds()).
  function purgeCustomers(centralIds) {
    const ids = [...new Set([...(centralIds || [])].map(String).filter(Boolean))];
    let deleted = 0;
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      deleted += Number(db.prepare(`DELETE FROM history WHERE customer_central_id IN (${chunk.map(() => "?").join(",")})`).run(...chunk).changes);
    }
    return deleted;
  }

  function prune() {
    const cutoff = new Date(now() - retentionDays * DAY_MS).toISOString();
    return Number(db.prepare("DELETE FROM history WHERE ts < ?").run(cutoff).changes);
  }

  // Filter: host (exakt), type, customer (zentrale Kennung; "none" = ohne Kunde), user (enthält).
  // `hiddenCustomers`: Kennungen, deren Einträge nicht erscheinen (Papierkorb des Kundenstamms).
  function buildWhere({ host, type, customer, user, hiddenCustomers } = {}) {
    const where = [];
    const params = [];
    if (host) {
      where.push("host = ?");
      params.push(String(host));
    }
    if (type) {
      where.push("type = ?");
      params.push(String(type));
    }
    if (customer === "none") {
      where.push("customer_central_id IS NULL");
    } else if (customer) {
      where.push("customer_central_id = ?");
      params.push(String(customer));
    }
    if (user) {
      where.push("instr(lower(coalesce(user, '')), lower(?)) > 0");
      params.push(String(user));
    }
    const hidden = hiddenCustomers ? [...hiddenCustomers].map(String) : [];
    if (hidden.length) {
      where.push(`(customer_central_id IS NULL OR customer_central_id NOT IN (${hidden.map(() => "?").join(",")}))`);
      params.push(...hidden);
    }
    return { sql: where.length ? `WHERE ${where.join(" AND ")}` : "", params };
  }

  return {
    db,
    importLegacy,
    removeLegacyBackup,
    purgeCustomers,
    prune,
    append(entry) {
      insertEntry(entry);
    },
    find(id) {
      const row = db.prepare("SELECT * FROM history WHERE id = ?").get(String(id));
      return row ? rowToEntry(row, { withResult: true }) : null;
    },
    list(filters = {}) {
      const limit = Math.max(1, Math.min(200, Number(filters.limit) || 50));
      const offset = Math.max(0, Number(filters.offset) || 0);
      const w = buildWhere(filters);
      const total = Number(db.prepare(`SELECT COUNT(*) AS n FROM history ${w.sql}`).get(...w.params).n);
      const rows = db
        .prepare(`SELECT id, type, host, params, user, ts, status, summary, customer_central_id, customer_name FROM history ${w.sql} ORDER BY ts DESC, id LIMIT ? OFFSET ?`)
        .all(...w.params, limit, offset);
      return { entries: rows.map((r) => rowToEntry(r)), total, limit, offset };
    },
    // Kennzahlen je Kunde für die Kundenakte: Zahl der Prüfungen im Zeitraum, davon mit Befund
    // (Status fail/warn), und die letzte Prüfung.
    // `centralIds`: eine Kennung oder eine Liste — der Endkunde samt aller in ihn zusammengeführten
    // Kunden (deren Verlaufseinträge tragen noch die alte Kennung).
    customerStats(centralIds, sinceMs) {
      const ids = [...new Set((Array.isArray(centralIds) ? centralIds : [centralIds]).map(String))];
      const inList = `customer_central_id IN (${ids.map(() => "?").join(",")})`;
      const since = new Date(sinceMs).toISOString();
      const agg = db
        .prepare(
          `SELECT COUNT(*) AS n, SUM(CASE WHEN status IN ('fail','warn') THEN 1 ELSE 0 END) AS findings
             FROM history WHERE ${inList} AND ts >= ?`
        )
        .get(...ids, since);
      const last = db.prepare(`SELECT * FROM history WHERE ${inList} ORDER BY ts DESC LIMIT 1`).get(...ids);
      return { checks: Number(agg.n || 0), findings: Number(agg.findings || 0), last: last ? rowToEntry(last) : null };
    },
    close() {
      db.close();
    },
  };
}

module.exports = { createHistoryDb, MIGRATIONS, migrate, DEFAULT_RETENTION_DAYS, LEGACY_BACKUP_DAYS };
