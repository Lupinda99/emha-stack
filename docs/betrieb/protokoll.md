# Zentrales Protokoll (settings → Protokoll → Alle Apps)

Stand 2026-10-01 (Nachtlauf „Verbundenheit“, Paket P12). Code: `settings/lib/audit-central.js`
(Speicher, Kette, Prüfung, Anker, Aufbewahrung), `settings/lib/audit-collector.js` (Sammler),
`settings/client/audit-export.js` (gemeinsame Bibliothek der Export-Routen, byte-identische Kopien
unter `<app>/lib/audit-export.js`), je App `lib/audit-source.js` (Feld-Allowlist).

## Was es ist

Die Apps behalten ihre eigenen Protokolle — die sind führend. settings holt jede Minute aus jeder
App `GET /api/internal/audit-export?since=<cursor>&limit=500`, prüft jede Zeile, normalisiert den
Akteur auf den Benutzernamen und hängt sie an eine Hash-Kette in `audit_central` (SQLite von
settings, im Backup über das Volume `settings_data`).

| App | Tabelle(n) | Geheimnis der Route |
|---|---|---|
| doku | `audit_log` | `CUSTOMERS_INTERNAL_SECRET` (wie `/attention`) |
| customers | `changes` | `CUSTOMERS_SECRET_SETTINGS` (Allowlist in `lib/caller-auth.js`) |
| tickets | `ticket_events` (nur Änderungsarten), `api_audit`, `webhook_admin_log`, `automation_log` | `CUSTOMERS_INTERNAL_SECRET` |
| runbooks | `audit_log` | `CUSTOMERS_INTERNAL_SECRET` |
| know | `entry_events` | `CUSTOMERS_INTERNAL_SECRET` |
| portal | `audit` (ohne Kontaktkennung) | `PORTAL_AUDIT_SECRET` (nur portal + settings) |
| lookup | `history` | `CUSTOMERS_INTERNAL_SECRET` |
| status | `alert_log` (nur Handlungen) | `CUSTOMERS_INTERNAL_SECRET` |
| emergency | `revisions` | `CUSTOMERS_INTERNAL_SECRET` |
| settings | `audit` (lokal, ohne HTTP) | – |

pass hat kein Prüfprotokoll und fehlt deshalb. Jede Route nimmt zusätzlich nur settings als Aufrufer
an (`X-Stack-Caller: settings`, mit den Dienst-Tokens aus P1 `req.serviceCaller`).

## Die Kette

Jede Zeile trägt `prev_hash` (Fingerabdruck der vorigen Zeile) und
`hash = sha256(prev_hash + "\n" + kanonisches JSON der Zeile ohne hash)`; die erste Zeile beginnt
mit 64 × „0“. Kanonisch heißt: Schlüssel alphabetisch, keine Leerzeichen. In den Hash gehen `id`,
`app`, `source_id`, `ts`, `actor_username`, `actor_raw`, `customer_central_id`, `entity_type`,
`entity_id`, `action`, `detail_sha256`, `prev_hash`, `imported_at` ein.

Das Detail selbst steht nur über `detail_sha256` in der Kette. So lässt sich ein Detail aus
Datenschutzgründen schwärzen (`detail = NULL`, `redacted_at`, Funktion `redact()`), ohne dass die
Kette bricht; ein verändertes Detail fällt trotzdem auf, weil sein sha256 nicht mehr passt.

**Schwärzen beim endgültigen Löschen** (Paket H1, 2026-10-02; Übersicht `aufbewahrung.md`):
`POST /api/internal/audit/redact` `{customerCentralId}` — nur mit Dienst-Token (Allowlist doku und
customers, keine Übergangs-Geheimnisse). Der **Kundenstamm** schwärzt beim systemweiten endgültigen
Löschen alle Apps, **doku** beim Leeren seines eigenen Papierkorbs nur die doku-Kopie. Beide merken
den Auftrag vor (customers: `meta.audit_redact_pending`, doku: Tabelle `audit_redact_queue`) und
melden ihn erneut, bis settings bestätigt (täglich bzw. stündlich). Die Schwärzung wird in
`audit_central_redactions` gemerkt: Zeilen desselben Kunden (und Bereichs), die erst danach
eingesammelt werden, landen gleich geschwärzt in der Kette. Jede Schwärzung steht im
settings-Protokoll (`audit.central.redact`, Akteur `dienst:<app>`, nur Kennung und Anzahl).

