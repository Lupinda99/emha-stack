-- 015_assets_relations.sql — Flexible Assets und beidseitige Verknüpfungen
--
-- Zwei Dinge, die IT Glue und Hudu können und die hier bisher fehlten:
--
-- 1. FLEXIBLE ASSETS. Die IT-Dokumentation hat feste Datensatz-Typen (Geräte, Benutzer, Provider,
--    Zugangsdaten, Lizenzen) mit fest verdrahteten Spalten — jede neue Art von Ding hieße bisher:
--    Migration, registerRecordType, Reiter, Formular. Ein Drucker mit Tonertyp und Zählerstand, ein
--    Microsoft-365-Tenant mit Lizenzmodell, ein Wartungsvertrag mit Kündigungsfrist: alles Dinge,
--    die eine IT-Firma dokumentiert und die keine eigene Tabelle verdienen. Hier definiert ein
--    Administrator den Typ (asset_types.fields_json), und die Datensätze (assets.values_json)
--    folgen ihm. Die Oberfläche baut Tabelle und Formular daraus.
--
--    Warum JSONB und nicht ein EAV-Tripel (asset_id, feld, wert): ein Asset wird immer ganz gelesen
--    und ganz geschrieben. Als Tripel wäre jedes Lesen ein Join mit Nachsortieren und jedes
--    Speichern ein Löschen-und-Neuschreiben; mit JSONB ist es eine Zeile. Gefiltert wird über den
--    GIN-Index, gesucht über den Volltextindex weiter unten.
--
-- 2. VERKNÜPFUNGEN (relations). document_links aus 014 verbindet genau ein Dokument mit genau einem
--    anderen Ding. Was fehlt, ist die allgemeine Kante: "diese Lizenz gehört zu diesem Gerät",
--    "dieser Zugangsdatensatz gehört zu dieser Firewall". relations ist ungerichtet — die Anzeige
--    ist an beiden Enden dieselbe, deshalb gibt es kein "von/nach".
--
--    KEIN DATENUMZUG: document_links bleibt, wo es ist, und wird in GET /api/related mit
--    eingeblendet. Eine Migration bestehender Zeilen in eine neue Tabelle wäre eine Schreibaktion
--    auf einer Datenbank mit echten Kundendaten für genau null Gewinn an Funktion.
--
-- Wie 014: keine GRANTs (runMigrations läuft mit der App-Rolle, die Eigentümerin jeder hier
-- angelegten Tabelle ist), Löschen ist ein Markieren, und der Verlauf (audit_log) bleibt außen vor.
--
-- KEINE GEHEIMNISSE IN ASSETS: values_json liegt im Klartext und ist volltextindiziert — genau wie
-- documents.body_md. Passwörter gehören in access_credentials (feldverschlüsselt). Die Oberfläche
-- sagt das im Formular; "doku-no-secrets" darf Assets deshalb vollständig sehen.

-- --- Asset-Typen (global, nicht je Kunde) -----------------------------------------------------
--
-- Global aus demselben Grund wie die Dokumentvorlagen in 014: "Drucker/MFP" sieht bei jedem Kunden
-- gleich aus. Ein Typ je Kunde zu pflegen wäre genau die Arbeit, die der Typ ersparen soll.
-- Bearbeiten darf ihn nur "admins" — ein geändertes Feld wirkt bei allen Kunden.
CREATE TABLE IF NOT EXISTS asset_types (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL,
  -- Name aus einem festen Satz von zwölf Inline-SVGs (public/assets-ui.js, ASSET_ICONS in
  -- assets.js). Kein Emoji (Hausregel) und keine freie URL: ein Icon, das von woanders geladen
  -- wird, ist eine fremde Anfrage aus einer Seite mit script-src 'self'.
  icon        TEXT NOT NULL DEFAULT 'box',
  description TEXT NOT NULL DEFAULT '',
  -- Array aus {key, label, type, options[], required, show_in_list, expires}. Die Prüfung steht in
  -- assets.js (parseFields) — die Datenbank prüft hier bewusst nur "ist ein Array", weil ein
  -- CHECK-Ausdruck über verschachteltes JSONB unlesbar wäre und bei jeder Erweiterung des
  -- Feldtyp-Satzes eine neue Migration verlangte.
  fields_json JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(fields_json) = 'array'),
  sort_order  INTEGER NOT NULL DEFAULT 100,
  -- Archiviert statt gelöscht: ein Typ, an dem Assets hängen, darf nicht verschwinden (die
  -- Datensätze verlören ihre Bedeutung), aber er soll aus der Auswahl verschwinden können.
  archived    BOOLEAN NOT NULL DEFAULT false,
  created_by  TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Nicht partiell: ein archivierter Typ behält seinen Namen, sonst könnte man den gleichen Namen
