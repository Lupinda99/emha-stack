---
titel: Die kleinen Werkzeuge
teil: apps
reihenfolge: 2
kurz: Netzwerkanalyse, Umwandeln, Ansagen, Etiketten, Kampagnen, Websites und Mein Profil in Kürze.
---

Diese Apps brauchst du nicht jeden Tag, aber wenn, sparen sie viel Zeit. Keine davon braucht
einen fremden Dienst. Ausnahme ist Ansagen, wenn eine der Online-Stimmen gewählt wird.

**Kunde in der Kopfleiste:** Werkzeuge mit einem Feld „Kunde“ (Netzwerkanalyse, Ansagen, Etiketten, Kampagnen, Dateiversand) zeigen
den Kundenchip der Kopfleiste und folgen ihm sofort: Wählst du dort einen anderen Kunden, ändert sich das Feld, ohne dass du die Seite
neu laden musst. Einen Namen, den du selbst eingetragen hast, lässt das Leeren des Chips stehen. Werkzeuge ohne Kundenfeld
(Umwandeln, Passwörter, Websites) zeigen keinen Chip.

# Netzwerkanalyse

[Netzwerkanalyse](app:lookup) prüft eine Domain oder einen Host **einmalig** aus dem Browser:

- **Gesamt-Check** einer Domain: DNS, Mail-Sicherheit, Zertifikat, Webserver in einem Durchgang,
  als PDF-Bericht für den Kunden.
- **E-Mail-Sicherheit**: SPF, DKIM, DMARC, MTA-STS, TLS-RPT, BIMI, MX mit STARTTLS.
- **TLS**: Zertifikatskette, Protokolle, Note A bis F. **HTTP-Sicherheitsheader** mit Bewertung.
- **DNS-Propagation** über mehrere Resolver, **Blacklist**, **Ports**, **Ping und Traceroute**.
- **Batch** für eine ganze Domainliste mit CSV-Export, **Verlauf** mit Vergleich früherer Läufe.

**Für welchen Kunden?** Über den Prüfformularen steht das Feld **Kunde**. Wählst du dort einen
Kunden aus dem Kundenstamm, landet jede Prüfung mit diesem Kunden im Verlauf und erscheint in der
**Kundenakte** (Kachel „Netzwerkanalyse“: Watchlist, Prüfungen der letzten 30 Tage, letzte
Prüfung). Kommst du aus der Kundenakte oder mit gewähltem Kunden in der Kopfleiste, ist das Feld
schon ausgefüllt. Verlauf und Watchlist lassen sich nach Kunde filtern. Der Verlauf hält Prüfungen
**180 Tage**, blättert seitenweise und filtert zusätzlich nach Art, Host und wer geprüft hat.

Soll etwas dauerhaft beobachtet werden, gehört es ins [Monitoring](kapitel:ueberwachen-und-alarmieren).
Unter jedem passenden Ergebnis (SSL, Whois, Blacklist, E-Mail-Sicherheit, DNS, Gesamt-Check) steht
dafür **In status überwachen**, nach einer Stapelprüfung **Alle nach status übernehmen**. Die
Watchlist bietet an, ihre Einträge nach status zu übernehmen (je Kunde oder alle, immer mit
Rückfrage). Übernommene Einträge prüft die Netzwerkanalyse nicht mehr selbst, Warnungen kommen dann
aus dem Monitoring. Wird der Monitor dort gelöscht, übernimmt die Netzwerkanalyse die Prüfung wieder
und zeigt „! Monitor in status gelöscht“ mit **Erneut nach status übernehmen**; ist er pausiert,
prüft sie solange mit. Beides steht auch unter „Heute“. Endgültig gelöschte Kunden verschwinden
samt Verlauf und Watchlist-Einträgen.

# Umwandeln

[Umwandeln](app:convert) wandelt Dateien auf unserem Server um, nichts geht an Online-Konverter:
Bilder (auch HEIC vom iPhone), Audio und Video, Office-Dokumente, PDFs (zusammenführen, aus
Bildern), Texterkennung aus Scans, Kontakte (auch für 3CX), Outlook-Nachrichten (.msg),
Zertifikatsformate, Zeichensätze. Die Suche auf der Startseite findet das passende Werkzeug.
Gespeichert wird nichts auf Dauer: bei Bild, Audio und Video bleibt die hochgeladene Datei nach dem
Download noch kurz gewählt (höchstens 30 Minuten), damit du ein zweites Format erzeugen oder einen
abgebrochenen Download wiederholen kannst.

Jedes Werkzeug trägt über der Überschrift den Rückweg „Umwandeln“ (Klick führt zur Startseite mit der Suche). Das Ergebnis
steht in einer eigenen Karte; „Herunterladen“ sitzt rechts in deren Kopf. Bei den Schnellwerkzeugen füllt das Feld
„Datum/Uhrzeit“ das Feld des Unix-Zeitstempels (und umgekehrt), jedes Ergebnis lässt sich mit einem Knopf kopieren.

