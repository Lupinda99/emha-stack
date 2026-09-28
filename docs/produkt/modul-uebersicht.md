# Modulübersicht für Vertrieb und Entscheider

Stand 2026-09-26. Zielgruppe: Geschäftsführung und Vertrieb eines IT-Systemhauses, das den Stack
unter eigener Marke einsetzen will. Jede Aussage hier ist am Code oder an den Modul-Handbüchern
geprüft; was ein Modul nicht kann, steht unter „Nicht enthalten“.

Der Stack ist ein selbst gehostetes Werkzeugpaket für IT-Systemhäuser: rund 27 Docker-Container
(Reverse Proxy mit automatischem TLS, Postgres, Authentik als Single-Sign-On, 16 Fachmodule, dazu
das Kundenportal ohne SSO und MeshCentral als eigener Dienst für die Fernsteuerung), die auf einem
einzigen Server laufen. Nach der Installation erscheint alles unter der eigenen Domain
(`<modul>.kunde.de`) mit eigenem Namen, Logo und Akzentfarbe — der Hersteller ist für Mitarbeiter
und Endkunden des Systemhauses nicht sichtbar (Ausnahme: siehe doku, Windows-Agent).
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
(Papierkorb), Wiederherstellen, endgültiges Löschen, Zusammenführen, CSV-Import und Freischalten
des Kundenportals sind Administratoren vorbehalten. Rechte im Übrigen über Rollen
(`customers.abrechnung`, `customers.export`, `customers.auskunft` u. a.).

**Kernfunktionen**
- Kundenliste mit Suche, serverseitigen Seiten, Spaltensortierung, Filter „Zuständig“, gespeicherten
  Filtern je Nutzer und Massenaktionen; Kundenakte mit Stammdaten, Tags, Notizen und
  Änderungsprotokoll mit Feld-Diff (alt → neu)
- Ansprechpartner mit **Rollen** (Entscheider, Technik, Buchhaltung, Notfall), Hauptkontakt je
  Rolle, bevorzugtem Kanal und Erreichbarkeit; CSV-Import/-Export mit Dublettenprüfung
- **Kundenportal je Kunde**: Schalter „Portal für diesen Kunden“, je Kontakt „kein / eigene Tickets
  / alle Tickets“ — sichtbar sind nur Tickets ab dem Einschaltzeitpunkt (Stichtag); Einladungsmail
  mit Magic-Link, Sitzungen beenden
- **Abrechnungsstamm**: Debitorennummer, DATEV-Debitorenkonto, Zahlungsziel, abweichende
  Rechnungsadresse, lexoffice-/sevDesk-Kontakt-Id, Steuerfall (Inland/EU-Reverse-Charge/Drittland)
