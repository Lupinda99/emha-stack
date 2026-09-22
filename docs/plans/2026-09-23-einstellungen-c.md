# Einstellungen — Agent C: Anbindung der Apps (2026-09-23)

Vertrag: `docs/superpowers/specs/2026-09-23-einstellungen-design.md` (Abschnitte 4, 5, 8 „C").
Branch: `worktree-agent-acc46ed8553826f89` (enthält `feat/einstellungen` per Merge). Nichts gepusht,
nichts deployt.

## Commits

| Commit | Inhalt |
|---|---|
| `6f4b371` | tickets: Client, Versandweg, Mail-Ereignisse, SLA-Verletzungswache, Eingang `/api/internal/mail/inbound` |
| `514d02d` | share: `share.activity` über settings |
| `daaebf1` | status: `status.outage`/`status.recovered`, E-Mail-Kanal über den zentralen Konnektor |
| `c7787b2` | doku: wöchentlicher Fristen-Digest `doku.deadlines_weekly` |
| `6c81ce4` | tickets: Eingang prüft das Secret vor dem Lesen des Rumpfs |

## Client-Bibliothek `lib/stack-mail.js`

Selbst gegen Vertrag 5 geschrieben, byteidentisch in `tickets/lib/`, `status/lib/`, `share/lib/`,
`doku/lib/` (md5 `a623d779…`). **Der Orchestrator gleicht mit A's `settings/client/stack-mail.js` ab**
und nimmt `doku/lib/stack-mail.js` in den Drift-Test `settings/test/client-copies.test.js` auf.

- `mailStatus()` → `{ok:true, configured, kind, from, inbound}` | `{ok:false, reason}`
- `sendMail(msg)` → `{ok:true, messageId}` | `{ok:false, reason, status?}` (`to` als String wird zur Liste)
- `notify(payload)` → `{ok:true, sent, skipped, queued}` (`queued` = 202) | `{ok:false, reason, status?}`
- Umgebung bei jedem Aufruf gelesen: `SETTINGS_INTERNAL_SECRET` (Pflicht), `SETTINGS_URL`
  (Vorgabe `http://settings:3000`). Nur `fetch`, keine Abhängigkeiten, wirft nie.
  `reason`: `kein-secret`, `nicht-erreichbar`, `zeitueberschreitung`, `error` aus settings (z. B.
  `kein-konnektor`) oder `http-<status>`. Zeitgrenzen 5 s (Status) / 35 s (Senden, Notify).

## Versandweg (alle vier Apps)

Eigener Umgebungs-SMTP → zentraler Konnektor → nichts. Der Zustand des Konnektors wird im
Minutentakt gemerkt (`mailStatus()`), weil `emailAvailable()` synchron gefragt wird.

- **tickets** (`lib/mail.js`): Melder-Mails (Bestätigung, Antwort mit Anhängen als Base64 ≤ 10 MB,
  Threading, Lösung) laufen ohne `TICKETS_SMTP_*` über `sendMail`. Absender im Mail-Protokoll und
  im Schleifenschutz des Eingangs = Absender des Konnektors. Verwaltung zeigt „über den zentralen
  Konnektor" bzw. „über die Umgebung".
- **Techniker-Hinweise tickets**: Mit Umgebungs-SMTP bleibt der alte Weg (direkt, 10-min-Bremse),
  **es geht dann kein notify an settings** — sonst kämen doppelte Mails. Ohne Umgebungs-SMTP geht
  jeder Glocken-Hinweis als Ereignis an settings. Die Glocke selbst ist unverändert.
- **status**: E-Mail-Alarmkanäle nutzen ohne `STATUS_SMTP_*` den Konnektor. `status.outage`/
  `recovered` gehen **immer** an settings (unabhängig vom Umgebungs-SMTP), weil es kein
  gleichwertiges Bestandsereignis gibt; ohne Konnektor verpufft der Aufruf.
- **share**: mit `SHARE_SMTP_*` wie bisher direkt an die Adresse; sonst `share.activity` an den
  Benutzernamen des Erstellers. Die Kästchen „per E-Mail benachrichtigen" erscheinen erst, wenn der
  Konnektor eingerichtet ist.

## Ereignisse

| Ereignis | Wo | Empfänger (vor Selbstausschluss/Prefs in settings) | dedupeKey |
|---|---|---|---|
| `tickets.assigned` | PATCH, Massenaktion, Regel „inaktiv", Anlage mit Zuständigem (Formular, Wartungsplan, Anlage-Regel) | neuer Zuständiger; nicht, wenn er es selbst war | `…:<ticket>:<user>:<now>` bzw. `…:anlage` |
| `tickets.new_unassigned` | jede Anlage ohne Zuständigen (intern, Formular, E-Mail, Wartungsplan) | Gruppe `tool-tickets` | `…:<ticket>` |
| `tickets.customer_reply` | Antwort per E-Mail (Eingang IMAP oder zentral), Antwort über den Statuslink | Zuständiger + Beobachter | `…:<ticket>:<10-min-Fenster>` |
| `tickets.watch_update` | Status, Kommentar/Notiz, Priorität, Zuständigkeit entfernt, Regel-Hinweise | Beobachter | `…:<ticket>:<10-min-Fenster>` |
| `tickets.sla_at_risk` | Minutenjob, bestehende SLA-Wache (einmal je Ticket), nur wenn noch nicht gerissen | Zuständiger, sonst `tool-tickets` | `…:<ticket>` |
| `tickets.sla_breached` | **neue** Verletzungswache im Minutenjob, einmal je Ticket (Verlaufseintrag `sla_breached` als Sperre) | Zuständiger + Gruppe `admins` | `…:<ticket>` |
| `status.outage` / `status.recovered` | jeder Zustandswechsel down/up (nicht im Wartungsfenster, nicht für Kunden im Papierkorb) | Gruppe `tool-status` | `…:<monitor>:<now>` |
| `share.activity` | Download (gebremst: 10-min-Fenster), Upload einzeln/als Stapel | Ersteller | `…:<share>:download:<fenster>` / `…:upload:<datei>` |
| `doku.deadlines_weekly` | Mo 06:00–07:59 Berlin, einmal je KW | Gruppe `tool-doku` | `…:<JJJJ-Www>` |

`actor` wird immer mitgegeben, wenn ein Mensch ausgelöst hat; die Apps filtern ihn zusätzlich selbst
aus der Nutzerliste. Alle Mails deutsch, kurz, mit Link (`Zum Ticket:` / `Zum Monitor:` /
`Zur Übersicht:` / `Ansehen:`). Die notify-Aufrufe blockieren keine Anfrage und keinen Prüflauf
(Hintergrund, `settle()` für Tests).

**Verletzungswache, Altbestand:** Beim ersten Lauf nach dem Update bekäme jedes schon gerissene
offene Ticket eine Mail. Deshalb: Liegt der Riss länger als 24 h zurück, wird nur der
Verlaufseintrag geschrieben, keine Mail. Die Timeline zeigt „SLA-Reaktionsfrist/Lösungsfrist
überschritten".

## Eingang `POST /api/internal/mail/inbound` (tickets)

Vor der INTERNAL_SECRET-Sperre registriert, prüft `X-Internal-Auth` = `TICKETS_INBOUND_SECRET` (nur settings + tickets kennen es; Sicherheitsreview)
(timing-safe) **vor** dem Lesen des Rumpfs (bis 30 MB). Rumpf wie Vertrag 5.5, zusätzlich optional
`headers: {name: wert}` — **Bitte an A:** settings sollte `Auto-Submitted`, `Precedence`,
`List-Id`, `Return-Path`, `X-Auto-Response-Suppress` mitschicken, sonst erkennt handleMail()
Auto-Antworten nur an Betreff/Absender.

| Antwort | Wann |
|---|---|
| 200 `{ok, action, ticketId}` | verarbeitet: `ticket`, `kommentar`, `dublette`, `auto_antwort`, `schleife`, `zu_gross`, `ohne_absender` … |
| 400 | Form kaputt (Typen, Base64, Datum, > 50 Anhänge); kaputtes JSON / zu groß → 400/413 aus dem Parser |
| 404 | falsches oder fehlendes Secret |
| 500 `verarbeitung-fehlgeschlagen` | handleMail wirft (z. B. Datenbank) → später erneut |
| 503 `durch-umgebung-belegt` + `Retry-After: 300` | `TICKETS_IMAP_*` gesetzt. **Bewusst 5xx**: settings lässt die Nachricht ungelesen; zeigen beide auf dasselbe Postfach, holt tickets' eigener Abruf sie, statt dass settings sie als gelesen markiert und dem eigenen Abruf entzieht |
| 404 | kein `TICKETS_INBOUND_SECRET` gesetzt: Endpunkt zu (auch GET) |

`GET /api/internal/mail/inbound` → `{accepting, reason}` — **Bitte an A:** damit kann settings den
Schalter „Eingehende Mails als Tickets übernehmen" als „durch Umgebung belegt" sperren (settings
kennt tickets' Umgebung nicht). Die tickets-Verwaltung liefert dasselbe als `mail.centralInbound`.

## doku: Fristen-Digest

`doku/lib/deadline-digest.js`, verdrahtet in `server.js` beim Checks-Takt (Takt 10 min, nur mit
`SETTINGS_INTERNAL_SECRET`). Quellen = die drei vorhandenen Ablauf-Abfragen (Assets mit Ablauffeld,
Lizenzen, Zugangsdaten-Erneuerung), nur lesend, keine Schemaänderung. Überfällige Fristen stehen mit
drin. Je Kunde alphabetisch, max. 15 Zeilen + „… und n weitere", Link `#/ablauf?tage=30&kunde=<id>`.
**Keine Geheimnisse:** Lizenzschlüssel nie; bei Zugangsdaten nicht einmal die Anwendung, nur Anzahl
und frühestes Datum. Ohne Fristen keine Mail. Wochenmerker nur im Speicher; ein Neustart im Fenster
ist über den dedupeKey je KW abgedeckt (settings: 1 h); ist doku im ganzen Fenster aus, entfällt
der Digest dieser Woche.

## Tests (Node 22)

| App | vorher | nachher | neu |
|---|---|---|---|
| tickets (`node --test test/*.test.js`) | 268 | 285 | `test/central-mail.test.js` (17) |
| status | 193 | 198 | `test/mail-notify.test.js` (5) |
| share (`test/unit`) | 41 | 45 | `test/unit/notify.test.js` (+4) |
| doku (`npm test`) | 323 | 329 | `lib/deadline-digest.test.js` (6) |

Abgedeckt: Aufrufzeitpunkte, Empfänger, Selbstausschluss (Selbstzuweisung, eigene Anlage),
Reihenfolge Umgebung → Konnektor → nichts (auch „kein Secret = kein Aufruf"), Eingang
2xx/400/404/500/503, SLA je einmal, Altbestand ohne Mail, Digest ohne Geheimnisse, Wiederholung
nach Fehlschlag. settings-Attrappen auf Port 3530/3532, tickets-Testserver 3531.

Hinweis: `npm test` mit `node --test test/` findet unter Windows/Node 22 das Verzeichnis nicht —
lokal mit `node --test test/*.test.js` gelaufen; CI (Linux) unverändert.

## Offen / für den Orchestrator

1. `stack-mail.js` gegen A's Original abgleichen; `doku/lib/stack-mail.js` in den Drift-Test.
2. Compose: tickets/status/share **und doku** brauchen `SETTINGS_INTERNAL_SECRET` (Vertrag 7 nennt
   doku nicht — für den Digest nötig).
3. A: `headers` im Eingangsrumpf mitschicken; Sperre „durch Umgebung belegt" über
   `GET tickets:3000/api/internal/mail/inbound`; 503 vom Eingang = ungelesen lassen, nicht als
   Protokollfehler-Flut behandeln.
4. share: Freigaben von vor dem Update tragen keinen Benutzernamen → über den zentralen Weg keine
   Mail für sie (nur neue Freigaben). Das Kästchen je Freigabe bleibt die Zustimmung; die
   Vorgabe „an" in settings wirkt zusätzlich.
5. tickets-Verwaltung „E-Mail-Konto" hat neue Texte (Link `data-link="app:settings"`) — nicht im
   Browser geprüft (kein laufender Stack hier); beim Staging-Test hell/dunkel ansehen.

## Nachtrag Sicherheitsreview (2026-09-23)

1. Der Eingang (`POST`/`GET /api/internal/mail/inbound`) nimmt nur noch `TICKETS_INBOUND_SECRET`
   an. `SETTINGS_INTERNAL_SECRET` (kennen auch status/share/doku) → 404. Ohne gesetztes Secret ist
   der Endpunkt zu (404). settings-Umstellung und Compose-Eintrag für tickets macht A.
2. Mails ohne Message-ID: Ersatz-ID = SHA-256 über Absender, Betreff, Datum und die ersten 500
   Zeichen des Texts (ersatzweise HTML). Eine erneut gelieferte Mail wird als `dublette` erkannt.
3. Die Eingangsbestätigung läuft im Hintergrund (`followUps`; `handleMail()` wartet nicht mehr auf
   `hooks.confirm`). Der Eingang antwortet sofort, settings' 30-s-Grenze kann nicht mehr ablaufen.
   Gilt auch für den eigenen IMAP-Abruf.

Tests: tickets 288 grün (+3: Secret-Trennung/geschlossener Endpunkt, Wiederholung ohne Message-ID,
Antwort vor Versand bei langsamem Mailserver).
