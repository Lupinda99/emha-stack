# status — Überwachung von Stack, Kundendiensten, Zertifikaten und Domains

## Zweck

status beantwortet die erste Frage des Tages: **Was ist gerade kaputt, seit wann, und wen trifft
es?** Die App prüft in einer festen Schleife die eigenen Dienste des Stacks sowie die Systeme der
Kunden (Website, Mailserver, Ports, DNS, TLS-Zertifikate, Domain-Ablauf, Blacklist-Einträge,
E-Mail-Sicherheit, DNS-Änderungen) und nimmt Heartbeats von Backup-Jobs entgegen. Aus den
Ergebnissen entstehen Alarme mit Verlauf, Verfügbarkeitszahlen, Wartungsfenster, Benachrichtigungen
über Teams/Slack/Discord/Webhook/E-Mail, öffentliche Statusseiten je Kunde und ein
Leistungsnachweis (SLA-Bericht) als PDF.

Seit der Operations-Console-Runde (2026-09-22) ist die Übersicht keine Kachelsammlung mehr,
sondern eine Arbeitsliste: **Alarmkarten** mit Alter, letzter erfolgreicher Prüfung, Kunde,
Wartungsfenster und Zuständigkeit, dazu die Aktionen Quittieren, Übernehmen, Eskalieren und
Ticket anlegen.

## Für wen

- **Techniker** arbeiten die Alarmkarten von oben nach unten ab, quittieren, übernehmen,
  eskalieren und verlinken das Ticket.
- **Disposition / Geschäftsführung** liest „Betroffene Kunden" und zieht Leistungsnachweise.
- **Kunden** sehen ohne Konto eine öffentliche Statusseite (`/p/<Token>`) mit den für sie
  freigegebenen Monitoren, offenen Störungsmeldungen und Wartungsfenstern.
- **Backup-Jobs und Skripte** melden sich mit einem GET auf ihre Heartbeat-Adresse (`/h/<Token>`).

Alle angemeldeten Nutzer dürfen lesen. Rechte aus den Rollen (Einstellungen → Rollen, seit 2026-09-26; Admins immer alles, Server prüft über `lib/permissions.js`, fail-closed bei nicht erreichbaren Einstellungen): `status.quittieren` (quittieren, übernehmen,
eskalieren, Ticketbezug — ohne Rolle aus, Vorlage Techniker an; befristet höchstens 7 Tage, ohne
Frist nur `admins`), `status.monitore` (Monitore, Heartbeats, Kunden in
status; dazu `customers.*` des Kundenstamms), `status.wartung` (Wartungsfenster, Störungsmeldungen),
`status.statusseiten`, `status.alarmregeln` (Regeln, Kanäle, Versandprotokoll) — ohne Rolle aus.
`requireAdmin` in server.js lässt durch, wem die Regeltabelle das Recht bestätigt hat; Routen ohne
Tabellenregel bleiben reine Admin-Routen. Die Authentik-Policy des Moduls ist `return True` — jeder angemeldete Nutzer
kommt auf die Oberfläche.

## Erste Schritte

1. **Monitore** → „Kunden verwalten", falls der Kunde noch nicht im Kundenstamm steht (nur der
   Name geht dorthin; alles Weitere pflegt `customers`).
2. **Monitore** → „+ Monitor": Art wählen (HTTP(S), TCP-Port, Ping, DNS, TLS-Zertifikat,
   Blacklist, Domain-Ablauf, E-Mail-Sicherheit, DNS-Änderung, Mailserver), Ziel, Intervall,
   Wiederholungen bis „gestört". „Test" prüft einmalig, bevor gespeichert wird.
3. **Heartbeats** → „+ Heartbeat" für jeden Job, der sich melden soll; die Adresse steht maskiert
   im Dialog und lässt sich mit einem Klick kopieren (Bash-/PowerShell-/curl-Schnipsel dabei).
4. **Alarme** → erst einen Kanal anlegen (Teams, Slack, Discord, Webhook, E-Mail), dann eine
   Regel. **Ohne Regel wird nichts verschickt.**
5. **Wartung & Störungen** → Wartungsfenster für geplante Arbeiten (zählen weder in die
   Verfügbarkeit noch lösen sie Alarme aus) und manuelle Störungsmeldungen für alles, was kein
   Monitor sieht.
6. **Kunden-Seiten** → öffentliche Statusseite je Kunde mit ausgewählten Monitoren.

## Funktionen

