# Modulübersicht für Vertrieb und Entscheider

Stand 2026-09-21. Zielgruppe: Geschäftsführung und Vertrieb eines IT-Systemhauses, das den Stack
unter eigener Marke einsetzen will. Jede Aussage hier ist am Code oder an den Modul-Handbüchern
geprüft; was ein Modul nicht kann, steht unter „Nicht enthalten“.

Der Stack ist ein selbst gehostetes Werkzeugpaket für IT-Systemhäuser: rund 20 Docker-Container
(Reverse Proxy mit automatischem TLS, Postgres, Authentik als Single-Sign-On und 15 Fachmodule),
die auf einem einzigen Server laufen. Nach der Installation erscheint alles unter der eigenen
Domain (`<modul>.kunde.de`) mit eigenem Namen, Logo und Akzentfarbe — der Hersteller ist für
Mitarbeiter und Endkunden des Systemhauses nicht sichtbar (Ausnahme: siehe doku, Windows-Agent).
Alle Daten bleiben auf diesem Server; nach außen gehen nur die Domainnamen für Let's Encrypt und,
falls der Betreiber die Schlüssel setzt, die in den Modulen genannten optionalen Fremddienste.

Begriffe: **Techniker** = Mitarbeiter des Systemhauses, **Vertrieb** = dessen Vertrieb/Geschäftsführung,
**Endkunde** = Kunde des Systemhauses (ohne Login im Stack, erreicht nur die als „öffentlich“
markierten Teile über einen Link).

---

## customers — Zentraler Kundenstamm

**Einzeiler:** Eine Kundenakte für den ganzen Stack: Stammdaten, Ansprechpartner, Tags und Notizen
stehen einmal und werden von allen anderen Modulen mitbenutzt, samt Cockpit-Kacheln, die live
zeigen, was jedes Modul zu einem Kunden weiß.

**Für wen:** jeder angemeldete Nutzer (ansehen, anlegen, ändern, Ansprechpartner pflegen); Löschen
(Papierkorb), Wiederherstellen, endgültiges Löschen, Zusammenführen und CSV-Import sind
Administratoren vorbehalten.

**Kernfunktionen**
- Kundenliste mit Suche und Filter nach Status/Tag; Kundenakte mit Stammdaten, Ansprechpartnern
  (genau ein Hauptkontakt), Tags, Notizen und Änderungsprotokoll
