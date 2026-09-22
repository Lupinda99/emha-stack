# Übersicht-Runde 2026-09-22 — Bericht tickets-Agent

Auftrag: Spec `docs/superpowers/specs/2026-09-22-uebersicht-design.md`, Abschnitt 2 (Tickets =
Leistungen mit Tätigkeiten) plus Regel 1.7 im Modul `tickets/`. Zusatzwunsch Orchestrator:
„Letzte Tätigkeiten" in der internen Kunden-Summary.

Branch: `worktree-agent-aebfd17e24784fed6` (von `feat/uebersicht`, `feat/uebersicht` einmal
hineingemergt für `.btn-secondary`). Nichts gepusht, nichts deployt.

## Stand

- Tests: `node --test "test/*.test.js"` mit Node 22.23.2 → **263 von 263 grün** (vorher 244).
  Neu: `test/activities.test.js` (Migration aus Altbestand v4, Rundung/Faktor, Vorgabe-Zeitart,
  Zeitarten-API, Tätigkeit mit allen Feldern, PATCH/Rechte, „Schon erledigt", Betrifft/doku-
  Benutzer ohne Geheimfelder und tolerant gegen 404, Übersicht, Nachweis je Zeitart), erweitert:
  validate, report, nachweis, seed, console (Summary-Tätigkeiten), http.
- Browser (dev-proxy 8410 → tickets 3410, Demo-Seed, Benutzer Anna Schmidt/admin): Übersicht,
  Liste, Board, Ticketakte, Anlegen-Dialog mit „Schon erledigt", Zeitarten, Nachweis, alle
  Mehr-Menü-Seiten und alte Adressen (`#/verwaltung`, `#/admin`, `#/new?…`) geladen, keine
  JS-Fehler, kein waagerechter Überlauf bei 1280 und 390 px, hell und dunkel. End-to-end
  durchgeklickt: Ticket mit „Schon erledigt" anlegen → Status Gelöst + Tätigkeit; Schnell-
  formular per Strg+Enter (Fokus zurück in der Beschreibung, Zeitart bleibt); Zeilenmenü →
  Bearbeiten; Timer starten/stoppen → Dauer im Schnellformular.

