# emergency — IT-Notfallhandbuch und Notfallkarte

## Zweck

`emergency` hält je Kunde fest, wer im IT-Notfall in welcher Reihenfolge anzurufen ist, welche
Systeme kritisch sind und wie sie wieder anlaufen, und was bei Ransomware, Stromausfall,
Internetausfall oder Datenverlust sofort zu tun ist. Daraus entstehen zwei Druckstücke: die
einseitige **Notfallkarte** zum Aushängen (A4 oder DIN lang, große Schrift, angelehnt an das
BSI-Muster „IT-Notfallkarte“) und das mehrseitige **Notfallhandbuch** mit Wiederanlaufplan und
Änderungsprotokoll. Die Kundenliste ist ein Cache aus dem zentralen Kundenstamm (`customers`,
siehe `docs/module/customers.md`) — Name und Nummer kommen von dort, Adresse und interne Notizen
für die Karte bleiben app-eigen. Ohne konfigurierten Kundenstamm läuft emergency wie zuvor
eigenständig mit rein lokaler Kundenliste weiter.

## Für wen

- **Systemhaus-Techniker und Vertrieb** pflegen die Handbücher und drucken Karte und Handbuch für
  den Kunden.
- **Der Kunde** bekommt nur die Druckstücke; er hat keinen Zugang zur Anwendung.

Zugang: Authentik-Gruppe `tool-emergency` (Administratoren immer). Rechte aus den Rollen (Einstellungen → Rollen, seit 2026-09-26; Admins immer alles, Server prüft über `lib/permissions.js`, fail-closed bei nicht erreichbaren Einstellungen):
`emergency.bearbeiten`, `emergency.freigeben` (eigenes Recht, damit Bearbeiten und Freigeben
getrennt vergeben werden können) und `emergency.exportieren` (Notfallkarte, Handbuch-Druck, PDF);
ohne Rolle alle drei. Kunden anlegen/umbenennen braucht zusätzlich `customers.anlegen` bzw.
`customers.bearbeiten`. **Kunden löschen** dürfen nur Administratoren (Gruppe `admins`) — mit
angebundenem Kundenstamm ein Deaktivieren (Kunde wandert in dessen Papierkorb, siehe
„Papierkorb“), ohne Kundenstamm wie bisher inklusive aller Daten darunter.

## Erste Schritte

1. Anwendung öffnen, „Kunde anlegen“: mit angebundenem Kundenstamm zunächst nur Name (+ interne
   Notizen) — die Adresse pflegt man danach über „Kunde bearbeiten“ direkt in emergency (erscheint
   auf der Karte; der Kundenstamm synchronisiert sie nicht automatisch, siehe „Grenzen“). Ohne
   Kundenstamm wie bisher Name, Adresse und Notizen in einem Schritt.
2. Reiter **Kontakte**: mindestens zwei Kontakte, davon einer mit einer Rolle, die „Bereitschaft“
   enthält (z. B. „Systemhaus Bereitschaft“). Reihenfolge = Anrufreihenfolge auf der Karte,
   per Pfeiltasten hoch/runter. Ein Kontakt kann als Hauptkontakt markiert werden.
3. Reiter **Systeme**: kritische Systeme mit Kritikalität (hoch/mittel/niedrig), Standort,
   Abhängigkeiten, Wiederanlaufschritten (eine Zeile je Schritt), RTO/RPO, Sicherungsort.
   Reihenfolge = Wiederanlauf-Reihenfolge.
4. Reiter **Szenarien**: „Standard-Szenarien einfügen“ legt Ransomware, Stromausfall,
   Internetausfall und Datenverlust mit praxistauglichen Sofortmaßnahmen an; danach je Kunde
   anpassen oder eigene Szenarien (Hardwaredefekt, Sonstiges) ergänzen.
5. Reiter **Handbuch**: Version, „Gültig bis“, „Freigegeben durch“, letzte Prüfung („Heute
   geprüft“), Aufbewahrungsort der gedruckten Fassung, Einleitung für das Deckblatt. Die
   Vollständigkeits-Prüfliste zeigt, was noch fehlt.
6. „Ernstfall starten“ (Hauptknopf im Kundenkopf) öffnet die Notfallkarte am Bildschirm mit Fristen und Vorfall-Start, „Handbuch drucken“ (Mehr) die Druckansicht; dort „Drucken“ oder
   Strg+P. Die Karte gibt es als A4 (eine Seite) und DIN lang (Vorderseite Schritte,
   Rückseite Anrufliste — doppelseitig drucken).

## Funktionen

- **Kundenliste** mit Nummer aus dem Kundenstamm vor dem Namen, Vollständigkeit in Prozent und
  Wort („vollständig“/„lückenhaft“), letzter Prüfung und „Gültig bis“. In der Kundenakte verlinkt
  „Im Kundenstamm öffnen“ auf die zugehörige Kundenakte in `customers`.
