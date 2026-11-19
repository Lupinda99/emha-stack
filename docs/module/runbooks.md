# runbooks — Prozessvorlagen und Durchläufe mit Nachweis

## Zweck

runbooks führt wiederkehrende Abläufe eines Systemhauses als Checkliste durch: Mitarbeiter-Onboarding
und -Offboarding beim Kunden, Neukunden-Aufnahme, monatliche Serverwartung, Notfallübungen. Aus einer
Vorlage wird je Fall ein Durchlauf gestartet, dessen Schritte abgehakt oder begründet übersprungen
werden. Jeder Schritt hält fest, wer ihn wann erledigt hat — der Durchlauf lässt sich als
unterschriftsfähiger Nachweis drucken. Vergleichbar mit Hudu Processes oder IT-Glue-Checklisten.

## Für wen

- **Service Desk und Technik**: Durchläufe abarbeiten, Notizen je Schritt, Nachweis drucken.
- **Teamleitung**: Übersicht offen/in Arbeit/überfällig je Zuständigem, Vorlagen pflegen.
- **Reseller-Admin**: Betrieb, Backup, Demo-Daten.

Rechte aus den Rollen (Einstellungen → Rollen, seit 2026-09-26; Admins immer alles, Server prüft über `lib/permissions.js`, fail-closed bei nicht erreichbaren Einstellungen): `runbooks.ausfuehren` (Durchläufe starten, Schritte, Kopfdaten),
`runbooks.nachweis-zuruecksetzen` (abgeschlossene Durchläufe wieder öffnen oder ändern),
`runbooks.vorlagen`, `runbooks.automatik` (Zeitpläne, Regeln), `runbooks.protokoll`. Ohne Rolle
alles außer dem Protokoll. Kunden anlegen/umbenennen/deaktivieren braucht die Rechte des
Kundenstamms (`customers.*`). Durchläufe löschen bleibt Administratoren (Gruppe `admins`)
vorbehalten, weil ein gelöschter Durchlauf seinen Nachweis mitnimmt.

## Erste Schritte

1. **Vorlagen** → „+ Vorlage": Name, Kategorie, Beschreibung und die Schrittliste anlegen. Je
   Schritt: Titel (Pflicht), Beschreibung, Rolle, geschätzte Minuten, Pflicht-Schalter. Reihenfolge
   per Pfeil-Schaltflächen oder Tastatur (`Alt`+`↑`/`↓` verschieben, `Alt`+`Entf` entfernen,
   `Alt`+`N` Schritt darunter einfügen).
2. **Kunden** → Kundennamen anlegen (nur der Name; alles Weitere gehört in die Kundendokumentation).
3. **Durchläufe** → „+ Durchlauf": Vorlage, Kunde, Betreff (z. B. Name der Person oder Monat),
   Zuständige Person, Fälligkeitsdatum. Der Titel entsteht aus Vorlagenname und Betreff.
4. Im Durchlauf Schritte abhaken (großes Ankreuzfeld oder Klick auf den Titel), Notizen je Schritt
   eintragen (werden beim Verlassen des Feldes gespeichert), Pflichtschritte nur mit Begründung
   überspringen. Sind alle Schritte erledigt oder übersprungen, ist der Durchlauf automatisch
   „Erledigt".
5. **Arbeitsmodus** (`#/runs/:id/step/:n`): ein Schritt pro Bildschirm statt der ganzen Liste — für
   Mobil (< 640 px) die Standardansicht laufender Durchläufe, auf breiteren Bildschirmen über den
   Deep-Link erreichbar. Vor/Zurück, „✓ Erledigt"/„Überspringen …", Notiz mit Auto-Save-Anzeige,
   Nachweis-Link je Schritt (`proof_url`, Textfeld statt Datei-Upload — der fehlt im Datenmodell),
   verknüpftes Ticket am Durchlauf (`ticket_ref`), Link zur doku-Kundenakte. Tastatur: `Enter` =
   Erledigt, `←`/`→` = vorheriger/nächster Schritt — beides nur, wenn kein Formularfeld fokussiert
   ist. Die Listenansicht bleibt über „Alle Schritte" erreichbar.
6. „Drucken" öffnet den Browser-Druckdialog mit dem Nachweis (Kopf mit Kunde/Betreff/Vorlage und
   Version, Tabelle Schritt/Status/Wer/Wann/Notiz, Unterschriftszeilen).
7. Damit ein wiederkehrender Ablauf nicht mehr von Hand gestartet werden muss: im Vorlagen-Editor
   „Zeitplan“ anlegen (Takt, Kundenauswahl, Zuständige/r) — siehe „Automatisch gestartete
   Durchläufe“ unten.

Alternativ startet „Durchlauf starten" in der Vorlagenliste den Neu-Dialog mit vorbelegter Vorlage.

## Funktionen

- **Übersicht**: Kacheln Offen / In Arbeit / Überfällig / Erledigt (Klick filtert die Liste),
  Liste der überfälligen Durchläufe, „Meine Durchläufe" (mir persönlich zugewiesen oder — ohne
  Person — einer meiner Gruppen), offene Durchläufe je Zuständigem (Gruppen als eigene Zeile
  „Gruppe …“).
- **Durchläufe**: Filter nach Status (auch „Offen + In Arbeit“), Kunde, Zuständigem (auch „Nicht
  zugewiesen“), Vorlage, Freitext und „Überfällig“, Sortierung; die Liste kommt seitenweise aus
  SQL („Mehr laden“, „n von m Durchläufen“), mit Mehrfachauswahl für **Massenaktionen** und
  **CSV-Export** (siehe „Tiefe-Runde runbooks-tiefe“);
  Tabelle mit Fortschrittsbalken inklusive Prozent und „n von m"; Detailansicht mit Schrittliste,
  Zuständigkeit und Fälligkeit änderbar, Notizen, Abbrechen / Wieder aufnehmen, Drucken, Karte
  **Verlauf** (unveränderliches Ereignisprotokoll, siehe „Revisionssicherer Nachweis“).
- **Vorlagen**: Liste (Schritte, Pflichtschritte, geschätzte Dauer, Version, Anzahl Durchläufe),
  Editor mit Schritt-Tabelle, Versionshistorie, Duplizieren, Archivieren/Reaktivieren.
