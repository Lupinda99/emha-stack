# know — Wissensdatenbank für den Support

## Zweck

know sammelt Problem-/Lösungswissen aus dem Support-Alltag (Störungen, Konfigurationen,
Kundenbesonderheiten) als durchsuchbare Einträge. Eine KI strukturiert freien Fließtext beim
Erfassen automatisch in Titel/Kategorie/Tags/Problem/Lösung, ein eigener Such-Assistent beantwortet
Fragen ausschließlich aus den gespeicherten Einträgen (nie aus allgemeinem Modellwissen).

## Für wen

Rechte aus den Rollen (Einstellungen → Rollen, seit 2026-09-26; Admins immer alles, Server prüft über `lib/permissions.js`, fail-closed bei nicht erreichbaren Einstellungen): `know.lesen` (auch Suche, Assistent, PDF, Portal; ohne es nur das Handbuch),
`know.schreiben` (anlegen, bearbeiten, Anhänge hochladen, Import, Verknüpfen, Prüfen, Anheften,
Versionen), `know.loeschen` (eigene Einträge; fremde nur `admins`), `know.anhaenge-loeschen`,
`know.exportieren` (CSV), `know.freigeben` (Freigabelinks für eigene Einträge; Widerrufen darf jeder
mit Lesen) und `know.portal-global`. Ohne Rolle: alles außer `know.portal-global`. Im gesperrten
Zustand ist auch das Lesen gesperrt (503). `visibility` (intern/kunde/alle) ist reine
Einordnung/Filterung, keine Zugriffskontrolle.

## Erste Schritte

1. **Neuen Eintrag erfassen** (schmale Zeile über der Ergebnisliste öffnen): Problem und Lösung in
   eigenen Worten eintippen, „Strukturieren lassen" klicken, Vorschau prüfen/korrigieren, Sichtbarkeit
   wählen (intern/kundenspezifisch/für alle Kunden), speichern.
2. **Suchen**: Freitext, Operatoren `kategorie:`, `tag:`, `kunde:`, "exakte Phrase", `-Ausschluss`.
   Tag-Wolke und "Weitere Tags" filtern zusätzlich, gespeicherte Suchen merken sich Kategorie/Kunde/
   Text.
3. **Mit KI fragen**: beantwortet die aktuelle Sucheingabe direkt aus den Einträgen; der Blitz-FAB
   unten rechts führt ein Gespräch mit Rückfragen im selben Sichtbarkeitsrahmen.
4. **Werkzeuge-Menü** im Composer: CSV-Export, Import (CSV/Excel/PDF/Text mit KI-Vorschau),
   Wissenslücken (unbeantwortete Assistenten-Fragen), Kritisches Feedback, Prüfung fällig,
   Prüfintervalle je Kategorie.

## Funktionen

Volltextsuche (deutsches `tsvector` + Trigram-Fallback) mit Snippet-Hervorhebung, Verknüpfungen
zwischen Einträgen ("Siehe auch"), Versionshistorie mit Wort-Diff und Wiederherstellen, Anhänge
(inkl. Bild-Einfügen per Zwischenablage), Freigabelinks ohne Login, PDF-Export, „Ähnliche Lösungen"
im Detail (Trigram-Ähnlichkeit), Prüfzyklus je Kategorie mit „⚠ Prüfung fällig"-Kennzeichen in
Ergebnisliste und Detail, anonymes Hilfreich-Feedback.

Ein aus einem Ticket entstandener Artikel zeigt im Detail „Entstanden aus Ticket T-<Nr>" (Link auf
das Ticket) sowie „Verwendet in Tickets" (welche Ticket(s) über `know_entry_id` auf diesen Artikel
verweisen, live von tickets abgefragt — Ausbau-Runde 2026-09-24 "Rückverweise").

## Kundenbezug über die zentrale Kennung (Tiefe-Runde 2026-09-26, K1)

- Kundenfilter, KI-Suche/Assistent (`customerCentralId`), Console-Suche und Cockpit-Zähler lösen
  den Kunden über das Kundenverzeichnis auf (`lib/customersProxy.js` `directoryOf`: Endkunde samt
  zusammengeführter Quellkunden und deren Namen). Einträge mit Kennung werden nur über die Kennung
  zugeordnet; der gespeicherte Name zählt nur für Einträge ohne Kennung. So bleiben Einträge nach
  Umbenennen oder Zusammenführen im Kundenstamm im Filter und im Assistenten.
- Der Filter trägt die Kennung; gespeicherte Suchen und Links mit Namen werden auf die Kennung
  abgebildet. `kunde:"Name"` im Suchfeld findet auch über einen früheren Namen.
