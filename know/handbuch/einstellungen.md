---
titel: Einstellungen
teil: verwaltung
reihenfolge: 2
zielgruppe: admin
kurz: Firmendaten und Logo, der E-Mail-Konnektor für Versand und Eingang, Benachrichtigungs-Vorgaben, Chat (Teams, Slack, Mattermost), Zugänge, das Verzeichnis aller App-Einstellungen, Microsoft 365 und die Technik (Schlüsselrotation, Protokoll, Ereigniszustellung).
---

Die [Einstellungen](app:settings) sind die eine Stelle für alles, was einmal eingerichtet wird und
dann für alle Apps gilt. Links steht eine **Seitennavigation mit Gruppen**; auf dem Handy ist daraus
eine Auswahlliste „Bereich“ geworden. Jeder Bereich hat eine eigene Überschrift mit einem
Einleitungssatz.

| Gruppe | Bereiche |
|---|---|
| Firma | Unternehmen · Abrechnung |
| Kommunikation | E-Mail · Kanäle · Benachrichtigungen |
| Zugänge | Benutzer · Rollen · Meine Rechte |
| Integrationen | Microsoft 365 |
| Apps | Kundenstamm · Alle Apps |
| System | Schlüsselrotation · Protokoll · Ereigniszustellung |

Alle Bereiche außer **Meine Rechte** sehen nur Administratoren. Persönliches (Name, Passwort,
Abwesenheit, eigene Benachrichtigungen) steht nicht hier, sondern im [Profil](app:profile). Die alten
Adressen `#/rollen` und `#/werkzeuge` führen automatisch zu **Rollen** und **Alle Apps**.

**Speichern**: Formulare (Unternehmen, E-Mail, Kundenstamm) speichern über eine schwebende Leiste
unten: „Ungespeicherte Änderungen · Verwerfen · Speichern“. Schalter in Listen (zum Beispiel die
Vorgaben für Benachrichtigungen, Tags) wirken sofort und melden das mit einem Hinweis. Wechselst du
den Bereich mit ungespeicherten Änderungen, fragt die Seite nach.

**Suche**: Mit Strg+K findest du jede Einstellung in jeder App, auch über Stichworte: „smtp“ führt zu
E-Mail, „rolle“ zu Rollen, „signatur“ zu Unternehmen, „sla“ zu den Service-Desk-Einstellungen.

# Unternehmen

Firmenname, Anschrift, Kontaktdaten, Geschäftszeiten mit Feiertagen und die Signatur. Das ist die
**eine Quelle** für den ganzen Stack: Der Service Desk rechnet seine SLA-Uhr mit diesen
Geschäftszeiten, die Ortung nimmt die Anschrift als Büro, jede Antwortmail trägt diese Signatur, und
das RMM warnt bei Massen-Neustarts in der Geschäftszeit. Die Apps zeigen die Werte nur an und
verlinken hierher („aus Unternehmen übernommen · ändern ↗“).

- **Geschäftszeiten**: je Wochentag „von–bis“, auf Wunsch ein **zweiter Block** (etwa nach der
  Mittagspause), oder „geschlossen“. Zeitzone Europe/Berlin.
- **Bundesland** für die gesetzlichen Feiertage (Ostern, Pfingsten, Fronleichnam … werden berechnet;
  „Gesetzliche Feiertage ansehen“ zeigt die Liste) und **eigene freie Tage** (24.12., Betriebsurlaub
  als Zeitraum).
- **E-Mail-Signatur** mit Platzhaltern `{{techniker.name}}`, `{{techniker.email}}`,
  `{{techniker.telefon}}`, `{{techniker.mobil}}`: der Service Desk füllt sie mit der antwortenden
  Person. Ein Postfach im Service Desk kann eine eigene Signatur haben, die dann für dieses Postfach gilt.

- **Logo des IT-Betriebs** (PNG oder JPEG, bis 1 MB): steht links oben in allen PDFs und
  Druckansichten. Rechts steht das Logo des jeweiligen Kunden aus der Kundenakte.
- **Datenschutzerklärung (URL)** und **Impressum (URL)**: beide erscheinen als Link im Fuß des
  Kundenportals, zusammen mit Firmenname und Telefon. Ohne Eintrag bleibt der jeweilige Link weg.
  Nur Adressen mit http/https; ohne Angabe wird `https://` ergänzt.

# E-Mail-Konnektor

Ein Konnektor für den ganzen Stack: Service Desk, Monitoring, Dateiversand, Kundenportal,
Einladungen und Benachrichtigungen verschicken darüber. Zwei Arten:

| Art | Was du brauchst |
|---|---|
| SMTP/IMAP (eigener Mailserver) | Server, Port, Verschlüsselung (SSL/TLS 465 oder STARTTLS 587), Benutzer, Passwort, Absender. Für den Eingang zusätzlich IMAP (SSL/TLS 993 oder STARTTLS 143) und Ordner. |
| Microsoft 365 | Eine App-Registrierung mit der Berechtigung `Mail.Send`, für den Eingang zusätzlich `Mail.ReadWrite`: Verzeichnis-ID, Anwendungs-ID, geheimer Clientschlüssel, Postfach. |

Danach **„Verbindung testen“** und **„Testmail an mich“**. Meldet der Server einen Fehler, steht zuerst ein
deutscher Satz (zum Beispiel „Der Empfänger wurde abgelehnt“); die Originalmeldung klappt darunter auf.

- Passwörter und Clientschlüssel werden verschlüsselt gespeichert und nie wieder angezeigt. Unter
  **System → Schlüsselrotation → „Verschlüsselung der Geheimnisse“** siehst du, ob alles in Ordnung ist: Bei Entwarnung
  steht dort leise **„✓ verschlüsselt mit Schlüssel …“** (dahinter der Name des aktiven Schlüssels), sonst ein Hinweis mit
  Ausrufezeichen („! Werte unlesbar“, „! Umschlüsselung ausstehend“, „! Problem“) und der Bereich ist aufgeklappt. Nach einem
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

Im [Profil](app:profile) unter **Benachrichtigungen** legt jede Person selbst fest, bei welchen Ereignissen sie eine Nachricht
bekommt, zum Beispiel „Ticket mir zugewiesen“, „Kunde hat geantwortet“, „SLA droht zu reißen“,
„Monitor ausgefallen“, „Wöchentliche Fristen-Übersicht“ oder „Aktivität an meiner Freigabe“. Je
Ereignis gibt es zwei Schalter:

- **Per E-Mail**: eine Mail über den Konnektor.
- **In der App**: ein Eintrag im Posteingang der Glocke oben rechts in jeder App (siehe
  „Anmelden und bedienen“).

Beide Schalter sind unabhängig. „Zurück zur Vorgabe“ gilt je Schalter. Administratoren setzen
die Vorgaben für alle unter **Kommunikation → Benachrichtigungen**, ebenfalls je Kanal; jede Änderung
wirkt sofort. Ohne eingerichteten Konnektor gibt es keine Mails, der Posteingang und die Glocke im Service
Desk funktionieren trotzdem.

Ein dritter Weg sind die **Kanäle** (nächster Abschnitt). Sie gelten für einen Kanal in Teams,
Slack, Discord, ntfy oder einen E-Mail-Verteiler, nicht für eine Person, und hängen deshalb nicht an
diesen Schaltern.

# Kanäle

Die Benachrichtigungskanäle des ganzen Stacks: **Microsoft Teams**, **Slack**, **Mattermost**,
**Discord**, **ntfy** (Push aufs Handy), feste **E-Mail**-Empfänger (bis 10, über den zentralen
Konnektor) oder ein eigener Empfänger (**Generisch**, JSON). Der Bereich **Kanäle** (Kommunikation,
früher „Chat-Kanäle“, gleiche Adresse) ist nur für Administratoren.

Die **Alarmregeln im Monitoring** wählen ihre Ziele nur noch hier; früher dort angelegte Kanäle
wurden einmalig hierher übernommen („übernommen aus Monitoring“). Ein Kanal **ohne Ereignis** ist
reines Ziel für solche Regeln. Die RMM-Benachrichtigungen haben ihre Ziele noch je Regel; sie
verweisen hierher.

**Kanal anlegen** (oben rechts):

1. **Name** und **Art** wählen.
2. Die **Webhook-Adresse** des Kanals eintragen. Bei Teams ist das die Adresse eines Workflows
   („Beim Empfang einer Webhook-Anfrage einen Beitrag im Kanal posten“), bei Slack die einer App
   mit „Incoming Webhooks“, bei Mattermost die eines eingehenden Webhooks unter Integrationen.
   Unter dem Feld steht je Art eine kurze Anleitung. Das Feld ist maskiert (Auge zum Aufdecken,
   Kopieren-Knopf); aufgedeckt wird es nach 30 Sekunden und beim Wechsel in einen anderen Tab
   wieder verdeckt.