- **Kunden**: Stammdaten kommen aus dem zentralen Kundenstamm (`customers`); runbooks hält davon
  nur einen Cache. Anlegen (nur Name — Adresse und Ansprechpartner gehören in den Kundenstamm),
  umbenennen, löschen (Soft-Delete: der Kunde landet im ganzen Stack im Papierkorb — 30 Tage,
  dann entfernt der Kundenstamm ihn endgültig), Sprung zur gefilterten Durchlaufliste, Link „Im
  Kundenstamm öffnen“ (Wiederherstellen passiert dort). Kunden im Papierkorb sind in
  Auswahlfeldern ausgeblendet (eigener Filter „Auch inaktive anzeigen“ blendet sie im Kunden-Reiter
  wieder ein) und tragen das Wort „im Papierkorb“.
- **Automatisierung** (Reiter, siehe unten): Zeitplan je Vorlage (Durchläufe automatisch starten),
  Regeln „Ticket-Kategorie → Vorlage“ für den Vorschlag in tickets und ein **Protokoll**, wer
  Zeitpläne, Regeln und Vorlagen wann geändert hat.

## Automatisch gestartete Durchläufe (Zeitplan)

Ein **Zeitplan** hängt an einer Vorlage und legt fest: Takt (wöchentlich am Wochentag, monatlich
oder quartalsweise am Tag im Monat, jährlich am Datum — Tag **und** Monat, damit „jährlich am
29. Februar“ nicht zum nächstgelegenen 29. irgendeines Monats wird), eine Kundenauswahl (ein oder
mehrere Kunden), optional eine zuständige Person oder Gruppe. Anlegen/Bearbeiten im
Vorlagen-Editor (Karte „Zeitplan“ unter den Schritten, erst nach dem ersten Speichern der Vorlage
sichtbar); der Reiter **Automatisierung** zeigt „Geplant“ — alle Zeitpläne mit nächstem Termin,
vorlagenübergreifend, mit Pausieren/Aktivieren/Löschen.

Ein Hintergrund-Job prüft alle 15 Minuten, ob ein Zeitplan fällig ist (`lib/schedule.js`, dieselbe
geprüfte Terminberechnung wie tickets’ Wartungspläne: UTC-Kalendertag statt Europe/Berlin-Ortszeit,
absichtlich — ein täglicher Job braucht keine Wanduhrzeit auf die Minute; Monatsende und
Schaltjahr klemmen den Tag auf die tatsächliche Monatslänge). Für jeden fälligen Zeitplan legt der
Job je **aktivem** Kunden (Papierkorb-Kunden bleiben aus) genau einen Durchlauf an (`source:
"schedule"`) und schaltet danach den nächsten Termin weiter. Idempotent: `schedule_runs`
(`UNIQUE(schedule_id, customer_id, due_at)`) hält fest, wofür schon ein Durchlauf entstanden ist —
ein zweiter Prozessstart oder ein Job-Lauf, der eine bereits bediente Fälligkeit noch einmal sieht,
protokolliert „für Zeitplan …, Kunde …, Fälligkeit … schon gestartet“ und legt nichts doppelt an;
Anlegen und Markieren laufen in einer Transaktion, ein Absturz dazwischen kann also keine
Halbzeile hinterlassen. War der Dienst länger aus, holt der Job pro Kunde nur den EINEN nächsten
Termin nach, nicht die verpassten.

**Frist, Zuständigkeit, Stapelschutz** (Tiefe-Runde 2026-09-26, R1):
- Jeder Zeitplan hat eine **Frist in Tagen** (`schedules.due_days`, Vorgabe 7, 1–365). Ein
  gestarteter Durchlauf ist am geplanten Termin + Frist fällig — er wird danach überfällig, zählt im
  Cockpit und erscheint in der Console („Durchlauf überfällig“ bzw. vorher „Wartungs-Runbook fällig“
  für Vorlagen der Kategorie Wartung). Vorher entstanden Zeitplan-Durchläufe ohne Frist und wurden
  nie überfällig.
- Ist der Zuständige eine **Gruppe**, steht sie in `runs.assignee_group` (nicht mehr als
  Scheinbenutzer in `runs.assignee`). Der Durchlauf erscheint bei jedem Gruppenmitglied unter
  „Meine Durchläufe“; übernimmt jemand ihn (Zuständig = Person), zeigt er die Person. In der Console
  ist `owner` dann leer und `ownerName` „Gruppe …“.
- **Stapelschutz** (`schedules.skip_if_open`, Vorgabe an, Schalter im Zeitplan-Dialog): ist der
  vorige Durchlauf desselben Zeitplans und Kunden noch offen, entsteht kein weiterer. Der Termin
  wird trotzdem beansprucht (`schedule_runs.skipped_open_run_id`), im Verlauf des offenen Durchlaufs
  protokolliert („Zeitplan-Termin übersprungen“), in der Zeitplan-Tabelle angezeigt und in der
  Console als Hinweis (`warning`) „Vorheriger Durchlauf noch offen“ gemeldet, solange der offen ist.

Bei jedem automatisch gestarteten Durchlauf verschickt runbooks das Ereignis
`runbooks.run_auto_started` an den zentralen Mail-Konnektor (`lib/stack-mail.js`, Kopie von
`settings/client/`; Katalog `settings/lib/events.js`): an die zuständige Person oder Gruppe des
Zeitplans, sonst an alle Mitglieder von `tool-runbooks`. Ohne `SETTINGS_INTERNAL_SECRET` bleibt es
still — ein Zeitplan darf daran nie scheitern.

### Regeln „Ticket-Kategorie → Vorlage“ (für tickets)

Im Reiter Automatisierung: eine Regel bildet eine Ticket-Kategorie (Freitext, wie in tickets) auf
eine Vorlage ab. tickets fragt beim Öffnen eines Tickets `GET /api/internal/rules?category=<K>`
ab (Auth `CUSTOMERS_INTERNAL_SECRET`, Groß-/Kleinschreibung ignoriert) und zeigt bei einem Treffer
in der Ticketakte die Aktion „Runbook ‚R‘ starten“ — **nur auf diesen Klick**, nie von selbst.