- **Papierkorb**: ein im Kundenstamm gelöschter Kunde (`active = 0`) verschwindet aus emergency —
  Kundenliste, Vollständigkeits-Kennzahlen, Notfallkarte/Handbuch behandeln ihn wie nicht
  vorhanden. Direktaufrufe seiner Daten (Kundenakte, Kontakte, Systeme, Szenarien, Handbuch,
  Cockpit-Kachel) antworten mit 404 „Kunde im Papierkorb“. Unter „Inaktive anzeigen“ (Standard aus)
  erscheint er trotzdem als Minimal-Eintrag mit dem Wort „im Papierkorb“ und einem Link „Im
  Kundenstamm öffnen“ — Wiederherstellen passiert ausschließlich dort; der nächste Pull macht die
  Notfalldaten hier automatisch wieder sichtbar, sie waren die ganze Zeit in der Datenbank
  erhalten. Räumt der Kundenstamm den Papierkorb nach 30 Tagen endgültig aus, entfernt der nächste
  Pull über `adapter.purge()` (customers-sync.js) den Kunden und alle seine Kontakte, Systeme,
  Szenarien, Handbuch-Angaben und Protokollzeilen unwiderruflich.
- **Vollständigkeits-Prüfliste** (13 Punkte): mindestens zwei Kontakte; ein Bereitschaftskontakt;
  mindestens ein System mit Kritikalität „hoch“ und Wiederanlaufschritten; Szenarien Ransomware,
  Stromausfall und Internetausfall vorhanden; „Gültig bis“ in der Zukunft; Geschäftsprozess mit
  MTPD und Systemen; keine BIA-Widersprüche; Einstufung (NIS2 + Datenschutz-Aufsicht);
  Alarmierungskette für den Notfall; Übung in den letzten 12 Monaten; Freigabe aktuell. Die fünf
  emergency-tiefe-Punkte erscheinen nur, wenn der Aufrufer die Daten mitgibt (der Server tut es immer).
- **Änderungsprotokoll**: jeder Speichervorgang schreibt eine Zeile mit Person (aus dem
  Authentik-Namen) und Zusammenfassung („Kontakt „Hotline“ geändert“). Erscheint im Handbuch als
  Anhang (letzte 50 Einträge) und im Reiter Handbuch (letzte 200).
- **Notfallkarte**: fünf feste Verhaltensschritte („Ruhe bewahren“, „Vom Netz trennen, nicht
  ausschalten“, „Sofort anrufen“, „Festhalten“, „Kein Lösegeld“), Anrufliste mit großen
  Telefonnummern, Fußzeile mit Version/Stand/Gültig bis. Im Druck schwarz auf weiß, Rot nur
  für „Sofort anrufen“ — unabhängig vom gewählten Bildschirm-Thema.
- **Handbuch**: Deckblatt, statisches Inhaltsverzeichnis, Kontakte, Systeme mit Wiederanlaufplan
  (Übersichtstabelle plus Detailblock je System), Szenarien (Sofortmaßnahmen, „Auf keinen
  Fall“, Eskalation), Anhang Änderungsprotokoll.