3. **Ereignisse** ankreuzen, gruppiert nach App. Vorausgewählt sind „Monitor ausgefallen“, „SLA
   gerissen“ und „RMM-Alarm“. Neben **Alle wählen** und **Keine** öffnet das **⋯**-Menü zwei seltenere
   Wege: **Vorgabe wählen** setzt die gemerkte Vorgabe, und mit **Auswahl als Vorgabe für neue Kanäle
   merken** änderst du, was bei einem neuen Kanal vorausgewählt ist.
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
die Meldung „Chat-Kanal nach Fehlern abgeschaltet“ per E-Mail und in der Glocke, und oben im Bereich
steht der Grund. Nach der Behebung (neue Adresse eintragen, Webhook im Chat neu anlegen) mit
**Testnachricht** prüfen und **Erneut aktivieren**.

**Sicherheit**: Die Adresse wird verschlüsselt gespeichert und nie wieder angezeigt; im Protokoll
steht nur der Host. Es gehen nur https-Adressen. Interne und private Adressen, Weiterleitungen und
Antworten über 64 KB werden abgelehnt, eine Zustellung bricht nach 5 Sekunden ab.

**Generisch**: der Empfänger bekommt einen POST mit einem JSON-Objekt aus `event` (zum Beispiel
`tickets.sla_breached`), `title`, `text`, `url`, `customer` (Kennung und Name oder leer), `severity`
(`info`, `warning`, `critical`) und `at` (Zeitpunkt, ISO 8601).

# Apps

**Kundenstamm**: Nummernkreis, Papierkorb-Frist (7 bis 365 Tage, Vorgabe 30), Tag-Vorschläge und
Zusatzfelder für den Kundenstamm. Bei Tags und Zusatzfeldern stehen **Bearbeiten** und **Löschen**
(rot) im **⋯** der Zeile. In [Kunden](app:customers) führt **Mehr › Verwaltung › Einstellungen**
(nur für Administratoren) direkt hierher.

**Alle Apps** ist das Verzeichnis der Einstellungen jeder App: eine aufklappbare Zeile je App mit der
Zahl ihrer Einstellungen, nichts ist vorgeöffnet. Aufgeklappt steht eine Tabelle mit allen
Einstellungsseiten und dem, was man dort einstellt: Service Desk (SLA, E-Mail-Eingang, Telefonie, API,
Automationen, Kategorien, Artikel, Zeitarten, Textvorlagen …), Dokumentation (RMM: Richtlinien, Checks, Skripte,
Agent-Versionen, Gerätegruppen, Funktionsschalter …; Asset-Typen), Monitoring (Alarmkanäle und -regeln,
Wartungsfenster), Kampagnen und Wissen (Prüfintervalle). Apps ohne eigene Einstellungen stehen unten in einer
eigenen aufklappbaren Zeile. Das Verzeichnis entsteht aus derselben Liste wie die Suche (Strg+K), es ist also nie veraltet.

# Service Desk: Schlüssel und Verbindungen für die Administration

Einige Funktionen des Service Desk brauchen einen Wert, den nur die Administration auf dem Server
einrichtet (Datei `.env` des Service Desk, danach den Dienst neu starten). Die Oberfläche nennt
diese Werte bewusst nicht, sie verweist hierher:

| Wofür | Wert |
|---|---|
| Eigenes Eingangs-Konto (IMAP), das den zentralen Konnektor ersetzt | `TICKETS_IMAP_HOST`, `TICKETS_IMAP_USER`, `TICKETS_IMAP_PASS`, optional `TICKETS_IMAP_PORT`, `TICKETS_IMAP_SECURE`, `TICKETS_IMAP_FOLDER` |
| Eigener Versand (SMTP) | `TICKETS_SMTP_HOST`, `TICKETS_SMTP_PORT`, `TICKETS_SMTP_FROM` |
| Passwörter der Postfächer speichern | `TICKETS_MAILBOX_KEY` |
| Alarme aus Monitoring, RMM und Watchlist als Tickets, RMM-Regeln | Dienst-Schlüssel `SERVICE_KEY_TICKETS` und `SERVICE_PUBKEYS` (richtet die Installation ein) |
| Webhooks anlegen und zustellen | `TICKETS_WEBHOOK_KEY` |
| KI-Einordnung neuer Tickets | `ANTHROPIC_API_KEY` |

# Microsoft 365 (Integrationen)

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

Nur für Administratoren. **Schlüsselrotation** gibt es nur, wenn der Server das Rotationsprotokoll
bereitstellt; oben steht die **Verschlüsselung der Geheimnisse** (früher unter E-Mail). Die Tabelle
**Schlüsselrotation** zeigt je Geheimnis des Servers den Zweck, wann es zuletzt gewechselt wurde,
das Alter und das empfohlene Intervall. Werte sind hier nie zu sehen.

