---
titel: Die kleinen Werkzeuge
teil: apps
reihenfolge: 2
kurz: Netzwerkanalyse, Umwandeln, Ansagen, Etiketten, Kampagnen, Websites und Mein Profil in Kürze.
---

Diese Apps brauchst du nicht jeden Tag, aber wenn, sparen sie viel Zeit. Keine davon braucht
einen fremden Dienst. Ausnahme ist Ansagen, wenn eine der Online-Stimmen gewählt wird.

# Netzwerkanalyse

[Netzwerkanalyse](app:lookup) prüft eine Domain oder einen Host **einmalig** aus dem Browser:

- **Gesamt-Check** einer Domain: DNS, Mail-Sicherheit, Zertifikat, Webserver in einem Durchgang,
  als PDF-Bericht für den Kunden.
- **E-Mail-Sicherheit**: SPF, DKIM, DMARC, MTA-STS, TLS-RPT, BIMI, MX mit STARTTLS.
- **TLS**: Zertifikatskette, Protokolle, Note A bis F. **HTTP-Sicherheitsheader** mit Bewertung.
- **DNS-Propagation** über mehrere Resolver, **Blacklist**, **Ports**, **Ping und Traceroute**.
- **Batch** für eine ganze Domainliste mit CSV-Export, **Verlauf** mit Vergleich früherer Läufe.

Soll etwas dauerhaft beobachtet werden, gehört es ins [Monitoring](kapitel:ueberwachen-und-alarmieren).

# Umwandeln

[Umwandeln](app:convert) wandelt Dateien auf unserem Server um, nichts geht an Online-Konverter:
Bilder (auch HEIC vom iPhone), Audio und Video, Office-Dokumente, PDFs (zusammenführen, aus
Bildern), Texterkennung aus Scans, Kontakte (auch für 3CX), Outlook-Nachrichten (.msg),
Zertifikatsformate, Zeichensätze. Die Suche auf der Startseite findet das passende Werkzeug.
Gespeichert wird nichts.

# Ansagen

[Ansagen](app:speak) erzeugt Telefonansagen aus Text, als WAV passend für Telefonanlagen:

- Vorlagen (Begrüßung, außerhalb der Geschäftszeiten, Feiertag …) und Tipps für gut sprechbaren
  Text.
- Stimmen: lokal (nichts verlässt den Server) oder, falls eingerichtet, Online-Stimmen in höherer
  Qualität.
- Pausen und ein Aussprache-Wörterbuch für Firmennamen, Musik unterlegen, zweisprachige Ansagen.
- **Kunden-Bibliothek**: Ansagen je Kunde ablegen und als ZIP herunterladen.

Die fertige Datei spielst du von Hand in die Telefonanlage ein.

# Etiketten

[Etiketten](app:labels) druckt QR- und Barcode-Etiketten: Asset, Kabel, Patchfeld, Seriennummer,
WLAN-Zugang, Visitenkarte, Text. Als Serie mit fortlaufenden Nummern, per CSV oder direkt aus der
Geräteakte der Dokumentation. Ausgabe als PDF, PNG oder für Zebra-Drucker. Vorlagen lassen sich
speichern, eine Kalibrierseite hilft beim Ausrichten.

# Kampagnen

[Kampagnen](app:go) macht Kurzlinks und QR-Codes und zählt, wer sie aufruft (Gerät, Land,
UTM-Parameter), ohne fremde Tracking-Dienste. Kampagnen fassen Links zusammen, die Live-Ansicht
zeigt Aufrufe in Echtzeit. Links können ein Passwort, ein Ablaufdatum oder ein Klick-Limit haben.
Lange Listen lädst du mit „Weitere laden“ nach. Beim Löschen eines Links gehen seine Aufrufe mit.
Wie lange IP-Adressen, genaue Standorte und die Auswertung je Mailing-Empfänger aufbewahrt werden
und den Datenschutztext legen Administratoren in den Einstellungen fest. Neue Installationen leeren
diese Rohdaten nach **90 Tagen**: IP, Koordinaten, Geräte-Merkmale und Seitenverlauf werden
geleert, Adressen ohne Parameter gespeichert, Mailing-Empfänger pseudonymisiert (Öffnungen und
Klicks bleiben je Mailing zählbar, aber nicht je E-Mail-Adresse). Steht die Aufbewahrung noch auf
„unbegrenzt“, zeigen die Einstellungen einen Hinweis mit „90 Tage übernehmen“. Optional lassen
sich Treffer nach 1 bis 3 Jahren ganz löschen.

> [!hinweis] Der Reiter „Mailings“ legt nur Entwürfe an. Verschicken kann Kampagnen keine Mails.

# Websites

[Websites](app:sites) verwaltet die Websites, die wir für Kunden bauen und hosten: Adresse unter
unserer Domain oder auf der eigenen Domain des Kunden, optionaler Passwortschutz (etwa für eine
Vorschau), Veröffentlichen per ZIP mit Rückkehr zur vorigen Fassung, Kontaktformular.

# Mein Profil

[Mein Profil](app:profile) hält Adresse und Telefonnummern fest, die die Anmeldung selbst nicht
speichert, und erzeugt daraus deine **Visitenkarte** mit QR-Code zum Einscannen ins Handy.
Erreichbar in jeder App über das Kontomenü → „Profil bearbeiten“.
