# Auftrag: doku — Flexible Assets, Verknüpfungen, Ablauf-Dashboard (2026-09-21)

Erweiterung von `doku/` (IT-Dokumentation je Kunde, Postgres) um zwei Funktionen aus
`docs/plans/2026-09-21-funktionsparitaet-checkliste.md` (Abschnitt doku). Zuständigkeit: `doku/`
und Ergänzungen in `docs/module/doku.md`. Keine Commits.

## Rahmen

- Additive Migration `doku/migrations/015_assets_relations.sql` (neue Tabellen). Migrationen
  001–014 bleiben unverändert; 014 (Kundendokumente von heute) ist die Stilvorlage und wurde auf
  einer Wegwerf-Kopie erfolgreich geprobt. Nummer 016 ist reserviert.
- Vorher lesen: `doku/server.js` (Aufbau, Einhängen von `documents-routes.js` per
  `register(app, deps)`, audit_log, id-param), `doku/documents-routes.js` und
  `doku/public/documents-ui.js` (heutiges Muster für Routen und UI-Modul), `doku/public/app.js`
  (Hash-Router, Kunden-Reiter, Dialoge, escapeHtml), `doku/migrations/011`–`014`,
  `~/.claude/CLAUDE.md`, `shared/design.html`.
- Neue Routen in `doku/assets-routes.js` (gleiches Register-Muster), UI in
  `doku/public/assets-ui.js`, reine Logik in `doku/assets.js`.

## 1. Flexible Assets (Vorbild IT Glue)

- `asset_types(id, name UNIQUE lower, icon (fester Satz von ~12 Inline-SVG-Namen), description,
  fields_json JSONB, sort_order, archived, created_by, created_at, updated_at)` — global.
  `fields_json` = Array `{key, label, type, options[], required, show_in_list, expires}` mit
  `type` ∈ text|textarea|number|date|checkbox|select|url|email|device_ref|document_ref.
  Mitgelieferte Typen per Migration (`WHERE NOT EXISTS`): Drucker/MFP, Firewall,
  Microsoft-365-Tenant, Backup-Job, Domain, SSL-Zertifikat, Wartungsvertrag, Telefonanlage.
- `assets(id, customer_id FK CASCADE, type_id FK, name, values_json JSONB, tags_json JSONB, notes,
  created_by, updated_by, created_at, updated_at, deleted_at, deleted_by)`; Indizes
  `(customer_id, type_id)` partiell, GIN auf `values_json`, tsvector-GIN auf name + Wertetext.
- Werte gegen `fields_json` validieren (Typ, Pflicht, Optionen, ISO-Datum, Zahl). `device_ref`
  verweist auf devices/general_devices desselben Kunden, `document_ref` auf documents desselben
  Kunden (nur IDs).
- Routen: `/api/asset-types` CRUD (Typ mit Assets nicht löschbar, nur archivierbar; Typen
  bearbeiten mit derselben Gruppenprüfung wie Dokumentvorlagen in documents-routes.js),
  `/api/customers/:id/assets?type=&q=&tag=`, `/api/assets/:id` GET/PATCH/DELETE/restore,
  Treffertyp „Asset" in `/api/search`, CSV-Export je Typ und Kunde.
- `GET /api/ablauf?days=90&customerId=` liefert alle Assets mit `expires`-Feldern in Reichweite
  als `{kind:"asset", customer, title, date, daysLeft, url}` plus die vorhandene
  Lizenz-Ablauflogik aus `/api/licenses/expiring` (wiederverwenden, nicht kopieren).
- UI: Kunden-Reiter „Assets" (Typ-Auswahl links, Tabelle mit den `show_in_list`-Feldern,
  Formular aus `fields_json` generiert, Ablauffelder als Wort „läuft ab in n Tagen"/„abgelaufen");
  Verwaltung `#/verwaltung/asset-typen` mit Feld-Editor (hinzufügen/entfernen/hoch/runter, Typ,
  Optionen, Pflicht, Listenanzeige, Ablauf); Ansicht `#/ablauf` mit Filter Zeitraum/Kunde/Art
  (löst `#/lizenzen-ablauf` ab, alter Hash leitet weiter); Kachel „n Abläufe in 90 Tagen" auf dem
  Kunden-Dashboard.

## 2. Beidseitige Verknüpfungen (Related Items)

- `relations(id, customer_id, a_type, a_id, b_type, b_id, label, created_by, created_at,
  UNIQUE über das ungeordnete Paar)`; Typen device|general_device|credential|license|location|
  document|asset|it_user.
- Routen `GET /api/related?type=&id=` (beide Richtungen mit Anzeigename und Link-Hash je
  Zieltyp), `POST /api/relations`, `DELETE /api/relations/:id`. Bestehende `document_links`
  bleiben und werden in `GET /api/related` mit eingeblendet (kein Datenumzug).
- UI-Baustein „Verknüpfungen" auf Gerät-, Lizenz-, Dokument- und Asset-Ansicht mit
  Hinzufügen-Dialog (Typwahl plus Suche im Kunden).

## 3. Seed, Tests, Abgabe

- `seed-demo.js`: je Demo-Kunde 3–5 Assets (Firewall, M365-Tenant, Domain mit Ablauf in 40
  Tagen, Backup-Job) und zwei Verknüpfungen; idempotent.
- Tests: reine Logik in `doku/assets.test.js` (Feldvalidierung ≥ 15 Fälle, Ablaufberechnung,
  Paar-Normalisierung); DB-Tests in `doku/assets-db.test.js` nach dem Muster von
  `documents.test.js` (TEST_DB=1, sonst skip). Dockerfile-COPY-Zeile um neue Top-Level-Dateien
  ergänzen.
- Prüfung: `cd doku && node --test`, `node --check` aller geänderten Dateien. Lokal kein
  Postgres — SQL an 011–014 gegenlesen.
- Abgabe: Dateien, Migration kurz, Routen, wörtliche Schlusszeilen der Tests, welche Testdatei in
  `scripts/ci.sh` zusätzlich gemountet werden muss (ci.sh selbst nicht ändern), bewusst nicht
  gebaut.