- Nachträgliche Verknüpfung beim Start und alle 6 Stunden: Einträge „kunde“ ohne Kennung werden per
  eindeutigem Namensabgleich verknüpft und mit `customer_link_source = 'auto-name'` markiert
  (Import: `import-name`) — nachvollziehbar und umkehrbar. Ein gleichnamiger Kunde im Papierkorb
  (auch über eine Zusammenführung) macht den Namen mehrdeutig; endgültig gelöschte Kunden liefert der
  Kundenstamm nicht mehr und sind nicht erkennbar. Namen werden Unicode-normalisiert (NFC) verglichen,
  auch im SQL-Filter. Mehrdeutige oder unbekannte Namen werden
  nicht geraten, sondern unter Mehr → **Kundenzuordnung prüfen** gelistet (Tabelle
  `customer_link_issues`); Admins können den Abgleich dort erneut anstoßen. Ohne erreichbaren
  Kundenstamm passiert nichts.
- Anlegen, Bearbeiten und Import setzen die Kennung ebenfalls, wenn der Name eindeutig ist.

## Protokoll und Schutz vor stillen Änderungen (Tiefe-Runde 2026-09-26)

- `entry_events` (für Admins über `GET /api/entry-events`): Löschen (mit Anhängen und Zahl der
  Versionen), Anhang entfernt, Freigabelink erstellt/widerrufen, CSV-Export, Sichtbarkeit geändert.
- Bearbeiten prüft den Stand beim Öffnen (`expected_updated_at`); hat inzwischen jemand anderes
  gespeichert, antwortet der Server 409 statt still zu überschreiben. Version und Änderung laufen in
  einer Transaktion.
- Freigabelinks für interne oder kundenspezifische Einträge nur nach ausdrücklicher Bestätigung.
- Solange ein Freigabelink offen ist (nicht widerrufen, nicht abgelaufen), ändern nur Ersteller und
  Admins den Inhalt (PATCH und Version wiederherstellen → 403 für andere; `hasOpenLink`).
- Endgültig gelöschte Kunden: frühere `entry_events`-Zeilen ihrer Einträge werden geschwärzt
  (Titel leer, `detail = {"redacted": true}`), Altfälle über Migration
  `202612031200_entry_events_redact_purged`.
- Import (CSV und KI-Vorschau) prüft jede Zeile wie ein von Hand gespeicherter Eintrag und meldet
  ungültige Zeilen mit Grund; eine Datei ohne Endung gilt als Text, nicht als CSV.
- Assistenten-Protokoll: Fragen verlieren nach 180 Tagen den Personenbezug.

## Kundenportal: Anleitungen (Tiefe-Runde portal-inhalte, A5 K2)

- Schalter **„Im Kundenportal zeigen"** in der Eintragsansicht (`PATCH /api/entries/:id/portal`,
  Recht **`know.portal`** — seit Re-Audit R3 K-R1, vorher `know.schreiben` + `know.freigeben`), nur
  für `alle` oder `kunde` mit zentraler Kennung (Freitext-Kundenname reicht nicht). Anhänge je
  Anhang „für Kunden" (`PATCH /api/attachments/:id/portal`, `know.portal`). Handbuch-Kundenkapitel
  je Kapitel (`PUT /api/handbuch/kapitel/:slug/portal`, `know.portal`, nur `zielgruppe: kunde`).
- **Festgeschriebene Fassung (Re-Audit R3 K-R1):** `visible=true` kopiert den Arbeitsstand nach
  `portal_title/_category/_template/_context/_steps` und setzt `portal_released_at/_by` — auch als
  „Neu freigeben" eines schon sichtbaren Eintrags (Ereignis `portal_released`). Das Portal (Liste,
  Suche, Detail, PDF) liest nur diese Spalten und zeigt ohne `portal_released_at` nichts.
  Bearbeiten (`PATCH /api/entries/:id`) und Wiederherstellen einer Version ändern nur den
  Arbeitsstand; die Antworten und `GET /api/entries/:id` tragen `portal_changed` (Arbeitsstand ≠
  Freigabe) — die Oberfläche zeigt dann „Änderungen seit der Freigabe" mit „Neu freigeben" (nur mit
  `know.portal`), der Editor und der Wiederherstellen-Dialog weisen darauf hin.
- Einen **portal-sichtbaren Eintrag löschen** braucht zusätzlich `know.portal` (403 sonst) und hat
  einen eigenen Warn-Dialog.
- Übernahme beim Update: schon sichtbare Einträge bekommen einmalig ihren jetzigen Stand als
  Fassung (`portal_released_by = 'übernommen'`) — der Kunde sieht nach dem Update dasselbe wie davor.
- Wird ein freigegebener Eintrag auf `intern` oder einen anderen Kunden umgestellt (Bearbeiten,
  Version wiederherstellen), fällt `portal_visible` im selben UPDATE zurück.
- Portal-Endpunkte: `lib/customer-portal.js`, gemountet unter `/api/internal/portal` VOR der
  CUSTOMERS-Sperre; Geheimnis `PORTAL_API_SECRET` + Kontext (`PORTAL_CONTEXT_SECRET`,
  `lib/portal-context.js` = Kopie aus customers). Filter in SQL, Feldliste ohne `raw_input`/
  `created_by`/Versionen. PDF über `streamEntryPdf(…, { customerView: true })`: Firmenname statt
  „Interne Wissensdatenbank", ohne Ersteller/Tags/Prüfdatum.