- **Demo-Daten**: `node seed-demo.js` (siehe unten).
- **doku-Übernahme** (Paket K, 2026-09-24; Kontakte korrigiert K2, 2026-09-24 Live-Test-Befund): im
  Reiter „Handbuch" der Knopf „Aus Dokumentation übernehmen" (Anzeigename der App, nicht das Kürzel; nur mit angebundenem Kundenstamm und einem in
  doku bekannten Kunden). Holt über einen internen doku-Endpunkt (`GET /api/internal/customers/
  :centralId/emergency-facts`, Geheimnis `CUSTOMERS_INTERNAL_SECRET` — dasselbe wie beim
  Kundenstamm-Abgleich, kein neues) Ansprechpartner, kritische Systeme/Server (inkl. erkennbarer
  Firewalls), Internetanschluss, Backup, Microsoft-365/Cloud-Angaben und Dienstleister — **nie**
  Passwörter oder ein verschlüsseltes Feld (doku wählt die Spalten dafür bewusst eng aus, kein
  `SELECT *`). **Ansprechpartner kommen seit K2 aus dem zentralen Kundenstamm** (Name, Rolle,
  Telefon, Telefon (alt), E-Mail, Hauptansprechpartner zuerst — doku holt sie server-seitig über
  `GET /api/internal/customers/:id/contacts`, 3 s Zeitlimit, ist der Kundenstamm nicht erreichbar
  bleibt nur diese eine Gruppe leer, der Rest der Übernahme geht unbeeinträchtigt weiter). Vorher
  lieferte diese Gruppe das Domänen-Admin-**Konto** je Standort (z. B. „MUSTERBAU\admin.it") — ein
  Login, keine Person für den Notfall; das entfällt jetzt vollständig. Vor der Übernahme steht eine
  Vorschau: neue Einträge, geänderte Einträge (mit „bisher hier"-Vergleich) und unveränderte werden
  gruppiert angezeigt; übernommen wird nur, was angehakt und bestätigt wurde — nichts wird ohne
  Klick geschrieben oder überschrieben. Jeder übernommene Kontakt/System behält einen Rückverweis
  (`source_url`) auf die passende Stelle — bei Kontakten die Kundenakte im Kundenstamm, bei
  Systemen/Geräten die Geräteakte, den Standort oder die Zugänge in doku —, sichtbar als kleiner
  Link in der jeweiligen Tabellenzeile. Ein Doppel-Import überschreibt denselben Eintrag (erkannt am
  Schlüssel `source_key`, bei Kontakten `kst:<Kundenstamm-Kontakt-ID>`) statt ihn zu duplizieren; bei
  Kontakten werden Rolle/Name/Telefon/Telefon (alt)/E-Mail aktualisiert, bei Systemen die
  entsprechenden doku-Felder — von Hand gepflegte Zusatzfelder (Verfügbarkeitszeiten und ob ein
  Kontakt Hauptkontakt ist, Wiederanlaufschritte/RTO/RPO/Kritikalität eines Systems) bleiben dabei
  unangetastet. **Alte, vor K2 übernommene Domänen-Admin-Kontakte** (Schlüssel `loc:<id>:admin`)
  liefert doku nicht mehr als Fakt — sie werden nie automatisch gelöscht, sondern in der Vorschau
  als „nicht mehr in der Quelle" markiert, damit sie jemand bei Bedarf selbst über die reguläre
  Kontaktverwaltung entfernt.
- **Aktualitäts-Hinweis**: beim Öffnen des Handbuch-Reiters fragt die Oberfläche mit kurzem
  Zeitlimit (3 s) ab, ob sich die Fakten in doku seit der letzten Übernahme geändert haben
  (Vergleich über eine Prüfsumme der übernommenen Fakten, `lib/doku-import.js`). Ist doku nicht
  erreichbar oder antwortet zu langsam, bleibt die Ansicht wie gewohnt — es gibt dann einfach
  keinen Hinweis, nie eine Fehlermeldung oder Blockade.
- **Offline-PDF**: „Offline-PDF (mit Logos)" im Reiter Handbuch erzeugt serverseitig (pdfkit,
  DejaVu Sans) ein druckfertiges PDF für den Ordner im Serverraum — Deckblatt mit „Stand: <Datum>",
  Version/Gültig bis/Freigegeben durch, Kopfband mit Logo des IT-Betriebs und Kundenlogo
  (`lib/stack-branding.js`), Anrufliste mit großen, gut lesbaren Telefonnummern, Wiederanlaufplan,
  Szenarien und Änderungsprotokoll als Anhang. Unabhängig vom Browser-Druck (`Strg+P`), der
  weiterhin für die einseitige Notfallkarte und als schnelle Alternative bestehen bleibt.

### Freigabe mit festgeschriebenem Versionsstand (Tiefe-Runde 2026-09-26, E1)

- Reiter „Handbuch“, Karte **Freigabe** → „Freigeben …“: Name des Freigebers beim Kunden,
  Freigabedatum, Bemerkung. Die Freigabe zählt die Version hoch (1.0, 2.0, …), setzt Version,
  „Freigegeben durch“ und „Letzte Prüfung“ und schreibt den ganzen Inhalt (Kontakte, Systeme,
  Szenarien, Angaben, Anschrift, die letzten 50 Protokollzeilen) als JSON mit SHA-256 fest
  (`handbook_releases`). Version und „Freigegeben durch“ sind danach nicht mehr frei editierbar.
- Status überall (Kundenliste, Kopf, Druck, PDF-Deckblatt): „✓ freigegeben (Version x)“,
  „! geändert seit Freigabe x (N Änderungen)“ oder „– noch nicht freigegeben“. Maßgeblich ist eine
  Prüfsumme über den Inhalt (`lib/releases.js`); „Letzte Prüfung“, Version und Freigeber zählen
  nicht dazu, eine reine Prüfung ohne Änderung macht die Freigabe also nicht ungültig.
- Frühere Fassungen bleiben einsehbar: `GET /api/customers/:id/releases/:rid` (JSON, mit
  Integritätsprüfung) und `…/releases/:rid/handbook.pdf` (PDF aus dem festgeschriebenen Stand).
- Vollständigkeit: „Freigegebene Fassung entspricht dem aktuellen Stand“ ersetzt „Freigegeben durch
  ist gesetzt“ — ein nur eingetragener Name ohne Freigabe zählt nicht mehr.
- Migration 5: Kunden, bei denen vor der Umstellung „Freigegeben durch“ eingetragen war und die noch
  keine Freigabe haben, bekommen einmalig eine Alt-Freigabe (Version und Freigeber aus dem
  gespeicherten Stand, Datum = letzte Prüfung, Bemerkung „übernommen …“, erfasst von „Übernahme“)
  über den Stand zum Zeitpunkt der Umstellung.
- **Re-Audit R3 E-R1 (Migration 7):** Diese Alt-Freigaben tragen `handbook_releases.legacy = 1`
  (`released_by = 'Übernahme'`). Sie gehen **nicht** ins Kundenportal (`portalRelease` filtert
  `legacy = 0`), zählen nicht als „Freigabe aktuell“ (Vollständigkeit) und erscheinen überall als
  „! Version x übernommen, nicht geprüft — bitte einmal freigeben“ (Status `legacy`, Release-Zeile
  `legacy`). Die Freigabe-Karte sagt „Kundenportal zeigt nichts, bis einmal echt freigegeben“.
- Versionszählung (`lib/releases.js` `nextVersionNo`): nächste Freigabe = max(`version_no`,
  Hauptnummer des Labels) + 1 — nach einer Alt-Freigabe „3.2“ kommt „4.0“, nie wieder „2.0“.

### Erinnerungen und Änderungsprotokoll (Tiefe-Runde 2026-09-26, E2)

- Console-Attention: „Notfallhandbuch abgelaufen“ (`critical`), „läuft ab am … (in N Tagen)“ bei
  ≤ 30 Tagen (`warning`), „Geändert seit Freigabe …“ (`info`), Prüfung älter als 12 Monate bzw. nie
  (`info`, wie bisher). Kundenliste und Kopf zeigen „✕ abgelaufen“/„! läuft in N Tagen ab“.
- Monatliche Sammelmail an `tool-emergency` (Ereignis `emergency.review_due`, Vorgabe **aus** in
  Einstellungen → E-Mail): einmal je Kalendermonat, sobald etwas fällig ist (`reminder_log`). Läuft
  über `lib/stack-mail.js` (Kopie von `settings/client/`) und nur mit `SETTINGS_INTERNAL_SECRET`.
- Änderungsprotokoll speichert zu Kontakten, Systemen, Szenarien, Angaben, Reihenfolge, Freigabe
  und doku-Übernahme die geänderten Felder mit altem und neuem Wert (`revisions.entity`,
  `before_json`, `after_json`); Anzeige als „Details“ je Zeile. Alteinträge haben nur ihren Satz.
- doku-Übernahme merkt sich je Eintrag den übernommenen doku-Stand (`doku_import_keys`). Der Hinweis
  zeigt „N Änderungen in der Dokumentation offen“ — abgewählte Einträge bleiben offen, eine lokale
  Nachbearbeitung eines übernommenen Eintrags meldet nichts, eine spätere Änderung in doku öffnet
  ihn wieder. Vorher verschwand der Hinweis nach jeder Teilübernahme.

### BSI 200-4 / NIS2: Meldepflichten, Alarmierung, BIA, Übungen (Tiefe-Runde emergency-tiefe, Audit S3 E4–E6)

Fachlich eine sachliche Orientierung, **keine Rechtsberatung**; der Hinweis (`lib/duties.js`
`DISCLAIMER`) steht in jeder Antwort und Ansicht mit Fristen, auch im PDF.

- **Einstufung je Kunde** (Reiter Meldepflichten, `notification_profile`): NIS2-Klasse (nicht
  betroffen / wichtige / besonders wichtige Einrichtung, leer = nicht eingestuft), KRITIS, Bundesland
  der Datenschutz-Aufsicht (Liste mit Behörde und Website), Hinweis, Cyberversicherung mit Police,
  Schaden-Hotline und Meldefrist in Stunden.
- **Meldepflicht-Matrix** (`notification_duties`, Standard in `lib/duties.js`): DSGVO Art. 33
  (72 h ab Kenntnis, Aufsichtsbehörde), Art. 34 (Betroffene unverzüglich bei hohem Risiko), § 32
  BSIG (Erstmeldung 24 h, Meldung 72 h, Abschlussmeldung einen Monat nach der Meldung), Versicherung
  (Frist aus der Einstufung), optional ZAC/Strafanzeige und Hausbank. Das BSI-Meldeportal setzt die
  Registrierung der Einrichtung nach § 33 BSIG voraus (Hinweis in der Matrix). Ohne eigene Zeilen gilt der
  Standard; „Standard übernehmen“ legt ihn je Kunde an (idempotent), danach anpassbar, deaktivierbar,
  eigene Pflichten möglich. NIS2-Pflichten entfallen bei „nicht betroffen“ und werden ohne
  Einstufung vorsichtshalber mit „prüfen“ geführt; die Versicherungspflicht nur mit hinterlegter
  Versicherung.
- **Fristen-Uhr und Meldeprotokoll je Vorfall** (`incidents`, `incident_notifications`,
  `lib/duties.js dutyClock`): Start = Kenntnisnahme (änderbar), Einschätzung „personenbezogene
  Daten betroffen?“ (unklar/nein/ja/ja mit hohem Risiko) und „erheblicher Sicherheitsvorfall?“
  (unklar/nein/ja). Je Pflicht Stand `offen`/`ueberfaellig`/`unverzueglich`/`pruefen`/
  `gemeldet`/`nicht_erforderlich`/`entfaellt`/`optional` mit Restzeit. „Unklar“ lässt die Frist
  vorsichtshalber laufen. Protokoll: Ergebnis (gemeldet / nicht erforderlich — dann Begründung
  Pflicht), an wen, Meldeweg, Aktenzeichen, gemeldet am/von, erfasst von. Jede Änderung auch im
  Änderungsprotokoll (Art `incident`, zählt nicht als Inhaltsänderung).
  - **doku-Vorfall-Modus**: doku meldet einen geöffneten Vorfall im Hintergrund an und zeigt auf der
    Vorfallseite die Karte „Meldepflichten und Fristen“ (`doku/lib/emergency-duties.js`, Routen
    `GET/PUT /api/rmm/incidents/:id/duties`, `POST …/duties/notifications`; lesen `rmm.view`,
    ändern `rmm.incident`, auch nach Abschluss). Interne Routen hier:
    `POST/GET/PUT /api/internal/customers/:centralId/incidents/doku/:ref` und
    `POST …/notifications`, Auth **`EMERGENCY_INCIDENT_SECRET`** (eigenes Geheimnis nur doku ↔ emergency,
    timing-sicher, leer = aus; 404 statt 403, Vorfall eines anderen Kunden 404 bzw. 409 beim Anmelden).
    Wer gehandelt hat, kommt nur aus dem Kopf `X-Doku-Actor` des geprüften doku-Wegs und steht im
    Protokoll als „über Dokumentation: <Name>“ (ein Body-Feld `actor` zählt nicht).
  - **Manuell**: Vorfälle ohne RMM-Gerät im Reiter Meldepflichten („Vorfall erfassen …“, Quelle
    `manuell`), dieselbe Fristen-Uhr im Dialog.
  - **Attention**: offene Fristen als `kind: "frist"` — ohne festes Zeitfenster, solange eine Frist
    offen ist (auch die NIS2-Abschlussmeldung einen Monat nach der Meldung); erledigt erst mit
    Protokolleintrag oder Einschätzung „nein“; mit `dueAt` (Frist bzw.
    Kenntnisnahme bei „unverzüglich“), `critical` bei überfällig oder < 12 h, sonst `warning`;
    `actions`: Vorfall öffnen, Notfallhandbuch. Erscheint in „Heute“ und der Glocke.
- **Alarmierungsstufen** Störung / Notfall / Krise (`alarm_levels`, `alarm_chain`,
  `lib/alarm.js`): Kriterien, „Wer ruft aus“, Maßnahmen, Vorlage je Stufe (idempotent); Kette aus
  den Kontakten mit Reihenfolge, „erreichbar binnen … min“ und Hinweis (Erreichbarkeit vom Kontakt).
  Ein gelöschter Kontakt fällt aus der Kette.
- **Geschäftsprozesse / BIA light** (`processes`, `process_systems`, `lib/bia.js`): Name,
  Verantwortlicher (Kontakt), Kritikalität, MTPD, RTO- und RPO-Ziel, Schaden 1–4 (Finanzen,
  Recht/Vertrag, Ansehen, Betrieb), Notbetrieb, Systeme n:m. Systeme haben dafür das
  **Sicherungsintervall** (`systems.backup_interval_hours`). Prüfung: RTO > MTPD (Warnung), RTO >
  RTO-Ziel, Sicherungsintervall > min(RPO-Ziel, System-RPO), RTO-Ziel > MTPD; fehlende RTO als
  Hinweis. Vorschlag Wiederanlauf-Reihenfolge (kürzeste MTPD, dann Kritikalität), im Reiter Systeme
  übernehmbar.
- **Übungen mit Nachweis** (`exercises`, `lib/exercises.js`): Alarmierungstest, Planspiel,
  Wiederherstellungstest, Notfallübung; geplant/durchgeführt, Szenario, Teilnehmende, Ergebnis,
  Feststellungen, Maßnahmen mit Frist und „erledigt“. Fälligkeit ein Jahr nach der letzten
  Durchführung (je Kunde, je geübtem Szenario), „bald“ ab 30 Tagen. Attention `kind: "pruefung"`
  (nur Handbücher mit Szenarien), Zeile in der monatlichen Sammelmail bei Überfälligkeit.
  **Als runbooks-Durchlauf**: „Als Durchlauf starten …“ mit einer Vorlage, die „Übung“ im Namen
  trägt (`runbooks/lib/exercise-api.js`: `GET /api/internal/exercise-templates`,
  `POST /api/internal/exercise-runs`, `GET /api/internal/runs/:id/summary`, Quelle `emergency`,
  Rückverweis im Feld „Verknüpftes Ticket“). Der Stand wird beim Laden der Übungen nachgezogen
  (höchstens einmal je Minute, 2,5 s Zeitlimit, Fehler still; runbooks liefert den Stand nur mit
  passender Kundenkennung). Das Ergebnis trägt man in emergency ein.
- **Freigabe, PDF, Portal**: Der Freigabe-Snapshot enthält Einstufung, Matrix, Alarmierung, Prozesse
  und die letzten 20 Übungen; das PDF hat die Kapitel „Alarmierung und Eskalation“, „Meldepflichten
  und Fristen“, „Geschäftsprozesse“ (vor den Systemen) und „Übungen und Tests“. Fassungen von vor
  dieser Runde bleiben ohne diese Kapitel. Die **Prüfsumme** (`releases.contentOf`) nimmt die neuen
  Teile nur auf, wenn sie erfasst sind — Handbücher ohne diese Angaben bleiben „freigegeben“. Übungen
  zählen nicht zum Inhalt. Portal: `validity` (`expired` → Warnung „Gültigkeit abgelaufen“) und
  `alarmLevels` (nur festgelegte Stufen; Kette mit Rolle, Name, Telefon, Erreichbarkeit).

### API (alle Pfade hinter der Internal-Auth-Sperre)

| Pfad | Zweck |
| --- | --- |
| `GET/POST /api/customers`, `GET/PUT/DELETE /api/customers/:id` | Kunden (DELETE nur Admin; mit Kundenstamm ein Soft-Delete — `active` wird 0, Daten bleiben, siehe „Papierkorb“); Antworten tragen zusätzlich `centralId`, `number`, `active`; ein Kunde im Papierkorb liefert bei `:id`-Pfaden 404 `{ error: "Kunde im Papierkorb" }` (auch für `…/:id/contacts`, `…/systems`, `…/scenarios`, `…/handbook*`, `…/revisions`, `…/completeness` — alle laufen durch denselben `loadCustomer`-Helfer) |
| `GET /api/internal/customers/:centralId/summary` | Cockpit-Kachel für `customers`; eigene Auth NUR über `X-Internal-Auth == CUSTOMERS_INTERNAL_SECRET`, davor registriert; ohne konfiguriertes Secret, unbekannte `centralId` oder Kunde im Papierkorb → 404 |
| `GET /api/internal/customers/:centralId/systems/by-source?key=<Geräteschlüssel>` | Ausbau-Runde 2026-09-24 "Rückverweise": System, das mit diesem `source_key` (aus "Aus doku übernehmen") geführt wird — doku's Geräteakte fragt das für die Karte „Notfallplan" ab; `{ system: null }` ohne Treffer, dieselbe Auth wie oben |
| `…/:id/contacts`, `…/:id/systems`, `…/:id/scenarios` (GET/POST, PUT/DELETE mit `/:cid`) | Kontakte, Systeme, Szenarien |
| `PATCH …/:id/{contacts,systems,scenarios}/order` `{ ids: [...] }` | Reihenfolge; die Liste muss genau die vorhandenen Einträge enthalten |
| `POST …/:id/scenarios/from-template` | fehlende Standard-Szenarien anlegen (idempotent) |
| `GET/PUT …/:id/handbook-meta` | Version, Gültig bis, Freigabe, letzte Prüfung, Aufbewahrung, Einleitung |
| `GET …/:id/handbook` | alles zusammen für den Druck |
| `GET …/:id/handbook.pdf` | Offline-PDF mit Logos (siehe „Offline-PDF"); schreibt eine Protokollzeile |
| `GET …/:id/revisions`, `GET …/:id/completeness` | Protokoll, Prüfliste |
| `GET …/:id/doku-import/preview` | Vorschau der doku-Fakten mit Diff (neu/geändert/unverändert); 409 ohne doku-Verknüpfung, 503 wenn doku nicht erreichbar |
| `GET …/:id/doku-import/status` | Aktualitäts-Hinweis, mit Zeitlimit; liefert bei jedem Fehler nur `{ checked: false }`, nie einen Fehlerstatus |
| `POST …/:id/doku-import/apply` `{ keys: [...] }` | übernimmt die ausgewählten Fakten (`"contacts:<key>"`/`"systems:<key>"`), holt sie dafür erneut aus doku statt einem Client-Stand zu vertrauen |
| `GET/PUT …/:id/profile` | Einstufung + Meldepflicht-Matrix (emergency-tiefe) |
| `POST …/:id/duties/from-standard`, `POST …/:id/duties`, `PUT/DELETE …/:id/duties/:did` | Meldepflichten |
| `GET …/:id/alarm`, `POST …/:id/alarm/from-template`, `PUT …/:id/alarm/:level` | Alarmierungsstufen mit Kette |
| `GET/POST …/:id/processes`, `PUT/DELETE …/:id/processes/:pid`, `PATCH …/processes/order` | Geschäftsprozesse, Befunde, Vorschlag |
| `GET/POST …/:id/exercises`, `PUT/DELETE …/:id/exercises/:eid`, `POST …/:eid/run`, `GET /api/exercise-templates` | Übungen, runbooks-Durchlauf |
| `GET/POST …/:id/incidents`, `GET/PUT …/:id/incidents/:iid`, `POST …/:iid/notifications` | Vorfälle, Fristen-Uhr, Meldeprotokoll |
| `GET /api/kinds`, `GET /api/me` | Konstanten für die Oberfläche, aktueller Benutzer |

Untereinträge (Kontakt, System, Szenario) werden immer zusammen mit dem Kunden aus der URL
geladen — ein Eintrag von Kunde A ist über die URL von Kunde B nicht erreichbar (404). Jede
Änderung und ihre Protokollzeile werden in einer Transaktion geschrieben. Unbekannte `/api/*`-
Pfade antworten mit JSON-404, kaputtes JSON mit 400 `{ error: "Ungültige Anfrage" }`.

### Feinschliff A (Tiefe-Audit T1): Vorfall-Lebenszyklus, Zusammenführen, Einwilligung

- **Vorfall-Abschluss (E11, Migration 9)**: `POST /api/internal/customers/:centralId/incidents/:source/:ref/close`
  (`EMERGENCY_INCIDENT_SECRET`) mit `{ closedAt, continueDuties }` setzt `closed_at/closed_by/
  duties_continue`; idempotent (`alreadyClosed`), legt nie an (unbekannt → 404). „Heute“ zeigt
  abgeschlossene Vorfälle nur mit `duties_continue = 1` („Fristen laufen weiter“). Ohne
  `continueDuties` (Nachzug aus doku) gilt: nach dem Abschluss angemeldet → 0, sonst vorsichtig 1.
- **Zusammenführen ohne Dubletten (E12)**: `lib/merge-dedupe.js` hüllt den Adapter des
  Kundenstamm-Abgleichs (`customers-sync.js` bleibt die unveränderte Kopie). Eine Einstufung bleibt,
  die strengere gewinnt (NIS2 besonders wichtig > wichtig > nicht betroffen, KRITIS ja > nein, kürzere
  Versicherungsfrist, leere Felder aus der Quelle); `handbook_meta`, Stufen (je `level`) und Pflichten
  (je `key`) des Ziels gelten, fehlende der Quelle wandern mit, Kettenglieder der Quelle kommen hinten
  an. Ergebnis mit alten/neuen Werten im Änderungsprotokoll des Zielkunden; eine Transaktion.
- **Einwilligungs-Abgleich (E13, Migration 10)**: `contacts.source_username` merkt die Person aus
  „Mein Profil“. Täglich (und 2 Minuten nach dem Start) vergleicht `runStaffConsentSync` mit
  `profile:/api/internal/staff-contacts` und MARKIERT nur (`consent_revoked_at`; erneute Zustimmung
  hebt auf). Markierte Kontakte sind für Kunden geschwärzt — je Kontakt-id, nicht je Nummer —
  in Portal (Anrufliste, Alarmierungskette, PDF der Freigabe) und Handbuch-PDF. „Heute“:
  `emergency:consent-revoked-<kontakt>`; Aktionen `POST /api/customers/:id/contacts/:cid/consent/remove-number`
  (Nummern leeren, alter Wert im Protokoll) bzw. `…/consent/done` (`consent_reviewed_at`). Wird die
  Nummer eines übernommenen Kontakts von Hand geändert, fällt die Verknüpfung weg.

## Notfallkarte im Kundenportal (Tiefe-Runde portal-inhalte, A5 E3)

- Schalter **„Im Kundenportal zeigen"** im Freigabe-Bereich (`PUT /api/customers/:id/portal`,
  Recht `emergency.freigeben`, Protokolleintrag Art `portal`, zählt nicht als Inhaltsänderung).
  Migration 6: `handbook_meta.portal_visible`.
- `/api/internal/portal/notfall` und `/notfall/handbuch.pdf` hinter `PORTAL_API_SECRET` +
  signiertem Kontext: nur Zugang „alle", Kunde aktiv, Schalter an, **jüngste echte Freigabe** (nie
  der Entwurf, nie eine übernommene Alt-Freigabe). Anrufliste mit Feldliste (Rolle, Name, Telefon, Alternativ, Erreichbarkeit, Hauptkontakt),
  Szenario-Titel; PDF aus dem Snapshot ohne Änderungsprotokoll (`buildHandbookPdf({ withRevisions:
  false })`).