### Anbindung an tickets (interne Endpunkte)

Drei Endpunkte hinter `CUSTOMERS_INTERNAL_SECRET` (wie `/api/internal/attention` & Co., nicht dem
app-eigenen `INTERNAL_SECRET` — tickets kennt dieses Secret bereits, kein neues Geheimnis nötig):

| Endpunkt | Zweck |
|---|---|
| `GET /api/internal/rules?category=<K>` | Welche Vorlage(n) zur Kategorie passen (Regeln oben). |
| `POST /api/internal/runs` | Legt den Durchlauf für den Kunden des Tickets an (`{templateId, customerCentralId, ticket:{id,number,title,url,assignee?,dueAt?,device?:{key,name}}, requestedBy, ticketStatusOnComplete?}`; Zuständiger, Frist und Gerät kommen seit runbooks-tiefe aus dem Ticket, Ungültiges fällt still weg); setzt `runs.source = "ticket"`, `runs.ticket_id` (für die Rückfrage unten) und `runs.ticket_ref` auf die absolute Ticket-URL — die rendert im Durchlauf automatisch als Link (`ticket_ref` prüft schon `/^https?:\/\//`, keine eigene Oberflächen-Änderung nötig). 404 bei unbekanntem/inaktivem Kunden, 400 bei archivierter Vorlage. |
| `GET /api/internal/tickets/:ticketId/runs` | Mit dem Ticket verknüpfte Durchläufe samt Fortschritt, Frist, Zuständigem, Abschluss-Option und Link — tickets zeigt sie in der Ticketakte, keine tickets-Migration nötig (die Verknüpfung steht in runbooks, `runs.ticket_id`). |
| `GET /api/internal/exercise-templates`, `POST /api/internal/exercise-runs`, `GET /api/internal/runs/:id/summary` | Notfallübungen aus emergency (emergency-tiefe E6, `lib/exercise-api.js`): nur nicht archivierte Vorlagen mit „Übung“ im Namen, nur aktive Kunden; `runs.source = "emergency"`, `ticket_ref` = Link zur Übung, Fälligkeit aus dem Übungstermin; Stand mit Fortschritt in Prozent, nur mit passender Kundenkennung `?customer=<centralId>`. Auth `CUSTOMERS_INTERNAL_SECRET`, 404 statt 403. |

### Optionales Gerät am Durchlauf + Anbindung an doku (Ausbau-Runde 2026-09-24 "Rückverweise")

