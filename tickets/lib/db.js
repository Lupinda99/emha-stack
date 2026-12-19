// SQLite-Speicher für tickets: Kunden, Verträge, Tickets, Kommentare, Zeiteinträge, Verlauf und
// die Liste der gesehenen Nutzer (Zuweisungsliste). Zeitstempel sind Unix-Millisekunden, Datums-
// felder (period_start, renews_at, worked_on) sind ISO-Tage "YYYY-MM-DD" — die vergleicht man als
// Text, ohne Zeitzonenfragen.
const { serviceHeaders, canCall } = require("@emha/stack-core/service-auth");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const Database = require("better-sqlite3");
const { migrateSqlite } = require("@emha/stack-core/migrate");

function dataDir() {
  return process.env.TICKETS_DATA_DIR || "/data";
}

function openDb(file) {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS schema_version (
  version INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  contact_name TEXT,
  contact_email TEXT,
  notes TEXT,
  form_token TEXT UNIQUE,
  form_enabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS contracts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  hours_included REAL,
  period TEXT NOT NULL,
  period_start TEXT NOT NULL,
  renews_at TEXT,
  hourly_rate REAL,
  sla_response_hours TEXT,
  sla_resolve_hours TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_contracts_customer ON contracts(customer_id);

CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number INTEGER NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  contract_id INTEGER REFERENCES contracts(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'neu',
  priority TEXT NOT NULL DEFAULT 'normal',
  category TEXT,
  assignee TEXT,
  reporter_name TEXT,
  reporter_email TEXT,
  source TEXT NOT NULL DEFAULT 'intern',
  due_at INTEGER,
  first_response_at INTEGER,
  resolved_at INTEGER,
  closed_at INTEGER,
  sla_response_due_at INTEGER,
  sla_resolve_due_at INTEGER,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status);
CREATE INDEX IF NOT EXISTS idx_tickets_customer ON tickets(customer_id);
CREATE INDEX IF NOT EXISTS idx_tickets_assignee ON tickets(assignee);

CREATE TABLE IF NOT EXISTS ticket_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  author TEXT NOT NULL,
  body TEXT NOT NULL,
  internal INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comments_ticket ON ticket_comments(ticket_id);

CREATE TABLE IF NOT EXISTS time_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  contract_id INTEGER REFERENCES contracts(id) ON DELETE SET NULL,
  author TEXT NOT NULL,
  minutes INTEGER NOT NULL,
  billable INTEGER NOT NULL DEFAULT 1,
  description TEXT,
  worked_on TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_time_ticket ON time_entries(ticket_id);
CREATE INDEX IF NOT EXISTS idx_time_customer_day ON time_entries(customer_id, worked_on);
CREATE INDEX IF NOT EXISTS idx_time_contract_day ON time_entries(contract_id, worked_on);

CREATE TABLE IF NOT EXISTS ticket_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  actor TEXT,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_ticket ON ticket_events(ticket_id);

CREATE TABLE IF NOT EXISTS users_seen (
  username TEXT PRIMARY KEY,
  name TEXT,
  email TEXT,
  last_seen_at INTEGER NOT NULL
);

-- Ab hier: Erweiterung vom 2026-09-21 (Tags, Kategorien, Vorlagen, Checklisten, Anhänge,
-- E-Mail-Eingang, Beobachter, Benachrichtigungen). Rein additiv; die Tabellen oben bleiben
-- unverändert, damit die bestehende Datenbank ohne Umbau weiterläuft.

-- Schlüssel/Wert-Einstellungen der Verwaltung (Signatur, SLA-Standardwerte). Werte sind Text;
-- strukturierte Werte liegen als JSON darin und werden beim Lesen geparst.
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);

CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  color TEXT NOT NULL DEFAULT 'grau',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ticket_tags (
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (ticket_id, tag_id)
);
CREATE INDEX IF NOT EXISTS idx_ticket_tags_tag ON ticket_tags(tag_id);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ticket_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT,
  priority TEXT NOT NULL DEFAULT 'normal',
  category TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  checklist_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ticket_checklist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  text TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  done_by TEXT,
  done_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_checklist_ticket ON ticket_checklist(ticket_id);

-- path ist relativ zu <TICKETS_DATA_DIR>/attachments (also "<ticketId>/<uuid>"), damit ein
-- verschobenes Datenverzeichnis die Zeilen nicht entwertet.
CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  comment_id INTEGER REFERENCES ticket_comments(id) ON DELETE SET NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  path TEXT NOT NULL,
  uploaded_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachments_ticket ON attachments(ticket_id);
CREATE INDEX IF NOT EXISTS idx_attachments_comment ON attachments(comment_id);

-- Idempotenz und Threading des E-Mail-Verkehrs. direction: "in" (empfangen) oder "out" (gesendet).
-- Eine eingegangene Mail ohne Ticket (Auto-Antwort, Bounce) steht mit ticket_id NULL drin, damit
-- sie beim nächsten Durchlauf nicht erneut geprüft wird.
CREATE TABLE IF NOT EXISTS mail_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id TEXT NOT NULL UNIQUE,
  ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
  comment_id INTEGER REFERENCES ticket_comments(id) ON DELETE SET NULL,
  direction TEXT NOT NULL DEFAULT 'in',
  from_email TEXT,
  subject TEXT,
  outcome TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mail_ticket ON mail_messages(ticket_id, created_at);

CREATE TABLE IF NOT EXISTS ticket_watchers (
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  username TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (ticket_id, username)
);
CREATE INDEX IF NOT EXISTS idx_watchers_user ON ticket_watchers(username);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  ticket_id INTEGER REFERENCES tickets(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  read INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(username, read, created_at);

-- Bremse für die E-Mail an Techniker: höchstens eine Mail je Nutzer, Ticket und Zeitfenster.
CREATE TABLE IF NOT EXISTS notify_throttle (
  username TEXT NOT NULL,
  ticket_id INTEGER NOT NULL,
  last_mail_at INTEGER NOT NULL,
  PRIMARY KEY (username, ticket_id)
);

-- Ab hier: Ausbaustufe 2 vom 2026-09-21 (Board, Massenaktionen, Verknüpfen/Zusammenführen,
-- Wartungspläne, Timer, Berichte, Statuslink, Automatisierungsregeln). Wieder rein additiv.

-- Verknüpfung zweier Tickets. Gerichtet gespeichert (a → b), aber in beide Richtungen angezeigt:
-- "blockiert" liest sich von der Gegenseite als "wird blockiert von", deshalb braucht die Zeile
-- eine Richtung. Der UNIQUE-Index verhindert, dass dieselbe Verknüpfung doppelt entsteht.
CREATE TABLE IF NOT EXISTS ticket_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  a_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  b_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ticket_links_pair ON ticket_links(a_id, b_id, kind);
CREATE INDEX IF NOT EXISTS idx_ticket_links_b ON ticket_links(b_id);

-- Wartungsplan: erzeugt in festem Takt ein Ticket. next_run_at ist der nächste Fälligkeits-
-- zeitpunkt in Millisekunden; der Minutenjob liest ausschließlich diese Spalte, damit ein
-- Neustart keine Fälligkeit verschluckt und ein nachgeholter Lauf keine Dubletten erzeugt.
-- "interval" steht in Anführungszeichen (Klarheit gegenüber SQL-Schlüsselwörtern).
CREATE TABLE IF NOT EXISTS recurring_tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  contract_id INTEGER REFERENCES contracts(id) ON DELETE SET NULL,
  priority TEXT NOT NULL DEFAULT 'normal',
  category TEXT,
  assignee TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  checklist_json TEXT NOT NULL DEFAULT '[]',
  "interval" TEXT NOT NULL,
  weekday INTEGER,
  day_of_month INTEGER,
  next_run_at INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  last_ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_recurring_due ON recurring_tickets(active, next_run_at);

-- Laufende Stoppuhr. Ein Nutzer hat höchstens eine — deshalb ist der Benutzername der
-- Primärschlüssel und ein Start auf einem anderen Ticket löst den vorigen Timer ab.
CREATE TABLE IF NOT EXISTS time_timers (
  username TEXT PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  started_at INTEGER NOT NULL
);

-- Automatisierungsregel. "trigger" ist ein SQL-Schlüsselwort und steht deshalb überall in
-- Anführungszeichen.
CREATE TABLE IF NOT EXISTS automations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  conditions_json TEXT NOT NULL DEFAULT '{}',
  actions_json TEXT NOT NULL DEFAULT '{}',
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

-- Gedächtnis des "inaktiv"-Auslösers: eine Regel greift je Ticket genau einmal. Ohne diese
-- Zeile liefe sie in jedem Minutendurchlauf erneut, bis sich am Ticket etwas ändert.
CREATE TABLE IF NOT EXISTS automation_runs (
  automation_id INTEGER NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  run_at INTEGER NOT NULL,
  PRIMARY KEY (automation_id, ticket_id)
);
`;

// Feste Kundenzeile für Mails, deren Absender zu keinem Kunden passt. Der Name ist die Kennung:
// der spätere Umbau auf den zentralen Kundenstamm findet die Zeile darüber wieder.
const UNASSIGNED_CUSTOMER = "Unzugeordnet";

const DEFAULT_CATEGORIES = ["Störung", "Anfrage", "Änderung", "Projekt"];
const DEFAULT_TEAMS = ["Ad-hoc", "Werkstatt"];

// Nummerierte, idempotente Schritte für spätere ALTER-Änderungen. Version 1 ist das Grundschema
// oben (CREATE TABLE IF NOT EXISTS), jeder weitere Schritt läuft genau einmal.
const MIGRATIONS = [
  { version: 1, up: () => {} },
  // 2026-09-21: Grunddaten der Erweiterung. Nur INSERTs, keine Änderung bestehender Zeilen —
  // die Live-Datenbank behält Kunden, Verträge und Tickets unangetastet.
  {
    version: 2,
    up: (db) => {
      const now = Date.now();
      const insertCategory = db.prepare("INSERT OR IGNORE INTO categories (name, sort_order, active, created_at) VALUES (?, ?, 1, ?)");
      DEFAULT_CATEGORIES.forEach((name, i) => insertCategory.run(name, (i + 1) * 10, now));
      db.prepare("INSERT OR IGNORE INTO customers (name, contact_name, contact_email, notes, form_enabled, created_at) VALUES (?, NULL, NULL, ?, 0, ?)").run(
        UNASSIGNED_CUSTOMER,
        "Sammelkunde für E-Mails, deren Absender zu keinem Kunden passt. Ticket nach der Prüfung auf den richtigen Kunden umhängen.",
        now
      );
    },
  },
  // 2026-09-21: Anbindung an den zentralen Kundenstamm (customers-sync.js). Rein additiv (nur
  // ADD COLUMN, siehe docs/module/customers.md "Integration in sechs Schritten"); central_id ist
  // NICHT inline UNIQUE, weil SQLite das bei ADD COLUMN verbietet — deshalb der separate
  // UNIQUE-Index (der erlaubt trotzdem beliebig viele central_id = NULL, also unadoptierte Zeilen).
  {
    version: 3,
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
  // 2026-09-21 (Ausbaustufe 2): Statuslink für den Melder und die Gerätereferenz am Ticket.
  // Nur ADD COLUMN plus ein Nachtrag der Token für bestehende Tickets — ohne den hätte jedes
  // Altticket keinen Statuslink und die Bestätigungsmail stünde ohne Adresse da.
  {
    version: 4,
    up: (db) => {
      db.exec(`
        ALTER TABLE tickets ADD COLUMN public_token TEXT;
        ALTER TABLE tickets ADD COLUMN device_ref_json TEXT;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_public_token ON tickets(public_token);
      `);
      const rows = db.prepare("SELECT id FROM tickets /* mit Papierkorb: Migration füllt alle Zeilen */ WHERE public_token IS NULL").all();
      const update = db.prepare("UPDATE tickets SET public_token = ? WHERE id = ?");
      for (const row of rows) update.run(newPublicToken(), row.id);
    },
  },
  // 2026-09-22 (Übersicht-Runde, Spec Abschnitt 2): Tickets = Leistungen mit Tätigkeiten. Eine
  // Tätigkeit ist ein erweiterter Zeiteintrag (keine neue Tabelle — Berichte, Kontingente,
  // Nachweis, Rechnungs-CSV, Timer und Zusammenführen laufen unverändert auf time_entries).
  // Neu: Zeitarten als eigene Tabelle, an der Tätigkeit Zeitart, Von–Bis, Ort, interne Notiz,
  // „Betrifft" (Gerät/Benutzer aus doku als Schnappschuss) und wer sie erfasst hat; am Vertrag
  // eine Vorgabe-Zeitart. Altbestand: billable = 1 → AZ0, billable = 0 → AZOB. `billable` bleibt
  // als abgeleitete Spalte stehen, damit bestehende Abfragen (Kontingent-Altpfade, Berichte,
  // „gelöst, nicht abgerechnet") weiter stimmen.
  {
    version: 5,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS activity_types (
          code TEXT PRIMARY KEY,
          label TEXT NOT NULL,
          billable INTEGER NOT NULL DEFAULT 1,
          counts_quota INTEGER NOT NULL DEFAULT 1,
          factor REAL NOT NULL DEFAULT 1,
          round_minutes INTEGER NOT NULL DEFAULT 0,
          color TEXT,
          sort INTEGER NOT NULL DEFAULT 100,
          active INTEGER NOT NULL DEFAULT 1
        );
        ALTER TABLE time_entries ADD COLUMN activity_type TEXT;
        ALTER TABLE time_entries ADD COLUMN started_at TEXT;
        ALTER TABLE time_entries ADD COLUMN ended_at TEXT;
        ALTER TABLE time_entries ADD COLUMN location TEXT NOT NULL DEFAULT 'remote';
        ALTER TABLE time_entries ADD COLUMN internal_note TEXT;
        ALTER TABLE time_entries ADD COLUMN subject_kind TEXT;
        ALTER TABLE time_entries ADD COLUMN subject_ref_json TEXT;
        ALTER TABLE time_entries ADD COLUMN created_by TEXT;
        ALTER TABLE contracts ADD COLUMN default_activity_type TEXT;
        CREATE INDEX IF NOT EXISTS idx_time_activity ON time_entries(activity_type);
      `);
      require("./activity-types").seedDefaults(db);
      db.prepare("UPDATE time_entries SET activity_type = CASE WHEN billable = 1 THEN 'AZ0' ELSE 'AZOB' END WHERE activity_type IS NULL").run();
      db.prepare("UPDATE time_entries SET created_by = author WHERE created_by IS NULL").run();
    },
  },
  // 2026-09-23: Gruppen als Zuständigkeit neben der Person (Warteschlangen „Ad-hoc" und
  // „Werkstatt"). Ein Ticket hat höchstens eine Gruppe und höchstens einen Bearbeiter, beides
  // unabhängig. Rein additiv; ON DELETE SET NULL, damit eine gelöschte Gruppe kein Ticket mitnimmt.
  {
    version: 6,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS teams (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE,
          sort_order INTEGER NOT NULL DEFAULT 100,
          active INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL
        );
        ALTER TABLE tickets ADD COLUMN team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL;
        CREATE INDEX IF NOT EXISTS idx_tickets_team ON tickets(team_id);
      `);
      const now = Date.now();
      const insert = db.prepare("INSERT OR IGNORE INTO teams (name, sort_order, active, created_at) VALUES (?, ?, 1, ?)");
      DEFAULT_TEAMS.forEach((name, i) => insert.run(name, (i + 1) * 10, now));
    },
  },
  // 2026-09-23 (Reisezeit-Runde): Reisezeit ist eine Tätigkeit mit der neuen Zeitart RZ
  // (lib/activity-types.js) — km und Reiseart sind zwei zusätzliche, rein additive Spalten an
  // time_entries. seedDefaults() ist idempotent (INSERT OR IGNORE): eine Datenbank, die RZ schon
  // über Migration 5 bekommen hat (weil DEFAULT_TYPES inzwischen RZ enthält), bleibt unangetastet.
  {
    version: 7,
    up: (db) => {
      db.exec(`
        ALTER TABLE time_entries ADD COLUMN km REAL;
        ALTER TABLE time_entries ADD COLUMN travel_mode TEXT;
      `);
      // Nur RZ nachtragen — seedDefaults() legte auch Standard-Zeitarten wieder an, die ein Admin
      // bewusst gelöscht hat.
      const AT = require("./activity-types");
      AT.seedDefaults(db, { only: ["RZ"] });
    },
  },
  // 2026-09-23: Materialien je Ticket (Vorbild Altsystem Docbee, Block „Materialien"). Kein
  // Artikelstamm — Vorschläge kommen aus den zuletzt benutzten Kombinationen (siehe
  // GET /api/materials/suggest). customer_id ist wie bei time_entries denormalisiert und folgt dem
  // Ticket bei Kundenwechsel/Zusammenführen (server.js). unit_price_cents ist NETTO in Cent und darf
  // NULL sein ("Preis offen") — Geldbeträge nie als Float speichern.
  {
    version: 8,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ticket_materials (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          article_no TEXT,
          quantity REAL NOT NULL,
          unit TEXT NOT NULL DEFAULT 'Stk',
          unit_price_cents INTEGER,
          serial_no TEXT,
          note TEXT,
          used_on TEXT,
          created_by TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_materials_ticket ON ticket_materials(ticket_id);
        CREATE INDEX IF NOT EXISTS idx_materials_customer ON ticket_materials(customer_id);
      `);
    },
  },
  // 2026-09-23: Planung — Termine am Ticket (Vorbild Altsystem „Planungs-Zeiten") und die
  // Wochenansicht nach Technikern. Ein Termin gehört einer Person ODER einer Gruppe (mindestens
  // eins, geprüft in lib/appointments.js). Zeiten als ms seit Epoche wie überall in tickets.
  // Geht das Ticket, gehen seine Termine mit; eine gelöschte Gruppe lässt den Termin stehen.
  {
    version: 9,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ticket_appointments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
          username TEXT,
          team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
          starts_at INTEGER NOT NULL,
          ends_at INTEGER NOT NULL,
          location TEXT NOT NULL DEFAULT 'vor_ort',
          note TEXT,
          status TEXT NOT NULL DEFAULT 'geplant',
          created_by TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_appointments_start ON ticket_appointments(starts_at);
        CREATE INDEX IF NOT EXISTS idx_appointments_user ON ticket_appointments(username, starts_at);
        CREATE INDEX IF NOT EXISTS idx_appointments_ticket ON ticket_appointments(ticket_id);
      `);
    },
  },
  // 2026-09-23: Einsatzprotokoll (Vorbild Altsystem Docbee, „Protokoll anlegen"). Unveränderlicher
  // Schnappschuss eines Einsatzes (content_json) samt Kundenunterschrift als PNG (darf NULL sein =
  // „ohne Unterschrift"). Nummer fortlaufend je Ticket, nie wiederverwendet (lib/protocols.js).
  // Keine eigene customer_id: hängt über ON DELETE CASCADE am Ticket (wie ticket_checklist).
  {
    version: 10,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ticket_protocols (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
          number INTEGER NOT NULL,
          work_date TEXT NOT NULL,
          technician TEXT,
          content_json TEXT NOT NULL,
          signer_name TEXT,
          signature_png BLOB,
          signed_at INTEGER,
          created_by TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_protocols_ticket_number ON ticket_protocols(ticket_id, number);
      `);
    },
  },
  // 2026-09-23: Gespeicherte Ansichten der Ticketliste je Benutzer (lib/saved-views.js). Vorher
  // lagen sie in den Console-Prefs bzw. im Browser — jetzt geräteübergreifend hier. `owner` ist der
  // Authentik-Benutzername, `query` die Filterkombination als JSON (nur bekannte Schlüssel).
  {
    version: 11,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS saved_views (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          owner TEXT NOT NULL,
          name TEXT NOT NULL,
          query TEXT NOT NULL DEFAULT '{}',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (owner, name)
        );
      `);
    },
  },
  // 2026-09-23: Textvorlagen für Antworten an den Melder ('reply') und Tätigkeitsbeschreibungen
  // ('activity'), für alle Nutzer sichtbar (lib/text-templates.js). Nicht zu verwechseln mit den
  // Ticket-Vorlagen (ticket_templates), die ein ganzes neues Ticket vorbelegen.
  {
    version: 12,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS text_templates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL CHECK (kind IN ('reply','activity')),
          title TEXT NOT NULL,
          body TEXT NOT NULL,
          created_by TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_text_templates_kind ON text_templates(kind);
      `);
    },
  },
  // 2026-09-24 (Ausbau-Playbook Paket B "know-aus-ticket"): "Als Wissensartikel übernehmen" im
  // Mehr-Menü eines gelösten/geschlossenen Tickets. Nur ADD COLUMN -- ein Ticket verweist auf
  // höchstens EINEN daraus entstandenen know-Eintrag (kein eigenes Verknüpfungstable nötig, siehe
  // ticket_links, das ist für Verknüpfungen zwischen Tickets untereinander). NULL heißt "noch kein
  // Artikel daraus angelegt", die Aktion im Mehr-Menü zeigt dann "Als Wissensartikel übernehmen",
  // sonst "Wissensartikel öffnen" (Link aus know_entry_url).
  {
    version: 13,
    up: (db) => {
      db.exec(`
        ALTER TABLE tickets ADD COLUMN know_entry_id INTEGER;
        ALTER TABLE tickets ADD COLUMN know_entry_url TEXT;
      `);
    },
  },
  // 2026-09-24 (Kundenportal, Spec docs/superpowers/specs/2026-09-24-kundenportal-design.md §8
  // Schritt 1): opake Kennungen statt fortlaufender IDs nach außen (portal_ref, UUIDv4), der
  // Ansprechpartner eines Tickets (contact_central_id — zentrale Kontakt-Id, NICHT automatisch aus
  // dem offenen Formular /f/ gesetzt, siehe lib/portal-internal.js) und ob ein Anhang für den
  // Kunden sichtbar ist (attachments.public, Vorgabe 0 — ein Anhang bleibt intern, bis ein
  // Techniker ihn freigibt; das Freigeben selbst ist Schritt 3). Rein additiv; portal_ref wird für
  // den Bestand sofort nachgetragen, sonst hätte jedes Altticket keine adressierbare Kennung.
  {
    version: 14,
    up: (db) => {
      db.exec(`
        ALTER TABLE tickets ADD COLUMN portal_ref TEXT;
        ALTER TABLE tickets ADD COLUMN contact_central_id TEXT;
        ALTER TABLE attachments ADD COLUMN public INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE attachments ADD COLUMN portal_ref TEXT;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_portal_ref ON tickets(portal_ref);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_attachments_portal_ref ON attachments(portal_ref);
        CREATE INDEX IF NOT EXISTS idx_tickets_contact_central ON tickets(contact_central_id);
      `);
      const tRows = db.prepare("SELECT id FROM tickets /* mit Papierkorb: Migration füllt alle Zeilen */ WHERE portal_ref IS NULL").all();
      const tUpdate = db.prepare("UPDATE tickets SET portal_ref = ? WHERE id = ?");
      for (const row of tRows) tUpdate.run(crypto.randomUUID(), row.id);
      const aRows = db.prepare("SELECT id FROM attachments WHERE portal_ref IS NULL").all();
      const aUpdate = db.prepare("UPDATE attachments SET portal_ref = ? WHERE id = ?");
      for (const row of aRows) aUpdate.run(crypto.randomUUID(), row.id);
    },
  },
  // Review 2026-09-24, Befund 1 ("Stichtag"): das Portal zeigt normalerweise nur Tickets ab dem
  // Zeitpunkt, an dem der Kunde das Portal bekommen hat (customers.portal_enabled_at, kommt über
  // den signierten Kontext, siehe lib/portal-internal.js). Dieser Merker hier ist die gezielte
  // AUSNAHME: ein Techniker kann ein einzelnes älteres Ticket trotzdem freigeben (Schalter in der
  // Ticketakte). Rein additiv, Vorgabe 0 (nicht sichtbar).
  {
    version: 15,
    up: (db) => {
      db.exec("ALTER TABLE tickets ADD COLUMN portal_visible INTEGER NOT NULL DEFAULT 0;");
    },
  },
  // 2026-09-24 (Kundenportal Schritt 3, Spec §8): die vom Betreiber freigegebene, kurze
  // Kategorienliste fürs Portal-Formular — ein Kontakt soll nicht aus allen internen Kategorien
  // wählen (die können sehr techniklastig sein), sondern nur aus den hier markierten. Additiv,
  // Vorgabe 0 (keine Kategorie ist automatisch im Portal wählbar — ein Techniker markiert bewusst).
  {
    version: 16,
    up: (db) => {
      db.exec("ALTER TABLE categories ADD COLUMN portal_visible INTEGER NOT NULL DEFAULT 0;");
    },
  },
  // 2026-09-24 (Kundenportal Schritt 3): ein Kommentar braucht eine eigene Herkunftsmarkierung,
  // damit lib/portal-internal.js einen Kontakt-Verfasser (Autor = lesbarer Kontaktname, siehe
  // POST /tickets/:ref/replies) nie mit einem Mitarbeiter verwechselt — die bisherige Heuristik in
  // senderLabel() ("kein @, nicht 'melder' ⇒ Mitarbeiter") hätte sonst jede Portal-Antwort als
  // Mitarbeiterantwort ausgegeben. Additiv, NULL für allen Bestand (unverändertes Verhalten).
  {
    version: 17,
    up: (db) => {
      db.exec("ALTER TABLE ticket_comments ADD COLUMN origin TEXT;");
    },
  },
  // Review 2026-09-24, Befund 2+8: "Sie" braucht mehr als "kein @, nicht 'melder'" -- ein
  // Portal-Kommentar trägt jetzt die zentrale Kontakt-Id seines Verfassers mit. Damit kann
  // server.js (senderLabel() am öffentlichen Statuslink /t/) unterscheiden, ob DIESER Kontakt der
  // Melder ist ("Sie") oder ein anderer Kontakt derselben Firma ("Weitere Person") -- und die
  // Mitarbeiter-Oberfläche kann einen Portal-Kommentar unabhängig von Farbe mit dem Wort "über
  // Kundenportal" kennzeichnen. Additiv, NULL für allen Bestand (unverändertes Verhalten).
  {
    version: 18,
    up: (db) => {
      db.exec("ALTER TABLE ticket_comments ADD COLUMN origin_contact_id TEXT;");
    },
  },
  // Tiefe-Audit A4 (portal, Befund 1): ein Ticket lässt sich für den Kunden VERBERGEN -- das wirkt
  // vor Stichtag und Einzelfreigabe (lib/portal-internal.js VISIBLE_SQL, lib/portal-link.js).
  // Additiv, 0 für allen Bestand (unverändertes Verhalten).
  {
    version: 19,
    up: (db) => {
      db.exec("ALTER TABLE tickets ADD COLUMN portal_hidden INTEGER NOT NULL DEFAULT 0;");
    },
  },
  // Tiefe-Audit A3, Paket 3 (Vertragsmodell für Geld): Beträge in ganzen Cent statt Euro-REAL,
  // Pauschale je Periode, eigener Mehrstundensatz, Steuersatz (Basispunkte, 1900 = 19 %), Artikel
  // für den Buchhaltungsexport und der Kontingent-Übertrag (Vorgabe aus). Rein additiv:
  // hourly_rate bleibt als Abbild stehen (alte Leser, Rückschritt), hourly_rate_cents wird aus ihm
  // übernommen.
  {
    version: 20,
    up: (db) => {
      db.exec(`
        ALTER TABLE contracts ADD COLUMN hourly_rate_cents INTEGER;
        ALTER TABLE contracts ADD COLUMN period_fee_cents INTEGER;
        ALTER TABLE contracts ADD COLUMN overage_rate_cents INTEGER;
        ALTER TABLE contracts ADD COLUMN tax_rate_bp INTEGER NOT NULL DEFAULT 1900;
        ALTER TABLE contracts ADD COLUMN billing_article TEXT;
        ALTER TABLE contracts ADD COLUMN quota_carryover INTEGER NOT NULL DEFAULT 0;
        UPDATE contracts SET hourly_rate_cents = CAST(ROUND(hourly_rate * 100) AS INTEGER) WHERE hourly_rate IS NOT NULL;
      `);
    },
  },
  // Tiefe-Audit A3, Paket 5: SLA-Pause bei „wartet auf Kunde" als Schalter je Vertrag (Vorgabe aus
  // — bestehende Verträge verhalten sich unverändert). tickets.sla_paused_at = Beginn der laufenden
  // Pause, sla_paused_ms = Summe der abgeschlossenen Pausen (für Neuberechnungen der Fristen).
  {
    version: 21,
    up: (db) => {
      db.exec(`
        ALTER TABLE contracts ADD COLUMN sla_pause_waiting INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE tickets ADD COLUMN sla_paused_at INTEGER;
        ALTER TABLE tickets ADD COLUMN sla_paused_ms INTEGER NOT NULL DEFAULT 0;
      `);
    },
  },
  // Tiefe-Audit A3, Paket 1: Abrechnungsläufe. Ein Lauf ist erst Entwurf (nichts markiert), dann
  // festgeschrieben (Laufnummer, Prüfsumme, unveränderlicher Snapshot, Quellen tragen
  // billing_run_id und sind gesperrt), optional übertragen, und nur mit Grund stornierbar (Quellen
  // wieder frei, der Lauf bleibt als „storniert" sichtbar).
  // GoBD (Nutzerentscheidung 2026-09-26): festgeschriebene Läufe bleiben als Snapshot erhalten, auch
  // wenn der Kunde später endgültig gelöscht wird — deshalb heißt die Kundenspalte bewusst
  // customer_ref (kein Fremdschlüssel, NICHT in VIS.CUSTOMER_REFS) und der Kunde steht zusätzlich
  // im Snapshot (customer_json). Nur Rohdaten (Zeiten, Material) verschwinden beim Purge; die
  // Positionen des Laufs haben deshalb auch keinen Fremdschlüssel auf ihre Quelle.
  {
    version: 22,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS billing_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_no TEXT UNIQUE,
          customer_ref INTEGER,
          customer_json TEXT NOT NULL,
          period_from TEXT NOT NULL,
          period_to TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'entwurf',
          template_id TEXT,
          template_json TEXT,
          net_cents INTEGER NOT NULL DEFAULT 0,
          minutes_billed INTEGER NOT NULL DEFAULT 0,
          taxes_json TEXT NOT NULL DEFAULT '[]',
          warnings_json TEXT NOT NULL DEFAULT '[]',
          content_sha256 TEXT,
          snapshot_json TEXT,
          external_id TEXT,
          external_url TEXT,
          transferred_by TEXT,
          transferred_at INTEGER,
          exported_by TEXT,
          exported_at INTEGER,
          created_by TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          finalized_by TEXT,
          finalized_at INTEGER,
          cancelled_by TEXT,
          cancelled_at INTEGER,
          cancel_reason TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_billing_runs_customer ON billing_runs(customer_ref, period_from);
        CREATE INDEX IF NOT EXISTS idx_billing_runs_status ON billing_runs(status, period_to);
        CREATE TABLE IF NOT EXISTS billing_run_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id INTEGER NOT NULL REFERENCES billing_runs(id) ON DELETE CASCADE,
          position INTEGER NOT NULL,
          kind TEXT NOT NULL,
          source_table TEXT,
          source_id INTEGER,
          source_key TEXT,
          ticket_id INTEGER,
          ticket_number INTEGER,
          contract_id INTEGER,
          contract_name TEXT,
          day TEXT,
          text TEXT NOT NULL,
          detail_json TEXT NOT NULL DEFAULT '{}',
          minutes INTEGER,
          qty_milli INTEGER NOT NULL,
          unit TEXT NOT NULL,
          unit_price_cents INTEGER,
          amount_cents INTEGER,
          tax_rate_bp INTEGER NOT NULL DEFAULT 1900,
          article_ref TEXT,
          mode TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_billing_items_run ON billing_run_items(run_id, position);
        CREATE INDEX IF NOT EXISTS idx_billing_items_key ON billing_run_items(source_key);
        ALTER TABLE time_entries ADD COLUMN billing_run_id INTEGER;
        ALTER TABLE ticket_materials ADD COLUMN billing_run_id INTEGER;
        CREATE INDEX IF NOT EXISTS idx_time_billing_run ON time_entries(billing_run_id);
        CREATE INDEX IF NOT EXISTS idx_materials_billing_run ON ticket_materials(billing_run_id);
      `);
    },
  },
  // Tiefe-Runde, Paket alarm-ticket: Alarme aus status/doku/lookup am Ticket (lib/alerts.js). Eine
  // Zeile je Alarm und Ticket; Dedupe über (source, external_id) + offenes Ticket. Die Sammelticket-
  // Markierung des Sturmschutzes ist eine Zeile mit source = 'sammel'. Kein customer_id (der Kunde
  // steht am Ticket; ein Purge nimmt die Zeilen über ON DELETE CASCADE mit). Rein additiv. Die
  // Kategorie „Alarm" legt erst das erste Alarm-Ticket an (lib/alerts.js), nicht die Migration.
  {
    version: 23,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ticket_alerts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
          source TEXT NOT NULL,
          external_id TEXT NOT NULL,
          grouped INTEGER NOT NULL DEFAULT 0,
          severity TEXT,
          title TEXT NOT NULL,
          ref_label TEXT,
          url TEXT,
          state TEXT NOT NULL DEFAULT 'firing',
          fire_count INTEGER NOT NULL DEFAULT 1,
          first_at INTEGER NOT NULL,
          last_at INTEGER NOT NULL,
          resolved_at INTEGER,
          active INTEGER NOT NULL DEFAULT 1
        );
        CREATE INDEX IF NOT EXISTS idx_ticket_alerts_key ON ticket_alerts(source, external_id);
        -- Höchstens EINE aktive Zeile je Alarm: die neueste. Wird für denselben Alarm ein neues
        -- Ticket nötig (das alte ist erledigt), tritt die alte Zeile zurück (active = 0).
        CREATE UNIQUE INDEX IF NOT EXISTS idx_ticket_alerts_active ON ticket_alerts(source, external_id) WHERE active = 1;
        CREATE INDEX IF NOT EXISTS idx_ticket_alerts_ticket ON ticket_alerts(ticket_id);
        CREATE INDEX IF NOT EXISTS idx_ticket_alerts_first ON ticket_alerts(first_at);
      `);
    },
  },
  // Tiefe-Runde, Paket portal-inhalte: (1) Zufriedenheit nach „Problem gelöst“ im Kundenportal —
  // höchstens EINE Bewertung je Ticket (die erste zählt, eine zweite lehnt der Endpunkt ab), der
  // Kontakt als zentrale Kennung, nie als Name/Adresse. (2) Monatsberichte, die ein Mitarbeiter
  // ausdrücklich fürs Kundenportal freigegeben hat: das PDF wird beim Freigeben FESTGESCHRIEBEN
  // (was der Kunde sieht, ändert sich nicht mehr durch spätere Nachbuchungen); Zurücknehmen löscht
  // die Zeile. `portal_ref` ist eine opake Kennung für den Download (keine fortlaufende Id nach
  // außen). Kein UNIQUE(customer_id, month): beim Zusammenführen zweier Kunden hängt remapRefs()
  // (CUSTOMER_REFS) die Berichte um, ein UNIQUE liefe dort in einen Fehler -- „ein Bericht je Monat“
  // sichert die Freigabe-Route (löschen + einfügen in einer Transaktion). Rein additiv.
  {
    version: 24,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ticket_ratings (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ticket_id INTEGER NOT NULL UNIQUE REFERENCES tickets(id) ON DELETE CASCADE,
          contact_central_id TEXT,
          score INTEGER NOT NULL CHECK (score BETWEEN 1 AND 5),
          comment TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ticket_ratings_created ON ticket_ratings(created_at);
        CREATE TABLE IF NOT EXISTS portal_reports (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          month TEXT NOT NULL,
          portal_ref TEXT NOT NULL UNIQUE,
          file_name TEXT NOT NULL,
          pdf BLOB NOT NULL,
          released_by TEXT,
          released_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_portal_reports_customer ON portal_reports(customer_id, month);
      `);
    },
  },
  // Re-Audit R2 (Paket tickets-geld-sla), rein additiv:
  //   tickets.sla_base_at / sla_base_paused_ms (R-T1) — Basis der Lösungsfrist nach einer
  //     Wiedereröffnung durch den Kunden und die bis dahin angesammelte Pausenzeit. NULL/0 = wie
  //     bisher ab created_at. Jede Neuberechnung (lib/sla.js slaBaseOf) rechnet darauf.
  //   billing_runs.push_started_at / push_started_by (R-T2) — Sperre „wird übertragen": gesetzt
  //     VOR dem Aufruf an settings, solange (höchstens PUSH_LOCK_MS) ist Storno und ein zweites
  //     Übertragen 409. Bleibt bei unklarem Ausgang stehen (läuft dann ab), sonst geleert.
  //   billing_runs.last_export_format (R-T2) — Format des letzten Exports (pdf/csv/datev), damit
  //     die Oberfläche vor einem zweiten Buchhaltungsimport (CSV/DATEV) warnt.
  {
    version: 25,
    up: (db) => {
      db.exec(`
        ALTER TABLE tickets ADD COLUMN sla_base_at INTEGER;
        ALTER TABLE tickets ADD COLUMN sla_base_paused_ms INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE billing_runs ADD COLUMN push_started_at INTEGER;
        ALTER TABLE billing_runs ADD COLUMN push_started_by TEXT;
        ALTER TABLE billing_runs ADD COLUMN last_export_format TEXT;
      `);
    },
  },
  // Nahtstellen R3 (S2-Audit, Bug 1): der letzte BUCHHALTUNGS-Export (CSV/DATEV) eigens, damit ein
  // PDF zum Nachsehen die Warnung vor einem zweiten Import nicht mehr löscht. Altbestand: was als
  // letztes CSV/DATEV exportiert wurde, gilt als Buchhaltungsexport. Nummer 30 (26–29 bleiben frei
  // für parallel laufende Pakete; migrate() geht über die Menge der angewendeten Versionen).
  {
    version: 30,
    up: (db) => {
      db.exec(`
        ALTER TABLE billing_runs ADD COLUMN accounting_exported_at INTEGER;
        ALTER TABLE billing_runs ADD COLUMN accounting_exported_by TEXT;
        UPDATE billing_runs SET accounting_exported_at = exported_at, accounting_exported_by = exported_by
         WHERE last_export_format IN ('csv', 'datev') AND exported_at IS NOT NULL;
      `);
    },
  },
  {
    // Gruppenmitglieder: Voraussetzung für „Meine Gruppen“ in der Navigation-Welle 3. Eine Gruppe
    // kann mehrere Personen haben, eine Person mehrere Gruppen — deshalb eine eigene Zuordnungs-
    // tabelle statt einer Spalte an teams/users_seen.
    version: 31,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS team_members (
          team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
          username TEXT NOT NULL,
          PRIMARY KEY (team_id, username)
        );
        CREATE INDEX IF NOT EXISTS idx_team_members_user ON team_members(username);
      `);
    },
  },
  // 2026-09-29: fest hinterlegte Abrechnungsarten (lib/activity-types.js, BILLING_TYPES_2026_09).
  // Bestehende Kürzel behalten Schlüssel und Abrechnungsregeln, bekommen die neue Bezeichnung;
  // neue kommen dazu; AZN/ANF u. a. werden nur deaktiviert — keine Tätigkeit ändert ihre Zeitart.
  // Die Unterkategorie (Fernwartung, Vor-Ort-Service …) steht in der vorhandenen Spalte
  // time_entries.location und braucht keine Schemaänderung.
  {
    version: 32,
    up: (db) => {
      require("./activity-types").applyBillingTypes2026(db);
    },
  },
  // 2026-09-29: Gruppen sind Zuständige, keine Tags. Ein Tag, der wie eine Gruppe heißt
  // (Altbestand aus dem Import), wird an Tickets ohne Gruppe zur Gruppe; nur dort, wo das Ticket
  // danach genau diese Gruppe hat, entfällt der Tag — hat es schon eine andere Gruppe, bleibt der Tag
  // als Hinweis stehen (keine Information geht verloren). Die Tag-Zeile selbst bleibt; die
  // Oberfläche bietet sie nicht mehr an (server.js groupTagName).
  {
    version: 33,
    up: (db) => {
      const pairs = db.prepare("SELECT tg.id AS tagId, tm.id AS teamId FROM tags tg JOIN teams tm ON tm.name = tg.name COLLATE NOCASE").all();
      const assign = db.prepare("UPDATE tickets SET team_id = ? WHERE team_id IS NULL AND id IN (SELECT ticket_id FROM ticket_tags WHERE tag_id = ?)");
      const unlink = db.prepare("DELETE FROM ticket_tags WHERE tag_id = ? AND ticket_id IN (SELECT id FROM tickets /* mit Papierkorb: Migration räumt alle Zeilen */ WHERE team_id = ?)");
      for (const p of pairs) {
        assign.run(p.teamId, p.tagId);
        unlink.run(p.tagId, p.teamId);
      }
    },
  },
  // 2026-09-29: RMM-Automationen (lib/rmm-rules.js). Gedächtnis je Regel und Gerät: welches Ticket
  // die Regel angelegt hat und seit wann die Bedingung gilt — keine Doppelten, und das Ticket lässt
  // sich automatisch lösen, sobald die Bedingung vorbei ist. device_key ist der doku-Schlüssel
  // (g<id>). Rein additiv.
  {
    version: 34,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS automation_rmm_state (
          automation_id INTEGER NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
          device_key TEXT NOT NULL,
          ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
          device_name TEXT,
          detail TEXT,
          opened_at INTEGER NOT NULL,
          PRIMARY KEY (automation_id, device_key)
        );
        CREATE INDEX IF NOT EXISTS idx_automation_rmm_ticket ON automation_rmm_state(ticket_id);
      `);
    },
  },
  // 2026-09-30: SLA mit Geschäftszeiten und Feiertagen (lib/business-calendar.js, lib/sla.js).
  // contracts.sla_calendar: "business" (Geschäftszeiten) | "24x7". Bestehende Verträge werden hier
  // AUSDRÜCKLICH auf "24x7" gesetzt (Spaltenvorgabe + UPDATE) — sonst änderten sich laufende
  // SLA-Fristen still; neue Verträge bekommen ihren Wert aus der Oberfläche (Vorgabe Geschäftszeiten).
  // contracts.sla_24x7_priorities: JSON-Liste der Prioritäten, die trotz Geschäftszeiten-Vertrag rund
  // um die Uhr laufen (z. B. ["kritisch"]). tickets.sla_calendar: der beim Berechnen der Fristen
  // geltende Modus; NULL (Altbestand) = 24/7, die Fristen bestehender Tickets bleiben unangetastet.
  {
    version: 35,
    up: (db) => {
      db.exec(`
        ALTER TABLE contracts ADD COLUMN sla_calendar TEXT NOT NULL DEFAULT '24x7';
        ALTER TABLE contracts ADD COLUMN sla_24x7_priorities TEXT;
        UPDATE contracts SET sla_calendar = '24x7';
        ALTER TABLE tickets ADD COLUMN sla_calendar TEXT;
      `);
    },
  },
  // 2026-09-30: mehrere Eingangs-Postfächer, Routing-Regeln, gekürzte Zitate (lib/mailboxes.js,
  // lib/mail-quote.js). Nummer 36: die 35 gehört den SLA-Geschäftszeiten. Rein additiv — ohne
  // Postfach-Zeile verhält sich der Mail-Eingang wie vorher. Zugangsdaten nur verschlüsselt
  // (lib/mailbox-secrets.js). `description_full`/`body_full` halten den unveränderten Originaltext,
  // wenn beim Eingang Zitat oder Signatur abgetrennt wurden (`*_folded`).
  {
    version: 36,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS mailboxes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          address TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'imap' CHECK (kind IN ('imap', 'central')),
          imap_host TEXT,
          imap_port INTEGER,
          imap_secure INTEGER NOT NULL DEFAULT 1,
          imap_user TEXT,
          imap_pass_enc TEXT,
          imap_folder TEXT,
          smtp_host TEXT,
          smtp_port INTEGER,
          smtp_secure INTEGER NOT NULL DEFAULT 0,
          smtp_user TEXT,
          smtp_pass_enc TEXT,
          team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
          default_category TEXT,
          default_priority TEXT,
          signature TEXT,
          active INTEGER NOT NULL DEFAULT 1,
          demo INTEGER NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 100,
          last_check_at INTEGER,
          last_check_ok INTEGER,
          last_check_text TEXT,
          last_poll_at INTEGER,
          last_poll_ok INTEGER,
          last_poll_text TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_mailboxes_address ON mailboxes(lower(address));
        CREATE TABLE IF NOT EXISTS mail_rules (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          sort_order INTEGER NOT NULL DEFAULT 100,
          name TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('sender_domain', 'subject_contains')),
          match_value TEXT NOT NULL,
          mailbox_id INTEGER REFERENCES mailboxes(id) ON DELETE CASCADE,
          customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
          team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
          category TEXT,
          priority TEXT,
          active INTEGER NOT NULL DEFAULT 1,
          demo INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        ALTER TABLE tickets ADD COLUMN mailbox_id INTEGER REFERENCES mailboxes(id) ON DELETE SET NULL;
        ALTER TABLE tickets ADD COLUMN description_folded TEXT;
        ALTER TABLE tickets ADD COLUMN description_full TEXT;
        ALTER TABLE ticket_comments ADD COLUMN body_folded TEXT;
        ALTER TABLE ticket_comments ADD COLUMN body_full TEXT;
        ALTER TABLE mail_messages ADD COLUMN mailbox_id INTEGER;
        CREATE INDEX IF NOT EXISTS idx_tickets_mailbox ON tickets(mailbox_id);
      `);
    },
  },
  // 3CX-Anbindung (Lückenanalyse 2026-09-30, Paket 3CX): eine Zeile je 3CX-Anlage mit dem Hash ihres
  // API-Schlüssels (der Klartext wird nie gespeichert) und dem Journal-Verhalten, dazu ein Eintrag
  // je protokolliertem Anruf. dedupe_key verhindert Doppelbuchungen, wenn 3CX einen Bericht wiederholt.
  // suggested_minutes ist NUR ein Vorschlag; erst „Als Tätigkeit buchen“ legt einen Zeiteintrag an.
  {
    version: 37,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS threecx_systems (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          key_hash TEXT NOT NULL UNIQUE,
          key_hint TEXT NOT NULL,
          journal_mode TEXT NOT NULL DEFAULT 'append' CHECK (journal_mode IN ('append', 'append_only', 'new', 'off')),
          journal_missed INTEGER NOT NULL DEFAULT 1,
          journal_unknown TEXT NOT NULL DEFAULT 'log' CHECK (journal_unknown IN ('log', 'ticket')),
          create_contacts INTEGER NOT NULL DEFAULT 0,
          default_customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
          active INTEGER NOT NULL DEFAULT 1,
          demo INTEGER NOT NULL DEFAULT 0,
          last_seen_at INTEGER,
          created_by TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS phone_calls (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          system_id INTEGER REFERENCES threecx_systems(id) ON DELETE SET NULL,
          dedupe_key TEXT NOT NULL UNIQUE,
          direction TEXT NOT NULL,
          call_type TEXT NOT NULL,
          number_raw TEXT NOT NULL,
          number_e164 TEXT,
          contact_central_id TEXT,
          contact_name TEXT,
          customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
          ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
          extension TEXT,
          agent_username TEXT,
          agent_name TEXT,
          duration_s INTEGER NOT NULL DEFAULT 0,
          started_at INTEGER NOT NULL,
          suggested_minutes INTEGER,
          booked_entry_id INTEGER,
          booked_by TEXT,
          booked_at INTEGER,
          result TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_phone_calls_ticket ON phone_calls(ticket_id);
        CREATE INDEX IF NOT EXISTS idx_phone_calls_started ON phone_calls(started_at);
      `);
    },
  },
  // 2026-09-30: KI-Einordnung neuer Tickets (lib/ai-triage.js). Nummer 38: die 37 gehört dem 3CX-Paket.
  // Rein additiv. `ticket_ai_suggestions` hält je Ticket höchstens einen Vorschlag (offen → übernommen /
  // verworfen), `ai_usage` zählt Aufrufe, Fehler, Bremse und Token je voller Stunde (Kosten-Anzeige).
  {
    version: 38,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ticket_ai_suggestions (
          ticket_id INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
          state TEXT NOT NULL DEFAULT 'offen' CHECK (state IN ('offen', 'uebernommen', 'verworfen')),
          suggestion_json TEXT NOT NULL,
          applied_json TEXT NOT NULL DEFAULT '[]',
          model TEXT,
          demo INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          decided_at INTEGER,
          decided_by TEXT
        );
        CREATE TABLE IF NOT EXISTS ai_usage (
          hour INTEGER PRIMARY KEY,
          calls INTEGER NOT NULL DEFAULT 0,
          ok INTEGER NOT NULL DEFAULT 0,
          failed INTEGER NOT NULL DEFAULT 0,
          rejected INTEGER NOT NULL DEFAULT 0,
          throttled INTEGER NOT NULL DEFAULT 0,
          input_tokens INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL DEFAULT 0
        );
      `);
    },
  },
  // 2026-09-30: Disposition (Dispositionstafel, Outlook-Abgleich per ICS-Abo-Link). Nummer 39 laut
  // Vorabvergabe (40 = Preis je Gerät, 41 = Workflows). Rein additiv: je Techniker höchstens ein
  // privater Kalender-Link; der Schlüssel steht nur als SHA-256-Hash hier (Klartext nur im Link).
  {
    version: 39,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ical_feeds (
          username TEXT PRIMARY KEY,
          key_hash TEXT NOT NULL UNIQUE,
          key_hint TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          last_used_at INTEGER
        );
      `);
    },
  },
  // 2026-09-30 (Welle 3): Pauschalen je Gerät/Benutzer (lib/unit-pricing.js). Nummer 40 (39 und 41
  // gehören Disposition und Workflows). Rein additiv. contracts.unit_pricing: JSON-Konfiguration
  // oder NULL. device_counts: je Vertrag und Monat höchstens EINE offene Zählung (Teilindex); mit
  // billing_run_id ist sie an einen festgeschriebenen Lauf gebunden und per Trigger unveränderlich
  // (kein UPDATE, kein DELETE). Bewusst ohne Fremdschlüssel: die Zählliste eines Laufs bleibt, auch
  // wenn Vertrag oder Kunde später gehen (GoBD, wie billing_runs: customer_ref statt customer_id,
  // also nicht in VIS.CUSTOMER_REFS — Purge und Zusammenführung behandelt server.js).
  {
    version: 40,
    up: (db) => {
      db.exec(`
        ALTER TABLE contracts ADD COLUMN unit_pricing TEXT;
        CREATE TABLE IF NOT EXISTS device_counts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_ref INTEGER NOT NULL,
          contract_id INTEGER NOT NULL,
          period_start TEXT NOT NULL,
          period_end TEXT NOT NULL,
          count_day TEXT NOT NULL,
          provisional INTEGER NOT NULL DEFAULT 0,
          demo INTEGER NOT NULL DEFAULT 0,
          source TEXT NOT NULL,
          classes_json TEXT NOT NULL,
          users_json TEXT NOT NULL DEFAULT '{}',
          list_json TEXT NOT NULL DEFAULT '[]',
          content_sha256 TEXT NOT NULL,
          taken_at INTEGER NOT NULL,
          taken_by TEXT,
          billing_run_id INTEGER,
          copied_from INTEGER
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_device_counts_open ON device_counts(contract_id, period_start) WHERE billing_run_id IS NULL;
        CREATE INDEX IF NOT EXISTS idx_device_counts_run ON device_counts(billing_run_id);
        CREATE INDEX IF NOT EXISTS idx_device_counts_customer ON device_counts(customer_ref, period_start);
        CREATE TRIGGER IF NOT EXISTS device_counts_locked_update BEFORE UPDATE ON device_counts
          WHEN OLD.billing_run_id IS NOT NULL
          BEGIN SELECT RAISE(ABORT, 'Gerätezählung ist festgeschrieben und unveränderlich'); END;
        CREATE TRIGGER IF NOT EXISTS device_counts_locked_delete BEFORE DELETE ON device_counts
          WHEN OLD.billing_run_id IS NOT NULL
          BEGIN SELECT RAISE(ABORT, 'Gerätezählung ist festgeschrieben und unveränderlich'); END;
      `);
    },
  },
  // 2026-09-30: Workflow-Automationen (lib/automations.js). Bedingungsgruppen (UND/ODER) und eine
  // Schrittliste statt einer flachen Bedingungsebene. Bestehende Ticket-Regeln werden verlustfrei
  // umgeschrieben: die alte Einzelbedingung wird EINE Gruppe, die alten Aktionsfelder werden Schritte
  // in derselben Reihenfolge, in der sie bisher liefen (Zuständig, Priorität, Tags, Notiz). Das
  // Gedächtnis „Regel lief schon auf diesem Ticket" (automation_runs) bleibt unberührt, damit keine
  // Regel auf alten Tickets neu anläuft. RMM-Regeln bleiben, wie sie sind.
  // automation_log: Protokoll je Ausführung (Regel, Ticket, Ergebnis) für die Regel-Ansicht.
  // automation_delayed: verzögerte Schritte („nach x Minuten, wenn die Bedingung noch gilt").
  {
    version: 41,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS automation_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          automation_id INTEGER NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
          ticket_id INTEGER REFERENCES tickets(id) ON DELETE CASCADE,
          "trigger" TEXT NOT NULL,
          outcome TEXT NOT NULL,
          detail_json TEXT NOT NULL DEFAULT '[]',
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_automation_log_rule ON automation_log(automation_id, id);
        CREATE INDEX IF NOT EXISTS idx_automation_log_ticket ON automation_log(ticket_id);
        CREATE TABLE IF NOT EXISTS automation_delayed (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          automation_id INTEGER NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
          ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
          "trigger" TEXT NOT NULL,
          next_step INTEGER NOT NULL,
          due_at INTEGER NOT NULL,
          created_at INTEGER NOT NULL,
          comment_body TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_automation_delayed_due ON automation_delayed(due_at);
      `);
      const AU = require("./automations");
      const rows = db.prepare('SELECT id, "trigger", conditions_json, actions_json FROM automations').all();
      const update = db.prepare("UPDATE automations SET conditions_json = ?, actions_json = ? WHERE id = ?");
      for (const row of rows) {
        const moved = AU.migrateStored(row.trigger, row.conditions_json, row.actions_json);
        if (moved) update.run(moved.conditionsJson, moved.actionsJson, row.id);
      }
    },
  },
  // 2026-09-30 (Welle 4): Angebote (lib/quotes.js). Nummer 42 laut Vorabvergabe (43 = Projekte,
  // 44 = API/Webhooks). Rein additiv; das Schema steht in lib/quotes.js migrate().
  { version: 42, up: (db) => require("./quotes").migrate(db) },
  // 2026-09-30 (Welle 4): Projekte light (lib/projects.js). Nummer 43 (42 = Angebote, 44 = API).
  // Rein additiv. projects: Kopf mit Budget in Minuten und/oder Cent; quote_id ist ein OPTIONALER
  // Verweis auf ein angenommenes Angebot (bewusst ohne Fremdschlüssel: die Angebote-Tabelle kommt
  // aus einem anderen Paket). project_tasks: einfache Aufgabenliste. tickets.project_id: die
  // Zuordnung; fällt das Projekt weg, bleibt das Ticket stehen (SET NULL).
  {
    version: 43,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS projects (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
          name TEXT NOT NULL,
          description TEXT,
          owner TEXT,
          status TEXT NOT NULL DEFAULT 'geplant' CHECK (status IN ('geplant','aktiv','pausiert','abgeschlossen')),
          start_date TEXT,
          end_date TEXT,
          budget_minutes INTEGER,
          budget_cents INTEGER,
          quote_id INTEGER,
          demo INTEGER NOT NULL DEFAULT 0,
          created_by TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_projects_customer ON projects(customer_id, status);
        CREATE TABLE IF NOT EXISTS project_tasks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          assignee TEXT,
          due_date TEXT,
          done INTEGER NOT NULL DEFAULT 0,
          done_at INTEGER,
          done_by TEXT,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_project_tasks_project ON project_tasks(project_id, sort_order);
        ALTER TABLE tickets ADD COLUMN project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL;
        CREATE INDEX IF NOT EXISTS idx_tickets_project ON tickets(project_id);
      `);
    },
  },
  // Welle 4, Paket „API und Webhooks": API-Schlüssel, Audit, Idempotenz, Webhooks, Zustell-Log
  // (Tabellen in lib/api-db.js, damit diese Datei nur die eine Zeile bekommt).
  { version: 44, up: (db) => require("./api-db").migrate44(db) },
  // Welle 4, Nachprüfung: Angebotsnummer erst beim ersten Versand (Trigger lässt den Entwurfs-
  // Platzhalter genau einmal ersetzen) und Verlauf der Webhook-Verwaltung (wer hat einen fremden
  // Webhook deaktiviert oder gelöscht).
  {
    version: 45,
    up: (db) => {
      require("./quotes").migrate45(db);
      require("./api-db").migrate45(db);
    },
  },
  // 2026-09-30 (Tickets-Leiste, Paket R): Favoriten (Tickets mit Stern), „Zuletzt besucht“ und kleine
  // Einstellungen je Benutzer für die Seitenleiste (lib/user-nav.js). Rein additiv, ohne Fremdschlüssel: ein
  // Eintrag verweist per Text auf die Ticket-ID; die Routen lösen beim Lesen auf und lassen Gelöschtes, Papierkorb
  // und Unsichtbares weg.
  { version: 46, up: (db) => require("./user-nav").migrate46(db) },
  // Ereignis-Rückgrat (P2 events, 2026-10-01): Webhook-Zustellungen aus dem Rückgrat + Relais-Stand.
  { version: 47, up: (db) => require("./api-db").migrate47(db) },
  // (47 belegt das parallele Paket „Ereignisse".)
  // Paket P7 auto-vorgaenge (2026-10-01): Alarmflut je Kunde und Quelle und Stunde (lib/alerts.js,
  // Obergrenze HOURLY_TICKET_CAP). Eine Zeile je (Kunde, Quelle, Stunde in UTC), fortgeschrieben,
  // solange die Flut anhält; die Attention Queue zeigt die jüngste je Kunde und Quelle, solange das
  // Sammelticket offen ist (lib/console.js). Bewusst OHNE UNIQUE-Index: die Tabelle steht in
  // VIS.CUSTOMER_REFS, und das Zusammenführen zweier Kunden hängt ihre Zeilen um — zwei Fluten in
  // derselben Stunde dürfen den Merge nicht scheitern lassen. Rein additiv.
  {
    version: 48,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS alert_floods (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          source TEXT NOT NULL,
          hour_key TEXT NOT NULL,
          alert_count INTEGER NOT NULL DEFAULT 0,
          storm_ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
          first_at INTEGER NOT NULL,
          last_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_alert_floods_key ON alert_floods(customer_id, source, hour_key);
        CREATE INDEX IF NOT EXISTS idx_alert_floods_recent ON alert_floods(last_at);
      `);
    },
  },
  // Paket P8 wissen-aus-ticket (2026-10-01): „Nicht für dieses Ticket" an der Karte „Wissen sichern?"
  // der Ticketakte merkt den Zeitpunkt (ms), ab dem die Karte nicht mehr erscheint. NULL = nicht
  // abgelehnt. Rein additiv; geprüft wird die Spalte, damit ein halb gelaufener Start nichts zerstört.
  {
    version: 49,
    up: (db) => {
      const has = db.prepare("PRAGMA table_info(tickets)").all().some((c) => c.name === "know_dismissed_at");
      if (!has) db.exec("ALTER TABLE tickets ADD COLUMN know_dismissed_at INTEGER;");
    },
  },
  // Paket P10 monatsbericht (2026-10-01): Läufe des automatischen Monatsbericht-Versands
  // (lib/report-runs.js) — der Doppelversand-Schutz steht damit in der Datenbank statt im Speicher.
  // Rein additiv.
  { version: 50, up: (db) => require("./report-runs").migrate50(db) },
  // P16 csat (2026-10-01), rein additiv. Das Portal bewertet seit Migration 24 (ticket_ratings); hier
  // die Lücken: (1) customers.csat_enabled — Schalter je Kunde „Zufriedenheitsabfrage per Mail nach
  // Abschluss“, Vorgabe AUS. (2) ticket_ratings.assignee — der Zuständige zum Zeitpunkt der Bewertung
  // (Auswertung je Techniker, bleibt stabil, wenn das Ticket später umgehängt wird); alte Zeilen
  // bekommen den heutigen Zuständigen nachgetragen. (3) csat_requests — je Ticket höchstens eine
  // Abfrage-Mail (UNIQUE) und je Kontakt eine pro 7 Tage (Index auf contact + sent_at). Bewusst ohne
  // customer_id (hängt über ticket_id an tickets, ON DELETE CASCADE) -- damit gehört die Tabelle nicht
  // in VIS.CUSTOMER_REFS und blockiert kein Zusammenführen. contact_central_id ist nullable: die
  // DSGVO-Anonymisierung (lib/contact-scrub.js) setzt ihn auf NULL. Idempotent (Spalten nur bei Bedarf).
  {
    version: 51,
    up: (db) => {
      const hasColumn = (table, column) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
      if (!hasColumn("customers", "csat_enabled")) db.exec("ALTER TABLE customers ADD COLUMN csat_enabled INTEGER NOT NULL DEFAULT 0");
      if (!hasColumn("ticket_ratings", "assignee")) db.exec("ALTER TABLE ticket_ratings ADD COLUMN assignee TEXT");
      db.exec(`
        UPDATE ticket_ratings SET assignee = (SELECT t.assignee FROM tickets t /* mit Papierkorb: Migration füllt alle Zeilen */ WHERE t.id = ticket_ratings.ticket_id) WHERE assignee IS NULL;
        CREATE TABLE IF NOT EXISTS csat_requests (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ticket_id INTEGER NOT NULL UNIQUE REFERENCES tickets(id) ON DELETE CASCADE,
          contact_central_id TEXT,
          sent_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_csat_requests_contact ON csat_requests(contact_central_id, sent_at);
        CREATE INDEX IF NOT EXISTS idx_csat_requests_sent ON csat_requests(sent_at);
      `);
    },
  },
  // Paket P17 fristen (2026-10-01): Protokoll der Vertragsablauf-Erinnerungen (lib/contract-reminders.js).
  // Eine Zeile je (Vertrag, Stufe 60/30/7, Ablaufdatum): das Datum gehört in den Schlüssel, damit die
  // Stufen nach einer Verlängerung neu laufen — ohne es blockierte die Zeile des Vorjahres jede
  // Erinnerung für immer. Folgt dem Vertrag (ON DELETE CASCADE); alte Zeilen bleiben als Verlauf.
  // Rein additiv.
  {
    version: 52,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS contract_reminder_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          contract_id INTEGER NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
          stage INTEGER NOT NULL,
          renews_at TEXT NOT NULL,
          sent_at INTEGER NOT NULL,
          UNIQUE (contract_id, stage, renews_at)
        );
        CREATE INDEX IF NOT EXISTS idx_contract_reminder_log_contract ON contract_reminder_log(contract_id);
      `);
    },
  },
  // Paket D2 wiederkehrend (2026-10-01): Problem-Tickets mit Einzelfällen (tickets.parent_id, genau
  // eine Ebene, lib/recurrence.js checkParent) und erkannte Muster wiederkehrender Störungen
  // (ticket_recurrences, fortgeschrieben von lib/recurrence.js). Ein gelöschtes Problem-Ticket nimmt
  // seine Einzelfälle nicht mit (SET NULL). ticket_recurrences steht in VIS.CUSTOMER_REFS — deshalb
  // wie alert_floods OHNE UNIQUE-Index: das Zusammenführen zweier Kunden hängt Zeilen um, und zwei
  // gleiche Muster dürfen den Merge nicht scheitern lassen. Rein additiv.
  {
    version: 53,
    up: (db) => {
      db.exec(`
        ALTER TABLE tickets ADD COLUMN parent_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL;
        CREATE INDEX IF NOT EXISTS idx_tickets_parent ON tickets(parent_id);
        CREATE TABLE IF NOT EXISTS ticket_recurrences (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          kind TEXT NOT NULL,
          key TEXT NOT NULL,
          title TEXT NOT NULL,
          category TEXT,
          device_key TEXT,
          count INTEGER NOT NULL DEFAULT 0,
          window_days INTEGER NOT NULL,
          first_at INTEGER NOT NULL,
          last_at INTEGER NOT NULL,
          ticket_ids_json TEXT NOT NULL DEFAULT '[]',
          problem_ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
          dismissed_at INTEGER,
          dismissed_by TEXT,
          dismiss_reason TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_recurrences_customer ON ticket_recurrences(customer_id, kind);
        CREATE INDEX IF NOT EXISTS idx_recurrences_problem ON ticket_recurrences(problem_ticket_id);
        CREATE INDEX IF NOT EXISTS idx_recurrences_last ON ticket_recurrences(last_at);
      `);
    },
  },
  // Paket D3 „vorlagen" (2026-10-01): rein
  // additiv.
  //  - Textbausteine (text_templates, Migration 12) bekommen einen Bereich (Team/persönlich, Besitzer),
  //    Kategorie, Kürzel (/kurz im Antwortfeld), aktiv-Schalter und einen Einfüge-Zähler. Bestehende
  //    Zeilen bleiben Team-Bausteine. Kürzel sind im Team eindeutig und je Besitzer eindeutig.
  //  - Ticket-Vorlagen (ticket_templates) bekommen Gruppe, „Aufgaben vor dem Schließen erledigen“,
  //    aktiv und Änderungszeit; die Aufgaben selbst liegen weiter in ticket_checklist (je Ticket) bzw.
  //    checklist_json (in der Vorlage).
  //  - tickets.require_checklist_before_close: von der Vorlage übernommen, damit das Schließen auch
  //    dann fragt, wenn die Vorlage später geändert oder gelöscht wird.
  {
    version: 54,
    up: (db) => {
      db.exec(`
        ALTER TABLE text_templates ADD COLUMN scope TEXT NOT NULL DEFAULT 'team' CHECK (scope IN ('team','personal'));
        ALTER TABLE text_templates ADD COLUMN owner TEXT;
        ALTER TABLE text_templates ADD COLUMN category TEXT;
        ALTER TABLE text_templates ADD COLUMN shortcut TEXT;
        ALTER TABLE text_templates ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE text_templates ADD COLUMN usage_count INTEGER NOT NULL DEFAULT 0;
        CREATE UNIQUE INDEX IF NOT EXISTS uq_text_templates_team_shortcut ON text_templates(shortcut) WHERE scope = 'team' AND shortcut IS NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS uq_text_templates_personal_shortcut ON text_templates(owner, shortcut) WHERE scope = 'personal' AND shortcut IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_text_templates_owner ON text_templates(owner);

        ALTER TABLE ticket_templates ADD COLUMN team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL;
        ALTER TABLE ticket_templates ADD COLUMN require_checklist_before_close INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE ticket_templates ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE ticket_templates ADD COLUMN updated_at INTEGER;

        ALTER TABLE tickets ADD COLUMN require_checklist_before_close INTEGER NOT NULL DEFAULT 0;
      `);
    },
  },
  // Paket H1 „Härtung klein“ (2026-10-02), Punkt 4: freigegebene Monatsberichte als Datei unter
  // TICKETS_REPORTS_DIR statt als BLOB (lib/report-files.js). portal_reports bekommt file_path, pdf
  // darf NULL sein (SQLite kann NOT NULL nicht entfernen → Tabelle neu aufbauen, Daten 1:1). Eine
  // Zeile hat immer Inhalt: BLOB (Altbestand, bis der Datenschritt beim Start ihn verschiebt) oder
  // Datei. Mehrfach ausführbar: hat die Tabelle file_path schon, passiert nichts.
  {
    version: 55,
    up: (db) => {
      const cols = db.prepare("PRAGMA table_info(portal_reports)").all().map((c) => c.name);
      if (cols.includes("file_path")) return;
      db.exec(`
        CREATE TABLE portal_reports_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          month TEXT NOT NULL,
          portal_ref TEXT NOT NULL UNIQUE,
          file_name TEXT NOT NULL,
          pdf BLOB,
          file_path TEXT,
          released_by TEXT,
          released_at INTEGER NOT NULL,
          CHECK (pdf IS NOT NULL OR file_path IS NOT NULL)
        );
        INSERT INTO portal_reports_new (id, customer_id, month, portal_ref, file_name, pdf, file_path, released_by, released_at)
          SELECT id, customer_id, month, portal_ref, file_name, pdf, NULL, released_by, released_at FROM portal_reports;
        DROP TABLE portal_reports;
        ALTER TABLE portal_reports_new RENAME TO portal_reports;
        CREATE INDEX IF NOT EXISTS idx_portal_reports_customer ON portal_reports(customer_id, month);
      `);
    },
  },
  // Ortung (2026-11-13): Geräte (OwnTracks), Orte (Büro + Kundenorte aus dem Kundenstamm), Besuche.
  // Rein additiv, Schema in lib/ortung.js migrate56().
  { version: 56, up: (db) => require("./ortung").migrate56(db) },
];

// Statuslink-Token: 24 Byte Zufall (192 Bit) als base64url — weit über den geforderten 128 Bit
// und ohne Zeichen, die in einer URL oder in einer E-Mail-Zeile Ärger machen.
function newPublicToken() {
  return crypto.randomBytes(24).toString("base64url");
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
  // MIGRATIONS oben ist eingefroren (Architektur-Review M3): neue Schemaänderungen als Datei in
  // tickets/migrations/ (YYYYMMDDHHMM_name.sql|js), siehe docs/betrieb/migrationen.md.
  migrateSqlite(db, { dir: path.join(__dirname, "..", "migrations") });
}

let dbInstance = null;
function getDb() {
  if (dbInstance) return dbInstance;
  const dir = dataDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const db = openDb(path.join(dir, "tickets.sqlite"));
  migrate(db);
  dbInstance = db;
  return db;
}

// Fortlaufende Ticketnummer ab 1001 (angezeigt als T-1001). Innerhalb der Transaktion des
// Aufrufers lesen, damit zwei gleichzeitige Anlagen nicht dieselbe Nummer bekommen.
// Endgültig gelöschte Tickets (Papierkorb, Design-Welle 5) fehlen in `tickets`, ihre Nummer steht aber
// in ticket_trash_log — ohne sie bekäme das nächste Ticket die Nummer eines endgültig gelöschten
// höchsten Tickets wieder, und eine alte Kundenmail mit „[T-…]“ im Betreff landete am neuen Vorgang.
function nextTicketNumber(db) {
  const row = db.prepare(
    `SELECT MAX(COALESCE((SELECT MAX(number) FROM tickets /* mit Papierkorb: eine Nummer wird nie zweimal vergeben */), 1000),
                COALESCE((SELECT MAX(ticket_number) FROM ticket_trash_log), 1000)) + 1 AS n`
  ).get();
  return row.n;
}

// Ablage der Anhänge: <TICKETS_DATA_DIR>/attachments/<ticketId>/<uuid>. Getrennt vom SQLite-File,
// aber im selben Volume — ein Backup des Volumes hat beides.
function attachmentsDir() {
  return path.join(dataDir(), "attachments");
}

function unassignedCustomerId(db) {
  const row = db.prepare("SELECT id FROM customers WHERE name = ?").get(UNASSIGNED_CUSTOMER);
  if (row) return row.id;
  // Kann nur fehlen, wenn jemand die Zeile von Hand gelöscht hat — dann wieder anlegen, sonst
  // stünde der E-Mail-Eingang ohne Ziel da.
  const info = db
    .prepare("INSERT INTO customers (name, contact_name, contact_email, notes, form_enabled, created_at) VALUES (?, NULL, NULL, NULL, 0, ?)")
    .run(UNASSIGNED_CUSTOMER, Date.now());
  return info.lastInsertRowid;
}

// Der Sammelkunde „Unzugeordnet" bleibt in tickets ein normaler, benutzbarer Kunde (der
// E-Mail-Eingang braucht ihn) — im Kundenstamm soll er aber als Kunde mit Status "inaktiv" stehen,
// damit er in den Auswahlfeldern anderer Apps nicht auftaucht (siehe Auftrag „Kundenstamm-
// Integration", Besonderheiten tickets). Wirkt erst, sobald die Zeile per Übernahme eine
// central_id hat; ist der Kundenstamm gerade nicht erreichbar oder kein Secret gesetzt, wird das
// geschluckt und beim nächsten Start erneut versucht — der Dienst darf dafür nie hängen bleiben.
async function deactivateUnassignedCentrally(db, { baseUrl, fetchImpl, timeoutMs = 5000, log = console } = {}) {
  if (!canCall("customers")) return;
  const row = db.prepare("SELECT central_id FROM customers WHERE name = ?").get(UNASSIGNED_CUSTOMER);
  if (!row || !row.central_id) return;
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const root = String(baseUrl || "http://customers:3000").replace(/\/+$/, "");
  // Je Aufruf neu (das Dienst-Token gilt nur einmal).
  const headers = () => serviceHeaders("customers", { iss: "tickets", headers: { accept: "application/json" } });
  const warn = (msg) => { if (log && typeof log.warn === "function") log.warn(msg); };
  try {
    const getController = new AbortController();
    const getTimer = setTimeout(() => getController.abort(), timeoutMs);
    let current = null;
    try {
      const getRes = await doFetch(`${root}/api/internal/customers/${encodeURIComponent(row.central_id)}`, { headers: headers(), signal: getController.signal });
      if (getRes.ok) {
        const data = await getRes.json().catch(() => null);
        current = data && data.customer ? data.customer : null;
      }
    } finally {
      clearTimeout(getTimer);
    }
    if (current && current.status === "inaktiv") return; // schon erledigt, nichts zu tun

    const putController = new AbortController();
    const putTimer = setTimeout(() => putController.abort(), timeoutMs);
    try {
      const putRes = await doFetch(`${root}/api/internal/customers/${encodeURIComponent(row.central_id)}`, {
        method: "PUT",
        headers: { ...headers(), "content-type": "application/json" },
        body: JSON.stringify({ status: "inaktiv" }),
        signal: putController.signal,
      });
      if (!putRes.ok) warn(`tickets: Sammelkunde "Unzugeordnet" konnte im Kundenstamm nicht auf inaktiv gesetzt werden (HTTP ${putRes.status})`);
    } finally {
      clearTimeout(putTimer);
    }
  } catch (err) {
    warn(`tickets: Sammelkunde "Unzugeordnet" konnte im Kundenstamm nicht auf inaktiv gesetzt werden: ${(err && err.message) || err}`);
  }
}

module.exports = {
  getDb, migrate, openDb, nextTicketNumber, dataDir, attachmentsDir, unassignedCustomerId,
  deactivateUnassignedCentrally, newPublicToken, UNASSIGNED_CUSTOMER, DEFAULT_CATEGORIES, DEFAULT_TEAMS,
  // Für den Migrationstest (Altbestand auf Version 4 anlegen, dann auf den aktuellen Stand heben).
  SCHEMA, MIGRATIONS,
};
