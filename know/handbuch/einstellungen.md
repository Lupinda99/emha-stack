---
titel: Einstellungen
teil: verwaltung
reihenfolge: 2
zielgruppe: admin
kurz: Firmendaten und Logo, der E-Mail-Konnektor für Versand und Eingang, Benachrichtigungen per E-Mail, Glocke und Chat (Teams, Slack, Mattermost), die Einstellungen der einzelnen Apps und die Anbindung an Microsoft 365.
---

Die [Einstellungen](app:settings) sind die eine Stelle für alles, was einmal eingerichtet wird und
dann für alle Apps gilt. Den Reiter **Mein Konto** sieht jeder, alle anderen nur Administratoren.

# Unternehmen

Firmenname, Anschrift, Kontaktdaten und Öffnungszeiten. Daraus kommen Absendername und Fußzeile
aller Mails.

- **Logo des IT-Betriebs** (PNG oder JPEG, bis 1 MB): steht links oben in allen PDFs und
  Druckansichten. Rechts steht das Logo des jeweiligen Kunden aus der Kundenakte.
- **Datenschutzhinweis**: die Adresse unserer Datenschutzerklärung, verlinkt im Fuß des
  Kundenportals.

# E-Mail-Konnektor

Ein Konnektor für den ganzen Stack: Service Desk, Monitoring, Dateiversand, Kundenportal,
Einladungen und Benachrichtigungen verschicken darüber. Zwei Arten:

| Art | Was du brauchst |
|---|---|
| SMTP/IMAP (eigener Mailserver) | Server, Port, Verschlüsselung (SSL/TLS 465 oder STARTTLS 587), Benutzer, Passwort, Absender. Für den Eingang zusätzlich IMAP (SSL/TLS 993 oder STARTTLS 143) und Ordner. |
| Microsoft 365 | Eine App-Registrierung mit der Berechtigung `Mail.Send`, für den Eingang zusätzlich `Mail.ReadWrite`: Verzeichnis-ID, Anwendungs-ID, geheimer Clientschlüssel, Postfach. |

Danach **„Verbindung testen“** und **„Testmail an mich“**.

- Passwörter und Clientschlüssel werden verschlüsselt gespeichert und nie wieder angezeigt. Unter
  **„Verschlüsselung der Geheimnisse“** siehst du, ob alles in Ordnung ist. Nach einem
  Schlüsseltausch durch den Betrieb bringt der Dienst beim Neustart alle Werte selbst unter den
  neuen Schlüssel; „Jetzt umschlüsseln“ macht dasselbe von Hand.
- Meldet die Seite **„Schlüssel passt nicht“**, gib nichts neu ein, sondern sag dem Betrieb
  Bescheid: meist ist nur der falsche Schlüssel eingetragen. „Verwerfen und speichern“ ist nur für
  den Fall gedacht, dass der alte Schlüssel wirklich verloren ist.
- Änderst du Server, Port, Benutzer oder Verschlüsselung, musst du das Passwort neu eingeben. So
  kann niemand das gespeicherte Passwort durch einen Serverwechsel an einen fremden Server
  schicken.
- Über Microsoft 365 darf eine Mail samt Anhängen höchstens etwa 3 MB groß sein.

**Eingang für den Service Desk**: Mit „Eingehende Mails als Tickets übernehmen“ holt der Konnektor
ungelesene Mails aus dem Postfach und macht Tickets daraus. Im Postfach wird nichts gelöscht.
Lässt sich eine Mail dreimal nicht übernehmen, wird sie übersprungen und erscheint unter
**„Übersprungene Eingangsmails“**. Sie bleibt ungelesen im Postfach; „Erneut versuchen“ gibt ihr
beim nächsten Abruf drei neue Versuche.

**DMARC-Berichte**: Ein eigener Ordner für die Sammelberichte der Mailanbieter, ausgewertet im
Monitoring. Bei Microsoft 365 darf das nicht der Posteingang sein.

# Benachrichtigungen

Unter **Mein Konto** legt jede Person selbst fest, bei welchen Ereignissen sie eine Nachricht
bekommt, zum Beispiel „Ticket mir zugewiesen“, „Kunde hat geantwortet“, „SLA droht zu reißen“,
„Monitor ausgefallen“, „Wöchentliche Fristen-Übersicht“ oder „Aktivität an meiner Freigabe“. Je
Ereignis gibt es zwei Schalter:

- **Per E-Mail**: eine Mail über den Konnektor.
- **In der App**: ein Eintrag im Posteingang der Glocke oben rechts in jeder App (siehe
  „Anmelden und bedienen“).