- Cockpit je Kundenakte: eine Kachel pro angebundenem Modul mit Zahlen und Link (z. B. „Offene
  Tickets 3"); antwortet ein Modul nicht innerhalb von 3 Sekunden, steht dort „nicht erreichbar"
  statt die Seite zu blockieren
- **„Kunde abbauen (Kündigung)“**: Checkliste vor dem Papierkorb (Daten-Export, Übergabe der
  Kennwörter mit Protokoll, Abrechnung, Agenten entfernen/deinstallieren, Registrierungs-Profile
  widerrufen)
- Papierkorb (Deaktivieren) mit automatischer endgültiger Löschung nach einer Frist (Vorgabe
  30 Tage, 7–365 Tage einstellbar) oder sofort von Hand durch einen Administrator; jedes
  angebundene Modul entfernt beim nächsten Abgleich seine Daten zu diesem Kunden unwiderruflich mit
- **Ansprechpartner-Papierkorb**: ein entfernter Kontakt lässt sich bis zur Frist wiederherstellen,
  danach wird er **anonymisiert** statt gelöscht (Name „Ehemaliger Kontakt“) — auch rückwirkend im
  Service Desk und im Kundenportal (`CONTACT_SCRUB_SECRET`); DSGVO-Auskunft je Person als JSON
- Zusammenführen von Dubletten mit Vorschau, was passiert; CSV-Import (Dublettenprüfung,
  überschreibt nie Bestehendes) und -Export
- Jedes andere Modul hält nur einen lokalen Zwischenspeicher (Cache) und gleicht alle 60 Sekunden
  ab; ohne den Kundenstamm läuft jedes Modul unverändert mit einer rein lokalen Kundenliste weiter

**Öffentliche/kundenseitige Teile:** keine (das Kundenportal ist ein eigenes Modul, siehe unten).

**Benötigte Fremddienste:** keine.

**Vergleichbare Produkte:** die Kundenstammdaten-Bausteine von Autotask, HaloPSA oder ConnectWise
PSA, hier als eigener, von allen Modulen gemeinsam genutzter Dienst statt als Modulfunktion.

**Nicht enthalten:** keine Verträge, Geräte oder Dateien (die bleiben im zuständigen Modul), kein
eigener E-Mail-Versand (läuft über settings), kein Rückgängig beim endgültigen Löschen, bei der
Anonymisierung eines Kontakts oder beim Zusammenführen.

---

## doku — IT-Dokumentation und Windows-Agent

**Einzeiler:** Kundendokumentation je Mandant (Standorte, Schränke, Geräte, Netze, verschlüsselte
Zugangsdaten, Lizenzen) plus Verwaltung eines eigenen Windows-Agenten für Inventar, Messwerte,
Checks und Alarme.

**Für wen:** Techniker. Feinere Rechte über **Rollen** mit Kippschaltern (Einstellungen → Rollen,
seit 2026-09-25; die Gruppen `doku-readonly`, `doku-no-secrets`, `rmm-operator`, `rmm-admin`
wirken nur noch, solange ein Nutzer keiner Rolle zugewiesen ist). Zugangsdaten sehen/ändern und
„Alles exportieren“ sind seit 2026-09-26 kein Standardrecht mehr — nur die Rollen-Vorlagen
Techniker, Techniker mit RMM-Vollzugriff und (nur Passwörter) Werkstatt haben sie ab Werk.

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
  Quarantäne, Enrollment-Token, Versionsmatrix, Freigabe-Warteschlange für neue Agenten
- RMM-Checks mit Fehlerschwelle und Vorlagen (Sicherheit, Backup-Überwachung Server), automatische
  Behebung über eine **Skriptbibliothek** (Gerät isolieren, Beweise sichern, Virenschutz/BitLocker/
  neue lokale Admins prüfen, Windows-Update deinstallieren u. a.); Leistungsverlauf mit
  Platz-Prognose je Laufwerk
- **Sicherheitsvorfall-Modus** (Ransomware-Verdacht): ein Klick isoliert das Gerät, sichert Beweise
  (Prozesse, Ereignisse, Verbindungen), legt ein kritisches Ticket mit Link zum Notfallhandbuch an
  und hält Automatik/Patches für das Gerät an; Totmannschalter hebt die Isolierung nach einem
  eingestellten Server-Ausfall selbst wieder auf
- **Windows-Update-Steuerung**: Notbremse (alle Installationen sofort anhalten), ringweiser Rollout
  mit Gesundheits-Tor (hält ein Update bei auffälligen Geräten nach der Installation an), gezielte
  Freigabe/Zurückhaltung je Update
- **Fernsteuerung** (MeshCentral, eigener Dienst `remote.<domain>`): Bildschirm-Fernwartung direkt
  aus der Geräteakte, zeitlich befristeter Einmal-Link, eigenes Recht je Techniker; Konsole und
  Dateizugriff zusätzlich mit eigenem Recht und passender Geräterichtlinie; bei einem offenen
  Sicherheitsvorfall oder in Quarantäne nur noch der Bildschirm mit dem Recht „Vorfall-Modus“
- **Microsoft 365** (`M365_SYNC_SECRET`, optional): Benutzer, Lizenzen, MFA-Stand und Admin-Rollen
  verbundener Kunden-Tenants abgleichen (nur lesend, Vorschläge statt Automatik); braucht eine
  einmalige App-Registrierung im Tenant des Betreibers (siehe unten)
- **Ausscheiden (Offboarding)**: für einen ausscheidenden Techniker in einem Schritt Fernsteuerung
  entziehen, Jobs mit Zeitplan übergeben, Alarmregeln abschalten/umbiegen, Tickets und
  Runbook-Durchläufe umhängen, zuletzt gesehene Kennwörter zur Rotation markieren; „Kunde abbauen“
  bündelt Export, Übergabe, Agenten entfernen/deinstallieren und Papierkorb bei einer Kündigung
- KI-Assistent (Aktionen vorschlagen, bestätigen lassen) — optional; sieht bei geöffnetem Kunden nur
  dessen Daten, von anderen Kunden nur die Namen

**Öffentliche/kundenseitige Teile:** keine Web-Ansicht für Endkunden. Der Windows-Agent läuft auf
Endkunden-Geräten und spricht nur mit `doku.<domain>`.

**Benötigte Fremddienste:** keine für den Kernbetrieb. `ANTHROPIC_API_KEY` optional für den
Assistenten (sendet Chatnachricht und sichtbaren Kontext an Anthropic).

**Vergleichbare Produkte:** IT Glue, Hudu, N-able Passportal (Dokumentation und Zugangsdaten);
für Netz-Discovery/Konfigdrift (Liongard, Domotz) gibt es hier kein Gegenstück.

**Nicht enthalten:** Windows-Agent 2.7.0 ist gebaut, aber noch nicht ausgeliefert — blockiert auf
das bestellte Code-Signing-Zertifikat; wie jede bisherige Version bleibt er unsigniert und läuft
nur im Pilotbetrieb (Installationspaket selbst auf die Freigabe gelegt, kein automatisches
Update). Kein Remote-Desktop für macOS/Linux (nur Windows-Agent), keine App-Registrierung für
Microsoft 365 ist ab Werk hinterlegt (einmalig vom Betreiber selbst anzulegen, siehe
`docs/betrieb/m365.md`). Der Windows-Agent trägt im Installationspaket, in Dienst- und Pfadnamen
noch den Herstellernamen („EMHA Collector“); ein Whitelabel des Agenten ist geplant, aber nicht
gebaut.

---

## tickets — Service Desk mit Zeiterfassung, Verträgen und Leistungsnachweis

**Einzeiler:** Störungen und Anfragen als Tickets mit Reaktions-/Lösungsfristen, Zeiterfassung gegen
Wartungsverträge mit Stundenkontingent, Leistungsnachweis als Tabelle, CSV oder Druck.

**Für wen:** Techniker und Disponenten (Tickets, Zeit), Vertrieb/Abrechnung (Kontingente,
Leistungsnachweis, Abrechnungsläufe), Endkunde (Meldeformular ohne Login, oder mit Zugang das
Kundenportal).

**Kernfunktionen**
- Tickets `T-1001 …` mit Status neu → offen → wartet_kunde → gelöst → geschlossen, Zuständigkeit,
  Priorität, öffentlichen Kommentaren und internen Notizen, vollständigem Verlauf
- SLA-Fristen aus dem Vertrag oder Standard (kritisch 1 h / 8 h bis niedrig 24 h / 168 h), Zustände
  ok / bald fällig / verletzt / erfüllt; Reaktion gilt mit dem ersten öffentlichen Kommentar
- Verträge: Stundenpaket, Flatrate, Einzelabrechnung; Periode Monat/Quartal/Jahr/einmalig;
  Kontingentbalken mit Prozent und Wort („fast aufgebraucht“ ab 80 %), Ablauf-Hinweis
- Leistungsnachweis je Kunde und Zeitraum mit Summen gesamt/abrechenbar/nicht abrechenbar, CSV
  (UTF-8 BOM, Semikolon) und Druckansicht
- Start ist die Ticketliste mit Kennzahlen-Leiste darüber (Mir zugewiesen, Meine Gruppen, Nicht
  zugewiesen, SLA gerissen, Heute geplant) und dem Umschalter Mir zugewiesen / Meine Gruppen / Alle
  in der Adresse; Liste, Board und Planung sind Ansichten derselben Auswahl (ein Segment)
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
- SLA-Uhr kann je Vertrag anhalten, solange ein Ticket „Wartet auf Kunde“ ist; fällige Wartungspläne
  lassen sich in der Planung als eigene Ebene einblenden („Wartungen einblenden“, neben den
  Terminen der Techniker in der Wochenansicht)
- **Abrechnungslauf** zum Monatsende: Entwurf je Kunde, Hinweise klären, festschreiben (eigene
  Laufnummer, Zeiten/Material danach gesperrt), Storno mit Grund; Steuerfall je Kunde (Inland,
  EU-Reverse-Charge, Drittland) fließt in Beleg und DATEV-Konto ein; Export als PDF, CSV,
  DATEV-Buchungsstapel oder **Rechnungsentwurf nach lexoffice/sevDesk** (`BILLING_PUSH_SECRET`,
  je Lauf höchstens einmal übertragen)
- Monatsbericht (PDF je Kunde, „Alle als ZIP“, auf Wunsch automatisch versendet); im Kundenportal
  (siehe unten) freigebbar, zusammen mit den Wartungsnachweisen aus runbooks
- Kunden kommen aus dem zentralen Kundenstamm; ein dort gelöschter Kunde verschwindet mit all
  seinen Tickets, Verträgen und Zeiteinträgen aus tickets (Papierkorb, nach 30 Tagen endgültig);
  ein endgültig gelöschter Ansprechpartner wird auch in Tickets zu „Ehemaliger Kontakt“
  (`CONTACT_SCRUB_SECRET`)

**Öffentliche/kundenseitige Teile:** Meldeformular `https://tickets.<domain>/f/<token>` (gibt nur
Kundenname und Markenname preis; Melder erhält die Ticketnummer), Statusseite
`https://tickets.<domain>/t/<token>` (Ticketstatus als Wort, eigene Meldung, öffentliche
Kommentare, eigene Antwort — ohne Login und ohne interne Details).

**Benötigte Fremddienste:** keine für den Kernbetrieb. `TICKETS_SMTP_*` optional für
Bestätigungs-/Lösungs-/Antwortmails, `TICKETS_IMAP_*` optional für den E-Mail-Eingang,
`ANTHROPIC_API_KEY` optional für den Assistenten; lexoffice- oder sevDesk-API-Schlüssel (hinterlegt
in settings, siehe unten) optional für den Rechnungs-Push, sonst läuft die Vorlage im Demo-Modus.

**Vergleichbare Produkte:** Ticketing-Kern von Autotask, HaloPSA, Atera, Syncro, ConnectWise PSA,
NinjaOne Ticketing; eigenständige Systeme wie Zammad oder Freshservice.

**Nicht enthalten:** keine Geschäftszeiten-Kalender (Kalenderstunden) für SLA-Fristen, kein
E-Mail-Postfach mit IDLE/Push (ein Abruf alle 60 Sekunden), keine Verschlüsselung/Signatur der
E-Mails, keine eigene Rechnungserstellung — der PDF-Leistungsnachweis, der Rechnungsexport und der
lexoffice-/sevDesk-Push sind nur Entwurf/Vorlage dafür, Rechnungsnummer und Versand bleiben Sache
des Buchhaltungssystems. Die Übertragung nach lexoffice/sevDesk ist bisher nur im Demo-Modus
getestet, nicht gegen echte Sandbox-Zugänge.

---

## runbooks — Prozessvorlagen und Durchläufe mit Nachweis

**Einzeiler:** Wiederkehrende Abläufe (Mitarbeiter-On-/Offboarding, Neukunden-Aufnahme,
Serverwartung, Notfallübung) als versionierte Checklisten-Vorlagen, je Fall als Durchlauf mit
Zeitstempel, Person und druckbarem Nachweis.

**Für wen:** Techniker und Service Desk (abarbeiten), Teamleitung (Übersicht, Vorlagen). Rechte
über Rollen (Durchläufe starten/abarbeiten, abgeschlossene wieder öffnen, Wartungsnachweise im
Kundenportal freigeben, Vorlagen/Zeitpläne, Protokoll).

**Kernfunktionen**
- Vorlagen mit Schritten (Titel, Beschreibung, Rolle, geschätzte Minuten, Pflicht-Schalter),
  Tastatursteuerung im Editor, Duplizieren, Archivieren, Versionshistorie
- Schritte mit **Formularfeldern** (Text, Zahl, Ja/Nein, Auswahl, Datum, Datei bis 10 MB),
  **Bedingungen** („nur zeigen, wenn Feld X = Y“) und einer **Gruppe**, die den Schritt allein
  bearbeiten darf
- Durchläufe je Vorlage, Kunde, Betreff, Zuständigem und Fälligkeitsdatum; Schritte abhaken,
  Notizen je Schritt, Pflichtschritte nur mit Begründung überspringbar
- Automatischer Status offen → in Arbeit → erledigt; Abbrechen/Wiederaufnehmen; Überfällig-Logik
- **Zeitplan** je Vorlage (wöchentlich/monatlich/vierteljährlich/jährlich) legt Durchläufe von
  selbst an; **Regel „Ticket-Kategorie → Vorlage“** schlägt beim passenden Ticket vor, ein Runbook
  zu starten, und meldet Beginn/Abschluss/Abbruch als internen Kommentar zurück ins Ticket
  (`TICKETS_RUNBOOKS_SECRET`); ein Notfallübungs-Durchlauf verlinkt zur Übung im Notfallhandbuch
- Übersicht mit Kacheln Offen / In Arbeit / Überfällig / Erledigt, „Meine Durchläufe“, offene
  Durchläufe je Zuständigem; Filter nach Status, Kunde, Zuständigem, Vorlage, Quelle, Freitext;
  Massenaktionen (zuweisen, Frist setzen, mit Begründung abbrechen) und CSV-Export
- Erinnerung in der Glocke/„Heute“ (fällig in 24 h) und optional per Mail (morgen fällig/überfällig)
- Nachweis-Druck: Kopf mit Kunde/Betreff/Vorlagenversion/Quelle, Tabelle Schritt/Status/Wer/Wann/
  Notiz/Feldwerte/Dateien (mit Prüfsumme), Unterschriftszeilen; Wartungsnachweise erledigter
  Durchläufe im Kundenportal freigebbar
- Durchlauf kopiert die Vorlage — spätere Vorlagenänderungen ändern laufende Durchläufe nicht

**Öffentliche/kundenseitige Teile:** keine (Wartungsnachweise nur über das Kundenportal, siehe dort).

**Benötigte Fremddienste:** keine.

**Vergleichbare Produkte:** Hudu Processes, IT Glue Checklists/Runbooks, CIPP-Offboarding-Assistent.

**Nicht enthalten:** keine echten Schritt-**Abhängigkeiten** (nur „zeigen, wenn …“-Bedingungen,
keine Reihenfolgeverkettung) oder Unteraufgaben, keine serverseitige PDF-Erzeugung (Browser-Druck),
keine Rechte je Kunde.

---

## emergency — IT-Notfallhandbuch und Notfallkarte

**Einzeiler:** Je Kunde Ansprechpartner in Anrufreihenfolge, kritische Systeme mit
Wiederanlaufplan, Geschäftsprozesse mit Ausfalltoleranz, Meldepflichten mit Fristen und
Sofortmaßnahmen je Szenario, angelehnt an BSI-Standard 200-4 und NIS2; daraus eine einseitige
Notfallkarte (A4 oder DIN lang) und ein mehrseitiges Handbuch zum Ausdrucken oder als PDF.

**Für wen:** Techniker und Vertrieb (pflegen, drucken, freigeben). Der Endkunde bekommt die
Druckstücke, mit Portalzugang zusätzlich Notfallkarte und Handbuch-PDF im Kundenportal.

**Kernfunktionen**
- Kontakte mit Rolle, Hauptkontakt, Bereitschaft; Reihenfolge = Anrufreihenfolge. Aus dem eigenen
  Mitarbeiterprofil übernommene Kollegenkontakte werden geschwärzt, sobald die Person ihre
  Einwilligung zurückzieht — nichts wird stillschweigend weiterverteilt
- Systeme mit Kritikalität, Standort, Abhängigkeiten, Wiederanlaufschritten, RTO/RPO,
  Sicherungsintervall und -ort; Reihenfolge = Wiederanlauf-Reihenfolge, mit Vorschlag aus den
  Geschäftsprozessen
- **Geschäftsprozesse** (Business-Impact-Analyse „light“): MTPD, RTO-/RPO-Ziel, Schadensstufen,
  Notbetrieb ohne IT; Widerspruch, wenn ein System die Toleranz eines Prozesses überschreitet
- **Meldepflichten**: Einstufung je Kunde (NIS2, KRITIS, Datenschutz-Aufsicht, Cyberversicherung)
  und eine Meldepflicht-Matrix (DSGVO Art. 33/34, § 32 BSIG, Versicherung) — mit Hinweis „keine
  Rechtsberatung“ überall
- **Alarmierungsstufen** Störung/Notfall/Krise mit Kriterien, „Wer ruft aus“ und
  Alarmierungskette aus den Kontakten; Szenarien Ransomware, Stromausfall, Internetausfall,
  Datenverlust per Knopfdruck als Vorlage, je Kunde anpassbar
- **Übungen** mit Ergebnis und Maßnahmen, wahlweise als runbooks-Durchlauf abarbeitbar
- **Vorfall-Modus**: aus einem in doku gemeldeten Sicherheitsvorfall startet eine Fristen-Uhr je
  Meldepflicht mit Restzeit, Protokollierung (wer, wann, an wen, Aktenzeichen) und Anzeige in
  „Heute“/Glocke, solange eine Frist offen ist (`EMERGENCY_INCIDENT_SECRET`); Vorfälle ohne Gerät
  lassen sich auch direkt erfassen
- Handbuch-Metadaten und **Freigabe**: Freigeben schreibt den Stand als neue Version (1.0, 2.0 …)
  fest, ältere Fassungen bleiben als PDF abrufbar; „geändert seit Freigabe“ zeigt, wenn seither
  etwas geändert wurde
- Vollständigkeits-Prüfliste (13 Punkte) mit Prozent und Wort („vollständig“/„lückenhaft“) in
  der Kundenliste
- Änderungsprotokoll je Speichervorgang (Person, Zusammenfassung), als Anhang im Handbuch
- **„Aus doku übernehmen“**: holt Ansprechpartner, kritische Systeme, Firewall, Internetanschluss,
  Backup, M365 und Dienstleister aus der Dokumentation (nie Passwörter), als Vorschau zum Abhaken;
  ein Gerät im Handbuch zeigt umgekehrt in seiner Geräteakte die Karte „Notfallplan“
- Notfallkarte mit fünf festen Verhaltensschritten und großer Anrufliste; Druck schwarz-weiß,
  Rot nur für „Sofort anrufen“

**Öffentliche/kundenseitige Teile:** keine eigene Web-Ansicht; Ausgabe als Druck/PDF über den
Browser, dazu die freigegebene Notfallkarte und das Handbuch-PDF im Kundenportal (für Kontakte mit
Zugang zu allen Tickets).

**Benötigte Fremddienste:** keine.

**Vergleichbare Produkte:** BSI IT-Notfallkarte und IHK-Muster-Notfallplan (Vorlagen);
Systemhäuser bieten die Erstellung als Dienstleistung an. Kein direktes Softwareprodukt bekannt.

**Nicht enthalten:** keine serverseitige PDF-Erzeugung außerhalb des Browser-Drucks, keine
automatische Erinnerung außer der monatlichen Sammelmail für fällige Prüfungen/Übungen, kein
Import/Export außer JSON-API. Die Meldepflicht-Fristen sind eine sachliche Orientierung, keine
Rechtsberatung.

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
- Alarm kann von selbst ein Ticket in tickets anlegen (`TICKETS_ALERTS_SECRET`, je Monitor
  ein-/ausschaltbar); Rechte über Rollen (Alarme quittieren, Monitore, Wartungsfenster,
  Statusseiten, Alarmregeln)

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
- Verwaltungs-UI: Kunde anlegen (Kürzel, Bezeichnung, eigene Kundendomain, optionales Passwort ab
  12 Zeichen), ZIP-Veröffentlichung, Liste bestehender Kunden, Link kopieren, Protokoll
- Auslieferung unter Wildcard-Subdomain mit On-Demand-TLS; Kundensites werden nicht mit
  `noindex` versehen (öffentliche Websites); eigene `404.html` je Site wird mit Status 404 geliefert
- Passwortschutz mit scrypt-Hash, Fehlversuchs-Drossel und `no-store` für geschützte Inhalte
- **Kontaktformular-Postfach**: Nachrichten aus dem Kontaktformular einer Website liegen 90 Tage
  im Postfach — auch wenn der zentrale Mail-Konnektor gerade ausfällt
- **Papierkorb**: Löschen verschiebt eine Website 30 Tage in den Papierkorb (wiederherstellbar,
  solange Adresse und Domain frei sind)
- Dateien liegen auf dem Host unter `/opt/client-sites/<kunde>/`, im Backup enthalten

**Öffentliche/kundenseitige Teile:** die Websites selbst.

**Benötigte Fremddienste:** keine. Voraussetzung: zusätzlicher Wildcard-DNS-Eintrag
`*.sites.<domain>`.

**Vergleichbare Produkte:** in der Konkurrenzanalyse nicht betrachtet (vorhandenes Modul).

**Nicht enthalten:** kein Datei-Upload in der Oberfläche — Website-Dateien kommen per
Serverzugriff auf den Host; kein Baukasten, kein CMS.

---

## profile — „Mein Konto“ der eigenen Mitarbeiter

**Einzeiler:** Jeder angemeldete Nutzer pflegt Adresse, Telefonnummern (die das SSO nicht
speichert), seine Benachrichtigungen, Sicherheit, Abwesenheit/Vertretung und Einwilligungen, und
erhält eine Visitenkarte mit vCard-QR.

**Für wen:** alle Mitarbeiter des Systemhauses.

**Kernfunktionen**
- Felder Straße, PLZ, Ort, Telefon, Mobil (Name und E-Mail kommen aus dem SSO); Speichern per
  Formular
- **Benachrichtigungen** je Ereignis, getrennt nach E-Mail und „In der App“ (Posteingang der
  Glocke) — an anderer Stelle in settings gepflegt, aber von hier verlinkt
- **Sicherheit**: letzte Anmeldung, Links zu Passwort ändern, zweitem Faktor und aktiven Sitzungen
- **Abwesenheit und Vertretung**: hinterlegt einen Vertretungshinweis beim Zuweisen von Tickets
- **Einwilligungen**: für die eigene Ticket-Signatur (`{{techniker.name|email|telefon|mobil}}`)
  und dafür, als Kontakt im Notfallhandbuch eines Kunden zu erscheinen — wird sie zurückgezogen,
  schwärzt emergency die Nummer sofort
- „Meine Visitenkarte“ mit vCard-QR-Code, druckbar
- Erreichbar über das Kontomenü jeder App („Profil bearbeiten“)

**Öffentliche/kundenseitige Teile:** keine.

**Benötigte Fremddienste:** keine.

**Vergleichbare Produkte:** nicht zutreffend (Hilfsmodul).

**Nicht enthalten:** keine Verzeichnisansicht aller Kollegen, keine Dashboard-Kachel, kein
Abgleich mit Authentik-Feldern.

---

## settings — Einstellungen für den ganzen Stack

**Einzeiler:** Die eine Stelle, an der ein Administrator einrichtet, was alle Module gemeinsam
nutzen: Firmendaten, E-Mail-Konnektor (Versand und Eingang), Benutzer & Rechte, Rollen,
Microsoft 365 und Buchhaltungs-Anbindung; jeder Nutzer pflegt hier seine eigenen
Benachrichtigungen.

**Für wen:** alle Nutzer (Reiter „Mein Konto“), Administratoren (alles Übrige).

**Kernfunktionen**
- **Unternehmen**: Firmenname, Anschrift, Kontakt, Öffnungszeiten, Logo — erscheint in allen PDFs
  und Druckansichten
- **E-Mail-Konnektor**: SMTP/IMAP oder Microsoft 365, ein Konnektor für Service Desk, Monitoring,
  Dateiversand, Kundenportal, Einladungen; Geheimnisse verschlüsselt gespeichert, mit
  Schlüsselrotation und Selbsttest beim Start; DMARC-Auswertung
- **Benutzer & Rechte**: Nutzer einladen (Link zum Passwortsetzen), App-Zugänge, Passwort
  zurücksetzen, deaktivieren — über die Authentik-API
- **Rollen**: Rechte-Katalog je App als Kippschalter, mitgelieferte Vorlagen (Techniker, Techniker
  mit RMM-Vollzugriff, Werkstatt, Buchhaltung, Azubi, Nur lesen) zum Anpassen oder Kopieren;
  Standard-Rolle für Nutzer ohne Rolle
- **Abrechnung**: Exportvorlagen (DATEV-Buchungsstapel, CSV, PDF-Beleg) und die API-Schlüssel für
  lexoffice/sevDesk (maskiert, nie wieder angezeigt); ohne Schlüssel läuft eine Vorlage im
  Demo-Modus
- **Microsoft 365**: eine mandantenfähige App-Registrierung im eigenen Tenant, je Kunde eine
  Zustimmung; liefert doku einen normalisierten, nur lesenden Schnappschuss
- Protokoll aller Änderungen an Einstellungen, Konnektor, Benutzern und Rollen

**Öffentliche/kundenseitige Teile:** keine (löst aber Mails an Kunden aus: Kundenportal-
Anmeldelinks, Ticket-Antworthinweise, Einladungen).

**Benötigte Fremddienste:** keine für den Kernbetrieb. Optional: der gewählte Mailserver oder
Microsoft 365 für den Konnektor, lexoffice/sevDesk für die Abrechnung, Microsoft Entra ID für den
M365-Abgleich.

**Vergleichbare Produkte:** nicht zutreffend (Querschnittsmodul, keine eigenständige Kategorie im
PSA-/RMM-Markt).

**Nicht enthalten:** kein „Passwort vergessen“ auf der Anmeldeseite (Zurücksetzen läuft über den
Administrator), kein Löschen von Benutzern aus der Oberfläche, Mailversand über Microsoft 365 auf
rund 3 MB je Mail begrenzt.

---

## portal — Kundenportal

**Einzeiler:** Ansprechpartner der betreuten Firmen sehen ihre Tickets, melden neue, antworten,
bestätigen die Lösung und bewerten sie, sehen freigegebene Anleitungen, ihre Notfallkarte und
Berichte — angemeldet per Magic-Link statt Passwort, ohne eigenes Authentik-Konto.

**Für wen:** freigeschaltete Ansprechpartner von Kunden mit eingeschaltetem Kundenportal. Portal
ist je Kunde standardmäßig aus, jeder Kontakt hat standardmäßig keinen Zugang — beides schaltet ein
Techniker gezielt im zentralen Kundenstamm (customers) ein.

**Kernfunktionen**
- Anmeldung per E-Mail-Adresse: ein 15 Minuten gültiger Einmal-Link, an den Browser gebunden, in
  dem er angefordert wurde; ein 6-stelliger Code für den Fall, dass die Mail auf einem anderen
  Gerät gelesen wird
- **Vorgänge**: Ticketliste (offen/erledigt/alle, Suche, Filter), neues Ticket mit Dateien,
  antworten mit Dateianhang; „Problem ist behoben“/„Besteht weiter“, offene Anliegen selbst
  schließen, Bewertung 1–5 mit Kommentar
- **Anleitungen**: von know freigegebene Anleitungen und Handbuchkapitel, mit PDF
- **IT-Notfall**: freigegebene Notfallkarte und Notfallhandbuch-PDF (nur mit Zugang zu allen
  Tickets)
- **Berichte & Nachweise**: Monatsberichte aus tickets, Wartungsnachweise aus runbooks, als PDF
  (nur mit Zugang zu allen Tickets)
- **Mein Profil**: Name, Telefon, Mobil, Mail-Benachrichtigungen an/aus
- Zugang je Kontakt „kein / eigene Tickets / alle Tickets“; nur Tickets ab dem Einschalt-Zeitpunkt
  sichtbar (kein rückwirkender Zugriff auf den alten Verlauf ohne gezielte Freigabe); automatische
  Abmeldung nach Inaktivität, „Auf allen Geräten abmelden“
- DSGVO: Löschung eines Ansprechpartners im Kundenstamm entwertet sofort alle Portal-Sitzungen und
  pseudonymisiert sein Prüfprotokoll; Auskunft je Kontakt als CSV in der Kundenakte

**Öffentliche/kundenseitige Teile:** die gesamte App — `https://portal.<domain>`, ohne SSO, mit
eigenem Anmeldeweg für Kunden.

**Benötigte Fremddienste:** der eingerichtete E-Mail-Konnektor (settings) für Anmeldelinks und
Benachrichtigungen; sonst keine.

**Vergleichbare Produkte:** die Kundenportal-Bausteine von HaloPSA, Autotask oder ConnectWise PSA.

**Nicht enthalten:** kein zweiter Faktor (Passkey/TOTP) in dieser Version, kein Virenscan der
Uploads (strenge Typliste stattdessen), kein Ersatz für das offene Meldeformular (`/f/<token>`)
oder den öffentlichen Statuslink (`/t/<token>`) in tickets — beide bleiben unverändert für alle
ohne Portal-Zugang bestehen. Go-Live-Gate: ZAP-Baseline und Playwright-Abnahme bestanden; ein
überwachtes Sicherheitspostfach und ein Magic-Link-Test mit echtem Testkontakt stehen noch aus.

---

## Querschnitt: Dashboard, SSO, Rollen, Glocke, Assistent

- **Dashboard** (`https://<domain>`): Kachelübersicht mit Suche und „Zuletzt verwendet“, Kontomenü
  mit Profil, Passwort ändern, Admin-Panel (nur Superuser), Abmelden. Kacheln werden nicht nach
  Gruppenrechten gefiltert; ein Nutzer ohne Recht sieht die Kachel und wird vom SSO abgewiesen.
- **SSO (Authentik)**: ein Login für alle Module außer dem Kundenportal, MFA (TOTP) beim ersten
  Login erzwungen, Brute-Force-Schutz, gestaltete Anmeldeseite in der eigenen Marke. Gruppen
  `admins` (alles) und `tool-<modul>` (Zugang zu einem Modul) regeln, wer eine App überhaupt
  öffnen darf.
- **Rollen** (seit 2026-09-25, Einstellungen → Rollen): regeln, was ein Nutzer *innerhalb* einer
  App darf — feiner als die alten Gruppen, serverseitig geprüft, für praktisch jede App mit
  eigenem Datenbestand (doku inkl. RMM und Fernsteuerung, tickets, customers, know, runbooks,
  emergency, status, lookup, go, share, pass). Nutzer ohne eigene Rolle bekommen die anpassbare
  Standard-Rolle; seit dem 26.09 zählen Zugangsdaten sehen/ändern und „Alles exportieren“ in doku
  nicht mehr dazu.
- **Benachrichtigungs-Glocke** in jeder App: „Heute“ (was quer über alle Module fällig oder
  überfällig ist — SLA-Fristen, Lizenzen, RMM-/Monitoring-Alarme, Runbook-Durchläufe, fällige
  Prüfungen) und „Posteingang“ (persönliche Meldungen); je Ereignis getrennt einstellbar für Mail
  und Posteingang (Einstellungen → Mein Konto).
- **KI-Assistent-Widget** in allen Modulen außer know (know hat einen eigenen): schlägt Aktionen
  vor, führt sie erst nach Bestätigung aus. Braucht `ANTHROPIC_API_KEY`; ohne Schlüssel meldet
  es sich als nicht verfügbar.
- **Fernsteuerung**: MeshCentral als eigener Dienst hinter `remote.<domain>`, aus der
  Geräteakte in doku heraus geöffnet (siehe dort) — keine eigenständige Oberfläche für Techniker.

---

## Modul × Fremddienst × Datenhaltung × öffentlich erreichbar

Datenhaltung: PG = eigene Postgres-Datenbank, SQ = SQLite im Docker-Volume, F = Dateien im Volume,
– = zustandslos. „Optional“ heißt: ohne den Schlüssel läuft das Modul, nur die genannte Funktion fehlt.

| Modul | Fremddienst (optional) | Was dorthin geht | Datenhaltung | Öffentlich erreichbar |
|---|---|---|---|---|
| customers | keine | – | SQ | nein |
| doku | Anthropic, Microsoft 365 (über settings) | Chatnachricht + sichtbarer Kontext (nur Assistent); M365-Zugriffstoken bleiben in settings | PG + F (Uploads) | nein (Agent-API für eigene Agenten, MeshCentral für Fernsteuerung) |
| tickets | SMTP, lexoffice/sevDesk (über settings) | Ticketnummer/Betreff an Melder; Rechnungsentwurf (Kunde, Positionen, Beträge) an das Buchhaltungssystem | SQ | Meldeformular `/f/<token>`, Statusseite `/t/<token>` |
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
| settings | SMTP/Microsoft 365, Microsoft Entra ID, lexoffice/sevDesk | Mailinhalte über den gewählten Konnektor; Verzeichnisdaten (Name, Adresse, Anmeldezeit) aus verbundenen Kunden-Tenants; Rechnungspositionen ans Buchhaltungssystem | SQ | nein |
| portal | keine (nutzt den Konnektor von settings) | – | SQ | die gesamte App, eigener Anmeldeweg ohne SSO |
| Dashboard / SSO | keine (Let's Encrypt nur Domainnamen) | – | PG (Authentik) | Anmeldeseite |
| remote (Fernsteuerung) | keine | – | eigenes Volume (MeshCentral-Datenbank, Zertifikate, Sitzungsaufzeichnungen) | nur über einen befristeten Einmal-Link aus doku |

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
werden drei fiktive Beispielkunden in 13 Modulen eingespielt (idempotent, für Vorführungen; jedes
Modul mit eigenem Datenbestand hat ein `seed-demo.js`, `--dry-run`/`--help`).
Der Installer ist mit 95 Funktionstests abgedeckt; ein dokumentierter Probelauf auf einem
frischen Server steht noch aus.

**Updates:** `./update.sh` legt ein Backup an, holt den neuen Stand, baut nur geänderte Dienste
neu, wendet Blueprints erneut an und prüft die Gesundheit aller Container. Ein Versionsschema
mit Tags ist vorgesehen (siehe `CHANGELOG.md`), Auslieferungsweg (Spiegel-Repo, Tarball oder
Registry) ist noch festzulegen.

**Backup:** täglich 03:15 Uhr alle Volumes, Host-Verzeichnisse, Datenbanken und Konfiguration
nach `/opt/backups/`, 14 Tage Aufbewahrung, monatlicher automatischer Restore-Test. Seit 26.09
zusätzlich eine **Off-Site-Kopie**: ein Rechner außerhalb des Servers holt GPG-verschlüsselt das
jüngste Nachtbackup ab (Pull, erzwungener SSH-Befehl, Hash-Bestätigung); als nächster
Ausbauschritt empfiehlt sich eine zweite, unabhängige Kopie (z. B. Storage Box) neben dem ersten
Abholrechner. Der Verschlüsselungsschlüssel von doku steht nur in `.env` — ohne diese Datei sind
die Zugangsdaten unwiederbringlich.

**SSO/MFA/Rollen:** Authentik als zentrale Anmeldung für alle Module außer dem Kundenportal, MFA
(Authenticator-App) für jeden Nutzer erzwungen, Brute-Force-Sperre, Anmeldeseite in eigener Marke.
App-Zugang über Gruppen im Authentik-Admin, feinere Rechte innerhalb einer App über **Rollen**
(Einstellungen → Rollen, seit 25.09). Das **Kundenportal** ist ein zweiter, separater Nutzerkreis
für Endkunden ohne Authentik-Konto (Magic-Link je Ansprechpartner, siehe Modul portal). Passwort-
Reset per E-Mail ist für Mitarbeiter nicht eingerichtet — ein Reset läuft über den Administrator.

**Branding:** Domain, Name, Wortmarke und Slogan in `.env`; Logo, Favicon und Akzentfarbe als
Dateien unter `shared/branding/`. Änderungen wirken sofort bzw. nach `docker compose up -d`.
