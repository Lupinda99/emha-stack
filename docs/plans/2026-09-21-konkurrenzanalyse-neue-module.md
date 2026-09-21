# Konkurrenzanalyse: fehlende Module für emha.app (Stand 2026-09-21)

Ziel: Module, die MSP-Plattformen (NinjaOne, Atera, Syncro, Autotask/IT Glue, Hudu, ConnectWise, HaloPSA, Passportal/Keeper, ScalePad, Liongard, CIPP, Exclaimer/CodeTwo) und deutsche Systemhäuser üblich anbieten, uns aber fehlen. Ausgeklammert: Fernwartung, Patch-Management, Skript-Bibliothek (Masterplan).

## Befund in Kürze
Alle All-in-one-Anbieter (Atera, Syncro, HaloPSA, Autotask, ConnectWise, NinjaOne) haben einen PSA-Kern: **Ticketing + Zeiterfassung + Verträge/Abrechnung + Kundenportal** [1][2][3][4][5]. Wir haben Monitoring, Doku, KI und Werkzeuge, aber keinen Vorgangs- und Vertragskern. Das ist die größte Lücke. Zweite Lücke: standardisierte, wiederholbare **Prozesse** (Hudu Processes, IT Glue Checklists/Runbooks, CIPP-Offboarding) [6][7][8]. Dritte Lücke: **kundenfertige Berichte/QBR** und **Lebenszyklus** (ScalePad) [9]. Vierte: **Notfall/Compliance** (BSI-Notfallkarte, VVT), was deutsche Systemhäuser als Dienstleistung verkaufen [10][11].

## Vorschläge

### 1. `tickets` – Service Desk
- **Zweck:** Störungen und Anfragen je Kunde als Tickets mit Queue, Status, Priorität, SLA und E-Mail-Ein-/Ausgang. Alarme aus `status` und Checks aus `doku`/RMM werden zu Tickets.
- **Nutzen:** Ohne Ticketsystem ist kein Wartungsvertrag nachweisbar; jeder Konkurrent hat es als Kern (Atera, Syncro, HaloPSA, Autotask, NinjaOne, Zammad/Freshservice) [1][2][3][4][5][12].
- **Abgrenzung:** `status` alarmiert, `tickets` bearbeitet und dokumentiert; `know` liefert Lösungsartikel, die im Ticket verlinkt werden.
- **MVP:** Ticket CRUD mit Kunde/Kontakt/Gerät (Link auf doku); Queues, Status, Priorität; E-Mail-Eingang (IMAP-Polling) und Antworten per SMTP mit Thread-ID; interne Notizen vs. Kundenantworten; SLA-Timer (Reaktion/Lösung) mit Wartungsfenster-Pause; Zeiteinträge je Ticket (Basis für `contracts`); Webhook `status`→Ticket (dedupliziert je Alarm); KI-Assistent: Zusammenfassung, Antwortvorschlag, Kategorisierung.
- **Aufwand:** L – E-Mail-Threading, SLA-Logik, Rechte je Kunde; Datenmodell mittelgroß (tickets, comments, time_entries, sla_policies).
- **Risiken:** Postfach-Anbindung (IMAP/OAuth bei M365), Spam, E-Mail-Versand-Reputation; Mandantentrennung bei Kundenzugriff.

### 2. `contracts` – Verträge, Leistungsnachweise, Abrechnungsvorbereitung
- **Zweck:** Wartungs-/Managed-Service-Verträge je Kunde mit Vertragsart (Pauschale, Stundenkontingent, Gerätepauschale), Laufzeit und Kündigungsfrist; erzeugt monatliche Leistungsnachweise aus Zeiteinträgen und Gerätezahlen.
- **Nutzen:** Kernumsatz der Systemhäuser; Atera/Syncro/Halo/Autotask/ConnectWise bieten „contracts & billing“ [1][2][3][4][5]; deutsche Werkzeuge (c-entron ServiceBoard, Systemhaus.One, IT-CCS) betonen Vertrags-/Kontingentübersicht [13][14].
- **Abgrenzung:** `doku` kennt Lizenzen mit Ablauf; `contracts` kennt das kaufmännische Verhältnis. Keine Buchhaltung, nur Export (CSV/DATEV-nah, PDF).
- **MVP:** Vertragsarten mit Preis/Menge/Intervall; Kontingentstand (Stunden, Geld) mit Verbrauch aus `tickets`; automatische Mengenermittlung (Geräte aus RMM-Inventar, M365-Lizenzen später); Kündigungs-/Verlängerungsfristen mit Erinnerung; monatlicher Leistungsnachweis als PDF (Tickets, Zeiten, Änderungen); Rechnungsvorschlag als CSV/PDF; Historie/Versionen je Vertrag.
- **Aufwand:** M – meist CRUD + Berechnung + PDF; abhängig von `tickets` für Zeiten.
- **Risiken:** Rechtliche Anforderungen an Rechnungen (deshalb nur „Vorschlag“); Datenqualität der Gerätezahlen.

