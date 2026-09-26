// SQLite-Speicher für emergency (IT-Notfallhandbuch je Kunde). Eigenständige Datenhaltung —
// kein Bezug zu doku, status oder einer anderen App: Kunden werden hier separat angelegt, weil
// das Notfallhandbuch auch dann gedruckt werden muss, wenn sonst nichts im Stack läuft.
const path = require("path");
const fs = require("fs");
const Database = require("better-sqlite3");
const releases = require("./releases");

const DATA_DIR = process.env.EMERGENCY_DATA_DIR || "/data";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS schema_version (
  version INTEGER PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  address TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  phone_alt TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  availability TEXT NOT NULL DEFAULT '',
  order_index INTEGER NOT NULL DEFAULT 0,
  is_primary INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_contacts_customer ON contacts(customer_id, order_index);

CREATE TABLE IF NOT EXISTS systems (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'Sonstiges',
  criticality TEXT NOT NULL DEFAULT 'mittel',
  location TEXT NOT NULL DEFAULT '',
  depends_on TEXT NOT NULL DEFAULT '',
  restart_order INTEGER NOT NULL DEFAULT 0,
  recovery_steps TEXT NOT NULL DEFAULT '',
  rto_hours REAL,
  rpo_hours REAL,
  backup_location TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_systems_customer ON systems(customer_id, restart_order);

CREATE TABLE IF NOT EXISTS scenarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  immediate_steps TEXT NOT NULL DEFAULT '',
  dont_do TEXT NOT NULL DEFAULT '',
  escalation TEXT NOT NULL DEFAULT '',
  order_index INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_scenarios_customer ON scenarios(customer_id, order_index);

CREATE TABLE IF NOT EXISTS handbook_meta (
  customer_id INTEGER PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  version TEXT NOT NULL DEFAULT '1.0',
  valid_until TEXT,
  approved_by TEXT NOT NULL DEFAULT '',
  last_reviewed_at INTEGER,
  storage_note TEXT NOT NULL DEFAULT '',
  custom_intro TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  actor TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_revisions_customer ON revisions(customer_id, created_at);
`;

// Nummerierte, idempotente Schritte für spätere ALTER TABLE. Schritt 1 ist das Grundschema oben;
// jeder weitere Schritt hängt hier an und wird nur ausgeführt, wenn seine Nummer noch fehlt.
const MIGRATIONS = [
  { version: 1, up: (db) => db.exec(SCHEMA) },
  // Anbindung an den zentralen Kundenstamm (customers-sync.js, siehe docs/module/customers.md).
  // central_id/number/active/central_version sind additiv (ADD COLUMN), wie dort vorgegeben.
  // central_id bekommt statt einer Inline-UNIQUE-Klausel einen eigenen Unique-Index: SQLite
  // erlaubt UNIQUE nicht in ALTER TABLE ADD COLUMN, ein Index mit denselben NULL-Regeln ist
  // gleichwertig (mehrere NULL erlaubt, für noch nicht übernommene Zeilen).
  //
  // Befund (siehe Abgabe): sqliteAdapter().insert() aus customers-sync.js schreibt beim Anlegen
  // ausschließlich name/central_id/number/active/central_version. customers.created_at war bisher
  // NOT NULL ohne DEFAULT — ein solches INSERT hätte die Zeile nie angelegt (SQLite-Fehler). Die
  // Bibliothek bleibt byteidentisch (customers/test/client-copies.test.js), deshalb wird hier
  // stattdessen die Altspalte NULL-fähig gemacht (ADD/DROP/RENAME, SQLite kennt kein ALTER COLUMN
  // SET DEFAULT); bestehende Werte bleiben über eine Zwischenspalte erhalten. Die Anlegen-Route
  // setzt created_at für neue, über den Kundenstamm angelegte Kunden danach selbst.
  {
    version: 2,
    up: (db) => {
      db.exec(`
        ALTER TABLE customers ADD COLUMN central_id TEXT;
        ALTER TABLE customers ADD COLUMN number TEXT;
        ALTER TABLE customers ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE customers ADD COLUMN central_version INTEGER;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_central_id ON customers(central_id);
      `);
      db.exec(`ALTER TABLE customers ADD COLUMN created_at_tmp INTEGER;`);
      db.exec(`UPDATE customers SET created_at_tmp = created_at;`);
      db.exec(`ALTER TABLE customers DROP COLUMN created_at;`);
      db.exec(`ALTER TABLE customers RENAME COLUMN created_at_tmp TO created_at;`);
    },
  },
  // „Aus doku übernehmen" (Paket K, 2026-09-24, docs/module/emergency.md „doku-Übernahme"):
  // Kontakte/Systeme, die aus einer doku-Faktenübernahme stammen, tragen ihren doku-Schlüssel
  // (source_key, eindeutig je Kunde — Grundlage für die Vorschau: ein erneuter Abgleich erkennt an
  // ihm, ob ein Eintrag schon da ist, statt Dubletten anzulegen) und einen Rückverweis auf doku
  // (source_url). doku_import_state hält je Kunde die Prüfsumme und den Zeitpunkt der letzten
  // Übernahme für den Aktualitäts-Hinweis (lib/doku-import.js).
  {
    version: 3,
    up: (db) => {
      db.exec(`
        ALTER TABLE contacts ADD COLUMN source_key TEXT NOT NULL DEFAULT '';
        ALTER TABLE contacts ADD COLUMN source_url TEXT NOT NULL DEFAULT '';
        ALTER TABLE systems ADD COLUMN source_key TEXT NOT NULL DEFAULT '';
        ALTER TABLE systems ADD COLUMN source_url TEXT NOT NULL DEFAULT '';
        CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_source ON contacts(customer_id, source_key) WHERE source_key <> '';
        CREATE UNIQUE INDEX IF NOT EXISTS idx_systems_source ON systems(customer_id, source_key) WHERE source_key <> '';
        CREATE TABLE IF NOT EXISTS doku_import_state (
          customer_id INTEGER PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
          checksum TEXT NOT NULL DEFAULT '',
          imported_at INTEGER,
          imported_by TEXT NOT NULL DEFAULT ''
        );
      `);
    },
  },
  // Tiefe-Runde 2026-09-26 (Pakete E1/E2), nur ADD COLUMN und neue Tabellen:
  //   - revisions.entity/entity_id/before_json/after_json: Änderungsprotokoll mit alten und neuen
  //     Werten (Alteinträge behalten nur ihren Satz, die neuen Spalten bleiben dort NULL).
  //   - handbook_releases: festgeschriebene Freigaben (Inhalt als JSON + SHA-256, Prüfsumme des
  //     Inhalts zum Vergleich mit dem aktuellen Stand). Kein UNIQUE(customer_id, version_no): eine
  //     Kundenzusammenführung hängt die Freigaben beider Kunden an einen (customers-sync refs).
  //   - doku_import_keys: übernommener doku-Stand je Eintrag (Hinweis „N Änderungen offen“).
  //   - reminder_log: welche Sammelmail schon verschickt wurde (einmal je Monat).
  {
    version: 4,
    up: (db) => {
      db.exec(`
        ALTER TABLE revisions ADD COLUMN entity TEXT NOT NULL DEFAULT '';
        ALTER TABLE revisions ADD COLUMN entity_id INTEGER;
        ALTER TABLE revisions ADD COLUMN before_json TEXT;
        ALTER TABLE revisions ADD COLUMN after_json TEXT;
        CREATE TABLE IF NOT EXISTS handbook_releases (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          version_no INTEGER NOT NULL,
          version_label TEXT NOT NULL,
          approved_by TEXT NOT NULL,
          approved_on TEXT,
          note TEXT NOT NULL DEFAULT '',
          released_by TEXT NOT NULL DEFAULT '',
          released_at INTEGER NOT NULL,
          content_hash TEXT NOT NULL,
          snapshot_json TEXT NOT NULL,
          snapshot_sha256 TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_handbook_releases_customer ON handbook_releases(customer_id, released_at);
        CREATE TABLE IF NOT EXISTS doku_import_keys (
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          key TEXT NOT NULL,
          fingerprint TEXT NOT NULL,
          imported_at INTEGER NOT NULL,
          imported_by TEXT NOT NULL DEFAULT '',
          PRIMARY KEY (customer_id, key)
        );
        CREATE TABLE IF NOT EXISTS reminder_log (
          key TEXT PRIMARY KEY,
          sent_at INTEGER NOT NULL
        );
      `);
    },
  },
  // Review feat/kre-tiefe: Altbestand mit „Freigegeben durch“ (vor der Freigabe-Funktion von Hand
  // eingetragen) bekommt eine Alt-Freigabe mit dem aktuellen Stand und der gespeicherten Version,
  // markiert als „übernommen“ — sonst fiele die Vollständigkeit aller bisher freigegebenen
  // Handbücher mit dem neuen Punkt „Freigabe aktuell“ zurück. Nur Kunden ohne jede Freigabe.
  {
    version: 5,
    up: (db) => {
      const legacy = db
        .prepare(
          `SELECT c.*, m.version AS meta_version, m.approved_by AS meta_approved_by, m.last_reviewed_at AS meta_reviewed
             FROM customers c JOIN handbook_meta m ON m.customer_id = c.id
            WHERE trim(m.approved_by) <> ''
              AND NOT EXISTS (SELECT 1 FROM handbook_releases r WHERE r.customer_id = c.id)`
        )
        .all();
      const insert = db.prepare(
        `INSERT INTO handbook_releases (customer_id, version_no, version_label, approved_by, approved_on, note, released_by, released_at, content_hash, snapshot_json, snapshot_sha256)
         VALUES (?, 1, ?, ?, ?, ?, 'Übernahme', ?, ?, ?, ?)`
      );
      const now = Date.now();
      for (const c of legacy) {
        const customer = { id: c.id, name: c.name, address: c.address };
        // Gleiche Sortierung und Felder wie server.js loadAll() — sonst wiche die Prüfsumme ab.
        const data = {
          contacts: db.prepare("SELECT * FROM contacts WHERE customer_id = ? ORDER BY order_index ASC, id ASC").all(c.id),
          systems: db.prepare("SELECT * FROM systems WHERE customer_id = ? ORDER BY restart_order ASC, id ASC").all(c.id),
          scenarios: db.prepare("SELECT * FROM scenarios WHERE customer_id = ? ORDER BY order_index ASC, id ASC").all(c.id),
          meta: db.prepare("SELECT * FROM handbook_meta WHERE customer_id = ?").get(c.id),
        };
        const approvedOn = c.meta_reviewed ? new Date(c.meta_reviewed).toISOString().slice(0, 10) : null;
        const snapshot = JSON.stringify({
          customer: { name: c.name, address: c.address },
          ...data,
          revisions: [],
          release: { versionNo: 1, versionLabel: c.meta_version || "1.0", approvedBy: c.meta_approved_by, approvedOn, note: "übernommen", releasedBy: "Übernahme", releasedAt: now },
        });
        insert.run(
          c.id, c.meta_version || "1.0", c.meta_approved_by, approvedOn,
          "übernommen — vor der Freigabe-Funktion eingetragen, Stand zum Zeitpunkt der Umstellung",
          now, releases.contentHash({ customer, ...data }), snapshot, releases.sha256(snapshot)
        );
      }
    },
  },
  // Tiefe-Runde portal-inhalte (Audit A5 E3): Schalter „Im Kundenportal zeigen“ je Handbuch,
  // Vorgabe aus. Das Portal zeigt dann ausschließlich die jüngste FREIGEGEBENE Fassung. Rein additiv.
  { version: 6, up: (db) => db.exec("ALTER TABLE handbook_meta ADD COLUMN portal_visible INTEGER NOT NULL DEFAULT 0") },
  // Re-Audit R3 E-R1 (2026-09-26): Alt-Freigaben aus Migration 5 ehrlich kennzeichnen. Sie tragen
  // den Stand ZUM ZEITPUNKT DER UMSTELLUNG, nicht den damals freigegebenen, und wurden von niemandem
  // geprüft. `legacy = 1` → nicht im Kundenportal, nicht „Freigabe aktuell“, in der Oberfläche
  // „übernommen, nicht geprüft“. Die Zeilen selbst (Snapshot, Prüfsumme, version_no) bleiben
  // unverändert; die Versionszählung berücksichtigt künftig die Hauptnummer des Labels
  // (lib/releases.js nextVersionNo), damit die nächste echte Freigabe nicht rückwärts zählt.
  {
    version: 7,
    up: (db) => {
      db.exec("ALTER TABLE handbook_releases ADD COLUMN legacy INTEGER NOT NULL DEFAULT 0");
      db.prepare("UPDATE handbook_releases SET legacy = 1 WHERE released_by = ?").run(releases.LEGACY_RELEASED_BY);
    },
  },
  // Tiefe-Runde emergency-tiefe (Audit S3 E4/E5/E6, BSI 200-4/NIS2), rein additiv:
  //   - systems.backup_interval_hours: Sicherungsintervall, geprüft gegen RPO/RPO-Ziel (BIA).
  //   - notification_profile: Einstufung je Kunde (NIS2-Klasse, KRITIS, Datenschutz-Aufsicht,
  //     Cyberversicherung mit Meldefrist). Eigene id statt customer_id als Primärschlüssel: eine
  //     Kundenzusammenführung (customers-sync refs → UPDATE customer_id) darf nie an einem
  //     Schlüsselkonflikt scheitern; gelesen wird die jüngste Zeile.
  //   - notification_duties: Meldepflicht-Matrix je Kunde (leer = Standard-Matrix aus lib/duties.js;
  //     Spalte trigger_kind statt „trigger“, das ist in SQL ein Schlüsselwort).
  //   - alarm_levels/alarm_chain: Alarmierungsstufen Störung/Notfall/Krise mit Kette aus Kontakten.
  //   - processes/process_systems: Geschäftsprozesse (MTPD, RTO-/RPO-Ziel) ↔ Systeme.
  //   - exercises: Übungen mit Nachweis, optional verknüpft mit einem runbooks-Durchlauf.
  //   - incidents/incident_notifications: Fristen-Uhr und Meldeprotokoll je Vorfall (Vorfall-Modus
  //     in doku). UNIQUE(source, source_ref): eine doku-Vorfallnummer ist stackweit eindeutig.
  {
    version: 8,
    up: (db) => {
      db.exec(`
        ALTER TABLE systems ADD COLUMN backup_interval_hours REAL;
        CREATE TABLE IF NOT EXISTS notification_profile (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          nis2_class TEXT NOT NULL DEFAULT '',
          kritis INTEGER NOT NULL DEFAULT 0,
          dpa_state TEXT NOT NULL DEFAULT '',
          dpa_contact TEXT NOT NULL DEFAULT '',
          insurer TEXT NOT NULL DEFAULT '',
          insurance_policy TEXT NOT NULL DEFAULT '',
          insurance_hotline TEXT NOT NULL DEFAULT '',
          insurance_deadline_hours REAL,
          notes TEXT NOT NULL DEFAULT '',
          updated_at INTEGER,
          updated_by TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_notification_profile_customer ON notification_profile(customer_id, id);
        CREATE TABLE IF NOT EXISTS notification_duties (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          key TEXT NOT NULL,
          label TEXT NOT NULL,
          recipient TEXT NOT NULL DEFAULT '',
          legal_basis TEXT NOT NULL DEFAULT '',
          deadline_hours REAL,
          deadline_rule TEXT NOT NULL DEFAULT '',
          trigger_kind TEXT NOT NULL DEFAULT 'security',
          channel TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          active INTEGER NOT NULL DEFAULT 1,
          order_index INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_notification_duties_customer ON notification_duties(customer_id, order_index);
        CREATE TABLE IF NOT EXISTS alarm_levels (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          level TEXT NOT NULL,
          criteria TEXT NOT NULL DEFAULT '',
          decided_by TEXT NOT NULL DEFAULT '',
          actions TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_alarm_levels_customer ON alarm_levels(customer_id, level);
        CREATE TABLE IF NOT EXISTS alarm_chain (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          level TEXT NOT NULL,
          contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
          order_index INTEGER NOT NULL DEFAULT 0,
          reach_minutes INTEGER,
          note TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_alarm_chain_customer ON alarm_chain(customer_id, level, order_index);
        CREATE TABLE IF NOT EXISTS processes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          owner_contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
          criticality TEXT NOT NULL DEFAULT 'mittel',
          mtpd_hours REAL,
          rto_target_hours REAL,
          rpo_target_hours REAL,
          emergency_operation TEXT NOT NULL DEFAULT '',
          impact_finance INTEGER,
          impact_legal INTEGER,
          impact_reputation INTEGER,
          impact_operations INTEGER,
          notes TEXT NOT NULL DEFAULT '',
          order_index INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_processes_customer ON processes(customer_id, order_index);
        CREATE TABLE IF NOT EXISTS process_systems (
          process_id INTEGER NOT NULL REFERENCES processes(id) ON DELETE CASCADE,
          system_id INTEGER NOT NULL REFERENCES systems(id) ON DELETE CASCADE,
          PRIMARY KEY (process_id, system_id)
        );
        CREATE INDEX IF NOT EXISTS idx_process_systems_system ON process_systems(system_id);
        CREATE TABLE IF NOT EXISTS exercises (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          scenario_id INTEGER REFERENCES scenarios(id) ON DELETE SET NULL,
          kind TEXT NOT NULL DEFAULT 'tabletop',
          title TEXT NOT NULL,
          planned_on TEXT,
          performed_on TEXT,
          participants TEXT NOT NULL DEFAULT '',
          result TEXT NOT NULL DEFAULT '',
          findings TEXT NOT NULL DEFAULT '',
          measures TEXT NOT NULL DEFAULT '',
          measures_due TEXT,
          measures_done INTEGER NOT NULL DEFAULT 0,
          run_id INTEGER,
          run_url TEXT NOT NULL DEFAULT '',
          run_status TEXT NOT NULL DEFAULT '',
          run_progress INTEGER,
          run_checked_at INTEGER,
          created_at INTEGER NOT NULL,
          created_by TEXT NOT NULL DEFAULT '',
          updated_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_exercises_customer ON exercises(customer_id, performed_on);
        CREATE TABLE IF NOT EXISTS incidents (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          source TEXT NOT NULL,
          source_ref TEXT NOT NULL,
          title TEXT NOT NULL DEFAULT '',
          url TEXT NOT NULL DEFAULT '',
          opened_at INTEGER NOT NULL,
          aware_at INTEGER NOT NULL,
          aware_set_by TEXT NOT NULL DEFAULT '',
          aware_set_at INTEGER,
          personal_data TEXT NOT NULL DEFAULT 'unklar',
          significant TEXT NOT NULL DEFAULT 'unklar',
          created_at INTEGER NOT NULL,
          created_by TEXT NOT NULL DEFAULT ''
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_incidents_source ON incidents(source, source_ref);
        CREATE INDEX IF NOT EXISTS idx_incidents_customer ON incidents(customer_id, aware_at);
        CREATE TABLE IF NOT EXISTS incident_notifications (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
          duty_key TEXT NOT NULL,
          outcome TEXT NOT NULL DEFAULT 'gemeldet',
          recipient TEXT NOT NULL DEFAULT '',
          channel TEXT NOT NULL DEFAULT '',
          reference TEXT NOT NULL DEFAULT '',
          note TEXT NOT NULL DEFAULT '',
          reported_at INTEGER NOT NULL,
          reported_by TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          created_by TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_incident_notifications_incident ON incident_notifications(incident_id, reported_at);
      `);
    },
  },
  // Feinschliff A (Tiefe-Audit T1, E11), rein additiv: Lebenszyklus des Vorfalls. doku meldet den
  // Abschluss (closed_at/closed_by). duties_continue = 1: beim Abschluss war noch eine Meldefrist
  // offen und jemand hat bestätigt „Fristen laufen weiter“ — dann bleiben die offenen Fristen in
  // „Heute“; sonst verschwindet der abgeschlossene Vorfall dort.
  {
    version: 9,
    up: (db) => {
      db.exec(`
        ALTER TABLE incidents ADD COLUMN closed_at INTEGER;
        ALTER TABLE incidents ADD COLUMN closed_by TEXT NOT NULL DEFAULT '';
        ALTER TABLE incidents ADD COLUMN duties_continue INTEGER NOT NULL DEFAULT 0;
      `);
    },
  },
  // Feinschliff A (E13), rein additiv: Kontakt aus „Mein Profil“ merkt die Person
  // (source_username); consent_revoked_at = Einwilligung entzogen, Nummern entfernt.
  // revoked_numbers: SHA-256 der entfernten Nummern je Kunde (nie die Nummer selbst) — damit blendet
  // das Kundenportal sie auch aus bereits freigegebenen Fassungen aus (lib/staff-consent.js).
  {
    version: 10,
    up: (db) => {
      db.exec(`
        ALTER TABLE contacts ADD COLUMN source_username TEXT NOT NULL DEFAULT '';
        ALTER TABLE contacts ADD COLUMN consent_revoked_at INTEGER;
        CREATE TABLE IF NOT EXISTS revoked_numbers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          phone_hash TEXT NOT NULL,
          revoked_at INTEGER NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_revoked_numbers_customer ON revoked_numbers(customer_id, phone_hash);
      `);
    },
  },
];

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
}

function openDb(file) {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

let dbInstance = null;
function getDb() {
  if (dbInstance) return dbInstance;
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = openDb(path.join(DATA_DIR, "emergency.sqlite"));
  migrate(db);
  dbInstance = db;
  return db;
}

module.exports = { getDb, migrate, DATA_DIR, MIGRATIONS };