## Öffentliche Pfade

Keine. Einzig `/healthz` (Docker-Healthcheck, nur im Container-Netz) antwortet ohne
`X-Internal-Auth`; es gibt nichts außer „ok“ preis.

## Umgebungsvariablen

| Variable | Pflicht | Bedeutung |
| --- | --- | --- |
| `INTERNAL_SECRET` | Pflicht | Geheimnis, das Caddy als `X-Internal-Auth` mitschickt; leer = alles 403 |
| `EMERGENCY_DATA_DIR` | optional | Datenverzeichnis, Vorgabe `/data` |
| `DOMAIN` | optional | Basisdomain, Vorgabe `localhost` |
| `BRAND_NAME` | optional | Name des Systemhauses, erscheint als „Erstellt von …“ auf Karte und Deckblatt; Vorgabe `DOMAIN` |
| `PORT` | optional | nur lokale Entwicklung, Vorgabe 3000 |
| `CUSTOMERS_URL` | optional | Basis-URL des Kundenstamms, Vorgabe `http://customers:3000` |
| `CUSTOMERS_INTERNAL_SECRET` | optional | Geheimnis für den Kundenstamm-Abgleich UND für die doku-Übernahme (dasselbe Geheimnis, doku prüft seine `/api/internal/customers/*`-Routen ebenso dagegen); leer = beides aus, emergency läuft rein lokal weiter (siehe „Zweck“) |
| `DOKU_URL` | optional | Basis-URL von doku für die Fakten-Übernahme, Vorgabe `http://doku:3000` (Docker-Dienstname, wie bei `CUSTOMERS_URL`) |
| `EMERGENCY_INCIDENT_SECRET` | optional | Nur doku ↔ emergency: Vorfall-Modus → Fristen-Uhr und Meldeprotokoll. Leer = Anbindung aus. Muss in doku denselben Wert haben |
| `RUNBOOKS_URL` | optional | Basis-URL von runbooks für Übungen als Durchlauf, Vorgabe `http://runbooks:3000`; Auth über `CUSTOMERS_INTERNAL_SECRET` (kein neues Geheimnis) |