### 3. `portal` – Kundenportal
- **Zweck:** Eigener Bereich für Kundenkontakte (per Authentik-Gruppe je Kunde): Tickets öffnen und verfolgen, Statusseite, Verträge/Kontingente, freigegebene Doku-Artikel und Zugangsdaten, Berichte herunterladen.
- **Nutzen:** Atera, Syncro, HaloPSA, Hudu (External Sharing), IT Glue (MyGlue), Passportal bieten ein Kundenportal als Verkaufsargument [1][2][3][6][7][15].
- **Abgrenzung:** `status` hat öffentliche Statusseiten (ohne Login); `profile` ist Selbstservice für eigene Kontaktdaten. `portal` ist der authentifizierte Kundeneinstieg über alle Module.
- **MVP:** Kundenrolle in Authentik (Gruppe `customer-<kunde>`) + Policy; Startseite mit Ticketliste, Kontingent, offenen Ablaufterminen; Ticket anlegen/kommentieren (API von `tickets`); Freigabe-Flags in `doku`/`know` („im Portal sichtbar“); Download-Bereich für Leistungsnachweise/Berichte; Branding je Kunde (Logo, Farbe).
- **Aufwand:** M – Aggregation über bestehende APIs; Sorgfalt bei Mandantentrennung und Freigabe-Flags (doku enthält echte Kundendaten).
- **Risiken:** Rechtemodell (Kontakt darf nur eigenen Kunden sehen), zweite Nutzerklasse in Authentik, Support-Aufwand für Kundenlogins.

### 4. `runbooks` – Prozesse und Checklisten (On-/Offboarding)
- **Zweck:** Vorlagen für wiederkehrende Abläufe (Mitarbeiter-Ein-/Austritt, Server-Neuinstallation, Kundenaufnahme) mit Schritten, Verantwortlichen und Fälligkeit; Ausführung je Kunde als Lauf mit Fortschritt und Nachweis.
- **Nutzen:** Hudu Processes, IT Glue Checklists/Runbooks, CIPP-Offboarding-Wizard; deutsche Systemhäuser verkaufen On-/Offboarding als Prozessleistung [6][7][8][16].
- **Abgrenzung:** `know` beschreibt, `runbooks` führt aus und protokolliert; Läufe können aus `tickets` gestartet werden.
- **MVP:** Vorlagen mit Schritten (Text, Pflicht, Rolle, Fälligkeit relativ zum Start); Lauf je Kunde/Person/Gerät mit Abhaken, Zeitstempel, Bemerkung; Schrittarten: manuell, Link auf doku-Objekt, „Zugangsdaten übergeben“ (share-Link); Vorlagenbibliothek (Onboarding, Offboarding, Notfall-Erstmaßnahmen); Statuslink zum Mitlesen (Kunde, später `portal`); PDF-Nachweis nach Abschluss; KI-Vorschlag: Vorlage aus know-Artikel ableiten.
- **Aufwand:** S–M – reines CRUD mit Zustand, keine Fremd-APIs; Automatisierung (M365-Konto sperren) bewusst nicht im MVP.
- **Risiken:** Gering; Wert steigt erst mit späterer Automatisierung (CIPP-Anbindung).

### 5. `reports` – Kundenberichte, QBR und Lebenszyklus
- **Zweck:** Zusammenführung aller Module zu einem kundenfertigen Bericht (monatlich/quartalsweise): Verfügbarkeit, Tickets, Geräte nach Alter/Garantie/Betriebssystem, Ablauftermine, Empfehlungen und Budget. Enthält Lebenszyklus-Übersicht (Gerätealter, Garantieende, Ersatzplanung).
- **Nutzen:** ScalePad Lifecycle Manager (Hardware-Scorecards, QBR) [9], QBR Studio/Strategy Overview/vCIOToolbox [17]; ohne Bericht sieht der Kunde die Leistung nicht.
- **Abgrenzung:** `status`/`lookup` haben Einzelberichte; `reports` aggregiert kundenweit und bewertet (Ampel mit Zeichen/Wort).
- **MVP:** Berichtsvorlagen (Monatsbericht, QBR); Datenquellen: status, tickets, doku/RMM-Inventar, contracts; Gerätelebenszyklus mit Kaufdatum/Garantieende (Feld in doku ergänzen) und Ersatzempfehlung; Ampelbewertung + KI-Managementzusammenfassung; PDF-Export, Ablage für `portal`; geplanter Versand per E-Mail.
- **Aufwand:** M – Aggregation, Layout, PDF; Garantiedaten der Hersteller-APIs (Dell/Lenovo/HP) nur optional.
- **Risiken:** Hersteller-Garantie-APIs sind lizenz-/registrierungspflichtig; Berichtsqualität hängt an Datenpflege.