Beim Anlegen eines Durchlaufs lässt sich zusätzlich zum Kunden ein Gerät aus doku wählen
(`GET /api/customers/:id/devices`, Proxy zu doku's `GET
/api/internal/customers/<centralId>/devices` mit `CUSTOMERS_INTERNAL_SECRET`, `lib/doku-devices.js`
— Kopie der Leseseite von tickets/lib/doku-devices.js). Gespeichert wird additiv `runs.device_key`
(Geräteakte-Schlüssel `g<id>`/`r<id>`) und `runs.device_name` (Anzeigename zum Auswahlzeitpunkt,
denormalisiert). Der Durchlauf verlinkt dann in der Detailansicht auf die Geräteakte
(`.../?customer=<centralId>&device=<key>#/geraet`). Umgekehrt fragt doku's Geräteakte
`GET /api/internal/devices/runs?customer=<centralId>&device=<key>` (dieselbe Auth) ab und zeigt die
Treffer in der Karte „Runbooks“.

### Kunde im Papierkorb

Ein Kunde mit `active = 0` (Soft-Delete im Kundenstamm) gilt für runbooks überall als nicht
vorhanden — nur der Kunden-Reiter selbst zeigt ihn unter „Auch inaktive anzeigen“ weiter an, mit
Link zum Kundenstamm (dort passiert das Wiederherstellen). Ein zentrales SQL-Fragment
(`VISIBLE_CUSTOMER_SQL` in `server.js`, `(r.customer_id IS NULL OR c.active = 1)`) filtert
Durchlaufliste, Dashboard-Kennzahlen und die Kennzahl „Durchläufe“ je Vorlage; ein neuer Durchlauf
lässt sich einem Kunden im Papierkorb nicht mehr zuordnen. Direktaufruf eines Durchlaufs per ID
(GET/PATCH/DELETE, Schritt-PATCH, Report), dessen Kunde im Papierkorb liegt, antwortet `404` mit
„Kunde im Papierkorb“ statt der generischen „Nicht gefunden“ (`loadVisibleRun()` in `server.js`).
Wird der Kunde im Kundenstamm wiederhergestellt (`active = 1`), sind Durchlauf und Kennzahlen beim
nächsten Abgleich wieder da — nichts wurde entfernt.

Nach 30 Tagen löscht der Kundenstamm den Kunden endgültig (`purgedAt` im Pull). Der Adapter
(`lib/customers-sync.js`, `refs: [["runs", "customer_id"]]`) entfernt dann in einer Transaktion
erst alle `runs`-Zeilen des Kunden, dann den Kunden selbst; `run_steps` hat keine eigene
`customer_id` und hängt per `ON DELETE CASCADE` an `runs.id` — die Schritte verschwinden mit den
Durchläufen, ohne in `refs` zu stehen. Da `runs` die einzige Tabelle mit `customer_id` ist
(`grep -n customer_id lib/db.js`), ist `refs` vollständig.

### Regeln

- Ein Durchlauf **kopiert** die Schritte der Vorlage. Spätere Änderungen an der Vorlage ändern
  laufende Durchläufe nicht; der Durchlauf merkt sich die Vorlagenversion.
- Jede Änderung an den **Schritten** einer Vorlage erhöht die Version und legt eine Kopie in der
  Versionshistorie ab. Änderungen nur an Name, Kategorie oder Beschreibung erhöhen die Version nicht.
- **Pflichtschritte** lassen sich nur mit Begründung (mindestens 5 Zeichen) als übersprungen
  markieren; optionale Schritte auch ohne. Die Begründung erscheint im Nachweis.
- Status: `offen` → `in_arbeit` (sobald ein Schritt abgeschlossen ist) → `erledigt` (alle Schritte
  abgeschlossen). Das Wiederöffnen eines Schritts setzt einen erledigten Durchlauf auf
  `in_arbeit`. `abgebrochen` wird nur von Hand gesetzt und wieder aufgehoben; abgebrochene
  Durchläufe sind schreibgeschützt (Schritte wie Kopfdaten — auch über die API), erledigte lassen
  sich nicht mehr abbrechen. „Erledigt" kann nicht von Hand gesetzt werden.
- **Überfällig** = Fälligkeitsdatum überschritten und Status offen oder in Arbeit.
- Erledigt-von/wann kommt aus der Anmeldung (Anzeigename aus Authentik), nie aus der Eingabe.
- **Zurücksetzen** eines erledigten oder übersprungenen Schritts nur mit Begründung (mindestens
  5 Zeichen); der vorige Stand (wer, wann) bleibt im Verlauf erhalten.
- **Nachweis-Links** dürfen Web-Links, Ablagepfade oder Ticketnummern sein; Schemata, die im
  Browser Code ausführen (`javascript:`, `data:`, `vbscript:`, `file:`), werden abgelehnt. Klickbar
  sind nur `http(s)`-Links.

### Revisionssicherer Nachweis (Tiefe-Runde 2026-09-26, R2)

- Tabelle `audit_log`: jede Änderung an einem Durchlauf — Schritt erledigt/übersprungen/
  zurückgesetzt, Notiz, Nachweis-Link, Kopfdaten (Zuständig, Frist, Notizen, Betreff, Ticket),
  Statuswechsel, Abbruch, Löschen — mit Vorher-/Nachher-Werten, Begründung, Person und Zeitpunkt.
  Ebenso Vorlagen (geändert/archiviert), Zeitpläne und Regeln. Nur INSERT; `run_id` ohne
  Fremdschlüssel, das Protokoll überlebt das Löschen eines Durchlaufs (inkl. seines letzten Stands).
- Beim ersten Wechsel auf `erledigt` wird der Stand festgeschrieben (Kopfdaten + alle Schritte als
  JSON, SHA-256 im Protokoll; `runs.first_completed_at` wird nie zurückgesetzt). Jede inhaltliche
  Änderung danach macht den Durchlauf „nach Abschluss geändert (N)“ — sichtbar im Kopf, im Verlauf
  und auf dem Druck.
- Der **Druck-Nachweis** enthält je Schritt den Nachweis-Link, dazu Quelle (von Hand/Zeitplan/aus
  Ticket), Ticket, Gerät, die Prüfsumme des Abschlussstands und die Tabelle „Änderungen nach
  Abschluss“ mit Begründung.
- API: `GET /api/runs/:id/report` (zusätzlich `source`, `ticketRef`, `deviceName`, `events`,
  `changesAfterCompletion`, `completionHash`, `proofUrl` je Schritt), `GET /api/runs/:id/events`,
  `GET /api/audit-log` (Automatisierung, nur Administratoren), `PATCH …/steps/:stepId` mit `reason`
  beim Zurücksetzen.
- Migration 7: `audit_log.customer_id` (Altbestand über den Durchlauf befüllt; Protokolle bereits
  gelöschter Durchläufe bleiben ohne Kundenbezug). `audit_log` steht in den Purge-refs des
  Kundenstamm-Abgleichs — beim endgültigen Löschen eines Kunden gehen seine Protokollzeilen samt
  Snapshots mit. SQLite-Trigger: Zeilen sind unveränderlich (erlaubt ist nur das Umhängen von
  `customer_id` beim Zusammenführen), Löschen nur für Zeilen eines lokal nicht mehr aktiven oder
  fehlenden Kunden (Purge-Pfad); Zeilen ohne Kundenbezug (Vorlagen, Zeitpläne, Regeln) bleiben.
- Archivierte Vorlagen sind schreibgeschützt und starten keine neuen Durchläufe.

### Zuständigen-Liste

Die Auswahl „Zuständig" speist sich aus allen Benutzern, die runbooks schon einmal geöffnet haben
(Tabelle `users_seen`, gefüllt über `/api/me`). Neue Kolleginnen und Kollegen erscheinen, sobald sie
die App einmal aufgerufen haben.

## Wartungsnachweis im Kundenportal (Tiefe-Runde portal-inhalte, A5 R10)

- Schalter **„Wartungsnachweis im Kundenportal zeigen"** in der Durchlauf-Ansicht, nur bei
  erledigten Durchläufen mit Kunde (`PATCH /api/runs/:id/portal`, Recht **`runbooks.portal`** —
  seit Re-Audit R3 R-R1, vorher `runbooks.ausfuehren`; Protokoll `run_portal`). Migration 8:
  `runs.portal_visible`, `runs.portal_ref` (opak, eindeutig).
- **Festgeschriebene Fassung (R-R1, Migration 9):** Freigeben kopiert die Kundensicht aus dem
  letzten `run_completed`-Snapshot (`lib/portal-nachweis.js` `portalFromCompletion`) nach
  `runs.portal_snapshot`, dazu `portal_sha256`, `portal_released_at/_by`. Fehlt ein Snapshot
  (Abschluss vor dem Protokoll), wird er beim Freigeben erzeugt und als `run_completed`
  festgeschrieben. Portal (Liste, Detail, PDF mit Prüfsumme) liest nur diese Kopie
  (`portalView`), nie den Live-Stand.
- Verlässt ein freigegebener Durchlauf „erledigt" (Schritt zurückgesetzt, wieder aufgenommen,
  abgebrochen), setzt `withdrawPortal` `portal_visible = 0` (Protokoll `run_portal` mit Grund) —
  nach erneutem Abschluss erscheint er erst nach neuer Freigabe.
- Übernahme (Migration 9): sichtbare, nicht mehr erledigte Durchläufe verlieren den Schalter;
  sichtbare erledigte werden an den letzten Abschlussstand gebunden, ohne einen solchen
  ausgeblendet (je eine Protokollzeile, Akteur `system`).
