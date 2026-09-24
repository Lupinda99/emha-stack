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

Alle angemeldeten Nutzer dürfen lesen. Anlegen, Ändern, Löschen, Quittieren, Zuweisen,
Eskalieren und Ticketbezug setzen dürfen nur Mitglieder der Gruppe `admins` (Superuser
eingeschlossen). Die Authentik-Policy des Moduls ist `return True` — jeder angemeldete Nutzer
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
| Abhängig von | nur, wenn der Monitor eine Angabe `dependsOn` in seiner Konfiguration hat; ohne Angabe fehlt die Zeile — sie wird nicht geraten |
| Wartungsfenster | ob gerade eines aktiv ist |
| Zuständig | Name oder „nicht zugewiesen" |
| Quittiert / Eskaliert / Ticket | sobald gesetzt |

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

### DMARC-Berichte (seit 2026-09-24)

Die Mailanbieter der Empfänger schicken täglich Sammelberichte an die `rua=`-Adresse im
DMARC-Eintrag einer Domain. Einrichtung:

1. Im DMARC-Eintrag der Kundendomain `rua=mailto:<Adresse>` auf ein Postfach setzen, das der
   Mail-Konnektor lesen kann (eigenes Postfach oder Ordner per Serverregel).
2. **Einstellungen → E-Mail → Eingang (IMAP)**: „Ordner für DMARC-Berichte" eintragen (z. B.
   `DMARC`). settings holt dort alle 10 Minuten ungelesene Mails, packt die Berichte aus (XML,
   `.gz`, `.zip`), markiert die Mails als gelesen und hält die Auswertung 90 Tage bereit.
3. status holt die Berichte alle 10 Minuten ab (`GET settings/api/internal/dmarc/reports`,
   `SETTINGS_INTERNAL_SECRET`) und legt sie 180 Tage ab (`dmarc_reports`).
4. Monitor der Art **DMARC-Berichte** je Domain anlegen: Zeitraum (1–30 Tage, Standard 7) und
   Warnschwelle für durchgefallene Mails (Standard 2 %). Über der Schwelle warnt der Monitor
   (kein Ausfall); die Detailansicht zeigt Mails gesamt/bestanden/durchgefallen, die
   veröffentlichte Richtlinie, die Berichtenden und die Absender-IPs mit durchgefallenen Mails
   samt SPF-/DKIM-Ergebnis. „Bestanden" heißt SPF oder DKIM mit ausgerichteter Domain.

Nur mit SMTP/IMAP-Konnektor; Microsoft 365 als Quelle fehlt noch.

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
Wiederholung. Das **Änderungslog** im Reiter „Alarme" zeigt gesendete Alarme *und* jede
Bedienhandlung an einem Alarm (Quittieren, Quittierung aufheben, Zuständigkeit, Eskalation,
Ticketbezug) mit Zeitpunkt, Person und Erfolg.

### Wartungsfenster, Störungsmeldungen, Statusseiten, Berichte

Wartungsfenster einmalig oder wöchentlich, je Monitor oder je Kunde; Prüfungen darin zählen nicht
in die Verfügbarkeit und lösen keine Alarme aus. Manuelle Störungsmeldungen mit Statusverlauf
(untersucht / Ursache erkannt / wird beobachtet / behoben) erscheinen auf der Kundenstatusseite.
Öffentliche Statusseiten `/p/<Token>` zeigen nur ausgewählte Monitore, 90 Tage Verlaufsbalken und
offene Störungen; der Token lässt sich zurückziehen. SLA-Berichte je Kunde und Zeitraum als
Vorschau oder PDF.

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
die IP/den Hostnamen eines Geräts an — dieselbe Idempotenz wie `…/from-lookup` (gleiche Art +
gleiches Ziel liefert den vorhandenen Monitor statt eines zweiten).

**Ereignisse**: bei jedem Zustandswechsel legt status ein Ereignis nach `stack.event/1` in eine
lokale Outbox und schickt es an den Kundenstamm — `monitor.failed`, `monitor.recovered` und
`backup.heartbeat.missed` (letzteres für Heartbeat-Monitore). Ohne
`CUSTOMERS_INTERNAL_SECRET` passiert nichts; ein Ereignis kann nie eine Prüfung oder eine
Änderung scheitern lassen.

**Deep-Links**: `#/monitors?customer=<centralId>` filtert die Monitorliste auf einen Kunden,
`#/monitors?monitor=<id>` öffnet die Detailansicht. Der Kundenparameter wird auch aus
`location.search` gelesen und akzeptiert sowohl die zentrale uuid als auch eine lokale Zahl.
Wechselt der Kunde in der App-Shell (`stack:customer`), zieht der Filter der Monitorliste mit.

### Assistent

