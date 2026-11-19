// SQLite-Speicher des Kundenstamms: Kunden, Ansprechpartner, Änderungsprotokoll, Tag-Vorschläge
// und die Schlüssel/Wert-Tabelle `meta` (globaler Versionszähler, Nummernkreis-Präfix).
// Zeitstempel sind Unix-Millisekunden.
//
// Der globale Zähler `meta.version` ist das Herzstück der Synchronisation: JEDE Änderung an einem
// Kunden ODER einem Kontakt erhöht ihn um 1 und schreibt den neuen Wert in die geänderte Zeile.
// `GET /api/internal/customers?since=<n>` liefert damit genau die Zeilen mit `version > n` —
// inklusive gelöschter und zusammengeführter (Tombstones), sonst erführe eine App nie, dass ein
// Kunde verschwunden ist.
"use strict";
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const Database = require("better-sqlite3");
const { migrateSqlite } = require("@emha/stack-core/migrate");

const { normalizeName } = require("./normalize");

function dataDir() {
  return process.env.CUSTOMERS_DATA_DIR || "/data";
}

function openDb(file) {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  // lower() von SQLite senkt nur ASCII — „ÄRGER@…" und „ärger@…" wären zwei Adressen, ein Tag
  // „Büro" fände „BÜRO" nicht. lower_u() ist dieselbe Kleinschreibung wie in JS (Tiefe-Audit A4,
  // Befund 7), deterministisch, damit SQLite sie auch in Ausdrucks-Indizes zulässt.
  db.function("lower_u", { deterministic: true }, (v) => (v == null ? null : String(v).toLowerCase()));
  return db;
}

// name_norm steht als eigene Spalte in der Tabelle, weil SQLites lower() nur ASCII kennt:
// lower('Ölmüller') bliebe 'Ölmüller' und der Abgleich ginge für jeden Umlautnamen daneben.
// Geschrieben wird sie ausschließlich über normalizeName() aus lib/normalize.js.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS schema_version (
  version INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  number TEXT UNIQUE,
  name TEXT NOT NULL,
  name_norm TEXT NOT NULL,
  short_name TEXT,
  status TEXT NOT NULL DEFAULT 'aktiv',
  industry TEXT,
  website TEXT,
  email TEXT,
  phone TEXT,
  street TEXT,
  zip TEXT,
  city TEXT,
  country TEXT DEFAULT 'DE',
  vat_id TEXT,
  notes TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  custom_json TEXT NOT NULL DEFAULT '{}',
  origin_app TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  merged_into TEXT,
  version INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_customers_norm ON customers(name_norm);
CREATE INDEX IF NOT EXISTS idx_customers_version ON customers(version);
CREATE INDEX IF NOT EXISTS idx_customers_merged ON customers(merged_into);