- Portal-Endpunkte `/api/internal/portal/wartung(/:ref, /:ref/nachweis.pdf)` hinter
  `PORTAL_API_SECRET` + signiertem Kontext: nur Zugang „alle", Kunde aktiv, `status = 'erledigt'`,
  Schalter an. Ausgabe `lib/portal-nachweis.js`: Titel, Gerät, Vorlage, Abschluss, je Schritt
  Titel/Status/Datum — nie Notizen, Nachweis-Links, Übersprung-Gründe oder Namen. PDF mit pdfkit
  (neue Abhängigkeit, eingebaute Helvetica).
- Protokoll-Löschschutz (Migration 9): `audit_log_no_delete` erlaubt das Löschen von Zeilen eines
  Kunden nur, wenn der Kunde fehlt oder in `customer_purge` steht — den Merker setzt
  `withPurgeMarker` (`lib/db.js`) nur innerhalb der Purge-Transaktion. Ein Kunde im Papierkorb
  (`active = 0`) reicht nicht mehr.

## Tiefe-Runde runbooks-tiefe (Audit A5/S3 R3, R4, R6, R7, R8)

### Rückkanal Durchlauf → Ticket (R3)
- **Start aus dem Ticket** übernimmt Zuständigen, Frist (Fälligkeit des Tickets, sonst
  SLA-Lösungsfrist) und Gerät. In der Ticketakte gibt es beim Vorschlag „Runbook starten“ das
  Häkchen **„Bei Abschluss Ticket auf ‚gelöst‘ setzen“** (Vorgabe aus). Am Durchlauf lässt sich die
  Option jederzeit ändern (Kopfdaten „Bei Abschluss“: nicht ändern / gelöst / geschlossen,
  `runs.ticket_status_on_complete`, im Verlauf protokolliert).
- **Meldungen**: Beginn (offen → in Arbeit), Abschluss, erneutes Öffnen, Wiederaufnahme und Abbruch
  (mit Begründung) schreiben einen **internen** Kommentar ins Ticket (Titel, Fortschritt „n von m“,
  wer, Link auf den Nachweis). Beim Abschluss setzt tickets auf Wunsch den Status — nur vorwärts,
  ein schon gelöstes/geschlossenes Ticket bleibt, wie es ist; „gelöst“ löst dieselben Folgen aus wie
  von Hand (Melder-Mail „gelöst“).
- **Zustellung** über die Outbox `ticket_outbox` (`lib/ticket-feedback.js`): der Eintrag entsteht in
  derselben Transaktion wie der Statuswechsel, zugestellt wird direkt danach und jede Minute erneut
  (Wartezeit 1, 2, 4 … Minuten, höchstens 6 h, nach 12 Versuchen „fehlgeschlagen“; 400/410 von
  tickets beenden sofort). tickets erkennt Wiederholungen am `key` (idempotent). Die Detailansicht
  zeigt unter „Rückmeldungen ans Ticket“ je Meldung ✓ zugestellt / … ausstehend / ! fehlgeschlagen.
- Endpunkt in tickets: `POST /api/internal/tickets/:id/runbook-note`, eigenes Geheimnis
  **`TICKETS_RUNBOOKS_SECRET`** (kennen nur tickets und runbooks; leer = Rückkanal aus, es entstehen
  keine Outbox-Einträge). Ein schreibender Weg in tickets gehört nicht an
  `CUSTOMERS_INTERNAL_SECRET`, das fast jede App kennt.
- Die Ticketakte zeigt verknüpfte Durchläufe mit Zeichen + Wort, „! Überfällig“, Zuständigem und
  Frist; der Verlauf nennt jede Meldung („Runbook „…“: abgeschlossen (3 von 3)“).

### Formularfelder und Uploads je Schritt (R4)
- Im Vorlagen-Editor je Schritt **„Felder & Logik“**: Felder vom Typ Text, Zahl, Ja/Nein, Auswahl,
  Datum, Datei; je Feld „Pflichtfeld“. Der Schlüssel entsteht aus der Beschriftung und bleibt beim
  Umbenennen stabil. Höchstens 12 Felder je Schritt, Auswahl mit 1–30 Optionen.
- Im Durchlauf (Liste und Arbeitsmodus) werden die Felder ausgefüllt und sofort gespeichert
  (`PATCH …/steps/:id { values: {schluessel: wert} }`, eigener Prüfschritt vor dem Speichern,
  Protokoll „Formularwerte geändert“). **Pflichtfelder blockieren „Erledigt“** („Pflichtfelder fehlen:
  …“); Überspringen bleibt mit Begründung möglich.
- **Datei-Upload** (`POST /api/runs/:id/steps/:stepId/files?field=<schlüssel>`, Rumpf = Datei, Name
  im Kopf `X-Filename`): Whitelist jpg/png/gif/webp/pdf/txt/log/csv/docx/xlsx/odt/ods, 10 MB,
  **Magic-Bytes-Prüfung** (Muster `tickets/lib/attachments.js`), höchstens 10 Dateien je Feld.
  Ablage `/data/files/<runId>/<uuid>` (Volume `runbooks_data`, also im Backup), Name nur in der
  Datenbank; Download mit `nosniff`, Sandbox-CSP, nur Bilder/PDF inline. Entfernen nur, solange der
  Schritt nicht abgehakt ist; Hochladen und Entfernen stehen mit Name und SHA-256 im Verlauf.
- Werte und Dateien (Name + SHA-256) stehen im **gedruckten Nachweis** (Zusatzzeile je Schritt) und
  im festgeschriebenen Abschlussstand (`run_completed`, geht in die Prüfsumme ein). Das Kundenportal
  zeigt sie nicht (wie Notizen); entfallene Schritte fehlen dort ganz.
- Löschen eines Durchlaufs und das endgültige Löschen eines Kunden entfernen die Dateien von der
  Platte (`lib/files.js` `withFileCleanup`).

### Liste skalieren, Massenaktionen, CSV (R6)
- `GET /api/runs` filtert, sortiert (`sort=status|due|created|completed|customer|title`, `dir`) und
  blättert in SQL (`limit` Vorgabe 50, höchstens 200, `offset`); Antwort `{runs, total, limit,
  offset, hasMore}`. Fortschritt wird nur für die Zeilen der Seite berechnet. Indizes
  `runs(status, due_at)`, `runs(customer_id)`, `runs(template_id)` (Migration 10).