# Ansagen

[Ansagen](app:speak) erzeugt Telefonansagen aus Text, als WAV passend für Telefonanlagen:

- Vorlagen (Begrüßung, außerhalb der Geschäftszeiten, Feiertag …) und Tipps für gut sprechbaren
  Text.
- Stimmen: lokal (nichts verlässt den Server) oder, falls eingerichtet, Online-Stimmen in höherer
  Qualität.
- Pausen und ein Aussprache-Wörterbuch für Firmennamen, Musik unterlegen, zweisprachige Ansagen.
- **Kunden-Bibliothek**: Ansagen je Kunde ablegen. Nach dem Erzeugen steht „Herunterladen“ als Hauptknopf im Kopf des
  Ergebnisses, „In Bibliothek speichern“ daneben. In der Bibliothek bleibt je Ansage „Herunterladen“ sichtbar;
  „Neue Version“, „Versionen“ und „Löschen“ (in den Papierkorb, 30 Tage wiederherstellbar) liegen im Menü „⋯“ der
  Ansage. Oben rechts in der Bibliothek führt „Mehr“ zum Papierkorb (Ansagen), zu „Alle als ZIP herunterladen“ (sobald ein
  Kunde gewählt ist) und zu „Im Kundenstamm öffnen“. Aussprache-Wörterbuch und Musikbett-Bibliothek erreichst du über „Mehr“
  oben rechts auf der Seite.

Die fertige Datei spielst du von Hand in die Telefonanlage ein.

# Etiketten

[Etiketten](app:labels) druckt QR- und Barcode-Etiketten: Asset, Kabel, Patchfeld, Seriennummer,
WLAN-Zugang, Visitenkarte, Text. Als Serie mit fortlaufenden Nummern, per CSV oder direkt aus der
Geräteseite der Dokumentation (Aktionen › Etikett drucken); die Geräte eines Kunden holst du auch in Etiketten selbst über
**Mehr › Aus Dokumentation übernehmen**. Ausgabe als PDF, PNG oder für Zebra-Drucker. Vorlagen speicherst du mit „Als Vorlage
speichern“. Eine Vorlage wird geladen, sobald du sie in der Auswahl wählst; steht im Formular schon etwas, fragt Etiketten vorher, ob die Eingaben ersetzt werden dürfen. Duplizieren, Exportieren, Importieren und Löschen liegen im Menü „⋯“ neben der Vorlagenauswahl. Eine
Kalibrierseite hilft beim Ausrichten.

**Kabel, Dosen und Patchfelder aus dem Schrank:** Aus der Schrankansicht der Dokumentation führt ein Verweis direkt hierher; Kunde, Art und Schrank
sind schon gewählt und die Liste ist übernommen. Von Hand geht es über **Mehr › Aus Dokumentation übernehmen**, wenn die Art
Kabel-Etikett, Netzwerkdose oder Patchfeld-Streifen ist: Schrank wählen, suchen, ankreuzen, übernehmen. Das Kabel-Etikett trägt die
Kabelnummer groß, „Stück je Kabel“ 2 druckt an jedes Ende eines (das zweite in Gegenrichtung), „Nur die Nummer drucken“ lässt den
Text weg. Beim Patchfeld-Streifen schreibst du die Aufdrucke je Port selbst oder übernimmst sie aus dem Schrank; passt der längste
Text nicht in den Portabstand, nennt Etiketten den nötigen Abstand. Kabel und Dosen gehen bis 1000 Zeilen auf einmal.

Der QR-Code eines Geräte-Etiketts trägt nur eine kurze, nichtssagende Adresse, keinen Namen und keine Passwörter. Wer ihn scannt, meldet sich wie immer an und sieht die **Scan-Seite** des Geräts:
Zustand, offene Alarme, Zahl der Zugänge und die letzten Aktivitäten, dazu **Ticket anlegen**,
**Fernzugriff** (nur mit Recht und wenn das Gerät online ist) und **Zur Geräteakte**. Etiketten mit der
früheren langen Adresse funktionieren weiter.

# Kampagnen

[Kampagnen](app:go) macht Kurzlinks und QR-Codes und zählt, wer sie aufruft (Gerät, Land,
UTM-Parameter), ohne fremde Tracking-Dienste. Kampagnen fassen Links zusammen, die Live-Ansicht
zeigt Aufrufe in Echtzeit. Links können ein Passwort, ein Ablaufdatum oder ein Klick-Limit haben.
Lange Listen lädst du mit „Weitere laden“ nach. Beim Löschen eines Links gehen seine Aufrufe mit.
Die Übersicht gilt für den gewählten Zeitraum: Kennzahlen, „Meistgeklickt“ (die Träger mit den meisten Klicks) und „Zuletzt“,
die neuesten Aufrufe – auch diese Liste zeigt nur Treffer aus dem gewählten Zeitraum und nennt „Keine Treffer im gewählten
Zeitraum“, wenn es dort keine gibt. Mit „Alles“ siehst du die letzten 15 ohne Zeitgrenze.
Wie lange IP-Adressen, genaue Standorte und die Auswertung je Mailing-Empfänger aufbewahrt werden
und den Datenschutztext legen Administratoren in den Einstellungen fest. Neue Installationen leeren
diese Rohdaten nach **90 Tagen**: IP, Koordinaten, Geräte-Merkmale und Seitenverlauf werden
geleert, Adressen ohne Parameter gespeichert, Mailing-Empfänger pseudonymisiert (Öffnungen und
Klicks bleiben je Mailing zählbar, aber nicht je E-Mail-Adresse). Steht die Aufbewahrung noch auf
„unbegrenzt“, zeigen die Einstellungen einen Hinweis mit „90 Tage übernehmen“. Optional lassen
sich Treffer nach 1 bis 3 Jahren ganz löschen; Treffer mit Conversion bleiben dabei anonymisiert
erhalten, damit Berichte alte Conversions weiter zählen.