- Schema additiv in `schema.sql`: `entries.portal_visible`, `attachments.portal_visible`, Tabelle
  `handbook_portal`; seit K-R1 `entries.portal_title/_category/_template/_context/_steps/
  _released_at/_released_by`.
- Test: `test/customer-portal-db.test.js` läuft nur mit `KNOW_TEST_DATABASE_URL` (Wegwerf-Postgres,
  wird geleert!), sonst Skip.

## Öffentliche Pfade und was sie preisgeben

- `/share/:token` — schreibgeschützte Ansicht eines einzelnen Eintrags ohne Login (Ablauf/Widerruf
  serverseitig geprüft), inkl. Anhänge desselben Eintrags.
- `/api/internal/*` (nur mit `X-Internal-Auth`/`CUSTOMERS_INTERNAL_SECRET`, nie von außen erreichbar):
  `customers/:centralId/summary` (KB-Zähler fürs Kunden-Cockpit), `search` (fünf Titel-Treffer für
  tickets, **ohne** Sichtbarkeitsfilter — nur für vertrauenswürdige Backends, nicht für die
  Ops-Console), `console-search` (Console-Fan-out, Sichtbarkeitsfilter nach `?customer=<centralId>`),
  `attention` (überfällige Prüfungen, `severity:"info"`, max. 10). Außerdem `POST assistant` (seit
  2026-09-24): dieselbe Antwortlogik wie der Such-Assistent, für den Rückfall des doku-Assistenten
  auf die Wissensdatenbank; Grenze 15 Fragen/Minute je aufrufender App und Person
  (`X-Origin-App`/`X-Asked-By`).

## Umgebungsvariablen

`PGHOST`/`PGUSER`/`PGPASSWORD`/`PGDATABASE`, `ANTHROPIC_API_KEY`, `INTERNAL_SECRET` (Caddy↔App),
`CUSTOMERS_INTERNAL_SECRET`/`CUSTOMERS_URL` (Kundenstamm-Proxy + interne Endpunkte),
`PUBLIC_BASE_URL` (Deep-Links in Antworten an andere Apps), `DOMAIN`/`BRAND_NAME` (Whitelabel).

## Datenhaltung und Backup

Eigene Postgres-Datenbank `know` (Teil des stackweiten Backups). `schema.sql` ist vollständig
idempotent (nur `IF NOT EXISTS`/`CREATE OR REPLACE`/`DROP+CREATE TRIGGER`) und läuft bei jedem
Start erneut — know hat keine separate Migrationsmechanik, additive Änderungen gehören dort hinein.
Anhänge liegen als Dateien im Container-Volume, nicht in der Datenbank.

## Demo-Daten

`node seed-demo.js` (`--dry-run`, `--help`) legt eine feste Menge allgemeiner IT-Support-Einträge
an, idempotent nach Titel (case-insensitiv), kein Kundenbezug.

## Handbuch (seit 2026-09-25)

`/handbuch` ist ein eigener Bereich neben den Einträgen: das Handbuch des ganzen Stacks für
Mitarbeiter, Administratoren und Kunden. Die Kapitel liegen als Markdown in `know/handbuch/*.md`
(Kopf: `titel`, `teil`, `reihenfolge`, `kurz`, `zielgruppe` intern|admin|kunde), werden mit dem
Image ausgeliefert und beim Start von `lib/handbook.js` gerendert — keine Datenbank, bearbeitet wird
im Repo. Schreibweisen: `{{MARKE}}` für den Markennamen, `[Text](app:tickets#/board)` für Links in
Apps, `[Text](kapitel:slug#anker)` für Querverweise, `> [!warnung]`/`[!tipp]`/`[!gefahr]` für
Hinweiskästen. `test/handbook.test.js` lehnt tote Links/Anker, feste Hostnamen oder Markennamen und
falsche Anrede (Kundenkapitel siezen, interne duzen) ab. API: `GET /api/handbuch`
(Inhaltsverzeichnis), `/api/handbuch/kapitel/:slug`, `/api/handbuch/suche?q=` (umlautfest, alle
Wörter müssen vorkommen). Der Wissens-Assistent durchsucht das Handbuch bewusst nicht.

## Grenzen / nicht enthalten

Keine feingranulare Zugriffskontrolle über `visibility` hinaus, keine Freigabe-/Review-Workflows vor
dem Veröffentlichen, kein Geräte-/Ticket-/Runbook-Datenmodell (Verknüpfungen in der Ops-Console
beschränken sich entsprechend auf Kunde + „Siehe auch"), kein Ops-Assistant-Widget (eigener
KI-Assistent stattdessen).