### Übersicht (Arbeitsliste)

Die Reihenfolge folgt der Dringlichkeit, nicht der Technik:

1. **Störungen und Warnungen** — je Befund eine Alarmkarte. Kritisch (`✕`), Warnung (`!`),
   Hinweis (`i`); das Zeichen und das Wort tragen den Zustand, die Farbe verstärkt ihn nur.
   Alarme mit gleicher Ursache (gleicher Host bzw. gleicher Kunde, Zustandsbeginn im selben
   Zwei-Minuten-Fenster) stehen als **eine** Karte mit „n weitere" darunter.
2. **Betroffene Kunden** — welche Kunden wie viele Störungen und Warnungen haben und welche
   Dienste es sind.
3. **Backup & Heartbeat** — alle Heartbeat-Monitore mit Zustand und letztem Signal. Ein 26 Stunden
   altes Backup-Signal ist ein eigenständiges kritisches Ereignis und läuft nicht mehr neben der
   Festplattenbelegung mit.
4. **Zertifikate & Domains** — nach Restlaufzeit sortiert, das am kürzesten laufende zuerst.
5. **Ohne Befund** — „n Dienste ohne Befund", aufklappbar.
6. **Details** — Stack-Dienste als Kacheln, Festplattenbelegung, Verfügbarkeit über 24 h / 7 d /
   30 d.

### Alarmkarte

| Feld | Bedeutung |
|---|---|
| Alter | seit wann der Zustand anhält, mit Zeitstempel |
| Letzte erfolgreiche Prüfung | Zeitpunkt des letzten guten Laufs (`monitor_state.last_ok_at`) |
| Kunde | zugeordneter Kunde oder „stackintern" |
| Abhängig von | nur, wenn der Monitor „hängt ab von" gepflegt hat (siehe Monitor-Abhängigkeiten unten); ohne Angabe fehlt die Zeile — sie wird nicht geraten |
| Wartungsfenster | ob gerade eines aktiv ist |
| Zuständig | Name oder „nicht zugewiesen" |
| Quittiert / Eskaliert / Ticket | sobald gesetzt |

Ist der Eltern-Monitor selbst gerade gestört, trägt die Karte zusätzlich `↳ Folge von „<Eltern>“`
(Zeichen und Wort, nicht nur eine andere Farbe), steht auf Schweregrad „Hinweis" und hängt in der
Übersicht als „weitere" unter der Karte des Eltern-Monitors, statt eine eigene zu bekommen — siehe
„Monitor-Abhängigkeiten" unten.

Aktionen: **Quittieren** (wahlweise befristet, mit Notiz), **Übernehmen** / Zuständigkeit abgeben,
**Eskalieren** (an wen, Pflichtangabe), **Ticket anlegen** (öffnet `tickets` mit vorbelegtem
Formular: Kunde, Titel = Monitorname, Quelle = monitoring) und **Monitor öffnen**.

Ein quittierter Alarm verschwindet nicht, er wird leiser: Schweregrad `info`, im Text steht
„(quittiert von …)". Dasselbe gilt für einen Alarm in einem aktiven Wartungsfenster. Erholt sich
der Monitor, verfällt die Quittierung automatisch — sonst bliebe der nächste Ausfall stumm.

### Monitorarten

`internal` (Stack-Dienste, fest eingerichtet), `http`, `tcp`, `ping`, `dns`, `tls`, `blacklist`
(DNSBL), `domain` (Whois-Ablauf), `emailsec` (SPF/DKIM/DMARC), `dnsdrift` (Änderung gegen eine
erfasste Basis), `smtp`, `dmarc` (Sammelberichte), `heartbeat`. Erlaubte Intervalle je Art
stehen in `lib/kinds.js` und kommen über `/api/kinds` auch ins Formular, damit Oberfläche und
Validierung nie auseinanderlaufen.

### DMARC-Berichte (seit 2026-09-24, Microsoft 365 als Quelle seit derselben Runde)

Die Mailanbieter der Empfänger schicken täglich Sammelberichte an die `rua=`-Adresse im
DMARC-Eintrag einer Domain. Einrichtung:

1. Im DMARC-Eintrag der Kundendomain `rua=mailto:<Adresse>` auf ein Postfach setzen, das der
   Mail-Konnektor lesen kann (eigenes Postfach, Ordner per Serverregel, oder ein Ordner im
   Microsoft-365-Postfach).