- Die Übersicht rechnet Kennzahlen per `GROUP BY` und zeigt höchstens 50 Zeilen je Liste („Alle n
  anzeigen“).
- **Massenaktionen** (`POST /api/runs/bulk`, Recht „Durchläufe starten und abarbeiten“): Zuständig
  setzen/entfernen, Frist setzen/entfernen, **Abbrechen mit Begründung** (mind. 5 Zeichen, steht im
  Verlauf und geht über den Rückkanal ins verknüpfte Ticket). Abgeschlossene Durchläufe ändert nur,
  wer „Abgeschlossene Durchläufe wieder öffnen oder ändern“ hat; die übrigen werden einzeln mit
  Grund gemeldet. Je Durchlauf eine eigene Transaktion und ein eigener Protokolleintrag.
- **CSV-Export** (`GET /api/runs/export.csv`, dieselben Filter, höchstens 5000 Zeilen): Semikolon,
  UTF-8 mit BOM (Excel), **Formelschutz** (Zellen, die mit = + - @ Tab/CR beginnen, bekommen ein
  Hochkomma). Spalten: ID, Titel, Kunde, Kundennummer, Vorlage, Version, Status, Überfällig,
  Zuständig, Fällig, Angelegt, Begonnen, Abgeschlossen, Fortschritt, Geschätzte Minuten, Quelle,
  Ticket, Gerät.

### Erinnerungen (R7)
- „Heute“/Glocke: `GET /api/internal/attention` meldet zusätzlich jeden Durchlauf, der in den
  nächsten 24 Stunden fällig wird (`info`, mit `dueAt`; Wartung weiterhin mit 7 Tagen Vorlauf,
  überfällige wie bisher).
- Mail/Posteingang über das Ereignis **`runbooks.run_due`** (Katalog `settings/lib/events.js`,
  **Vorgabe aus** für Mail und Posteingang): je Durchlauf und Frist höchstens eine Erinnerung
  „fällig am …“ (24 h vorher) und eine „überfällig“ (Tabelle `run_reminders`); wird die Frist
  verschoben, erinnert die neue Frist erneut. Empfänger: zuständige Person, sonst Gruppe, sonst
  `tool-runbooks`. Läuft im 15-Minuten-Takt des Zeitplan-Jobs, nur mit `SETTINGS_INTERNAL_SECRET`.
  Beim ersten Einschalten des Ereignisses gibt es für schon überfällige Durchläufe keine
  nachträgliche Mail (der Termin gilt als bedient).

### Bedingungen und Gruppe je Schritt (R8)
- **Bedingung**: „nur zeigen, wenn in Schritt n das Feld X den Wert Y hat“ (nur frühere Schritte,
  keine Datei-Felder; Ja/Nein als „ja“/„nein“). Ein Schritt, dessen Bedingung nicht erfüllt ist —
  oder dessen Bezugsschritt selbst entfällt —, erscheint als „– entfällt“, lässt sich nicht abhaken
  und zählt weder im Fortschritt noch für den Abschluss. Im Editor zeigt die Bedingung auf den
  Schritt, nicht auf die Nummer: Verschieben passt sie an, Entfernen des Bezugsschritts löscht sie.
- **Gruppe je Schritt**: „nur diese Gruppe darf den Schritt bearbeiten“ (Authentik-Gruppenname,
  Administratoren immer). Andere sehen den Schritt mit „Nur Gruppe: …“, können ihn aber weder
  abhaken, überspringen noch ausfüllen (Server antwortet 403).
- Abhängigkeiten „Schritt B erst nach A“ (ohne Feldbedingung) gibt es weiterhin nicht.

### Quellenfilter (Feinschliff A, R11)

Die Durchlaufliste filtert nach **Quelle**: von Hand angelegt, Zeitplan, aus Ticket und
Notfallübung (Notfallhandbuch, `source = emergency`). Der Server nimmt nur diese Werte an
(`lib/runs-query.js`, `SOURCES`); CSV-Export und „Mehr laden“ übernehmen den Filter.

## Öffentliche Pfade

Keine. Jeder Pfad (auch `/api/*`) liegt hinter der Authentik-Anmeldung und dem internen Geheimnis.
`/healthz` und `/readyz` antworten ohne Geheimnis, aber nur mit „ok"/„ready" und sind nur im
Container-Netz erreichbar.

## Umgebungsvariablen

| Variable | Pflicht | Bedeutung |
|---|---|---|
| `INTERNAL_SECRET` | Pflicht | Gemeinsames Geheimnis mit Caddy (`X-Internal-Auth`). Leer = alles wird abgelehnt. |
| `RUNBOOKS_DATA_DIR` | optional | Datenverzeichnis, Vorgabe `/data`. |
| `DOMAIN` | optional | Basisdomain des Stacks (nur für Log-Ausgabe der Basis-URL). |
| `BRAND_NAME` | optional | Markenname, erscheint in der Fußzeile des gedruckten Nachweises. Vorgabe `DOMAIN`. |
| `PUBLIC_BASE_URL` | optional | Absolute Basis-URL, Vorgabe `https://runbooks.<DOMAIN>`. |
| `PORT` | optional | Nur für die lokale Prüfung neben anderen Apps; im Container immer 3000. |
| `CUSTOMERS_URL` | optional | Basis-URL des zentralen Kundenstamms, Vorgabe `http://customers:3000`. |
| `CUSTOMERS_INTERNAL_SECRET` | optional | Geheimnis für den Kundenstamm (`X-Internal-Auth` dort). Fehlt es, ist der Sync aus: Kunden anlegen/umbenennen/löschen antwortet `503`, die lokale Liste bleibt lesbar, Tests brauchen keinen Kundenstamm. Dasselbe Secret gilt für die drei internen Endpunkte, die tickets abfragt (siehe „Anbindung an tickets“). |
| `SETTINGS_INTERNAL_SECRET` | optional | Geheimnis für den zentralen Mail-Konnektor (`settings`, `lib/stack-mail.js`). Fehlt es, bleibt die Benachrichtigung bei automatisch gestarteten Durchläufen still — der Zeitplan-Job legt den Durchlauf trotzdem an. |
| `SETTINGS_URL` | optional | Basis-URL von `settings`, Vorgabe `http://settings:3000`. |
| `TICKETS_RUNBOOKS_SECRET` | optional | Rückkanal Durchlauf → Ticket (R3). Muss in tickets denselben Wert haben. Leer = aus. |
| `TICKETS_URL` | optional | Basis-URL von tickets für den Rückkanal, Vorgabe `http://tickets:3000`. |

