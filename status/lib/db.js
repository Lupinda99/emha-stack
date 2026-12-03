// SQLite storage for status.emha.app. Replaces the old flat history.json (kept only as a
// one-time import source below) — needed once monitors, heartbeats, alerts, maintenance windows
// and public pages all need to reference each other, which a single JSON array can't do cleanly.
const path = require("path");
const fs = require("fs");
const Database = require("better-sqlite3");
const { migrateSqlite } = require("@emha/stack-core/migrate");
const { ensureCertMonitorsSeeded, ensureBackupHeartbeatSeeded, ensureImageScanHeartbeatSeeded } = require("./seed");
const { INTERNAL_SERVICES } = require("./internal-checks");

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

// Nummerierte, idempotente Schritte für spätere ALTER TABLE. Schritt 1 ist das Grundschema oben;
// jeder weitere Schritt hängt hier an und wird nur ausgeführt, wenn seine Nummer noch fehlt (siehe
// migrate() unten — gleiches Muster wie emergency/lib/db.js).
const MIGRATIONS = [
  { version: 1, up: (db) => db.exec(SCHEMA) },
  {
    // Zentraler Kundenstamm (docs/superpowers/specs/2026-09-21-kundenstamm-design.md): die lokale
    // customers-Tabelle wird zum Cache der Client-Bibliothek lib/customers-sync.js. SQLite kennt
    // kein `ALTER TABLE … ADD COLUMN … UNIQUE`, deshalb central_id als einfache Spalte plus
    // eigenem Unique-Index (der erlaubt beliebig viele NULLs, genau wie eine UNIQUE-Spalten­-
    // definition es täte).
    version: 2,
    up: (db) => {
      db.exec(`
        ALTER TABLE customers ADD COLUMN central_id TEXT;
        ALTER TABLE customers ADD COLUMN number TEXT;
        ALTER TABLE customers ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE customers ADD COLUMN central_version INTEGER;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_central_id ON customers(central_id);
      `);
    },
  },
  {
    // Ops-Console-Runde (docs/superpowers/specs/2026-09-22-ops-console-design.md): Alarme bekommen
    // eine Bearbeitung — Quittierung, Zuständigkeit, Eskalation, Ticketbezug — und der Zustand
    // merkt sich, wann er zuletzt gut war. Rein additiv: keine bestehende Spalte ändert sich.
    version: 4,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS alert_acks (
          monitor_id INTEGER PRIMARY KEY REFERENCES monitors(id) ON DELETE CASCADE,
          acked_by TEXT NOT NULL,
          acked_at INTEGER NOT NULL,
          note TEXT,
          until INTEGER
        );
        ALTER TABLE monitors ADD COLUMN owner TEXT;
        ALTER TABLE monitors ADD COLUMN escalated_at INTEGER;
        ALTER TABLE monitors ADD COLUMN escalated_to TEXT;
        ALTER TABLE monitors ADD COLUMN ticket_ref TEXT;
        ALTER TABLE monitor_state ADD COLUMN last_ok_at INTEGER;
      `);
      // „Letzte erfolgreiche Prüfung" ist eine Karteangabe der Alarmkarte — ohne Rückfüllung
      // stünde dort bei jedem bestehenden Monitor bis zum nächsten guten Lauf „unbekannt",
      // obwohl die Rohdaten es hergeben.
      db.exec(`
        UPDATE monitor_state SET last_ok_at = (
          SELECT MAX(ts) FROM checks_raw WHERE checks_raw.monitor_id = monitor_state.monitor_id AND up = 1
        )
      `);
    },
  },
  {
    // Korrekturrunde 1 (docs/plans/2026-09-22-review1-fachlogik.md, Befund 2): Quittierer und
    // Zuständiger wurden nur als ANZEIGENAME gespeichert. Die Attention Queue filtert „Meine
    // Arbeit" aber gegen `X-Authentik-Username` — sie blieb dadurch im Betrieb immer leer.
    // Ab hier steht in `acked_by`/`owner` der Username, der Anzeigename daneben.
    version: 5,
    up: (db) => {
      db.exec(`
        ALTER TABLE alert_acks ADD COLUMN acked_by_name TEXT;
        ALTER TABLE monitors ADD COLUMN owner_name TEXT;
      `);
      // Bestandszeilen tragen im Username-Feld einen Anzeigenamen. Er wird in die neue Spalte
      // kopiert, damit die Oberfläche weiter das Richtige zeigt; der Username lässt sich für
      // diese Zeilen nicht rekonstruieren und bleibt, wie er ist (dokumentiert im Bericht).
      db.exec(`
        UPDATE alert_acks SET acked_by_name = acked_by WHERE acked_by_name IS NULL;
        UPDATE monitors SET owner_name = owner WHERE owner_name IS NULL AND owner IS NOT NULL;
      `);
    },
  },
  {
    // DMARC-Sammelberichte (2026-09-24, lib/dmarc.js): aus settings abgerufene Berichte je Domain,
    // ausgewertet von der Monitor-Art „dmarc". Rein additiv.
    version: 6,
    up: (db) => require("./dmarc").ensureSchema(db),
  },
  {
    // Monitor-Abhängigkeiten (Ausbau-Playbook 2026-09-24, Paket L, lib/dependencies.js): „hängt ab
    // von" wird eine echte Fremdschlüsselspalte statt der bisherigen freien Textangabe in
    // `config.dependsOn` (nur Anzeige, leitete nichts ab). ON DELETE SET NULL: wird der Eltern-
    // Monitor gelöscht, verliert das Kind nur die Angabe, nicht sich selbst.
    version: 7,
    up: (db) => {
      db.exec(`
        ALTER TABLE monitors ADD COLUMN depends_on_id INTEGER REFERENCES monitors(id) ON DELETE SET NULL;
        CREATE INDEX IF NOT EXISTS idx_monitors_depends_on ON monitors(depends_on_id);
      `);
    },
  },
  {
    // Kundenlogo auf der öffentlichen Statusseite (Paket L, Teil 3): das Logo des IT-Betriebs
    // ("betreut von …") ist je Seite abschaltbar, das Kundenlogo selbst nicht (kommt direkt aus
    // dem Kundenstamm und ist ohnehin nur zu sehen, wenn dort eines hinterlegt ist). Vorgabe an:
    // bestehende Seiten sollen mit der neuen Funktion nicht plötzlich stumm werden.
    version: 8,
    up: (db) => {
      db.exec(`ALTER TABLE public_pages ADD COLUMN show_operator_logo INTEGER NOT NULL DEFAULT 1;`);
    },
  },
  {
    // Merkt sich an einem Vorfall, ob er beim Öffnen eine Folgestörung war (lib/dependencies.js) —
    // nötig, damit die Erholung genauso still bleibt wie der Ausfall selbst: ob DIESER Vorfall eine
    // Folge war, entscheidet sein eigener Anfang, nicht der (möglicherweise inzwischen andere)
    // Zustand des Eltern-Monitors im Moment der Erholung.
    version: 9,
    up: (db) => {
      db.exec(`ALTER TABLE incidents ADD COLUMN consequence_of_id INTEGER REFERENCES monitors(id) ON DELETE SET NULL;`);
    },
  },
  {
    // Tiefe-Runde 2026-09-26 (Audit A6): compact() hatte keinen Wasserstand und addierte stündlich
    // alle Rohprüfungen der letzten 30 Tage erneut auf checks_hourly. Stunden mit vorhandenen
    // Rohzeilen werden exakt neu aufgebaut, ältere auf die mögliche Prüfzahl normiert (Verhältnis
    // bleibt), danach gilt der Wasserstand `meta.compacted_until` (lib/availability.js).
    version: 10,
    up: (db) => {
      db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)");
      require("./availability").repairHourly(db);
    },
  },
  {
    // Wöchentliche Wartungsfenster rechnen ab jetzt in einer Zeitzone (Standard Europe/Berlin statt
    // UTC). Bestehende Fenster wurden in UTC eingegeben und behalten deshalb 'UTC' — nichts
    // verschiebt sich still. Neue Fenster bekommen 'Europe/Berlin' (server.js).
    version: 11,
    up: (db) => {
      db.exec(`ALTER TABLE maintenance_windows ADD COLUMN tz TEXT NOT NULL DEFAULT 'UTC';`);
    },
  },
  {
    // Störung → Ticket (Tiefe-Runde, Paket alarm-ticket, lib/ticket-alerts.js): je Monitor schaltbar,
    // Vorgabe aus (bestehende Monitore verhalten sich unverändert). ticket_url ist der Link zum
    // Ticket, das tickets gemeldet hat; ticket_ref (Migration 4) trägt dazu dessen Nummer.
    version: 12,
    up: (db) => {
      db.exec(`
        ALTER TABLE monitors ADD COLUMN create_ticket INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE monitors ADD COLUMN ticket_url TEXT;
        -- Outbox für Meldungen, die tickets gerade nicht angenommen hat (Wiederholung mit Backoff,
        -- höchstens eine je externer ID). Verschwindet ein Monitor, gehen seine Meldungen mit.
        CREATE TABLE IF NOT EXISTS ticket_outbox (
          external_id TEXT PRIMARY KEY,
          monitor_id INTEGER NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
          state TEXT NOT NULL,
          detail TEXT,
          url TEXT,
          event_at INTEGER NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          next_at INTEGER NOT NULL,
          last_error TEXT,
          created_at INTEGER NOT NULL
        );
      `);
    },
  },
  {
    // Re-Audit R3 S-R1 (2026-09-26), rein additiv:
    //   - incidents.consequence_released_at: Zeitpunkt, zu dem eine beim Öffnen als Folge markierte
    //     Störung nachträglich zur eigenen wurde (Eltern-Monitor erholt, dieser Monitor weiter
    //     gestört; lib/scheduler.js releaseConsequences). Dann gelten Alarm/Ticket als nachgeholt,
    //     und die Erholung wird wieder gemeldet.
    //   - ticket_outbox_queue: Warteschlange mit Reihenfolge je externer ID (mehrere Zeilen je ID).
    //     Die Ein-Zeilen-Outbox ticket_outbox bleibt als Tabelle stehen; wartende Zeilen ziehen um.
    version: 13,
    up: (db) => {
      db.exec(`
        ALTER TABLE incidents ADD COLUMN consequence_released_at INTEGER;
        CREATE TABLE IF NOT EXISTS ticket_outbox_queue (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          external_id TEXT NOT NULL,
          monitor_id INTEGER NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
          state TEXT NOT NULL,
          detail TEXT,
          url TEXT,
          event_at INTEGER NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          next_at INTEGER NOT NULL,
          last_error TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ticket_outbox_queue_ext ON ticket_outbox_queue(external_id, id);
        INSERT INTO ticket_outbox_queue (external_id, monitor_id, state, detail, url, event_at, attempts, next_at, last_error, created_at)
          SELECT external_id, monitor_id, state, detail, url, event_at, attempts, next_at, last_error, created_at
            FROM ticket_outbox ORDER BY created_at ASC;
        DELETE FROM ticket_outbox;
      `);
    },
  },
  // (14 belegt das parallele Paket „Ereignisse".)
  {
    // Paket P7 auto-vorgaenge (2026-10-01): „Ticket bei Störung" als Dreistufe statt an/aus —
    // inherit (Kundenvorgabe: Kundenschalter „Automatische Vorgänge" in customers), always, never.
    // Verlustfrei: an → always, aus → inherit. Die alte Spalte entfällt, damit kein Code mehr
    // versehentlich den Wahrheitswert liest (lib/ticket-alerts.js entscheidet über ticket_mode).
    version: 15,
    up: (db) => {
      db.exec("ALTER TABLE monitors ADD COLUMN ticket_mode TEXT NOT NULL DEFAULT 'inherit' CHECK (ticket_mode IN ('inherit', 'always', 'never'))");
      const cols = db.prepare("PRAGMA table_info(monitors)").all().map((c) => c.name);
      if (cols.includes("create_ticket")) {
        db.exec(`
          UPDATE monitors SET ticket_mode = CASE WHEN create_ticket = 1 THEN 'always' ELSE 'inherit' END;
          ALTER TABLE monitors DROP COLUMN create_ticket;
        `);
      }
    },
  },
  // P9 portal-eins (Welle 3), rein additiv: „Im Kundenportal zeigen“ je Monitor (Vorgabe aus) und
  // ein eigener Anzeigename fürs Portal (lib/portal-routes.js zeigt nie Ziel/URL, nur diesen Namen).
  // Nummer 16 vorab vergeben; 14/15 belegen parallele Pakete.
  {
    version: 16,
    up: (db) => {
      db.exec(`
        ALTER TABLE monitors ADD COLUMN portal_visible INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE monitors ADD COLUMN portal_name TEXT;
      `);
    },
  },
  // Paket rp-stack (2026-10-05), rein additiv: ein Heartbeat-Signal kann jetzt auch „gescheitert“
  // melden (backup.sh im Fehlerzweig, bin/heartbeat.js --fail, /h/<token>?fail=1). Bestehende
  // Zeilen gelten als Erfolg (Vorgabe 1).
  {
    version: 17,
    up: (db) => {
      const cols = db.prepare("PRAGMA table_info(heartbeat_state)").all().map((c) => c.name);
      if (!cols.includes("last_beat_ok")) db.exec("ALTER TABLE heartbeat_state ADD COLUMN last_beat_ok INTEGER NOT NULL DEFAULT 1");
    },
  },
  // Welle 2 der Vereinfachung (2026-11-18), rein additiv: Kanäle pflegt Einstellungen › Kanäle.
  // settings_channel_id verknüpft eine Zeile mit dem Kanal dort — bei übernommenen alten Kanälen
  // (lib/central-channels.js importLegacy, Adresse bleibt hier stehen) und bei Spiegelzeilen
  // (type 'settings', ohne Adresse) für Regeln, die einen settings-Kanal wählen.
  {
    version: 18,
    up: (db) => {
      const cols = db.prepare("PRAGMA table_info(alert_channels)").all().map((c) => c.name);
      if (!cols.includes("settings_channel_id")) db.exec("ALTER TABLE alert_channels ADD COLUMN settings_channel_id TEXT");
      db.exec("CREATE INDEX IF NOT EXISTS idx_alert_channels_settings ON alert_channels (settings_channel_id)");
    },
  },
];

// Schritt 3 kann kein normaler MIGRATIONS-Eintrag sein: `customers.created_at` ist NOT NULL ohne
// DEFAULT, und lib/customers-sync.js' sqliteAdapter.insert() (kanonisch in customers/client/,
// byteidentische Kopie hier in lib/) schreibt beim zentralen Anlegen/Übernehmen nur
// name/central_id/number/active/central_version — nie created_at. Jede so eingefügte Zeile brach
// bisher mit einem NOT-NULL-Fehler ab (Befund an die Bibliothek, siehe Abgabe; hier nicht
// geändert). SQLite kennt kein „ALTER TABLE … ALTER COLUMN", ein DEFAULT lässt sich nur per
// Tabellen-Rebuild nachrüsten — und das MUSS außerhalb jeder Transaktion laufen: probiert auf einer
// Wegwerf-Kopie zeigte sich, dass `PRAGMA foreign_keys`/`legacy_alter_table` innerhalb einer
// laufenden Transaktion (wie migrate()'s eigene unten) stillschweigend NICHTS bewirken — dann
// schreibt `ALTER TABLE … RENAME` die REFERENCES-Klauseln aller Fremdschlüssel-Tabellen
// (monitors, maintenance_windows, manual_incidents, public_pages) automatisch auf den alten
// Tabellennamen um, und das folgende DROP TABLE setzt jede betroffene Zeile per ON DELETE SET
// NULL/CASCADE-Wirkung still auf NULL. Mit den Pragmas außerhalb der Transaktion bleiben Daten und
// Fremdschlüssel unangetastet (mehrfach gegen alle vier referenzierenden Tabellen geprüft).
function migrateCustomersCreatedAtDefault(db) {
  db.pragma("foreign_keys = OFF");
  db.pragma("legacy_alter_table = ON");
  try {
    db.exec(`
      ALTER TABLE customers RENAME TO customers_pre_default;
      CREATE TABLE customers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER) * 1000),
        central_id TEXT,
        number TEXT,
        active INTEGER NOT NULL DEFAULT 1,
        central_version INTEGER
      );
      INSERT INTO customers (id, name, created_at, central_id, number, active, central_version)
        SELECT id, name, created_at, central_id, number, active, central_version FROM customers_pre_default;
      DROP TABLE customers_pre_default;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_central_id ON customers(central_id);
    `);
  } finally {
    db.pragma("legacy_alter_table = OFF");
    db.pragma("foreign_keys = ON");
  }
}

function migrate(db) {
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY)");
  const applied = new Set(db.prepare("SELECT version FROM schema_version").all().map((r) => r.version));
  const tx = db.transaction(() => {
    for (const m of MIGRATIONS) {
      if (applied.has(m.version)) continue;
      m.up(db);
      db.prepare("INSERT INTO schema_version (version) VALUES (?)").run(m.version);
    }
  });
  tx();
  if (!applied.has(3)) {
    migrateCustomersCreatedAtDefault(db);
    db.prepare("INSERT INTO schema_version (version) VALUES (3)").run();
  }
  // MIGRATIONS oben ist eingefroren (Architektur-Review M3): neue Schemaänderungen als Datei in
  // status/migrations/ (YYYYMMDDHHMM_name.sql|js), siehe docs/betrieb/migrationen.md.
  migrateSqlite(db, { dir: path.join(__dirname, "..", "migrations") });
}

const LEGACY_LABELS = {
  dashboard: "dashboard", authbrand: "auth (Login-UI)", shared: "shared (Design-Tokens)",
  know: "know", doku: "doku", convert: "convert", lookup: "lookup", speak: "speak",
  pass: "pass", share: "share", labels: "labels", go: "go", profile: "profile", "rmm-queue": "doku Befehlswarteschlange",
};

// Welche Stack-Dienste als fester Monitor angelegt werden, steht in lib/internal-checks.js —
// dort und nur dort. LEGACY_LABELS bleibt daneben stehen, weil der einmalige Import der alten
// history.json genau die damaligen Schlüssel braucht; es liefert hier nur noch die
// Zusatzkachel „rmm-queue", die keine eigene URL hat.
const INTERNAL_MONITOR_LABELS = {
  ...Object.fromEntries(INTERNAL_SERVICES.map((s) => [s.name, s.label])),
  "rmm-queue": LEGACY_LABELS["rmm-queue"],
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
    for (const svcName of Object.keys(INTERNAL_MONITOR_LABELS)) {
      insertMonitor.run(INTERNAL_MONITOR_LABELS[svcName], svcName, order++, now, now);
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
  migrate(db);
  dedupeLockedMonitors(db);
  ensureLockedMonitorsUniqueIndex(db);
  ensureInternalMonitorsSeeded(db);
  ensureCertMonitorsSeeded(db);
  ensureBackupHeartbeatSeeded(db);
  ensureImageScanHeartbeatSeeded(db);
  migrateFromLegacyHistory(db, path.join(DATA_DIR, "history.json"));
  dbInstance = db;
  return db;
}

module.exports = { getDb, DATA_DIR, migrate, MIGRATIONS };
