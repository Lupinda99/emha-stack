# Auftrag: doku — Anbindung an den zentralen Kundenstamm + Erneuerungs-Erinnerung (2026-09-21)

Zuständigkeit: `doku/` und `docs/module/doku.md`. Keine Commits. Produktivdaten vorhanden:
nur additive Migration `doku/migrations/016_central_customers.sql`; Migrationen 001–015 bleiben
unverändert; `crypto-fields.js`, Lösch- und Exportpfade und die Agent-API bleiben unverändert.

Vorher lesen: `docs/superpowers/specs/2026-09-21-kundenstamm-design.md` (Design, insbesondere
„Client-Bibliothek" und „Rollout"), `docs/module/customers.md` (Abschnitt „Für App-Entwickler"),
`customers/client/customers-sync.js` (die Bibliothek; `pgAdapter`), `doku/server.js`
(Kundenrouten `/api/customers*`, Soft-Delete/Restore/Purge, Seed), `doku/public/app.js`
(Kundenliste/Anlegen/Umbenennen), `~/.claude/CLAUDE.md`.

## 1. Kundenstamm-Anbindung

- Migration 016: `ALTER TABLE customers ADD COLUMN IF NOT EXISTS central_id TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS number TEXT, ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT
  TRUE, ADD COLUMN IF NOT EXISTS central_version INTEGER`.
- `doku/lib/customers-sync.js` = byteidentische Kopie von `customers/client/customers-sync.js`
  (nicht anpassen — Drift bricht die CI). Einbindung mit `pgAdapter(pool, { table: "customers",
  refs: [], activeType: "bool" })` (Fremdschlüssel in doku hängen an `customers.id` und bleiben;
  Merge remappt in doku NICHT automatisch — stattdessen: bei `merged_into` die Quellzeile inaktiv
  setzen und im Log warnen, dass ein doku-Kunde von Hand zusammengeführt werden muss; das ist bei
  echten Kundendaten die sichere Wahl). Start nach `runMigrations()`; Umgebung
  `CUSTOMERS_URL`, `CUSTOMERS_INTERNAL_SECRET` (fehlt das Secret → Sync aus, Warnung im Log,
  App läuft wie bisher).
- `POST /api/customers` und `PATCH /api/customers/:id` (Name) gehen über `sync.create/rename`;
  Soft-Delete über `sync.remove` (doku's eigener Papierkorb bleibt zusätzlich bestehen);
  Restore aus dem Papierkorb reaktiviert im Kundenstamm (`PUT … status aktiv` über die
  Bibliothek, falls vorhanden, sonst direkt per fetch in `lib/central-customers.js`).
  Bei `CustomersUnavailableError` → 503 `{ error: "Kundenstamm nicht erreichbar" }`.
- `GET /api/customers` ruft vorher `sync.ensureFresh()`; Liste liefert `central_id`, `number`,
  `active`; inaktive Kunden erscheinen mit Wort „inaktiv" und Filter.
- UI: Kundenliste zeigt Nummer; Kundenakte-Link „Im Kundenstamm öffnen"
  (`window.stack.url("customers") + "#/kunden/" + central_id`); Anlegen-Dialog nur Name
  (Hinweis: Adresse/Kontakte im Kundenstamm).
- Interne Endpunkte für die Kundenfabrik (Auth ausschließlich `X-Internal-Auth ==
  CUSTOMERS_INTERNAL_SECRET`, timing-safe, eigene Middleware nur für `/api/internal/*`, vor der
  normalen Internal-Auth einhängen): `GET /api/internal/customers/:centralId/summary` →
  `{ items:[{label:"Geräte", value, url}, {label:"Standorte", value, url}, {label:"Offene Alarme",
  value, url}, {label:"Dokumente", value, url}, {label:"Abläufe (90 Tage)", value, url}] }`,
  `GET /api/internal/customers/:centralId/devices` → `{ devices:[{id, name, kind, location}] }`
  (devices + general_devices, ohne Zugangsdaten). Unbekannte central_id → 404.
- Seed: `seed-demo.js` legt Kunden weiterhin lokal an (Seeds laufen ohne Kundenstamm); die
  Adoption beim Start ordnet sie zu.

## 2. Erneuerungs-Erinnerung für Zugangsdaten

- In Migration 016 zusätzlich: `ALTER TABLE access_credentials ADD COLUMN IF NOT EXISTS
  rotation_interval_days INTEGER, ADD COLUMN IF NOT EXISTS last_rotated_at TIMESTAMPTZ`.
- In der bestehenden PATCH-Route der Zugangsdaten `last_rotated_at = now()` setzen, wenn der Body
  das Kennwortfeld enthält (an der Ver-/Entschlüsselung nichts ändern); Feld
  „Erneuerung alle n Tage" im Formular.
- `GET /api/ablauf` (aus dem Assets-Auftrag, `assets-routes.js`) um Einträge
  `{kind:"credential", title, date = last_rotated_at (oder created_at) + interval, daysLeft, url}`
  ergänzen; Ansicht `#/ablauf` zeigt die Art „Zugangsdaten".

## 3. Tests und Abgabe

- `doku/central-customers.test.js` (nacktes node --test) für die reine Logik
  (Summary-Zusammenbau, 404-Fälle, Middleware mit gemocktem Request) und DB-Tests in
  `doku/central-db.test.js` (TEST_DB=1, sonst skip): Migration 016 vorhanden, summary/devices
  gegen die Wegwerf-DB, PATCH setzt last_rotated_at. Sag am Ende, welche Datei in `scripts/ci.sh`
  gemountet werden muss (ci.sh nicht ändern). Dockerfile-COPY-Zeile ergänzen.
- Prüfung: `cd doku && node --test`, `node --check`. Abgabe: Dateien, Migration kurz, Routen,
  wörtliche Schlusszeilen der Tests, bewusst nicht gebaut.
