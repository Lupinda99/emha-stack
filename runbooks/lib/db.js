// SQLite-Speicher für runbooks: Vorlagen (mit Versionshistorie), Kunden, Durchläufe und deren
// kopierte Schritte. Schema per CREATE TABLE IF NOT EXISTS, spätere Änderungen als nummerierte
// Migrationsschritte in MIGRATIONS (idempotent über schema_version).
const path = require("path");
const fs = require("fs");
const Database = require("better-sqlite3");
const { migrateSqlite } = require("@emha/stack-core/migrate");

const DATA_DIR = process.env.RUNBOOKS_DATA_DIR || "/data";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS schema_version (
  version INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  steps_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  archived INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS template_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id INTEGER NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  steps_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (template_id, version)
);

CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id INTEGER REFERENCES templates(id) ON DELETE SET NULL,
  template_version INTEGER NOT NULL,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  assignee TEXT NOT NULL DEFAULT '',
  due_at INTEGER,
  status TEXT NOT NULL DEFAULT 'offen',
  notes TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  completed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status);
CREATE INDEX IF NOT EXISTS idx_runs_assignee ON runs(assignee);

CREATE TABLE IF NOT EXISTS run_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  required INTEGER NOT NULL DEFAULT 0,
  estimate_minutes INTEGER,
  done INTEGER NOT NULL DEFAULT 0,
  done_by TEXT,
  done_at INTEGER,
  skipped INTEGER NOT NULL DEFAULT 0,
  skip_reason TEXT,
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_run_steps_run ON run_steps(run_id, position);