Kein E-Mail-Versand, keine externen Dienste außer optional dem Kundenstamm und doku (Fakten-
Übernahme).

## Datenhaltung und Backup

SQLite (`better-sqlite3`, WAL, Fremdschlüssel an) in `EMERGENCY_DATA_DIR`, Datei
`emergency.sqlite` (+ `-wal`/`-shm`). Docker-Volume `emergency_data` → `/data`. Tabellen:
`customers`, `contacts`, `systems`, `scenarios`, `handbook_meta`, `revisions`, `doku_import_state`,
`schema_version`, seit Migration 8 (emergency-tiefe, rein additiv) außerdem `notification_profile`,
`notification_duties`, `alarm_levels`, `alarm_chain`, `processes`, `process_systems`, `exercises`,
`incidents`, `incident_notifications` und `systems.backup_interval_hours`. Die Tabellen mit
`customer_id` hängen in den `refs` des Kundenstamm-Abgleichs (Zusammenführen, endgültiges Löschen);
`notification_profile`/`alarm_levels` haben deshalb eine eigene `id` statt `customer_id` als
Schlüssel (gelesen wird die jüngste Zeile).
`customers` ist zugleich der Cache des Kundenstamms: `central_id` (eindeutig, über einen eigenen
Index statt einer Spalten-UNIQUE-Klausel — SQLite erlaubt UNIQUE nicht per `ADD COLUMN`),
`number`, `active`, `central_version` (`lib/customers-sync.js`, byteidentische Kopie aus
`packages/stack-core/customers-sync.js`). Löschen mit angebundenem Kundenstamm ist ein Soft-Delete
(`active = 0`, alles darunter bleibt); ohne Kundenstamm entfernt es per `ON DELETE CASCADE`
weiterhin alles darunter. `contacts`/`systems` tragen seit der doku-Übernahme zusätzlich
`source_key` (doku-Schlüssel, je Kunde eindeutig sofern nicht leer — erkennt eine erneute
Übernahme desselben Fakts wieder statt ihn zu duplizieren) und `source_url` (Rückverweis auf
doku). `doku_import_state` hält je Kunde die Prüfsumme und den Zeitpunkt der letzten Übernahme für
den Aktualitäts-Hinweis. Für das Backup reicht das Volume; ein konsistenter Stand entsteht mit
`sqlite3 emergency.sqlite ".backup …"` oder bei gestopptem Container.

