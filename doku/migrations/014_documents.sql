-- 014_documents.sql — Kundendokumente ("Docs"/"Documents" wie Hudu und IT Glue)
--
-- Warum eine eigene Tabelle und nicht die bestehenden Notizen (notes/note_steps): eine Notiz ist
-- ein kurzer Merkzettel mit Haken dran, unformatiert und ohne Historie. Ein Kundendokument ist
-- das Gegenteil — Fließtext mit Struktur (Überschriften, Listen, Tabellen), in Ordnern abgelegt,
-- verschlagwortet, mit Verknüpfungen auf Geräte und Zugangsdaten, und vor allem mit einer
-- Versionshistorie: "wer hat das Backup-Konzept wann geändert und was stand vorher drin" ist die
-- Frage, die eine IT-Dokumentation beantworten können muss. Das in notes nachzurüsten hieße, die
-- bestehende Tabelle umzubauen — in einer Datenbank mit echten Kundendaten. Additiv ist billiger.
--
-- AUSDRÜCKLICH KEINE GEHEIMNISSE: In Dokumenten steht kein Passwort. Dafür gibt es
-- access_credentials mit Feldverschlüsselung (crypto-fields.js). body_md liegt deshalb im Klartext
-- und ist volltextindiziert — beides wäre bei einem Geheimnis falsch. Die Oberfläche sagt das
-- ausdrücklich, und "doku-no-secrets" darf Dokumente vollständig sehen.
--
-- Rechte: Die Migrationen dieses Projekts vergeben keine GRANTs (nur 006/008 nehmen dem
-- Audit-Log absichtlich Rechte weg). Der Grund: runMigrations() läuft mit der App-Rolle "doku"
-- selbst, die damit Eigentümerin jeder hier angelegten Tabelle ist und ohnehin alles darf. Ein
-- GRANT wäre hier also wirkungslose Kosmetik — und ein GRANT an eine im Test-Cluster nicht
-- existierende Rolle wäre sogar ein Fehler (siehe test-db.js).