Beide Schalter sind unabhängig. „Zurück zur Vorgabe“ gilt je Schalter. Administratoren setzen
die Vorgaben für alle im Reiter „E-Mail“ unter „Vorgaben für Benachrichtigungen“, ebenfalls je
Kanal. Ohne eingerichteten Konnektor gibt es keine Mails, der Posteingang und die Glocke im Service
Desk funktionieren trotzdem.

Ein dritter Weg sind die **Chat-Kanäle** (nächster Abschnitt). Sie gelten für einen Kanal in Teams,
Slack oder Mattermost, nicht für eine Person, und hängen deshalb nicht an diesen Schaltern.

# Chat-Kanäle

Benachrichtigungen können zusätzlich in **Microsoft Teams**, **Slack** oder **Mattermost**
erscheinen, oder an einen eigenen Empfänger gehen (**Generisch**, JSON). Der Reiter
**Chat-Kanäle** ist nur für Administratoren.

**Kanal anlegen** (oben rechts):

1. **Name** und **Art** wählen.
2. Die **Webhook-Adresse** des Kanals eintragen. Bei Teams ist das die Adresse eines Workflows
   („Beim Empfang einer Webhook-Anfrage einen Beitrag im Kanal posten“), bei Slack die einer App
   mit „Incoming Webhooks“, bei Mattermost die eines eingehenden Webhooks unter Integrationen.
   Unter dem Feld steht je Art eine kurze Anleitung. Das Feld ist maskiert (Auge zum Aufdecken,
   Kopieren-Knopf).
3. **Ereignisse** ankreuzen, gruppiert nach App. Vorausgewählt sind „Monitor ausgefallen“, „SLA
   gerissen“ und „RMM-Alarm“. Mit „Auswahl als Vorgabe für neue Kanäle merken“ änderst du, was bei
   einem neuen Kanal vorausgewählt ist.
4. **Kunden** (optional): ohne Auswahl kommen Ereignisse zu allen Kunden. Mit Auswahl kommen nur
   Ereignisse, die zu einem dieser Kunden gehören. Ereignisse ohne Kundenbezug werden dann nicht
   gesendet. Gefiltert wird auf dem Server.
5. Speichern, dann mit **Testnachricht** prüfen. Die Testnachricht geht an die gespeicherte
   Adresse, zählt nicht als Fehlschlag und geht auch bei einem abgeschalteten Kanal.

**Was in der Nachricht steht**: der Titel, höchstens 200 Zeichen Text, das Ereignis, der Kunde, die
Schwere, die Zeit und ein Knopf **Öffnen** zum Eintrag in der App. Mehr vom Inhalt eines Tickets
geht nicht in den Chat. Passwörter, Token, Schlüssel und Zugangsdaten in Adressen werden im Text durch
„[entfernt]“ ersetzt, Massen-Erwähnungen wie „@channel“ unterdrückt.

**Zustand** in der Liste:

| Zustand | Bedeutung |
|---|---|
| ✓ aktiv | Der Kanal bekommt seine Ereignisse. |
| ! fehlerhaft | Die letzte Zustellung ist gescheitert. Der Kanal versucht es weiter. |
| ✕ abgeschaltet | Nach drei gescheiterten Zustellungen in Folge abgeschaltet (oder von Hand). Es wird nichts mehr gesendet. |

Schlägt eine Zustellung vorübergehend fehl (Server nicht erreichbar, Zeitüberschreitung, HTTP 5xx),
wiederholt der Dienst sie nach 30 Sekunden, 2 Minuten und 10 Minuten. Eine abgelehnte Adresse
(zum Beispiel HTTP 404, weil der Webhook gelöscht wurde) wird nicht wiederholt. Nach drei
gescheiterten Zustellungen in Folge schaltet sich der Kanal ab. Alle Administratoren bekommen dann
die Meldung „Chat-Kanal nach Fehlern abgeschaltet“ per E-Mail und in der Glocke, und oben im Reiter
steht der Grund. Nach der Behebung (neue Adresse eintragen, Webhook im Chat neu anlegen) mit
**Testnachricht** prüfen und **Erneut aktivieren**.

**Sicherheit**: Die Adresse wird verschlüsselt gespeichert und nie wieder angezeigt; im Protokoll
steht nur der Host. Es gehen nur https-Adressen. Interne und private Adressen, Weiterleitungen und
Antworten über 64 KB werden abgelehnt, eine Zustellung bricht nach 5 Sekunden ab.

