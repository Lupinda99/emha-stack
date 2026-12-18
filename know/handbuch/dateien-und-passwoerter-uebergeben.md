---
titel: Dateien und Passwörter übergeben
teil: ablaeufe
reihenfolge: 9
kurz: Passwörter per Einmal-Link, Dateien per Freigabe oder Datei-Anfrage, und was nie per Mail rausgeht.
---

> [!gefahr] Passwörter und Zugangsdaten gehen **nie** im Klartext per Mail, Teams oder SMS raus.
> Auch nicht „nur kurz“. Dafür gibt es Einmal-Links.

# Passwort übergeben: Einmal-Link

In [Passwörter](app:pass) unter **Einmal-Link**:

1. Geheimnis eintragen (Passwort, WLAN-Schlüssel, Wiederherstellungscode …).
2. Gültigkeit (1 Stunde, 1 Tag, 7 Tage) und Anzahl der Abrufe (meist 1) wählen, optional eine
   Passphrase.
3. Link kopieren und dem Kunden schicken. Die Passphrase, falls gesetzt, auf einem anderen Weg
   (Telefon).

Das Geheimnis wird im Browser verschlüsselt. Der Schlüssel steckt nur im Link, unser Server kennt
den Inhalt nie. Link-Vorschauen in Teams oder Outlook verbrauchen keinen Abruf, erst der Knopf
„Anzeigen“. Nach dem letzten Abruf oder dem Ablauf ist das Geheimnis gelöscht. „Meine Links“ zeigt,
ob er schon abgerufen wurde, und kann ihn vorher widerrufen. Wann er abgerufen oder widerrufen
wurde, bleibt noch 30 Tage als Nachweis sichtbar; ein schon abgerufener Link lässt sich nicht mehr
widerrufen.

**Aus einem Zugang der Dokumentation heraus:** In der [Dokumentation](app:doku) unter Kunde › IT-Doku ›
Zugänge im Zeilenmenü (⋯ oder Rechtsklick) **Per Einmal-Link teilen** wählen. Der Eintrag steht nur bei
Zugängen mit hinterlegtem Passwort und nur, wenn du Passwörter aufdecken darfst. Passwörter öffnet sich in
einem neuen Fenster im Reiter Einmal-Link: das Passwort steht verdeckt im Feld (das Auge deckt es auf), die
Bezeichnung ist der Name des Zugangs, darüber der Hinweis „Übernommen aus Dokumentation“. Gültigkeit und
Abrufzahl prüfen, dann **Link erzeugen**; **Verwerfen** löscht den übernommenen Wert aus der Seite.
Das Passwort wird erst geladen, wenn sich Passwörter gemeldet hat, und geht nie über die Adresse. Im
Änderungsverlauf des Zugangs steht der Abruf wie ein Kopieren, mit dem Zusatz „für einen Einmal-Link an
Passwörter übergeben“. Blockiert der Browser das neue Fenster, Pop-ups für die Dokumentation erlauben und
den Eintrag noch einmal wählen. Fehlt dir in Passwörter das Recht, Einmal-Links anzulegen, oder meldet sich
Passwörter nicht innerhalb einer Minute, sagt die Dokumentation es – abgerufen wurde dann nichts. Das passiert auch, wenn du dich im neuen Fenster erst neu anmelden musstest: dann den Eintrag noch einmal wählen. Aus der
Ticketakte gibt es diesen Weg nicht; dort den Zugang in der Dokumentation öffnen.

Außerdem in Passwörter:

- **Erzeugen**: Zufallspasswort, Passphrase oder aussprechbar, auch mehrere auf einmal. Das Ergebnis hat einen eigenen Kopf:
  links „Ergebnis“ mit der Stärke daneben, rechts **Kopieren** als Hauptknopf (bei mehreren „Alle kopieren“), dazu als
  Symbolknöpfe „Neu erzeugen“ (Leertaste) und „Als QR-Code anzeigen“.
- **Übergabe-Zettel**: Druckansicht mit Zugangsdaten für den Kunden, ohne dass etwas gespeichert
  wird.
- **Prüfen**: wie stark ein Passwort ist und ob es in bekannten Datenlecks vorkommt. Das Passwort
  verlässt dabei den Browser nicht.

# Dateien senden: Freigabe

In [Dateiversand](app:share) im Reiter **Dateien senden** (die Ablage steht oben, darunter die Angaben):

1. Dateien in die Ablage ziehen oder über „zum Hochladen auswählen“ wählen, auch sehr große. Die Dateien liegen zunächst nur
   in der Ablage; hochgeladen wird erst mit dem Knopf in Schritt 4. Bricht der Upload ab, geht er weiter.
