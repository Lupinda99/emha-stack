# Schema-Migrationen

Stand 2026-11-19 (Architektur-Review M3). Ein Runner für alle Apps mit Datenbank:
`packages/stack-core/migrate.js` (`@emha/stack-core/migrate`).

## Neue Migration anlegen

Datei in `<app>/migrations/`:

```
<app>/migrations/YYYYMMDDHHMM_kurzer_name.sql
<app>/migrations/YYYYMMDDHHMM_kurzer_name.js
```

- Zeitstempel = Zeitpunkt des Anlegens (UTC oder lokal, egal — er bestimmt nur die Reihenfolge).
  **Keine Nummern mehr vorab vergeben**: parallele Branches kollidieren nicht.
- Name klein, Ziffern und `_`, je App eindeutig (ohne Zeitstempel).
- `.sql` wird unverändert ausgeführt. `.js` exportiert `up(db, ctx)`:
  SQLite (better-sqlite3 bzw. node:sqlite in lookup) **synchron**, Postgres `async up(client, ctx)`
  mit einem pg-Client innerhalb der Transaktion. doku übergibt in `ctx`
  `{ encryptField, decryptField, fieldAad, logAudit }` für Datenschritte mit Feldverschlüsselung.
- Kein `BEGIN`/`COMMIT` in der Datei: der Runner legt jede Migration samt Buchungseintrag in genau eine
  Transaktion. In SQLite gehen deshalb weder `PRAGMA foreign_keys` noch `VACUUM` in einer Migration.
- Additiv bevorzugen; Daten werden nicht still umgeschrieben. Vor dem Ausrollen auf einer
  Wegwerf-Kopie proben (siehe unten).

## Was der Runner tut

- Buchführung je Datenbank in `stack_migrations (name, checksum, applied_at)`. (Nicht
  `schema_migrations`: den Namen belegen doku und lookup schon mit anderen Spalten.)
- Prüfsumme = sha256 des Dateiinhalts mit CRLF → LF. Weicht sie bei einer angewendeten Datei ab,
  **bricht der Start ab**. Eine angewendete Datei ohne Datei im Image (Rollback auf älteres Image)
  ergibt nur eine Warnung.
- Postgres: `pg_advisory_lock` für die Dauer des Laufs (zwei gleichzeitige Starts wenden nichts doppelt an).
  SQLite: `BEGIN IMMEDIATE` je Migration, der Eintrag wird darin erneut geprüft.
- Läuft **nach** dem alten Mechanismus der App (siehe Tabelle) und nur für Dateien im neuen Format.

## Alte Mechanismen (eingefroren)

| App | alt (läuft zuerst, unverändert) | Runner-Aufruf |
|---|---|---|
| doku | `migrations/NNN_*.sql` bis 080 (`schema_migrations`) + `data-migrations.js` | `server.js` `initDb()` nach den Datenschritten |
| go / know / profile | `schema.sql` je Start (+ go `migrateV2`, know `portal.ensureSchema`) | nach `initDb` |
| customers, tickets, portal, settings, emergency, status, runbooks | Array `MIGRATIONS` + `schema_version` in `lib/db.js` | am Ende von `migrate(db)` |
| lookup | Array `MIGRATIONS` + `schema_migrations` (node:sqlite) | am Ende von `migrate(db)` |
| pass, speak | idempotente `ALTER`/`PRAGMA table_info`-Schritte | nach den Altschritten |

Tabellen, die ein Modul erst zur Laufzeit selbst anlegt (`ensureSchema` z. B. settings `roles`,
status `dmarc`, know `portal`), gibt es beim Runner-Lauf auf einer **leeren** Datenbank noch nicht. Eine
Migration, die eine solche Tabelle ändert, ruft deshalb vorher das `ensureSchema` des Moduls auf
(`.js`-Migration) oder legt die Tabelle mit `IF NOT EXISTS` an.

Eingefroren heißt: nichts mehr ergänzen. `scripts/test/migrations.test.js` hält den Stand in
`scripts/test/fixtures/migrations-frozen.json` fest (doku-Altdateien mit Prüfsumme, Versionslisten der
`MIGRATIONS`-Arrays, `schema.sql` von go/know/profile).

## Prüfungen

| Wo | Was |
|---|---|
| Start jeder App | Format, Prüfsumme angewendeter Dateien → Abbruch bei Abweichung |
| `scripts/test/migrations.test.js` (CI, modulübergreifend) | jede DB-App ruft den Runner, nur gültige Dateinamen, Namen eindeutig, Altmechanismen unverändert |
| `scripts/ci.sh` „Migrationen …" | doku `schema_migrations` und `stack_migrations` in doku/go/know/profile gegen die Dateien; `git diff --diff-filter=MD origin/main...HEAD -- '*/migrations/*'` (ausgerollte Dateien weder ändern noch löschen; `MIG_BASE=<ref>` ändert den Vergleichspunkt) |
| `packages/stack-core/test/migrate*.test.js` | Runner selbst (SQLite in-memory; Postgres im doku-Image mit Wegwerf-DB) |

## Proben auf einer Wegwerf-Kopie

- Postgres: `CREATE DATABASE <db>_migtest TEMPLATE <db>`, App-Image mit `PGDATABASE=<db>_migtest`
  starten bzw. den Runner direkt aufrufen, danach `DROP DATABASE`.
- SQLite: Datei (samt `-wal`) aus dem Volume kopieren und den Runner darauf laufen lassen.
- Läuft die App bereits (Verbindungen offen), geht `TEMPLATE` nicht: dann
  `CREATE DATABASE <db>_migtest OWNER <eigentümer>` und `pg_dump <db> | psql <db>_migtest`.