### 6. `emergency` – IT-Notfallhandbuch und Notfallkarte
- **Zweck:** Je Kunde ein generiertes Notfallhandbuch (Ansprechpartner, Eskalation, kritische Systeme, Wiederanlaufreihenfolge, Backup-Stand) plus druckbare Notfallkarte nach BSI-Muster; als Offline-PDF, versioniert und mit Aktualitätsprüfung.
- **Nutzen:** BSI stellt Notfallkarte und Handbuch-Vorlage bereit; Systemhäuser (z. B. masedo) verkaufen genau das als Dienstleistung [10]; deckt NIS2/Versicherungsanforderungen ab.
- **Abgrenzung:** Daten stammen aus `doku` (Standorte, Geräte, Kontakte, Zugangsdaten nur als Verweis); `emergency` erzeugt das gegliederte, kundenfertige Dokument und verwaltet Ausfüllfelder, die doku nicht hat (Wiederanlaufreihenfolge, Meldepflichten).
- **MVP:** Kapitelvorlage nach BSI 200-4-Anhang; Übernahme aus doku (Kontakte, Systeme, Netze) mit manuellen Ergänzungen; Notfallkarte (A4/A5) mit Rufnummer; Versionsstand + Erinnerung „älter als 6 Monate“; PDF-Export ohne Klartextpasswörter; Meldepflicht-Checkliste (DSGVO 72 h, NIS2).
- **Aufwand:** S – Vorlagenlogik + PDF; kaum neue Daten.
- **Risiken:** Vertraulichkeit des PDFs (Kennwortschutz, Ablage im `portal` nur nach Freigabe).

### 7. `awareness` – Phishing-Simulation und Schulungsnachweis (optional, später)
- **Zweck:** Kampagnen mit Phishing-Vorlagen an Kundenmitarbeiter, Klick-/Eingabe-Tracking, Aufklärungsseite, Schulungsnachweis.
- **Nutzen:** Standard-Zusatzdienst deutscher Systemhäuser (Securepoint Awareness Plus, SoSafe, KnowBe4) mit wiederkehrendem Umsatz [18].
- **Abgrenzung:** `go` liefert bereits Tracking-Pixel/Kurzlinks, die als Grundlage dienen.
- **MVP:** Kampagne je Kunde, Empfängerliste (CSV), Vorlagen, Versand per SMTP, Landingpage, Auswertung, Zertifikat.
- **Aufwand:** M; **Risiken:** hoch – Versand-Reputation, Domänen-Spoofing, Betriebsrat/DSGVO-Freigabe je Kunde, Missbrauchsgefahr. Deshalb nachrangig.

Nicht vorgeschlagen: M365-Verwaltung (CIPP existiert als OSS, Integration statt Nachbau), Signaturverwaltung (Exclaimer/CodeTwo brauchen Exchange-Transportregeln; Abhängigkeit von Graph-API zu groß), Nerdio (Azure-Nische), Domotz/Liongard (Netz-Discovery und Konfigdrift gehören in den RMM-Ausbau von `doku`), DSGVO-VVT (Fachjuristische Domäne mit etablierten Spezialtools [11]; eher als know-Vorlage).

## Bewertung Nutzen × Aufwand

| Modul | Nutzen | Aufwand | Abhängigkeiten | Rang |
|---|---|---|---|---|
| tickets | sehr hoch (Kern jeder PSA) | L | E-Mail-Ein/Ausgang, status-Webhook | 1 |
| runbooks | hoch | S–M | keine | 2 |
| contracts | hoch (Umsatz, Nachweis) | M | tickets (Zeiten), RMM-Inventar | 3 |
| reports | hoch (Kundenbindung) | M | status, tickets, doku, contracts | 4 |
| portal | hoch | M | tickets, contracts, Freigabe-Flags in doku/know | 5 |
| emergency | mittel–hoch (DE-spezifisch) | S | doku | 6 |
| awareness | mittel | M | SMTP-Reputation, DSGVO | 7 |