CREATE TABLE IF NOT EXISTS users_seen (
  username TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  last_seen_at INTEGER NOT NULL
);
`;

// Nummerierte, idempotente Schritte. Schritt 1 ist das Grundschema; spätere ALTER-Schritte werden
// hier angehängt und laufen genau einmal (schema_version merkt sich den Stand).
const MIGRATIONS = [
  { version: 1, up: (db) => db.exec(SCHEMA) },
  {
    // Anbindung an den zentralen Kundenstamm (customers/client/customers-sync.js): die lokale
    // Tabelle wird zu dessen Cache. Nur ADD COLUMN, bestehende Spalten/Zeilen bleiben.
    //
    // `created_at` bleibt NOT NULL ohne eigenen DEFAULT — die generische sqliteAdapter.insert() der
    // Client-Bibliothek schreibt sie trotzdem mit: server.js übergibt dem Adapter
    // `defaults: () => ({ created_at: Date.now() })`, seit die Bibliothek diese Option kennt. Kein
    // Tabellen-Rebuild nötig.
    version: 2,
    up: (db) =>
      db.exec(`
        ALTER TABLE customers ADD COLUMN central_id TEXT;
        ALTER TABLE customers ADD COLUMN number TEXT;
        ALTER TABLE customers ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE customers ADD COLUMN central_version INTEGER;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_central_id ON customers(central_id);
      `),
  },
  {
    // Ops-Console-Runde: verknüpftes Ticket am Durchlauf (`ticket_ref`, freier Text oder Link) und
    // Nachweis-Link je Schritt (`proof_url`) — Anhänge fehlen im Datenmodell, deshalb ein Link statt
    // eines echten Datei-Uploads (kein Fake-Upload).
    version: 3,
    up: (db) =>
      db.exec(`
        ALTER TABLE runs ADD COLUMN ticket_ref TEXT NOT NULL DEFAULT '';
        ALTER TABLE run_steps ADD COLUMN proof_url TEXT NOT NULL DEFAULT '';
      `),
  },
  {
    // Automatisch gestartete Durchläufe (Ausbau-Runde 2026-09-24, Paket J): Zeitplan je Vorlage
    // (monatlich/wöchentlich/quartalsweise/jährlich, siehe lib/schedule.js — dieselbe geprüfte
    // Logik wie tickets/lib/recurring.js), für eine Kundenauswahl statt nur einen Kunden. Regel
    // Ticket-Kategorie → Vorlage separat in `automation_rules`. `runs` bekommt zusätzlich `source`
    // (manual/schedule/ticket) und Rückverweise, damit Oberfläche und Berichte einen automatisch
    // gestarteten Durchlauf von einem von Hand angelegten unterscheiden können.
    version: 4,
    up: (db) =>
      db.exec(`
        CREATE TABLE IF NOT EXISTS schedules (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          template_id INTEGER NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
          interval TEXT NOT NULL,
          weekday INTEGER,
          day_of_month INTEGER,
          month INTEGER,
          assignee TEXT NOT NULL DEFAULT '',
          assignee_kind TEXT NOT NULL DEFAULT 'user',
          active INTEGER NOT NULL DEFAULT 1,
          next_run_at INTEGER NOT NULL,
          created_by TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_schedules_due ON schedules(active, next_run_at);
        CREATE INDEX IF NOT EXISTS idx_schedules_template ON schedules(template_id);

        -- Ein Zeitplan gilt für einen Kunden oder eine Auswahl mehrerer Kunden.
        CREATE TABLE IF NOT EXISTS schedule_customers (
          schedule_id INTEGER NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          PRIMARY KEY (schedule_id, customer_id)
        );

        -- Protokoll "für Zeitplan X, Kunde Y, Fälligkeit Z schon gestartet": UNIQUE sperrt einen
        -- zweiten Durchlauf für dieselbe Fälligkeit, auch wenn der tägliche Job zweimal anläuft
        -- (Neustart, zwei Repliken). run_id bleibt NULL, solange die Zeile nur als "beansprucht"
        -- markiert ist (siehe server.js startScheduledRun) — Anlegen und Markieren laufen in
        -- derselben Transaktion, ein Absturz dazwischen kann also nicht zu einer halben Zeile führen.
        CREATE TABLE IF NOT EXISTS schedule_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          schedule_id INTEGER NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          due_at INTEGER NOT NULL,
          run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL,
          created_at INTEGER NOT NULL,
          UNIQUE (schedule_id, customer_id, due_at)
        );

        -- Kategorie → Vorlage-Regeln (tickets fragt sie über /api/internal/rules ab).
        CREATE TABLE IF NOT EXISTS automation_rules (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          category TEXT NOT NULL,
          template_id INTEGER NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
          active INTEGER NOT NULL DEFAULT 1,
          created_by TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_automation_rules_category ON automation_rules(category);

        ALTER TABLE runs ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';
        ALTER TABLE runs ADD COLUMN schedule_id INTEGER REFERENCES schedules(id) ON DELETE SET NULL;
        ALTER TABLE runs ADD COLUMN ticket_id INTEGER;
        CREATE INDEX IF NOT EXISTS idx_runs_ticket_id ON runs(ticket_id);
      `),
  },
  {
    // Optionales Gerät am Durchlauf (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 2):
    // dasselbe Muster wie ticket_ref oben (Geräteakte lebt in doku, runbooks kennt selbst keine
    // Geräte) -- `device_key` ist der Geräteakte-Schlüssel (g<id>/r<id>), `device_name` der Anzeige-
    // name zum Zeitpunkt der Auswahl (denormalisiert wie template_name/assignee_name an anderer
    // Stelle bereits abgeleitet werden, hier aber direkt gespeichert statt live nachgeschlagen --
    // ein Durchlauf soll auch dann noch zeigen, an welchem Gerät er hing, wenn es in doku später
    // umbenannt oder entfernt wurde).
    version: 5,
    up: (db) =>
      db.exec(`
        ALTER TABLE runs ADD COLUMN device_key TEXT NOT NULL DEFAULT '';
        ALTER TABLE runs ADD COLUMN device_name TEXT NOT NULL DEFAULT '';
        CREATE INDEX IF NOT EXISTS idx_runs_device_key ON runs(customer_id, device_key) WHERE device_key <> '';
      `),
  },
  {
    // Tiefe-Runde 2026-09-26 (R1 + R2). Nur ADD COLUMN/neue Tabelle plus Datenkorrekturen, die
    // ausschließlich per Zeitplan entstandene Durchläufe betreffen:
    //   - schedules.due_days / skip_if_open: Frist je Zeitplan (Vorgabe 7 Tage) und Stapelschutz
    //     (Vorgabe an: kein neuer Durchlauf, solange der vorige desselben Kunden offen ist).
    //   - runs.assignee_group: eine Gruppe als Zuständige — bisher landete der Gruppenname in
    //     runs.assignee und wurde überall wie ein Benutzername behandelt.
    //   - runs.first_completed_at: erster Abschluss, wird nie zurückgesetzt — Grundlage für
    //     „nach Abschluss geändert“.
    //   - schedule_runs.skipped_open_run_id: Termin wurde übersprungen, weil dieser Durchlauf noch
    //     offen war (Protokoll des Stapelschutzes).
    //   - audit_log: unveränderliches Ereignisprotokoll (Schritte, Kopfdaten, Status, Löschen,
    //     Vorlagen/Zeitpläne/Regeln). run_id bewusst ohne Fremdschlüssel: das Protokoll überlebt
    //     auch das Löschen eines Durchlaufs.
    version: 6,
    up: (db) => {
      db.exec(`
        ALTER TABLE schedules ADD COLUMN due_days INTEGER NOT NULL DEFAULT 7;
        ALTER TABLE schedules ADD COLUMN skip_if_open INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE runs ADD COLUMN assignee_group TEXT NOT NULL DEFAULT '';
        ALTER TABLE runs ADD COLUMN first_completed_at INTEGER;
        ALTER TABLE schedule_runs ADD COLUMN skipped_open_run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL;
        CREATE INDEX IF NOT EXISTS idx_runs_schedule_open ON runs(schedule_id, customer_id, status);
        CREATE TABLE IF NOT EXISTS audit_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER,
          step_id INTEGER,
          entity TEXT NOT NULL,
          entity_id INTEGER,
          action TEXT NOT NULL,
          reason TEXT,
          before_json TEXT,
          after_json TEXT,
          actor TEXT NOT NULL DEFAULT '',
          at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_audit_log_run ON audit_log(run_id, at);
        CREATE INDEX IF NOT EXISTS idx_audit_log_entity ON audit_log(entity, entity_id);
      `);
      // Gruppen-Zeitpläne: bisher stand der Gruppenname in runs.assignee. Nur Durchläufe, deren
      // assignee genau dem Gruppennamen ihres Zeitplans entspricht (von Hand umgesetzte bleiben).
      db.exec(`
        UPDATE runs SET assignee_group = assignee, assignee = ''
        WHERE source = 'schedule' AND assignee <> '' AND schedule_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM schedules s WHERE s.id = runs.schedule_id AND s.assignee_kind = 'group' AND s.assignee = runs.assignee);
      `);
      // Bisher entstanden Zeitplan-Durchläufe ohne Frist. Offene bekommen die Vorgabe-Frist ab dem
      // geplanten Termin, damit sie überfällig werden können (erledigte/abgebrochene bleiben).
      db.exec(`
        UPDATE runs SET due_at = (SELECT sr.due_at FROM schedule_runs sr WHERE sr.run_id = runs.id) + 7 * 86400000
        WHERE source = 'schedule' AND due_at IS NULL AND status IN ('offen', 'in_arbeit')
          AND EXISTS (SELECT 1 FROM schedule_runs sr WHERE sr.run_id = runs.id);
      `);
      db.exec(`UPDATE runs SET first_completed_at = completed_at WHERE completed_at IS NOT NULL AND first_completed_at IS NULL;`);
    },
  },
  {
    // Review feat/kre-tiefe: das Protokoll enthält Kundendaten (Snapshots der Schritte) und muss beim
    // endgültigen Löschen eines Kunden mit verschwinden (customers-sync purge, refs in server.js).
    //   - audit_log.customer_id, Altbestand über run_id befüllt (Protokolle gelöschter Durchläufe
    //     haben keinen Durchlauf mehr — für sie bleibt der Kundenbezug leer).
    //   - Trigger: Zeilen sind unveränderlich. Erlaubt ist nur das Umhängen von customer_id
    //     (Kundenzusammenführung, remapRefs) und das Löschen von Zeilen eines Kunden, der lokal
    //     nicht mehr aktiv ist oder fehlt (Purge-Pfad: erst refs, dann der Kunde).
    version: 7,
    up: (db) => {
      db.exec(`
        ALTER TABLE audit_log ADD COLUMN customer_id INTEGER;
        UPDATE audit_log SET customer_id = (SELECT r.customer_id FROM runs r WHERE r.id = audit_log.run_id)
          WHERE run_id IS NOT NULL AND customer_id IS NULL;
        CREATE INDEX IF NOT EXISTS idx_audit_log_customer ON audit_log(customer_id);
        CREATE TRIGGER IF NOT EXISTS audit_log_immutable BEFORE UPDATE ON audit_log
        WHEN NEW.id IS NOT OLD.id OR NEW.run_id IS NOT OLD.run_id OR NEW.step_id IS NOT OLD.step_id
          OR NEW.entity IS NOT OLD.entity OR NEW.entity_id IS NOT OLD.entity_id OR NEW.action IS NOT OLD.action
          OR NEW.reason IS NOT OLD.reason OR NEW.before_json IS NOT OLD.before_json OR NEW.after_json IS NOT OLD.after_json
          OR NEW.actor IS NOT OLD.actor OR NEW.at IS NOT OLD.at
        BEGIN SELECT RAISE(ABORT, 'audit_log ist unveränderlich'); END;
        CREATE TRIGGER IF NOT EXISTS audit_log_no_delete BEFORE DELETE ON audit_log
        WHEN OLD.customer_id IS NULL OR COALESCE((SELECT active FROM customers WHERE id = OLD.customer_id), 0) = 1
        BEGIN SELECT RAISE(ABORT, 'audit_log: Löschen nur beim endgültigen Löschen des Kunden'); END;
      `);
    },
  },
  // Tiefe-Runde portal-inhalte (Audit A5 R10): Wartungsnachweis im Kundenportal. Schalter je
  // Durchlauf, Vorgabe aus; `portal_ref` ist die opake Kennung nach außen (erst beim ersten
  // Einschalten vergeben). Sichtbar nur, solange der Durchlauf „erledigt“ ist. Rein additiv.
  {
    version: 8,
    up: (db) => {
      db.exec(`
        ALTER TABLE runs ADD COLUMN portal_visible INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE runs ADD COLUMN portal_ref TEXT;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_runs_portal_ref ON runs(portal_ref) WHERE portal_ref IS NOT NULL;
      `);
    },
  },
  // Re-Audit R3 R-R1 (2026-09-26): Portal-Freigabe an eine festgeschriebene Fassung binden und den
  // Lösch-Schutz des Protokolls schärfen. Rein additiv (neue Spalten/Tabelle, Trigger ersetzt).
  //   - runs.portal_snapshot: Kundensicht aus dem run_completed-Snapshot zum Zeitpunkt der Freigabe
  //     (lib/portal-nachweis.js portalFromCompletion), portal_sha256 dessen Prüfsumme,
  //     portal_released_at/_by wer wann freigegeben hat. Das Portal liest nur diese Kopie.
  //   - Bestand: sichtbare, aber nicht mehr erledigte Durchläufe verlieren den Schalter (sonst
  //     erschienen sie nach erneutem Abschluss ungeprüft wieder). Sichtbare erledigte übernehmen den
  //     letzten festgeschriebenen Abschlussstand; ohne einen solchen (Abschluss vor dem Protokoll)
  //     werden sie ausgeblendet — beides mit Protokollzeile.
  //   - customer_purge: Merker „dieser Kunde wird gerade endgültig gelöscht“ (server.js setzt ihn in
  //     der Purge-Transaktion). Der Lösch-Trigger erlaubt das Löschen von Protokollzeilen nur noch,
  //     wenn der Kunde fehlt oder gerade endgültig gelöscht wird — NICHT schon im Papierkorb
  //     (active = 0), wie bisher.
  {
    version: 9,
    up: (db) => {
      db.exec(`
        ALTER TABLE runs ADD COLUMN portal_snapshot TEXT;
        ALTER TABLE runs ADD COLUMN portal_sha256 TEXT;
        ALTER TABLE runs ADD COLUMN portal_released_at INTEGER;
        ALTER TABLE runs ADD COLUMN portal_released_by TEXT;
        CREATE TABLE IF NOT EXISTS customer_purge (customer_id INTEGER PRIMARY KEY, at INTEGER NOT NULL);
        DROP TRIGGER IF EXISTS audit_log_no_delete;
        CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
        WHEN OLD.customer_id IS NULL
          OR (EXISTS (SELECT 1 FROM customers WHERE id = OLD.customer_id)
              AND NOT EXISTS (SELECT 1 FROM customer_purge WHERE customer_id = OLD.customer_id))
        BEGIN SELECT RAISE(ABORT, 'audit_log: Löschen nur beim endgültigen Löschen des Kunden'); END;
      `);
      const { portalFromCompletion } = require("./portal-nachweis");
      const now = Date.now();
      const lastCompleted = db.prepare(
        "SELECT after_json FROM audit_log WHERE run_id = ? AND action = 'run_completed' ORDER BY at DESC, id DESC LIMIT 1"
      );
      const release = db.prepare(
        "UPDATE runs SET portal_snapshot = ?, portal_sha256 = ?, portal_released_at = ?, portal_released_by = 'übernommen' WHERE id = ?"
      );
      const hide = db.prepare("UPDATE runs SET portal_visible = 0 WHERE id = ?");
      const log = db.prepare(
        `INSERT INTO audit_log (run_id, entity, entity_id, action, reason, before_json, after_json, actor, at, customer_id)
         VALUES (?, 'run', ?, 'run_portal', ?, '{"portalVisible":true}', ?, 'system', ?, ?)`
      );
      for (const r of db.prepare("SELECT id, status, customer_id FROM runs WHERE portal_visible = 1").all()) {
        let completion = null;
        try {
          completion = JSON.parse((lastCompleted.get(r.id) || {}).after_json || "null");
        } catch {
          completion = null;
        }
        if (r.status === "erledigt" && completion && completion.snapshot) {
          release.run(JSON.stringify(portalFromCompletion(completion)), completion.sha256 || null, now, r.id);
          log.run(r.id, r.id, "Übernahme: Freigabe an den festgeschriebenen Abschlussstand gebunden", JSON.stringify({ portalVisible: true, sha256: completion.sha256 || null }), now, r.customer_id);
        } else {
          hide.run(r.id);
          const why = r.status === "erledigt"
            ? "Übernahme: kein festgeschriebener Abschlussstand — für das Kundenportal neu freigeben"
            : "Übernahme: Durchlauf nicht mehr abgeschlossen — nach Abschluss neu freigeben";
          log.run(r.id, r.id, why, JSON.stringify({ portalVisible: false }), now, r.customer_id);
        }
      }
    },
  },
  // Tiefe-Runde runbooks-tiefe (Audit A5/S3 R3, R4, R6, R7, R8). Rein additiv: neue Spalten mit
  // Vorgabe, neue Tabellen, Indizes — kein Bestand wird umgeschrieben.
  //   - runs.ticket_status_on_complete: Ticket-Status beim Abschluss setzen ('' = nicht ändern).
  //   - run_steps.fields_json/values_json/condition_json/role_group: Formularfelder mit Werten,
  //     Bedingung und Gruppe je Schritt (Kopie aus der Vorlage).
  //   - run_files: hochgeladene Nachweis-Dateien je Schrittfeld (Ablage /data/files/<runId>/<uuid>).
  //   - ticket_outbox: geordnete Rückmeldungen an das verknüpfte Ticket (lib/ticket-feedback.js).
  //   - run_reminders: welche Erinnerung (morgen fällig/überfällig) für welche Frist schon raus ist.
  //   - Indizes für die Liste in SQL (Status + Frist, Kunde, Vorlage).
  {
    version: 10,
    up: (db) => {
      db.exec(`
        ALTER TABLE runs ADD COLUMN ticket_status_on_complete TEXT NOT NULL DEFAULT '';
        ALTER TABLE run_steps ADD COLUMN fields_json TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE run_steps ADD COLUMN values_json TEXT NOT NULL DEFAULT '{}';
        ALTER TABLE run_steps ADD COLUMN condition_json TEXT;
        ALTER TABLE run_steps ADD COLUMN role_group TEXT NOT NULL DEFAULT '';
        CREATE TABLE IF NOT EXISTS run_files (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
          step_id INTEGER NOT NULL REFERENCES run_steps(id) ON DELETE CASCADE,
          field_key TEXT NOT NULL,
          filename TEXT NOT NULL,
          mime TEXT NOT NULL,
          size INTEGER NOT NULL,
          sha256 TEXT NOT NULL,
          path TEXT NOT NULL,
          uploaded_by TEXT,
          uploaded_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_run_files_step ON run_files(step_id, field_key);
        CREATE INDEX IF NOT EXISTS idx_run_files_run ON run_files(run_id);
        CREATE TABLE IF NOT EXISTS ticket_outbox (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER REFERENCES runs(id) ON DELETE CASCADE,
          ticket_id INTEGER NOT NULL,
          kind TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          dedupe_key TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          next_attempt_at INTEGER NOT NULL,
          delivered_at INTEGER,
          failed_at INTEGER,
          last_error TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_ticket_outbox_due ON ticket_outbox(next_attempt_at) WHERE delivered_at IS NULL AND failed_at IS NULL;
        CREATE INDEX IF NOT EXISTS idx_ticket_outbox_run ON ticket_outbox(run_id);
        CREATE TABLE IF NOT EXISTS run_reminders (
          run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
          kind TEXT NOT NULL,
          due_at INTEGER NOT NULL,
          sent_at INTEGER NOT NULL,
          PRIMARY KEY (run_id, kind, due_at)
        );
        CREATE INDEX IF NOT EXISTS idx_runs_status_due ON runs(status, due_at);
        CREATE INDEX IF NOT EXISTS idx_runs_customer ON runs(customer_id);
        CREATE INDEX IF NOT EXISTS idx_runs_template ON runs(template_id);
      `);
    },
  },
  // Offene Punkte aus Automatisierungen (2026-09-29): Regel „Neuer Kunde → Vorlage“ startet für
  // jeden neu angelegten Kunden automatisch einen Durchlauf (z. B. Neukunden-Onboarding). Rein
  // additiv.
  //   - customer_rules: Vorlage, Zuständig (Person/Gruppe), Frist in Tagen, aktiv.
  //   - customer_rule_runs: welcher Kunde für welche Regel schon behandelt ist. run_id = der
  //     gestartete Durchlauf; NULL = Kunde gab es schon beim Anlegen/Wiedereinschalten der Regel,
  //     er bekommt bewusst KEINEN Durchlauf nachträglich. Der Primärschlüssel verhindert
  //     Doppelstarts; mit dem Kunden (endgültiges Löschen) verschwinden auch seine Zeilen.
  {
    version: 11,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS customer_rules (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          template_id INTEGER NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
          assignee TEXT NOT NULL DEFAULT '',
          assignee_kind TEXT NOT NULL DEFAULT 'user',
          due_days INTEGER NOT NULL DEFAULT 14,
          active INTEGER NOT NULL DEFAULT 1,
          created_by TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS customer_rule_runs (
          rule_id INTEGER NOT NULL REFERENCES customer_rules(id) ON DELETE CASCADE,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL,
          at INTEGER NOT NULL,
          PRIMARY KEY (rule_id, customer_id)
        );
        CREATE INDEX IF NOT EXISTS idx_runs_source_status ON runs(source, status);
      `);
    },
  },
];