Kein eigener E-Mail-Versand — Benachrichtigungen laufen über den zentralen Konnektor (`settings`).

### Zentraler Kundenstamm

Die Tabelle `customers` ist der Cache des Dienstes `customers` (`packages/stack-core/customers-sync.js`,
byteweise identische Kopie unter `lib/customers-sync.js`). Gelesen wird lokal (`ensureFresh()` holt
bei Bedarf nach, spätestens alle 60 s im Hintergrund), geschrieben wird immer zuerst zentral. Beim
Start ordnet die Adoption vorhandene Zeilen ohne `central_id` (z. B. aus `seed-demo.js`) dem
Kundenstamm zu oder legt sie dort an. Fremdschlüssel: `runs.customer_id`.

`GET /api/internal/customers/:centralId/summary` liefert dem Kunden-Cockpit im Kundenstamm die
Zahlen „Laufende“ (`x/y`) und „Überfällige Durchläufe“ (`kind: "runbook"`, Deep-Link
`#/runs?customer=<centralId>`, `&overdue=true` bei den überfälligen — verbindliche
Deep-Link-Konvention der Console-Runde, uuid statt lokaler ID). Eigene Middleware vor der normalen
Internal-Auth-Sperre, geprüft ausschließlich gegen `CUSTOMERS_INTERNAL_SECRET`; ohne dieses Secret,
mit falschem Header oder bei unbekannter `central_id` antwortet die Route `404`.

Dieselbe Middleware schützt `GET /api/internal/attention` (überfällige Durchläufe: `warning`, ab
7 Tagen überfällig `critical`; fällige Wartungs-Runbooks — Vorlagenkategorie „Wartung“, fällig
innerhalb 7 Tagen — `info`; Pflichtschritt übersprungen ohne Nachweis-Link `info`) und
`GET /api/internal/search?q=&limit=` (Vorlagen + laufende Durchläufe, `q` ab 2 Zeichen).

Deep-Links akzeptieren neben der lokalen ID (`#/runs?customerId=<id>`, `#/runs/:id`) auch die
zentrale ID: `#/runs?customer=<centralId>` und `#/runs/new?customer=<centralId>&template=<id>`
(vorbelegter Neu-Dialog). Die Kundenchip-Aktion „Runbook starten" ruft die Wurzel-URL
`https://runbooks.<domain>/?customer=<centralId>` auf, die vor dem ersten Rendern in
`#/runs/new?customer=…` übersetzt wird (Kunde vorbelegt, Vorlage wählt man im Dialog).

## Datenhaltung und Backup

SQLite (`better-sqlite3`, WAL, Fremdschlüssel an) in `RUNBOOKS_DATA_DIR/runbooks.sqlite`.
Volume `runbooks_data` → `/data`. Tabellen: `templates`, `template_versions`, `customers`, `runs`
(inkl. `ticket_ref` seit der Console-Runde, seit Paket J zusätzlich `source`
manual/schedule/ticket, `schedule_id`, `ticket_id`), `run_steps` (inkl. `proof_url`), `users_seen`,
`schedules` (Zeitplan je Vorlage), `schedule_customers` (Kundenauswahl je Zeitplan),
`schedule_runs` (Protokoll „schon gestartet“, `UNIQUE(schedule_id, customer_id, due_at)`),
`automation_rules` (Kategorie → Vorlage), `audit_log` (Ereignisprotokoll, seit Migration 6),
`schema_version` (Migrationsstand). Migration 7 ergänzt `audit_log.customer_id` und die
Schutz-Trigger (siehe „Revisionssicherer Nachweis“). Migration 6 (2026-09-26) ergänzt `schedules.due_days`/
`skip_if_open`, `runs.assignee_group`/`first_completed_at`, `schedule_runs.skipped_open_run_id` und
korrigiert Altbestand: Durchläufe aus Gruppen-Zeitplänen, deren `assignee` genau der Gruppenname
ist, bekommen ihn als `assignee_group`; offene Zeitplan-Durchläufe ohne Frist bekommen Termin +
7 Tage. Zeitstempel als
Unix-Millisekunden. Löscht man einen Zeitplan, bleiben die von ihm gestarteten Durchläufe erhalten
(`runs.schedule_id` fällt per `ON DELETE SET NULL` weg, nur `schedule_customers`/`schedule_runs`
fallen per `CASCADE`).
Migration 10 (runbooks-tiefe, rein additiv): `runs.ticket_status_on_complete`,
`run_steps.fields_json`/`values_json`/`condition_json`/`role_group`, Tabellen `run_files`
(Nachweis-Dateien, Ablage `/data/files`), `ticket_outbox` (Rückkanal), `run_reminders`
(Erinnerungen) — alle hängen per `ON DELETE CASCADE` am Durchlauf — und drei Indizes für die Liste.

Backup: das Volume sichern (WAL-Datei `runbooks.sqlite-wal` gehört dazu, oder vorher
`PRAGMA wal_checkpoint`; seit runbooks-tiefe auch `/data/files` mit den hochgeladenen Nachweisen).
Keine Geheimnisse in der Datenbank.

## Demo-Daten

`node seed-demo.js` (im Container) legt an: fünf Vorlagen (Mitarbeiter-Onboarding 12 Schritte,
Mitarbeiter-Offboarding 10, Neukunden-Aufnahme 9, Monatliche Serverwartung 8, Notfallübung
Ransomware 7), die drei Demo-Kunden Musterbau GmbH, Zahnarztpraxis Dr. Beispiel, Kanzlei Muster &
Partner, drei fiktive Kolleginnen/Kollegen für die Zuständigen-Liste und sechs Durchläufe (zwei in
Arbeit, zwei offen — einer überfällig —, einer erledigt mit vollständigem Nachweis, einer
abgebrochen). Idempotent: erkennt Vorhandenes am Namen bzw. Titel. `--dry-run` zeigt nur an,
`--help` erklärt.