- Cockpit je Kundenakte: eine Kachel pro angebundenem Modul mit Zahlen und Link (z. B. „Offene
  Tickets 3"); antwortet ein Modul nicht innerhalb von 3 Sekunden, steht dort „nicht erreichbar"
  statt die Seite zu blockieren
- Papierkorb (Deaktivieren) mit automatischer endgültiger Löschung nach einer Frist (Vorgabe
  30 Tage, 7–365 Tage einstellbar) oder sofort von Hand durch einen Administrator; jedes
  angebundene Modul entfernt beim nächsten Abgleich seine Daten zu diesem Kunden unwiderruflich mit
- Zusammenführen von Dubletten mit Vorschau, was passiert; CSV-Import (Dublettenprüfung,
  überschreibt nie Bestehendes) und -Export
- Jedes andere Modul hält nur einen lokalen Zwischenspeicher (Cache) und gleicht alle 60 Sekunden
  ab; ohne den Kundenstamm läuft jedes Modul unverändert mit einer rein lokalen Kundenliste weiter

**Öffentliche/kundenseitige Teile:** keine.

**Benötigte Fremddienste:** keine.

**Vergleichbare Produkte:** die Kundenstammdaten-Bausteine von Autotask, HaloPSA oder ConnectWise
PSA, hier als eigener, von allen Modulen gemeinsam genutzter Dienst statt als Modulfunktion.

**Nicht enthalten:** keine Verträge, Geräte, Rechnungen oder Dateien (die bleiben im zuständigen
Modul), keine Berechtigungen je Kunde, kein E-Mail-Versand, kein Rückgängig beim endgültigen
Löschen oder beim Zusammenführen.

---

## doku — IT-Dokumentation und Windows-Agent

**Einzeiler:** Kundendokumentation je Mandant (Standorte, Schränke, Geräte, Netze, verschlüsselte
Zugangsdaten, Lizenzen) plus Verwaltung eines eigenen Windows-Agenten für Inventar, Messwerte,
Checks und Alarme.

**Für wen:** Techniker. Feinere Rechte über Gruppen (`doku-readonly`, `doku-no-secrets`,
`rmm-operator`, `rmm-admin`).

**Kernfunktionen**
- IT-Dokumentation je Kunde in sechs Reitern (Netzwerk inkl. IP-Plan und VLANs, Geräte, Benutzer,
  Zugänge, Lizenzen & Verträge, Dokumente); Tags, Datei-Anhänge, Sortierung und ein 30-Tage-
  Papierkorb gelten für alle Datensatztypen gleich
- Zugänge (Zugangsdaten und Provider in einer Liste, mit Kategorie) verschlüsselt (AES-256-GCM,
  Schlüssel nur in `.env`), Domänen-/Mail-/TK-/Backup-Systeme je Kunde als strukturierte Felder
- Schränke: Höheneinheiten, Ports mit Beschriftung und Patchliste, Verbindungen auch über
  Schrankgrenzen hinweg, Auslastungsanzeige, Kompakt-Modus, Verknüpfung mit dem Geräte-Inventar,
  Kabelliste als CSV/Druck, Fotos, QR-Codes
- Lizenzen mit Ablaufliste, Geräte-Vorlagen, Import mit Konfliktregeln, „Alles exportieren“ je Kunde
  (ZIP) und PDF
- Kundendokumente (Markdown, Ordner, Schlagworte, abhakbare Aufgabenlisten, Versionshistorie,
  Vorlagen) für Fließtext wie Netzwerkübersicht oder Backup-Konzept — bewusst ohne Passwortfelder
- Flexible Assets: frei definierbare Datensatz-Arten (fünf mitgeliefert, u. a. Domain,
  Microsoft-365-Tenant, Wartungsvertrag) mit eigenem Feld-Editor, Pflicht-/Listen-/Ablauffeldern
- Verknüpfungen zwischen Geräten, Assets, Zugängen, Lizenzen, Dokumenten, Standorten und Benutzern;
  Ablauf-Dashboard über alle Kunden (Assets, Lizenzen, fällige Zugangs-Erneuerung)
- Drei aus dem Bestand abgeleitete Werkzeuge: IP-Plan je Standort, ein gewichteter
  Doku-Reifegrad (Kachel und Kundenlisten-Badge), ein druckbares Notfallblatt mit/ohne Passwörter
  (eigenes Mengenlimit, auditiert); dazu eine Off-/Onboarding-Checkliste je Benutzer, die aus
  dessen Verknüpfungen ein Aufgaben-Dokument erzeugt — nie mit Passwörtern darin
- Unveränderlicher Änderungsverlauf mit Anfrage-Kennung; Papierkorb (30 Tage) statt Sofortlöschung
- RMM: Windows-Agent (EXE/MSI, Download im Kundenbereich) liefert Inventar, Metriken und
  Check-Ergebnisse; Alerts je Kunde und Gerät; Dienste neu starten, Gerät neu starten, sperren,
  Quarantäne, Enrollment-Token, Versionsmatrix
- KI-Assistent (Aktionen vorschlagen, bestätigen lassen) — optional

**Öffentliche/kundenseitige Teile:** keine Web-Ansicht für Endkunden. Der Windows-Agent läuft auf
Endkunden-Geräten und spricht nur mit `doku.<domain>`.

**Benötigte Fremddienste:** keine für den Kernbetrieb. `ANTHROPIC_API_KEY` optional für den
Assistenten (sendet Chatnachricht und sichtbaren Kontext an Anthropic).

**Vergleichbare Produkte:** IT Glue, Hudu, N-able Passportal (Dokumentation und Zugangsdaten);
für Netz-Discovery/Konfigdrift (Liongard, Domotz) gibt es hier kein Gegenstück.

**Nicht enthalten:** kein Kundenportal, keine Fernwartung, kein Patch-Management, keine
Skript-Bibliothek. Der Windows-Agent trägt im Installationspaket, in Dienst- und Pfadnamen noch den
Herstellernamen („EMHA Collector“); ein Whitelabel des Agenten ist geplant, aber nicht gebaut.

---

## tickets — Service Desk mit Zeiterfassung, Verträgen und Leistungsnachweis

**Einzeiler:** Störungen und Anfragen als Tickets mit Reaktions-/Lösungsfristen, Zeiterfassung gegen
Wartungsverträge mit Stundenkontingent, Leistungsnachweis als Tabelle, CSV oder Druck.

**Für wen:** Techniker und Disponenten (Tickets, Zeit), Vertrieb/Abrechnung (Kontingente,
Leistungsnachweis), Endkunde (Meldeformular ohne Login).

**Kernfunktionen**
- Tickets `T-1001 …` mit Status neu → offen → wartet_kunde → gelöst → geschlossen, Zuständigkeit,
  Priorität, öffentlichen Kommentaren und internen Notizen, vollständigem Verlauf
- SLA-Fristen aus dem Vertrag oder Standard (kritisch 1 h / 8 h bis niedrig 24 h / 168 h), Zustände
  ok / bald fällig / verletzt / erfüllt; Reaktion gilt mit dem ersten öffentlichen Kommentar
- Verträge: Stundenpaket, Flatrate, Einzelabrechnung; Periode Monat/Quartal/Jahr/einmalig;
  Kontingentbalken mit Prozent und Wort („fast aufgebraucht“ ab 80 %), Ablauf-Hinweis
- Leistungsnachweis je Kunde und Zeitraum mit Summen gesamt/abrechenbar/nicht abrechenbar, CSV
  (UTF-8 BOM, Semikolon) und Druckansicht
- Übersicht mit Kennzahlen (offen je Status, SLA verletzt, bald fällig, nicht zugewiesen) und Listen
  „SLA verletzt“ / „Mir zugewiesen“
- Meldeformular je Kunde mit geheimem Link (aktivieren, deaktivieren, erneuern), Honeypot,
  Rate-Limit; optionale Eingangs- und Lösungs-E-Mail an den Melder
- Board (Kanban) mit Verschieben per Maus, Tastatur oder Menü; Massenaktionen (Status, Zuständiger,
  Priorität, Tags, Kunde) für bis zu 200 Tickets in einer Transaktion; Verknüpfen und
  Zusammenführen von Tickets
- Tags, Kategorien, Ticket-Vorlagen und Checkliste am Ticket; Anhänge (bis 10 MB je Datei, bis 5 je
  Vorgang); Beobachter mit Benachrichtigungen
- Wartungspläne erzeugen wiederkehrende Tickets (wöchentlich/monatlich/vierteljährlich/jährlich);
  Automatisierungsregeln setzen beim Anlegen oder bei Inaktivität Zuständigen, Priorität, Tags oder
  eine interne Notiz
- Timer (Stoppuhr) je Techniker; Berichte (Tickets je Kunde/Monat, Durchlaufzeit, SLA-Quote,
  Auslastung, häufigste Kategorien) mit CSV-Export je Tabelle
- E-Mail-Eingang (IMAP, 60-Sekunden-Poll) erzeugt und ergänzt Tickets automatisch; Antworten aus
  dem Ticket gehen per SMTP an den Melder
- Statusseite für den Melder ohne Login mit eigener Antwortmöglichkeit; Leistungsnachweis
  zusätzlich als PDF und Rechnungsexport (CSV); KI-Assistent schlägt Aktionen vor, die erst nach
  Bestätigung ausgeführt werden
- Kunden kommen aus dem zentralen Kundenstamm; ein dort gelöschter Kunde verschwindet mit all
  seinen Tickets, Verträgen und Zeiteinträgen aus tickets (Papierkorb, nach 30 Tagen endgültig)

**Öffentliche/kundenseitige Teile:** Meldeformular `https://tickets.<domain>/f/<token>` (gibt nur
Kundenname und Markenname preis; Melder erhält die Ticketnummer), Statusseite
`https://tickets.<domain>/t/<token>` (Ticketstatus als Wort, eigene Meldung, öffentliche
Kommentare, eigene Antwort — ohne Login und ohne interne Details).

**Benötigte Fremddienste:** keine. `TICKETS_SMTP_*` optional für Bestätigungs-/Lösungs-/
Antwortmails, `TICKETS_IMAP_*` optional für den E-Mail-Eingang, `ANTHROPIC_API_KEY` optional für
den Assistenten.

**Vergleichbare Produkte:** Ticketing-Kern von Autotask, HaloPSA, Atera, Syncro, ConnectWise PSA,
NinjaOne Ticketing; eigenständige Systeme wie Zammad oder Freshservice.

**Nicht enthalten:** keine SLA-Pause bei „Wartet auf Kunde“, keine Geschäftszeiten-Kalender
(Kalenderstunden), kein E-Mail-Postfach mit IDLE/Push (ein Abruf alle 60 Sekunden), keine
Verschlüsselung/Signatur der E-Mails, keine Rechnungserstellung (der PDF-Leistungsnachweis und der
Rechnungsexport sind nur die Vorlage dafür).

---

## runbooks — Prozessvorlagen und Durchläufe mit Nachweis

**Einzeiler:** Wiederkehrende Abläufe (Mitarbeiter-On-/Offboarding, Neukunden-Aufnahme,
Serverwartung, Notfallübung) als versionierte Checklisten-Vorlagen, je Fall als Durchlauf mit
Zeitstempel, Person und druckbarem Nachweis.

**Für wen:** Techniker und Service Desk (abarbeiten), Teamleitung (Übersicht, Vorlagen).

**Kernfunktionen**
- Vorlagen mit Schritten (Titel, Beschreibung, Rolle, geschätzte Minuten, Pflicht-Schalter),
  Tastatursteuerung im Editor, Duplizieren, Archivieren, Versionshistorie
- Durchläufe je Vorlage, Kunde, Betreff, Zuständigem und Fälligkeitsdatum; Schritte abhaken,
  Notizen je Schritt, Pflichtschritte nur mit Begründung überspringbar
- Automatischer Status offen → in Arbeit → erledigt; Abbrechen/Wiederaufnehmen; Überfällig-Logik
- Übersicht mit Kacheln Offen / In Arbeit / Überfällig / Erledigt, „Meine Durchläufe“, offene
  Durchläufe je Zuständigem; Filter nach Status, Kunde, Zuständigem, Vorlage, Freitext
- Nachweis-Druck: Kopf mit Kunde/Betreff/Vorlagenversion, Tabelle Schritt/Status/Wer/Wann/Notiz,
  Unterschriftszeilen
- Durchlauf kopiert die Vorlage — spätere Vorlagenänderungen ändern laufende Durchläufe nicht

**Öffentliche/kundenseitige Teile:** keine.

**Benötigte Fremddienste:** keine.

**Vergleichbare Produkte:** Hudu Processes, IT Glue Checklists/Runbooks, CIPP-Offboarding-Assistent.

**Nicht enthalten:** keine E-Mail-Erinnerungen, keine Wiederholungsplanung, keine
Schritt-Abhängigkeiten oder Unteraufgaben, keine Anhänge, keine serverseitige PDF-Erzeugung
(Browser-Druck), keine Rechte je Kunde.

---

## emergency — IT-Notfallhandbuch und Notfallkarte

**Einzeiler:** Je Kunde Ansprechpartner in Anrufreihenfolge, kritische Systeme mit
Wiederanlaufplan und Sofortmaßnahmen je Szenario; daraus eine einseitige Notfallkarte (A4 oder DIN
lang, angelehnt an das BSI-Muster) und ein mehrseitiges Handbuch zum Ausdrucken.

**Für wen:** Techniker und Vertrieb (pflegen, drucken). Der Endkunde bekommt nur die Druckstücke.

**Kernfunktionen**
- Kontakte mit Rolle, Hauptkontakt, Bereitschaft; Reihenfolge = Anrufreihenfolge
- Systeme mit Kritikalität, Standort, Abhängigkeiten, Wiederanlaufschritten, RTO/RPO,
  Sicherungsort; Reihenfolge = Wiederanlauf-Reihenfolge
- Szenarien Ransomware, Stromausfall, Internetausfall, Datenverlust per Knopfdruck als Vorlage,
  je Kunde anpassbar; eigene Szenarien
- Handbuch-Metadaten: Version, Gültig bis, Freigegeben durch, letzte Prüfung, Aufbewahrungsort
- Vollständigkeits-Prüfliste (acht Punkte) mit Prozent und Wort („vollständig“/„lückenhaft“) in
  der Kundenliste
- Änderungsprotokoll je Speichervorgang (Person, Zusammenfassung), als Anhang im Handbuch
- Notfallkarte mit fünf festen Verhaltensschritten und großer Anrufliste; Druck schwarz-weiß,
  Rot nur für „Sofort anrufen“

**Öffentliche/kundenseitige Teile:** keine Web-Ansicht; Ausgabe ausschließlich als Druck/PDF über
den Browser.

**Benötigte Fremddienste:** keine.

**Vergleichbare Produkte:** BSI IT-Notfallkarte und IHK-Muster-Notfallplan (Vorlagen);
Systemhäuser bieten die Erstellung als Dienstleistung an. Kein direktes Softwareprodukt bekannt.

**Nicht enthalten:** keine serverseitige PDF-Erzeugung, kein Versand an den Kunden, keine
Freigabe-Workflows, keine Erinnerung bei ablaufendem „Gültig bis“, keine Verknüpfung mit
Kunden aus doku oder anderen Modulen (eigene Kundenliste), kein Import/Export außer JSON-API.

---

## status — Monitoring, Alarme, Kunden-Statusseiten

**Einzeiler:** Überwachung von HTTP, Ping, Zertifikaten, Heartbeats und Domains (Blacklist,
Domain-Ablauf, SPF/DKIM/DMARC, DNS-Änderung, SMTP) mit Alarmen, Wartungsfenstern, öffentlichen
Statusseiten je Kunde und Berichten.

**Für wen:** Techniker (Monitore, Alarme), Endkunde (Statusseite per Link).

**Kernfunktionen**
- Reiter Übersicht / Monitore / Heartbeats / Alarme / Wartung & Störungen / Kunden-Seiten / Berichte
- Monitor-Typen: HTTP, Ping, TLS-Zertifikat, Heartbeat (Ping-URL für Backup-Jobs), Blacklist,
  Domain-Ablauf, E-Mail-Sicherheit, DNS-Änderung, SMTP; Warn- und Fehleralarm
- Alarmkanäle E-Mail (SMTP) und Webhook; Regeln, welche Monitore welchen Kanal benachrichtigen
- Wartungsfenster und Störungsmeldungen; Live-Status der Stack-Dienste selbst
- Öffentliche Statusseite je Kunde mit auswählbaren Monitoren
- SLA-/Verfügbarkeitsberichte je Zeitraum
- Ausgehende Ziele (Monitore, Webhooks) laufen durch einen Schutz gegen interne Adressen

**Öffentliche/kundenseitige Teile:** Statusseite `https://status.<domain>/p/<token>`,
Heartbeat-Ping `…/h/<token>`.

**Benötigte Fremddienste:** keine. `STATUS_SMTP_*` optional für E-Mail-Alarme (auf Port 587 wird
STARTTLS erzwungen). Hinweis: viele Hoster sperren ausgehenden Port 25 — Relay über 587/465 nutzen.

**Vergleichbare Produkte:** in der Konkurrenzanalyse nicht betrachtet (vorhandenes Modul).

**Nicht enthalten:** kein Datenexport aus der Oberfläche, keine Alarme per SMS/Push, keine
Rechte je Kunde innerhalb der App.

---

## know — Wissensdatenbank

**Einzeiler:** Probleme und Lösungen erfassen und durchsuchen; Einträge werden auf Wunsch per KI in
Titel, Kategorie und Tags strukturiert; Mandanten-Sichtbarkeit, Versionen, Prüfzyklus und
Freigabe-Links.

**Für wen:** Techniker. Endkunde nur über einen Freigabe-Link auf einen einzelnen Eintrag.

**Kernfunktionen**
- Erfassung als Freitext mit „Strukturieren lassen“ (KI) oder Eintragsvorlagen (Störung,
  Anleitung, Checkliste, Kunde, Workaround); Markdown-Editor mit Live-Vorschau, Tabellen, Bildern
- Volltextsuche mit Suchoperatoren und Tag-Wolke; Verknüpfungen „Siehe auch“
- Sichtbarkeit intern / kunde / alle (Mandantenfähigkeit light)
- Versionshistorie mit Wort-Diff und Wiederherstellen; Prüfintervall je Kategorie mit
  Fällig-Liste und Banner; Wissenslücken- und Feedback-Listen
- Import (CSV, Excel, PDF, Text), Export CSV, PDF je Eintrag, Anhänge
- Read-only-Freigabelink je Eintrag ohne Login; eigener KI-Assistent mit Vertrauensangabe
  (verifizierte vs. unverifizierte Quellen)

**Öffentliche/kundenseitige Teile:** Freigabelink `https://know.<domain>/share/<token>` (nur
Lesen, inkl. Anhänge).

**Benötigte Fremddienste:** `ANTHROPIC_API_KEY` für Strukturierung und Assistent; ohne Schlüssel
meldet die Funktion „nicht konfiguriert“, Erfassung über Vorlagen und Import bleibt möglich.

**Vergleichbare Produkte:** in der Konkurrenzanalyse nicht betrachtet (vorhandenes Modul);
Dokumentationsplattformen wie IT Glue und Hudu bringen eigene Wissensartikel mit.

**Nicht enthalten:** ohne KI-Schlüssel keine automatische Strukturierung — der Erfassungsweg ist
darauf ausgelegt; kein Kundenportal, kein Kommentar-Workflow.

---

## lookup — Netzdiagnose

**Einzeiler:** Domain- und Netzprüfungen aus dem Browser: DNS (inkl. Propagation), Whois, TLS-
Tiefenprüfung, HTTP-Sicherheitsheader, E-Mail-Sicherheit, Blacklist, Ports, Pfad-Diagnose;
Gesamt-Check, Batch, Verlauf und PDF-Bericht.

**Für wen:** Techniker.

**Kernfunktionen**
- Schnellprüfung mit Bereichen E-Mail, DNS, Netzwerk, Web & Sicherheit, Informationen (Whois)
- Gesamt-Check einer Domain; E-Mail-Sicherheit (SPF/DKIM/DMARC/MTA-STS/TLS-RPT/BIMI/MX+STARTTLS)
- TLS-Tiefenprüfung (Kette, Protokolle/Cipher, OCSP-Stapling, Note A–F); HTTP-Security-Header-Score
  (Redirect-Kette, HSTS, CSP, Permissions-Policy, Cookies)
- DNS-Propagation über mehrere Resolver plus autoritative NS; Pfad-Diagnose (Ping, Traceroute/MTR
  mit lokalem GeoIP je Hop)
- Batch-Modus mit Domainliste, wählbaren Checks und CSV-Export
- Verlauf und Vergleich früherer Läufe; teilbarer PDF-Bericht

**Öffentliche/kundenseitige Teile:** keine.

**Benötigte Fremddienste:** keine Schlüssel. Die Abfragen selbst gehen naturgemäß nach außen (DNS,
Whois, Zielhosts); GeoIP läuft lokal.

**Vergleichbare Produkte:** in der Konkurrenzanalyse nicht betrachtet (vorhandenes Modul).

**Nicht enthalten:** keine dauerhafte Überwachung mit Alarmen — dafür ist `status` zuständig
(lookup verweist dorthin); die SSL-Watchlist in lookup bleibt eine einfache Liste.

---

## share — Dateiaustausch mit Endkunden

**Einzeiler:** Dateien mit Passwort und Ablaufdatum an Endkunden senden oder per Upload-Link
anfordern; Vorschau, ZIP, QR-Code, Papierkorb.

**Für wen:** Techniker (anlegen), Endkunde (Empfänger/Uploader ohne Login).

**Kernfunktionen**
- „Datei(en) senden“ und „Datei-Anfrage erstellen“ (Upload-Link für den Kunden)
- Passwortschutz, Ablaufdatum, Download-Begrenzung, Filter Alle / Aktiv / Abgelaufen / Papierkorb
- Empfängerseite gebrandet (Name, Logo), Vorschau, Einzeldownload und ZIP, QR-Code zum Link
- Chunk-Upload mit Größenprüfung; öffentliche Pfade rate-limitiert
- Optionale Benachrichtigung des Freigebenden bei Download oder Upload

**Öffentliche/kundenseitige Teile:** Download `https://share.<domain>/d/<token>`, Upload-Anfrage
`…/u/<token>`.

**Benötigte Fremddienste:** keine. `SHARE_SMTP_*` optional für Benachrichtigungen.

**Vergleichbare Produkte:** in der Konkurrenzanalyse nicht betrachtet (vorhandenes Modul).

**Nicht enthalten:** kein dauerhafter Kundenordner/Sync, keine Ende-zu-Ende-Verschlüsselung
(Dateien liegen im Klartext im Volume), keine Virenprüfung.

---

## pass — Passwörter erzeugen und einmalig übergeben

**Einzeiler:** Passwort-/Passphrasen-Generator mit Richtlinien-Presets und Offline-Prüfer, dazu
Einmal-Links für Geheimnisse, die im Browser Ende-zu-Ende verschlüsselt werden.

**Für wen:** Techniker (erzeugen, Link anlegen), Endkunde (Link einmal öffnen).

**Kernfunktionen**
- Generator-Modi (Passwort, Passphrase u. a.) und Richtlinien-Presets; Prüfer ohne Serverkontakt
- Einmal-Geheimnis-Link: Verschlüsselung im Browser, Server sieht nur den Umschlag; Abruf mit
  Bestätigungsseite, danach gelöscht; ohne SSO-Sitzung abrufbar
- Druckbarer „Übergabe-Zettel“ mit Zugangsdaten
- Verlauf der eigenen Links

**Öffentliche/kundenseitige Teile:** Einmal-Link `https://pass.<domain>/s/<id>`.

**Benötigte Fremddienste:** keine.

**Vergleichbare Produkte:** Einmal-Geheimnis-Dienste (One-Time-Secret-Kategorie); Passwort-Tresore
für MSPs (Passportal, Keeper MSP) bieten deutlich mehr — dafür gibt es hier kein Gegenstück.

**Nicht enthalten:** kein Passwort-Tresor, keine dauerhafte Speicherung von Zugangsdaten (dafür
`doku`), keine Freigabe an Gruppen.

---

## speak — Telefonansagen per Text-zu-Sprache

**Einzeiler:** Ansagen für Telefonanlagen aus Text erzeugen — mit ElevenLabs, Azure oder
vollständig lokal mit Piper — inklusive Vorlagen, Presets für Telefonanlagen, Feiertagslogik und
Kunden-Bibliothek.

**Für wen:** Techniker und Vertrieb.

**Kernfunktionen**
- Ansagen-Studio mit Textvorlagen (Begrüßung, außerhalb der Geschäftszeiten u. a.) und Tipps für
  sprechfertigen Text
- Drei Engines: ElevenLabs, Azure Cognitive Services, Piper (lokal, zwei deutsche Stimmen im Image)
- Ausgabe-Presets für Telefonanlagen (8 kHz Mono-WAV)
- Kunden-Bibliothek: Ordner je Kunde, Ansagen ablegen, ZIP-Export je Kunde
- Feiertagsansagen mit Feiertagsliste

**Öffentliche/kundenseitige Teile:** keine.

**Benötigte Fremddienste:** `ELEVENLABS_API_KEY` oder `AZURE_SPEECH_KEY`/`AZURE_SPEECH_REGION`
optional (senden den Ansagetext an den Anbieter). Ohne beides läuft Piper lokal ohne Netzzugriff.

**Vergleichbare Produkte:** in der Konkurrenzanalyse nicht betrachtet (vorhandenes Modul).

**Nicht enthalten:** keine Anbindung an Telefonanlagen (Datei wird manuell eingespielt), keine
Stimmklon-Funktion, Piper nur mit den zwei mitgelieferten Stimmen.

---

## convert — Dateikonverter

**Einzeiler:** Bilder, Audio/Video, Dokumente, PDF, Scans (OCR), Kontakte, Zertifikate, Outlook-
Nachrichten, Datenformate und Zeichensätze serverseitig umwandeln — ohne Fremddienst.

**Für wen:** Techniker und Vertrieb.

**Kernfunktionen**
- Bild, Audio & Video umwandeln; Bild-Presets und Wasserzeichen; HEIC
- Dokumente umwandeln (LibreOffice), PDF-Werkzeuge (zusammenführen, aus Bildern, Ghostscript),
  OCR aus Scans (Tesseract)
- Kontakte umwandeln, inkl. Export für 3CX; Outlook-Nachricht (.msg) lesen
- Zertifikate (Formate), Datenformate, Zeichensatz & Zeilenenden; Schnellwerkzeuge
- Werkzeugsuche auf der Startseite; eigenes Format wird nicht als Ziel angeboten

**Öffentliche/kundenseitige Teile:** keine.

**Benötigte Fremddienste:** keine; alle Werkzeuge liegen im Image (deshalb der höhere RAM-Bedarf).

**Vergleichbare Produkte:** in der Konkurrenzanalyse nicht betrachtet (vorhandenes Modul).

**Nicht enthalten:** zustandslos — keine Ablage, kein Verlauf, keine Stapelverarbeitung über
Ordner; Video nur in den angebotenen Zielformaten.

---

## go — Kurzlinks, Kampagnen, QR-Codes, Tracking

**Einzeiler:** Kurzlinks mit Klick-, UTM- und Conversion-Tracking, Tracking-Pixel, QR-Codes,
Kampagnen und Live-Ansicht.

**Für wen:** Vertrieb und Marketing.

**Kernfunktionen**
- Reiter Übersicht / Links / Pixel / Bilder / Dateien / Websites / Mailings / Kampagnen / Live /
  Einstellungen
- Kurzlinks mit QR-Code und Zwischenseite; Tracking-Pixel für E-Mails
- Treffer mit Gerät/Browser, lokalem GeoIP, UTM-Parametern und Konversionen (serverseitig
  erfasst); Export `hits.csv`
- Kampagnen als Klammer über Links und Pixel; Live-Ansicht laufender Treffer
- Öffentliche Datenschutzseite `/datenschutz`

**Öffentliche/kundenseitige Teile:** die Kurzlinks selbst (`https://go.<domain>/<kürzel>`),
Pixel und Beacons.

**Benötigte Fremddienste:** keine (GeoIP lokal).

**Vergleichbare Produkte:** in der Konkurrenzanalyse nicht betrachtet (vorhandenes Modul).

**Nicht enthalten:** **Mailing-Versand ist nicht gebaut** — der Reiter „Mailings“ legt Entwürfe an,
ein Senden gibt es nicht; keine A/B-Tests, keine Link-Domains je Kunde.

---

## labels — QR-/Barcode-Etiketten

**Einzeiler:** Druckfertige Etiketten (Asset, Kabel, Patchfeld, Dose, Seriennummer, Regal, Gerät,
WLAN, vCard, Text) einzeln, als Serie oder per CSV, auf Bogen-, Band- und Rollenformaten.

**Für wen:** Techniker.

**Kernfunktionen**
- Etikettentypen QR-Code, Asset-Label, Text-Etikett, Kabel (ohne gespiegelte Rückseite), Sonderformate
- Codes: QR, Code128, Code39, EAN-13, DataMatrix
- Formate für Bogen, Band und Rolle; Ausgabe PDF, PNG (300 dpi), ZPL (Zebra), ZIP für Stapel
- Serien-Generator (fortlaufende Nummern), CSV-Import mit Spaltenzuordnung
- Vorlagen speichern (Typ, Format, Code-Art, S/W-Modus, Logo), Kalibrierungsseite zum Drucken
- WLAN-Passwortfeld maskiert mit Aufdecken/Kopieren

**Öffentliche/kundenseitige Teile:** keine.

**Benötigte Fremddienste:** keine.

**Vergleichbare Produkte:** in der Konkurrenzanalyse nicht betrachtet (vorhandenes Modul).

**Nicht enthalten:** Etiketteninhalte werden nicht gespeichert (nur Vorlagen); keine Anbindung an
das doku-Inventar; kein Direktdruck auf Netzwerkdrucker.

---

## sites — Hosting statischer Kundenwebsites

**Einzeiler:** Statische Websites für Endkunden unter `<kunde>.sites.<domain>` mit automatischem
TLS, optionalem Passwortschutz und einer SSO-geschützten Verwaltungsoberfläche.

**Für wen:** Techniker und Vertrieb (verwalten), Endkunde bzw. dessen Besucher (Website).

**Kernfunktionen**
- Verwaltungs-UI: Kunde anlegen (Kürzel, Bezeichnung, optionales Passwort ab 12 Zeichen), Liste
  bestehender Kunden, Link kopieren
- Auslieferung unter Wildcard-Subdomain mit On-Demand-TLS; Kundensites werden nicht mit
  `noindex` versehen (öffentliche Websites)
- Passwortschutz mit scrypt-Hash, Fehlversuchs-Drossel und `no-store` für geschützte Inhalte
- Dateien liegen auf dem Host unter `/opt/client-sites/<kunde>/`, im Backup enthalten

**Öffentliche/kundenseitige Teile:** die Websites selbst.

**Benötigte Fremddienste:** keine. Voraussetzung: zusätzlicher Wildcard-DNS-Eintrag
`*.sites.<domain>`.

**Vergleichbare Produkte:** in der Konkurrenzanalyse nicht betrachtet (vorhandenes Modul).

**Nicht enthalten:** kein Datei-Upload in der Oberfläche — Website-Dateien kommen per
Serverzugriff auf den Host; kein Baukasten, kein CMS, keine Formular-Backends.

---

## profile — Kontaktdaten der eigenen Mitarbeiter

**Einzeiler:** Jeder angemeldete Nutzer pflegt Adresse und Telefonnummern, die das SSO nicht
speichert, und erhält eine Visitenkarte mit vCard-QR.

**Für wen:** alle Mitarbeiter des Systemhauses.

**Kernfunktionen**
- Felder Straße, PLZ, Ort, Telefon (Name und E-Mail kommen aus dem SSO); Speichern per Formular
- „Meine Visitenkarte“ mit vCard-QR-Code, druckbar
- Erreichbar über das Kontomenü jeder App („Profil bearbeiten“)

**Öffentliche/kundenseitige Teile:** keine.

**Benötigte Fremddienste:** keine.

**Vergleichbare Produkte:** nicht zutreffend (Hilfsmodul).

**Nicht enthalten:** keine Verzeichnisansicht aller Kollegen, keine Dashboard-Kachel, kein
Abgleich mit Authentik-Feldern.

---

## Querschnitt: Dashboard, SSO, Assistent

- **Dashboard** (`https://<domain>`): Kachelübersicht mit Suche und „Zuletzt verwendet“, Kontomenü
  mit Profil, Passwort ändern, Admin-Panel (nur Superuser), Abmelden. Kacheln werden nicht nach
  Gruppenrechten gefiltert; ein Nutzer ohne Recht sieht die Kachel und wird vom SSO abgewiesen.
- **SSO (Authentik)**: ein Login für alle Module, MFA (TOTP) beim ersten Login erzwungen,
  Brute-Force-Schutz, gestaltete Anmeldeseite in der eigenen Marke. Gruppen `admins` (alles) und
  `tool-<modul>` (ein Modul); tickets, runbooks, emergency, status, labels, profile stehen
  standardmäßig jedem angemeldeten Nutzer offen und lassen sich per Blueprint einschränken.
- **KI-Assistent-Widget** in allen Modulen außer know (know hat einen eigenen): schlägt Aktionen
  vor, führt sie erst nach Bestätigung aus. Braucht `ANTHROPIC_API_KEY`; ohne Schlüssel meldet
  es sich als nicht verfügbar.

---

## Modul × Fremddienst × Datenhaltung × öffentlich erreichbar

Datenhaltung: PG = eigene Postgres-Datenbank, SQ = SQLite im Docker-Volume, F = Dateien im Volume,
– = zustandslos. „Optional“ heißt: ohne den Schlüssel läuft das Modul, nur die genannte Funktion fehlt.

| Modul | Fremddienst (optional) | Was dorthin geht | Datenhaltung | Öffentlich erreichbar |
|---|---|---|---|---|
| customers | keine | – | SQ | nein |
| doku | Anthropic | Chatnachricht + sichtbarer Kontext (nur Assistent) | PG + F (Uploads) | nein (Agent-API für eigene Agenten) |
| tickets | SMTP | Ticketnummer/Betreff an Melder | SQ | Meldeformular `/f/<token>`, Statusseite `/t/<token>` |
| runbooks | keine | – | SQ | nein |
| emergency | keine | – | SQ | nein |
| status | SMTP | Alarmtext (Dienstname, Zeitpunkt) | SQ | Statusseite `/p/<token>`, Heartbeat `/h/<token>` |
| know | Anthropic | Eintragstext + Titel/Tags der letzten 30 Einträge | PG + F (Uploads) | Freigabelink `/share/<token>` |
| lookup | keine (Abfragen nach außen sind der Zweck) | Zielnamen/Hosts an DNS/Whois/Zielserver | F (Verlauf, Watchlist) | nein |
| share | SMTP | Dateiname, Zeitpunkt an Freigebenden | F | Download `/d/<token>`, Upload `/u/<token>` |
| pass | keine | – | SQ (nur Einmal-Umschläge) | Einmal-Link `/s/<id>` |
| speak | ElevenLabs / Azure | Ansagetext | SQ + F | nein |
| convert | keine | – | – | nein |
| go | keine | – | PG + F | Kurzlinks, Pixel, Beacons |
| labels | keine | – | F (nur Vorlagen) | nein |
| sites | keine | – | Host-Verzeichnis `/opt/client-sites` | die Kundensites |
| profile | keine | – | PG | nein |
| Dashboard / SSO | keine (Let's Encrypt nur Domainnamen) | – | PG (Authentik) | Anmeldeseite |

---

## Betrieb in Kürze

**Server:** ein Ubuntu-24.04-Server (eigen oder gemietet), empfohlen 4 vCPU, 8 GB RAM, 80 GB
Platte; Docker Engine ≥ 24 mit Compose v2; Ports 80 und 443 von außen erreichbar; DNS: A-Record
für `<domain>` und Wildcard `*.<domain>` auf den Server, für das Modul sites zusätzlich
`*.sites.<domain>`. Interne Netze ohne öffentliches DNS werden vom Installer derzeit nicht
unterstützt (kein Zertifikat ohne öffentliche Auflösung).

**Installation in unter 20 Minuten:** `git clone` nach `/opt/stack`, `./install.sh --check`
prüft Voraussetzungen ohne Änderung, `./install.sh --domain … --brand-name … --admin-email …`
erzeugt Secrets, baut alle Images (10–15 Minuten davon entfallen auf convert und speak), legt
Datenbanken an, wendet die SSO-Blueprints an und legt den ersten Administrator an. Mit `--demo`
werden drei fiktive Beispielkunden in acht Modulen eingespielt (idempotent, für Vorführungen).
Der Installer ist mit 95 Funktionstests abgedeckt; ein dokumentierter Probelauf auf einem
frischen Server steht noch aus.

**Updates:** `./update.sh` legt ein Backup an, holt den neuen Stand, baut nur geänderte Dienste
neu, wendet Blueprints erneut an und prüft die Gesundheit aller Container. Ein Versionsschema
mit Tags ist vorgesehen (siehe `CHANGELOG.md`), Auslieferungsweg (Spiegel-Repo, Tarball oder
Registry) ist noch festzulegen.

**Backup:** täglich 03:15 Uhr alle Volumes, Host-Verzeichnisse, Datenbanken und Konfiguration
nach `/opt/backups/`, 14 Tage Aufbewahrung, monatlicher automatischer Restore-Test. Off-Site-Kopie
ist Sache des Betreibers (Empfehlung: versionierter Objektspeicher). Der Verschlüsselungsschlüssel
von doku steht nur in `.env` — ohne diese Datei sind die Zugangsdaten unwiederbringlich.

**SSO/MFA:** Authentik als zentrale Anmeldung, MFA (Authenticator-App) für jeden Nutzer erzwungen,
Brute-Force-Sperre, Anmeldeseite in eigener Marke. Rechte über Gruppen im Authentik-Admin;
kein zweiter Nutzerkreis für Endkunden (kein Kundenportal). Passwort-Reset per E-Mail ist nicht
eingerichtet — ein Reset läuft über den Administrator.

**Branding:** Domain, Name, Wortmarke und Slogan in `.env`; Logo, Favicon und Akzentfarbe als
Dateien unter `shared/branding/`. Änderungen wirken sofort bzw. nach `docker compose up -d`.