`GET /api/assistant/profile` liefert Titel, Einleitung und Beispielfragen des
„Monitoring-Assistenten". Ein Assistent-**Backend** gibt es in status nicht: `/api/assistant/
interpret` existiert nicht, `OPTIONS` darauf wird nicht beantwortet, und das gemeinsame Widget
blendet seinen Knopf deshalb aus.

### Verwaltung (nur Administratoren)

Monitore und Heartbeats anlegen/ändern/löschen/pausieren, „Neue Basis übernehmen" bei
DNS-Änderungs-Monitoren, Kunden anlegen und umbenennen, Alarmkanäle und -regeln, Wartungsfenster,
Störungsmeldungen, öffentliche Seiten, Quittieren/Zuweisen/Eskalieren/Ticketbezug. Fest
eingerichtete Monitore (Stack-Dienste, Zertifikate der eigenen Hosts, Backup-Heartbeat) lassen
sich nicht bearbeiten oder löschen.

Zertifikats- und Domain-Ablauf-Monitore lassen sich auch direkt aus der lookup-Watchlist anlegen
(„Dauerhaft überwachen", intern `POST /api/internal/monitors/from-lookup` mit
`CUSTOMERS_INTERNAL_SECRET`). Gleiche Art und gleiches Ziel werden nie doppelt angelegt.

## Öffentliche Pfade und was sie preisgeben

| Pfad | Ohne Anmeldung | Inhalt |
|---|---|---|
| `/h/<Token>` | ja | nimmt ein Heartbeat-Signal entgegen, antwortet nur „OK" (120 Anfragen/Minute) |
| `/p/<Token>` und `/api/public/<Token>` | ja | Titel, freigegebene Monitore mit Zustand und 90-Tage-Balken, offene Störungsmeldungen, aktive Wartungsfenster (60 Anfragen/Minute). Keine Ziele, keine Konfiguration, kein Kundenname außer dem selbst gewählten Titel |
| `/healthz`, `/readyz` | ja | „ok" |

Ein zurückgezogener Token und ein Kunde im Papierkorb antworten beide mit 404 — nicht
unterscheidbar von „gibt es nicht".

## Umgebungsvariablen

| Variable | Pflicht | Bedeutung |
|---|---|---|
| `INTERNAL_SECRET` | ja | Geheimnis, das Caddy als `X-Internal-Auth` mitschickt; leer = alles 403 |
| `CUSTOMERS_INTERNAL_SECRET` | optional | Geheimnis für Kundenstamm-Abgleich, Cockpit-Summary, `attention`, `search` und den Ereignisversand; leer = Abgleich aus, Kunden bleiben lokal, die Console-Endpunkte antworten 404 |
| `CUSTOMERS_URL` | optional (Standard `http://customers:3000`) | Basis-URL des zentralen Kundenstamms |
| `DOKU_INTERNAL_SECRET` | optional | nur zum Lesen von `doku:3000/metrics` (Kachel „doku Befehlswarteschlange") |
| `PUBLIC_BASE_URL` | ja (Compose setzt `https://status.${DOMAIN}`) | Basis für Heartbeat-Adressen, öffentliche Seiten und alle Deep-Links |
| `DOMAIN` | optional | Fallback für `PUBLIC_BASE_URL`, Grundlage der fest eingerichteten Zertifikatsmonitore |
| `BRAND_NAME` | optional | Name im Testalarm |
| `STATUS_DATA_DIR` | optional (Standard `/data`) | Ablage der SQLite-Datei |
| `STATUS_SMTP_HOST` / `_PORT` / `_FROM` / `_USER` / `_PASS` | optional | E-Mail-Alarmkanal; fehlt eine Variable, ist der Kanaltyp in der Oberfläche schlicht ausgeblendet |
| `PORT` | nur lokal | abweichender Port für die lokale Prüfung (im Stack immer 3000) |

## Datenhaltung und Backup

SQLite unter `STATUS_DATA_DIR/status.db` (WAL). Schema und Migrationen in `lib/db.js`, nummeriert
und idempotent; angewendete Migrationen werden nie geändert. Rohprüfungen (`checks_raw`) bleiben
30 Tage und werden stündlich zu `checks_hourly` verdichtet (366 Tage). Vorfälle, Alarmprotokoll,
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
- **Keine echten Alarm-Abhängigkeiten**: die Karte zeigt eine `dependsOn`-Angabe, wenn sie am
  Monitor gepflegt ist, leitet aber nichts daraus ab. Ein Ausfall-Stammbaum ist bewusst
  Folgearbeit.
- **Keine Agenten auf Kundengeräten** — das macht `doku`/RMM.
- **Keine Kapazitäts- oder Trendanalyse**, keine Log-Auswertung, keine synthetischen Klickpfade.
- **DMARC nur Sammelberichte (rua)**, keine Einzelberichte (ruf); Quelle nur IMAP, nicht Microsoft 365.
