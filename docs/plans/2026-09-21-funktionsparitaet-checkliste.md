# Funktionsparität-Checkliste: doku, tickets, Kundenstamm vs. Marktführer

Stand 2026-09-21. Kürzel: IG=IT Glue, HD=Hudu, PP=Passportal/Documentation Manager, ZM=Zammad, HP=HaloPSA, FS=Freshservice/Freshdesk, AT=Autotask PSA, ATR=Atera. „haben wir" bezieht sich auf den in der Aufgabenstellung beschriebenen Ist-/Heute-Stand von emha.app, nicht auf Codeprüfung.

## 1. doku vs. IT Glue / Hudu / Passportal

| Funktion | wer hat sie | haben wir | Nutzen | Aufwand | MVP |
|---|---|---|---|---|---|
| CMDB Standorte/Racks/Geräte | IG,HD,PP | ja | hoch | – | vorhanden |
| Netze/VLANs/WLANs | IG,HD,PP | ja | hoch | – | vorhanden |
| Verschlüsselter Zugangsdaten-Tresor | IG,HD,PP | ja | hoch | – | vorhanden (AES-256-GCM, maskiert) |
| Lizenzverwaltung | IG,HD,PP | ja | mittel | – | vorhanden |
| Notizen/Tags | IG,HD,PP | ja | mittel | – | vorhanden |
| Gerätevorlagen (flexible Assets) | IG,HD | ja | hoch | – | vorhanden |
| Anhänge | IG,HD,PP | ja | mittel | – | vorhanden |
| RMM-Agent: Inventar/Metriken/Checks/Alerts/Gruppen | IG,HD | ja | hoch | – | vorhanden |
| Sync-Vorschläge RMM→CMDB | IG,HD | ja | hoch | – | vorhanden |
| Soft-Delete | IG,HD | ja | mittel | – | vorhanden |
| Globale Suche | IG,HD,PP | ja | hoch | – | vorhanden |
| Kundendokumente in Markdown | IG,HD,PP | ja (heute) | hoch | – | wird heute ergänzt |
| Passwort-Rotation (automatisiert) | PP,IG | nein | hoch | M | geplanter Rotations-Job je Zugangsdatensatz mit Ziel-System-Webhook |
| Passwort-Audit-Trail (wer sah/änderte was, wann) | IG | teilweise | hoch | S | Access-Log-Tabelle je Zugangsdatensatz, Anzeige im Detail-Tab |
| Visuelle Netzwerkdiagramme (Mermaid/Diagramm-Einbettung) | IG,HD | nein | hoch | M | Mermaid-Renderer im Notiz-/Netz-Editor, Quelltext in DB, SVG-Export |
| Visueller Rack-Builder (grafische Rack-Ansicht) | IG,HD,PP | teilweise | mittel | M | Canvas-Ansicht über bestehenden Rack-/HE-Datensätzen |
| Zwei-Wege-Relationship-Mapping zwischen Assets | IG,HD | teilweise | hoch | S | Verknüpfungstabelle Asset↔Asset mit Typ, beidseitige Anzeige |
| Dokumentbündel-Export je Kunde (Runbook-PDF) | IG,HD | nein | hoch | S | Auswahl von Assets/Dokumenten → PDF-Sammelexport pro Kunde |
| Kundenportal-Zugriff (read-only Selbstbedienung) | IG,HD,PP | nein | hoch | M | eingeschränkte Rolle mit Lesezugriff auf freigegebene Assets |
| Automatische Netzwerk-Discovery (SNMP) | IG | nein | hoch | L | Scan-Job im RMM-Agent, SNMPv2/v3, Vorschläge in Sync-Queue |
| Warranty-/Lifecycle-Ablauftracking mit Alarm | IG,HD | teilweise | mittel | S | Ablaufdatum-Feld am Gerät, Alarm-Job analog Lizenz-Ablauf |
| Dokumentversionierung/Änderungsverlauf | IG,HD,PP | teilweise | hoch | S | Versionstabelle für Markdown-Dokumente mit Diff-Ansicht |
| Dark-Web-/Leak-Monitoring für Zugangsdaten | PP | nein | niedrig | M | externe Leak-API periodisch gegen Benutzernamen prüfen |
| Compliance-/Risikobericht („unsichere Passwörter") | IG | nein | niedrig | S | Regelbasierter Report: Alter, Wiederverwendung, fehlende Rotation |

### Top 8 doku (priorisiert)

1. **Passwort-Audit-Trail (S)** – Access-Log-Tabelle pro Zugangsdatensatz (Aktion, Nutzer, Zeitpunkt), Anzeige als Tab im Zugangsdaten-Detail; Voraussetzung für Kundendaten-Sorgfalt bei echten Zugangsdaten.
2. **Relationship-Mapping zwischen Assets (S)** – generische `asset_relations`-Tabelle (from_id, to_id, typ, richtung), Anzeige „Verknüpfte Assets" im Geräte-/Netz-Detail, beidseitig gepflegt.
3. **Dokumentbündel-Export je Kunde (S)** – Mehrfachauswahl von Assets/Markdown-Dokumenten im Kunden-Cockpit, Server-seitiger PDF-Export (bestehende PDF-Lib aus convert/speak wiederverwenden).
4. **Dokumentversionierung für Markdown-Dokumente (S)** – `document_versions`-Tabelle mit Diff-Ansicht, direkt an das heute neue Markdown-Feature anschließen, bevor echte Kundendaten wachsen.
5. **Passwort-Rotation (M)** – Rotations-Job pro Zugangsdatensatz mit Ziel-System-Webhook (RDP/AD/Netzwerkgerät), Status „ausstehend/erledigt" im Zugangsdaten-Tab.
6. **Visuelle Netzwerkdiagramme (M)** – Mermaid-Textfeld je Netz-Objekt, Client-seitiges Rendering, Speicherung als Quelltext (kein Bild-Blob), Export als SVG.
7. **Kundenportal-Zugriff read-only (M)** – eigene Authentik-Gruppe „doku-portal-<kunde>", gefilterte Ansicht auf freigegebene Assets, deckt sich mit Whitelabel-Kundenportal-Bedarf.
8. **Automatische Netzwerk-Discovery per SNMP (L)** – Scan-Modul im bestehenden RMM-Agenten (SNMPv2/v3), Ergebnisse laufen über die vorhandene Sync-Vorschläge-Queue statt neuem UI.

## 2. tickets vs. Zammad / HaloPSA / Freshdesk/Freshservice / Autotask / Atera

| Funktion | wer hat sie | haben wir | Nutzen | Aufwand | MVP |
|---|---|---|---|---|---|
| SLA-Zeiten/Eskalation | ZM,HP,FS,AT | ja | hoch | – | vorhanden |
| Zeiterfassung | HP,AT,FS | ja | hoch | – | vorhanden |
| Verträge | HP,AT | ja | hoch | – | vorhanden |
| Leistungsnachweis | HP,AT | ja | hoch | – | vorhanden |
| Meldeformular (Ticket ohne Login) | ZM,FS,ATR | ja | hoch | – | vorhanden |
| Tags | ZM,FD,HP | ja (heute) | mittel | – | wird heute ergänzt |
| Kategorien | ZM,HP,FS,AT | ja (heute) | hoch | – | wird heute ergänzt |
| Ticket-Vorlagen | ZM,HP,FS,AT | ja (heute) | hoch | – | wird heute ergänzt |
| Checklisten je Ticket | HP,FS | ja (heute) | mittel | – | wird heute ergänzt |
| Anhänge | alle | ja (heute) | hoch | – | wird heute ergänzt |
| IMAP-Ticketeingang | ZM,FD,HP | ja (heute) | hoch | – | wird heute ergänzt |
| Antworten per E-Mail | ZM,FD,HP,FS | ja (heute) | hoch | – | wird heute ergänzt |
| Beobachter/Watcher | ZM,FD,HP | ja (heute) | mittel | – | wird heute ergänzt |
| Wissensdatenbank-Vorschläge im Ticket | ZM,FS | teilweise | hoch | S | Volltextsuche gegen know-Modul beim Erfassen, Vorschlagsliste im Formular |
| Asset-Verknüpfung Ticket↔CMDB-Gerät | AT,HP,FS | nein | hoch | S | Fremdschlüssel auf doku-Geräte-ID, Anzeige betroffener Assets im Ticket |
| Automatisierungs-/Workflow-Regeln | ZM,HP,FS,AT | teilweise | hoch | M | Regel-Engine: Bedingung (Kategorie/Priorität/Quelle) → Aktion (Zuweisung, Status, Notify) |
| Kunden-Self-Service-Portal (Verlauf/Status) | ZM,HP,FS,AT | teilweise | hoch | M | eigene Ansicht für Ansprechpartner: eigene/offene Tickets, Status, Nachricht anhängen |
| SLA-/Auslastungs-Dashboard | ZM,HP,FS,AT | teilweise | hoch | M | Aggregations-View: Erfüllungsquote, Reaktionszeit je Kunde/Team |
| Rechnungsexport aus Leistungsnachweis | HP,AT | teilweise | hoch | M | CSV/PDF-Export abrechenbarer Zeiten je Kunde/Zeitraum |
| KI-Ticketzusammenfassung/Antwortvorschlag | ZM,FS,ATR | nein | hoch | M | Assistant-Widget-Anbindung: Zusammenfassung bei Ticketöffnung, Antwortentwurf |
| Multi-Channel (Chat/Telefon-CTI/WhatsApp) | ZM,HP | nein | hoch | L | perspektivisch, hoher Integrationsaufwand (CTI/WhatsApp Business API) |
| Ticket-Merge | ZM,FD,HP | nein | mittel | S | Zusammenführen zweier Tickets inkl. Verlauf, Redirect alter ID |
| CSAT-Umfrage nach Abschluss | ZM,HP,FS | nein | mittel | S | Kurzumfrage per E-Mail-Link nach Status „gelöst", Ergebnis im Ticket |
| ITIL-Zusatzprozesse (Change/Problem/Genehmigung) | FS,ZM,HP | nein | niedrig | L | für Systemhaus-Kontext meist nachrangig |
| Mobile App | HP,FS,AT,ATR | nein | niedrig | L | nachrangig gegenüber Web-Responsive |

### Top 8 tickets (priorisiert)

1. **Wissensdatenbank-Vorschläge im Ticket (S)** – beim Erfassen Volltextsuche gegen know-Modul, Vorschlagsliste im Formular; nutzt vorhandene Suche, senkt Bearbeitungszeit sofort.
2. **Asset-Verknüpfung Ticket↔CMDB-Gerät (S)** – Fremdschlüssel auf doku-Geräte-ID (optional, Mandant-gefiltert), Anzeige betroffener Assets im Ticket-Detail; Kern eines echten PSA-Verbunds.
3. **Automatisierungs-/Workflow-Regeln (M)** – einfache Regel-Engine (Bedingung → Aktion) im Admin-Bereich, zuerst Auto-Zuweisung nach Kategorie/Kunde und Status-Eskalation bei SLA-Warnung.
4. **Kunden-Self-Service-Portal mit Verlauf (M)** – Meldeformular zu echtem Portal ausbauen: Ansprechpartner sieht eigene Tickets/Status, kann nachfragen; teilt sich Login mit geplantem doku-Kundenportal.
5. **SLA-/Auslastungs-Dashboard (M)** – aggregierte View über bestehende SLA-/Zeiterfassungsdaten, Filter je Kunde/Team, kein neues Datenmodell nötig.
6. **Rechnungsexport aus Leistungsnachweis (M)** – strukturierter CSV/PDF-Export abrechenbarer Positionen je Kunde/Zeitraum, Andockpunkt für Buchhaltungs-Schnittstelle.
7. **KI-Ticketzusammenfassung (M)** – Assistant-Widget im Ticket-Detail: Zusammenfassung des Verlaufs, Antwortentwurf zur Freigabe (kein Auto-Send).
8. **Multi-Channel-Einstieg über Chat (L)** – zunächst nur Chat-Widget (kein CTI/WhatsApp), Ticket aus Chat-Transkript erzeugen; größter Aufwand, daher zuletzt.

## 3. Kundenstamm/CRM vs. HaloPSA/Autotask-Kundenobjekte

| Funktion | wer hat sie | haben wir | Nutzen | Aufwand | MVP |
|---|---|---|---|---|---|
| Kunde (Company) | HP,AT | ja (heute) | hoch | – | wird heute ergänzt |
| Ansprechpartner (Contacts) | HP,AT | ja (heute) | hoch | – | wird heute ergänzt |
| Tags | HP,AT | ja (heute) | mittel | – | wird heute ergänzt |
| Cockpit/Kundenübersicht | HP,AT | ja (heute) | hoch | – | wird heute ergänzt |
| Standorte/Sites als CRM-Objekt unter Kunde | HP,AT | teilweise | hoch | S | doku-Standorte als Referenz im Kundenstamm verlinken statt duplizieren |
| Kontakt-Rollen (primär/technisch/kaufmännisch) | HP,AT | nein | mittel | S | Rollenfeld am Ansprechpartner, Filter in Cockpit/Ticket-Zuordnung |
| Aktivitäten-/Notizenverlauf je Kunde | HP,AT | nein | mittel | S | Zeitleiste über Tickets, Notizen, Vertragsänderungen im Cockpit |
| Benutzerdefinierte Felder je Kunde | HP,AT | nein | mittel | S | konfigurierbare Zusatzfelder (Branche, Vertragsart) |
| Kundenportal-Login für Ansprechpartner | HP,AT | teilweise | hoch | M | gemeinsam mit tickets-Self-Service-Portal umsetzen (ein Login) |
| Opportunities/Vertriebspipeline | HP,AT | nein | niedrig | M | für Systemhaus-Innensicht meist nachrangig, kein Sales-Fokus |

## Quellen

- https://www.itglue.com/features/
- https://www.itglue.com/features/flexible-assets/
- https://www.itglue.com/features/runbooks/
- https://www.itglue.com/networkglue/
- https://help.itglue.kaseya.com/help/Content/2-using/get-to-know-it-glue/introduction-to-flexible-assets.html
- https://hudu.com/key-features
- https://www.hudu.com/solutions/secure-password-management.html
- https://support.hudu.com/hc/en-us/articles/7718132777879-Password-Management
- https://www.n-able.com/products/passportal
- https://www.n-able.com/products/passportal/document-management
- https://www.n-able.com/products/passportal/password-manager
- https://zammad.com/en/product/features
- https://zammad.com/en/product/features/sla
- https://admin-docs.zammad.org/en/latest/manage/slas.html
- https://usehalo.com/halopsa/features/service-desk/
- https://www.usehalo.com/use/managed-service-providers
- https://www.visionary360.com/halopsa-part-2-customers-sites-users-and-assets-building-the-foundation/
- https://www.freshworks.com/freshservice/features/
- https://www.freshworks.com/freshservice/ticketing/
- https://support.freshdesk.com/support/solutions/articles/206811-replying-to-and-modifying-properties-of-tickets
- https://support.freshdesk.com/support/solutions/articles/196897-what-are-tags-how-can-i-add-merge-tags-
- https://www.datto.com/products/autotask-psa/
- https://www.datto.com/products/autotask-psa/features/
- https://www.autotask.net/help/content/3_Features/3_CRM/CRMLANDING.htm
- https://autotask.net/help/developerhelp/content/apis/rest/Entities/ContactsEntity.htm
- https://ww1.autotask.net/help/developerhelp/content/apis/rest/entities/ConfigurationItemsEntity.htm
- https://www.atera.com/features/
- https://www.atera.com/features/psa/
- https://www.atera.com/products/ticketing/