Wer eine Zeile ändert oder löscht, bricht die Kette ab dieser Stelle. Wer die ganze Kette danach neu
durchrechnet, fällt am **Tagesanker** auf: einmal täglich (Berlin) speichert settings die letzte
Zeile und ihren Hash in `audit_anchors`. Der CSV-Export trägt am Ende Kettenende und letzten Anker —
wer diese Werte außerhalb ablegt (Mail, Ticket, Ausdruck), kann später beweisen, dass sich bis dahin
nichts geändert hat.

## Kette prüfen

Knopf **Kette prüfen** oder `POST /api/audit/verify` (nur Admins). Rechnet blockweise alle Zeilen
nach, schreibt nichts außer einem Eintrag im settings-Protokoll (`audit.central.verify`). Ergebnis:

- `ok: true` — alle Zeilen und alle Tagesanker stimmen.
- `firstBrokenId: N` — ab Zeile N passt der Fingerabdruck nicht (Zeile geändert, gelöscht oder
  eingeschoben). Die App-Protokolle sind davon nicht betroffen; dort nachsehen, was zur Zeit der
  Zeile N wirklich geschah.
- `anchors.broken > 0` bei sonst stimmiger Kette — die Kette wurde neu durchgerechnet. Die Datei
  `settings.sqlite` ist manipuliert worden: Backup vom Tag des Ankers zurückspielen und vergleichen.

Selbst nachrechnen (ohne settings): der CSV-Export enthält hinter den lesbaren Spalten alle Felder,
die in den Hash eingehen, roh (`source_id`, `ts` in ms, `imported_at`, `detail_sha256`,
`prev_hash`, `hash`). Leere Zellen sind `null`, `id`/`ts`/`imported_at` Zahlen; ein vorangestelltes
`'` vor `= + - @` (Schutz vor Formeln in Tabellenprogrammen) gehört nicht zum Wert. Je Zeile
`sha256(prev_hash + "\n" + JSON)` mit den 13 Feldern alphabetisch sortiert rechnen und mit `hash`
vergleichen; `sha256(Detail)` muss `detail_sha256` ergeben (außer bei „(geschwärzt)“). Ein Export
mit Filter ist eine Auswahl — lückenlos prüfen lässt sich nur der ungefilterte.

## Aufbewahrung

`audit_central_retention_days` (kv, Vorgabe 730) — nur Anzeige. Einmal täglich zählt der Sammler
ältere Zeilen und schreibt das Ergebnis in `audit_central_archive_log` (`mode = gezaehlt`). Gelöscht
wird, wenn `audit_central_delete_enabled` (kv) nicht `false` ist UND ein Tagesanker die Strecke
abdeckt — dann eine zusammenhängende Strecke vom Anfang der Kette (`mode = geloescht`, mit
`through_id`/`through_hash`, ab dem die Prüfung weiterrechnet). **Vorgabe seit Paket H1
(2026-10-02): an.** Nicht gesetzt heißt Vorgabe; wer nicht löschen will, setzt den Schlüssel
ausdrücklich auf `false` (bleibt dann aus).

## Einrichten und Störungen

- **portal anbinden**: `PORTAL_AUDIT_SECRET` (64 Hex, `openssl rand -hex 32`) in `.env` eintragen,
  `docker compose up -d portal settings`. Ohne den Wert zeigt „Stand je App“ bei portal
  „– Nicht angebunden“.
- **„! Fehler“ bei einer App**: Hinweis-Spalte lesen. `HTTP 404` = Geheimnis passt nicht,
  `HTTP 403` = Aufrufer nicht settings, `nicht erreichbar` = Container weg.
- **Abgelehnt > 0**: die App liefert Zeilen, die die Prüfung nicht bestehen (z. B. Zeitpunkt
  fehlt). Sie fehlen zentral, in der App stehen sie weiter.
- **Postgres-Apps (doku, know)**: Zeilen erscheinen erst, wenn sie fünf Minuten alt sind — Postgres
  macht neue IDs erst beim COMMIT sichtbar, der Cursor soll nie über eine offene springen.
  tickets wartet ebenso, weil es Verlaufseinträge fünf Minuten lang zusammenführt.
- Ziel-URLs `http://<app>:3000`, abweichend über `<APP>_URL` in der Umgebung von settings.

## Datenschutz

Zentral stehen keine Kontaktdaten: customers liefert bei Kontaktzeilen keine Zusammenfassung und nie
Diff-Werte, tickets bei Feldänderungen nur Feldnamen, portal keine Kontaktkennung, emergency bei
Kontakten keine Zusammenfassung. Geheimnismuster (Passwort:, token=, URL-Zugangsdaten, PEM,
Lizenzschlüssel, lange Zufallsfolgen) und IP-Adressen über /24 hinaus werden in jeder App vor dem
Export und in settings noch einmal entfernt.