CREATE TABLE IF NOT EXISTS documents (
  id          SERIAL PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  -- Aus dem Titel abgeleitet, nur für sprechende Links/Dateinamen. Nicht der Schlüssel: der Titel
  -- darf sich ändern, ohne dass ein gespeicherter Link auf /api/documents/:id kaputtgeht.
  slug        TEXT NOT NULL DEFAULT '',
  body_md     TEXT NOT NULL DEFAULT '',
  -- Flacher Pfad ("Netzwerk", "Netzwerk/Standort Ulm"), kein eigener Baum aus Zeilen: ein Ordner
  -- ohne Dokument darin hat hier keinen Zweck, und ein Verschieben ist damit ein UPDATE auf einem
  -- Textfeld statt einer Umhängeaktion über mehrere Zeilen.
  folder      TEXT NOT NULL DEFAULT '',
  -- Eigene Liste statt tag_assignments: die bestehende Tag-Maschinerie (tags/tag_assignments,
  -- TAGGABLE_TYPES in server.js) gehört zu den Datensatz-Typen der IT-Dokumentation und bringt
  -- Kunden-Tag-Verwaltung mit; ein Dokument braucht nur eine Handvoll freier Schlagworte.
  tags_json   JSONB NOT NULL DEFAULT '[]'::jsonb,
  pinned      BOOLEAN NOT NULL DEFAULT false,
  -- Zählt ab 1 und steigt bei jeder inhaltlichen Änderung. Die jeweils VORIGE Fassung wandert
  -- dabei nach document_versions — die aktuelle steht immer nur hier.
  version     INTEGER NOT NULL DEFAULT 1,
  created_by  TEXT NOT NULL DEFAULT '',
  updated_by  TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Gleiches Muster wie customers seit 012: Löschen heißt markieren, der Aufräumjob räumt später.
  deleted_at  TIMESTAMPTZ,
  deleted_by  TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_documents_customer ON documents (customer_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_documents_customer_folder ON documents (customer_id, folder) WHERE deleted_at IS NULL;
-- Ein Slug ist nur je Kunde eindeutig, und ein gelöschtes Dokument gibt seinen Slug wieder frei —
-- deshalb partiell. Ohne das WHERE würde ein wiederhergestelltes Dokument mit einem inzwischen neu
-- angelegten gleichen Namens kollidieren.
CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_slug_unique
  ON documents (customer_id, slug) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_documents_tags ON documents USING GIN (tags_json);

-- Volltext. Der Ausdruck muss in der Abfrage WÖRTLICH genauso stehen, sonst benutzt Postgres den
-- Index nicht (siehe documents-routes.js, DOC_TSVECTOR). Zweiargumentiges to_tsvector mit fester
-- Konfiguration ist IMMUTABLE und damit indizierbar — die einargumentige Form wäre es nicht.
CREATE INDEX IF NOT EXISTS idx_documents_fts ON documents
  USING GIN (to_tsvector('german', coalesce(title, '') || ' ' || coalesce(body_md, '')));

-- Eine Kopie je gespeicherter Fassung. Titel UND Text, weil eine Umbenennung genauso zur Historie
-- gehört wie eine Textänderung. ON DELETE CASCADE: die Historie eines endgültig gelöschten
-- Dokuments hat keinen Adressaten mehr — der Verlauf (audit_log) bleibt davon unberührt, der ist
-- bewusst denormalisiert und überlebt jede Löschung (Kap. 113).
CREATE TABLE IF NOT EXISTS document_versions (
  id          SERIAL PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version     INTEGER NOT NULL,
  title       TEXT NOT NULL DEFAULT '',
  body_md     TEXT NOT NULL DEFAULT '',
  saved_by    TEXT NOT NULL DEFAULT '',
  saved_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  summary     TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_document_versions_unique ON document_versions (document_id, version);
CREATE INDEX IF NOT EXISTS idx_document_versions_doc ON document_versions (document_id, version DESC);

-- Vorlagen sind global, nicht je Kunde: "Backup-Konzept" sieht bei jedem Kunden gleich aus, und
-- eine Vorlage je Kunde zu pflegen wäre genau die Arbeit, die eine Vorlage ersparen soll.
-- Bearbeiten darf sie nur "admins" (siehe documents-routes.js) — eine geänderte Vorlage wirkt bei
-- allen Kunden.
CREATE TABLE IF NOT EXISTS document_templates (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  body_md     TEXT NOT NULL DEFAULT '',
  folder      TEXT NOT NULL DEFAULT '',
  created_by  TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_document_templates_name ON document_templates (lower(name));

-- Verknüpfungen auf die dokumentierten Dinge. Bewusst OHNE echten Fremdschlüssel: entity_type
-- zeigt auf sechs verschiedene Tabellen, das ginge nur mit sechs nullable Spalten. Eine
-- verwaiste Verknüpfung ist harmlos (die Auflösung per LEFT JOIN liefert dann nichts und die
-- Oberfläche zeigt die Zeile nicht), und aufgeräumt wird beim Lesen bzw. vom Aufräumjob.
CREATE TABLE IF NOT EXISTS document_links (
  id          SERIAL PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('device', 'general_device', 'credential', 'license', 'location', 'document')),
  entity_id   INTEGER NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_document_links_unique ON document_links (document_id, entity_type, entity_id);
-- Die Gegenrichtung: "welche Dokumente hängen an diesem Gerät" (Geräte-Detailansicht).
CREATE INDEX IF NOT EXISTS idx_document_links_entity ON document_links (entity_type, entity_id);

-- Sechs mitgelieferte Vorlagen. Gleiches Muster wie die Start-Checks in 011: nur auf einer noch
-- leeren Tabelle, damit ein zweiter Lauf (oder eine Installation, in der jemand die Vorlagen
-- bewusst gelöscht hat) sie nicht wieder herbeizaubert.
INSERT INTO document_templates (name, description, folder, body_md, created_by)
SELECT * FROM (VALUES
  (
    'Netzwerkübersicht',
    'Aufbau des Kundennetzes in Prosa — ergänzt die Felder der Netzwerk-Übersicht um das Warum.',
    'Netzwerk',
    E'# Netzwerkübersicht\n\n> Die harten Werte (Adressbereiche, Gateway, DNS) stehen in der Netzwerk-Übersicht des Standorts.\n> Dieses Dokument beschreibt, **warum** das Netz so aufgebaut ist.\n\n## Aufbau\n\nKurze Beschreibung der Topologie: Internetanschluss, Firewall, Core-Switch, Access-Switches, WLAN.\n\n## Segmente\n\n| VLAN | Zweck | Bereich | Bemerkung |\n|---|---|---|---|\n| 1 | Verwaltung | | |\n| 10 | Clients | | |\n| 20 | Server | | |\n| 30 | Gäste-WLAN | | |\n\n## Internetanschluss\n\n- Anbieter und Produkt:\n- Bandbreite:\n- Feste IP-Adressen:\n- Ersatzleitung (falls vorhanden):\n\n## Besonderheiten\n\n- \n\n## Offene Punkte\n\n- \n',
    'system'
  ),
  (
    'Backup-Konzept',
    'Was wird wohin gesichert, wie lange aufbewahrt und wann zuletzt zurückgespielt.',
    'Betrieb',
    E'# Backup-Konzept\n\n## Was wird gesichert\n\n| System | Inhalt | Verfahren | Zeitplan |\n|---|---|---|---|\n| | | | |\n\n## Wohin\n\n1. Erste Stufe (lokal):\n2. Zweite Stufe (außer Haus):\n3. Offline-Kopie:\n\n## Aufbewahrung\n\n- Täglich:\n- Wöchentlich:\n- Monatlich:\n- Jährlich:\n\n## Wiederherstellung\n\n Wer darf sie auslösen, wie lange dauert sie, was wird zuerst zurückgespielt.\n\n```\nSchritt 1: ...\nSchritt 2: ...\n```\n\n## Rückspieltest\n\n| Datum | Getestet von | Ergebnis |\n|---|---|---|\n| | | |\n\n**Ein Backup, das nie zurückgespielt wurde, ist kein Backup.**\n',
    'system'
  ),
  (
    'Wartungsvertrag & SLA',
    'Vertragsumfang, Reaktionszeiten, Erreichbarkeit, was ausdrücklich nicht enthalten ist.',
    'Vertrag',
    E'# Wartungsvertrag & SLA\n\n## Vertragsdaten\n\n- Vertragsnummer:\n- Laufzeit von / bis:\n- Kündigungsfrist:\n- Ansprechpartner Kunde:\n- Ansprechpartner intern:\n\n## Servicezeiten\n\n| Priorität | Reaktionszeit | Servicezeit |\n|---|---|---|\n| Kritisch (Stillstand) | | |\n| Hoch | | |\n| Normal | | |\n\n## Enthalten\n\n- \n\n## Nicht enthalten\n\n- \n\n## Abrechnung\n\n- Pauschale:\n- Stundensatz darüber hinaus:\n- Anfahrt:\n',
    'system'
  ),
  (
    'Notfall-Kontakte',
    'Wer im Ernstfall erreichbar sein muss. Der geführte Notfallplan liegt im Modul emergency.',
    'Notfall',
    E'# Notfall-Kontakte\n\n> Dieses Dokument ist die Kontaktliste, nicht der Notfallplan. Der geführte Ablauf für den\n> Ernstfall (Alarmierung, Entscheidungswege, Wiederanlauf) steht im Modul **emergency** — dort\n> gehört er hin, weil er auch dann erreichbar sein muss, wenn diese Dokumentation es nicht ist.\n\n## Beim Kunden\n\n| Rolle | Name | Telefon | Mobil | E-Mail |\n|---|---|---|---|---|\n| Geschäftsführung | | | | |\n| IT-Verantwortliche | | | | |\n| Vertretung | | | | |\n\n## Dienstleister\n\n| Gewerk | Firma | Telefon | Vertrag / Kundennummer |\n|---|---|---|---|\n| Internet | | | |\n| Telefonanlage | | | |\n| Alarmanlage | | | |\n| Elektro | | | |\n\n## Eskalation\n\n1. \n2. \n3. \n\n## Wichtige Hinweise\n\n- Zugang zum Serverraum:\n- Schlüssel / Codes: *nicht hier eintragen — gehört in die Zugangsdaten.*\n',
    'system'
  ),
  (
    'Onboarding neuer Mitarbeiter',
    'Was beim Kunden für einen neuen Arbeitsplatz eingerichtet wird. Der abhakbare Durchlauf läuft in runbooks.',
    'Abläufe',
    E'# Onboarding neuer Mitarbeiter\n\n> Zum **Abhaken** gibt es diesen Ablauf im Modul **runbooks** — dort wird je Person ein Durchlauf\n> gestartet, der festhält, wer welchen Schritt wann erledigt hat. Dieses Dokument beschreibt, was\n> bei *diesem* Kunden dabei besonders ist.\n\n## Vorlauf\n\n- Wer meldet einen neuen Mitarbeiter, mit welcher Frist?\n- Welche Angaben werden gebraucht (Name, Abteilung, Vorgesetzte, Eintrittsdatum)?\n\n## Konten\n\n1. Benutzerkonto in der Domäne (Namensschema: )\n2. Postfach / Lizenz:\n3. Gruppen und Berechtigungen nach Abteilung:\n\n## Arbeitsplatz\n\n- Standardgerät:\n- Software-Grundausstattung:\n- Telefon / Durchwahl:\n\n## Übergabe\n\n- Einweisung durch:\n- Unterlagen:\n\n## Austritt\n\nSiehe Offboarding — Konten *deaktivieren*, nicht löschen; Postfach nach Absprache umleiten.\n',
    'system'
  ),
  (
    'Standort-Beschreibung',
    'Gebäude, Serverraum, Verkabelung, Zutritt — alles, was man vor der ersten Anfahrt wissen will.',
    'Standorte',
    E'# Standort-Beschreibung\n\n## Adresse und Anfahrt\n\n- Anschrift:\n- Parken:\n- Anmeldung / Empfang:\n\n## Zutritt\n\n- Öffnungszeiten:\n- Wer lässt außerhalb der Zeiten herein:\n- Serverraum: wo, wie gesichert\n\n## Technikraum\n\n- Schränke: *siehe Schränke-Ansicht dieses Kunden*\n- Stromversorgung / USV:\n- Klimatisierung:\n- Brandmeldung:\n\n## Verkabelung\n\n- Patchfelder und ihre Beschriftung:\n- Steigleitungen:\n- Lichtwellenleiter:\n\n## Besonderheiten vor Ort\n\n- \n',
    'system'
  )
) AS v(name, description, folder, body_md, created_by)
WHERE NOT EXISTS (SELECT 1 FROM document_templates);