- **! fällig**: älter als das empfohlene Intervall. Steht zusätzlich in der Aufmerksamkeit.
- **✓ aktuell**: innerhalb des Intervalls. „(erfasst)“ heißt: Das Datum ist der Tag, an dem der
  Schlüssel zum ersten Mal erfasst wurde, nicht ein echter Wechsel.
- **– nur bei Verdacht**: kein turnusmäßiger Wechsel (Schlüssel mit Datenbezug).
- **– nicht protokolliert**: noch kein Eintrag.

Die Auswahl über der Tabelle steht auf **Fällig oder nicht protokolliert (n)**, damit nicht
rund 90 Zeilen vor dem Wichtigen stehen; sie nennt hinter jedem Eintrag die Zahl der Zeilen, „Alle“ zeigt jeden Schlüssel. Gewechselt wird auf
dem Server ([Betrieb](kapitel:betrieb)); die Skripte tragen jeden Wechsel selbst ein.

# Protokoll und Ereigniszustellung

**Protokoll** hat zwei Ansichten, umgeschaltet oben links:

**Einstellungen** zeigt jede Änderung an Einstellungen, Konnektor, Benutzern und Rollen mit
Zeitpunkt und Person. Die Prüfläufe der Hash-Kette („Zentrales Protokoll: Kette geprüft“) sind
ausgeblendet, damit sie die echten Änderungen nicht verdrängen; ein Schalter zeigt sie wieder.

**Ereigniszustellung** (eigener Bereich unter System): Die Apps melden, was passiert (Gerät
offline, Backup fehlgeschlagen, Wissenseintrag angelegt …), an den Kundenstamm — daraus entstehen
die Zeitleiste in der Kundenakte und die Webhooks des Service Desks. Die Tabelle zeigt je App,
wie viele Ereignisse noch unterwegs sind und wie viele **nicht zugestellt** wurden (nach acht
Versuchen aufgegeben oder abgewiesen), dazu den letzten Fehler und den Stand. Darunter die
Zustellung vom Kundenstamm an seine Abonnenten und, aufklappbar, die abgewiesenen Ereignisse der
letzten 24 Stunden mit Grund (App und Ereignis stehen mit ihrem Namen da, etwa „Gerät offline“; der technische Code folgt nur als Zusatz in Klammern). **Erneut zustellen** erscheint nur, wenn es nicht zugestellte gibt;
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
- Aktionen und Objekte stehen im Klartext („RMM-Befehl angelegt“), gelöschte Kunden als „gelöschter Kunde“ statt als Kennung; der
  Rohschlüssel steht im Tooltip der Aktion.
- **Details** klappt bei jeder Zeile auf, was die App zu dem Ereignis mitgeschickt hat. Werte von
  Passwörtern, Schlüsseln und Tokens kommen nie mit, IP-Adressen nur gekürzt (letzte Stelle 0).
  Steht „(nicht zugeordnet)“ hinter dem Akteur, kennt die Benutzerliste diese Adresse nicht.
- **CSV exportieren** lädt die gefilterten Einträge herunter (höchstens 50 000 Zeilen). Jede Zeile
  trägt ihren Fingerabdruck; am Ende stehen das Kettenende und der letzte Tagesanker.
- **Kette prüfen** rechnet alle Fingerabdrücke nach und ändert dabei nichts. Ergebnis:
  „✓ Kette unverändert“ oder „! Kette verändert ab Zeile …“ — dann bitte die Betriebsanleitung
  `docs/betrieb/protokoll.md` hinzuziehen.
- **Jetzt abholen** (im **⋯**-Menü neben **Kette prüfen**) holt sofort nach, statt auf die nächste Minute zu warten.
- **Stand je App** (eingeklappt) zeigt, ob jede App angebunden ist und wann zuletzt abgeholt wurde. „Abgelehnt“
  zählt Zeilen, die die Prüfung beim Übernehmen nicht bestanden haben.

Das zentrale Protokoll sehen nur Administratoren. Aufbewahrt wird es 730 Tage; ältere Einträge
werden einmal täglich gelöscht, sobald ein Tagesanker sie abdeckt — die Kette bleibt danach
prüfbar. Wird ein Kunde endgültig gelöscht, sind seine Einträge danach **geschwärzt** („– geschwärzt“
statt der Details; Zeitpunkt, App und Aktion bleiben stehen). Welche Fristen sonst gelten, steht in
der Betriebsanleitung `docs/betrieb/aufbewahrung.md`.