Die Daten enthalten Namen, Telefonnummern und E-Mail-Adressen von Ansprechpartnern sowie
Standort- und Systembeschreibungen der Kunden — entsprechend schützenswert; keine Passwörter
oder Zugangsdaten vorgesehen (dafür gibt es das Passwort-Tresor-Feld im Wiederanlauf nur als
Verweis, nie als Wert).

## Demo-Daten

`node seed-demo.js [--dry-run] [--help]` (im Container: `docker compose exec emergency node
seed-demo.js`). Legt drei fiktive Kunden an, erkannt am Namen, idempotent:

- **Musterbau GmbH** (Ulm) — 5 Kontakte, 7 Systeme, 5 Szenarien, freigegeben, gültig bis in einem
  Jahr; dazu Einstufung (NIS2 wichtig, Aufsicht BW, Cyberversicherung), Standard-Meldepflichten,
  Alarmierungsstufen mit Kette, zwei Geschäftsprozesse, eine durchgeführte und eine geplante Übung.
  Ein bestehender Demo-Musterbau ohne diese Teile wird idempotent ergänzt (neue Demo-Freigabe, wenn
  die alte aktuell war).
- **Zahnarztpraxis Dr. Beispiel** (Augsburg) — 3 Kontakte, 2 Systeme, 2 Szenarien, keine
  Freigabe → 63 %.
