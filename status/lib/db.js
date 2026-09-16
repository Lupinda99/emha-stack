// SQLite storage for status.emha.app. Replaces the old flat history.json (kept only as a
// one-time import source below) — needed once monitors, heartbeats, alerts, maintenance windows
// and public pages all need to reference each other, which a single JSON array can't do cleanly.
const path = require("path");
const fs = require("fs");
const Database = require("better-sqlite3");
const { ensureCertMonitorsSeeded, ensureBackupHeartbeatSeeded } = require("./seed");

const DATA_DIR = process.env.STATUS_DATA_DIR || "/data";
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

function openDb(file) {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS monitors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  target TEXT,
  config TEXT NOT NULL DEFAULT '{}',
  interval_seconds INTEGER NOT NULL DEFAULT 300,
  retries_before_down INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  locked INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS monitor_state (
  monitor_id INTEGER PRIMARY KEY REFERENCES monitors(id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT 'unknown',
  consecutive_fail INTEGER NOT NULL DEFAULT 0,
  consecutive_ok INTEGER NOT NULL DEFAULT 0,
  last_change_at INTEGER,
  last_check_at INTEGER,
  last_up INTEGER,
  last_latency_ms INTEGER,
  last_detail TEXT,
  last_meta TEXT,
  flap_transitions TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS checks_raw (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  monitor_id INTEGER NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  up INTEGER NOT NULL,
  latency_ms INTEGER,
  detail TEXT,
  meta TEXT,
  counted INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_checks_raw_monitor_ts ON checks_raw(monitor_id, ts);

CREATE TABLE IF NOT EXISTS checks_hourly (
  monitor_id INTEGER NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  hour_ts INTEGER NOT NULL,
  up_count INTEGER NOT NULL,
  total_count INTEGER NOT NULL,
  avg_latency_ms INTEGER,
  PRIMARY KEY (monitor_id, hour_ts)
);

CREATE TABLE IF NOT EXISTS incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  monitor_id INTEGER NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  started_at INTEGER NOT NULL,
  resolved_at INTEGER,
  cause TEXT
);
CREATE INDEX IF NOT EXISTS idx_incidents_monitor ON incidents(monitor_id, started_at);

CREATE TABLE IF NOT EXISTS maintenance_windows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  monitor_id INTEGER REFERENCES monitors(id) ON DELETE CASCADE,
  customer_id INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  start_ts INTEGER,
  end_ts INTEGER,
  weekday INTEGER,
  start_minute INTEGER,
  duration_minutes INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS manual_incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS manual_incident_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id INTEGER NOT NULL REFERENCES manual_incidents(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  message TEXT,
  ts INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS alert_channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  config TEXT NOT NULL DEFAULT '{}',
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS alert_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  monitor_id INTEGER REFERENCES monitors(id) ON DELETE CASCADE,
  channel_id INTEGER NOT NULL REFERENCES alert_channels(id) ON DELETE CASCADE,
  escalate_after_minutes INTEGER,
  repeat_minutes INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS alert_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  monitor_id INTEGER REFERENCES monitors(id) ON DELETE CASCADE,
  channel_id INTEGER REFERENCES alert_channels(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  ts INTEGER NOT NULL,
  success INTEGER NOT NULL,
  detail TEXT
);

CREATE TABLE IF NOT EXISTS public_pages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS public_page_monitors (
  public_page_id INTEGER NOT NULL REFERENCES public_pages(id) ON DELETE CASCADE,
  monitor_id INTEGER NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  display_name TEXT,
  PRIMARY KEY (public_page_id, monitor_id)
);

CREATE TABLE IF NOT EXISTS heartbeat_state (
  monitor_id INTEGER PRIMARY KEY REFERENCES monitors(id) ON DELETE CASCADE,
  last_beat_at INTEGER,
  last_beat_detail TEXT
);
`;

const LEGACY_LABELS = {
  dashboard: "dashboard", authbrand: "auth (Login-UI)", shared: "shared (Design-Tokens)",
  know: "know", doku: "doku", convert: "convert", lookup: "lookup", speak: "speak",
  pass: "pass", share: "share", labels: "labels", go: "go", profile: "profile", "rmm-queue": "doku Befehlswarteschlange",
};

// Runs on every start (idempotent via INSERT OR IGNORE) so a fresh install without any legacy
// history.json still gets the fixed internal-services group.
function ensureInternalMonitorsSeeded(db) {
  const now = Date.now();
  const insertMonitor = db.prepare(
    `INSERT OR IGNORE INTO monitors (kind, name, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at)
     VALUES ('internal', ?, ?, '{}', 300, 1, 1, 1, ?, ?, ?)`
  );
  const insertState = db.prepare(`INSERT OR IGNORE INTO monitor_state (monitor_id) SELECT id FROM monitors WHERE target = ? AND kind = 'internal'`);
  let order = 0;
  const tx = db.transaction(() => {
    for (const svcName of Object.keys(LEGACY_LABELS)) {
      insertMonitor.run(LEGACY_LABELS[svcName], svcName, order++, now, now);
      insertState.run(svcName);
    }
  });
  tx();
}

function migrateFromLegacyHistory(db, legacyFile) {
  const already = db.prepare("SELECT value FROM meta WHERE key = 'legacy_history_imported'").get();
  if (already) return;
  if (!fs.existsSync(legacyFile)) {
    db.prepare("INSERT INTO meta (key, value) VALUES ('legacy_history_imported', ?)").run("no-file");
    return;
  }
  let history = [];
  try {
    history = JSON.parse(fs.readFileSync(legacyFile, "utf8"));
  } catch {
    history = [];
  }
  const now = Date.now();
  const findMonitor = db.prepare("SELECT id FROM monitors WHERE kind = 'internal' AND target = ?");
  const insertCheck = db.prepare("INSERT INTO checks_raw (monitor_id, ts, up, latency_ms, detail, meta, counted) VALUES (?, ?, ?, NULL, NULL, NULL, 1)");
  const ids = {};
  const tx = db.transaction((rows) => {
    for (const svcName of Object.keys(LEGACY_LABELS)) {
      const m = findMonitor.get(svcName);
      if (m) ids[svcName] = m.id;
    }
    for (const rec of rows) {
      for (const svcName of Object.keys(rec.s || {})) {
        if (!ids[svcName]) continue;
        insertCheck.run(ids[svcName], rec.t, rec.s[svcName] ? 1 : 0);
      }
    }
  });
  tx(history);
  db.prepare("INSERT INTO meta (key, value) VALUES ('legacy_history_imported', ?)").run(String(now));
  console.log(`status: legacy history.json imported (${history.length} cycles)`);
}

// Collapses any pre-existing duplicate locked monitors (same kind+target) down to the
// lowest-id row before the unique index below gets created — that CREATE UNIQUE INDEX would
// otherwise fail outright on a database that already has duplicates in it (see the index's own
// comment for how they got there). ON DELETE CASCADE (foreign_keys = ON, set in openDb) takes
// care of each duplicate's monitor_state/checks/incidents/etc. automatically. Safe and cheap to
// run on every start — a no-op once the data is clean.
function dedupeLockedMonitors(db) {
  db.exec(`
    DELETE FROM monitors WHERE locked = 1 AND id NOT IN (
      SELECT MIN(id) FROM monitors WHERE locked = 1 GROUP BY kind, target
    )
  `);
}

// Locked (code-seeded) monitors must be idempotent across restarts — INSERT OR IGNORE only
// dedupes against an actual unique index. User-created monitors (locked = 0) are excluded so two
// admins can still point separate monitors at the same target.
function ensureLockedMonitorsUniqueIndex(db) {
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_monitors_locked_unique ON monitors(kind, target) WHERE locked = 1");
}

let dbInstance = null;
function getDb() {
  if (dbInstance) return dbInstance;
  const file = path.join(DATA_DIR, "status.db");
  const db = openDb(file);
  db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)");
  db.exec(SCHEMA);
  dedupeLockedMonitors(db);
  ensureLockedMonitorsUniqueIndex(db);
  ensureInternalMonitorsSeeded(db);
  ensureCertMonitorsSeeded(db);
  ensureBackupHeartbeatSeeded(db);
  migrateFromLegacyHistory(db, path.join(DATA_DIR, "history.json"));
  dbInstance = db;
  return db;
}

module.exports = { getDb, DATA_DIR };
