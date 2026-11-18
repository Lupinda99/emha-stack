# Welle 2 Paket K — settings als eine Quelle für Firmenangaben (Inventar alt → neu)

Audit B Q1, Q2, Q3, Q8; Audit A Abschnitt Dopplungen. Keine Funktion fällt weg, jede Angabe hat genau
eine Adresse zum Ändern. Adressen bleiben gleich (keine Weiterleitung nötig), nur ihr Inhalt ändert sich.

| Funktion | vorher | jetzt (einzige Stelle zum Ändern) | was an der alten Stelle bleibt |
|---|---|---|---|
| Geschäftszeiten je Wochentag | settings › Unternehmen (1 Block) **und** tickets › Service-Level › Geschäftszeiten (Freitext-Blöcke) | settings › Unternehmen `#/unternehmen` (1. + optional 2. Block) | tickets `#/service-level/geschaeftszeiten`: Anzeige „aus Unternehmen übernommen · ändern ↗“ |
| Bundesland / gesetzliche Feiertage | nur tickets | settings › Unternehmen (mit Feiertagsvorschau) | tickets: Anzeige + Feiertagsliste |
| Eigene freie Tage | nur tickets | settings › Unternehmen | tickets: Anzeige |
| Kalender für Tickets ohne Vertrag (24/7 / Geschäftszeiten) | tickets | tickets `#/service-level/geschaeftszeiten` (tickets-eigene SLA-Regel) | — |
| Feiertags-/Geschäftszeitenrechnung | tickets/lib/business-calendar.js | settings/client/business-calendar.js (Kopien tickets/lib, doku/lib, Drift-Test) | — |
| Geschäftszeit-Hinweis bei Massen-Neustarts (RMM) | doku fest Mo–Fr 7–18 | Zeiten aus settings (Rückfall: alte Faustregel) | — |
| E-Mail-Signatur (allgemein) | settings › Unternehmen **und** tickets › Eingang › E-Mail | settings › Unternehmen (mit Platzhaltern `{{techniker.*}}`) | tickets: Anzeige mit Link; Postfach-Signatur je Postfach bleibt in tickets |
| Karte „E-Mail-Konto“ in tickets | Karte mit .env-Erklärung | 1-Zeilen-Status mit Link „E-Mail-Konnektor ↗“ (settings `#/email`) | — |
| Büroadresse der Ortung | tickets › Ortung (leer = nicht gesetzt) | Vorgabe = Firmenanschrift aus settings › Unternehmen; eigene Adresse/Koordinaten in tickets `#/ortung` weichen ab | — |
| Benachrichtigungskanäle | settings › Chat-Kanäle (Teams/Slack/Mattermost/Generisch), status › Alarme (Kanäle), doku › RMM › Benachrichtigungen (Ziel je Regel) | settings › Kommunikation › **Kanäle** `#/chat` (dazu Discord, ntfy, E-Mail-Empfänger) | status › Alarme: Kanalliste nur Anzeige + Test, Regeln wählen Kanäle aus settings; doku: Querverweis, Ziele noch je Regel (offen) |

## Datenübernahme
- tickets: frühere Geschäftszeiten/Bundesland/freie Tage bleiben in `settings.sla_calendar` stehen
  (nur Rückfall, solange settings nie geantwortet hat), Freitext wird nicht übernommen
  (Nutzerentscheidung 18.11.). Früherer Signaturtext `mail_signature` bleibt Rückfall, solange
  settings keine Signatur hat.
- status: alte Kanäle werden beim Start einmalig nach settings übernommen (Herkunft `status:<id>`,
  idempotent), die Zeile mit Adresse bleibt stehen (Migration 18 rein additiv).
