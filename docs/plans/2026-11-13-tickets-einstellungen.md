# tickets: Einstellungen neu gegliedert (Audit B, Paket W1-T, 2026-11-13)

Ziel: die lange Sammelseite `#/admin` (4 500 px, sechs Themen, fünf Speichern-Knöpfe) und die zwölf
Einstellungsseiten mit zweiter Navigationsspalte werden zu **sechs Bereichen mit eigener Adresse**.
Keine Funktion geht verloren; nur Ort, Beschriftung und Speichermodell ändern sich. Keine API-,
Datenbank- oder Rechteänderung.

## Aufbau

- Die Bereiche stehen als **Reiter unter dem Kopf**, die Unterseiten eines Bereichs als **Pillen**
  (`.tabs.is-pills`) darunter. Die frühere `.side-nav` (zweite Spalte neben der App-Leiste) entfällt.
- Jeder Bereich hat einen `.view-header`: H1 = Name des Bereichs (wie sein Reiter), ein
  Einleitungssatz je Unterseite. Pfad: Service Desk › Einstellungen › Bereich.
- Adressen: `#/<bereich>/<unterseite>`. Ohne Unterseite öffnet die erste erlaubte. Rechte unverändert
  (je Seite wie bisher in `PAGES`); Bereiche und Pillen ohne Recht entfallen.
- Die Seitenleisten-Zeile „Einstellungen“ führt zur ersten erlaubten Unterseite.
- Quelle der Struktur: `tickets/public/work-shell-map.js` (`SETTINGS_AREAS`), geprüft in
  `tickets/test/work-shell-map.test.js`.

## Speichermodell

Alle Einstellungskarten speichern sich selbst (bestehendes Muster `wireAutosaveForm`, `autosave.js`):
Änderung → nach kurzer Pause gespeichert, darunter die Statuszeile „Gespeichert ✓ hh:mm“ bzw.
„Speichern fehlgeschlagen ✕“. **Kein Speichern-Knopf mehr** in Einstellungskarten; der Seitenwechsel
spült wie bisher Ausstehendes (`flushAllAutosaves`). Neu auf dieses Muster gebracht: Service-Level
(2 Karten), Signatur, Kundenantwort, Alarme als Tickets, KI-Einordnung (Knöpfe entfernt),
**Monatsbericht-Versand** (war ein Sofort-Häkchen ohne Statuszeile, jetzt Schalter mit Statuszeile),
**Ortung** (war Knopf, jetzt Autosave; Hinweis bei nicht gefundener Büroadresse bleibt).
Dialoge (Postfach, Regel, 3CX-Anlage, API-Schlüssel, Webhook, Ort) behalten ihre Dialogform:
bestehende Einträge speichern automatisch („Fertig“), neue legt der Knopf an.

## Inventar alt → neu

| Früher (Adresse · Karte) | Jetzt (Adresse) | Bemerkung |
|---|---|---|
| `#/admin` · SLA-Standardwerte | `#/service-level/zeiten` | Reaktions- und Lösungszeiten |
| `#/admin` · Geschäftszeiten und Feiertage | `#/service-level/geschaeftszeiten` | unverändert funktional; Verlagerung nach settings wartet auf Entscheidung |
| `#/admin` · Kundenantwort auf erledigte Tickets | `#/ablaeufe/kundenantwort` | |
| `#/admin` · Alarme als Tickets (inkl. Sturmschutz) | `#/ablaeufe/alarme` | |
| `#/admin` · KI-Einordnung neuer Tickets (inkl. DSGVO-Kasten, Kostentabelle) | `#/erweitert/ki` | selten gebraucht; Verlagerung nach settings (T6) bleibt offen |
| `#/admin` · Monatsbericht (Versandschalter) | `#/ablaeufe/berichte` | Audit schlug Auswertung vor; hier als eigene Seite unter Abläufe, damit alle Schalter in den Einstellungen bleiben |
| `#/email` · E-Mail-Konto (Status) | `#/eingang/email` | Env-Variablen aus dem Text entfernt, Verweis auf das Handbuch |
| `#/email` · Postfächer, Routing-Regeln, Regel probieren | `#/eingang/email` | |
| `#/email` · Signatur | `#/eingang/email` | funktional unverändert; Verlagerung nach settings wartet |
| `#/telefonie` | `#/eingang/telefonie` | |
| `#/customers` (Kunden-Meldeformulare) | `#/eingang/formulare` | heißt „Meldeformulare“ |
| `#/automationen` | `#/ablaeufe/automationen` | |
| `#/wartungsplaene` (auch `?plan=<id>` aus der Planung) | `#/ablaeufe/wiederkehrend` | „Wartungspläne“ heißen **Wiederkehrende Tickets** |
| `#/kategorien` · Kategorien, Tags | `#/stammdaten/kategorien` | „Kategorien & Ticket-Tags“ |
| `#/kategorien` · Gruppen | `#/stammdaten/teams` | „Teams“ |
| `#/kategorien` · Ticket-Vorlagen (Kopf-Knopf „Vorlage anlegen“) | `#/stammdaten/vorlagen` | Knopf gehört jetzt nur zu dieser Seite |
| `#/textvorlagen` | `#/stammdaten/textbausteine` | |
| `#/zeitarten` | `#/stammdaten/zeitarten` | |
| `#/ortung` | `#/ortung` | Adresse gleich, Speichern jetzt automatisch |
| `#/api` (API & Webhooks) | `#/erweitert/api` | |
| Leiste „Papierkorb ↗“ (Sprung in den Kundenstamm) | entfällt | kein Funktionsverlust: der Papierkorb liegt unverändert im Kundenstamm (Audit T5) |

Alle früheren Adressen leiten per `history.replaceState` auf die neue weiter (Query bleibt, z. B.
`?plan=`); `#/admin` führt auf den ersten Bereich.

## Begriffe

- „Wartungspläne“ → **Wiederkehrende Tickets** (Seite, Knöpfe, Dialoge, Meldungen, Quelle am Ticket,
  Handbuch). Intern bleiben `recurring`/`wartungsplan` (API, DB, Quelle).
- „Gruppen“ (Warteschlangen) → **Teams** (Beschriftungen, Leiste „Meine Teams“, Filter, Dialoge,
  Handbuch). Bedingungs-Gruppen in Automationsregeln heißen weiter „Gruppe“ (anderes Konzept).
  Intern bleiben `team`/`umfang=gruppen`.
- Leistenname = Seitentitel: Reiter und H1 heißen gleich je Bereich.

## Interna aus sichtbaren Texten

`TICKETS_*`-Variablen, `ANTHROPIC_API_KEY`, `.env`, „in der Umgebung“ stehen nicht mehr in der
Oberfläche (E-Mail-Konto, Postfächer, Alarme, KI, Webhooks, RMM-Regeln). Stattdessen ein Satz mit
Verweis auf das Handbuch; die Schlüsseltabelle steht im Handbuch-Kapitel „Einstellungen“
(Abschnitt „Service Desk: Schlüssel und Verbindungen für die Administration“).

## Nicht Teil dieses Pakets (wartet auf Entscheidung)

- Geschäftszeiten und Signatur nach settings verlagern (Q1/Q2), KI-Schlüssel/AVV zentral (T6).
- Demo-Postfächer in Prod entfernen (T4) – Nutzerentscheidung.
- Meldeformular in die Kundenakte (T5).