- **Kanzlei Muster & Partner** (Stuttgart) — nur 2 Kontakte → 25 %.

Alle Telefonnummern sind erfunden (0800-/0731-/0821-/0711-Muster), Domains `.example`.

## Grenzen / nicht enthalten

- Die Notfallkarte (A4/DIN lang) läuft weiterhin ausschließlich über den Browser-Druck (Strg+P,
  „Als PDF speichern“); Seitenformat kommt aus `@page` (A4 bzw. 99 × 210 mm für DIN lang). Nur das
  mehrseitige Handbuch gibt es zusätzlich als serverseitig erzeugtes Offline-PDF (`lib/pdf.js`,
  siehe „Offline-PDF“).
- Die DIN-lang-Karte ist zweiseitig (Vorder-/Rückseite); bei sehr vielen Kontakten läuft die
  Rückseite weiter. Die A4-Karte bleibt bis acht Kontakte (jeweils mit Alternativnummer und
  Erreichbarkeit) eine Seite; ab dem neunten Kontakt läuft sie auf eine zweite Seite.
- Kein Versand an den Kunden. Meldungen an Behörden/Versicherung laufen außerhalb (Meldeportale);
  emergency hält nur Fristen und Protokoll fest. Szenario ↔ Meldepflicht ist nicht einzeln verknüpft
  (die Einschätzung im Vorfall entscheidet), Abhängigkeiten zwischen Systemen bleiben Freitext.
- Kein Import/Export außer über die JSON-API und die doku-Übernahme (nur Kontakte/Systeme, kein
  automatischer Abgleich — jede Übernahme ist eine bewusste, bestätigte Handlung).
- Die Adresse für die Notfallkarte wird vom Kundenstamm nicht mitsynchronisiert (die Bibliothek
  gleicht nur Name/Nummer/Status ab) und bleibt ein app-eigenes Feld, das nach dem Anlegen über
  „Kunde bearbeiten“ gepflegt wird — siehe Befund in der Abgabe der Kundenstamm-Integration.
- Keine Hintergrundjobs (emergency prüft nichts periodisch) und keine öffentlichen Seiten — die
  entsprechenden Punkte aus dem Papierkorb-Auftrag entfallen deshalb hier ersatzlos.