Screenshots (lokal, nicht im Repo; Scratchpad der Sitzung
`C:\Users\User\AppData\Local\Temp\claude\C--Users-User\c3eda7be-8950-4b97-8fcf-d7e0e690ef15\scratchpad\shots\`):
`overview-{light,dark}-{1280,390}.png`, `list-…`, `detail-…` (T-1005 mit Tätigkeiten),
`dialog-…` (Anlegen mit „Schon erledigt"), `zeitarten-…`, dazu `report-light-1280.png`,
`list-mehr-light-1280.png`, `detail-mehr-light-1280.png`, `detail-rowmenu-light-1280.png`.

## Umgesetzt

**Datenmodell (Migration 5, `lib/db.js`, idempotent, rein additiv)**
- Tabelle `activity_types` mit den 8 Zeitarten ab Werk (AZ0, AZG, MSP1–3, AZOB, AZN, ANF).
- `time_entries` + `activity_type`, `started_at`, `ended_at`, `location` (remote|vor_ort),
  `internal_note`, `subject_kind`, `subject_ref_json` (Schnappschuss `{app, customerCentralId,
  id, name}`), `created_by`. Altbestand: billable=1 → AZ0, 0 → AZOB; `billable` bleibt als aus
  der Zeitart abgeleitete Spalte (auch beim Umstellen einer Zeitart nachgezogen).
- `contracts.default_activity_type`.

**Logik**
- `lib/activity-types.js`: Liste, Validierung (Kürzel unveränderlich), Rundung (erst Takt nach
  oben, dann Faktor; gespeichert bleibt die echte Dauer), Vorgabe Vertrag → zuletzt benutzte →
  AZ0 (deaktivierte fallen durch), Summen je Zeitart.
- Validierung als eigener Schritt (`validateTimeEntry`): Beschreibung Pflicht, Von–Bis ergibt
  die Dauer, Widerspruch Minuten/Von–Bis → 400, Ort, Betrifft; danach DB-Abgleich
  (`resolveActivity`: Zeitart existiert/aktiv, Mitarbeiter in `users_seen`) — beides vor dem
  Schreiben.
- Kontingent zählt nur `counts_quota = 1` (echte Dauer).
- Nachweis/PDF/CSV/Rechnungs-CSV gruppiert nach Zeitart mit Kürzel, erfasster und abgerechneter
  Dauer, Betrifft, Ort; „ohne Berechnung" außerhalb der Summe; Einzelabrechnung rechnet mit der
  abgerechneten Dauer. Nachweis optional auf ein Ticket (`ticketId`).
- `lib/doku-subjects.js`: Geräte + Benutzer aus doku, Benutzer-Endpunkt tolerant gegen 404,
  übernimmt nur `id, name, username, email, department`.

**API**
- `GET/POST /api/activity-types`, `PATCH|PUT /api/activity-types/:code`,
  `DELETE /api/activity-types/:code` (409, wenn Tätigkeiten oder Vertragsvorgabe dranhängen).
  Schreiben nur Admin.
- `POST /api/tickets/:id/time` erweitert; `PATCH /api/time-entries/:id`,
  `PATCH /api/tickets/:id/time/:entryId` (Teiländerung; `PUT` bleibt, gleiche Semantik).
  Ändern/Löschen: Ersteller, Zugeschriebener oder Admin. Verlauf: `time_added` mit Zeitart,
  neu `time_changed`.
- `GET /api/tickets/:id/subjects`, `GET /api/customers/:id/subjects`
  (`{available, devicesAvailable, usersAvailable, devices, users}`).
- `POST /api/tickets` mit `activity` („Schon erledigt": Ticket + Tätigkeit + Gelöst in einer
  Transaktion, ungültige Tätigkeit → nichts angelegt) und `deviceRef`.
- `GET /api/dashboard`: `todayMinutes`, `newUnassigned`, `slaAttention`; Listenfilter
  `timeDay`/`timeAuthor=me`.
- Interne Summary (Zusatzwunsch): bis zu 5 `kind: "activity"` am Ende, neueste zuerst,
  `value "<Code> · h:mm"`, `meta {date, author, ticket}`, nie die interne Notiz.
- Assistent `log_time`: nur mit Beschreibung, optional `activityType`; Console-Endpunkte sonst
  unverändert.

**Oberfläche**
- Kopf nach Regel 1: Brotkrume, H1, Hauptaktion, `Mehr` (shared/more-menu.js) mit Abrechnung
  (Leistungsnachweis, Rechnungs-Export, Berichte) · Stammdaten (Verträge, Kunden-Meldeformulare,
  Zeitarten, Kategorien/Tags/Vorlagen) · System (Automationen, Wartungspläne, E-Mail-Eingang,
  Einstellungen, Papierkorb). Reiter nur Übersicht · Tickets · Board; auf Mehr-Seiten kein Reiter
  aktiv. Alte Adressen gültig.
- Übersicht: 6 Kacheln in einer Zeile (je ein Listenfilter), dann Mir zugewiesen, SLA
  verletzt/bald fällig, Neu nicht zugewiesen.
- Liste/Board: Suche zuerst, 3 Filter, „Weitere Filter", „Zurücksetzen" nur bei aktivem Filter,
  gespeicherte Ansichten bleiben, Spalten & Dichte als Symbolknopf.
- Ticketakte nach 2.4 (Faktenzeile mit Status-Segment, Tätigkeiten mit Schnellformular und
  Summenzeile, Kommunikation, Folds mit Anzahl; Checkliste/Anhänge offen bei Inhalt). Seiten-
  spalte schmal.
- Anlegen-Dialog nach 2.5 inkl. Vorlage (ersetzt „Neu aus Vorlage") und Gerät.
- Zeitarten-Seite (Tabelle, Anlegen/Bearbeiten/Deaktivieren, Löschen nur ohne Tätigkeiten),
  Vorgabe-Zeitart im Vertragsdialog.
- Regel 1.7: Ticketakte und Liste mit Kundenfilter rufen `stackShell.setCustomer` (nur mit
  central_id, nur bei Wechsel).

## Entscheidungen

1. **„In Papierkorb" für Tickets nicht umgesetzt.** tickets hat keinen Ticket-Papierkorb (bewusst,
   siehe Kommentar in der alten Ticketakte); die Spec definiert keine Semantik dafür. Ein
   Soft-Delete hätte jede Abfrage im Modul berührt. Der Menüpunkt „Papierkorb" (System) führt in
   den Papierkorb des Kundenstamms (`customers/#/papierkorb`). → offener Punkt.
2. **Kontingent zählt die echte Dauer**, nicht Takt/Faktor (Spec: Rundung nur in Nachweis/CSV/
   Berichten). Notdienst (AZN, 1,5) verbraucht also 1:1 Kontingent. → bitte fachlich bestätigen.
3. **„abrechenbar"** in der Summenzeile = erfasste Zeit abrechenbarer Zeitarten; weicht die
   abgerechnete Zeit ab, steht sie in Klammern dahinter.
4. **Beschreibung Pflicht** gilt für neue Tätigkeiten und für Änderungen, die die Beschreibung
   anfassen; Altbestand ohne Text bleibt änderbar. Beschreibung darf mehrzeilig sein (2000 Zeichen).
5. **„Heute erfasst"** = eigene Minuten des Tages (Browser-Kalendertag), Kachel filtert auf
   Tickets mit eigener Tätigkeit heute.
6. **Vorgabe „zuletzt benutzt"** wird serverseitig aus der letzten Tätigkeit des Nutzers bestimmt
   (kein localStorage); im laufenden Browser bleibt zusätzlich die zuletzt gewählte Zeitart stehen.
7. Mehr-Seiten „Kategorien…", „Automationen", „Wartungspläne", „E-Mail", „Einstellungen" nutzen
   den bisherigen Verwaltungs-Renderer und zeigen je nur ihre Abschnitte (Hauptaktion im Kopf).
8. **redesign.css** (tickets-eigen): die 760-px-Mindestbreite der Tabellen unter 640 px brach die
   Kartenansicht (Werte rechts abgeschnitten) — für `.is-cards` aufgehoben. Ebenso behoben: in
   der gestapelten Faktenliste der Seitenspalte wurde die Beschriftungsbreite zur Höhe.

## Nachbesserung nach Review (Orchestrator)

1. **Kein Takt ab Werk:** AZ0 und AZN starten mit Takt 0 (statt 15). Der Altbestand wird zu AZ0,
   ein vorgegebener Takt hätte schon abgerechnete Monate im Nachweis rückwirkend neu gerundet.
   Den Takt stellt der Admin unter „Zeitarten" ein; die Rundungstests setzen ihn vorher per PATCH.
   Abweichung von der Spec-Tabelle (dort Takt 15) — bewusst.
2. **Von–Bis entfernen:** Das Formular sendet leere Von/Bis ausdrücklich als `null`; PATCH und
   POST akzeptieren das (Test).
3. **AZ0 und AZOB nicht löschbar** (409 mit Erklärung; Löschknopf in der Oberfläche ausgeblendet),
   weil `billable` von Altaufrufern darauf abgebildet wird.
4. **CSV-Formelinjektion:** `csvCell` (jetzt nur noch in `lib/report.js`, von Rechnungs-CSV und
   Berichte-CSV mitbenutzt) setzt vor Text, der mit `= + - @`, Tab oder CR beginnt, ein `'`;
   Zahlen und zahlenförmige Beträge bleiben unverändert (Test).

## Offene Punkte gelöst (Auftrag „löse das, was noch offen ist")

1. **Berichte nach Zeitart** (`#/stats`, `GET /api/reports/overview` → `activities`): Tabelle
   je Zeitart (Tätigkeiten, erfasst, abgerechnet nach Takt/Faktor, „abrechenbar"/„ohne
   Berechnung" als Wort, Summenzeile mit abrechenbar vs. ohne Berechnung), Kreuztabellen
   Mitarbeiter × Zeitart und Kunde × Zeitart (erfasst, darunter abgerechnet, wenn abweichend).
   CSV-Tabellen `zeitarten`, `mitarbeiter-zeitart`, `kunden-zeitart` (Langform, eine Zeile je
   Kombination — pivotfähig). Abgerechnet wird über `AT.entryBilling`, dieselbe Funktion, die jetzt
   auch der Leistungsnachweis benutzt; ein Test prüft Berichte und Nachweis je Kunde und Zeitart
   gegeneinander, auch nach nachträglich geändertem Takt. Screenshots `stats-*.png`,
   `stats-cross-*.png` (hell/dunkel, 1280/390). Behoben dabei: der sr-only-Text im Spaltenkopf
   der Kreuztabellen machte bei 390 px die Seite breiter.
2. **„Schon erledigt" = Gelöst per PATCH:** Beide Wege laufen durch `setStatus` (Verlauf,
   Ereignis) und danach durch dieselbe neue Funktion `afterTicketChange` (Gelöst-Mail an den
   Melder, wenn SMTP und Melder-Adresse da sind; `notifyTicket` an die Beobachter mit demselben
   Text). Test in `test/notify.test.js` vergleicht beide Wege und den Fall ohne Melder-Adresse.

Tests: 266 von 266 grün (Node 22). `?v=` auf `20260922-8`.

**Nachbesserung (Review P2):** Die Folgen von „Schon erledigt" und PATCH (Gelöst-Mail,
Beobachter) laufen jetzt NACH der Antwort im Hintergrund (`afterTicketChangeInBackground`,
Fehler ins Log); ein hängender Mailserver kann den Dialog nicht mehr aufhalten und so keine
Doppelanlage provozieren. `app.settleFollowUps()` wartet in Tests darauf. Der SMTP-Transport
hat jetzt Zeitgrenzen (Verbindung 20 s, Begrüßung 20 s, Socket 30 s). Bewusst unverändert: der
Kommentar mit „An Melder senden" wartet weiter auf den Versand, weil die Oberfläche das Ergebnis
(gesendet / nicht gesendet) meldet — durch die Zeitgrenzen jetzt höchstens ~30 s. Tests: 268/268.