## Tests

`cd runbooks && npm install && node --test "test/*.test.js"` — Fortschritts-/Statuslogik
(`lib/progress.js`), Validierung (`lib/validate.js`, inkl. Fälligkeitsfenster 2000–2100),
Migration (auch central_id/number/active/central_version sowie der Adapter-Insert mit `defaults`
für das weiterhin NOT-NULL-ohne-DEFAULT gebliebene created_at),
HTTP-API (403 ohne Geheimnis, Versionierung samt Normalisierung, Schrittlimits auch per PUT,
Schrittkopie, Pflichtschritt-Regel, Statusübergänge und Schreibschutz, Filter, Dashboard, Report),
Kunde im Papierkorb (verschwindet aus Liste/Dashboard-Kennzahlen/Vorlagen-Kennzahl, lässt sich
nicht mehr als Ziel eines neuen Durchlaufs wählen, 404 „Kunde im Papierkorb“ bei Direktaufruf per
ID über GET/PATCH/Schritt-PATCH/Report, Restore macht alles wieder sichtbar), Seed-Idempotenz auch
bei Teilzustand, sowie das Zusammenspiel mit dem Kundenstamm (`test/customers-sync.test.js`, mit
einem HTTP-Stub für `/api/internal/customers/*`): Adoption der Seed-Kunden, Anlegen mit
central_id/number, 409-Dublette, Umbenennen, Soft-Delete, 503 bei nicht erreichbarem Dienst,
Cockpit-Summary (404 ohne/mit falschem Secret, 404 bei unbekannter central_id, 200 mit Zahlen),
endgültiges Löschen über den Pull (`purgedAt`): entfernt Kunde, seine `runs` und deren `run_steps`
in einer Transaktion (Zähler vorher/nachher je Tabelle), sowie `test/internal-attention.test.js`
(Console-Runde: `/api/internal/attention` — Secret-Gate, überfällig/kritisch, fälliges
Wartungs-Runbook, übersprungener Pflichtschritt ohne Nachweis-Link, verschwindet mit Nachweis-Link;
`/api/internal/search`; `summary` mit `kind: "runbook"` und `?customer=<centralId>`-URL),
`test/schedule.test.js` (Terminberechnung: Monatsende-Klemmung, Schaltjahr am 29. Februar
[monatlich UND jährlich], Wochentag, `catchUp()` holt nur einen Termin nach, `due()`) sowie
`test/automation.test.js` (Zeitpläne und Regeln über die Oberflächen-API, die drei internen
Endpunkte für tickets samt Secret-Gate, der Zeitplan-Job selbst: legt je aktivem Kunden genau
einen Durchlauf an, lässt Papierkorb-Kunden aus, ein zweiter Lauf für dieselbe Fälligkeit legt
nichts doppelt an, eine archivierte Vorlage wird übersprungen und der Zeitplan trotzdem
weitergeschaltet, Regressionstest „monatlich am 31.“ übersteht mehrere Läufe ohne den Zieltag zu
verlieren), `test/tiefe-lib.test.js` (Felder/Bedingungen/Werte, Upload-Prüfung, SQL-Liste,
CSV-Formelschutz, Massenaktion-Prüfung, Rückkanal-Texte, Migration 10 auf einem v9-Bestand) und
`test/tiefe-api.test.js` (Felder + Pflicht blockiert „Erledigt“, Bedingung blendet ein/aus, Gruppe
je Schritt, Upload mit falschen Magic Bytes/Download/Entfernen, Werte im Abschlussstand, Seiten +
Sortierung, CSV, Massenaktionen, Rückkanal mit Attrappe von tickets inkl. Wiederholung und 410,
Erinnerungen und „Heute“). Lokal unter Windows mit Node 24 fehlt ein Prebuild für `better-sqlite3`; dann mit
Node 20/22 ausführen (`node --test "test/*.test.js"`).

## Grenzen / nicht enthalten

- Zeitplan-Job prüft alle 15 Minuten, nicht minütlich — eine Fälligkeit kann sich also um bis zu
  15 Minuten verzögern (unkritisch, da Zeitpläne ohnehin nur auf den Kalendertag genau sind).
- Keine Abhängigkeiten zwischen Schritten (Schritt B erst nach A) und keine Unteraufgaben —
  nur Bedingungen auf Feldwerte früherer Schritte (R8).
- Datei-Uploads nur über Formularfelder vom Typ „Datei“ (kein freier Anhang am Schritt); kein
  Virenscan (ClamAV ist stackweit noch offen), die Magic-Bytes-Prüfung sperrt nur falsche Formate.
- Keine PDF-Erzeugung für den internen Nachweis auf dem Server; er entsteht über den Browser-Druck.
  Der Rückkanal hängt deshalb auch kein PDF ans Ticket, sondern den Link auf den Nachweis.
- Keine Rechte je Kunde: wer runbooks öffnen darf, sieht alle Durchläufe (Rechte je Aktion siehe
  „Für wen“). Änderungen sind seit R2 lückenlos protokolliert.
- Kein Zeitbuchungs-Vorschlag aus den geschätzten Minuten ins Ticket (Audit R3, optional).
- Zeitpläne und fällige Durchläufe erscheinen noch nicht im Wartungskalender von tickets (R7-Rest).
- Vorlagen werden nicht gelöscht, nur archiviert (die Versionshistorie bleibt erhalten).
- `GET /api/assistant/profile` liefert Titel/Beispiele („Runbook-Assistent") für das gemeinsame
  Assistent-Widget; eigene, ausführende Assistant-Aktionen (`POST /api/assistant/interpret`) gibt
  es (noch) nicht. `index.html` hat deshalb (seit 26.09.2026) auch KEIN
  `<meta name="stack-assistant">` — das Widget fragt so gar nicht erst per `OPTIONS` nach (kein
  Konsolen-404) und blendet seinen Knopf aus, bis die Aktion nachgezogen wird.