-- zweimal anlegen und in der Ablauf-Liste stünden zwei "Domain"-Typen nebeneinander.
CREATE UNIQUE INDEX IF NOT EXISTS idx_asset_types_name ON asset_types (lower(name));

-- --- Assets (je Kunde) ------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS assets (
  id          SERIAL PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  -- RESTRICT (der Vorgabewert) statt CASCADE: einen Typ zu löschen, an dem Assets hängen, ist ein
  -- Versehen und kein Wunsch. Die Route lehnt es schon vorher mit einer Erklärung ab; dieser
  -- Fremdschlüssel ist das Netz darunter.
  type_id     INTEGER NOT NULL REFERENCES asset_types(id),
  name        TEXT NOT NULL,
  -- Objekt {feldschlüssel: wert}. Nur Schlüssel, die in fields_json des Typs stehen, kommen hier
  -- an (assets.js, validateValues) — ein umbenanntes Feld lässt seinen alten Wert stehen, bis die
  -- Zeile das nächste Mal gespeichert wird. Das ist Absicht: stillschweigend Daten wegzuwerfen,
  -- weil jemand ein Feld umbenannt hat, wäre schlimmer als ein Wert, den niemand mehr anzeigt.
  values_json JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(values_json) = 'object'),
  tags_json   JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(tags_json) = 'array'),
  notes       TEXT NOT NULL DEFAULT '',
  created_by  TEXT NOT NULL DEFAULT '',
  updated_by  TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at  TIMESTAMPTZ,
  deleted_by  TEXT NOT NULL DEFAULT ''
);