2. **Einstellungen → E-Mail**: „Ordner für DMARC-Berichte" eintragen (z. B. `DMARC`) — bei
   SMTP/IMAP unter „Eingang", bei Microsoft 365 direkt im Konnektor-Formular (per Anzeigename im
   Postfach gesucht, braucht die Anwendungsberechtigung `Mail.ReadWrite`, auch wenn „Posteingang
   lesen" für den Service Desk dort aus bleibt — fehlt sie, sagt „Verbindung testen" das
   ausdrücklich). settings holt dort alle 10 Minuten ungelesene Mails, packt die Berichte aus
   (XML, `.gz`, `.zip`), markiert die Mails als gelesen und hält die Auswertung 90 Tage bereit.
3. status holt die Berichte alle 10 Minuten ab (`GET settings/api/internal/dmarc/reports`,
   `SETTINGS_INTERNAL_SECRET`) und legt sie 180 Tage ab (`dmarc_reports`). status selbst
   unterscheidet die Quelle nicht — der Unterschied SMTP/IMAP vs. Microsoft 365 bleibt vollständig
   in settings.
4. Monitor der Art **DMARC-Berichte** je Domain anlegen: Zeitraum (1–30 Tage, Standard 7) und
   Warnschwelle für durchgefallene Mails (Standard 2 %). Über der Schwelle warnt der Monitor
   (kein Ausfall); die Detailansicht zeigt Mails gesamt/bestanden/durchgefallen, die
   veröffentlichte Richtlinie, die Berichtenden und die Absender-IPs mit durchgefallenen Mails
   samt SPF-/DKIM-Ergebnis. „Bestanden" heißt SPF oder DKIM mit ausgerichteter Domain.

Der DMARC-Ordner darf bei Microsoft 365 nicht „Inbox" heißen — dort liest bereits der
Service-Desk-Eingang, zwei Abrufe würden sich sonst dieselben Mails streitig machen.

### Monitor-Abhängigkeiten (seit 2026-09-24)

Ein Monitor kann „hängt ab von" einem anderen Monitor haben — das klassische Beispiel: alle
Monitore eines Kunden hinter dessen Firewall/Internetleitung hängen am Ping dieser Firewall. Beim
Anlegen/Bearbeiten steht dafür ein Auswahlfeld zur Verfügung (`lib/dependencies.js`); die
Auswahlliste zeigt alle anderen Monitore, die Prüfung vor dem Speichern lehnt einen Selbstbezug,
einen Ringschluss (auch über mehrere Stufen) und Ketten länger als acht Stufen ab.

- **Ist der Eltern-Monitor gerade selbst gestört oder instabil**, gilt eine Störung des
  Kind-Monitors als **Folge**: kein eigener Alarm über Kanäle oder die persönliche Mail — weder
  beim Auftreten noch bei der Erholung (die käme sonst ohne vorausgegangene Meldung). Im
  Änderungslog steht stattdessen ein stiller Eintrag „Alarm unterdrückt (Folge)". Der Ausfall
  bleibt ein ganz normaler Vorfall: er zählt in die Verfügbarkeit und öffnet/schließt einen
  Eintrag in `incidents` wie jeder andere.