// Re-Audit R3 R-R1: Protokollzeilen eines Kunden darf nur das ENDGÜLTIGE Löschen entfernen. Der
// Trigger audit_log_no_delete (Migration 9) lässt es nur zu, solange customer_purge den Kunden
// führt — der Merker lebt nur innerhalb der Purge-Transaktion (Papierkorb allein reicht nicht).
// Umhüllt adapter.purge des Kundenstamm-Adapters (lib/customers-sync.js bleibt unverändert).
function withPurgeMarker(db, adapter) {
  const purge = adapter.purge.bind(adapter);
  adapter.purge = (localId) =>
    db.transaction(() => {
      db.prepare("INSERT OR REPLACE INTO customer_purge (customer_id, at) VALUES (?, ?)").run(localId, Date.now());
      purge(localId);
      db.prepare("DELETE FROM customer_purge WHERE customer_id = ?").run(localId);
    })();
  return adapter;
}

function migrate(db) {
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
  const row = db.prepare("SELECT version FROM schema_version LIMIT 1").get();
  let current = row ? row.version : 0;
  let hasRow = Boolean(row);
  const apply = db.transaction((step) => {
    step.up(db);
    if (hasRow) {
      db.prepare("UPDATE schema_version SET version = ?").run(step.version);
    } else {
      db.prepare("INSERT INTO schema_version (version) VALUES (?)").run(step.version);
      hasRow = true;
    }
    current = step.version;
  });
  for (const step of MIGRATIONS) {
    if (step.version > current) apply(step);
  }
  // MIGRATIONS oben ist eingefroren (Architektur-Review M3): neue Schemaänderungen als Datei in
  // runbooks/migrations/ (YYYYMMDDHHMM_name.sql|js), siehe docs/betrieb/migrationen.md.
  migrateSqlite(db, { dir: path.join(__dirname, "..", "migrations") });
  return current;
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
  const db = openDb(path.join(DATA_DIR, "runbooks.sqlite"));
  migrate(db);
  dbInstance = db;
  return db;
}

module.exports = { getDb, migrate, openDb, DATA_DIR, MIGRATIONS, withPurgeMarker };