-- Der Hauptzugriff: "alle Drucker dieses Kunden". Partiell, weil die Liste nie den Papierkorb
-- mitliest (der hat seine eigene Abfrage mit deleted_at IS NOT NULL).
CREATE INDEX IF NOT EXISTS idx_assets_customer_type ON assets (customer_id, type_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_assets_customer ON assets (customer_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_assets_type ON assets (type_id);
-- Für den Wertefilter (values_json @> '{"registrar":"..."}') und den Schlagwortfilter.
CREATE INDEX IF NOT EXISTS idx_assets_values ON assets USING GIN (values_json);
CREATE INDEX IF NOT EXISTS idx_assets_tags ON assets USING GIN (tags_json);

-- Volltext über Name UND Feldwerte. Der Ausdruck muss in der Abfrage WÖRTLICH genauso stehen,
-- sonst benutzt Postgres den Index nicht (dieselbe Falle wie DOC_TSVECTOR in documents-routes.js;
-- siehe ASSET_TSVECTOR in assets-routes.js).
--
-- jsonb_to_tsvector statt "das ganze JSON als Text verketten": es zerlegt genau die WERTE (Filter
-- ["string","numeric"]) und lässt Schlüsselnamen und JSON-Zeichensetzung draußen — eine Suche nach
-- "key" soll nicht jedes Asset finden. Beide Funktionen sind mit ausdrücklich angegebener
-- Konfiguration ('german') IMMUTABLE und damit indizierbar; ohne sie wären sie es nicht.
-- Der Ausdruck braucht eigene Klammern: ein Index-Ausdruck mit Operator (||) muss in Postgres
-- als Ganzes geklammert werden, sonst "syntax error at or near ||" (auf der Wegwerf-Kopie gesehen).
CREATE INDEX IF NOT EXISTS idx_assets_fts ON assets USING GIN (
  (to_tsvector('german', coalesce(name, '')) || jsonb_to_tsvector('german', values_json, '["string", "numeric"]'::jsonb))
);

-- --- Verknüpfungen ----------------------------------------------------------------------------
--
-- Wie document_links bewusst OHNE echten Fremdschlüssel: a_type/b_type zeigen auf acht Tabellen,
-- das ginge nur mit sechzehn nullable Spalten. Eine verwaiste Kante ist harmlos — die Auflösung
-- liefert dann keinen Namen und die Oberfläche zeigt die Zeile nicht.
CREATE TABLE IF NOT EXISTS relations (
  id          SERIAL PRIMARY KEY,
  -- Denormalisiert mitgeführt, obwohl er aus beiden Enden ableitbar wäre: eine Kante gehört immer
  -- genau einem Kunden (die Route lehnt alles andere ab), und ohne diese Spalte bräuchte "räum die
  -- Kanten dieses Kunden weg" acht Unterabfragen statt eines CASCADE.
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  a_type      TEXT NOT NULL CHECK (a_type IN ('device','general_device','credential','license','location','document','asset','it_user')),
  a_id        INTEGER NOT NULL,
  b_type      TEXT NOT NULL CHECK (b_type IN ('device','general_device','credential','license','location','document','asset','it_user')),
  b_id        INTEGER NOT NULL,
  -- Freier Text ("gehört zu", "sichert", "hängt an"), rein beschreibend. Ungerichtet heißt: der
  -- Text gilt für beide Leserichtungen, deshalb steht dort etwas Neutrales oder gar nichts.
  label       TEXT NOT NULL DEFAULT '',
  created_by  TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Ein Ding mit sich selbst zu verknüpfen ist immer ein Fehlklick.
  CONSTRAINT relations_not_self CHECK (a_type <> b_type OR a_id <> b_id)
);

-- Eindeutig über das UNGEORDNETE Paar: A↔B und B↔A sind dieselbe Kante. Erreicht wird das durch
-- Normalisieren vor dem Schreiben (assets.js, normalizePair legt das kleinere "typ:id" nach A) plus
-- diesen gewöhnlichen Unique-Index. Die Alternative — ein Index über LEAST/GREATEST der
-- zusammengesetzten Zeichenketten — wäre von der Sortierfolge der Datenbank abhängig und ließe sich
-- nach einem Wechsel der Kollation nicht mehr ohne Neuaufbau garantieren. Es gibt genau einen
-- Schreibweg (POST /api/relations), und der normalisiert.
CREATE UNIQUE INDEX IF NOT EXISTS idx_relations_pair ON relations (a_type, a_id, b_type, b_id);
-- Beide Richtungen werden gelesen ("was hängt an diesem Gerät"), also je ein Index.
CREATE INDEX IF NOT EXISTS idx_relations_a ON relations (a_type, a_id);
CREATE INDEX IF NOT EXISTS idx_relations_b ON relations (b_type, b_id);
CREATE INDEX IF NOT EXISTS idx_relations_customer ON relations (customer_id);

-- --- Acht mitgelieferte Asset-Typen ------------------------------------------------------------
--
-- Gleiches Muster wie die Vorlagen in 014 und die Start-Checks in 011: nur auf einer noch leeren
-- Tabelle, damit ein zweiter Lauf (oder eine Installation, in der jemand die Typen bewusst
-- gelöscht hat) sie nicht wieder herbeizaubert.
--
-- Jeder Typ trägt mindestens ein Feld mit "expires": das ist es, was das Ablauf-Dashboard
-- (GET /api/ablauf) einsammelt. Ein flexibler Asset-Typ ohne Ablaufdatum ist erlaubt, aber die
-- mitgelieferten sind genau die Dinge, die ablaufen und die man deshalb vergisst.
INSERT INTO asset_types (name, icon, description, sort_order, fields_json, created_by)
SELECT * FROM (VALUES
  (
    'Drucker/MFP', 'printer',
    'Drucker und Multifunktionsgeräte mit Verbrauchsmaterial und Wartungsende.', 10,
    '[
      {"key":"hersteller","label":"Hersteller","type":"text","show_in_list":true},
      {"key":"modell","label":"Modell","type":"text","required":true,"show_in_list":true},
      {"key":"standort","label":"Aufstellort","type":"text","show_in_list":true},
      {"key":"ip_adresse","label":"IP-Adresse","type":"text","show_in_list":true},
      {"key":"seriennummer","label":"Seriennummer","type":"text"},
      {"key":"toner","label":"Toner / Verbrauchsmaterial","type":"textarea"},
      {"key":"zaehlerstand","label":"Zählerstand","type":"number"},
      {"key":"weboberflaeche","label":"Weboberfläche","type":"url"},
      {"key":"wartung_bis","label":"Wartung / Klickvertrag bis","type":"date","expires":true,"show_in_list":true}
    ]'::jsonb,
    'system'
  ),
  (
    'Firewall', 'shield',
    'Perimeter-Firewall mit Firmware-Stand und Supportende.', 20,
    '[
      {"key":"hersteller","label":"Hersteller","type":"text","required":true,"show_in_list":true},
      {"key":"modell","label":"Modell","type":"text","show_in_list":true},
      {"key":"firmware","label":"Firmware-Stand","type":"text","show_in_list":true},
      {"key":"oeffentliche_ip","label":"Öffentliche IP","type":"text"},
      {"key":"vpn","label":"VPN-Zugänge","type":"textarea"},
      {"key":"verwaltung_url","label":"Verwaltungsoberfläche","type":"url"},
      {"key":"geraet","label":"Gerät in der Doku","type":"device_ref"},
      {"key":"support_bis","label":"Support / Lizenz bis","type":"date","expires":true,"show_in_list":true}
    ]'::jsonb,
    'system'
  ),
  (
    'Microsoft-365-Tenant', 'cloud',
    'Tenant mit Lizenzmodell, Platzzahl und Abrechnungszeitraum.', 30,
    '[
      {"key":"tenant_domain","label":"Tenant-Domäne","type":"text","required":true,"show_in_list":true},
      {"key":"tenant_id","label":"Tenant-ID","type":"text"},
      {"key":"lizenzmodell","label":"Lizenzmodell","type":"select","show_in_list":true,
       "options":["Business Basic","Business Standard","Business Premium","E3","E5","Exchange Online","Andere"]},
      {"key":"plaetze","label":"Plätze","type":"number","show_in_list":true},
      {"key":"mfa_pflicht","label":"MFA erzwungen","type":"checkbox","show_in_list":true},
      {"key":"admin_portal","label":"Admin-Portal","type":"url"},
      {"key":"ansprechpartner","label":"Ansprechpartner","type":"email"},
      {"key":"abrechnung_bis","label":"Abrechnungszeitraum bis","type":"date","expires":true,"show_in_list":true}
    ]'::jsonb,
    'system'
  ),
  (
    'Backup-Job', 'database',
    'Was wohin gesichert wird, wie lange aufbewahrt und wann zuletzt zurückgespielt.', 40,
    '[
      {"key":"quelle","label":"Quelle","type":"text","required":true,"show_in_list":true},
      {"key":"ziel","label":"Ziel","type":"text","show_in_list":true},
      {"key":"verfahren","label":"Verfahren","type":"select","show_in_list":true,
       "options":["Vollsicherung","Inkrementell","Differenziell","Abbild","Synchronisation"]},
      {"key":"zeitplan","label":"Zeitplan","type":"text","show_in_list":true},
      {"key":"aufbewahrung","label":"Aufbewahrung","type":"text"},
      {"key":"verschluesselt","label":"Verschlüsselt","type":"checkbox"},
      {"key":"geraet","label":"Gerät in der Doku","type":"device_ref"},
      {"key":"konzept","label":"Backup-Konzept (Dokument)","type":"document_ref"},
      {"key":"letzter_rueckspieltest","label":"Letzter Rückspieltest","type":"date"},
      {"key":"naechster_rueckspieltest","label":"Nächster Rückspieltest","type":"date","expires":true,"show_in_list":true}
    ]'::jsonb,
    'system'
  ),
  (
    'Domain', 'globe',
    'Internet-Domäne mit Registrar und Ablaufdatum.', 50,
    '[
      {"key":"domain","label":"Domäne","type":"text","required":true,"show_in_list":true},
      {"key":"registrar","label":"Registrar","type":"text","show_in_list":true},
      {"key":"inhaber","label":"Inhaber laut Whois","type":"text"},
      {"key":"nameserver","label":"Nameserver","type":"textarea"},
      {"key":"auto_verlaengerung","label":"Automatische Verlängerung","type":"checkbox","show_in_list":true},
      {"key":"verwaltung_url","label":"Verwaltungsoberfläche","type":"url"},
      {"key":"ablauf","label":"Läuft ab am","type":"date","expires":true,"required":true,"show_in_list":true}
    ]'::jsonb,
    'system'
  ),
  (
    'SSL-Zertifikat', 'lock',
    'Zertifikat mit Aussteller, Einsatzort und Gültigkeitsende.', 60,
    '[
      {"key":"common_name","label":"Common Name","type":"text","required":true,"show_in_list":true},
      {"key":"san","label":"Weitere Namen (SAN)","type":"textarea"},
      {"key":"aussteller","label":"Aussteller","type":"text","show_in_list":true},
      {"key":"erneuerung","label":"Erneuerung","type":"select","show_in_list":true,
       "options":["Automatisch (ACME)","Manuell"]},
      {"key":"eingesetzt_auf","label":"Eingesetzt auf","type":"text","show_in_list":true},
      {"key":"geraet","label":"Gerät in der Doku","type":"device_ref"},
      {"key":"gueltig_bis","label":"Gültig bis","type":"date","expires":true,"required":true,"show_in_list":true}
    ]'::jsonb,
    'system'
  ),
  (
    'Wartungsvertrag', 'file-text',
    'Vertrag mit Anbieter, Leistung, Laufzeit und Kündigungsfrist.', 70,
    '[
      {"key":"anbieter","label":"Anbieter","type":"text","required":true,"show_in_list":true},
      {"key":"vertragsnummer","label":"Vertragsnummer","type":"text","show_in_list":true},
      {"key":"leistung","label":"Leistungsumfang","type":"textarea"},
      {"key":"reaktionszeit","label":"Reaktionszeit","type":"text","show_in_list":true},
      {"key":"kuendigungsfrist","label":"Kündigungsfrist","type":"text"},
      {"key":"ansprechpartner","label":"Ansprechpartner","type":"email"},
      {"key":"vertragsdokument","label":"Vertrag (Dokument)","type":"document_ref"},
      {"key":"laufzeit_bis","label":"Laufzeit bis","type":"date","expires":true,"show_in_list":true}
    ]'::jsonb,
    'system'
  ),
  (
    'Telefonanlage', 'phone',
    'Anlage mit Anschlussart, Rufnummernblock und Wartungsende.', 80,
    '[
      {"key":"hersteller","label":"Hersteller","type":"text","required":true,"show_in_list":true},
      {"key":"modell","label":"Modell","type":"text","show_in_list":true},
      {"key":"anschlussart","label":"Anschlussart","type":"select","show_in_list":true,
       "options":["SIP-Trunk","ISDN","Analog","Hybrid"]},
      {"key":"anbieter","label":"Anbieter","type":"text","show_in_list":true},
      {"key":"rufnummernblock","label":"Rufnummernblock","type":"text"},
      {"key":"nebenstellen","label":"Nebenstellen","type":"number"},
      {"key":"verwaltung_url","label":"Verwaltungsoberfläche","type":"url"},
      {"key":"geraet","label":"Gerät in der Doku","type":"device_ref"},
      {"key":"wartung_bis","label":"Wartung bis","type":"date","expires":true,"show_in_list":true}
    ]'::jsonb,
    'system'
  )
) AS v(name, icon, description, sort_order, fields_json, created_by)
WHERE NOT EXISTS (SELECT 1 FROM asset_types);