- In der Übersicht und der Attention Queue steht die Folgestörung leiser (Schweregrad „Hinweis")
  mit `↳ Folge von „<Eltern>"` im Text und hängt als „weitere" unter der Karte des
  Eltern-Monitors — auch dann, wenn Host oder Zeitpunkt nicht zur bisherigen Gruppierungs-
  Heuristik passen (`lib/attention.js`, `groupAlerts`).
- **Erholt sich der Eltern-Monitor**, laufen Kind-Monitore ab der nächsten Prüfung wieder ganz
  normal mit: nichts wird gespeichert („war mal Folge") — jede Auswertung fragt den aktuellen
  Zustand der Kette frisch ab. Ist ein Kind zu diesem Zeitpunkt weiterhin gestört, bekommt es
  seinen eigenen, vollen Alarm.
- Der SLA-Bericht zählt eine Folgestörung weiterhin als Ausfall in der Verfügbarkeit, weist sie im
  Text aber als „Folge" aus.

Die Kette wird bis zu acht Stufen weit verfolgt (nicht nur der direkte Eltern-Monitor): hängt der
Eltern-Monitor selbst an einem weiteren Monitor, der gerade gestört ist, aber die eigenen
Wiederholungen noch nicht erreicht hat (also selbst noch nicht als „gestört" gilt), zählt bereits
das als Ursache.

Ziele externer Monitore laufen durch den SSRF-Schutz (`lib/ssrf.js`): private Adressen,
Loopback, Link-Local und Container-Namen des Stacks sind ausgeschlossen — beim Speichern und bei
jedem Lauf.

### Zustände und Vorfälle

`unknown` → `up` → `down` → `flapping`. „Gestört" fällt erst nach der eingestellten Zahl
aufeinanderfolgender Fehlversuche, die Erholung meldet der nächste erfolgreiche Lauf sofort.
Vier Zustandswechsel innerhalb von 15 Minuten gelten als „instabil" und lösen keine weiteren
Alarme aus. Jeder Wechsel nach „gestört" öffnet einen Vorfall, jede Erholung schließt ihn.

### Alarme und Änderungslog

Kanäle: Microsoft Teams, Slack, Discord, allgemeiner Webhook, E-Mail (nur wenn SMTP konfiguriert
ist). Regeln gelten für einen Monitor oder für alle; sie kennen eine Eskalationsfrist und eine
Wiederholung (ganze Minuten, 1 bis 10080) und lassen sich bearbeiten (`PUT /api/alert-rules/:id`).
Kanal und Monitor einer Regel werden beim Speichern geprüft. **Quittierte Alarme und Alarme in
einem aktiven Wartungsfenster werden weder wiederholt noch eskaliert**; eine befristete
Quittierung zählt nur bis zu ihrem Ablauf. Jede Nachricht trägt den Deep-Link auf den Monitor
(„Öffnen: …") und die Zeit in Europe/Berlin; der allgemeine Webhook bekommt zusätzlich
`monitorId`, `customerCentralId`, `url` und `severity` (`critical`/`warning`/`ok`/`info`).
Kanäle, Regeln und Wartungsfenster werden nur nach Rückfrage gelöscht.

Das **Änderungslog** im Reiter „Alarme" zeigt gesendete Alarme *und* jede
Bedienhandlung an einem Alarm (Quittieren, Quittierung aufheben, Zuständigkeit, Eskalation,
Ticketbezug) mit Zeitpunkt, Person und Erfolg, dazu gelöschte Monitore (Name, Art, Ziel, wer).

### Störung → Ticket (Tiefe-Runde, Paket alarm-ticket)
Je Monitor „Ticket bei Störung“ als Dreistufe (Paket P7, Migration 15: `monitors.ticket_mode` =
`inherit` Kundenvorgabe (Vorgabe) | `always` | `never`; vorher `create_ticket` aus Migration 12,
an → always, aus → inherit). „Kundenvorgabe“ folgt dem Kundenschalter „Automatische Vorgänge“ aus
customers (`lib/customer-automation.js`, Cache 60 s, Ausfall → letzter Wert, sonst an); Monitor
ohne Kunden nur bei „immer“. Entscheidung in `lib/ticket-alerts.js wantsTicket` für jeden Aufrufer;
eine Erholung geht auch raus, wenn am Monitor schon ein Ticket steht. API `ticketMode` (alter
Wahrheitswert `createTicket` weiter angenommen), `GET /api/automation?customerId=` für den Editor.
Der Scheduler meldet einen **Zustandswechsel** an den Alarm-Eingang von tickets
(`lib/ticket-alerts.js`, `TICKETS_ALERTS_SECRET`): gestört → `firing`, wieder da → `resolved`,
externe ID `monitor:<id>`, Schwere kritisch, Deep-Link auf den Monitor, Kunde über `central_id`.
- Keine Meldung im **Wartungsfenster** (dort gibt es keinen Wechsel) und keine für
  **Folgestörungen** — weder beim Auftreten noch bei der Erholung; die Störung des Eltern-Monitors
  trägt das Ticket.
- **Re-Audit R3 S-R1:** Wartung vererbt sich über „hängt ab von" (`ancestorInMaintenance`,
  `inMaintenanceWithParents` im Scheduler und bei Eskalationen): Kinder eines Monitors im Fenster
  wechseln nicht, zählen nicht für die Verfügbarkeit und eskalieren nicht.
- **Folge-Markierung lösen** (`releaseConsequences`, im Takt): offener Folge-Vorfall, dessen Kette
  nicht mehr gestört und nicht in Wartung ist, und der seit der Erholung des Eltern-Monitors
  mindestens `retries_before_down` weitere Fehlprüfungen hatte → `incidents.consequence_released_at`
  (Migration 13), Änderungslog „Folge aufgehoben — Alarm nachgeholt" (`consequence_released`), Mail,
  Kanal-Alarm und `firing`; die spätere Erholung meldet wieder `up`/`resolved`.
- Die Stufe an einem gerade gestörten Monitor auf „immer“ bzw. „Kundenvorgabe“ umstellen (PUT) meldet sofort
  `firing` (nicht für ungelöste Folgen, nicht in Wartung).
- Dedupe, Sturmschutz und Priorität macht tickets. Die Antwort (Nummer + Link) steht danach am
  Monitor (`ticket_ref`, `ticket_url`) und in der Alarmkarte als Link; ein von Hand gesetzter
  Ticketbezug löscht den Link.
- Jede Meldung steht im Änderungslog (Art „Ticket (automatisch)“), auch ein Fehlschlag; der
  Prüflauf läuft weiter. Vorübergehende Fehler (Netz, 5xx, 429) landen seit Migration 13 in der
  Warteschlange `ticket_outbox_queue` (mehrere Zeilen je externer ID, Reihenfolge bleibt; die alte
  `ticket_outbox` bleibt leer stehen) und werden im Prüftakt mit Backoff (30 s … 1 h, max. 20
  Versuche) wiederholt — je ID nur die älteste, danach die nächste im selben Lauf. Ein späteres
  `resolved` reiht sich hinter ein wartendes `firing` (Re-Audit R3 S-R1), nur gleicher Zustand
  ersetzt den Inhalt der letzten wartenden Meldung; neue Meldungen überholen wartende nie. PUT ohne `createTicket` (z. B. Pausieren) lässt den Schalter stehen.
- Tests: `test/ticket-alerts.test.js`.

### Wartungsfenster, Störungsmeldungen, Statusseiten, Berichte

Wartungsfenster einmalig oder wöchentlich, je Monitor oder je Kunde; Prüfungen darin zählen nicht
in die Verfügbarkeit und lösen keine Alarme aus. Wöchentliche Fenster werden in Ortszeit
eingegeben und in der Zeitzone des Fensters gerechnet (Spalte `tz`, neue Fenster
`Europe/Berlin`, per `Intl` in `lib/maintenance.js` — der Container setzt kein `TZ`). Fenster, die
vor dem 26.09.2026 angelegt wurden, rechnen weiter in UTC; die Zeitzone steht bei jedem
wöchentlichen Fenster in der Spalte „Wann" (immer sichtbar, nicht nur bei Altbestand). Für
Altbestand mit `tz = 'UTC'` gibt es den Knopf „Auf Ortszeit umstellen“
(`POST /api/maintenance/:id/localize`, Recht `status.wartung`): ändert nur die Interpretation auf
`Europe/Berlin`, Wochentag/Uhrzeit/Dauer bleiben unverändert. Ein Fenster darf über Mitternacht und über das Wochenende hinaus laufen. Manuelle Störungsmeldungen mit Statusverlauf
(untersucht / Ursache erkannt / wird beobachtet / behoben) erscheinen auf der Kundenstatusseite.
Öffentliche Statusseiten `/p/<Token>` zeigen nur ausgewählte Monitore, 90 Tage Verlaufsbalken und
offene Störungen; der Token lässt sich zurückziehen. Oben steht — sofern hinterlegt — das Logo des
Kunden (aus dem Kundenstamm, folgt automatisch mit); unten optional „betreut von …" mit dem Logo
des IT-Betriebs (Einstellungen → Unternehmen), je Seite an-/abschaltbar
(„Logo-Einstellungen" im Reiter „Kunden-Seiten"). Beide Bilder kommen ausschließlich über den
Token-Pfad (`/p/<Token>/logo`, `/p/<Token>/operator-logo`), nie über eine Kunden-ID — so verrät
die öffentliche Seite nie, welcher zentrale Kunde dahintersteht. Eine Kundenseite zeigt nur
Monitore dieses Kunden oder ohne Kunde (gemeinsame Infrastruktur) — andere werden beim Speichern
abgelehnt; eine Seite ohne Kunde zeigt keine kundenweiten Wartungsfenster. SLA-Berichte je Kunde
und Zeitraum als Vorschau oder PDF, mit denselben Logos wie die anderen PDFs des Stacks. Die
Vorlagen sind **Kalendermonat** und **Kalenderquartal** (der jeweils letzte abgeschlossene), ein
freier Zeitraum schließt den Bis-Tag ein; Zeiten im PDF stehen in Europe/Berlin.

`customerId` und `monitorId` aus Formularen werden vor dem Speichern geprüft: unbekannt oder
Kunde im Papierkorb ergibt 400 statt eines Datenbankfehlers.

### Kundenstamm

Kunden kommen aus `customers`; status hält einen lokalen Zwischenspeicher (`lib/customers-sync.js`,
Abgleich alle 60 s). Ein Kunde im Papierkorb verschwindet überall: Listen, Auswahlfelder,
Kennzahlen, Prüfschleife, Alarme, öffentliche Seiten. Endgültiges Löschen im Kundenstamm entfernt
auch hier alle abhängigen Daten.

### Operations Console

- `GET /api/internal/attention` — alle offenen Befunde als `AttentionItem` für die Attention Queue.
- `GET /api/internal/search?q=&limit=` — Monitore, Domains und Störungsmeldungen.
- `GET /api/internal/customers/:centralId/summary` — Kacheln fürs Kunden-Cockpit, je aktivem Alarm
  eine eigene (`kind: "alarm"`), Backup/Heartbeat mit letztem Signal (`kind: "backup"`), Zahlen als
  `kind: "count"`.

Alle drei verlangen `X-Internal-Auth: CUSTOMERS_INTERNAL_SECRET`; falsches oder fehlendes
Geheimnis und unbekannter Kunde antworten gleichermaßen mit 404. Sie geben nie Konfigurations-
geheimnisse heraus (Heartbeat-Token, Basic-Auth-Passwörter, Webhook-Adressen).

**Geräteakte (doku, seit 24.09.2026)**: zwei weitere interne Endpunkte, dieselbe Auth.
`GET /api/internal/monitors/by-target?targets=<komma-getrennt, bis 200>` liefert Monitore zu
mehreren Zielen (IP/Hostname) auf einmal — für die Karte „Überwachung" der Geräteakte UND für
doku's Geräteliste (ein Sammelaufruf für alle Zeilen einer Seite statt eines Aufrufs je Zeile;
höchstens 10 Ziele reichen für ein einzelnes Gerät, die Liste braucht mehr). `POST
/api/internal/monitors/from-device` legt aus doku's „In status überwachen" einen Ping-Monitor auf
die IP/den Hostnamen eines Geräts an. Private/LAN-Adressen und öffentlich nicht auflösbare Namen
lehnt die Route mit **422** (`code: "private-target"`) und dem Hinweis auf den RMM-Agenten ab —
status prüft aus dem Internet, ein solcher Monitor stünde sonst dauerhaft auf „gestört".
Dubletten werden **je Kunde** erkannt (gleiche Art + gleiches Ziel + gleicher Kunde liefert den
vorhandenen Monitor), bei `…/from-lookup` ebenso; ein Kunde im Papierkorb ergibt 409.

**Ereignisse**: bei jedem Zustandswechsel legt status ein Ereignis nach `stack.event/1` in eine
lokale Outbox und schickt es an den Kundenstamm — `monitor.failed`, `monitor.recovered` und
`backup.heartbeat.missed` (letzteres für Heartbeat-Monitore). Ohne
`CUSTOMERS_INTERNAL_SECRET` passiert nichts; ein Ereignis kann nie eine Prüfung oder eine
Änderung scheitern lassen.

**Monitorliste**: `GET /api/monitors` filtert in SQL (`kind`, `locked`, `customerId`, `q` für Name
oder Ziel) und holt Zustand und Verfügbarkeit gesammelt (zwei gruppierte Abfragen statt acht je
Monitor). Optional seitenweise mit `limit` (1–500) und `offset`, Antwort mit `total`;
`summary=0` lässt die Verfügbarkeit weg (Auswahlfelder).

**Deep-Links**: `#/monitors?customer=<centralId>` filtert die Monitorliste auf einen Kunden,
`#/monitors?monitor=<id>` öffnet die Detailansicht. Der Kundenparameter wird auch aus
`location.search` gelesen und akzeptiert sowohl die zentrale uuid als auch eine lokale Zahl.
Wechselt der Kunde in der App-Shell (`stack:customer`), zieht der Filter der Monitorliste mit.

### Assistent

`GET /api/assistant/profile` liefert Titel, Einleitung und Beispielfragen des
„Monitoring-Assistenten". Ein Assistent-**Backend** gibt es in status nicht: `/api/assistant/
interpret` existiert nicht. `index.html` hat deshalb (seit 26.09.2026) auch KEIN
`<meta name="stack-assistant">` — das gemeinsame Widget fragt so gar nicht erst per `OPTIONS` nach
(kein Request, kein Konsolen-404) und blendet seinen Knopf aus.

### Verwaltung (nur Administratoren)

Monitore und Heartbeats anlegen/ändern/löschen/pausieren, „Neue Basis übernehmen" bei
DNS-Änderungs-Monitoren, Kunden anlegen und umbenennen, Alarmkanäle und -regeln, Wartungsfenster,
Störungsmeldungen, öffentliche Seiten, Quittieren/Zuweisen/Eskalieren/Ticketbezug. Fest
eingerichtete Monitore (Stack-Dienste, Zertifikate der eigenen Hosts, Backup-Heartbeat) lassen
sich nicht bearbeiten oder löschen.

Monitore lassen sich auch direkt aus lookup anlegen (Watchlist „Dauerhaft überwachen“, seit dem
Tiefe-Paket lookup-go-tiefe auch aus den Ergebnisreitern und als Stapel; intern
`POST /api/internal/monitors/from-lookup` mit `CUSTOMERS_INTERNAL_SECRET`). Arten: `ssl` → tls,
`domain` → domain, `blacklist` → blacklist (auch IPv4), `emailsec` → emailsec, `dns` → dnsdrift
(Basis erfasst status selbst, leere Basis → 400). IP-Adressen nur für tls/blacklist. `createTicket`
(Wahrheitswert) übernimmt „Ticket bei Befund“ des Watchlist-Eintrags — auch an einem schon
vorhandenen Monitor: dort wird „Ticket anlegen“ eingeschaltet (nie ausgeschaltet, Antwort
`ticketEnabled`), eine gerade offene Störung wird sofort gemeldet. Gleiche Art und gleiches Ziel
je Kunde werden nie doppelt angelegt.

Folgestörungen: das Lösen der Folge-Markierung (`releaseConsequences`) zählt nur Fehlprüfungen
außerhalb von Wartungsfenstern (`checks_raw.counted = 1`) — nach der Wartung eines Eltern-Monitors
muss das Kind erst wieder `retries_before_down`-mal fehlschlagen.

### Abgleich mit lookup (Feinschliff A, L-9)

`GET /api/internal/monitors/states?ids=1,2,…` (Konsolen-Geheimnis, höchstens 200 Kennungen) liefert
`{ items: [{ id, name, active }] }` für die noch vorhandenen Monitore. lookup erkennt daran
gelöschte (fehlen) und pausierte (`active: false`) Monitore übernommener Watchlist-Einträge.

## Öffentliche Pfade und was sie preisgeben

| Pfad | Ohne Anmeldung | Inhalt |
|---|---|---|
| `/h/<Token>` | ja | nimmt ein Heartbeat-Signal entgegen, antwortet nur „OK" (120 Anfragen/Minute) |
| `/p/<Token>` und `/api/public/<Token>` | ja | Titel, freigegebene Monitore mit Zustand und 90-Tage-Balken, offene Störungsmeldungen, aktive Wartungsfenster, Logo-Adressen (60 Anfragen/Minute). Keine Ziele, keine Konfiguration, kein Kundenname außer dem selbst gewählten Titel |
| `/p/<Token>/logo`, `/p/<Token>/operator-logo` | ja | Kundenlogo bzw. Logo des IT-Betriebs als Bild (60 Anfragen/Minute, 5 min Cache). Ausschließlich über den Token, nie über eine Kunden-ID — kein Logo hinterlegt oder Funktion aus: 404 ohne Rumpf, nicht unterscheidbar von einem unbekannten Token |
| `/healthz`, `/readyz` | ja | „ok" |

Ein zurückgezogener Token und ein Kunde im Papierkorb antworten beide mit 404 — nicht
unterscheidbar von „gibt es nicht".

## Umgebungsvariablen

| Variable | Pflicht | Bedeutung |
|---|---|---|
| `INTERNAL_SECRET` | ja | Geheimnis, das Caddy als `X-Internal-Auth` mitschickt; leer = alles 403 |
| `CUSTOMERS_INTERNAL_SECRET` | optional | Geheimnis für Kundenstamm-Abgleich, Cockpit-Summary, `attention`, `search` und den Ereignisversand; leer = Abgleich aus, Kunden bleiben lokal, die Console-Endpunkte antworten 404 |
| `CUSTOMERS_URL` | optional (Standard `http://customers:3000`) | Basis-URL des zentralen Kundenstamms |
| `DOKU_INTERNAL_SECRET` | optional | nur zum Lesen von `doku:3000/metrics` (Kachel „doku Befehlswarteschlange", gestört ab 10 min; doku zählt dort seit 2026-10-02 nur wartende Befehle echter Kunden innerhalb ihrer Gültigkeit — Demo-Kunden und abgelaufene Befehle nicht, `doku/lib/queue-metrics.js`) |
| `TICKETS_ALERTS_SECRET` | optional | Störung → Ticket (Alarm-Eingang von tickets); leer = aus |
| `TICKETS_URL` | optional (Standard `http://tickets:3000`) | Basis-URL von tickets für die Störungsmeldung |
| `PUBLIC_BASE_URL` | ja (Compose setzt `https://status.${DOMAIN}`) | Basis für Heartbeat-Adressen, öffentliche Seiten und alle Deep-Links |
| `DOMAIN` | optional | Fallback für `PUBLIC_BASE_URL`, Grundlage der fest eingerichteten Zertifikatsmonitore |
| `BRAND_NAME` | optional | Name im Testalarm |
| `STATUS_DATA_DIR` | optional (Standard `/data`) | Ablage der SQLite-Datei |
| `STATUS_SMTP_HOST` / `_PORT` / `_FROM` / `_USER` / `_PASS` | optional | E-Mail-Alarmkanal; fehlt eine Variable, ist der Kanaltyp in der Oberfläche schlicht ausgeblendet |
| `PORT` | nur lokal | abweichender Port für die lokale Prüfung (im Stack immer 3000) |

## Datenhaltung und Backup

SQLite unter `STATUS_DATA_DIR/status.db` (WAL). Schema und Migrationen in `lib/db.js`, nummeriert
und idempotent; angewendete Migrationen werden nie geändert. Rohprüfungen (`checks_raw`) bleiben
30 Tage und werden stündlich zu `checks_hourly` verdichtet (366 Tage). Die Verdichtung merkt sich
einen Wasserstand (`meta.compacted_until`): jede volle Stunde wird genau einmal verdichtet, und
jede Rechnung trennt an diesem Wasserstand zwischen Stundenwerten und Rohzeilen — auch ein
SLA-Bericht für einen längst vergangenen Monat stimmt. Migration 10 (26.09.2026) hat die zuvor
mehrfach aufaddierten Stundenwerte repariert: Stunden mit noch vorhandenen Rohzeilen exakt neu
aufgebaut, ältere auf höchstens 3600/Intervall Prüfungen je Stunde normiert (das Verhältnis
gut/gesamt bleibt, nur das Gewicht wird korrigiert). Vorfälle, Alarmprotokoll,
Wartungsfenster, Störungsmeldungen und Statusseiten bleiben unbegrenzt.

Das Volume gehört ins Backup; ohne `status.db` sind Verlaufs- und Verfügbarkeitsdaten weg, die
Monitore selbst werden beim ersten Start wieder angelegt (die fest eingerichteten) bzw. müssen
neu erfasst werden (die eigenen).

## Demo-Daten

`node seed-demo.js` (im Image enthalten) legt drei fiktive Kunden mit je acht Monitoren, einem
Backup-Heartbeat und einer öffentlichen Statusseite an. Idempotent, `--dry-run` zeigt nur an,
`--help` erklärt.

## Grenzen / nicht enthalten

- **Kein Assistent-Backend** — nur das Profil (siehe oben).
- **Kein Port 25 nach außen**: der VPS-Anbieter sperrt ihn, SMTP-Monitore auf Port 25 von außen
  laufen deshalb ins Leere. Submission-Ports (587/465) funktionieren.
- **Monitor-Abhängigkeiten sind ein einzelnes Feld** („hängt ab von" einem anderen Monitor,
  Kette bis acht Stufen verfolgt) — kein grafischer Abhängigkeitsbaum, keine Mehrfachabhängigkeit
  (ein Monitor hängt höchstens von einem einzigen anderen ab).
- **Keine Agenten auf Kundengeräten** — das macht `doku`/RMM.
- **Keine Kapazitäts- oder Trendanalyse**, keine Log-Auswertung, keine synthetischen Klickpfade.
- **DMARC nur Sammelberichte (rua)**, keine Einzelberichte (ruf).