## Empfohlene Reihenfolge
1. **runbooks** – kleinster Aufwand, sofort verkaufbar (On-/Offboarding), keine Fremdabhängigkeiten; guter Testlauf für Kundenfreigabe-Flags.
2. **tickets** – größte Lücke; erst danach sind Zeiten, SLA-Nachweise und Alarm-Bearbeitung möglich. Iteration 1 ohne IMAP (nur Web + status-Webhook), Iteration 2 E-Mail.
3. **contracts** – baut auf Zeiteinträgen auf und liefert Leistungsnachweise; macht den Stack als Whitelabel-Produkt wirtschaftlich nutzbar.
4. **reports** oder **portal** – beide aggregieren; `reports` zuerst, wenn Kundenbindung/QBR wichtiger ist, `portal` zuerst, wenn Kunden Tickets selbst anlegen sollen. `emergency` ist ein guter S-Auftrag dazwischen.

## Quellen
1. Atera PSA/Contracts/Portal: https://www.atera.com/features/psa/ , https://www.atera.com/features/psa/flexible-contracts-and-billing/ , https://www.atera.com/features/psa/customer-portal/
2. Syncro PSA: https://syncromsp.com/psa/ , https://syncrosecure.com/for-msps/psa/
3. HaloPSA Features: https://usehalo.com/halopsa/features/ , https://usehalo.com/halopsa/features/billable-time-tracking/
4. Datto Autotask PSA: https://www.datto.com/products/autotask-psa/features/
5. ConnectWise PSA: https://www.connectwise.com/platform/psa , https://www.connectwise.com/platform/psa/help-desk ; NinjaOne Ticketing/Service Desk: https://www.ninjaone.com/docs/endpoint-management/ticketing/ , https://www.ninjaone.com/endpoint-management/it-service-desk/
6. Hudu Processes/Expirations/External Sharing: https://support.hudu.com/hc/en-us/articles/11420910999063-Key-Concepts , https://www.hudu.com/solutions/msp
7. IT Glue Checklists/Runbooks/MyGlue: https://www.itglue.com/features/checklists/ , https://www.itglue.com/features/runbooks/ , https://www.itglue.com/features/myglue/
8. CIPP (Offboarding-Wizard, Standards): https://docs.cipp.app/ , https://github.com/KelvinTegelaar/CIPP , https://standards.cipp.app/
9. ScalePad Lifecycle Manager: https://www.scalepad.com/lifecycle-manager , https://www.scalepad.com/lifecycle-manager/use-case/asset-lifecycle-management/
10. BSI IT-Notfallkarte: https://www.bsi.bund.de/DE/Themen/Unternehmen-und-Organisationen/Informationen-und-Empfehlungen/Empfehlungen-nach-Angriffszielen/Unternehmen-allgemein/IT-Notfallkarte/IT-Notfallkarte/it-notfallkarte_node.html ; Systemhaus-Beispiel: https://www.masedo.de/download/it-notfallkarte/ ; IHK-Muster: https://www.ihk-muenchen.de/de/Service/Digitalisierung/Informationssicherheit/Muster-IT-Notfallplan/
11. VVT/DSGVO-Software: https://www.proliance.ai/blog/dsgvo-it-dienstleister , https://externer-datenschutzbeauftragter-dresden.de/datenschutz/datenschutz-software/
12. Zammad: https://zammad.com/en/product/features ; Freshservice: https://www.freshworks.com/freshservice/features/
13. c-entron ServiceBoard Online: https://c-entron.de/service-board-online/ ; IT-CCS: https://it-ccs.de/
14. Systemhaus.One Vertragsverwaltung: https://systemhaus.one/vertragsverwaltung ; Wartungsvertrag-Planung: https://www.simpl.de/wissen/wie-plant-man-wartungsvertraege-fuer-it-systemhaeuser-effizient/
15. N-able Passportal (Client Portal, Doku): https://www.n-able.com/products/passportal , https://www.n-able.com/products/passportal/document-management ; Keeper MSP: https://www.keepersecurity.com/msp-password-manager.html
16. IT-Onboarding Systemhäuser: https://www.fm-systemhaus.de/blog/artikel/it-onboarding , https://www.ismslite.de/blog/user-lifecycle-management
17. QBR-Werkzeuge: https://qbrstudio.com/ , https://www.strategyoverview.com/features/vcio-software-qbr-automation-strategy-msp/ , https://vciotoolbox.com/
18. Awareness/Phishing: https://www.it-business.de/security-awareness-trainings-fuer-kmu-a-1091355/ , https://sosafe-awareness.com/products/phishing-simulations/ , https://mc-netzwerke.com/phishing-simulationen-zu-sensibilisierung-in-der-it-sicherheit
19. Weitere: Liongard CCDR https://www.liongard.com/ ; Domotz https://www.domotz.com/features.php ; Nerdio https://getnerdio.com/nerdio-manager/msp/ ; Exclaimer MSP https://exclaimer.com/partners/msp-reseller/ ; One-Time-Secret-Vergleich https://rallied.ai/blog/6-best-one-time-secret-sharing-tools-for-msps-and-it-teams/
