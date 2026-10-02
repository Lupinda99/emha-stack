# Aufbewahrung und Löschen — Übersicht

Stand 2026-10-02 (Paket H1 „Härtung klein“). Diese Seite sagt, **wie lange** etwas liegen bleibt
und **was beim endgültigen Löschen eines Kunden** passiert. Die Details stehen bei den Apps; hier
nur die Fristen, die Schalter und die Stellen im Code. Grundsatz: nicht gesetzte Werte sind die
Vorgabe — eine Installation, die einen Schalter nie angefasst hat, übernimmt sie mit dem Update.

## Fristen

| Was | Frist | Vorgabe / Schalter | Wo |
|---|---|---|---|
| Zentrales Protokoll (settings, alle Apps) | 730 Tage | Löschen **an** (seit H1); `audit_central_delete_enabled` = `false` schaltet ab, `audit_central_retention_days` nur Anzeige | `settings/lib/audit-central.js` `retentionSettings`/`runRetention`, täglich im Sammler; gelöscht wird nur, was ein Tagesanker abdeckt (`docs/betrieb/protokoll.md`) |
| Export-Pakete des Kundenstamms (`CUSTOMERS_EXPORT_DIR`) | Datei 24 h, Nachweis 90 Tage | fest (`TTL_MS`, `RECORD_KEEP_DAYS`) | `customers/lib/export-package.js` `cleanupExports`, stündlich |
| Freigegebene Monatsberichte (tickets, `TICKETS_REPORTS_DIR`, Volume `tickets_reports`) | solange die Freigabe besteht | Zurücknehmen oder neu Freigeben löscht die alte Datei; Dateien ohne Zeile täglich weg | `tickets/lib/report-files.js` (`sweepOrphans`) |
| Papierkorb Kundenstamm | 30 Tage (7–365) | Einstellung „Papierkorb-Frist“ | `customers/lib/trash.js` `purgeExpired`, täglich |
| Papierkorb doku (Kunde) | 30 Tage | fest (`CUSTOMER_PURGE_DAYS`) | `doku/server.js` `purgeDeletedCustomers`, stündlich |
| Papierkorb doku (Datensätze) | 30 Tage | fest | `doku/trash.js` `purgeTrash` |
| doku-Messwerte, Befehle, Inventar-Eingang, Alarme … | je Tabelle | teils per Umgebung (`RMM_METRICS_*_DAYS`) | `doku/retention.js` |
| Verlauf der Apps (doku `audit_log` u. a.) | unbegrenzt | — | die App-Protokolle bleiben führend; aufgeräumt wird nur die zentrale Kopie |

## Endgültiges Löschen eines Kunden

1. **Kundenstamm** (systemweit, nach der Papierkorb-Frist oder „Jetzt endgültig löschen“):
   Kontakte hart gelöscht, Stammdaten geleert, Name/Nummer bleiben als Grabstein, Ereignisse und
   Befunde weg, Portal-Spuren und Service-Desk-Anonymisierung über Warteschlangen. **Neu (H1):** die
   Kennung wandert in `meta.audit_redact_pending`; customers meldet sie settings
   (`POST /api/internal/audit/redact`, Dienst-Token) und settings schwärzt die Details dieses
   Kunden im zentralen Protokoll **in allen Apps**. Bestätigt settings nicht, versucht es der
   tägliche Aufräumlauf erneut (`customers/lib/audit-redact-queue.js`).
2. **doku** (Papierkorb geleert, 30 Tage nach dem Löschen in doku): Anhänge, Datensätze, Kunde.
   **Neu (H1):** vorher merkt doku die zentrale Kennung in `audit_redact_queue` (Migration 068) vor
   und meldet sie settings; settings schwärzt nur die **doku-Kopie** — die anderen Apps folgen,
   wenn der Kundenstamm den Kunden systemweit löscht. Wiederholt stündlich, bis settings bestätigt
   (`doku/lib/audit-redact.js`).
3. **settings** schwärzt: `detail = NULL`, `redacted_at`; die Hash-Kette bleibt prüfbar, weil sie
   über `detail_sha256` läuft. Die Schwärzung wird gemerkt (`audit_central_redactions`), Zeilen des
   Kunden, die erst später eingesammelt werden, landen gleich geschwärzt. Zeitpunkt, App, Aktion und
   die Kennung bleiben stehen — dass es den Kunden gab und was wann geschah, ist kein Detail.

Der Weg ist **nur mit Dienst-Token** offen (`settings/lib/internal-callers.js`: doku, customers);
ohne eigenen Dienstschlüssel (`SERVICE_KEY_DOKU` bzw. `SERVICE_KEY_CUSTOMERS`) fragt die App gar
nicht erst und meldet im Log „kein Dienstschlüssel“ — der Auftrag bleibt vorgemerkt.

## Prüfen

```bash
cd /opt/stack
# Offene Schwärzungen in doku (sollte leer sein, sonst last_error ansehen)
docker compose exec -T postgresql psql -U authentik -d doku -c \
  "SELECT central_id, attempts, last_error, last_try_at FROM audit_redact_queue"
# … im Kundenstamm
docker compose exec -T customers node -e \
  "console.log(require('./lib/db').getMeta(require('./lib/db').getDb(),'audit_redact_pending'))"
# Was settings geschwärzt hat
docker compose exec -T settings node -e \
  "console.log(require('./lib/db').getDb().prepare('SELECT * FROM audit_central_redactions').all())"
```

Log-Zeilen: „Schwärzung(en) im zentralen Protokoll noch offen (settings: http-403 …)“ — Allowlist
oder Schlüssel prüfen (`docs/betrieb/service-auth.md`).