2. Titel, optional Nachricht an den Empfänger, Ablauf (1 Stunde bis 30 Tage) und Download-Obergrenze.
3. Unter **„Passwort, Zuordnung und Benachrichtigung“** (aufklappbar; offen, wenn Kunde oder Ticket schon vorbelegt sind):
   optional Passwort, **Kunde** und **Ticket** zuordnen – die Freigabe erscheint dann im Cockpit des Kunden und in der
   Ticketakte – und eine Mail, wenn heruntergeladen wird.
4. **Freigabe erstellen** legt die Freigabe an und lädt die Dateien hoch (ein Knopf). Darunter erscheint das Ergebnis:
   **Link kopieren** (Hauptknopf im Kopf), der Link im Feld und der Stand je Datei; bei Fehlern „Fehlgeschlagene erneut
   hochladen“.
5. Optional **„Im Kundenportal anzeigen für den gewählten Kunden“** (ebenfalls unter Schritt 3): Die Ansprechpartner des
   Kunden finden die Freigabe dann zusätzlich im Kundenportal unter **Dateien** und laden sie dort
   ohne Link und ohne Passwort herunter. Geht nur mit einem Kunden aus der Vorschlagsliste. In der
   aufgeklappten Freigabe schaltest du das später mit **„Im Kundenportal anzeigen“ / „Aus dem
   Kundenportal nehmen“** um; wechselst du den Kunden, ist sie aus dem Portal heraus.

Aus einem Ticket geht es direkt: Karte „Hilfen“ → **„Datei sicher teilen“**.

In der Liste der Freigaben stehen je Freigabe nur die häufigen Handgriffe offen: **+24 Std.**, **Deaktivieren** bzw.
**Aktivieren** und im Papierkorb **Wiederherstellen**. Alles Seltene liegt im Menü **Mehr**: Im Kundenportal anzeigen bzw.
Aus dem Kundenportal nehmen, **Logo…** und – als letzter, roter Eintrag – **In Papierkorb** (im Papierkorb stattdessen
**Endgültig löschen**).

# Dateien empfangen: Datei-Anfrage

Reiter **Datei-Anfrage erstellen**: Titel der Anfrage und ein Hinweistext für den Kunden („Bitte die Rechnungen als PDF
hochladen“), Ablauf, höchstens so viele Dateien, optional Passwort (unter „Passwort, Zuordnung und Benachrichtigung“).
**Anfrage erstellen** legt sie an und zeigt den Link zum Kopieren. Der Kunde lädt über den Link hoch. Was ankommt, steht
in **Heute** auf der Übersicht und im **Posteingang** der Glocke; mit „Bei Upload benachrichtigen“
kommt zusätzlich eine Mail. Ungesehene Eingänge gelten nach 4 Stunden als fällig.
Eingegangene Dateien lädst du in der aufgeklappten Anfrage über den Pfeil neben der Datei herunter;
danach gilt sie als gesehen. Eine gesperrte oder abgelaufene Anfrage nimmt auch angefangene Uploads
nicht mehr an.

Schickt ein Kunde über **„Datei an uns senden“** im Kundenportal etwas, landet es in der Freigabe
**„Kundenportal-Eingang \<Kunde\>“** (Kennzeichen „Eingang Kundenportal“, ohne öffentlichen Link),
mit dem Namen des Ansprechpartners als Absender und einem Hinweis im Posteingang an alle mit
Zugang zum Dateiversand. Es gelten dieselben Sperren wie bei jeder Datei-Anfrage (keine Programme
oder Skripte, auch nicht im ZIP), je Datei höchstens 50 MB. Nach 30 Tagen ohne neue Datei läuft der
Eingang ab und wird 30 Tage später entfernt; **Deaktivieren** hält neue Eingänge an.

Unter **Protokoll** in jeder Freigabe steht, wann was heruntergeladen oder hochgeladen wurde und
wann jemand ein falsches Passwort eingegeben hat — mit gekürzter IP-Adresse und Browser. Das ist
der Nachweis, wenn ein Kunde fragt, ob die Datei angekommen ist. Freigaben findest
du auch über die Suche (Strg+K) nach Titel, Dateiname, Kunde oder Ticketnummer.

# Was der Kunde sieht

Der Kunde braucht kein Konto. Er sieht eine Seite mit unserem Namen und Logo, eine Vorschau für
Bilder und PDFs, Einzeldownload oder alles als ZIP. Hat die Freigabe ein Download-Limit, zählt
auch die Vorschau als Abruf und steht im Protokoll als „Vorschau angesehen“. Was er dazu wissen muss, steht in
[Sichere Übergabe](kapitel:kunden-sicher-uebergeben).

> [!warnung] Dateien im Dateiversand werden derzeit nicht auf Viren geprüft. Dateien vom Kunden
> nicht blind öffnen, erst prüfen.