**Berichte**: In einer Kampagne führt **Bericht** zur Auswertung aller ihrer Links, Pixel, Bilder,
Dateien und Websites, mit Kundenfilter in der Kampagnenliste gibt es den **Kundenbericht** über alle
Träger des Kunden. Wähle den Zeitraum, dann siehst du Klicks, Öffnungen, Aufrufe, Downloads,
Conversions, eindeutige Besucher, Geräte und Länder. **CSV herunterladen** liefert die Zahlen für
Excel, **Drucken / PDF** den Bericht mit unserem Logo und dem des Kunden.

**Link-Gesundheit**: Einmal am Tag wird das Ziel jedes aktiven Links angefragt. Am Link steht
danach „✓ erreichbar“, „~ eingeschränkt“ (das Ziel lässt die Prüfung nicht zu, etwa wegen
Bot-Schutz), „! kaputt“ mit Grund (Seite nicht gefunden, Serverfehler, Zertifikat,
nicht erreichbar) oder „– nicht prüfbar“ (Test-/Beispieldomain wie `beispiel.example` — wird
absichtlich nie angefragt und zählt nicht als Befund). Ist ein Ziel zweimal hintereinander kaputt,
erscheint ein Hinweis unter „Heute“. „Jetzt prüfen“ am Link wartet nicht auf den Tageslauf.

> [!hinweis] Der Reiter „Mailings“ legt nur Entwürfe an. Verschicken kann Kampagnen keine Mails.

# Websites

[Websites](app:sites) verwaltet die Websites, die wir für Kunden bauen und hosten: Adresse unter
unserer Domain oder auf der eigenen Domain des Kunden, optionaler Passwortschutz (etwa für eine
Vorschau), Veröffentlichen per ZIP mit Rückkehr zur vorigen Fassung, Kontaktformular. Eigene
Domain, Zugriffsschutz, Kontaktformular und Veröffentlichen stehen je Website im Seitenpanel: ein Klick auf die Zeile der
Website öffnet es, jeder Bereich hat dort seinen Reiter.

- **Löschen legt in den Papierkorb**: der Eintrag „In den Papierkorb legen“ steht im Menü „⋯“ der Zeile (als letzter, roter Eintrag, mit
  Rückfrage). Die Website ist sofort offline, lässt sich aber 30 Tage lang
  wiederherstellen (solange Adresse und Domain nicht neu vergeben sind). Danach ist sie endgültig weg.
- **Postfach**: jede Nachricht aus dem Kontaktformular liegt zusätzlich 90 Tage bei der Website
  (Zeile öffnen → Reiter Kontaktformular) — auch wenn der Mailversand gescheitert ist. „! nicht gemailt" in
  der Liste heißt: bitte selbst nachsehen und weitergeben.
- **Protokoll** unten auf der Seite: wer wann angelegt, veröffentlicht, gelöscht oder
  wiederhergestellt hat.

# Mein Profil

[Mein Profil](app:profile) ist dein Konto an einer Stelle. Erreichbar in jeder App über das
Kontomenü → „Profil bearbeiten“.

- **Kontakt**: Adresse, Telefon, Mobil. Zwei Schalter entscheiden, ob deine Nummern in der
  **Ticket-Signatur** erscheinen und ob Kolleg:innen dich in ein **Notfallhandbuch** übernehmen
  dürfen — beide sind aus, bis du sie einschaltest.
- **Benachrichtigungen**: je Ereignis per E-Mail und/oder in der Glocke (dieselbe Auswahl wie in
  dem [Profil](app:profile) unter „Benachrichtigungen“).
- **Sicherheit**: wann du dich zuletzt angemeldet hast; Passwort ändern, Zwei-Faktor/Passkeys und
  angemeldete Sitzungen verwalten.
- **Abwesenheit und Vertretung**: Zeitraum und Vertretung eintragen — der Service Desk zeigt es
  beim Zuweisen („abwesend bis …, Vertretung: …“, mit Knopf „Vertretung zuweisen“).
- **Visitenkarte** mit QR-Code zum Einscannen ins Handy.