**Generisch**: der Empfänger bekommt einen POST mit einem JSON-Objekt aus `event` (zum Beispiel
`tickets.sla_breached`), `title`, `text`, `url`, `customer` (Kennung und Name oder leer), `severity`
(`info`, `warning`, `critical`) und `at` (Zeitpunkt, ISO 8601).

# Werkzeuge

- **Kunden**: Nummernkreis, Papierkorb-Frist (7 bis 365 Tage, Vorgabe 30), Tag-Vorschläge und
  Zusatzfelder für den Kundenstamm.
- Für die übrigen Apps ein Sprung in deren eigene Einstellungen, etwa Kategorien, Vorlagen und
  SLA-Standard im Service Desk oder Prüfintervalle in der Wissensdatenbank.

# Service Desk: Schlüssel und Verbindungen für die Administration

Einige Funktionen des Service Desk brauchen einen Wert, den nur die Administration auf dem Server
einrichtet (Datei `.env` des Service Desk, danach den Dienst neu starten). Die Oberfläche nennt
diese Werte bewusst nicht, sie verweist hierher:

| Wofür | Wert |
|---|---|
| Eigenes Eingangs-Konto (IMAP), das den zentralen Konnektor ersetzt | `TICKETS_IMAP_HOST`, `TICKETS_IMAP_USER`, `TICKETS_IMAP_PASS`, optional `TICKETS_IMAP_PORT`, `TICKETS_IMAP_SECURE`, `TICKETS_IMAP_FOLDER` |
| Eigener Versand (SMTP) | `TICKETS_SMTP_HOST`, `TICKETS_SMTP_PORT`, `TICKETS_SMTP_FROM` |
| Passwörter der Postfächer speichern | `TICKETS_MAILBOX_KEY` |
| Alarme aus Monitoring, RMM und Watchlist als Tickets, RMM-Regeln | `TICKETS_ALERTS_SECRET` (in Service Desk und IT-Dokumentation gleich) |
| Webhooks anlegen und zustellen | `TICKETS_WEBHOOK_KEY` |
| KI-Einordnung neuer Tickets | `ANTHROPIC_API_KEY` |

# Microsoft 365

Damit die Dokumentation Benutzer, Lizenzen und den MFA-Stand eines Kunden aus dessen Microsoft 365
holt, gibt es eine App-Registrierung in deinem eigenen Microsoft-Tenant. Jeder Kunde stimmt ihr
einmal zu, ein Kundenpasswort braucht es dafür nicht.

1. **App-Registrierung**: Anwendungs-ID (Client-ID), die Verzeichnis-ID deines Tenants und ein
   Zertifikat (empfohlen) oder einen Clientschlüssel eintragen und speichern. Die
   **Umleitungs-URI** darunter trägst du in Microsoft Entra bei der App als „Web“ ein.
   **Anmeldung testen** prüft die Angaben. Die Schritt-für-Schritt-Anleitung für Entra steht in
   der Betriebsdokumentation (`docs/betrieb/m365.md`).
2. **Kunden-Tenants**: Kunde wählen, **Microsoft 365 verbinden**. Den angezeigten Link bekommt der
   globale Administrator des Kunden, oder du öffnest ihn selbst und melden sich mit dessen Konto
   an. Nach der Zustimmung steht der Kunde auf **✓ Verbunden**. Landet der Rücksprung beim
   Kunden statt hier, trägst du über das Zeilenmenü die **Tenant-ID** ein.
3. Im Zeilenmenü außerdem: **Verbindung prüfen**, **Abgleich ausschalten** und **Verbindung
   trennen**. Beim Trennen bleiben bereits übernommene Daten in der Dokumentation stehen.

Mit dem Schalter **Demo-Modus** entsteht beim Verbinden ohne Microsoft ein Demo-Tenant mit
erfundenen Beispieldaten, gekennzeichnet mit „Demo“. Das eignet sich für Vorführungen.

# System

Nur für Administratoren und nur, wenn der Server das Rotationsprotokoll bereitstellt. Die Tabelle
**Schlüsselrotation** zeigt je Geheimnis des Servers den Zweck, wann es zuletzt gewechselt wurde,
das Alter und das empfohlene Intervall. Werte sind hier nie zu sehen.

- **! fällig**: älter als das empfohlene Intervall. Steht zusätzlich in der Aufmerksamkeit.
- **✓ aktuell**: innerhalb des Intervalls. „(erfasst)“ heißt: Das Datum ist der Tag, an dem der
  Schlüssel zum ersten Mal erfasst wurde, nicht ein echter Wechsel.
