---
titel: Einstellungen
teil: verwaltung
reihenfolge: 2
zielgruppe: admin
kurz: Firmendaten und Logo, der E-Mail-Konnektor für Versand und Eingang, Benachrichtigungen, die Einstellungen der einzelnen Apps und die Anbindung an Microsoft 365.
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

# Werkzeuge

- **Kunden**: Nummernkreis, Papierkorb-Frist (7 bis 365 Tage, Vorgabe 30), Tag-Vorschläge und
  Zusatzfelder für den Kundenstamm.
- Für die übrigen Apps ein Sprung in deren eigene Einstellungen, etwa Kategorien, Vorlagen und
  SLA-Standard im Service Desk oder Prüfintervalle in der Wissensdatenbank.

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

# Protokoll

Der Reiter hat zwei Ansichten, umgeschaltet oben links:

**Einstellungen** zeigt jede Änderung an Einstellungen, Konnektor, Benutzern und Rollen mit
Zeitpunkt und Person.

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
werden gezählt, aber derzeit nicht gelöscht.