## Offene Punkte

- Ticket-Papierkorb (siehe Entscheidung 1) — braucht eine Entscheidung und eine eigene Runde.
- Kontingent mit oder ohne Faktor (Entscheidung 2).
- doku-Benutzerendpunkt: Client ist fertig und getestet (Mock); im echten Zusammenspiel erst nach
  Merge des doku-Agenten prüfbar. Lokal ohne Kundenstamm zeigt „Betrifft" nur das Freitextfeld,
  und Regel 1.7 ist lokal nicht sichtbar (keine central_id).
- `index.html` wird mit `max-age=5m` ausgeliefert (express.static); die `?v=`-Parameter an
  CSS/JS greifen deshalb erst, wenn der Browser das HTML neu holt — bis zu 5 min nach dem Deploy
  alte Oberfläche möglich (derselbe Fehlertyp wie beim doku-Erstaufruf). Vorschlag: `index.html`
  mit `no-cache` ausliefern.
- `code-simplifier`/`code-review` nicht als eigene Agenten gelaufen (keine Agenten-Spawns in
  diesem Auftrag) — Review vor dem Merge durch den Orchestrator empfohlen, Schwerpunkt
  `server.js` (resolveActivity/Anlegen-Transaktion) und `public/app.js` (Ticketakte).
- Keine Änderung an `shared/*` nötig.