- **– nur bei Verdacht**: kein turnusmäßiger Wechsel (Schlüssel mit Datenbezug).
- **– nicht protokolliert**: noch kein Eintrag.

Die Auswahl über der Tabelle zeigt nur Fällige oder nur nicht Protokollierte. Gewechselt wird auf
dem Server ([Betrieb](kapitel:betrieb)); die Skripte tragen jeden Wechsel selbst ein.

# Protokoll

Der Reiter hat zwei Ansichten, umgeschaltet oben links:

**Einstellungen** zeigt jede Änderung an Einstellungen, Konnektor, Benutzern und Rollen mit
Zeitpunkt und Person.

**Karte „Ereignisse“** (oben in der Ansicht Einstellungen): Die Werkzeuge melden, was passiert (Gerät
offline, Backup fehlgeschlagen, Wissenseintrag angelegt …), an den Kundenstamm — daraus entstehen
die Zeitleiste in der Kundenakte und die Webhooks des Service Desks. Die Tabelle zeigt je Werkzeug,
wie viele Ereignisse noch unterwegs sind und wie viele **nicht zugestellt** wurden (nach acht
Versuchen aufgegeben oder abgewiesen), dazu den letzten Fehler und den Stand. Darunter die
Zustellung vom Kundenstamm an seine Abonnenten und, aufklappbar, die abgewiesenen Ereignisse der
letzten 24 Stunden mit Grund. **Erneut zustellen** erscheint nur, wenn es nicht zugestellte gibt;
bei Passwörtern und Kundenportal wird die Wiederholung vorgemerkt und greift bei der nächsten
Meldung (spätestens nach fünf Minuten). Liegen nicht zugestellte Ereignisse, steht für Admins
außerdem „Ereignisse nicht zugestellt: n“ in **Heute**.

**Alle Apps** ist das zentrale Protokoll: eine Kopie der Protokolle aus Dokumentation, Kunden,
Service Desk, Runbooks, Wissen, Kundenportal, Netzwerkanalyse, Monitoring, Notfallhandbuch und den
Einstellungen selbst.
Die Einstellungen holen jede Minute nach, was neu ist. Führend bleiben die Protokolle der Apps —
hier geht es ums Suchen über alle Apps hinweg und um den Nachweis, dass nichts nachträglich
geändert wurde.

- **Filtern**: App, Kunde, Akteur (Benutzername oder E-Mail), Aktion (der Anfang genügt, „secret“
  findet zum Beispiel auch „secret-revealed“), Zeitraum und Volltextsuche. **Filtern** wendet an,
  **Zurücksetzen** leert alles.
- **Details** klappt bei jeder Zeile auf, was die App zu dem Ereignis mitgeschickt hat. Werte von
  Passwörtern, Schlüsseln und Tokens kommen nie mit, IP-Adressen nur gekürzt (letzte Stelle 0).
  Steht „(nicht zugeordnet)“ hinter dem Akteur, kennt die Benutzerliste diese Adresse nicht.
- **CSV exportieren** lädt die gefilterten Einträge herunter (höchstens 50 000 Zeilen). Jede Zeile
  trägt ihren Fingerabdruck; am Ende stehen das Kettenende und der letzte Tagesanker.
- **Kette prüfen** rechnet alle Fingerabdrücke nach und ändert dabei nichts. Ergebnis:
  „✓ Kette unverändert“ oder „! Kette verändert ab Zeile …“ — dann bitte die Betriebsanleitung
  `docs/betrieb/protokoll.md` hinzuziehen.
- **Jetzt abholen** holt sofort nach, statt auf die nächste Minute zu warten.
- **Stand je App** zeigt, ob jede App angebunden ist und wann zuletzt abgeholt wurde. „Abgelehnt“
  zählt Zeilen, die die Prüfung beim Übernehmen nicht bestanden haben.

Das zentrale Protokoll sehen nur Administratoren. Aufbewahrt wird es 730 Tage; ältere Einträge
werden einmal täglich gelöscht, sobald ein Tagesanker sie abdeckt — die Kette bleibt danach
prüfbar. Wird ein Kunde endgültig gelöscht, sind seine Einträge danach **geschwärzt** („– geschwärzt“
statt der Details; Zeitpunkt, App und Aktion bleiben stehen). Welche Fristen sonst gelten, steht in
der Betriebsanleitung `docs/betrieb/aufbewahrung.md`.