CREATE TABLE IF NOT EXISTS contacts (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role TEXT,
  email TEXT,
  phone TEXT,
  mobile TEXT,
  is_primary INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  version INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_contacts_customer ON contacts(customer_id);
CREATE INDEX IF NOT EXISTS idx_contacts_version ON contacts(version);

CREATE TABLE IF NOT EXISTS changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT,
  ts INTEGER NOT NULL,
  actor TEXT,
  app TEXT,
  summary TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_changes_customer ON changes(customer_id, id);

CREATE TABLE IF NOT EXISTS tags (
  name TEXT PRIMARY KEY,
  color TEXT
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);
`;

// Tabellen der Operations Console (Migrationsschritt 3):
//   reconcile_findings — Befunde des Kundenstamm-Abgleichs (Dubletten, Syncfehler, Waisen).
//   events             — Ereignisbasis `stack.event/1`, ANZEIGE-Ebene, kein Audit-Ersatz.
//   console_prefs      — Einstellungen je Nutzer (Favoriten, Zuletzt, aktiver Kunde).
// Der eindeutige Schlüssel der Befunde ist (kind, app, subject_id); `app`/`subject_id` werden
// als '' statt NULL geschrieben, weil SQLite NULLs in einem UNIQUE-Index als verschieden zählt
// und derselbe Befund sonst bei jedem Lauf ein zweites Mal entstünde.
// Zusatzfeld-Definitionen (Migrationsschritt 6, lib/fields.js): Administratoren legen sie in den
// zentralen Einstellungen (settings, Reiter „Werkzeuge") an. Der Schlüssel ist UNIQUE und bleibt ab
// dem Anlegen fest — er steckt als JSON-Schlüssel in customers.custom_json jedes Kunden.
const FIELD_DEFS_SCHEMA = `
CREATE TABLE IF NOT EXISTS field_defs (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  type TEXT NOT NULL,
  options_json TEXT NOT NULL DEFAULT '[]',
  required INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_field_defs_order ON field_defs(sort_order);
`;

const CONSOLE_SCHEMA = `
CREATE TABLE IF NOT EXISTS reconcile_findings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  app TEXT NOT NULL DEFAULT '',
  subject_id TEXT NOT NULL DEFAULT '',
  subject_label TEXT,
  customer_id TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}',
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  resolved_at INTEGER,
  ignored_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_findings_key ON reconcile_findings(kind, app, subject_id);
CREATE INDEX IF NOT EXISTS idx_findings_open ON reconcile_findings(resolved_at, ignored_at, last_seen);
CREATE INDEX IF NOT EXISTS idx_findings_customer ON reconcile_findings(customer_id);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  ts TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  customer_id TEXT,
  actor_kind TEXT, actor_name TEXT,
  subject_type TEXT, subject_id TEXT, subject_label TEXT, subject_url TEXT,
  app TEXT NOT NULL,
  data_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_events_customer_ts ON events(customer_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_events_type_ts ON events(type, id DESC);
CREATE INDEX IF NOT EXISTS idx_events_received ON events(received_at);

CREATE TABLE IF NOT EXISTS console_prefs (
  username TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

const HEUTE_SCHEMA = `
CREATE TABLE IF NOT EXISTS inbox_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  app TEXT NOT NULL,
  event TEXT NOT NULL,
  label TEXT,
  title TEXT NOT NULL,
  body TEXT,
  url TEXT,
  dedupe_key TEXT,
  created_at INTEGER NOT NULL,
  read_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_inbox_user ON inbox_items(username, id DESC);
CREATE INDEX IF NOT EXISTS idx_inbox_unread ON inbox_items(username, read_at);
CREATE INDEX IF NOT EXISTS idx_inbox_created ON inbox_items(created_at);
CREATE UNIQUE INDEX IF NOT EXISTS ux_inbox_dedupe ON inbox_items(username, dedupe_key);

CREATE TABLE IF NOT EXISTS attention_state (
  username TEXT NOT NULL,
  item_id TEXT NOT NULL,
  acked_at INTEGER,
  acked_sig TEXT,
  snoozed_until INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (username, item_id)
);
`;

// Nummerierte, idempotente Schritte für spätere ALTER-Änderungen. Version 1 ist das Grundschema
// oben (CREATE TABLE IF NOT EXISTS), jeder weitere Schritt läuft genau einmal.
const MIGRATIONS = [
  { version: 1, up: () => {} },
  // Papierkorb mit Frist: wann ein Kunde endgültig gelöscht wurde (lib/trash.js). NULL = noch nicht
  // gepurgt, auch wenn er schon länger im Papierkorb (deleted_at) liegt.
  { version: 2, up: (db) => { db.exec("ALTER TABLE customers ADD COLUMN purged_at INTEGER"); } },
  { version: 3, up: (db) => { db.exec(CONSOLE_SCHEMA); } },
  // „Ignorieren" (Mensch) und „erledigt" (automatisch) sind zwei verschiedene Dinge und brauchen
  // zwei Spalten — siehe upsertFinding(). Schritt 3 legt die Spalte bei einer frischen Datenbank
  // schon mit an; dieser Schritt holt sie für Datenbanken nach, die Schritt 3 vorher hatten.
  {
    version: 4,
    up: (db) => {
      const has = db.prepare("SELECT 1 FROM pragma_table_info('reconcile_findings') WHERE name = 'ignored_at'").get();
      if (!has) db.exec("ALTER TABLE reconcile_findings ADD COLUMN ignored_at INTEGER");
      db.exec(`CREATE INDEX IF NOT EXISTS idx_findings_open ON reconcile_findings(resolved_at, ignored_at, last_seen);
               CREATE INDEX IF NOT EXISTS idx_findings_customer ON reconcile_findings(customer_id);`);
    },
  },
  // 2026-09-23: der Kundenkontext entsteht nicht mehr beim bloßen Öffnen einer Kundenseite, sondern
  // nur noch durch eigene Wahl im Kundenchip. Die bis dahin automatisch gemerkten Kunden werden
  // einmal geleert, sonst stünde bei jedem weiter „sein" letzter Kunde oben rechts.
  {
    version: 5,
    up: (db) => {
      db.exec("UPDATE console_prefs SET json = json_set(json, '$.activeCustomer', json('null')) WHERE json_extract(json, '$.activeCustomer') IS NOT NULL");
    },
  },
  // Kundenlogos für PDFs (Ausbau-Playbook 2026-09-24, Paket A, lib/customer-logos.js). Additiv.
  { version: 6, up: (db) => require("./customer-logos").ensureSchema(db) },
  // 2026-09-24: Zusatzfelder im Kundenstamm (Paket D „customers-felder"), Definitionen der
  // Administratoren — Werte stehen weiter in customers.custom_json (das gibt es schon seit dem
  // Grundschema, nur ohne Oberfläche).
  { version: 7, up: (db) => { db.exec(FIELD_DEFS_SCHEMA); } },
  // 2026-09-24: Kundenportal (Spec docs/superpowers/specs/2026-09-24-kundenportal-design.md,
  // Entscheidungen des Betreibers, Schritt 1). Portal je Kunde standardmäßig AUS; Zugang je
  // Kontakt standardmäßig "kein" — ein bestehender Kontakt bekommt also nie stillschweigend
  // Zugriff, nur weil das Portal für seinen Kunden eingeschaltet wird (das setzt die App-Logik
  // beim Einschalten gezielt für den Hauptansprechpartner). Rein additiv.
  {
    version: 8,
    up: (db) => {
      db.exec(`
        ALTER TABLE customers ADD COLUMN portal_enabled INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE contacts ADD COLUMN portal_access TEXT NOT NULL DEFAULT 'none';
      `);
    },
  },
  // Review 2026-09-24, Befund 1 ("Stichtag"): wann das Portal für einen Kunden zum ERSTEN Mal
  // eingeschaltet wurde -- tickets zeigt im Portal nur Tickets ab diesem Zeitpunkt (oder einzeln
  // freigegebene, tickets.portal_visible). Wird beim erneuten Aus-/Einschalten NICHT
  // zurückgesetzt (server.js updateCustomer()), der erste Zeitpunkt bleibt maßgeblich. Kunden, die
  // das Portal schon VOR dieser Migration eingeschaltet hatten, bekommen konservativ den
  // Migrationszeitpunkt als Stichtag -- so werden nie rückwirkend ältere Tickets sichtbar, nur ab
  // jetzt neu entstehende (plus die einzeln freigegebenen).
  {
    version: 9,
    up: (db) => {
      db.exec("ALTER TABLE customers ADD COLUMN portal_enabled_at INTEGER");
      db.prepare("UPDATE customers SET portal_enabled_at = ? WHERE portal_enabled = 1 AND portal_enabled_at IS NULL").run(Date.now());
    },
  },
  // Review 2026-09-24, Befund 9 (DSGVO-Purge): ein gelöschter/endgültig gelöschter Kontakt löst
  // einen Aufruf beim Portal aus (Sitzungen/Token löschen, Prüfprotokoll pseudonymisieren, siehe
  // lib/portal-admin-client.js purge()) -- ist das Portal gerade nicht erreichbar, ging dieser
  // Versuch bisher spurlos verloren (nur ein Log-Eintrag, kein erneuter Versuch). Diese Tabelle
  // hält offene Purges fest, bis sie gelingen; der ohnehin tägliche Aufräumlauf
  // (lib/trash.js schedulePurge) versucht sie erneut (lib/portal-purge-queue.js).
  {
    version: 10,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS pending_portal_purges (
          contact_central_id TEXT PRIMARY KEY,
          created_at INTEGER NOT NULL
        );
      `);
    },
  },
  // Heute-Runde 2026-09-26 (Glocke in der Shell): Posteingang je Nutzer (lib/console/inbox.js) und
  // der Nutzerzustand zu Attention-Einträgen — quittiert/zurückgestellt (lib/console/attention-
  // state.js). Beides ist Anzeige, kein Protokoll; rein additiv, keine bestehende Tabelle berührt.
  // `dedupe_key` darf NULL sein: SQLite zählt NULLs im UNIQUE-Index als verschieden, eine Meldung
  // ohne Schlüssel wird also nie verschluckt.
  { version: 11, up: (db) => { db.exec(HEUTE_SCHEMA); } },
  // Tiefe-Runde 2026-09-26 (customers Pakete 2, 3, 5, 6, 8): rein additiv, keine bestehende Spalte
  // wird umgedeutet.
  //   changes.kind/contact_id/detail_json — Änderungsprotokoll mit Feld-Diff (alt → neu), filterbar
  //     nach Bereich und Ansprechpartner. Alte Einträge bleiben ohne Diff (NULL).
  //   contacts.purged_at/merged_into — DSGVO: ein gelöschter Kontakt wird nach der Papierkorb-Frist
  //     anonymisiert statt hart gelöscht, damit Verweise in anderen Apps auflösbar bleiben
  //     („ehemaliger Kontakt"); merged_into zeigt nach einer Kontakt-Zusammenführung aufs Ziel.
  //   contacts.roles_json/main_roles_json/preferred_channel/availability — Ansprechpartner mit
  //     Rollen, Hauptkontakt je Rolle, bevorzugtem Kanal und Erreichbarkeit.
  //   customers.owner — Zuständiger (Massenaktion „Zuständigen setzen", Filter).
  //   customers.debtor_number … ext_* — Abrechnungsstamm; Debitorennummer je lebendem Kunden
  //     eindeutig (partieller Index, dieselbe Semantik wie ux_customers_norm_live).
  {
    version: 12,
    up: (db) => {
      db.exec(`
        ALTER TABLE changes ADD COLUMN kind TEXT;
        ALTER TABLE changes ADD COLUMN contact_id TEXT;
        ALTER TABLE changes ADD COLUMN detail_json TEXT;
        CREATE INDEX IF NOT EXISTS idx_changes_contact ON changes(contact_id);
        ALTER TABLE contacts ADD COLUMN purged_at INTEGER;
        ALTER TABLE contacts ADD COLUMN merged_into TEXT;
        ALTER TABLE contacts ADD COLUMN roles_json TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE contacts ADD COLUMN main_roles_json TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE contacts ADD COLUMN preferred_channel TEXT;
        ALTER TABLE contacts ADD COLUMN availability TEXT;
        CREATE INDEX IF NOT EXISTS idx_contacts_deleted ON contacts(deleted_at, purged_at);
        ALTER TABLE customers ADD COLUMN owner TEXT;
        ALTER TABLE customers ADD COLUMN debtor_number TEXT;
        ALTER TABLE customers ADD COLUMN billing_name TEXT;
        ALTER TABLE customers ADD COLUMN billing_street TEXT;
        ALTER TABLE customers ADD COLUMN billing_zip TEXT;
        ALTER TABLE customers ADD COLUMN billing_city TEXT;
        ALTER TABLE customers ADD COLUMN billing_country TEXT;
        ALTER TABLE customers ADD COLUMN billing_email TEXT;
        ALTER TABLE customers ADD COLUMN payment_terms_days INTEGER;
        ALTER TABLE customers ADD COLUMN ext_lexoffice_id TEXT;
        ALTER TABLE customers ADD COLUMN ext_sevdesk_id TEXT;
        ALTER TABLE customers ADD COLUMN ext_datev_account TEXT;
        CREATE UNIQUE INDEX IF NOT EXISTS ux_customers_debtor_live ON customers(debtor_number)
          WHERE debtor_number IS NOT NULL AND merged_into IS NULL AND purged_at IS NULL;
      `);
    },
  },
  // Tiefe-Runde portal-inhalte („Mein Profil“ im Kundenportal): der Kontakt schaltet Mail-
  // Benachrichtigungen zu seinen Vorgängen selbst ab. Vorgabe 1 = wie bisher (Mails gehen raus) --
  // für bestehende Kontakte ändert sich nichts. Rein additiv. (Nummer 13: 12 hat customers-tiefe belegt.)
  { version: 13, up: (db) => { db.exec("ALTER TABLE contacts ADD COLUMN portal_notify INTEGER NOT NULL DEFAULT 1"); } },
  // Re-Audit R2, Paket R-C1: Steuerfall je Kunde (NULL = Inland wie bisher). Rein additiv. Der
  // UNIQUE-Index auf das DATEV-Debitorenkonto entsteht NICHT hier, sondern bei jedem Start in
  // ensureDebtorUniqueIndex() — bei vorhandenen Konflikten wird er nicht angelegt, die Konflikte
  // stehen als Befund im Abgleich (statt dass der Dienst wegen Altdaten nicht startet).
  // Tabelle pending_ticket_scrubs (Paket R-T3): Kontakte, deren Anonymisierung tickets noch nicht
  // bestätigt hat (Wiederholung im täglichen Aufräumlauf, wie pending_portal_purges).
  {
    version: 14,
    up: (db) => {
      db.exec(`
        ALTER TABLE customers ADD COLUMN vat_treatment TEXT;
        CREATE TABLE IF NOT EXISTS pending_ticket_scrubs (
          contact_central_id TEXT PRIMARY KEY,
          email_hash TEXT,
          created_at INTEGER NOT NULL
        );
      `);
    },
  },
  // Ereignis-Rückgrat (P2 events, 2026-10-01). Rein additiv:
  //   events.subject_ref   app-übergreifende Kennung emha:<app>:<typ>:<id> (P4)
  //   event_rejects        abgewiesene Ereignisse mit Grund (Schema, Rate), 30 Tage
  //   event_subscriptions  Abonnenten (im Code gesät, lib/console/dispatch.js), kein UI
  //   event_deliveries     Zustellung je (Ereignis, Abonnent) mit Backoff, tot nach 8 Versuchen
  //   event_producers      letzter gemeldeter Outbox-Zustand je Erzeuger + angeforderte Wiederholung
  {
    version: 15,
    up: (db) => {
      db.exec(`
        ALTER TABLE events ADD COLUMN subject_ref TEXT;
        CREATE TABLE IF NOT EXISTS event_rejects (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          app TEXT NOT NULL,
          event_id TEXT,
          type TEXT,
          reason TEXT NOT NULL,
          count INTEGER NOT NULL DEFAULT 1,
          received_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_event_rejects_received ON event_rejects(received_at);
        CREATE INDEX IF NOT EXISTS idx_event_rejects_app ON event_rejects(app, id DESC);
        CREATE TABLE IF NOT EXISTS event_subscriptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          consumer_app TEXT NOT NULL,
          types_json TEXT NOT NULL DEFAULT '["*"]',
          path TEXT NOT NULL,
          active INTEGER NOT NULL DEFAULT 1,
          UNIQUE (consumer_app, path)
        );
        CREATE TABLE IF NOT EXISTS event_deliveries (
          event_id TEXT NOT NULL,
          subscription_id INTEGER NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          next_at INTEGER NOT NULL,
          delivered_at INTEGER,
          dead_at INTEGER,
          last_error TEXT,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (event_id, subscription_id)
        );
        CREATE INDEX IF NOT EXISTS idx_event_deliveries_due ON event_deliveries(subscription_id, delivered_at, dead_at, next_at);
        -- Attention „Ereignisse nicht zugestellt" fragt bei jedem Aufruf nach Toten.
        CREATE INDEX IF NOT EXISTS idx_event_deliveries_dead ON event_deliveries(dead_at) WHERE dead_at IS NOT NULL;
        CREATE TABLE IF NOT EXISTS event_producers (
          app TEXT PRIMARY KEY,
          pending INTEGER NOT NULL DEFAULT 0,
          dead INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          last_dead_at INTEGER,
          reported_at INTEGER NOT NULL,
          retry_requested_at INTEGER,
          dead_since INTEGER
        );
      `);
    },
  },
  // (15 belegt das parallele Paket „Ereignisse".)
  // Paket P7 auto-vorgaenge (2026-10-01): Kundenschalter „Automatische Vorgänge aus Störungen und
  // Alarmen" und „Automatisch schließen bei Entwarnung", Vorgabe beide AN (Nutzerentscheidung) —
  // auch für Bestandskunden. doku, status und tickets lesen sie über
  // GET /api/internal/customers/:id/automation (client/customer-automation.js). Rein additiv.
  {
    version: 16,
    up: (db) => {
      db.exec(`
        ALTER TABLE customers ADD COLUMN auto_tickets INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE customers ADD COLUMN auto_tickets_resolve INTEGER NOT NULL DEFAULT 1;
      `);
    },
  },
  // P9 portal-eins (Welle 3): Abschnittsschalter des Kundenportals je Kunde (lib/portal-sections.js).
  // Vorgabe ALLES AUS -- auch für Bestandskunden mit eingeschaltetem Portal ändert sich nichts.
  // Rein additiv. (Nummer 17 vorab vergeben; 15/16 belegen parallele Pakete.)
  {
    version: 17,
    up: (db) => {
      db.exec(`ALTER TABLE customers ADD COLUMN portal_sections_json TEXT NOT NULL DEFAULT '{"status":false,"files":false}'`);
    },
  },
  // P13 on-offboarding (Welle 4): Ablauf „Kunde einrichten" (Zustand je Schritt, lib/onboarding.js;
  // Schlüssel „abschluss" = Ablauf einmal abgeschlossen) und Export-Pakete der Kundenakte
  // (lib/export-package.js: Datei im Volume, Ablauf 24 h, Zeile bleibt als Nachweis). Rein additiv.
  // (Nummer 18 vorab vergeben.)
  {
    version: 18,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS onboarding_steps (
          customer_id TEXT NOT NULL,
          key TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'done', 'skipped')),
          detail TEXT,
          done_at INTEGER,
          by TEXT,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (customer_id, key)
        );
        CREATE TABLE IF NOT EXISTS export_packages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id TEXT NOT NULL,
          file TEXT NOT NULL UNIQUE,
          bytes INTEGER NOT NULL DEFAULT 0,
          sha256 TEXT,
          manifest_json TEXT,
          created_at INTEGER NOT NULL,
          created_by TEXT,
          expires_at INTEGER NOT NULL,
          deleted_at INTEGER,
          downloads INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_export_packages_customer ON export_packages(customer_id, created_at);
      `);
    },
  },
  // P4 rl-sms-kundengruppen (RMM-Lücken, 2026-10-02): Kundengruppen („Wartungsvertrag Gold“, „Region Süd“).
  // customer_groups: name_norm ist der Dublettenschlüssel (ohne Groß/Klein, wie bei Kunden), color aus dem
  // festen Satz der Tags (lib/groups.js COLORS). customer_group_members: ein Kunde in mehreren Gruppen,
  // PK (Kunde, Gruppe). Jede Änderung erhöht customers.version (lib/groups.js), sonst kommt sie nie in den
  // Sync. Rein additiv. (Nummer 19 hat ein anderes Paket vorab bekommen.)
  {
    version: 20,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS customer_groups (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          name_norm TEXT NOT NULL UNIQUE,
          color TEXT NOT NULL DEFAULT 'grau',
          sort INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS customer_group_members (
          customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          group_id TEXT NOT NULL REFERENCES customer_groups(id) ON DELETE CASCADE,
          PRIMARY KEY (customer_id, group_id)
        );
        CREATE INDEX IF NOT EXISTS idx_customer_group_members_group ON customer_group_members(group_id);
      `);
    },
  },
];

// Befund des Abgleichs anlegen oder auffrischen.
//
// ZWEI SPALTEN, mit Absicht:
//   resolved_at — der Befund trifft gerade nicht mehr zu (closeFinding, automatisch). Er lebt
//                 wieder auf, sobald die Ursache zurückkommt: deshalb setzt der Upsert ihn auf
//                 NULL. Ohne das wäre nach dem ersten „wieder in Ordnung" JEDER weitere
//                 Syncfehler derselben App für immer unsichtbar (Review 1, Befund 1).
//   ignored_at  — ein Mensch hat entschieden, dass ihn das nicht interessiert (etwa: die beiden
//                 ähnlichen Namen sind wirklich zwei Kunden). Diese Entscheidung überlebt jeden
//                 weiteren Lauf, der Upsert fasst die Spalte nicht an.
// „Offen" heißt: resolved_at IS NULL AND ignored_at IS NULL.
function upsertFinding(db, { kind, app = "", subjectId = "", subjectLabel = null, customerId = null, detail = {}, now = Date.now() } = {}) {
  db.prepare(
    `INSERT INTO reconcile_findings (kind, app, subject_id, subject_label, customer_id, detail_json, first_seen, last_seen)
     VALUES (@kind, @app, @subject_id, @subject_label, @customer_id, @detail_json, @now, @now)
     ON CONFLICT(kind, app, subject_id) DO UPDATE SET
       subject_label = excluded.subject_label,
       customer_id = excluded.customer_id,
       detail_json = excluded.detail_json,
       last_seen = excluded.last_seen,
       resolved_at = NULL`
  ).run({
    kind: String(kind),
    app: String(app || ""),
    subject_id: String(subjectId || ""),
    subject_label: subjectLabel == null ? null : String(subjectLabel).slice(0, 200),
    customer_id: customerId || null,
    detail_json: JSON.stringify(detail || {}),
    now,
  });
}

// Dublettenschutz auf DB-Ebene (Architektur Z1). Partiell, damit Tombstones und endgültig
// Gelöschte den Namen freigeben — genau die Semantik, die findByNormalizedName() in JS abbildet.
//
// Läuft bei JEDEM Start, nicht als einmaliger Migrationsschritt: stehen schon Dubletten in der
// Datenbank, wird der Index NICHT angelegt (ein Dienst, der wegen Altdaten nicht startet, ist bei
// echten Kundendaten das schlechtere Übel) und die Dubletten werden als Befund geschrieben. Sind
// sie zusammengeführt, entsteht der Index beim nächsten Start von selbst.
function ensureNameUniqueIndex(db, { now = Date.now() } = {}) {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'ux_customers_norm_live'").get();
  if (exists) return { created: false, duplicates: 0 };
  const dupes = db
    .prepare(
      `SELECT name_norm, COUNT(*) AS n, MIN(id) AS first_id FROM customers
        WHERE merged_into IS NULL AND purged_at IS NULL
        GROUP BY name_norm HAVING COUNT(*) > 1`
    )
    .all();
  if (dupes.length) {
    for (const d of dupes) {
      const rows = db.prepare("SELECT id, name, number FROM customers WHERE name_norm = ? AND merged_into IS NULL AND purged_at IS NULL ORDER BY created_at ASC").all(d.name_norm);
      upsertFinding(db, {
        kind: "dubletten-verdacht",
        app: "customers",
        subjectId: d.name_norm,
        subjectLabel: rows[0] ? rows[0].name : d.name_norm,
        customerId: d.first_id,
        detail: { reason: "gleicher normalisierter Name", candidates: rows.map((r) => ({ id: r.id, name: r.name, number: r.number })) },
        now,
      });
    }
    return { created: false, duplicates: dupes.length };
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS ux_customers_norm_live ON customers(name_norm) WHERE merged_into IS NULL AND purged_at IS NULL");
  return { created: true, duplicates: 0 };
}

// Debitoren eindeutig (Re-Audit R2, Paket R-C1). Der DATEV-Debitor eines Kunden ist sein
// DATEV-Debitorenkonto, sonst die Debitorennummer, sonst die Kundennummer (tickets
// billing-formats datevDebtor). Zwei lebende Kunden mit demselben wirksamen Debitor vermischen die
// Offene-Posten-Liste in DATEV. debtorConflicts() findet solche Gruppen; ensureDebtorUniqueIndex()
// legt bei jedem Start den UNIQUE-Index auf ext_datev_account an, wenn es dort keine Dubletten gibt,
// und schreibt jeden Konflikt als Befund „debitor-konflikt" — nie stilles Überschreiben.
function effectiveDebtor(row) {
  return String(row.ext_datev_account || row.debtor_number || row.number || "").trim().toLowerCase();
}
function debtorConflicts(db) {
  const rows = db.prepare("SELECT id, name, number, debtor_number, ext_datev_account FROM customers WHERE merged_into IS NULL AND purged_at IS NULL").all();
  const groups = new Map();
  for (const r of rows) {
    const key = effectiveDebtor(r);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return [...groups.entries()].filter(([, list]) => list.length > 1).map(([key, list]) => ({ key, customers: list }));
}
function ensureDebtorUniqueIndex(db, { now = Date.now() } = {}) {
  const conflicts = debtorConflicts(db);
  const seen = new Set();
  for (const c of conflicts) {
    seen.add(c.key);
    upsertFinding(db, {
      kind: "debitor-konflikt",
      app: "customers",
      subjectId: c.key,
      subjectLabel: `Debitor ${c.key}`,
      customerId: c.customers[0].id,
      detail: { reason: "gleicher Debitor bei mehreren Kunden", candidates: c.customers.map((r) => ({ id: r.id, name: r.name, number: r.number, debtorNumber: r.debtor_number, datevAccount: r.ext_datev_account })) },
      now,
    });
  }
  // Aufgelöste Konflikte schließen sich von selbst (der Befund lebt wieder auf, wenn er zurückkommt).
  try {
    for (const f of db.prepare("SELECT subject_id FROM reconcile_findings WHERE kind = 'debitor-konflikt' AND resolved_at IS NULL").all()) {
      if (!seen.has(f.subject_id)) db.prepare("UPDATE reconcile_findings SET resolved_at = ? WHERE kind = 'debitor-konflikt' AND subject_id = ?").run(now, f.subject_id);
    }
  } catch { /* ältere Tabelle ohne resolved_at: kein Schließen */ }
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'ux_customers_datev_live'").get();
  if (exists) return { created: false, conflicts: conflicts.length };
  const dupes = db.prepare(
    "SELECT 1 FROM customers WHERE ext_datev_account IS NOT NULL AND merged_into IS NULL AND purged_at IS NULL GROUP BY ext_datev_account HAVING COUNT(*) > 1 LIMIT 1"
  ).get();
  if (dupes) return { created: false, conflicts: conflicts.length };
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS ux_customers_datev_live ON customers(ext_datev_account) WHERE ext_datev_account IS NOT NULL AND merged_into IS NULL AND purged_at IS NULL");
  return { created: true, conflicts: conflicts.length };
}

function migrate(db) {
  db.exec(SCHEMA);
  const applied = new Set(db.prepare("SELECT version FROM schema_version").all().map((r) => r.version));
  const insert = db.prepare("INSERT INTO schema_version (version, applied_at) VALUES (?, ?)");
  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    db.transaction(() => {
      m.up(db);
      insert.run(m.version, Date.now());
    })();
  }
  ensureNameUniqueIndex(db);
  ensureDebtorUniqueIndex(db);
  // MIGRATIONS oben ist eingefroren (Architektur-Review M3): neue Schemaänderungen als Datei in
  // customers/migrations/ (YYYYMMDDHHMM_name.sql|js), siehe docs/betrieb/migrationen.md.
  migrateSqlite(db, { dir: path.join(__dirname, "..", "migrations") });
}

let dbInstance = null;
function getDb() {
  if (dbInstance) return dbInstance;
  const dir = dataDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const db = openDb(path.join(dir, "customers.sqlite"));
  migrate(db);
  dbInstance = db;
  return db;
}

// --- meta ---------------------------------------------------------------------------------------
function getMeta(db, key) {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
  return row ? row.value : null;
}
function setMeta(db, key, value) {
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, String(value));
}

function currentVersion(db) {
  const v = Number(getMeta(db, "version"));
  return Number.isFinite(v) && v > 0 ? v : 0;
}

// Liefert die nächste globale Versionsnummer und schreibt sie zurück. better-sqlite3 arbeitet
// synchron in einem Prozess, deshalb genügt Lesen+Schreiben — aber IMMER innerhalb der
// Transaktion des Aufrufers, sonst könnten Zeile und Zähler auseinanderlaufen.
function nextVersion(db) {
  const v = currentVersion(db) + 1;
  setMeta(db, "version", v);
  return v;
}

function newId() {
  return crypto.randomUUID();
}

// `kind` (kunde|kontakt|abrechnung|felder|portal|system), `contactId` und `diff` ([{ field, label,
// from, to }], lib/changes.js) sind seit Schritt 12 optional dabei. Ohne Diff bleibt detail_json NULL.
function logChange(db, customerId, { actor, app, summary, ts, kind = null, contactId = null, diff = null } = {}) {
  db.prepare("INSERT INTO changes (customer_id, ts, actor, app, summary, kind, contact_id, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(customerId || null, ts || Date.now(), actor || null, app || null, String(summary || "").slice(0, 500),
      kind || null, contactId || null, Array.isArray(diff) && diff.length ? JSON.stringify(diff) : null);
}

// Kunde per normalisiertem Namen. Findet auch inaktive und gelöschte Kunden (die Adoption soll
// einen im Papierkorb liegenden Kunden wiederfinden statt ihn ein zweites Mal anzulegen), aber nie
// einen zusammengeführten (dessen Name gehört jetzt dem Ziel) oder endgültig gelöschten (dessen
// Name ist wieder frei — sein Tombstone bleibt nur fürs Protokoll stehen, siehe lib/trash.js).
function findByNormalizedName(db, name) {
  const norm = normalizeName(name);
  if (!norm) return null;
  const rows = db.prepare("SELECT * FROM customers WHERE name_norm = ? AND merged_into IS NULL AND purged_at IS NULL ORDER BY deleted_at IS NOT NULL ASC, created_at ASC").all(norm);
  return rows[0] || null;
}

module.exports = {
  getDb, openDb, migrate, dataDir, MIGRATIONS,
  getMeta, setMeta, currentVersion, nextVersion, newId, logChange, findByNormalizedName,
  upsertFinding, ensureNameUniqueIndex, ensureDebtorUniqueIndex, debtorConflicts, effectiveDebtor,
};
