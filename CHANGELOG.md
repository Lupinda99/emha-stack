# Changelog

Alle nennenswerten Änderungen am Stack, nach [Keep a Changelog](https://keepachangelog.com/de/1.1.0/)
gegliedert. Seit 2026-09-24 gibt es Versions-Tags (`vJJJJ.MM`, Nachlieferungen `vJJJJ.MM.N`,
siehe [docs/betrieb/releases.md](docs/betrieb/releases.md)); die älteren Abschnitte sind nach
Datum sortiert und alle in `v2026.09` enthalten. Die Abschnitte vor dem 2026-09-21 wurden rückwirkend aus der
Git-Historie zusammengestellt (`git log --since=2026-09-16`).

## 2026-12-08 – Kundenkreis: Entscheidungen des Betreibers, Kleinkram, SNMP-Profile

Acht Migrationen, alle abwärtskompatibel (customers `202612081500_changes_origin`: Spalte `origin_customer_id` am
Änderungsprotokoll; doku `202612081400_freigabe_loeschen`, `202612081410_techniker_kundenkreis`
und `202612081420_techniker_trennen`: Merker für das Löschen von Freigaben und Technikerbenutzern; doku
`202612081251_fernsteuerung_freigabe`: Spalten für die Gerätefreigabe an
`rmm_remote_grants`, `scope_reset_at` an `rmm_remote_sessions`, der eindeutige Index auf `rmm_mesh_users` gilt jetzt je
Kontoart; doku `202612081203_oncall_restricted_notices`: Tabelle für die Tagesmeldung zu
beschränkten Konten in Bereitschaftsplänen; `202612081230_rmm_snmp_profiles`: Tabelle `rmm_snmp_profiles`, Spalte
`oid_profile_id` am SNMP-Ziel, drei mitgelieferte Profile; tickets `202612081300_ical_feed_owner_uid`: Spalte
`owner_uid` am Kalender-Link). Neuer, optionaler Env-Schlüssel `SCOPE_REMOTE` (nur doku,
`off`/`on`, Vorgabe `off`): ohne ihn bleibt die Fernsteuerung für beschränkte Konten gesperrt wie bisher. Neues Ereignis
`doku.oncall_restricted` im Katalog von settings. **Beim Ausrollen den Container `remote` neu erstellen** (Login-Token sind in
MeshCentral jetzt abgeschaltet).

- **Nach dem Durchklick (customers, dashboard, Kopfleiste, settings)**: Die Vorgeschichte eines zusammengeführten
  Kunden außerhalb des Kundenkreises (frühere Namen) ist für beschränkte Konten nicht mehr lesbar, auch nicht im
  Gesamtprotokoll. Das Dashboard ruft Ticket- und Fristenzahlen je Seitenaufruf nur noch einmal ab (vorher zweimal bei
  aktivem Kunden, nach 15 Aufrufen je Minute kam 429). Der Kundenchip nennt den vollen Namen im Tooltip und gibt in
  der Kopfleiste zuerst selbst Breite ab, bevor die Bereiche in eine zweite Zeile rücken. Der Hinweis am Benutzer
  verspricht kein Löschen mehr: Konten lassen sich in den Einstellungen nur deaktivieren.
- **Fernsteuerung für beschränkte Konten (doku, ausgeschaltet)**: Mit `SCOPE_REMOTE=on` bekämen Konten mit Kundenkreis
  für Geräte ihrer Kunden eine Gerätefreigabe (ein Gerät, ein Modus, bis zum Ende des Rechts) statt einer Sitzung in
  MeshCentral; die Oberfläche von MeshCentral bleibt für sie zu. **Der Schalter bleibt `off`,** bis die Probe
  mit einem echten Gerät bestanden ist (`docs/betrieb/kundenkreis.md`, Abschnitt Fernsteuerung); die Befunde aus drei
  Reviews sind behoben. Bei `off` bleibt die Fernsteuerung für beschränkte Konten gesperrt wie bisher.
- **Fernsteuerung, für alle Konten (Caddy, doku)**: Abfragen an `meshrelay.ashx` mit Tunnel-Parametern (`tcpport`,
  `udpport`) werden abgewiesen, MeshCentral Router mit Portweiterleitung in der Adresse geht nicht mehr. Der Datei-Abruf
  `devicefile.ashx` braucht im Browser die SSO-Anmeldung. Vom Client gesendete Adress-Köpfe zählen nicht mehr, das
  Zugriffsprotokoll des Hosts schwärzt Kennungen. Login-Token in MeshCentral sind abgeschaltet. Bei `SCOPE_ENFORCE=on`
  löscht doku den MeshCentral-Benutzer eines Kontos, das auf Kunden beschränkt wird, und trennt dabei einmal dessen
  Geräte der letzten 48 Stunden (Frist etwa drei Minuten).

- **Kalender-Abo für beschränkte Konten (tickets)**: Auch Konten mit Kundenkreis dürfen ihren eigenen Abo-Link anlegen,
  erneuern und widerrufen (`/api/ical/feed` ist jetzt „persönlich“). Der Feed enthält nur ihnen zugewiesene Termine bei
  Kunden im Kreis; der Kreis wird bei jedem Abruf neu bestimmt. Ein gelöschtes oder deaktiviertes Konto bekommt 404,
  bei nicht prüfbarem Konto bleibt der Kalender leer (nur bei `SCOPE_ENFORCE=on`). Der Link ist an die Authentik-Kennung
  des Kontos gebunden: wird ein Benutzername neu vergeben, ist der alte Link ungültig. Links aus der Zeit davor zeigen bei
  `on` nur einen Hinweis-Termin; **beim Einschalten müssen alle Abonnenten einmal „Neuen Link erzeugen“ und den Kalender
  neu abonnieren.** Der Dialog „Kalender abonnieren (Outlook)“ nennt die Einschränkung.
- **Bereitschaft (doku)**: Ein Bereitschaftsplan nimmt keine Konten mit beschränktem Kundenkreis auf; das Speichern wird
  abgelehnt, der Editor markiert die Personen mit Zeichen und Wort. Erkannt wird ein Konto nur eindeutig (Anmeldename oder
  exakt gleiche Mail); bei nur gleichem Anzeigenamen steht „? Zuordnung unsicher“, ohne Ablehnung. Einträge nur mit privater
  Mail oder Rufnummer werden nicht erkannt (bekannte Grenze). Wurde ein Konto erst später beschränkt, überspringt die
  Eskalation es (Vermerk im Protokoll) und die Verwaltung bekommt je Plan und Konto höchstens einmal am Tag eine Meldung.
  Ist der Kundenkreis nicht prüfbar, stellt die Eskalation eine Stufe höchstens fünf Minuten zurück und geht dann an den
  Rückfall-Empfänger bzw. die nächste Stufe.
- **Ausscheiden und Regeln (doku)**: Das Offboarding zeigt die Alarm- und Automatik-Regeln, für die das Konto verantwortlich ist
  („5. Regeln in seiner Verantwortung“), und lässt sie übergeben oder löschen; neu ist der Schritt „8. Ausscheiden
  abschließen“, der erst nach der letzten Regel freigegeben wird und bei nicht (mehr) auffindbarem Konto oder nicht
  erreichbaren Einstellungen „nicht prüfbar“ meldet (Reihenfolge: erst übergeben und abschließen, dann Konto deaktivieren
  und löschen). Regeln werden auch über den gespeicherten Namen gefunden. Übergaben an beschränkte Konten gehen nur für
  Regeln, die ganz in deren Kreis liegen; eine eingeschaltete Automatik wird bei der Übergabe ausgeschaltet; gleichzeitige
  Änderungen antworten mit 409.
- **Verwaiste Regeln (doku)**: Regeln, deren Verantwortlicher nicht mehr existiert, stehen mit „! verwaist, läuft nicht“ in
  den Listen der Alarm- und Automatik-Regeln. Konten ohne Kundenbeschränkung können sie mit „Übernehmen“ wieder in Betrieb
  nehmen.
- **Namens-Orakel (doku)**: Konten mit Kundenkreis sehen beim Umbenennen oder Anlegen eines Kunden nur noch „Der Name ist nicht
  verfügbar.“; Namensänderungen und Anlagen sind für sie auf zehn je Stunde begrenzt (429).
- **Zusammenführen (customers)**: Wurde ein Kunde außerhalb des Kreises in einen Kunden im Kreis zusammengeführt, steht im
  Verlauf und in den Notizen für Beschränkte „ein anderer Kunde“ statt Name und Nummer.
- **SNMP-Profile (doku, Agent 2.9)**: Eigene SNMP-Abfragen mit bis zu 24 OIDs je Profil (Messwert, Zähler, Text, Ja/Nein;
  Tabellen mit Zusammenfassung; Grenzen), mitgeliefert sind FortiGate, Synology und UniFi-AP. Zuordnung am Gerät unter
  „SNMP-Überwachung“, Alarm über den neuen Check „SNMP-Wert aus dem OID-Profil außerhalb der Grenze“ (ohne Messwert:
  „unbekannt“). SNMP-Ziele müssen jetzt private IPv4-Adressen oder Gerätenamen sein (nicht 169.254.x, nicht .0/.255, kein
  IPv6); bei neuer Adresse oder anderem abfragenden Agenten ist die Community neu einzugeben; ein Zähler-Rücksprung nach
  Neustart des Geräts wird verworfen. Der Agent 2.9 mit dieser Fähigkeit ist gebaut, aber nicht ausgeliefert
  (Windows-Prüfung und Signatur stehen aus).
- **Kleinkram**: Der Kundenchip in der Kopfleiste wächst zwischen 881 und 1599 px mit dem freien Platz (bei 1366 px steht ein
  üblicher Firmenname voll da). Der Tab-Titel in go nennt Ansicht und Eintrag. Einzahl und Mehrzahl stimmen jetzt in share und
  customers („1 Tag“, „3 Tagen“, „1 Datei“; Helfer `@emha/stack-core/plural`). Sperrseiten der RMM-Ansichten nennen das fehlende Recht
  im Klartext („RMM ansehen“), nicht den technischen Schlüssel. Die Dashboard-Karten „Probleme“ und „Fristen“ in customers haben je ein
  eigenes Kontingent von 30 Abfragen pro Minute (vorher teilten sie sich eines und lösten bei häufigem Neuladen 429 aus).

## 2026-12-08 – kundenkreis

Fünf Migrationen (settings `202612071200_kundenkreis`, `202612071400_kundenkreis_uid`; doku
`202612071900_rmm_commands_secret_clear`: geheime Befehlsparameter werden bei jedem Endzustand sofort geleert;
`202612072200_regel_verantwortlicher`: Verantwortlicher je Alarm- und Automatik-Regel, zwei leere Spalten;
customers `202612081000_inbox_customer`: Kunde je Meldung im Posteingang, zwei Spalten). Neuer, optionaler Env-Schlüssel
`SCOPE_ENFORCE` (`off`/`log`/`on`, Vorgabe `off`): ohne ihn ändert sich am Verhalten nichts. Er gilt für alle Apps;
`SCOPE_ENFORCE_<APP>` übersteuert ihn für eine einzelne App (Notbremse).

- **Rechte je Kunde („Kundenkreis“)**: Mitarbeiter lassen sich in settings auf einzelne Kunden beschränken. settings liefert
  den Kreis mit den Rechten aus, `packages/stack-core/stack-scope.js` setzt ihn je App durch (Riegel mit Einordnung jeder
  `/api`-Route in `lib/scope-map.js`, gefilterte Listen in doku, tickets, customers und status; Apps ohne Kundenfilter sperren
  beschränkte Konten). Ausgeliefert mit `off`; Einschalten in der Reihenfolge aus `docs/betrieb/kundenkreis.md`.
- **Kundenkreis – Dienstpfade und Hintergrund**: Auch Aufrufe zwischen den Apps (Strg+K, Kundenakte, Gerätekarte, „Verknüpft“),
  die öffentliche API (Kreis des Schlüsselbesitzers), Webhooks, Kalender-Feed, Assistent, Hintergrundjobs und der
  Leistungsnachweis halten den Kreis ein. Gruppenmeldungen filtert settings nach dem Kunden der Meldung (`customerId`;
  Sammelmeldungen ohne Kunden gehen bei `on` nur an Unbeschränkte). Im Probebetrieb `log` wird nie gesperrt oder gefiltert,
  nur gemeldet (`stack-scope[<app>]: würde verweigern …`). Der Schalter kam bisher in keinem Container an: er steht jetzt
  in `docker-compose.yml`, geprüft von `scripts/test/scope-enforce-env.test.js`. Alarm- und Automatik-Regeln wirken nur noch
  für Kunden, die ihr Verantwortlicher heute im Kreis hat (übersprungene Läufe stehen im Protokoll); Superuser sind auch im
  Hintergrund immer unbeschränkt. Verantwortlich ist, wer die Regel zuletzt angelegt, geändert oder geschaltet hat
  (die Listen zeigen es, wenn es nicht der Anleger ist). Fällt settings aus, wird eine Alarm-Benachrichtigung
  zurückgestellt und im nächsten Takt neu geprüft, nie verworfen.
- **Handbuch für beschränkte Konten**: know bleibt für sie gesperrt, das Handbuch darin ist aber lesbar (neue Option
  `readable` am Sperrriegel, nur GET/HEAD). Der Assistent-Knopf in tickets und doku bleibt für sie sichtbar.
- **doku-Assistent**: bedient die angebotene Suche jetzt wirklich (Treffer mit Link, nur im Kundenkreis), bietet Lesenden
  keine Schreibaktionen mehr an und kennt den Kunden aus dem Seitenkopf.
- **RMM – neue Befehle (Server-Teil, wirksam ab Agent 2.9)**: Ausführen als angemeldeter Benutzer, Programm starten,
  Registry durchsuchen/exportieren, geplante Aufgaben, lokale Benutzerkonten verwalten (neues Recht
  `rmm.localusers.manage`, Kennwort nur verschlüsselt und einmalig zugestellt), Zertifikate auslesen samt Ablauf-Probe,
  DNS-Auflösung und Traceroute vom Gerät aus. Konten-Änderungen laufen nur signiert und nie auf Domänencontrollern.
  Für ältere Agenten lehnt der Server sie ab. Der Agent 2.9 ist
  gebaut, aber nicht ausgeliefert (Windows-Prüfung und Signatur stehen aus).
- **Betrieb – Browser-Netz** `scripts/e2e/` (`docs/betrieb/browser-netz.md`): 16 Abläufe mit Playwright gegen die laufende
  Installation; `promote.sh` startet sie als letzten Schritt, wenn sie eingerichtet ist, und meldet nur.
- **Oberfläche**: leere Pflichtfelder melden sich überall in der Fehlerzeile des Formulars statt in der Sprechblase des
  Browsers (`shared/dialog.js`); Rückfragen mit „(optional)“ lassen sich leer bestätigen.
- **Durchklick aller Apps**: rund 60 kleine Korrekturen aus dem Durchklick mit drei Rollen (Überschriften und Brotkrumen,
  Hinweiszeile für Konten ohne Schreibrecht, Meldungen bei leeren Eingaben, Handy-Ansichten, einheitliche Knopfbeschriftungen).
  Nach der Sichtprüfung: Kundenkreis-Optionen im Rollen-Editor untereinander, Rechte-Suche bündig, das Benutzer-Panel
  schließt beim Wechsel des Bereichs, der Knopf in der Angebotsakte heißt „Angebotstexte“.
- **doku**: ein Eintrag ohne Bezeichnung wird abgelehnt. **status**: ein neuer Heartbeat gilt erst nach Intervall plus
  Kulanz als gestört; die Beispiele zur Heartbeat-Adresse zeigen das Token nicht mehr. **tickets**: neuer Vertrag mit
  Ablauf vor Beginn wird abgelehnt. **share**: Titel ist im Formular Pflicht. **profile**: Benachrichtigungen auf dem Handy lesbar.
- **Bereitschaft (Restbefunde vom 12-04)**: Adressen und Rufnummern der Bereitschaft gehen nur noch an Konten, die Pläne
  pflegen dürfen (Recht „Benachrichtigungen bearbeiten“ und unbeschränkter Kundenkreis); alle anderen sehen Namen, Zeiten
  und Vorschau. Eine gescheiterte Entwarnung an eine Eskalationsstufe wird bis zu dreimal versucht. Die Gerätesicht im
  Portal nennt als Standort nur einen Standort desselben Kunden.
- **Kundenkreis – Sperrseite**: Apps ohne Kundenfilter (Wissen, Abläufe, Notfall, Kurzlinks, Ansagen, Dateien teilen,
  Prüfungen, Etiketten) zeigen beschränkten Konten statt einer Maske ohne Funktion eine Sperrseite mit Grund,
  „Zur Übersicht“ und „Handbuch öffnen“; das Kontomenü nennt weiter den Namen. Der Sperrriegel kennzeichnet seine
  Antworten dafür mit `X-Scope-Locked` (`docs/betrieb/kundenkreis.md`, Abschnitt „Sperrseite“).
- **Kundenkreis – Glocke**: Der Posteingang hält den Kundenkreis ein. settings gibt jeder Meldung den Kunden mit; ein
  beschränktes Konto sieht nur Meldungen zu Kunden in seinem Kreis und solche ohne Kunden. Meldungen von vor dieser
  Version sind für beschränkte Konten ausgeblendet (sie verfallen nach 90 Tagen). Migration customers
  `202612081000_inbox_customer` (zwei Spalten an `inbox_items`).
- **Kundenstamm**: beschränkte Konten sehen den Abgleich nicht mehr im Menü „Mehr“ (er vergleicht alle Kunden und war
  für sie ohnehin gesperrt). **settings**: lehnt man bei offenem Benutzer-Panel die Rückfrage nach „Zurück“ ab, steht
  der Verlauf wieder richtig; ein zweites „Zurück“ fragt erneut, statt die Einstellungen ohne Rückfrage zu verlassen.

## 2026-12-04 – tiefe-notfall

Eine Migration (doku `202612041200_rmm_bereitschaft`). Kein neuer Env-Schlüssel; der Dienst doku bekommt das
vorhandene `PORTAL_CONTEXT_SECRET` (`docker-compose.yml`, an der `.env` ändert sich nichts).

- **Betrieb – Notfall-Handbuch** `docs/betrieb/notfall.md` für Dritte: Notfallmappe, vier Lagen (App klemmt, alles
  steht, Server weg, Einbruch), Verbote, jährliche Probe. Neuaufbau mit **`scripts/restore.sh <Backup>`** (`--dry-run`):
  spielt genau den Umfang aus `backup-scope.sh` zurück und läuft nur auf einem leeren Server. Die abgetippte
  Befehlsfolge in `backup.md` kannte nur 10 der 18 Volumes und ist ersetzt.
- **portal – Geräte**: Kundenkontakte sehen Liste und Detail der Geräte ihres Kunden (Typ, Modell, Betriebssystem,
  Standort, online/offline, offene Alarme als Zahl, Patchstand, Alter, Garantie). Je Kunde schaltbar in der
  Kundenakte (Bereich „Geräte“, Vorgabe aus). doku liefert über `/api/internal/portal/devices` nur dem Portal.
- **doku – Bereitschaft und Eskalation** (RMM › Benachrichtigungen): Bereitschaftspläne mit Schichten, Vertretungen
  und Rückfall-Empfänger; bis zu fünf Eskalationsstufen je Alarmregel (E-Mail/SMS, fester Empfänger oder wer Dienst
  hat). Bestätigen oder Auflösen beendet die Kette; Notaus, Wartung und Eingangsstörung halten sie an.

## 2026-12-03 – image-pruefung

Keine Migration, keine neuen Env-Schlüssel. Neuer Cron-Eintrag (bestehende Installationen von Hand, siehe unten).

- **Betrieb – Image-Prüfung** `scripts/image-scan.sh` (sonntags 04:20, `install.sh` trägt den Cron ein; bestehende
  Installationen: `20 4 * * 0 /opt/stack/scripts/image-scan.sh >> /var/log/stack-image-scan.log 2>&1`): Paketstände
  aller laufenden Images (apk, dpkg, `package-lock.json`) gegen die öffentliche Datenbank OSV, ohne fremden Scanner
  auf dem Server. Gemeldet wird nur, wofür es eine Korrektur gibt; Alarm über den neuen gesperrten status-Monitor
  „Image-Prüfung“ erst über der Frist (eigene Images 14 Tage, Hersteller-Images 45). Siehe `docs/betrieb/backup.md`.
- **Alle eigenen Images – Sicherheitsupdates des Unterbaus** beim Bau (`apk upgrade` bzw. `apt-get upgrade` nach
  `FROM`). Die offiziellen Basis-Images hinken den Paketquellen Wochen hinterher (erster Lauf: openssl, busybox, zlib
  in 20 Images offen). Das Bau-Argument `OS_REFRESH` (Kalenderwoche) erneuert die Schicht wöchentlich; gesetzt von
  `images-auffrischen.sh`, `update.sh` und `install.sh`.

## 2026-11-13 – sicherheitsupdates

Ergebnis des Sicherheits-Grundchecks (Befunde 1–5). Keine Migration, keine neuen Env-Schlüssel.

- **remote – MeshCentral 1.2.5 → 1.3.1** (Sicherheitsupdate gegen aktiv ausgenutzte Übernahmen; 1.2.6 brachte
  Agent-Signaturprüfung). Die von doku nachgebildeten Stellen (`decodeCookieAESGCM`, `adddeviceuser`,
  `?login=`-Verarbeitung, Agent-Pfade in `webserver.js`, `entrypoint.sh`, Konfigurationsschlüssel) sind gegenüber
  1.2.5 unverändert; `doku/lib/mesh-control.live.test.js` gegen einen Wegwerf-Container 1.3.1 grün.
- **caddy, dashboard, authbrand, shared – `caddy:2.11.9-alpine`** statt floating `caddy:2-alpine` (lief 2.11.4).
  `scripts/ci.sh` validiert mit demselben Image.
- **postgresql – `postgres:16.16-alpine`** (Minor-Update, 16.15 → 16.16, Datenverzeichnis bleibt).
- **Betrieb – wöchentliches Docker-Aufräumen** `scripts/docker-aufraeumen.sh` (Build-Cache > 7 Tage, unbenutzte
  Images > 14 Tage, Volumes bleiben), Cron sonntags 05:00 auch in `install.sh`.
## 2026-11-13 – tickets-einstellungen

Einstellungen des Service Desk neu gegliedert (Audit B, Paket W1-T): sechs Bereiche (Service-Level, Eingang, Abläufe,
Stammdaten, Ortung, Erweitert) mit eigener Adresse `#/<bereich>/<unterseite>` statt der Sammelseite `#/admin` und einer
zweiten Navigationsspalte; frühere Adressen leiten weiter. Ein Speichermodell (Autosave, kein Speichern-Knopf).
„Wartungspläne“ heißen Wiederkehrende Tickets, Gruppen heißen Teams (nur Beschriftungen). Keine API-, Datenbank- oder
Rechteänderung. Inventar: `docs/plans/2026-11-13-tickets-einstellungen.md`.

## 2026-11-13 – ortung

Besuche beim Kunden automatisch erfassen (tickets). Migration 56 (rein additiv: `ortung_devices`, `ortung_places`,
`ortung_visits`). Neuer offener Pfad `/api/public/ortung/owntracks` im bestehenden Caddy-Zweig `/api/public/*`, Schutz
durch Gerätetoken. Neuer optionaler Env-Schlüssel `ORTUNG_GEOCODER_URL` (Vorgabe OpenStreetMap Nominatim, `off`
schaltet die Ortssuche ab).

- **tickets – Handy einrichten**: OwnTracks (HTTP-Modus) mit Einrichtungslink `owntracks:///config?inline=…`;
  Passwort einmal im Klartext, gespeichert nur als SHA-256. Rate-Limit je Gerät, Fehlversuch-Sperre je IP.
- **tickets – Bereiche**: Büro und die nächstgelegenen Kunden (höchstens 19, iOS-Grenze 20) gehen per `cmd setWaypoints`
  in der Antwort ans Handy. Keine Bewegungsspur, die letzte Position wird überschrieben.
- **tickets – Besuche** (`#/besuche`, Eintrag in der Leiste mit Zahl): Ankunft/Abfahrt aus Bereichsereignissen, Rückfall
  über `inrids`; Vorbeifahrt unter Mindestaufenthalt verworfen; Anfahrt seit der letzten Abfahrt, Rückfahrt bis zum Büro.
  Buchen = Tätigkeit Vor-Ort-Service + Reisezeit (RZ) je Fahrt, auf ein offenes oder neues Ticket. Pausieren, Gerät
  entfernen (löscht unbestätigte Besuche), Aufbewahrung einstellbar.
- **tickets – Einstellungen „Ortung & Besuche“**: Büro, Radius, Mindestaufenthalt, längste Fahrt, Aufbewahrung,
  Reiseart; Kundenorte aus dem Kundenstamm mit Ortssuche und Koordinaten von Hand; Geräteübersicht ohne Positionen.
- **know – Handbuch**: Kapitel „Besuche beim Kunden automatisch erfassen“.

## 2026-10-05 – rp-nachzug

Befunde des Browser-Checks der Welle rp auf Produktion (alle vorbestehend) in doku. Keine neuen Routen, Tabellen oder
Env-Schlüssel, keine Migration. Der Demo-Seed bereinigt beim nächsten Lauf (`node seed-demo.js`, vorher `--dry-run`).

- **doku – Rechte (F1)**: „Letzte Änderungen“ der Kunden-Übersicht und Datenpflege › Änderungsverlauf liefern ohne
  „RMM ansehen“ keine RMM-Einträge mehr (Befehle wie „Neustart-Rückfrage … · Patch-Engine“, Alarme, Agenten, Richtlinien) —
  serverseitig, dieselbe Regel wie der Verlauf der Geräteseite (`lib/device-audit.js`).
- **doku – Gruppenregeln (F2)**: Ja/Nein-Felder (Secure Boot, Neustart ausstehend, Defender, Firewall, Dienst) bekommen im
  Regel-Editor eine Auswahl ja/nein und nur „ist gleich“, „ist nicht“, „ist leer“; der Server versteht ja/nein, an/aus,
  true/false, 1/0 und lehnt Unbekanntes mit Grund ab, statt es still als „nein“ zu lesen.
- **doku – Neustart-Rückfrage (F3)**: an ein Gerät, das über eine Stunde still ist, oder neben einer noch offenen Rückfrage
  geht keine neue hinaus (bisher alle ~90 Minuten eine weitere samt Verlaufseintrag); die Anfrage wartet mit Grund unter
  „Letzte Antwort“. Vorhandene Rückfragen und Einträge bleiben.
- **doku – Demo-Seed (F4)**: erfundene RMM-Daten nur noch an Agenten, die der Seed selbst angelegt hat (MachineGuid aus dem
  Seed) — ein echter Rechner in einem Demo-Kunden bleibt unberührt (Inventar-Tiefe, Geräte-Ereignisse, Gesundheitsverlauf,
  Berichtsverlauf). Die Bereinigung löscht Demo-Hardware (Seriennummern „DEMO-…“) an echten Agenten; die Demo-Regel
  „Gesundheit unter 40“ heißt wie ihr Auslöser „Gesundheit unter 60“.
- **doku – Compliance-Bericht und Geräteseite**: Standort im Bericht wie in Liste und Geräteseite (Doku-Gerät vor
  Installationsprofil); „kein TPM“ und Secure Boot „aus“ auf der Geräteseite als Hinweis „!“ wie im Bericht.

## 2026-10-05 – rp-doku-rest

Restposten der Reviews vom 2026-10-02 (niedrig) in doku. Keine neuen Routen, Tabellen oder Env-Schlüssel, keine Migration.

- **doku – ohne „RMM ansehen“**: Geräteliste (Kunde › Geräte, Kunde › Überblick) und Info-Karte der Geräteseite zeigen nicht
  mehr den letzten Lauf des Collectors („Zuletzt gemeldet“, „Quelle“, „Stand …“, Spalte „Verbindung“); der Server liefert
  dort ohne das Recht auch keine Alarmzahl und keinen Agenten mehr. Der Zustand heißt in der Liste „– nur mit RMM-Recht“ statt
  „ohne Agent“ (wie der Gerätekopf). Vorschläge zur Datenpflege ohne den ungenutzten Rechnernamen des Agenten.
- **doku – Wartungsliste**: jedes laufende oder geplante Einzelfenster bleibt in der auf 200 Zeilen gekappten Liste, auch bei
  einer Serie für viele Geräte oder vielen gleichzeitig laufenden Terminen; gekürzt werden zuerst Serien und ihre Termine.
- **doku – „n Geräte nicht abgleichbar (Fernsteuerung)“**: zählt je Zeile der Geräteliste (zwei Agenten an einem Gerät = ein
  Gerät); der Zusatz „(Agent ohne Geräteeintrag)“ hängt am Eintrag, nicht mehr am Namen.
- **doku – Aktivitäten (Import-Abgleich)**: ein Feldname im Freitext („…, standort: EG“ in den Bemerkungen) zerlegt den
  Eintrag nicht mehr; ein unbekanntes Feld steht als „Angabe geändert“ ohne Wert da.
- **doku – Köderkarte**: bei einem Agenten vor 2.8 steht die Einstellung neutral „– an“ statt grün „✓ an“.

## 2026-10-05 – rp-stack

Restposten Stack und Betrieb. Migration status 17 (additiv: `heartbeat_state.last_beat_ok`), sonst keine neuen Routen oder
Env-Schlüssel. status neu bauen (Image enthält jetzt `bin/`).

- **status – Backup-Heartbeat**: der gesperrte Monitor „Tägliches Backup“ war seit dem 16.09. „überfällig“, weil nichts ihn
  pingte. `scripts/backup.sh` meldet jetzt ohne Token im Skript über `docker compose exec -T status node bin/heartbeat.js`
  (derselbe Codepfad wie `/h/<token>`, `lib/heartbeat.js` `recordBeat`): Erfolgssignal am Ende, bei jedem Abbruch per
  EXIT-Falle einen Fehlschlag (Monitor sofort gestört, „Fehlschlag gemeldet …“). Best effort — ein nicht erreichbares status
  lässt das Backup nie scheitern. Auch `/h/<token>?fail=1` meldet einen Fehlschlag. `docs/betrieb/backup.md`.
- **settings – Auslöser per E-Mail**: war schon umgesetzt (`notify.plan` vergleicht Benutzername oder E-Mail, ohne Groß-/
  Kleinschreibung); neue Tests für `notifyActor` und den Posteingang mit E-Mail als Auslöser.
- **Installer – Erreichbarkeitsprobe**: zeigt ein A-Record nicht auf die Maschine (NAT, Portfreigabe, Dyn-DNS), startet
  `pruefe_dns` kurz `python3 -m http.server` auf Port 80 mit Zufallstoken und ruft ihn über den öffentlichen Namen ab; Treffer =
  DNS und Portfreigabe in Ordnung. Port 80 belegt oder python3 fehlt: übersprungen. Ergebnis bleibt weich, der Listener wird in
  jedem Fall beendet. `docs/betrieb/installation.md`.
- **Seitenleiste – Kontrast**: der Zähler des aktiven Eintrags (`.side-nav-count`) ist eine Stufe dunkler (hell zuvor 4,48:1, jetzt
  mindestens 4,67:1; dunkel mindestens 5,60:1). Nur `shared/tokens.css`.
- **Kommentare**: „web-Netz“ in 13 Dateien auf das Netz `edge` aus dem Netzplan umgestellt (nur Kommentare).
- **CI**: `scripts/ci.sh` nimmt für die DB-Tests das Netz, an dem der Postgres-Container wirklich hängt
  (`scripts/ci-db-netz.sh`), nicht nur „stack_db, sobald es existiert“.

## 2026-10-05 – rp-automatik

Restposten der Welle „RMM-Lücken“ (Review rl-w1, Befunde 3–10), Migration doku 078.

- **Automatik: Bedenkzeit** – Regeln mit Geräte-Aktion warten beim Anlegen, Einschalten und Ändern von Auslöser,
  Bedingungen, Aktionen oder Kunde die Bedenkzeit ab, wenn ein betroffener Kunde sie an hat (Regel für alle Kunden:
  irgendein Kunde). Stand „! Bedenkzeit bis …“, Abbruch schaltet die Regel aus.
- **Automatik: Notaus** – hält nur noch Regeln mit Geräte-Aktion an; reine Ticket-/Benachrichtigungsregeln laufen weiter.
- **Automatik: Neustart-Schleife** – „Gerät neu gestartet/offline/online“ mit Skript oder Job nur mit ≥ 24 h Abstand je
  Gerät (auch für ältere Regeln), Job mit Neustart-Schritt auf diese Auslöser abgelehnt.
- **Automatik: höchstens einmal** – Schritt „wird ausgeführt“ vor jeder Handlung, Befehle tragen den Schritt-Schlüssel
  (eindeutig je Lauf); nach einem Neustart von doku kein doppelter Befehl. „Ticket anlegen“ wiederholt vorübergehende
  Fehler mit wachsendem Abstand.
- **Automatik: Agent ohne Doku-Gerät** – Skript, Dienst, Job und Wecken laufen über den Agenten; Tag/Wartung melden,
  dass das Gerät zugeordnet werden muss.
- **Öffentliche API (RMM)** – tickets prüft die Kundensichtbarkeit vor jeder Handlung (404 ohne Seiteneffekt); der
  Verlauf in doku nennt den Schlüssel-Besitzer mit Mailadresse wie die Oberfläche.
- **SMS** – Query-Werte der Gateway-Adresse (mögliche Provider-Schlüssel) in allen Fehlertexten maskiert.
- **Kundengruppen** – der Abgleich hängt nicht mehr an einem Kunden, den doku nie übernimmt.
- **Betrieb** – `SMS_GATEWAY_*`, `SMS_DAILY_CAP`, `RMM_DEVICE_EVENTS_DAYS` (doku) und `API_ACTION_RATE_MAX` (tickets) in
  Compose, `.env.example`, Secret-Manifest und Installer.

## 2026-10-05 – rp-agent29

Agent 2.9.0 „Inventar-Tiefe“ (Spec agent-29 Paket A; Paket B „Werkzeuge“ bleibt Spec) und zwei Befunde aus dem Review
Welle H. Gebaut und getestet, **kein Release**: MSI-Build auf dem VPS, Signieren und Test-PC folgen (agent/README.md §2.9).
Migration doku **080** (rein additiv). Neue Route `GET /api/rmm/customers/:id/hardware/agents/:agentId` (rmm.view). Keine
neuen Env-Schlüssel, keine neuen Rechte. doku vor dem Agenten ausrollen; ein älterer doku-Server ignoriert den neuen Block.

- **agent 2.9.0 – Block `hardware` im Vollinventar** (Formatversion 4, nur lesend, ohne Netzwerkzugriff, jeder Teil einzeln
  fehlertolerant, höchstens 10 s): Prozessor, Speicherriegel, physische Platten (SSD/HDD/NVMe), physische Netzwerkadapter,
  BIOS/Firmware-Art, TPM, Secure Boot, Akku-Gesundheit, Monitore (EDID), USB nach Art, Entra ID, Betriebssystem-Details
  (Edition, Installation, letzter Start, Gebietsschema, Zeitzone, .NET, PowerShell, Office, Browser, Java,
  Windows-Funktionen, Store-Apps) und die letzte interaktive Anmeldung. Fehlendes mit Grund in `hardware.notes`;
  `--skip hardware`.
- **agent – Review Welle H N2/N3**: Zeitpunkte der Vertrauensliste und signierter Befehle nur noch als ISO 8601 wie der
  Server; ungültiges UTF-8 in `clientDataJSON` ist „invalid“ mit Grund statt einer Ausnahme.
- **doku – Übernahme**: Block vor dem Speichern geprüft und begrenzt (kein Objekt oder > 256 KB → nur der Block verworfen),
  je Agent in `rmm_device_hardware`; ein Inventar ohne Block (Agent < 2.9) lässt den Stand stehen.
- **doku – Geräteseite › Details**: Hardware und BIOS (Prozessor, Riegel, TPM/Secure Boot/Entra ID mit Zeichen und Wort,
  Akku, Monitore, USB, Hardwarealter „geschätzt“ nur ohne Anschaffungsdatum), Laufwerke (physische Datenträger),
  Netzwerkadapter (physische Adapter) und neu **Betriebssystem und Software**. Älterer Agent: „nicht gemeldet (ab Agent 2.9)“.
- **doku – Gruppen, Checks, Grundschutz, Bericht, Zeitleiste**: Gruppenfelder hw.tpm, hw.secureBoot, hw.entra,
  hw.batteryHealth, hw.cpuName, sw.officeVersion; Checks „Kein TPM“, „Secure Boot aus“, „Akku-Gesundheit unter …%“,
  „BitLocker aus“; Grundschutz-Regeln „TPM 2.0 vorhanden und bereit“ und „Secure Boot an“; Compliance-Bericht mit TPM,
  Secure Boot (nur „prüfen“) und Entra ID; `hardware.changed` für Speicherriegel, Platten und Monitore.
- **doku – Demo**: Hardware-Block je Demo-Gerät (Stufe `runHardware`, Marke `rmm_demo_hardware`).
- Agent-API 1.6 (`docs/agent-api.openapi.yaml`), Handbuch „Überwachen und alarmieren“ (Hardware und Software eines Geräts,
  TPM/Secure Boot im Grundschutz).

## [Unreleased]

### Welle J (2026-10-02): Nachbesserungen aus dem Browser-Check der Welle I

Paket Q4, sechs niedrige Befunde aus dem Staging-Check der Welle I. Keine neuen Funktionen, Routen, Tabellen oder
Env-Schlüssel; keine Migration. customers und doku zusammen ausrollen (die Kachel „Geräte“ trägt eine zweite Fassung,
die der Kundenstamm kennen muss; ohne ihn zeigt die Kundenakte nur die freie Fassung).

- **doku – Handy-Karten (Kunde › RMM-Einstellungen)**: „Woher“ und „Weicht ab“ standen als Buchstabenstapel da. Ursache:
  eine Kartenzelle ist auf dem Handy eine Flex-Zeile, und loser Text neben Elementen wurde darin zu mehreren schmalen
  Spalten. Der Inhalt steht jetzt in einem Hüllelement (`cardCellHtml`) – in der Richtlinie des Kunden, bei Standorten und
  Geräten mit eigener Richtlinie, am Gerät (Richtlinie), in RMM › Richtlinien und in den Tabellen von Datensicherung,
  Virenschutz und Software-Updates (gleiche Ursache, am echten Programm gefunden). Oberhalb von 640 px unverändert.
  Neuer Wächter `doku/test/card-cells.test.js`.
- **customers – Kundenakte › Überblick › Risiken**: die Kachel „Geräte … davon n mit Problemen“ zählte Geräte mit offenen
  RMM-Alarmen mit und zeigte die Zahl auch Konten ohne „RMM ansehen“. Jetzt nennt sie dort nur, was die Dokumentation
  selbst weiß („davon 2 mit abgelaufener Garantie“); mit dem Recht bleibt „davon n mit Problemen“. Technisch `withPerm`
  an der Kachel (doku liefert beide Fassungen, der Kundenstamm wählt je Aufrufer und liefert das Feld nie aus).
- **doku – Gerätekopf ohne „RMM ansehen“**: neben „Zustand nur mit RMM-Recht“ stand „Kein Kontakt (nur Dokumentation)“. Jetzt
  nennt der Kopf nur den Grund.
- **doku – „n Geräte nicht abgleichbar (Fernsteuerung)“**: ein entzogener oder abgemeldeter Agent ohne Geräteeintrag zählt nicht
  mehr (er steht in keiner Liste); ein aktiver Agent ohne Geräteeintrag wird im Titel benannt („(Agent ohne Geräteeintrag)“,
  „davon n …“), und der Link führt auf die Geräteliste mit dem Filter „Agent ohne Gerät“, wenn es keine Geräte zum Anzeigen gibt.
- **doku – Gerät › Aktivitäten**: die Einträge nannten interne Feldnamen („machine_guid“, „bemerkungen“, „general_devices.passwort“).
  Jetzt stehen die Beschriftungen aus der Feldkarte der Geräte („Machine GUID“, „Bemerkungen“); Zugangsdaten nie mit Wert, nur
  „Zugangsdaten geändert“. Gilt für Geräteseite, Scan-Seite und den Feed der Aktivitäten.
- **shared – Kontrast** (streng 4,5:1): die Zähler der Seitenleiste (RMM › Alarme „11“: 4,42 → 5,24; die graue Zahl am aktiven
  Eintrag 4,11 → 4,83) haben einen deckenden Grund; `--accent` ist im dunklen Thema eine Spur heller (#64a1d7 → #68a5d9:
  go „30 Tage“ und der aktive Eintrag der Seitenleiste 4,41 → 4,62).
- Entscheidung: Vorfall-Zeilen in „Probleme“ für Konten ohne „RMM ansehen“ bleiben sichtbar (Vorfälle gehören zum
  Notfallhandbuch mit eigenem Recht).

### Welle I (2026-10-02): Netz-Segmentierung, Nachbesserungen Welle G und H

Aus den Paketen I1 Netz-Segmentierung Stufe 1, Q2 Nachbesserung Welle G (aus Browser-Check und Review der Welle G)
und Q3 Nachbesserung Welle H (aus dem Browser-Check der Welle H auf dem Staging-Klon: 0 hoch, 0 mittel, 7 niedrig,
2 Hinweise; nicht live prüfbar blieb der echte Signierfluss mit einem Agenten 2.8). Keine neuen Funktionen, Routen oder
Env-Schlüssel. Migration: doku 077.

#### Sicherheit
- **Docker-Netze nach Aufgabe getrennt** statt eines gemeinsamen Netzes `web`: `edge` (Caddy und Apps),
  `db` (Postgres ↔ know, doku, go, profile; ohne Internet), `auth-db` (Postgres ↔ Authentik; ohne
  Internet), `auth` (Caddy, authbrand, settings ↔ Authentik), `remote` (Caddy, doku ↔ MeshCentral).
  Eine App mit Lücke erreicht Authentik, MeshCentral und Postgres nicht mehr, außer sie braucht es.
  Netzplan, Kanten-Tabelle und Runbook: `docs/betrieb/netze.md`.
- Authentik nimmt `X-Forwarded-*` aus allen privaten Bereichen an (neue Netze bekommen freie Subnetze,
  auch 192.168.x); erreichbar ist es nur noch für Caddy, authbrand und settings.
- Wächter `scripts/test/compose-networks.test.js` und CI-Schritt mit `docker compose config`: jede
  Dienst-zu-Dienst-Verbindung aus dem Code braucht einen Eintrag in `scripts/netze/netzplan.json` und
  ein gemeinsames Netz; Infrastruktur erreicht nur, wer laut Plan darf.
- Betrieb: beim Ausrollen erzeugt `docker compose up -d` jeden Container einmal neu (kurze
  Unterbrechung). Kein Netz ist mehr extern — `install.sh` legt keins mehr an (früher `web`), das
  ungenutzte `netz_anlegen` ist entfallen. Keine Migration, keine neuen Env-Schlüssel.

#### Geändert
- **doku – Geräteseite ohne „RMM ansehen“** (Hinweis 8, vorbestehend): Messwerte (Prozessor, Arbeitsspeicher, Laufwerke),
  Defender/Firewall/BitLocker, Neustart und angemeldeter Benutzer, offene Alarme und die Befehle im Verlauf gibt es nur noch
  mit `rmm.view`. `GET /api/general-devices/:id/detail` liefert sie ohne das Recht nicht (`metrics: null`, `alerts: []`, im
  Verlauf nur die Änderungen an den Feldern des Geräts) und fragt `rmm_device_metrics`/`rmm_alerts` gar nicht erst ab; die
  Oberfläche blendet die Abschnitte aus (Reiter **Alarme** und Details › **Laufwerke** fehlen, die linke Spalte zeigt nur
  das Netzwerk aus der Dokumentation) und zeigt nie ein „Keine offenen Alarme“/„Noch keine Messwerte“, das nur das fehlende
  Recht verdeckt. Dieselbe Abfrage des Verlaufs (`lib/device-audit.js`) nutzt die Scan-Seite: ohne Recht keine Befehle in den
  letzten Aktivitäten. Die Route wohnt jetzt in `lib/device-detail-routes.js` (unverändert verschoben, nur mit dem Recht-Zweig).
  Review Welle I: auch der **Agent im Gerätekopf** (Rechnername, Version, Kontakt, Freigabe, Quarantäne) und das
  **Live-Inventar** (Hardware und BIOS) kommen nur noch mit `rmm.view` (`agent: null`, `liveInventory: null`, keine Abfrage
  danach) — wie die Scan-Seite. Der Kopf sagt ohne das Recht „– Zustand nur mit RMM-Recht“ statt „ohne Agent“, die Karte
  „Kein Agent“ und der Platzhalter „Live-Inventar … hat keinen“ erscheinen nicht. Die Vorschläge zur Datenpflege bleiben.
- **doku – Seite Signierschlüssel ohne „Skripte ausführen“** (Befund 4): statt der allgemeinen „Kein Zugriff“-Seite plus eines
  ungefangenen Fehlers in der Konsole ein Leerzustand „Signierschlüssel brauchen das Recht Skripte ausführen“, ohne eine
  Anfrage an die Schlüssel-API (kein 403); der Eintrag in der Seitenleiste fehlt ohne das Recht weiter. Ursache des
  ungefangenen Fehlers war der Start der Oberfläche (`.then(() => route())` reichte das schon behandelte Versprechen weiter) —
  das betraf jede Seite, die beim Direktaufruf mit 403/404 endet.
- **doku – Befehl anlegen im Modus „warnen“** (Befund 5): der Hinweis „Unsigniert gesendet …“ erscheint sofort nach dem
  Anlegen, nicht erst nach der Zustellung (bei einem Offline-Gerät bis zu 25 s). Die Werkzeuge (`rmmRun`) und „Skript
  ausführen“ legen den Befehl ohne `wait` an und warten danach über `GET /api/commands/:id?wait=25` — dieselbe
  Gesamtwartezeit, die Zustell-Logik des Servers bleibt unberührt.
- **doku – Köderkarte bei Agent vor 2.8** (Befund 6): statt des grünen „✓ keine Auslösung“ steht neutral „– Köder erst ab
  Agent 2.8“ (kein Schutz vortäuschen).
- **Handy – Richtlinien-Karten** (Befund 7, vorbestehend): Einstellungsname und Hilfetext stehen auf den Karten unter
  640 px untereinander (Titelzelle `data-card="title"` in Kunde › RMM-Einstellungen › Richtlinie und Gerät › Einstellungen ›
  Richtlinie), nicht mehr Buchstabe für Buchstabe in zwei schmalen Spalten. Dazu `shared/tokens.css` (nur im Handy-Block):
  die Titelzelle einer Kartenzeile ohne Etikett daneben schrumpft nicht mehr auf 0 px (`min-width: 1px`) — das betraf auch
  andere Titelzeilen ohne Status (RMM › Gruppen, Mitglieder). Desktop unverändert.
- **doku – Kachel „Befehlswarteschlange“ in status** (Prod-Check Hinweis c): stand seit Tagen auf „gestört“ (24 wartend,
  ältester seit 96 min), weil die erfundenen Agenten der Demo-Kunden nie Befehle abholen. `GET /metrics` zählt jetzt nur
  wartende Befehle echter Kunden innerhalb ihrer Gültigkeit (`doku/lib/queue-metrics.js`) — Demo-Kunden und noch nicht
  aufgeräumte abgelaufene Befehle nicht; die Namen der Kennzahlen bleiben. Der Aufräumlauf setzt abgelaufene Befehle auch bei
  Demo-Kunden schon auf „abgelaufen“ (jede Minute), mehr war dafür nicht nötig.
- **Statuswörter erreichen 4,5:1** (Prod-Check Hinweis d): „erledigt“ (4,14) und „Warnung“ (4,36) im hellen, „wartet“ (4,24)
  im dunklen Thema — die Farben standen auf getönten Flächen (`--surface-2`, eigene Pille). `--ok` #3f7d4e → #3b7549, `--warn`
  #856009 → #815d09 (hell), `--accent` #5b9bd5 → #64a1d7 (dunkel) in `shared/tokens.css`; `scripts/test/status-contrast.test.js`
  rechnet nach und ist am Browser-Messwert geeicht. (`remote/theme/theme.css` und die PDF-Farben führen eigene Kopien der
  Hexwerte und bleiben unverändert.)

#### Behoben
- **customers/doku/dashboard – RMM-Inhalte nur mit „RMM ansehen“** (mittel): Nutzer ohne `rmm.view` sahen die
  Kennzahlen „Offene Alarme“ und „Geräte offline“, in „Offene Probleme“ die Einträge aus doku (Agent offline,
  Virenschutz, Backup, verbotene Software, Zugänge, Abgleiche, Dauerwartung), Heute und Glocke sowie die Cockpit-Zeilen
  „stille Rechner“. doku kennzeichnet jetzt seine Einträge mit dem nötigen Recht (`perm`; gesperrt ist der Vorgabewert,
  frei bleiben nur Fristen für Lizenzen, Garantien, Ablaufdaten und Zugangsdaten-Erneuerung), customers filtert beim
  Ausliefern je Aufrufer: eine Rechteänderung wirkt sofort, ohne Rechteauskunft bleibt es zu, Administratoren sehen alles,
  `perm` verlässt den Kundenstamm nie. Das Dashboard blendet beide Kennzahlen ohne das Recht aus (Antwortfeld
  `restricted`), statt ein „0 · Nichts offen“ zu zeigen. Mit Recht bleiben Zahlen und Einträge unverändert. Übergang
  beim Ausrollen: ein doku ohne Kennzeichnung verliert für Nutzer ohne Recht trotzdem die bekannten RMM-Zeilen.
  Handbuch „Benutzer und Rechte“ und „Anmelden und bedienen“.
- **doku – Aktivitäten**: die Wartungs-Einträge heißen auch für Nutzer ohne RMM-Recht und auf der Scan-Seite „Wartung
  gestartet“, „Wartung beendet“, „Wartungsserie angelegt/gelöscht …“ statt `maintenance-started` (eine Wörterliste
  für Feed und Verlauf; Unbekanntes heißt „Geändert“, nie der rohe Schlüssel).
- **doku – Karte Grundschutz auf der Geräteseite**: erfüllte Regeln sind unter „n erfüllt“ eingeklappt; Abweichungen
  und Unbekanntes bleiben sichtbar.
- **doku – Editor „Soll-Vorgaben“**: Speichern und Abbrechen stehen in einem fixierten Fuß (immer sichtbar, auch im
  Formular mit Raster), die Regelblöcke füllen zwei Spalten ohne Lücken, Schwere und „Gilt für“ stehen ab 560 px
  nebeneinander, auf dem Handy untereinander und kompakt. Bausteine `.dialog-foot`, `.field-groups.is-columns`,
  `.field-row.is-1-2` in `tokens.css`, beschrieben in `design.html`.
- **doku – Wartungsdialog**: prüft vorab im Dialog, ob ein Fenster länger als 30 Tage dauert, ob das Enddatum der
  Serie in der Vergangenheit liegt und ob die Serie die ganze Woche abdeckt (mit den Texten des Servers); lehnt der Server
  ab, bleibt der Dialog offen, die Eingaben bleiben, der Fehlertext steht im Dialog.
- **doku – Lagebild-Karte Grundschutz**: die Zeile „Kunde · Vorgabe · seit“ bricht um (ab 641 px) und trägt den ganzen
  Text als Hinweis, statt abgeschnitten zu werden; das Handy bleibt wie bisher.
- **doku – „n Geräte nicht abgleichbar (Fernsteuerung)“**: der Eintrag nennt die Geräte (bis drei, dann „und n
  weitere“) und führt auf die Geräteliste des Kunden, die nur die betroffenen zeigt (`?filter=fernsteuerung`).
- **tickets – Monatsbericht-PDF**: ein Tabellenkopf bleibt nicht mehr allein am Seitenende (Umbruch vor der Tabelle,
  z. B. vor „Fristen“), und „Abgerechnet“ bricht nicht mehr mitten im Wort um.
- **tickets – Monatsbericht auf dem Bildschirm** zeigt den Block „Sicherheits-Grundschutz“ wie das PDF. Entscheidung:
  den Kundenbericht darf weiter erzeugen, wer Monatsberichte sehen darf — auch ohne „RMM ansehen“ (Lieferung an den
  Kunden, keine RMM-Bedienung); ein Test hält das fest. Handbuch „Berichte und Monatsbericht“.
- **doku – Review-Reste**: die Zugangsliste (`/api/customers/:id/enrollment-profiles`) lehnt eine ungültige Kunden-ID mit 400
  ab statt 500; „Zugang ausstellen“ erscheint für jeden mit dem Recht `rmm.enrollment.manage`, nicht nur für die
  Administratorgruppe; Grundschutz Firewall: ein ausdrücklich ausgeschaltetes Profil ist eine Abweichung, auch wenn
  der Agent die übrigen nicht lesen konnte; der Abgleich sperrt vor dem Rechnen (zwei gleichzeitige Läufe überschrieben
  sich); eine leere Knotenliste von MeshCentral gilt als Fehler und nicht als „alle ohne Knoten“; die Wartungsliste
  zeigt Einzelfenster vor den Serienterminen und meldet `total`/`truncated` samt Hinweis „Angezeigt werden n von m“;
  `maintenance.started/-ended` tragen keinen Freitext-Grund mehr (Zeitleiste, Webhooks); Migration 077 setzt für Fenster,
  die beim Einspielen von 066 schon liefen, auch die Ende-Marke (kein „Wartung beendet“ ohne „Wartung begonnen“).
- Seite Signierschlüssel, Vertrauensliste: „… erst nach dem nächsten Hochladen kann können sie signieren.“ (Befund 1) —
  jetzt „können sie“ bzw. „kann er“.
- Attention „1 unsignierte Befehl in 24 h“ (Befund 2) — Singular „1 unsignierter Befehl“.
- Hochladen der Vertrauensliste mit der unsignierten Exportdatei (Befund 3): „Die Datei ist nicht signiert – erst mit
  sign-trustlist.mjs signieren“ statt „Feld trustlist fehlt“; alle anderen Ablehnungen unverändert.

### Welle H (2026-10-02): signierte Befehle, Agent 2.8, Köderdateien

Aus den Paketen H3 Agent 2.8.0 (gebaut, Rollout nach Code-Signing), H2 Signierte RMM-Befehle und H4 Grundschutz-2.
Skriptversionen und heikle Befehle tragen eine WebAuthn-Signatur (ES256) des Technikers, der Agent prüft sie gegen eine
offline signierte Vertrauensliste. Format: `docs/rmm/signatur-format.md`. Migrationen: doku 069 (Schlüssel,
Signaturspalten), 070 (Vertrauensliste, Sperrprotokoll der Automatik), 076 (`rmm_canary_hits`).

#### Hinzugefügt
- **Agent 2.8.0 – signierte Befehle** (Signaturformat v1): der Agent holt die offline signierte Vertrauensliste
  (`GET /api/agent/v1/trustlist`, ETag, beim Start und stündlich; ältere Listen werden abgelehnt) und prüft
  signaturpflichtige Befehle selbst — WebAuthn ES256, Challenge, rpId, UV, Nutzlast gegen den gelieferten Befehl
  (Parameter, Skripttext, Geheimnisse), ± 5 min Serverzeit. Modus `signedCommands` aus der Richtlinie: `off` (Vorgabe)
  wie bisher, `warn` führt aus und meldet `signature: <Klasse>`, `enforce` lehnt ab („Signatur: <Klasse>", Exitcode 7).
  Liste der signaturpflichtigen Typen fest im Agenten (auch Fernsteuerung einrichten sowie
  Herunterfahren/Neustart-Rückfrage auf Servern). Signaturen müssen auf dem eigenen Server entstanden sein, die
  Serveruhr zählt dafür höchstens ± 24 h, ausgeführte signierte Befehle lassen sich nicht erneut einspielen.
  Testvektoren unter `agent/Emha.Collector.Tests/vectors/` für Agent und Server.
- **Agent 2.8.0 – Grundschutz-Felder im Inventar**: Block `security` mit lokalen Administratoren, RDP/NLA, SMBv1,
  Defender-Manipulationsschutz, Firewall-Profilen (wirksamer Regelsatz) und Bildschirmsperre — nativ, unter einer
  halben Sekunde, jedes Feld einzeln `null`, wenn nicht lesbar (Felder: `agent/README.md`).
- **Agent 2.8.0 – Köderdateien** (Richtlinie `canary`, Vorgabe aus): unauffällige Dateien in den Dokumenten,
  Überwachung per Dateisystem-Ereignis und Hash; Änderung, Umbenennung oder Löschung meldet sofort einen Alarm über
  den Hilfe-Weg (`kind: "canary"`, höchstens eine Meldung je Minute, weitere Treffer gezählt), auf Wunsch Isolierung
  mit dem Skript des Vorfall-Modus, sobald mindestens zwei Köder verändert wurden (erreichbar bleiben der RMM-Server
  und die freigegebenen Adressen, Aufheben vom Server; Löschen und Ordnerumzüge melden nur). `--status` zeigt
  Signaturmodus, Vertrauensliste und Köderdateien; `--uninstall` räumt Köder weg.
- **doku – Signierschlüssel** (RMM › Konfiguration › Signierschlüssel): eigene Schlüssel anlegen (Windows Hello oder
  Sicherheitsschlüssel; nur ES256, Benutzerprüfung Pflicht, Attestation „none“, eigener CBOR-Leser) und widerrufen;
  Admins sehen alle Schlüssel und die **Vertrauensliste**: exportieren, mit `node agent/release/sign-trustlist.mjs
  trustlist.json` offline signieren (derselbe Schlüssel wie die Agent-Releases), hochladen. Prüfung beim Hochladen
  und bei jedem Laden gegen den Release-Schlüssel; Rückspiel, unbekannte und hier widerrufene Schlüssel werden abgelehnt.
- **Richtlinie „Signierte Befehle“** (`signedCommands` aus | warnen | erzwingen, Vorgabe aus, geht an den Agenten);
  „erzwingen“ nur mit mindestens zwei aktiven Schlüsseln in der Liste (Zweitschlüssel-Prinzip).
- **Signierfluss**: signaturpflichtige Befehle (PowerShell/CMD, Terminal-Öffnung, Dateien schreiben, Registry
  ändern, Fernsteuerung einrichten, auf Servern Neustart/Herunterfahren/Rückfrage — dieselbe Liste wie der Agent)
  entstehen als „wartet auf Signatur“; Windows Hello direkt nach dem Klick, Prüfung im Server wie im Agenten
  (`doku/lib/webauthn-verify.js`, alle 52 Testvektoren des Agenten), dann zustellbar. Ohne Signatur nach 5 Minuten
  verworfen; in „warnen“ auf Wunsch ohne Signatur. Skriptversionen werden nach dem Veröffentlichen signiert
  (Knopf „Signieren …“ in der Versionsliste, Spalte Signatur in der Bibliothek).
- **Agent-API 1.5**: `GET /api/agent/v1/trustlist` (ETag/304), Heartbeat `agentId`, `customerId`, `trustlistEtag`,
  Befehle tragen `signature` bzw. `script_signature` + `script.scriptId`/`version`, Ergebnisfeld `signature`.
- **Anzeige signierter Befehle**: „signiert von …, Schlüssel …, geprüft“ bzw. „unsigniert“ und das Ergebnis des
  Geräts als Zeichen und Wort in Befehlslisten und Skriptläufen; Attention „n Skripte unsigniert – Automatik
  ausgesetzt“ (erzwingen) und „n unsignierte Befehle in 24 h“ (warnen); Ereignis `rmm.signature_rejected`; Verlauf
  `signing-key-added/-revoked`, `trustlist-uploaded`, `command-signed`, `version-signed`, `signature-rejected`,
  `command-unsigned`.
- **doku – Köderdateien (ab Agent 2.8)**: Richtliniengruppe „Köderdateien“ (Vorgabe aus): an/aus, nur melden oder
  melden und isolieren, Köder je Ordner (1–6), zusätzliche Ordner (je Zeile, lokal, höchstens 10), Bedenkzeit,
  zusätzlich erreichbare Adressen, Totmannschalter — ablehnend geprüft mit denselben Grenzen wie der Agent und als
  ein Block `canary` im Heartbeat (Adressen wie im Vorfall-Modus).
- **Köder-Meldung → Vorfall**: `POST /api/agent/v1/help` mit `kind: "canary"` wird ein Treffer (`rmm_canary_hits`),
  ein Vorfall (Ransomware-Verdacht, Automatik angehalten) und ein kritischer Vorfall-Alarm, der auch im
  Wartungsfenster meldet; Ticket nach „Automatische Vorgänge“; Ereignis `rmm.canary_triggered` (nicht für
  Demo-Kunden, ohne Pfad und Benutzer). Kommt auch von Agenten in Quarantäne, die auf Freigabe warten oder keinem
  Doku-Gerät zugeordnet sind, an (bisher 403/409). Meldet der Agent „isoliert durch Köder“, übernimmt der Vorfall
  den Stand; aufgehoben wird wie immer im Vorfall.
- **Anzeige Köderdateien**: Karte „Köderdateien“ auf der Geräteseite (Richtlinie und Herkunft, Agent-Version,
  offener Vorfall, Treffer 30 Tage mit Zeichen und Wort; erste Spalte jetzt Score → Grundschutz → Köderdateien →
  „Zuletzt am Gerät“ → Leistung), Treffer in der Zeitleiste des Vorfalls (Quelle „Köderdatei“), Hinweis in „Heute“
  mit Sprung zum Gerät.
- **Demo**: Musterbau steht auf „Signierte Befehle: warnen“ (zwei unsignierte Ad-hoc-Befehle; keine Schlüssel, keine
  Vertrauensliste) und hat Köderdateien an (nur melden, keine erfundenen Treffer).
- Handbuch „Überwachen und alarmieren › Signierte Befehle“ und „› Köderdateien“, Begriffe, Webhook-Ereignisse
  `rmm.signature_rejected` und `rmm.canary_triggered`.

#### Geändert
- In „erzwingen“: Automatik nur mit signierten Skriptversionen, Agenten vor 2.8 bekommen keine signaturpflichtigen
  Befehle (auch keine vorher eingereihten), „Fernsteuerung automatisch einrichten“ pausiert. Bedenkzeit-Anträge
  signaturpflichtiger Befehle entstehen erst nach der Signatur. Der Unveränderlichkeits-Trigger der Skriptversionen
  lässt die Signaturspalten zu (signieren, nach einem Widerruf neu signieren).
- **Signierter Mindestmodus in der Vertrauensliste** (Review M3): die Richtlinie „Signierte Befehle“ kommt
  unsigniert — ein übernommener Server oder eine gestohlene Sitzung könnte sie auf „aus“ stellen. Die Vertrauensliste trägt
  deshalb optional `min_mode` (aus | warnen | erzwingen, Format v1, fehlt = aus), gewählt beim Export auf der Seite
  Signierschlüssel und offline mitsigniert. Agent 2.8 und doku rechnen mit dem strengeren von Richtlinie und
  Mindestmodus; schwächere Richtlinienwerte lehnt doku mit Hinweis ab, die Geräteseite zeigt „geerbt von:
  Vertrauensliste“, abgelehnte Befehle nennen „erzwungen durch die Vertrauensliste“, `--status` beide Werte.
  „erzwingen“ als Mindestmodus nur mit zwei aktiven Schlüsseln.
- **Vertrauensliste aus der Zukunft** (Review N4): ein Stand mehr als 10 Minuten in der Zukunft wird nicht signiert
  (Signierskript), nicht hochgeladen (doku) und nicht angenommen (Agent) — er ließe sonst jede spätere Liste als
  „älter“ scheitern. Testvektoren um drei Listen mit Mindestmodus ergänzt.
- **CMD-Skripte in „erzwingen“** (Review): die Skriptsignatur bindet keine Argumente, und cmd.exe setzt `%EMHA_NAME%`
  als Text in die Zeile — Argumente und Geheimnisse mit `& | < > ^ " ( ) % !` oder Steuerzeichen lehnen doku beim
  Anlegen und der Agent 2.8 vor dem Start ab (`mismatch`; PowerShell bekommt Werte als Daten und ist nicht betroffen).
- **Neustart-Steuerung** (Review): Rückfragen nehmen Betriebssystem, Rolle und MachineGuid des Agenten mit — vorher
  galt jedes Gerät als Server, und in „erzwingen“ scheiterte jede Rückfrage an „keine MachineGuid gemeldet“.
- **Grundschutz mit Agent 2.8**: mit gemeldetem Block heißt `screen_lock_minutes: null` „keine Bildschirmsperre
  vorgegeben“ (Abweichung) — so liefert es der Agent; andere fehlende Werte stehen als „unbekannt“ mit Grund statt
  „ab Agent 2.8“. Vertrag `docs/rmm/grundschutz-felder.md` angeglichen.
- **Vorfall-Modus**: Vorfälle eines Agenten ohne Doku-Gerät lassen sich vom Server aufheben; Abschluss schließt auch
  Köder-Alarme, die am Vorfall hängen; die Arbeitsliste führt von jedem Köder-Alarm zu seinem Vorfall.
- Aufbewahrung: Köder-Treffer solange der Vorfall offen ist und ein Jahr danach.

### Dev-Server emha01 (2026-10-02): Staging-Overlay entfernt

Staging, CI und die `/opt/work`-Klone liegen jetzt auf dem Dev-Server emha01 (1:1-Klon von Prod unter
eigener Domain, `docs/betrieb/staging.md`); der Produktiv-VPS ist allein Produktion. Entfernt:
`docker-compose.staging.yml`, `scripts/staging/`, `caddy/extra/emha-staging-edge.Caddyfile`, das
Netz `staging-link` am Caddy, die Staging-Delegation am sites-gateway und der zweite Caddyfile-Lauf in
`scripts/ci.sh`. Neu: `CADDY_DEV_TLS=local_certs` in `.env` schaltet Caddy auf interne Zertifikate
(Dev-Server im LAN); `scripts/dev/doku-dev-up.sh` arbeitet gegen emha01.

### Welle G (2026-10-02): Grundschutz, Wartungsserien, Qualitätspaket Service Desk, Härtung

Aus den Paketen G2 Grundschutz, G1 Wartung-Delta, Q1 Qualität Service Desk und H1 Härtung klein.
Migrationen: doku 066 (Wartungsserien), 067 (Grundschutz), 068 (Härtung); tickets 55 (Monatsbericht-PDFs).

#### Hinzugefügt
- **doku – Soll-Vorgaben an den Richtlinien (Grundschutz)**: Reiter „Soll-Vorgaben“ im Richtlinien-Editor (Global,
  Geräterolle, Kunde, Standort, Gerät; genaueste Ebene gewinnt, „aus“ nimmt eine Vorgabe von oben zurück).
  15 Regelarten: verbotene/Pflicht-Software (Muster mit `*`), Mindestversion, Virenschutz aktiv,
  Signaturalter, Datensicherung, Update-Rückstand, Neustart, BitLocker, Firewall alle Profile sowie ab
  Agent 2.8 lokale Administratoren, RDP aus/NLA, SMBv1 aus, Manipulationsschutz, Bildschirmsperre. Knopf
  „Vorlage Grundschutz übernehmen …“. Migration 067 (`rmm_policy_rules`, `rmm_compliance`,
  `rmm_device_security`). Nur Vergleich — keine Deinstallation, keine Auto-Behebung.
- **doku – Grundschutz-Abgleich und Anzeige**: täglich 05:45 Berlin, nach jedem Inventar/jeder Programmliste und nach
  Änderungen der Vorgaben; Karte „Grundschutz“ auf der Geräteseite (✓ erfüllt / ! Abweichung /
  – unbekannt, Befund, seit, Herkunft, Übergabe „Skript ausführen“), Abschnitt „Grundschutz“ in Kunde ›
  RMM-Einstellungen (Grundschutz n %, Tabelle Abweichungen, Vorgaben je Gerätezahl), Karte im RMM-Dashboard.
- **Grundschutz-Nachweis**: `GET /api/rmm/customers/:id/grundschutz.pdf` (Datum, Richtlinie, Tabelle, Hinweis
  „unbekannt“) und Abschnitt „Sicherheits-Grundschutz“ im RMM-Monatsbericht und im Kundenbericht (tickets).
- **Agent 2.8 vorbereitet**: Inventar-Block `security` wird bereinigt angenommen und gespeichert;
  Feldnamen verbindlich in `docs/rmm/grundschutz-felder.md`.
- **doku – Wartungsmodus mit wöchentlichen Serien** (Migration 066): „Wartungsmodus …“ kennt jetzt **Wann →
  wöchentlich (Serie)**: Wochentage, Beginn, Dauer (bis 24 Stunden) und optional „Bis“. Der Server legt die Termine der
  nächsten sieben Tage jede Minute von selbst an (idempotent); jeder Termin ist ein gewöhnliches Wartungsfenster — es
  bleibt bei einer Tabelle und einer Wahrheit (`ACTIVE_SQL`). Sommer- und Winterzeit stimmen (Dauer bleibt). Serie
  beenden, bearbeiten (Enddatum, Grund) und löschen im Zeilenmenü; Rechte wie bisher. Die Liste sagt je Zeile
  **aktiv · geplant · Serie · beendet**, mit Zeichen. Handbuch „Überwachen und alarmieren › Wartungsmodus“.
- **Patches bevorzugt in dieses Fenster**: Schalter am Fenster und an der Serie. Die Patch-Engine legt Installation und
  Neustart in ein laufendes bevorzugtes Fenster bzw. wartet darauf, wenn es innerhalb der Ring-Frist (Fälligkeit +
  7 Tage) beginnt; sonst wie bisher. Freigabe, Halte und Gesundheits-Tor unberührt.
- **Wartung jetzt (2 h)**: ein Klick in der Geräteakte (Aktionen und Wartungskarte), nur der Grund wird gefragt.
- **Verbunden**: Ereignisse `policy.deviation` (neue Grundschutz-Abweichung mit Schwere hoch) sowie
  `maintenance.started` / `maintenance.ended` (Katalog, Zeitleiste, Webhooks); im Kundenstamm Kachel „Grundschutz n %“
  (die Kundenakte zeigt jetzt neun Kacheln je Modul) und die Attention-Einträge „n Geräte mit verbotener Software“ und
  „Dauerwartung prüfen“ (Einzelfenster über 7 Tage, Serien nie).
- **Gesundheitsscore**: Abzüge −15 verbotene Software, −10 fehlende Pflicht-Software, −10 fehlende Verschlüsselung;
  Stunden im Wartungsfenster zählen beim Offline-Anteil der letzten 7 Tage nicht mit.
- **Demo (Musterbau)**: Kundenrichtlinie mit Vorlage Grundschutz (nie die Globalen Einstellungen), AnyDesk auf
  PC-VOGEL, PC-WEBER ohne BitLocker; Wartungsserie Sonntag 02:00–05:00 für Zentrale Ulm mit „Patches bevorzugt“,
  Verlauf und kommende Termine, PC-VOGEL mit laufendem „Wartung jetzt“.

#### Geändert
- **doku – Enrollment-Token laufen immer ab**: höchstens 90 Tage ab Ausstellung, `null` wird abgelehnt
  (Route: ablehnende Prüfung 1–90 Tage vor jedem Schreiben, `lib/enrollment-expiry.js`; Datenbank: Migration 068
  mit NOT NULL, Vorgabe 30 Tage und Trigger beim Anlegen; Registrierung ohne Ablauf abgelehnt). Migration 068
  trägt bei Profilen ohne Ablauf „Ausstellung + 90 Tage, mindestens heute + 7 Tage“ nach, mit Verlaufseintrag je
  Profil; registrierte Agenten bleiben unberührt. Neu unter „Zugänge verwalten“: **Zugang ausstellen** mit
  Standort, Gültigkeit (1–90 Tage, Vorgabe 30) und Bezeichnung. Liste und Agent-Lebenszyklus nennen die
  Restzeit als Wort („läuft ab in 12 Tagen“); Aufmerksamkeit 7 Tage vor Ablauf (warning mit angehängten
  Agenten, sonst info), abgelaufene Zugänge fallen dort heraus.
- **Rechte – „RMM ansehen“ (`rmm.view`) ist kein Standardrecht mehr** (Katalog `stack-perms.js`, alle 13 Kopien).
  Neue Installationen und neue Rollen starten ohne; alle Vorlagen behalten es (Werkstatt jetzt ausdrücklich).
  Für bestehende Nutzer ändert sich nichts: Rollen speichern ihre Rechte ausdrücklich, auch die Standard-Rolle;
  fehlt einer bestehenden Installation die Standard-Rolle noch, bekommt sie `rmm.view` mit. doku rechnet die
  Rechte jetzt in `permissions.resolvePermissions` (rmm-*-Gruppen behalten die Sicht). Ohne das Recht: 403 mit
  „RMM ansehen“ und die Sperrseite „Kein Zugriff“.
- **Zentrales Protokoll – Schwärzen beim endgültigen Löschen, Aufbewahrung an**: neuer interner Endpunkt
  `POST /api/internal/audit/redact` in settings (nur Dienst-Token; Kundenstamm = alle Apps, doku = nur die
  doku-Kopie), Hash-Kette bleibt gültig, Schwärzungen gelten auch für später eingesammelte Zeilen
  (`audit_central_redactions`). customers merkt beim Purge vor (`meta.audit_redact_pending`, täglicher
  Wiederholversuch), doku beim Leeren seines Papierkorbs (`audit_redact_queue`, Migration 068, stündlich).
  Aufbewahrung 730 Tage jetzt mit Löschen als Vorgabe (nicht gesetzt = an, ausdrücklich `false` bleibt aus);
  Nachweise der Export-Pakete (`CUSTOMERS_EXPORT_DIR`) nach 90 Tagen weg. Neu: `docs/betrieb/aufbewahrung.md`.
- **tickets – Monatsbericht-PDFs aus der SQLite**: freigegebene Portal-Fassungen liegen als Datei `<portal_ref>.pdf`
  unter `TICKETS_REPORTS_DIR` (Vorgabe `/data/reports`, neues Volume `tickets_reports`, im Backup-Umfang);
  Migration 55 baut `portal_reports` mit `file_path` um (pdf darf NULL sein), ein Datenschritt beim Start verschiebt
  vorhandene BLOBs (gegengelesen, mehrfach ausführbar), täglich verschwinden Dateien ohne Zeile. Download liest die
  Datei, fehlt sie: 404 „Der Bericht ist nicht mehr verfügbar.“; Zurücknehmen/Ersetzen löscht die Datei mit.
  Neu: `scripts/test/backup-scope.test.js` prüft den Backup-Umfang gegen `docker-compose.yml`.
- **Agent-Installer – Token nicht im msiexec-Protokoll**: `MsiHiddenProperties=ENROLLMENT_TOKEN` in
  `agent/Installer/Package.wxs` (gewöhnliche Property-Zeile; wixl kennt kein `Hidden`-Attribut, schreibt aber jede
  Property in die Tabelle), `agent/build.sh` prüft die Zeile im fertigen Paket. Wirkt ab dem nächsten Agent-Bau auf dem
  VPS.

#### Behoben
- **doku – Kundenbericht ohne RMM-Zahlen**: die interne Route `/api/internal/report/monthly` war seit dem
  Merge der Welle C nicht eingehängt (verlorenes `app.use(`), der Abschnitt „Geräte und Sicherheit“ im
  Kundenbericht des Service Desk blieb leer. Wächter `doku/server-wiring.test.js`.
- **doku – Papierkorb**: die Soll-Vorgaben einer Standort-Richtlinie kommen mit dem Standort zurück.
- **doku – Wartung am Rand**: RMM-Verwaltung zählt aktive Fenster über `ACTIVE_SQL` und nennt die Serien; Offboarding
  listet eine Serie einmal statt ihrer Termine; der Kundenfilter `#/rmm/wartung?kunde=` wirkt jetzt wirklich;
  abgeschlossene Fenster und Termine fallen nach 400 Tagen aus der Tabelle.
- **doku – Fernsteuerungs-Abgleich ohne Endlosschleife**: MeshCentral beantwortet Rechte auf unbekannte Knoten gar
  nicht (je Paar 8 s Wartezeit, alle 5 Minuten „2 Abgleich-Fehler“). Der Abgleich fragt jetzt zuerst die Knotenliste;
  Paare ohne Knoten werden vorgemerkt (`mesh_missing_since`/`mesh_retry_at`/`mesh_error`, Migration 068) und nur einmal
  am Tag erneut versucht, ein reines Entziehen nach 7 Tagen ohne Knoten abgeschlossen (Verlaufseintrag). Logzeilen nennen
  Gerät (Rechnername, Kunde) und Grund; Aufmerksamkeit „n Geräte nicht abgleichbar (Fernsteuerung)“ je Kunde.
- **`scripts/secrets/rotate-meshcentral-admin.sh` hängt nicht mehr**: MeshCentral 1.2.5 lässt nach
  `--resetaccount` den Starter-Prozess stehen (Produktion: 30+ Minuten, remote aus). Jetzt: Vorbereitung prüfen,
  solange remote läuft; Reset im benannten Einweg-Container mit Frist (`--reset-wait`, Vorgabe 90 s, harte Grenze
  `--reset-timeout`), Erfolg an „Done.“ erkannt, externe Anmeldung/unbekanntes Konto/Fehler klar gemeldet, bei
  Zeitüberschreitung remote wieder an und Ausgabe ohne Kennwort. Auswertung in `scripts/secrets/lib.sh`, Tests ohne
  Docker.
- **status**: das Export-Paket der Kundenakte entfernt Zugangsdaten jetzt auch aus dem Ziel eines Monitors (Adresse
  mit Anmeldedaten oder Token), aus der Störungsursache und aus den Meldungstexten (`scrubDeep()` des Export-Vertrags
  wie in tickets und runbooks); Hostnamen bleiben lesbar, ein Hinweis nennt die Zahl der ersetzten Stellen, nie die
  Werte. Handbuch › Kundenstamm › Export-Paket nennt es.
- **customers**: das Cockpit der Kundenakte zeigt die einzelnen stillen Rechner von doku wieder, auch wenn alle
  Kachelzeilen belegt sind (seit RMM-Abdeckung und Gesundheitsscore fielen sie bei jedem Kunden mit allen Kacheln still
  weg): die Rechnerzeilen haben wie die Tätigkeiten eine eigene Obergrenze (fünf) außerhalb der neun Kachelzeilen.
- **shared/doku/tickets**: der Assistent verdeckt am Seitenende nicht mehr den letzten Knopf — doku-Listen (Alarme,
  Geräte) hatten den Pager „Weiter“ und das „⋯“ der letzten Zeile unter dem Knopf (Randhinweis R1 des Live-Checks).
  Fensterscrollende Arbeitsseiten bekommen unten Luft (Handy wie bisher `:root main`, die `main.page-work` den
  Arbeitsseiten von doku und tickets wieder wegnahm; 641–1180 px und ab 1181 px für Seiten ohne feste Arbeitsfläche).
  Auf der Übersicht Datenpflege steht kein zweiter Krümel „Datenpflege“ mehr über der Überschrift (Hinweis N4).
- **CI**: vier doku-Tests mit Wegwerf-Datenbank (`demo-customers-db`, `device-page-db`, `rmm-admin-db` und der
  Datenbankteil von `agent27`) standen nicht in `scripts/ci.sh` und liefen deshalb nie gegen Postgres; sie sind
  eingetragen (alle grün gegen Postgres 16). Der neue Wächter `scripts/test/ci-doku-db-tests.test.js` bricht die CI,
  wenn eine doku-Testdatei mit `freshDb()` in der Liste fehlt oder nicht eingehängt ist.
- **Tests**: E2E-Fälle für Welle C/D in tickets — Zufriedenheit (Schließen → Mail → Bewertung über den Link der Mail →
  Ereignis, Attention, Auswertung), Fristen (Vertrag → Fristen-Route, Stufe, Erinnerung einmal → Verlängern) und
  Textbausteine mit Variablen (Vorschau → Einfügen → Antwortmail ohne Platzhalter).

### Neu (RMM-Lücken, Paket P2 timeline, 2026-10-02)
- **doku – Geräte-Historie ohne Technikeraktion**: Software installiert/entfernt/aktualisiert, Hardware geändert
  (RAM, Laufwerke, Hersteller/Modell/Seriennummer), Neustart (Zeitpunkt = jetzt − Laufzeit; Sommerzeit, Messrauschen
  und Zähler-Wrap zählen nicht), Name/IP/Betriebssystem/Domäne geändert, Agent installiert/aktualisiert, angemeldeter
  Benutzer gewechselt. Migration 072 `rmm_device_events` (+ `rmm_agents.event_metrics_state/event_inventory_state`),
  reine Diff-Funktionen in `lib/device-events.js`; Softwarebestand vergleicht in derselben Transaktion wie das Ersetzen,
  Messwerte ohne zusätzliche Abfrage je Herzschlag. Erste Meldung merkt nur; Quarantäne/offene Freigabe still.
- **Aktivitäten**: Umschalter „Gerät“ (auch in „Alle“) mit Zeichen und Wort (+ installiert, − entfernt, ↻ aktualisiert,
  ⟲ Neustart, ≠ geändert); mehr als zehn Programm-Änderungen derselben Minute werden ein aufklappbarer Eintrag
  „23 Programme geändert“ (`.feed-group` in tokens.css). Geräteseite › Überblick: Karte **Zuletzt am Gerät**.
- **Ereigniskatalog**: `device.rebooted`, `hardware.changed`, `software.installed`, `software.removed` (doku, Recht
  rmm.view; Programme mit Name, Version, Hersteller; höchstens 25 Programme je Lauf, nie Demo-Kunden). Kopien neu gezogen.
- **Aufbewahrung** 400 Tage (`RMM_DEVICE_EVENTS_DAYS`, 90–3650); Demo-Seed je Gerät 10–20 Ereignisse über 60 Tage.

### Hinzugefügt (RMM-Lücken: Automatik-Regeln, 2026-10-02)
- **doku – Automatik „Ereignis → Bedingung → Aktionen“** (Konfiguration → Automatik, Migration 075): Regeln auf
  vorhandene Ereignisse (Alarm, offline/online, Patch-/Backup-Fehler, Bedrohung, Gesundheitsscore, Software,
  Neustart, Hardware) mit Bedingungen auf Ereignis- und Gerätefeldern und Aktionen nacheinander (Skript aus der
  Bibliothek, Dienst starten, Job, Ticket, Benachrichtigung, Webhook, Tag, Wartung, Wecken). Abstand je Gerät,
  Deckel je Regel, Idempotenz je Ereignis, Schleifenschutz; übersprungen mit Grund in Wartung, bei Notaus,
  Notaus-Stufe „Skripte und Automatik“ und im Vorfall-Modus; Demo-Kunden nichts nach außen. Trockenlauf gegen die
  letzten 100 Ereignisse, Verlauf je Regel, drei Vorlagen; Befehle am Gerät mit Herkunft „Automatik: Name der Regel“.
  Geheimes (Webhook-Adressen, geheime Skriptwerte) verschlüsselt; „alle Kunden“ nur mit `rmm.mass.unlimited`.

### Neu (RMM-Lücken, Paket api-rmm, 2026-10-02)
- **Öffentliche API – RMM**: neue Bereiche `rmm:read`, `rmm:alerts`, `rmm:actions`, `rmm:jobs`, `rmm:scripts`
  (Handeln am Gerät nur zusammen mit `devices:read`). Routen unter `/api/public/v1`: `GET /devices/{id}/inventory`,
  `…/software`, `…/policy` (Herkunft je Wert), `POST /devices/{id}/actions` (reboot, shutdown, wake, patch_scan,
  patch_install, inventory, metrics, service_restart), `POST /devices/{id}/scripts/{scriptId}/run`, `GET /alerts`
  (Cursor), `GET /alerts/{id}`, `POST /alerts/{id}/ack|resolve`, `GET /scripts` (ohne Skripttext),
  `GET /commands/{id}` (Ausgabe ≤ 16 KB), `GET /jobs`, `GET /jobs/{id}`, `POST /jobs/{id}/run` (≤ 50 Geräte),
  `GET /jobs/runs/{runId}`, `GET /customers/{id}/rmm`. Neue Fehlercodes `policy_denied`, `not_resolvable`, Bedenkzeit
  als `202` mit `status: held` und `releaseAt`. Eigenes Rate-Limit für Handlungen (60/min, `API_ACTION_RATE_MAX`).
- **doku**: interne Routen `/api/internal/rmm/api/*` (nur tickets, nur Dienst-Token). Jede Handlung läuft über die
  Route der Oberfläche als Besitzer des Schlüssels (Recht, Richtlinie, Flags, Neustart-Bremse, Bedenkzeit), dazu
  für die API: Demo-Kunden gesperrt, Notaus und Vorfall-Modus lehnen ab. Befehle tragen `source: api` (Bedenkzeit
  wie von Hand), der Verlauf „via api (Schlüsselname)“. `POST /api/rmm/jobs/:id/run` nimmt optional `agentIds`
  (Teilmenge der Ziele).
- **Ereignisse**: `command.finished` (Befehl von Hand/über die API, ohne Ausgabe) und `job.finished` im Katalog,
  als Webhook abonnierbar. Handbuch „API und Webhooks“ um RMM ergänzt.

### Hinzugefügt (RMM-Lücken: Gerätesuche und Hardwarealter, 2026-10-02)
- **doku – Gerätesuche vertieft**: dasselbe Suchfeld findet jetzt auch die **MAC-Adresse** (`aa:bb`, `AA-BB`,
  `aabb` sind dasselbe; auch die zweite Adresse eines Geräts), die **Seriennummer** (auch innerhalb eines
  Kunden), **Tags** und, mit `rmm.view`, den **Agent-Hostnamen** und den **zuletzt angemeldeten Benutzer**
  (ab 3 Zeichen, nur der neueste Messwert). Gilt in Kunde › Geräte, RMM › Alle Geräte, der Suche der
  Dokumentation und der Strg+K-Palette (Zeile Kunde · Gerät · Grund). Die Zeile nennt den Grund
  („Treffer: MAC“, „Treffer: Benutzer“ …), wenn er nicht in der Zeile steht. `%` und `_` sind Text; die Suche
  bleibt an den Kunden gebunden, Papierkorb-Kunden fehlen. Neu: `lib/device-search.js` (Bausteine, getestet),
  `lib/device-search-queries.js` (Kundenliste, Palette-Zusatztreffer).
- **doku – Hardwarealter** (Migration 073): `general_devices.anschaffungsdatum` (TEXT, ISO, leer = unbekannt) mit
  Feld im Geräteformular neben „Garantie bis“, Spalte im Excel-Import („Anschaffungsdatum“, „Kaufdatum“), Übernahme
  aus Windows-Export (`purchaseDate`) und RMM-CSV („Kaufdatum“) beim Neuanlegen, Spalte **Alter** (Jahre, eine
  Nachkommastelle, wählbar) und Schalter **Älter als 5 Jahre** in der Gerätetabelle (Kunde und alle Kunden,
  `?alter=5`), Abschnitt **Hardwarealter** im RMM-Monatsbericht (Verteilung unter 3 / 3 bis 5 / über 5 Jahre, die
  ältesten zehn mit Garantie-Stand; ohne Daten der Satz „Keine Anschaffungsdaten gepflegt.“) und die Spalte
  „> 5 Jahre“ im RMM-Dashboard › Kunden (nur wenn Daten vorhanden). Das Alter wird nie geschätzt (kein BIOS-Datum),
  gerechnet wird in Berliner Ortszeit. Indizes: MAC-Ausdruck, `tag_assignments(tag_id, …)`, Agent-Hostname.
- **doku – Skriptbibliothek nach Kategorie**: Filter in „Skriptbibliothek“ (eigene Skripte) und im Dialog „Skript
  ausführen“ (Kategorie-Auswahl, Skripte nach Kategorie gruppiert); die Vorlagenbibliothek filterte schon.
- **Demo-Seed doku**: Anschaffungsdaten 0,5 bis 7 Jahre je Gerät (fest je Gerätename) und zwei Tags („Mobil“, „Empfang“),
  bei vorhandenen Demo-Kunden idempotent nachgezogen (nur leere Felder).

### Hinzugefügt (RMM-Lücken, Paket sms-kundengruppen, 2026-10-02)
- **doku – SMS als Kanal für Alarmregeln** (Migration 074): Rufnummern in E.164 (ablehnende Prüfung), Versand über ein
  HTTP-SMS-Gateway, das nur über die Umgebung eingestellt wird (`SMS_GATEWAY_URL`, `SMS_GATEWAY_TOKEN`, `SMS_GATEWAY_FROM`,
  `SMS_GATEWAY_FORMAT` = json|seven, `SMS_DAILY_CAP`). Kurztext bis 160 Zeichen mit Zeichen und Wort für den Zustand,
  Erinnerungen per SMS höchstens alle 6 Stunden, Tagesdeckel je Regel (Vorgabe 50). Ohne Gateway zeigt die Oberfläche
  „nicht eingerichtet“ und der Versand wird als „übersprungen“ protokolliert (Spalte `rmm_notification_log.skipped`;
  übersprungen ist weder gesendet noch Fehlversuch). Testversand wie bei den anderen Kanälen, Protokoll ohne Token und ohne
  volle Rufnummer.
- **customers – Kundengruppen** (Migration 20): Tabellen `customer_groups`, `customer_group_members`, API `/api/groups` und
  `PUT /api/customers/:id/groups` (Recht „Stammdaten bearbeiten“), Chips und Dialog „Gruppen verwalten“ in der Kundenakte und
  Kundenliste, Listenfilter `group=`. Jede Änderung (auch Umbenennen, Umfärben, Löschen, Zusammenführen) erhöht die Version der
  betroffenen Kunden; der interne Sync liefert `groups: [{id,name,color}]` je Kunde und den Katalog. Demo-Seed: drei Gruppen.
- **doku – Filter Kundengruppe** (Migration 074, Spiegel `customer_groups`/`customer_group_members`/`customer_groups_sync`,
  Abgleich `lib/customer-groups-sync.js`, Route `GET /api/customer-groups`): Mehrfachauswahl in der Kundenliste, im RMM-Reiter
  Kunden und in der Geräteliste über alle Kunden (`?gruppe=`, Geräteliste serverseitig). Kein neuer Geltungsbereich.

### Behoben (Live-Check Assistent, zweiter Befund, 2026-10-02)
- **Assistent doku – Übergabe auch ohne Problemtext**: „Lege ein Ticket zu diesem Gerät an“ (10 von 10 Mal die
  Rückfrage „Was ist das Problem?“) öffnet jetzt die Übergabe-Karte mit Kunde und Gerät vorbefüllt
  („Vorbefüllt: Kunde, Gerät“); der Betreff bleibt leer, der Ticketdialog setzt den Fokus ins Titelfeld.
  Katalog `tickets.create_ticket`: Betreff/Beschreibung optional, Kunde Pflicht, Gerät optional;
  Prompt-Regel „Fehlende optionale Angaben sind kein Grund zur Rückfrage“; fragt das Modell trotzdem nach dem
  Problem, wandelt der Server die Rückfrage in die Übergabe um (`ticketHandoffFromQuestion`). Rückfragen
  bleiben nur, wenn Gerät oder Kunde unklar sind; ein fehlender Kunde meldet „Für welchen Kunden …?“.
- **Demo-Seeds**: doku-Garantie von NB-SCHMITT auf 60 Tage (statt 200), damit im Standardzeitraum (90 Tage)
  beide Musterbau-Notebooks erscheinen (bestehender Demo-Stand wird einmal nachgezogen); know-Eintrag „Drucker
  druckt nicht mehr …“ gehört jetzt zu Musterbau GmbH (Sichtbarkeit „kunde“, Kennung aus dem Kundenstamm, nicht
  fürs Portal; für den vorhandenen Eintrag idempotent nachgezogen).

### Behoben (Live-Check Assistent, 2026-10-02)
- **Assistent doku/tickets – Übergabe-Karte zuverlässig**: „Lege ein Ticket zu diesem Gerät an“ (doku) endete
  meist in „ungültige oder zu lange Angaben“. Ursachen: Modellantwort mit ```json-Zaun, rohen Umbrüchen,
  Anführungszeichen im Text oder bei `max_tokens` abgeschnitten; Gerät als Zahl aus `device_id`, als Name mit
  Typ („FW-01 (Firewall)“), „dieses Gerät“ oder groß geschrieben; Aliasnamen (`deviceKey`, `customer_id`,
  `description`); zu lange Freitexte. Jetzt: robuster JSON-Weg (`parseAssistantJson`, eine abgeschnittene
  Übergabe zählt als Vorbefüllung), Aliasnamen und verpackte Werte, Freitext gekürzt statt abgelehnt,
  Geräte-/Kunden-/Ticketnamen in Varianten aufgelöst, nicht zuordenbare optionale Angaben fallen mit Hinweis
  weg. Testreihe mit 24 realistischen Modellantworten: 24/24 Karten.
- **Assistent tickets – Wissenseintrag**: „anlegen/erstellen“ wird zur Übergabe `know.create_entry` (wählt das
  Modell den Textentwurf, wird der Entwurf zur Vorbefüllung), „entwirf/formuliere“ bleibt Text im Chat; das
  geöffnete Ticket kommt aus dem Seitenkontext.
- **Assistent-Widget**: die Karte nennt nur, was wirklich vorbefüllt wird („Vorbefüllt: Titel, Gerät“), kein
  hängender Trenner im Titel; Chat-Text ohne rohes Markdown, Stack-Adressen als Links; Beispiele aus dem
  geöffneten Ticket statt fest „T-1003“.
- **Protokoll**: abgelehnte Vorschläge mit Grund und Feldnamen, nicht verwertbare Antworten nur mit ihrer
  Form — nie Werte.

### Behoben (Live-Check Welle C und D, Feinschliff Paket E2, 2026-10-02)
- **settings Protokoll**: das Ergebnis-Etikett der Ketten-Prüfung bricht auf dem Handy um (neue Klasse
  `.badge-wrap` in `tokens.css` und im Katalog `design.html`; vorher trug der ganze Satz die Seite auf 391 px);
  „1 Tagesanker stimmt“ und „1 Zeile geprüft“ stehen in Einzahl und Mehrzahl; „Stand je App“ und der App-Filter
  nennen „Kundenportal“ statt des Kürzels `portal` (`portal` fehlte in `shared/links.js`); der Sammler holt auch
  die eigene App im Minutentakt ab, „zuletzt abgeholt“ sieht nicht mehr nach Ausfall aus.
- **doku**: „erkannte Änderung“ bricht den Wert in der schmalen Mittelspalte der Geräteseite nicht mehr Zeichen
  für Zeichen um (Wertespalte mindestens 14 rem, die Aktionen rutschen bei Platzmangel darunter); der Hinweis
  „Aus Ticket … geöffnet“ bleibt nach dem automatischen Fokus im Bild (erst der Hinweis, dann der Fokus ohne
  Springen); der 30-Tage-Verlauf der Gesundheitskarte (Gerät, Kunde) sagt bei weniger als 7 Tageswerten, warum
  er noch dünn ist („Verlauf entsteht ab 7 Tagen — bisher 3 Tageswerte“); Demo-Seed: Garantie bei zwei
  Musterbau-Notebooks (damals 15 und 200 Tage, seit Welle F 15 und 60), bestehende Demo-Kunden werden nachgezogen,
  ein von Hand gesetztes Datum bleibt.
- **tickets**: ist der Fernzugriff in der Gerätekarte gesperrt, steht der Grund als Satz unter den Knöpfen
  („Fernzugriff nicht verfügbar: Gerät ist offline.“) und nicht nur im Tooltip; die Tabelle der Ticket-Vorlagen
  scrollt bei 1366 px nicht mehr in ihrer Karte (`is-compact`); Demo-Textbaustein „Rückruf anbieten“ mit
  `{{kunde}}` und `{{ansprechpartner.vorname}}` (Sie-Form).
- **know/tickets**: der Chip „Verknüpft“ an einem Wissenseintrag zeigt den Kunden des Eintrags (vorher
  beantwortete know Einträge gar nicht, der Chip blieb überall leer und damit unsichtbar; die Tickets zum Eintrag
  nennt weiter tickets); der Demo-Seed verweist nur auf vorhandene Einträge.
- **Tests/Skripte**: Prüfungen über App-Grenzen liegen in `scripts/test/` (`feinschliff-e2.test.js`); die
  Skriptversionen der geänderten Dateien stehen auf `20261002-e2`.

### Behoben (Live-Check Welle A, 2026-10-02)
- **Assistent doku**: kennt das geöffnete Gerät (Schlüssel und Name aus der Geräteseite, serverseitig gegen
  den Kunden geprüft) — „Lege ein Ticket zu diesem Gerät an“ klappt. Nennt das Modell einen Gerätenamen statt
  des Schlüssels, wird er innerhalb des Kunden aufgelöst (eindeutig → Schlüssel, sonst Rückfrage „Welches Gerät
  meinst du …“) statt die Übergabe abzulehnen (`assistant-handoff.js` `nameResolvers`).
- **Assistent tickets**: Wissenseintrag aus gelösten/geschlossenen Tickets der letzten 90 Tage; „Zu welchem
  Ticket?“ nur noch bei fehlender oder unbekannter Nummer.
- **Assistent doku/tickets**: keine internen IDs („customer_id=33“) mehr im Kartentext (Prompt-Regel und
  Nachfilter `scrubIds`); eine nicht verwertbare Modellantwort wird einmal mit „nur JSON“ nachgefragt, der
  zweite Aufruf zählt im Mengenbegrenzer.
- **settings**: Knopfleiste des Chat-Kanal-Formulars bricht auf dem Handy um (`.form-actions` jetzt zentral in
  tokens.css); Protokoll › Ereignisse nennt bei „Zustellung an …“ den App-Namen statt des Slugs.
- **know/shared**: Esc bei offenem „Verknüpft“-Popover schließt nur das Popover, nicht den Eintrag.
- **customers**: der App-Filter der Kundenakte-Ereignisse kennt alle Apps des Kunden, nicht nur die der
  zehn neuesten Einträge.

### Hinzugefügt (Gesundheitsscore je Gerät und Kunde, Paket D1, 2026-10-01)
- **Gesundheitsscore 0–100 je Gerät** wie NinjaOne „Device Health“: Start 100, Abzüge mit Grund für
  Erreichbarkeit (offline > 24 h −30, Woche > 20 % offline −10), Windows-Updates (kritisch/wichtig > 30 Tage
  −20, > 7 Tage −10, fehlgeschlagen −10; abgelehnte zählen nicht), Virenschutz (kein Schutz/Echtzeitschutz aus
  −20, offener Fund −25, Signaturen > 7 Tage −10), Datensicherung (fehlgeschlagen −20, > 3 Tage ohne Erfolg
  −15), Systemlaufwerk (< 10 % −15, < 20 % −5), Alarme (hoch −15, mittel −5, höchstens −25), Neustart > 14 Tage
  −5; Garantie abgelaufen nur als Hinweis. Stufen **✓ gut** (≥ 85), **! beobachten** (≥ 60), **✕ kritisch**.
  Kundenwert = Mittel der aktiven, nicht ausgenommenen Geräte (`doku/lib/health-score.js`).
- **Sichtbar** auf der Geräteseite (Karte „Gesundheit“ mit Abzügen und Verlauf 30 Tage, Titel je Tag,
  Schwellen 85/60), in Kunde › Überblick (Kundenwert, Trend ▲ besser/▼ schlechter, Zähler je Stufe,
  schlechteste Geräte), im RMM-Dashboard (Verteilung über alle Kunden, schlechteste 10 Geräte mit Hauptgrund)
  und als Zeile „Gesundheitsscore“ in der Doku-Kachel der Kundenakte im Kundenstamm (Summary-Fan-out, Feld
  `health`; nur mit `rmm.view`). Routen `GET /api/rmm/health-score/agents/:id|customers/:id|overview` (`rmm.view`).
- **doku Migration 065**: `rmm_health_daily` (Agent × Tag, Gründe als JSON) und `rmm_health_customer_daily`;
  Tageslauf 05:30 Berlin, beim Start nachgeholt, idempotent; Aufbewahrung 400 Tage.
- **Ereignis `device.health_dropped`** (Katalog, Kopien neu gezogen): einmal je Unterschreitung von 60, nie für
  Demo-Kunden; Attention „Kunde unter 60: n Geräte kritisch“ (Warnung, Schlüssel mit Tag).
- Demo: Musterbau mit PC-KRUEGER kritisch (Update seit 41 Tagen, offener Fund) und SRV-DC01 gut, 30 Tage Verlauf.
  Handbuch: Überwachen und alarmieren › „Gesundheitsscore“.

### Hinzugefügt (Wiederkehrende Störungen und Problem-Tickets, Nachtlauf „Verbundenheit“ D2, 2026-10-01)
- **Erkennung in tickets** (`lib/recurrence.js`): „Alarm wiederholt“ — derselbe Alarmschlüssel (Quelle + externe
  ID) 3× in 30 Tagen, gezählt werden neue Alarmzeilen und „erneut ausgelöst“ nach einer Erholung, nicht die
  Wiederholungen des Senders; „Anfrage wiederholt“ — gleicher Kunde, gleiche Kategorie, ähnlicher Titel
  (normalisiert, Wortmenge oder Trigramme ≥ 0,6) 3× in 60 Tagen. Geprüft beim Anlegen, beim Alarm-Eingang und
  im Tageslauf; idempotent fortgeschrieben in `ticket_recurrences`.
- **Problem-Tickets mit Einzelfällen**: `tickets.parent_id` (eine Ebene, keine Zyklen, gleicher Kunde). Ticketakte
  mit Marker „Wiederkehrend (n× in N Tagen)“, „Problem-Ticket anlegen“ (Kategorie Problem, im Portal verborgen),
  „Zu Problem hinzufügen“, „Ignorieren“ mit Grund, „Passenden Wissenseintrag prüfen“ (know-Suche); Eltern-Chip am
  Einzelfall, Tabelle „Einzelfälle“ am Problem-Ticket; beim Lösen Rückfrage „n Einzelfälle mitlösen?“ (Lösung als
  interne Notiz, Melder-Mail wie immer). Übersicht **Auswertung → Wiederkehrende Störungen** (`#/wiederkehrend`).
- **Verbunden**: Ereignis `ticket.recurrence_detected` im Katalog (Kopien in allen Apps), Attention „Wiederkehrende
  Störung bei <Kunde>“ (info, dedupeKey mit Kalenderwoche), Cockpit-Zahl „Wiederkehrende Muster“ in der
  Kundenakte, Hinweis „Alarm 4× in 30 Tagen – Problem-Ticket T-…“ auf der doku-Geräteseite über
  `GET /api/internal/recurrences?customer=&device=` (nur Absender doku).
- **tickets Migration 53**: `tickets.parent_id`, `ticket_recurrences` (in `VIS.CUSTOMER_REFS`). Demo-Daten: drei
  gleichartige Tickets und ein Alarm 3× bei der Musterbau GmbH.

### Hinzugefügt (Textbausteine und Ticketvorlagen mit Aufgaben, Paket D3 vorlagen, 2026-10-01)
- **tickets Migration 54** (rein additiv): `text_templates` bekommt Bereich (`team`/`personal`), Besitzer, Kategorie,
  Kürzel, aktiv und Einfüge-Zähler (statt einer zweiten Tabelle; alte Zeilen bleiben Team-Bausteine);
  `ticket_templates` bekommt Gruppe, „Aufgaben vor dem Schließen erledigen“, aktiv und Änderungszeit; `tickets`
  trägt die Pflicht aus der Vorlage mit (`require_checklist_before_close`). Die Aufgaben selbst bleiben in
  `ticket_checklist` (je Ticket) bzw. `checklist_json` (Vorlage).
- **Textbausteine**: Knopf „Textbaustein“ im Kommentarfeld, bei Tätigkeiten und in Angeboten öffnet eine Auswahl mit
  Suche und eine **Vorschau mit serverseitig aufgelösten Variablen** (`{{kunde}}`, `{{ansprechpartner.vorname|name|anrede}}`,
  `{{ticket.nummer|betreff}}`, `{{techniker.name|vorname}}`, `{{firma}}`, `{{heute}}`, `{{frist}}`; Unbekanntes bleibt
  sichtbar als `[?name]`, nie HTML, nie Zugangsdaten). **/kürzel + Tab** im Textfeld öffnet die Auswahl mit diesem
  Baustein; `usage_count` zählt das tatsächliche Einfügen. Die alten Platzhalter `{kunde}` `{ticket}` `{melder}`
  `{ich}` gelten weiter. Neue Routen `POST /api/text-templates/:id/render` und `/:id/use`
  (`lib/reply-templates.js`, gemeinsamer Kern `public/reply-template-core.js`).
- **Bereiche und Rechte**: Team-Bausteine pflegt nur, wer „Stammdaten verwalten“ hat (bisher konnte jeder anlegen, der
  Ersteller ändern); persönliche Bausteine sind für alle anderen, auch Administratoren, nicht vorhanden (404).
  Pflegeseite `#/textvorlagen` heißt jetzt „Textbausteine“ mit den Karten „Meine Textbausteine“ und
  „Team-Textbausteine“. Automatisierungsregeln (Schritt „Antwort an den Melder“) nehmen nur Team-Bausteine und lösen
  die Variablen ohne `[?name]` auf.
- **Aufgaben im Ticket**: die Karte heißt „Aufgaben“ (vorher „Checkliste“) mit `label.check`, Fortschritt als Wort
  („3 von 5 erledigt“), Pfeilknöpfen für die Reihenfolge, freien Aufgaben und **„Aufgaben aus Vorlage hinzufügen“**
  (`POST /api/tickets/:id/checklist/from-template`). Abhaken und Anhängen schreiben einen Verlaufseintrag
  (`task`, `tasks_template`); das Kundenportal und der Statuslink zeigen Aufgaben nie.
- **Pflicht vor dem Schließen**: ist sie an der Vorlage gesetzt und etwas offen, fragt das Lösen/Schließen
  („Trotzdem schließen?“, nur mit „Tickets bearbeiten“; Ticketakte, Brett und Liste). Der Server antwortet ohne
  `confirmOpenTasks` mit 409 `tasks_open`; Massenaktion, API und „sofort erledigt“ beim Anlegen lehnen ab; Automatik,
  Mail-Eingang, Zusammenführen und Portal sind nicht betroffen. Der Verlauf nennt „trotz n offener Aufgaben“.
- **Ticketvorlagen**: Zeilen-Editor für die Aufgaben, Gruppe, Pflicht-Schalter, aktiv; im Dialog „Ticket anlegen“
  steht „Vorlage“ jetzt direkt unter dem Kunden (nur aktive; füllt auch die Gruppe).
- **API v1**: `GET /tickets/:id/tasks` (Bereich `tickets:read`) und `POST /tickets/:id/tasks/:taskId/done`
  (Bereich `tickets:write`, Recht „Tickets bearbeiten“, idempotent); `POST /tickets/:id/status` antwortet bei offenen
  Pflicht-Aufgaben mit 409. OpenAPI nachgezogen; Webhook-Ereignis `ticket.updated` genügt.
- **Demo-Daten**: Ticket-Vorlagen „Neuer Mitarbeiter einrichten“ (8 Aufgaben), „Gerät austauschen“ (6), „Störung
  Drucker“ (4) und acht Textbausteine in Sie-Form (die alte Vorlage „Neuer Mitarbeiter“ wird umbenannt und erweitert).
  Handbuch: Abschnitte „Textbausteine“ und „Ticketvorlagen und Aufgaben“ in „Eine Störung bearbeiten“.

### Hinzugefügt (RMM im Ticket, Nachtlauf „Verbundenheit“ D4)
- **Karte „Gerät“ in der Ticketakte (tickets)**: bei Gerätebezug oben in der rechten Spalte — Zustand des Agenten mit Zeichen
  und Wort samt letztem Kontakt, Kunde, Standort, System, letzte IP, Neustart ausstehend, offene Alarme mit Schwere, die
  letzten fünf Aktivitäten, Zugangsdaten nur als Zahl. Knöpfe **Fernzugriff** (nur mit Recht und online, sonst gesperrt mit
  Grund), **Neustart anfragen**, **Skript ausführen**, **Zur Geräteakte** sind Übergabe-Links nach doku; ausgeführt wird dort
  mit eigener Sitzung, Bedenkzeit und Verlauf. Bei doku-Ausfall „Gerätedaten gerade nicht verfügbar“ (die Akte lädt weiter).
- **doku `GET /api/internal/devices/:key/brief`** (nur Absender tickets, Dienst-Token): Kurzfassung des Geräts mit den
  Rechten des Ticket-Nutzers — ohne Recht `{}`, RMM nur mit `rmm.view`, Zugangsdaten-Zahl nur mit `doku.secrets`, nie ein
  Geheimnis. tickets bereinigt die Antwort und merkt sie 30 s je Gerät und Nutzer.
- **Gesundheitsscore in der Karte „Gerät“** (Zusammenführung D1 + D4): das Brief liefert mit `rmm.view` das Feld
  `health { score, label, level }`, live gerechnet wie die Geräteseite (`healthFor` in `doku/lib/device-brief.js`); tickets
  reicht nur ganze Zahlen 0–100 mit bekannter Stufe durch, die Karte zeigt Zahl, Zeichen und Wort.
- **Übergabe `action=`**: `shared/handoff.js` liest zusätzlich `action`; doku (`public/ticket-handoff.js`) kennt nur `remote`,
  `reboot`, `script`, führt zu Fernsteuerung / Details › Benutzer und Anmeldungen / Skripte, zeigt „Aus Ticket T-… geöffnet,
  noch nichts ausgeführt“ und setzt den Fokus — nie ein Klick, kein Netzzugriff.
- **Rückkanal doku → Ticket**: nach erfolgreichem Neustart-Rückfrage/REBOOT, Skriptstart oder Fernsteuerungs-Sitzung aus einer
  Ticket-Übergabe (Kopf `X-Via-Ticket`, 30 Minuten gültig) schreibt tickets über `POST /api/internal/tickets/:id/rmm-note` (nur
  doku) eine interne Notiz („Neustart angefragt von …“); nur für Gerät und Kunde des Tickets, höchstens 40 je Stunde, Best effort.
- **Gerät im Ticket zuordnen/wechseln**: Suchauswahl (`select-search.js`) über die Geräte des Ticket-Kunden; ein Gerät eines
  anderen Kunden wird abgelehnt; Zuordnen, Wechseln (mit vorherigem Gerät) und Entfernen stehen im Verlauf.
- Demo-Seed: FW-01 am VPN-Ticket, PC-LAGER an den Office-Lizenzen der Musterbau GmbH. Handbuch: „Gerät im Ticket“ (Tickets),
  „Aus dem Ticket handeln“ (RMM). Keine Migration.

### Sicherheit (Welle C an Dienst-Auth und Ereigniskatalog angeschlossen, 2026-10-02)
- Alle neuen internen Routen der Welle C prüfen das Dienst-Token mit Absender-Allowlist:
  `GET /api/internal/audit-export` nur settings (9 Apps), `GET /api/internal/export` nur customers
  (7 Apps), `GET /api/internal/deadlines` nur customers (doku zusätzlich tickets für den
  Monatsbericht), `GET /api/internal/report/monthly` in status/doku nur tickets, settings
  `POST /api/internal/portal/csat-request` nur tickets, customers
  `GET /api/internal/customers/:id/export-package/latest` nur doku. Aufrufer (Protokoll-Sammler,
  Export-Orchestrator, Einrichtung, Monatsbericht-Fan-out, Zufriedenheitsabfrage, Abbau-Checkliste)
  senden über `serviceFetch`; Absendernamen liest nur noch die Bibliothek (`callerApp`).
- Der Monatsbericht liest die Zufriedenheit direkt aus der Auswertung (auch im automatischen Versand).
- `customer.onboarded`/`customer.offboarded` stehen im Ereigniskatalog; doku meldet den Abbau über
  die eigene Outbox statt per direktem Aufruf.

### Behoben (Live-Check Welle B)
- customers-Seed: vorhandene Demo-Kunden (von doku zuerst angelegt) bekommen Automatik, Portal und
  Portal-Bereiche auf den Sollwert; ein Kunde mit eigenen Daten unter einem Demo-Namen bleibt unberührt.
- customers: Kundenakte-Cockpit liefert „Offene Alarme“ und „RMM-Abdeckung“ nur mit „RMM ansehen“.
- go: `/d/<token>` sendet `Referrer-Policy` nur noch einmal (Caddy).
- Kundenportal: Abstand unter „Anmeldelink anfordern“, Gedankenstrich im Anmeldetext; Portal-Bereiche
  in der Kundenakte zeigen „✓ an“/„– aus“.

### Hinzugefügt (Kundenbericht, Nachtlauf „Verbundenheit“ P10)
- **Der Monatsbericht im Service Desk ist jetzt der eine Kundenbericht.** Neben Tickets, SLA und Zeiten enthält
  er **Verfügbarkeit** (Überwachung: je Dienst und gesamt, Störungen und Ausfallminuten), **Geräte und
  Sicherheit** (doku: Geräte gesamt/mit Agent, Patch-Compliance, Datensicherungsläufe erfolgreich/fehlgeschlagen,
  Virenschutz-Funde, am Monatsende offene Alarme), **Fristen der nächsten 90 Tage** (Verträge und doku) und, wenn die
  Auswertung existiert, die **Zufriedenheit**. PDF-Reihenfolge: Zusammenfassung, Tickets und SLA, Zeiten,
  Verfügbarkeit, Geräte und Sicherheit, Fristen, Zufriedenheit, Hinweise; Zahlen mit Einheit, Daten de-DE, Zeiten
  Europe/Berlin. Dieselben Abschnitte stehen auf dem Bildschirm. Eine ausgefallene Quelle wird zu „Keine Daten
  verfügbar“ mit Grund, der Bericht entsteht trotzdem (nie eine geratene Zahl).
- **Management-CSV** `GET /api/reports/monatsuebersicht.csv?month=` (Recht „Berichte sehen“, Knopf „Monatsübersicht
  (CSV)“ neben „Alle als ZIP“): eine Zeile je aktivem Kunde mit allen Kennzahlen, BOM, Semikolon, Dezimalkomma,
  leere Zelle statt 0 bei fehlenden Daten, Spalte „Datenstand“, keine Beträge.
- **Interne Quellen-Routen** (Geheimnis `CUSTOMERS_INTERNAL_SECRET`, sonst 404): status
  `GET /api/internal/report/monthly?customer=&month=` (Verfügbarkeit und Störungen je Monitor, nur http/tcp/ping/dns/smtp,
  Monatsgrenzen Europe/Berlin) und doku `GET /api/internal/report/monthly?customer=&month=` (aus dem vorhandenen
  RMM-Monatsbericht verdichtet, `buildMonthlyReport` bekommt die Option `bounds`; neu `berlinMonthBounds`, die UTC-
  Grenzen des RMM-PDFs bleiben). Fristen und Zufriedenheit werden nur über die Routen
  `GET /api/internal/deadlines?customer=&days=` (P17) und `GET /api/csat/summary` (P16) abgerufen: 404 heißt „Keine
  Daten“ bzw. Abschnitt entfällt.
- **tickets Migration 50** `report_runs(month, kind, sent_at, sent_by, detail)`, eindeutig je Monat und Art: der
  automatische Versand merkt sich den Monat in der Datenbank statt im Speicher (Neustart im Sendefenster verschickt
  nicht noch einmal), vermerkt wird erst nach vollständigem Erfolg, ein Lauf zur Zeit. Versand weiter nur intern.
- **Demo-Daten für Musterbau**: Verfügbarkeitsverlauf und zwei Störungen im Vormonat (status), Sicherungsläufe, eine
  beseitigte Bedrohung, installierte Updates und zwei Alarme im Vormonat (doku), fünf Tickets im Vormonat (tickets).
- Handbuch: neues Kapitel „Berichte und Monatsbericht“.

### Behoben (Kundenbericht)
- ZIP der Monatsberichte, automatischer Versand und die neue Übersicht nahmen **Kunden im Papierkorb** mit:
  `activeCustomerSql("id")` ohne Tabellenkürzel bindet an die innere Tabelle und ist immer wahr. Jetzt
  `COALESCE(active, 1) = 1`.

### Hinzugefügt (Zufriedenheit, Nachtlauf „Verbundenheit“ P16 csat, 2026-10-01)
Das Kundenportal konnte Tickets schon bewerten (1–5 mit Wort, Kommentar, einmal je Ticket, nur der Melder; Tabelle
`ticket_ratings` seit tickets-Migration 24). Neu sind nur die Lücken:
- **Abfrage per Mail beim Schließen**: Schalter je Kunde „Zufriedenheitsabfrage per Mail nach Abschluss“ (Kunde
  bearbeiten, Vorgabe aus, `customers.csat_enabled`). Schließt jemand ein Ticket, bekommt der Ansprechpartner mit
  Portalzugang (Mail-Benachrichtigung an, Ticket im Portal sichtbar) eine Mail in Sie-Form mit **Nummer und Betreff**
  und dem Portal-Link, sonst nichts aus dem Ticket. Höchstens **eine Abfrage je Ticket** und **eine je Kontakt in
  7 Tagen**; nicht, wenn der Kunde selbst im Portal geschlossen hat; bei Versandfehler wird die Reservierung
  freigegeben. Verlaufseintrag „Zufriedenheitsabfrage per Mail gesendet“. Neuer enger settings-Pfad
  `POST /api/internal/portal/csat-request` (PORTAL_NOTIFY_SECRET wie reply-notify, nur `{to, link, number, subject}`,
  fester Text, 5/h je Empfänger) und Katalog-Ereignis `tickets.csat_request` (Vorgabe Mail an, `external`: kein
  persönlicher Schalter in „Mein Konto“, der Admin schaltet global ab: Antwort `skipped`).
- **Auswertung**: `GET /api/csat/summary?customer=&from=&to=` in tickets (Recht wie die Berichte,
  `abrechnung.sehen`; `customer` als lokale Id oder zentrale Kennung, ohne Zeitraum die letzten 90 Tage) mit
  Durchschnitt, Verteilung 1–5, schlecht (1–2), Antwortquote (beantwortete durch gesendete Abfragen) und Zeile je
  Techniker. **Kachel „Zufriedenheit (90 Tage)“** in der Kundenakte (Summary-Fan-out, `meta.csat`, Warnung bei
  niedrigem Schnitt, Wert mit Zahl und Wort). Die Funktion (`lib/csat.js summary`) ist für den Monatsbericht
  (P10) gedacht.
- **Ereignis `ticket.csat_answered`** (Score und Kennzeichen schlecht, nie der Kommentar) über stack-events (im
  Ereigniskatalog aus P2 mit Pflichtfeldern `number`, `score`). Bei **1 oder 2 von 5**
  Attention-Eintrag (Warnung, 14 Tage, Eigentümer = Zuständiger, ohne Kommentar).
- **Portal-Formular**: Kommentar höchstens **500** Zeichen (vorher 1000) mit Zähler und Prüfung vor dem Senden,
  Dankeseite „Vielen Dank für Ihre Rückmeldung“ mit Note und Wort, neue `rating.js` mit den reinen Hilfen.
- tickets **Migration 51** (`customers.csat_enabled`, `ticket_ratings.assignee` mit Nachfüllung, `csat_requests`);
  die DSGVO-Anonymisierung löst `csat_requests` vom Kontakt. Demo-Seed um fünf Bewertungen (eine schlechte) und eine
  Abfrage erweitert. Handbuch: „Zufriedenheit“ (Eine Störung bearbeiten), Kundenportal, Kundenportal einrichten.
  Keine portal-Migration nötig.

### Hinzugefügt (Fristen-Zentrale, Vertragsablauf, Garantie, Nachtlauf „Verbundenheit“ P17)
- **Fristen-Zentrale in der Kundenakte** (customers): neue Karte „Fristen“ führt alle Fristen eines Kunden aus doku
  (Lizenzen, Zugangsdaten-Erneuerung, Asset-Ablauffelder, Microsoft 365, Garantie), status (Domain, Zertifikat),
  tickets (Verträge) und emergency (Notfallkarte, Gültig bis, Übung) zusammen: sortiert nach Fälligkeit, Spalten Art,
  Titel, Fällig, Resttage („in 12 Tagen“, „überfällig seit 3 Tagen“, Zeichen ✕/! zusätzlich zur Farbe), Link je Zeile,
  Filter Art und Zeitraum (30/90/365). Rechtefilter je Modul wie im Cockpit, Ausfall eines Werkzeugs als Wort statt
  stiller Leere. Kachel „Fristen ≤ 30 Tage“ im Überblick der Kundenakte und auf dem Dashboard (über alle Kunden,
  `GET /api/console/deadlines?count=1`, nur Zahlen). Neue Fähigkeit `deadlines` in der Modultabelle.
- **Interne Fristen-Route** `GET /api/internal/deadlines?customer=<zentrale Kennung>&days=90` in doku, status, tickets
  und emergency, immer in der Normalform `{kind, title, due, daysLeft, url, severity}` (+ `customer`); ohne `customer`
  über alle Kunden. Zugangsdaten nur mit dem Dienst, nie mit Benutzername/Inhalt, für `doku-no-secrets` ausgeblendet.
- **Vertragsablauf in Stufen** (tickets, Migration 52): Verträge mit Ablaufdatum melden sich 60/30/7 Tage vorher —
  Ereignis `tickets.contract_renewal_due` (Mail + Glocke, Empfänger: Recht „Abrechnung ansehen“ und Administratoren),
  Protokoll `contract_reminder_log` je Vertrag, Stufe und Ablaufdatum (kein Doppelversand, nach Verlängerung von vorn),
  Eintrag in der Attention Queue (Schwere nach Stufe, dedupeKey mit Stufe und Datum), Stufe als Wort in der
  Vertragsliste. Demo: der Vertrag der Musterbau GmbH läuft in 20 Tagen ab.
- **Garantie als Fristart** (doku, Migration 064): `general_devices.warranty_until` läuft wie Lizenzen durch Ablauf-Ansicht,
  Fristen-Erinnerungen (Vorgabe 90/30 Tage, eigene Zeile in `doku_reminder_settings`), Wochen-Digest und Attention
  (ab 30 Tagen vor Ablauf; bis 30 Tage nach Ablauf noch in der Liste). Demo: ein Musterbau-Notebook mit Garantie in 15 Tagen.
- **Katalog**: `tickets.contract_renewal_due` in settings (eigener Block am Ende der Liste).

### Hinzugefügt (Wissen aus Tickets, Nachtlauf „Verbundenheit“ P8)
- **Karte „Wissen sichern?“ in der Ticketakte** (tickets): nach dem Lösen/Schließen mit ausführlicher Lösung
  (Kommentare der Mitarbeiter ab 80 Zeichen; Kunden-, Portal- und Automatik-Kommentare zählen nicht), solange noch
  kein Wissenseintrag verknüpft ist. Knöpfe **Wissenseintrag vorschlagen** (nutzt den vorhandenen Weg zu know) und
  **Nicht für dieses Ticket**; die Karte blockiert nichts. `know_dismissed_at` am Ticket (**tickets Migration 49**).
  Routen `POST /api/tickets/:id/know-entry/preview` und `…/dismiss` (Recht `tickets.bearbeiten`); die Ticketakte
  liefert `knowPrompt`/`knowDismissedAt`.
- **Geheimnis-Scrubber** `tickets/lib/secret-scrub.js`: vor der Übergabe an know werden Passwort/PIN/Token/
  API-Key-Angaben, Zugangsdaten in URLs, PEM-Blöcke, Lizenzschlüssel (5×5), bekannte Token-Formate und lange
  zufällige Zeichenketten durch `[entfernt]` ersetzt, in Titel, Beschreibung und Kommentaren. Die Bestätigung nennt
  die Zahl („3 Stellen entfernt“) und zeigt die Stellen ohne Werte; der Ticketverlauf merkt sich die Zahl. Normale
  Sätze, Hostnamen, IPs, Ticketnummern, E-Mail-Adressen, UUIDs und Dateinamen bleiben unberührt.

### Geändert (Wissen aus Tickets, P8)
- **know**: Einträge aus Tickets (`POST /api/internal/entries/from-ticket`) behalten den Kundenbezug wie bisher
  (Sichtbarkeit „kunde“ mit Kunde und zentraler Kennung, ohne bekannten Kunden „intern“), `portal_visible` bleibt
  ausdrücklich aus, und sie stehen **sofort in „Prüfung fällig“** (auch in der Attention Queue), bis sie jemand prüft. Die Fälligkeit rechnen beide Abfragen aus denselben
  SQL-Fragmenten (`know/lib/review-due.js`); die Oberfläche zeigt „Prüfung ausstehend“ und „aus Ticket T-…“.
  Der Rückverweis auf das Ticket bleibt.
- Handbuch: Abschnitt „Wissen aus Tickets“ im Kapitel „Eine Störung bearbeiten“.

### Hinzugefügt (Zentrales Protokoll, Nachtlauf „Verbundenheit“ P12, 2026-10-01)
- **Einstellungen → Protokoll → „Alle Apps“**: settings sammelt jede Minute die Prüfprotokolle aus
  doku, customers, tickets, runbooks, know, portal, lookup, status, emergency und das eigene in
  `audit_central` — mit fortlaufender Hash-Kette (`prev_hash`/`hash`, Start 64 × „0“), Akteur auf den
  Benutzernamen normalisiert (unbekannt bleibt roh), Filter als Raster-Formular (App, Kunde, Akteur,
  Aktion, Zeitraum), Volltextsuche (FTS5), Detail zum Aufklappen, CSV-Export (gefiltert, bis 50 000
  Zeilen, mit Kettenende und Tagesanker, extern nachrechenbar) und „Kette prüfen“ (rein lesend,
  Ergebnis als Wort). Nur Administratoren. Die App-Protokolle bleiben führend.
- **Export-Route je App** `GET /api/internal/audit-export?since=<cursor>&limit=500` neben den
  Console-Routen (gleiche Geheimnisprüfung), Aufrufer nur settings, Feld-Allowlist je App
  (`lib/audit-source.js`), Geheimnis-Scrubber und IP nur /24 in der gemeinsamen Bibliothek
  `settings/client/audit-export.js` (byte-identische Kopien, Wächter in
  `settings/test/client-copies.test.js`). Keine Kontaktdaten in der zentralen Kopie.
- **Tagesanker** (`audit_anchors`) und **Aufbewahrung** (`audit_central_retention_days`, Vorgabe 730,
  nur Anzeige; täglich gezählt, gelöscht nur mit Schalter und Anker — Vorgabe aus).
- Neues Geheimnis **`PORTAL_AUDIT_SECRET`** (nur portal + settings; leer = portal nicht angebunden).
  Betrieb: `docs/betrieb/protokoll.md`.

### Hinzugefügt (Kunde einrichten und Export-Paket, Nachtlauf „Verbundenheit“ P13, 2026-10-01)
- **Kundenakte → Karte „Einrichtung“**: neun Schritte (Stammdaten, Ansprechpartner mit E-Mail, Kunde in doku,
  Vertrag aus Vorlage „Standard“, Kundenportal + Einladung, Domain- und Zertifikatsüberwachung, Wissensbereich,
  Notfallkarte, Agent-Profil 30 Tage), jeder idempotent, Zustand mit Zeichen und Wort, Ausführen/Prüfen/Öffnen/
  Abhaken/Überspringen. Nur vorhandene Wege (summary-Fan-out, status `from-lookup`, Portal-Einladung), sonst
  Deep-Link mit Vorbefüllung (Muster P5). Letzter Pflichtschritt → einmal `customer.onboarded`.
  Routen `GET/POST /api/customers/:id/onboarding[/check|/steps/:key[/run]]`. **customers Migration 18**:
  `onboarding_steps`, `export_packages`.
- **Export-Paket** (Kundenakte → „Abbau und Export-Paket“, nur Administratoren):
  `POST /api/customers/:id/export-package` fragt die neuen internen Routen `GET /api/internal/export?customer=`
  in tickets, doku, know, runbooks, emergency, share und status ab (Vertrag `customer-export-kit.js`,
  byte-identische Kopien, Wächter `scripts/test/customer-export-kit-copies.test.js`; nur Kundenstamm als
  Aufrufer, 3/h je Kunde, Zugangsdaten-Klartexte entfernt, IT-Doku ohne Passwörter) und baut EIN ZIP mit Ordner je
  App, `kundenstamm/`, `manifest.json` (SHA-256 je Datei, Versionen, Zustand je App) und `LIESMICH.txt`.
  Ablage unter `CUSTOMERS_EXPORT_DIR` (compose: `/data/exports` im customers-Volume, Rechte 600), Ablauf 24 h mit
  stündlichem Aufräumjob, Download `GET /api/customers/:id/export-package/:file`, alles im Änderungsprotokoll.
- **doku „Kunde abbauen“**: Schritt „Export“ verweist auf das Export-Paket und gilt bei einem Paket jünger als
  7 Tage als erledigt (`GET customers /api/internal/customers/:id/export-package/latest`, Allowlist nur doku);
  vollständige Checkliste → einmal `customer.offboarded`. Ereignistypen `customer.onboarded`/`customer.offboarded`
  im Katalog. Handbuch: Kunden (Einrichtung, Abbau und Export-Paket), Neuer Kunde, Papierkorb und Löschen.

### Hinzugefügt (Secret-Hygiene, Nachtlauf „Verbundenheit“ P15, 2026-10-01)
- **Secret-Manifest** `scripts/secrets/manifest.json` (lesbar: `docs/betrieb/secrets.md`): 88 Geheimnisse mit
  Zweck, Diensten laut compose, Herkunft, Rotationsweg, Folgen bei Verlust und Intervall, dazu 39
  Konfigurationsschlüssel. Wächter `scripts/test/secrets-manifest.test.js`: jeder `${NAME}` aus
  `docker-compose.yml` steht im Manifest und umgekehrt.
- **Log-Wächter** `lib/log-scrub.js` als erste Zeile jeder `server.js` (19 Apps, byte-identische Kopien von
  `customers/client/log-scrub.js`): Werte geheimer Umgebungsvariablen, Authorization-/X-Service-Token-Werte,
  Bearer-Werte und Dienst-Tokens werden im Log zu `[entfernt]`. CI-Wächter `scripts/test/no-secret-logging.test.js`.
- **Rotationsprotokoll** `scripts/secrets/rotation-log.sh` (Datum + Name je Rotation, `--init` als Grundstand) und
  **Einstellungen → System** mit dem Rotationsstand je Schlüssel („! fällig“, „✓ aktuell“, „– nur bei Verdacht“,
  „– nicht protokolliert“); fällige Schlüssel als Eintrag in der Aufmerksamkeit (nur Superuser).
- **Rotationsskripte**: `rotate-secret.sh` (einfache App-Geheimnisse, Dienste laut Manifest in einem
  `docker compose up -d`), `rotate-meshcentral-admin.sh` (Kennwort des MeshCentral-Dienstkontos, Prüfung per
  meshctrl); `add-customers-secrets.sh` und `add-service-keys.sh` vermerken ihre Schlüssel im Protokoll.

### Hinzugefügt (Scan-Seite, Vom Etikett zum Gerät, Nachtlauf „Verbundenheit“ P11)
- **Scan-Seite `#/scan/<token>` in doku**: der QR-Code auf dem Geräte-Etikett führt nach der Anmeldung auf eine
  schlanke Handy-Ansicht des Geräts: Name, Kunde, Standort, Zustand aus dem RMM mit Zeichen und Wort, Karten
  RMM-Status, Verknüpft (Zugangsdaten nur als Zahl, offene Tickets, Platzhalter für den Chip „Verknüpft“) und
  Letzte Aktivitäten, Knöpfe Ticket anlegen (Kunde und Gerät vorbelegt), Fernzugriff (nur mit Recht, online und
  freier Richtlinie) und Zur Geräteakte. Unbekannt, im Papierkorb oder ohne Recht: „Nicht gefunden“.
  `GET /api/scan/:token` liefert RMM-Angaben nur mit `rmm.view`, nie Zugangsdaten-Inhalte.
- **Kurzadresse über go**: `GET /d/<token>` leitet auf die Scan-Seite (reine Weiterleitung, Muster
  `^[A-Za-z0-9_-]{22}$`, ohne Datenbank, ohne Treffer, Besucher oder Kampagne). Ziel
  `https://doku.<DOMAIN>/?scan=<token>#/scan/<token>`: der Token steht auch als Query, weil der #-Teil die
  Anmeldung über Authentik nicht übersteht (doku macht aus `?scan=` wieder `#/scan/`). Öffentlich wie die Kurzcodes,
  keine Caddy-Änderung. labels druckt im QR-Code nur noch diese Adresse (Asset-, S/N- und Link-Etiketten aus
  „Aus doku übernehmen“); Etiketten mit der langen Adresse bleiben gültig.
- **doku Migration 062**: `general_devices.scan_token` und `devices.scan_token` (16 Byte base64url, eindeutig,
  per CHECK im Muster) als Spaltenvorgabe der Datenbank, vorhandene Geräte werden beim Anlegen der Spalte
  befüllt; `device_scan_aliases` leitet das Etikett eines zusammengeführten Geräts auf den Behalter. Demo-Geräte
  tragen feste, abgeleitete Tokens (`seed-demo.js`).

### Hinzugefügt (Inventar-Abgleich, Paket P6, 2026-10-01)
- **RMM › Abgleich** (`#/rmm/abgleich`, neuer Eintrag der Seitenleiste) mit drei Reitern: **Unverknüpfte Agenten**
  mit Vorschlägen aus Geräten desselben Kunden („✓ Seriennummer stimmt", Treffer hoch; Hostname/MAC mittel),
  **Verknüpfen**, **Gerät aus Agent anlegen** (Typ aus der erkannten Rolle) und „Mit anderem Gerät verknüpfen";
  **Verwaiste Geräte** (Arbeitsplätze, Notebooks, Server ohne Agent) mit **Enrollment vorbereiten** und
  **Ohne Agent (begründet)**; **Konflikte** mit beiden Seiten nebeneinander, behalten, umhängen und dem Link
  „Geräte zusammenführen" in die vorhandene Doppel-Einträge-Suche. Server prüft gleicher Kunde, Gerät frei, keine
  Quarantäne (sonst 409 mit Grund); jede Handlung im Verlauf. Schreiben mit „Agenten zuordnen" (rmm-operator),
  nur lesend ohne Knöpfe. Neue Routen `GET /api/rmm/reconcile`, `POST /api/rmm/agents/:id/{link,create-device,
  conflict/keep}`, `POST /api/rmm/devices/:key/rmm-exempt`; Migration doku 060 (`general_devices.rmm_exempt*`).
- **Kachel „RMM-Abdeckung"** in der Kundenakte („12/15 Geräte · 2 ohne Agent", Klick in den Abgleich des Kunden;
  `rmmCoverage` im Summary-Fan-out) und Attention „n Geräte ohne Agent" ab vier verwaisten Geräten (info, je Woche).
  Demo: Musterbau mit Lagerrechner PC-LAGER und unverknüpftem Agenten „pc-lager". Handbuch: Überwachen und
  alarmieren › Abgleich.

### Geändert (Automatische Vorgänge je Kunde, Paket P7, Nutzerentscheidung 2026-10-01)
- **Kundenschalter**: Kundenakte → Karte „Automatik“ mit „Automatische Vorgänge aus Störungen und Alarmen“
  und „Automatisch schließen bei Entwarnung“, beide Vorgabe an (auch für Bestandskunden; customers
  Migration 16, Recht „Kunden bearbeiten“, Protokoll-Bereich „Automatik“). doku, status und tickets fragen
  die Schalter über `GET /api/internal/customers/:id/automation` (Allowlist doku/status/tickets) und halten
  sie 60 s; ist der Kundenstamm weg, gilt der letzte bekannte Wert, sonst an.
- **Dreistufe statt an/aus**: RMM-Checks (doku Migration 061) und Monitore (status Migration 15) stehen auf
  „Kundenvorgabe“, „immer“ oder „nie“; bisher an → immer, aus → Kundenvorgabe. Damit legen Störungen und
  Alarme bei Kunden mit eingeschaltetem Schalter jetzt **standardmäßig Tickets an**. Backup- und
  Virenschutz-Alarme: Richtlinie an → Kundenvorgabe, aus → nie. Monitor ohne Kunden: nur „immer“.
- **Auto-Lösen je Kunde** in tickets: der Kundenschalter entscheidet; die globale Einstellung gilt nur noch
  für Alarm-Tickets ohne Kunden.
- **Obergrenze**: höchstens 20 neue Alarm-Tickets je Kunde und Quelle in einer Stunde, darüber Sammelticket
  und „Alarmflut bei …: n Alarme/h“ unter „Offene Probleme“ (tickets Migration 48).

### Hinzugefügt (Kundenportal: Status und Dateien, P9 portal-eins, 2026-10-01)
- **Bereiche je Kunde schaltbar**: In der Kundenakte (Karte Kundenportal) schalten „Bereiche im Portal“ **Status**
  und **Dateien** einzeln ein, Vorgabe aus (customers Migration 17, Recht „Kundenportal freischalten“, Protokoll).
  Der signierte Portal-Kontext trägt die Bereiche (`sections`); status und share prüfen sie selbst, ausgeschaltet
  antwortet alles mit 404, Navigation und Kacheln fehlen.
- **Status im Portal**: Monitor-Schalter „Im Kundenportal zeigen“ mit eigenem Anzeigenamen (status Migration 16).
  Der Kunde sieht Zustand als Zeichen und Wort, seit wann, Verfügbarkeit 30 Tage, offene Störungsmeldungen und
  Wartungsfenster, nie Ziel, Adresse oder Fehlertext.
- **Dateien im Portal**: Freigaben „Im Kundenportal anzeigen“ (nur mit Kunde aus dem Kundenstamm) erscheinen mit
  Größe, Ablauf und „verfügbar/abgelaufen“; Download nur über das Portal (Anhang, 10/min je Kontakt, Zählung und
  Protokoll in share, Prüfprotokoll im Portal). **„Datei an uns senden“**: bis 50 MB je Datei, dieselben Prüfungen
  wie jeder Upload-Link, landet im neuen „Kundenportal-Eingang \<Kunde\>“ (ohne öffentlichen Link) mit Hinweis im
  Posteingang; 20 Dateien/Stunde und 500 MB/Tag je Kunde. Startseite mit Kacheln für beide Bereiche.
- Demo: Musterbau GmbH mit beiden Bereichen, zwei Monitoren und einer Freigabe im Portal. Handbuch: Kundenportal
  einrichten, Das Kundenportal, Überwachen und alarmieren, Dateien und Passwörter übergeben, Sichere Übergabe.

### Hinzugefügt (settings Chat-Kanäle, Paket P14, 2026-10-01)
- **Dritter Benachrichtigungskanal „Chat“**: Teams (Adaptive Card 1.4), Slack (Blocks), Mattermost (Markdown) und ein
  generischer JSON-Empfänger. Neuer Reiter **Chat-Kanäle** in den Einstellungen (nur Administratoren): Liste mit
  Zustand als Wort (aktiv, fehlerhaft, abgeschaltet), Formular mit maskierter Webhook-Adresse, Ereignissen je App,
  optionalem Kundenfilter, Knöpfen „Testnachricht“ und „Erneut aktivieren“.
- **Zustellung** in `notify`: nach Mail und Glocke gehen die aktiven Kanäle zum Zug, die das Ereignis gewählt haben
  (Kundenfilter serverseitig, ohne Kundenbezug bleibt ein gefilterter Kanal stumm). Dedupe (1 h) gilt je Kanal.
  Optional im Aufruf: `customerId`, `customerName`, `severity`.
- **Robustheit**: nur https, keine privaten/lokalen Adressen, DNS-Pinning, keine Weiterleitungen, 5 s, Antwort bis
  64 KB. Wiederholung nach 30 s / 2 min / 10 min; nach 3 gescheiterten Zustellungen in Folge wird der Kanal
  abgeschaltet und die Administration benachrichtigt (neues Ereignis `settings.chat_channel_disabled`: Mail + Glocke).
- **Sicherheit**: Adresse AES-256-GCM (wie die Konnektor-Geheimnisse, in Inventur und Umschlüsselung), nie zurück an
  den Browser und nie im Protokoll (nur Host); Titel + höchstens 200 Zeichen Text, Geheimnis-Scrubber, entschärfte
  Massen-Erwähnungen. Neue Tabellen `chat_channels`, `notification_chat_defaults`; `seed-demo.js` legt einen
  abgeschalteten Demo-Kanal an. Handbuch „Einstellungen“ → „Chat-Kanäle“.

### Hinzugefügt (Ereignis-Rückgrat, Paket P2 events, 2026-10-01)
- **Ein Katalog für alle Ereignisse** (`customers/client/stack-events.js`, 38 Typen mit Titel, Erzeuger, Schwere,
  Pflichtfeldern und Webhook-Recht). customers prüft beim Annehmen ablehnend: unbekannter oder fremder Typ, fehlende
  Pflichtfelder, `data` über 4 KB, freie Texte über 500 Zeichen, Feldnamen wie password/secret/token; höchstens 600
  Ereignisse je Minute und App. Abgewiesenes steht mit Grund in `event_rejects` (30 Tage).
- **Alle Apps melden**: doku (Gerät offline/online nur beim Wechsel, angelegt/verknüpft, Alarm ausgelöst/aufgelöst,
  Backup fehlgeschlagen/wieder in Ordnung, Virenschutz-Fund, Update fehlgeschlagen, Zugangsdaten eingesehen — nur
  als Verweis), know (angelegt/geändert/Prüfung fällig), share (angelegt/heruntergeladen), pass (Einmal-Geheimnis
  abgerufen), settings (Rollen geändert), Kundenportal (Anmeldung, Anfrage), runbooks (gestartet/beendet), tickets
  zusätzlich zugewiesen/kommentiert. Neue Outboxen: doku Migration 059, portal Migration 5, tickets Migration 47.
- **Webhooks für alle Werkzeuge**: customers stellt Ereignisse an Abonnenten zu (Migration 15, alle 5 s, Backoff bis
  30 min, 8 Versuche); erster Abonnent ist der Service Desk, der jeden Katalogtyp an abonnierte Webhooks liefert
  (signiert, je Webhook und Ereignis einmal, mit den Rechten des Besitzers). Bisherige Webhook-Namen bleiben.
- **Zustellfehler sichtbar**: Einstellungen › Protokoll › Karte „Ereignisse" (je App offen/tot/letzter Fehler,
  „Erneut zustellen"), Attention „Ereignisse nicht zugestellt: n" für Admins, Ereignis `events.dead_letter`.
- Zeitleiste der Kundenakte mit Titel und Schwere aus dem Katalog (Zeichen + Wort) und Filter nach App.
  Typen mit eigenem Recht im Katalog (Zugangsdaten eingesehen → doku.secrets, Einmal-Geheimnis abgerufen →
  pass.alle-sehen, Geräte/Alarme → rmm.view …) zeigt sie nur mit diesem Recht, wie die Webhooks.
- Wächter `scripts/test/notify-catalog.test.js`: jedes an settings gemeldete Benachrichtigungs-Ereignis steht im
  Katalog. Behoben dabei: `doku.deadline_reminder` und `go.links_weekly` fehlten (settings antwortete 400).
- pass bekommt ein eigenes Kundenstamm-Geheimnis `CUSTOMERS_SECRET_PASS` (nur für Ereignisse) —
  `scripts/secrets/add-customers-secrets.sh` einmal ausführen.

### Hinzugefügt (Objektreferenz und Chip „Verknüpft", Paket objektref, 2026-10-01)
- **Eine Identität je Objekt**: Referenz `emha:<app>:<typ>:<id>` (`customers/client/object-ref.js`, byte-identische
  Kopien in doku, tickets, know, runbooks, share, status, emergency und als `shared/object-ref.js`): Typtabelle je App,
  strenges Parsen (Geräte `g<id>`/`r<id>`, nackte Zahl = `g<id>`), Deep-Link nach dem Schema der Ziel-App mit
  `customer=`. Wächter `scripts/test/object-ref-copies.test.js`.
- **Auflöser** `GET /api/console/related?ref=…` (customers): Fan-out an `GET /api/internal/related` aller Module mit
  der neuen Fähigkeit `related`, nur an Module, die der Nutzer sehen darf; Cache 30 s je Nutzer und Referenz,
  Mengenbremse 120/min, `degraded` bei Ausfall. Jedes Modul prüft die Rechte des Aufrufers selbst und antwortet ohne
  Recht leer; Zugangsdaten (doku) nur als Zahl.
- **Chip „Verknüpft"** (`shared/related-chip.js`): lädt beim Sichtbarwerden, Zusammenfassung mit Trennpunkten, Liste
  nach App mit Deep-Links, Zustand als Zeichen + Wort. Eingehängt in doku (Kunden- und Geräteseite), tickets
  (Ticketakte: Kunde, Gerät), know (Eintrag, Kunde) und labels (Gerätewahl). Nicht in der Kundenakte, nicht im
  Portal. Handbuch „Anmelden und bedienen" → Navigation → Verknüpft.

### Hinzugefügt (Assistent: Aktionskatalog und Übergabe an andere Apps, 2026-10-01)
- **Der Assistent kennt auch Aktionen anderer Apps**: „Lege zu T-1035 einen Wissenseintrag an“, „Etikett für dieses
  Gerät drucken“, „Runbook starten“, „Datei freigeben“. Der Assistent führt dabei nichts aus; er zeigt eine Karte
  „Öffnet Wissen“ mit dem Knopf „Weiter in Wissen“. Ein Klick öffnet die Ziel-App im selben Tab mit vorbefüllten
  Feldern und der Zeile „Vorbefüllt aus …“; gespeichert wird erst dort, mit der eigenen Sitzung und den eigenen
  Rechten. Ziel-Apps: know (Neuer Eintrag), tickets (Neues Ticket), labels (Etikett), runbooks (Durchlauf anlegen),
  share (Neue Freigabe). Handbuch: neues Kapitel „Der Assistent und die Übergabe“.
- **Katalog je App** (`lib/assistant-catalog.js` in doku, tickets, know, labels, runbooks, share, status, pass,
  customers, Route `GET /api/internal/assistant-catalog`) und **Sammel-Katalog** `GET /api/console/assistant-catalog`
  in customers (Fan-out, 5 Minuten Cache, nach Gruppen und Rechten des Nutzers gefiltert; nicht erlaubte Aktionen
  werden nicht geliefert). pass hat Datei und Route, hängt aber nicht am Fan-out (kennt das Geheimnis nicht).
- **Sicherheit**: Das Modell liefert nur einen Namen und Parameter, nie eine URL. Der Server prüft den Namen gegen den
  Katalog, die Parameter gegen das Schema (bekannte Felder, Längen, einzeilig, nie gekürzt) und baut die URL aus
  App-Slug + DOMAIN; das Widget prüft sie im Browser noch einmal. Bibliothek `customers/client/assistant-handoff.js`
  (Kopien in doku/lib und tickets/lib, Wächter-Test). Die Mengengrenze der Interpret-Routen gilt auch für Fremd-Vorschläge.
- **tickets**: für Übergaben stehen die 15 zuletzt gelösten Tickets im Prompt („Wissenseintrag aus der Lösung“).
- **Katalog serverseitig** (Welle A): doku und tickets holen den Sammel-Katalog für den angemeldeten Nutzer selbst
  beim Kundenstamm (`GET /api/internal/assistant-catalog`, Dienst-Token, Allowlist doku/tickets); das Widget schickt
  keinen Katalog mehr mit, ein Feld `assistantCatalog` im Request wird ignoriert.
- **Scan-Seite**: die Karte „Verknüpft“ zeigt jetzt den Chip „Verknüpft“ (vorher Platzhalter).

### Sicherheit (Dienst-zu-Dienst-Auth, Paket service-auth 2026-10-01)
- **Signierte Kurzzeit-Tokens statt geteilter Geheimnisse**: jede App hat ein eigenes Ed25519-Paar
  (`SERVICE_KEY_<APP>`, öffentliche Schlüssel in `SERVICE_PUBKEYS`) und signiert je Aufruf ein Token
  (`X-Service-Token`, höchstens 5 Minuten, einmal verwendbar). Alle Kanten der Inventar-Tabelle sind
  umgestellt; jede interne Route prüft den Absender gegen eine Allowlist. Bibliothek `lib/service-auth.js`
  (byte-identische Kopien, nur `node:crypto`), Schlüssel per `scripts/secrets/add-service-keys.sh`
  (idempotent, Rotation über `--rotate/--promote/--retire`), Betrieb in `docs/betrieb/service-auth.md`.
- **Übergang ohne Ausfall**: Absender schicken die alten Geheimnisse mit, Empfänger nehmen sie weiter an und
  protokollieren `service-auth: legacy akzeptiert (würde ablehnen)`. `SERVICE_AUTH_STRICT=1` schaltet den alten
  Weg ab. Ohne eigenen Schlüssel arbeitet eine App wie bisher (Warnung beim Start).
- **Nutzer-Kopfzeilen nur vom legitimen Absender**: `X-Console-Actor`/`X-Console-Groups` gelten in tickets,
  doku und share nur von customers (tickets auch von doku für die Geräteakte), `X-Doku-Actor` in emergency nur
  von doku — von jedem anderen Dienst ignoriert und protokolliert.
- **status ohne doku-App-Geheimnis**: status liest doku `/metrics` per Token (`iss status`); `DOKU_INTERNAL_SECRET`
  (öffnete mit gefälschten Authentik-Headern ganz doku) steht nicht mehr im status-Container.
- **Welle A**: auch die neuen internen Routen (Ereignis-Outbox, Webhook-Ingest, „Verknüpft“, Aktionskatalog) und die
  Portal-Routen von share und status prüfen Dienst-Token mit Absenderliste; Kundenschalter-Abfrage, Portal-Upload und
  Ereignis-Zustellung senden über `serviceFetch`/`serviceHeaders`.

### Behoben (Fernsteuerung trennen, Agent 2.7.4, Nutzerentscheidung 2026-10-01)
- **Offene Sitzungen wurden nie getrennt**: Notaus, Quarantäne/Sperre, „Rechte jetzt entziehen", Offboarding und
  eine verschärfte Richtlinie nahmen nur Rechte weg. `endDesktopMultiplex` wirkt nur mit MeshCentrals
  Desktop-Multiplexer (aus, schließt WebRTC aus), das Löschen des Benutzers lässt Relays offen. Jetzt startet der
  EMHA-Agent den Dienst „Mesh Agent" neu (neuer Befehl `REMOTE_RESET`, Agent 2.7.4): jede Sitzung auf dem Gerät
  endet, auch WebRTC. Zustellung auch bei Notaus und in der Quarantäne; Notaus „Skripte" trennt jetzt ebenfalls
  (Konsole/Dateien). Ältere Agenten: Verlaufseintrag statt stillem Weiterlaufen. Handbuch korrigiert.

### Geändert (Fernsteuerung WebRTC, Nutzerentscheidung 2026-10-01)
- **Direkte Verbindung**: MeshCentral `WebRTC: true` mit STUN von Cloudflare und Google (`webrtcConfig`). Nach dem
  Aufbau über den Server wechselt der Bildschirm, wenn das Netz es zulässt, auf eine direkte Verbindung Browser–Agent
  (Status „Verbunden, WebRTC“); sonst bleibt er auf dem Server-Weg. Die Konsole bleibt immer auf dem Server-Weg
  (Agent lehnt WebRTC dort ab). Abschaltbar mit `REMOTE_WEBRTC=0` im Container remote.

### Geändert (Fernsteuerungs-Fenster, Nutzerwunsch 2026-10-01)
- **Bild immer in höchster Qualität**: Qualität 100 %, Skalierung 100 %, Bildrate „Schnell“ (50 ms) bei jedem
  Öffnen (vorher MeshCentral-Vorgabe 40 %). Im Dialog Einstellungen änderbar bis zum nächsten Öffnen.
- **Verbindet sofort**: Bildschirm, Konsole oder Dateien verbinden nach dem Öffnen aus doku von selbst, sobald
  MeshCentral den Knopf freigibt (einmal je Fenster).
- **Look der Apps**: Kopfleiste mit Logo, Gerätename und Status-Etikett (Punkt und Wort), ruhige Knöpfe, nur
  „Verbinden“ gefüllt; Bild bis an den Rand; Fußleiste mit Symbolknöpfen; Dialoge mit neutralem Kopf;
  IBM Plex Sans; Hell/Dunkel folgt dem Cookie `emha_theme` der Apps. Umsetzung als Theme-Pack „emha“:
  `remote/theme/theme.css` und `theme.js`, `remote/emha-init.sh` ergänzt Schriften (aus `shared/tokens.css`),
  Akzentfarben (hell und dunkel aus `brand.css`) und Logo; neue Volumes `./remote/theme` und `./shared` (nur lesend).

### Behoben (doku Fernsteuerung, Nutzermeldung 2026-10-01)
- **„Ohne Rückfrage“ fragte trotzdem**: Ob MeshCentral den Benutzer fragt, hängt an der Gerätegruppe, in die der
  Agent eingerichtet wurde — nicht an der Richtlinie. Wurde die Richtlinie nach dem Einrichten auf „ohne Rückfrage“
  gestellt, blieb das Gerät in „mit Zustimmung“. Jetzt verschiebt doku den Knoten über den Steuerkanal
  (`changeDeviceMesh`, `lib/mesh-control.js moveDevice`) bei jedem Aufschalten in die passende Gruppe, in beide
  Richtungen, gefragt wird MeshCentral selbst (nicht die Spalte `mesh_group`); scheitert das, startet keine
  Sitzung. Nach jeder Richtlinienänderung und im 5-Minuten-Aufräumlauf gleicht `syncGroups` alle eingerichteten
  Geräte mit MeshCentral ab (Läufe nacheinander). Beim Wechsel zu „mit Zustimmung“ werden laufende Rechte
  entzogen und Bildschirme getrennt — wer sich an einen laufenden Bildschirm anhängt, fragt MeshCentral nicht.
  Das „bitte neu einrichten“ bei verschärfter Richtlinie entfällt.

### Hinzugefügt (tickets Rahmen, Tickets-Leiste Paket R, 2026-09-30)
- **Seitenleiste** im Service Desk (gemeinsamer Motor `shared/work-shell.js`, herausgelöst aus doku): Mir zugewiesen ·
  Meine Gruppen · Alle Tickets · Nicht zugewiesen · SLA gerissen (Zahlen aus `/api/dashboard?counts=1`), Projekte ·
  Angebote · Serviceverträge · Auswertung, Ansichten, Favoriten, Zuletzt besucht, Einstellungen; einklappbar, unter
  900 px Schublade. Das Mehr-Menü des Moduls entfällt, jede Seite behält ihre Adresse.
- **Kompakter Kopf** (`setHeader()`: Pfad, Titel, Stern, Schnellsymbole, Statuszeile, Aktionen, Reiter); Reiter
  Liste · Board · Planung und in der Auswertung Abrechnung · Leistungsnachweis · Berichte · Monatsberichte;
  Einstellungen mit `.side-nav`.
- **Favoriten, Verlauf und Einstellungen je Benutzer** (Migration 46, `/api/me/favorites`, `/api/me/recent`,
  `/api/me/prefs/:key`; `lib/user-nav.js`).

### Geändert (Fixrunde 3 nach der Abnahme)
- Erstladen einer Adresse mit Filter (`?view=unbilled|due`, `timeDay`, `unassigned`, `assignee` …) bei gewähltem Kunden der
  Shell zeigt die gefilterte Liste statt aller Tickets: `render()` wartet beim Erstladen auf den Kunden der Shell, die
  Liste lädt einmal (nicht ohne, dann mit Kunden); ein späterer Kundenwechsel lädt über `render()` und behält die Adresse.
- „Heute erfasst“ (Statuszeile) führt auf alle Status — auch ein am selben Tag gelöstes Ticket steht in der Liste.

### Geändert (Fixrunde 2 nach dem Live-Check)
- Akte ohne vorherige Liste: Leiste und Pfad nennen beide „Alle Tickets“ (eine Quelle, `DEFAULT_LIST_HASH`).
- Zahlen der Seitenleiste zählen erst, wenn der Kundenkontext feststeht (eine Abfrage statt drei, kein Sprung 9 → 5); nur
  Änderungen an Tickets, Zeiten, Terminen und Gruppen stoßen eine Neuabfrage an.
- Der untere Eintrag der Leiste (tickets: Einstellungen, doku: Datenpflege) ist außerhalb des Scrollbereichs über dem
  Einklapp-Knopf angepinnt.
- Alle Seiten neben der Seitenleiste teilen Oberkante und linke Kante des Kopfes (tokens.css 11.1, `.work-shell > main`;
  doku: Kundenliste und Datenpflege standen vorher 32 px tiefer und 202 px weiter rechts); schmale Seiten stehen links.
- Texte „Verwaltung → …“/„Mehr-Menü“ in der Oberfläche auf die neuen Wege angepasst.

### Geändert (Fixrunde nach dem Review)
- Liste `?sla=gerissen|gefaehrdet|bald` klassifiziert mit `lib/sla.js` wie die Zahl „SLA gerissen“ (pausierte Tickets, späte
  erste Antwort): Zahl = Liste. `#/board` und `#/planung` ohne Umfang bekommen `?umfang=mir|alle` in die Adresse.
- Verlauf und Favoriten: erst nach Sichtbarkeit filtern, dann begrenzen (gespeichert bis 50 bzw. 300 Zeilen).
- Motor: eine Änderung während einer laufenden Zahlenabfrage löst einen Nachlauf aus; eingeklappt sind die Gruppenköpfe
  Symbolknöpfe (auch doku); der Knopf „Aktionen/Mehr“ im Kopf ist so hoch wie die anderen (`.page-actions`).

### Geändert
- doku nutzt für die Seitenleiste denselben Motor (verhaltens- und pixelgleich). Die Zahl an einem Leisteneintrag ist
  neutral (`.work-nav-count`), rot nur mit `.is-danger` (Alarme, gerissene SLA, dazu ein ✕).

### Hinzugefügt (doku Arbeitsfläche, Ninja-Rahmen Welle 1, 2026-09-30)
- **Seitenleiste** in doku: Dashboard · Geräte · Alarme (Zahl offener Alarme) · Kunden · Konfiguration ·
  Favoriten · Zuletzt besucht · Datenpflege; einklappbar, unter 900 px als Schublade; RMM-Einträge nur mit
  RMM-Recht. Volle Breite auf `#/rmm…` und `#/kunden/:id…`.
- **Favoriten und „Zuletzt besucht"** je Benutzer auf dem Server (Migration 056, `/api/me/favorites`,
  `/api/me/recent`, `/api/me/prefs/:key`); Stern `button.fav-star[data-fav]` überall verdrahtet.
- **Bausteine** in `shared/tokens.css` Abschnitt 11 und im Katalog `/shared/design.html#arbeitsflaeche`:
  `.page-head`, `.work-body`/`.work-cols`, `.stripe-list`, `.health-bar`, `.problem-list`, `.kv-list`,
  `.feed-list`, `.data-table.is-dense`, `.hint-bar`, Zustandsklassen `.st-*`.

### Behoben (doku Feinschliff nach der Abnahme Welle 2, 2026-09-30)
- **Ohne RMM-Recht** zeigt jede RMM-Adresse (`#/rmm…`, Kunde › RMM-Einstellungen/Alarme/Patching/Aktivitäten) sofort dieselbe
  Sperrseite — Seitenkopf mit dem Titel der Ansicht und „Kein Zugriff" —, bevor die Ansicht etwas lädt: keine Anfrage (kein 403 in
  der Konsole), kein Reiter- und kein Navigationsgerüst (die Konfiguration zeigte trotz Sperre ihre Navigationsliste).
- **Wartender Agent**: Patching, Software und Werkzeuge nennen zuerst „Agent wartet auf Freigabe" mit dem Knopf **Freigeben …**
  (Recht wie in der Hinweisleiste), erst danach, dass er nur als geplante Aufgabe läuft.
- **Sortierung „Zustand"** (Geräteliste, Kunden-Überblick, globale Liste, Kundenliste im Dashboard): kritisch, Warnung/Hinweis,
  offline, in Ordnung, ohne Agent — ein Online-Gerät mit Hinweis steht nicht mehr hinter allen Offline-Geräten.
- **Geräteseite**: Schrankgerät mit einer H1 (Kundenname; der Gerätename ist H2); im Kunden-Überblick steht der erste Befund
  nicht doppelt in der Zeile.
- **Karte Dokumentation** im Kunden-Überblick: Geräte = Länge der Liste („33 · 27 dokumentiert · 5 nur im Schrank · 1 nur Agent");
  Erkannte Änderungen öffnet die Geräteliste gefiltert auf die Geräte mit Vorschlägen (`?filter=vorschlaege`); MFA nennt „6 von 12
  aktiven Konten", „3 ohne MFA" öffnet genau diese Konten (Reiter Microsoft 365, `?filter=ohne-mfa`), dazu die unbekannten.
  „Agenten gesamt" im Dashboard: „… 1 ohne Gerät (nicht in der Geräteliste)".

### Behoben (doku Abnahme Welle 2, Paket C, 2026-09-30)
- **Dashboard**: die Zeile „Gerätegruppen" (Bestand) steht wieder da (der Schlüssel hieß im Dashboard `groups`, im Katalog `gruppen`).
- **Alarme zählen überall gleich**: offen + bestätigt, unterdrückte ruhen. Die Alarmliste öffnet mit „Offen oder bestätigt"
  (`status=active`), unterdrückte stehen unter „Mit unterdrückten" und „Nur unterdrückt" — so entspricht jede Zahl (Dashboard,
  Kunden-Tabelle, Reiter, Seitenleiste) den Zeilen der Liste.
- **Kunden-Tabelle** (`#/rmm/kunden`): dieselben Zahlen wie das Dashboard (Geräte statt Agenten oder Jobs) und dieselben Ziele —
  Offline, Updates, Software-Updates, Datensicherung, Virenschutz und Ohne Gerät führen in die Liste des Kunden statt auf die
  RMM-Einstellungen; Offline mit „○".
- **In Quarantäne** führt auf die Kundenliste mit Filter bzw. auf Kunde › Geräte mit `?filter=quarantaene`.
- **Einheiten**: Zeilen, deren Zahl nicht die Zeilen der Liste zählt, nennen es („auf 6 Geräten", „26 als Dienst, 1 ohne Gerät",
  „bei 1 Kunde", „Hinweisleiste über der Geräteliste"); die Kunden-Tabelle zeigt die Geräte unter den Software-Updates.
- **Kunde › Überblick › Letzte Änderungen**: Befehle als deutscher Satz („Befehl angelegt: Ordner anzeigen") wie im Feed.
- **RMM › Geräte**: das Segment „Alle" nimmt den Filter aus der Gesundheitskarte (`?filter=`) zurück.
- **Bedenkzeit** steht auch ohne Antrag als Karte („Keine Aktion wartet").

### Behoben (doku Review Welle 2 und Live-Check Welle 1, Paket C, 2026-09-30)
- **Zahl = Zeilenzahl**: `?filter=offline|kritisch|gesund|aufmerksamkeit` und die Merker filtern in Kunde › Geräte nach denselben
  Kriterien wie die Zahlen (auch Freigabe wartend, Agent ohne Gerät). „Inventar wartet auf Prüfung" führt beim Kunden auf Kunde › Geräte
  (dort die Hinweisleiste).
- **Ausfall der Auswertung** legt das Dashboard nicht mehr lahm: Bedenkzeit (Abbrechen) und Neu gemeldet bleiben nutzbar, die
  Karten zeigen eine deutsche Meldung mit „Erneut versuchen"; Kunden ohne Agent zeigen „Keine Geräte mit Agent" und „Agent installieren".
- **Gerätetabelle**: Suche, Filter, Typ, Standort und Seite kommen nur noch aus der Adresse (nichts bleibt beim Navigieren hängen);
  Gerätetypen „server"/„Server" zusammengeführt, die Typauswahl liefert alle Geräte des Typs; `#/rmm/geraete` startet ohne Filter;
  `seite=2` bei zu wenigen Geräten zeigt die letzte Seite („1–72" statt „101–72"); Tabellenkopf und Auswahlleiste bleiben beim
  Scrollen sichtbar.
- **Zahlen**: „Agenten online" heißt „Geräte online"; Reiterzahlen Kunden/Geräte/Alarme = Länge der Liste dahinter
  (`GET /api/rmm/tab-counts`); „Neu laden" umgeht den Zwischenspeicher des Servers (`?frisch=1`, höchstens alle 5 s); Richtlinien für
  Virenschutz und Datensicherung werden gesammelt statt je Gerät gelesen.
- „Letzte Änderungen" im Kunden-Überblick: Zeitstempel unter dem Text statt den Text auf wenige Zeichen zu quetschen.

### Hinzugefügt (doku RMM-Dashboard und Kunden-Überblick, Ninja-Umbau Welle 2, Paket C, 2026-09-30)
- **RMM › Dashboard** (`#/rmm`) dreispaltig: Kundenliste (schlimmste zuerst, Zähler ✕ ! ○ als Links), Geräte-Betriebszustand
  (gesund · Aufmerksamkeit · kritisch · offline, Balken und Legende) und Gerätegesundheit (Fehlerhaft · Erfordert
  Aufmerksamkeit · Routine · Bestand), rechts Ausgeführte Aktionen, Bedenkzeit-Warteschlange (mit Abbrechen) und
  Neu gemeldet (Freigeben). **Jede Zahl ist ein Link** auf die passend gefilterte Geräteliste
  (`?filter=<Schlüssel>` in RMM › Geräte und Kunde › Geräte, Katalog `public/rmm-health-map.js`), auf die Alarme
  (`?schwere=`) oder die Kundenliste. Die Kacheln des früheren Lagebilds sind Zeilen dieser Karte.
- **Eigene Adressen** `#/rmm/kunden` (Tabelle „Nach Kunden" mit Compliance, Suche, CSV) und `#/rmm/geraete` (globale
  Gerätetabelle); `#/rmm?ansicht=kunden|geraete` und `#/geraete-alle` leiten dorthin um.
- **Kunde › Überblick** dreispaltig: Geräteliste, Betriebszustand/Gerätegesundheit/Geräte nach Typ, Ausgeführte Aktionen,
  Dokumentation (alle bisherigen Kacheln, Reifegrad mit Prüfliste), Standorte (Importieren je Standort), Lizenzen,
  Änderungen. Ohne RMM-Recht nur der Dokumentationsteil, auf drei Spalten verteilt.
- **Kopf** `.page-head` für RMM (Dashboard mit Reitern, Knopf Konfiguration) und Kunde (Symbol, Nummer, Stern,
  Einleitung, RMM-Einstellungen · Bearbeiten · Mehr); Kundenreiter Überblick · Geräte · Patching · Software · Alarme ·
  Aktivitäten · IT-Doku · Tickets mit Zahlen.
- **Server**: `GET /api/rmm/fleet-summary[?customer=]` (`lib/rmm-health.js`, 30 s Zwischenspeicher, eine Anfrage je Seite);
  `/api/rmm/fleet?flags=1` und `/api/device-file-list-all?flag=` liefern/filtern die Merker je Gerät.

### Geändert (doku RMM-Einrichtung, Nutzerwunsch 2026-09-29 „soll richtig einfach werden")
- **Schnellaktionen am Gerät** direkt unter „Aufwecken"/„Bearbeiten": Fernsteuerung, Terminal,
  Skript ausführen, Dienste, Nach Updates suchen, Nachricht an Benutzer, Neu starten …,
  Herunterfahren … (beide mit Rückfrage). Angeboten wird nur, was für Gerät und Person gerade
  geht (`GET /api/agents/:id/quick-actions`, `lib/quick-actions.js`: Recht, Agent, Feature Flag,
  Richtlinie, Notaus); der Rest steht mit Grund unter „Nicht verfügbar — warum?".
- **„Konfiguration" heißt „Globale RMM-Einstellungen"** (Reiter „Globale Einstellungen", Adresse
  unverändert), Überblick mit Leitfaden „So richtest du das RMM ein".
- **Herkunft jedes Werts**: „geerbt von: Globale Einstellungen" bzw. „geerbt von: Richtlinie Kunde X"
  mit Link, „an diesem Gerät eingestellt", „Werkseinstellung" — am Gerät, beim Kunden und in jedem
  Feld des Richtlinien-Editors. Die globale Ebene heißt überall „Globale Einstellungen".
- **Richtlinie anlegen** als Assistent (Für welche Geräte? · Vorlage · Werte prüfen) für
  Geräterolle, Kunde, Standort oder Gerät; sechs Vorlagen (`policies.POLICY_TEMPLATES`).
  Richtlinien lassen sich in der Liste bearbeiten und entfernen.
- **Check anlegen** im Dialog in drei Schritten statt eines Formulars unten an der Seite;
  Bearbeiten und Duplizieren im selben Dialog.
- Meldung „Richtlinie erlaubt das nicht" nennt die Einstellung im Klartext.
- Handbuch (Überwachen und alarmieren, Begriffe) nachgezogen.

### Geändert (doku/customers, Nutzermeldung 2026-09-29)
- **customers: Zuständig** bietet jetzt die aktiven Benutzer aus Authentik an (`GET /api/staff`,
  über settings `GET /api/internal/users` mit dem Kundenstamm-Geheimnis — nur Kennung und Name
  aktiver Konten). Vorher nur der Angemeldete und schon vergebene Namen. „Kunde anlegen" speichert
  „Zuständig" jetzt auch (die Spalte fehlte im INSERT).
- **customers: Kundenformular** als breiter Dialog mit Bereichen nebeneinander (Stammdaten,
  Kontakt, Anschrift, Steuer/Abrechnung, Notizen) — zentral `.dialog-card.is-form` + `.field-groups`.
- **Kundenakte**: „Ereignisse" steht bündig neben „Ansprechpartner" (`.stack` mit verborgenem
  erstem Kind vererbt keinen Abstand mehr).
- **doku Kunde › Geräte**: Hinweise (wartende Agenten, Neuanmeldungen, Inventar) als je eine
  Zeile mit Aktion, Einzelheiten aufklappbar; Liste zweizeilig (Name ungekürzt), „Alle auswählen"
  im Listenkopf; Agent als Datenblatt mit Aktionsleiste; Vorfall/Wartung in einer Zeile;
  Gerätestatus zählt den Agenten (kein „Noch nie gemeldet" mehr neben „Kontakt vor 3 Tagen").
- **doku Gerätegruppen** als Tabellen (Gruppen, Mitglieder), Vergleiche auf Deutsch.
- **doku Scrollposition**: Gerätewechsel lädt nur die rechte Seite, Zurück stellt die Position
  wieder her, Neuaufbau derselben Ansicht springt nicht mehr nach oben (`scroll-memory.js`).
- **Suche**: Gerätetreffer führen direkt auf die Geräteseite (auch Strg+K), Schrankgeräte auf
  ihre Zeile in Kunde › Geräte.
- **Kopfleiste**: ein langer Pfad in der Marke überlappte bei 1280–1599 px die Bereiche; der Pfad
  entfällt in dieser Stufe, darüber kürzt er mit „…".
- doku: „Alle Geräte" ohne leere Spalten/Doppelspalte „Online", Compliance-Bericht ohne
  umgebrochene Gerätenamen, Kopfpfad der RMM-Konfiguration je Bereich.

### Geändert
- **Dashboard kompakter:** „Offene Probleme" zeigt je Bereich (App) nur noch die Anzahl
  Kritisch/Warnung/Info (Farbmarke am Rand, Zeichen + Wort), ein Klick öffnet den Dialog auf diesen
  Bereich (`#bereich=<slug>`, neuer Filter „Bereich"). „Meine Tickets" zeigt nur noch „Mir
  zugewiesen" und „In meinen Gruppen" mit Link auf `#/tickets?umfang=mir|gruppen` (neu:
  `GET /api/console/my-tickets` → tickets `GET /api/internal/my-tickets`). „Zuletzt geöffnet" und
  die Kachel „Meine Tickets" in der Kennzahlenleiste entfallen.
- **tickets: Service-Desk-Runde 2026-09-29.** Kennzahlen mit Kartenabstand zur Werkzeugleiste;
  Aktionsleiste der Ticketakte immer sichtbar; nach Lösen/Schließen zurück zur zuletzt offenen
  Liste; automatisch speichern (Direktbearbeitung beim Tippen, Tätigkeit bearbeiten, Entwürfe für
  neue Tätigkeit/Kommentar, Speichern vor jedem Ansichtswechsel, Fehler per `stackDialog.error`).
- **tickets: fest hinterlegte Abrechnungsarten** (Migration 32): AZ0, AZBeratung, AZGarantie,
  AZOhneBerechnung, AZTag, AZWartungsvertrag, intern, MSPintern, MSP Level 1–3; AZN/ANF nur
  deaktiviert. Neues Feld **Unterkategorie** (Fernwartung, Vor-Ort-Service, Vor-Ort-Service ohne
  Fahrzeit, Werkstatt-Service) in der vorhandenen Spalte `location`.
- **tickets: Gruppen sind keine Tags** (Migration 33): Tags mit Gruppennamen werden zur Gruppe des
  Tickets, sind nicht mehr wählbar und nicht neu anlegbar.
- **tickets + doku: RMM-Automationen** (Migration 34): Regeln „Gerät *n* min offline / Monitor
  fehlgeschlagen / Festplatte oder Speicher knapp / Alarm ab Schwere / neues Gerät → Ticket“, keine
  Doppelten, automatisch lösen. doku liefert `GET /api/internal/rmm/devices` (TICKETS_ALERTS_SECRET).
- **customers: Ansprechpartner kompakt** — eine Tabellenzeile je Kontakt, Details im Dialog.

### Hinzugefügt
- **runbooks: Regel „Bei neuem Kunden → Vorlage".** Reiter Automatisierung, Karte „Bei neuem Kunden":
  jeder danach angelegte, aktive Kunde bekommt einmal einen Durchlauf (z. B. Neukunden-Onboarding,
  Titel „Vorlage – Kunde", Zuständig Person/Gruppe, Frist in Tagen). Bestandskunden und Kunden aus
  einer Pause der Regel bekommen nichts nachträglich. Job jede Minute, Mail an die Zuständigen
  (`runbooks.run_auto_started`). Migration 11 (`customer_rules`, `customer_rule_runs`).
- **Automatisch Gestartetes bleibt sichtbar offen:** Kundenakte (Cockpit-Kachel Runbooks) listet
  offene Durchläufe aus Zeitplan und Neukunden-Regel einzeln mit „– Offen · fällig …"; Neukunden-
  Durchläufe stehen zusätzlich in „Heute"/Glocke, bis sie erledigt sind. Durchlaufliste und
  Detail nennen die Quelle („Automatisch gestartet (neuer Kunde)"), Quellenfilter „Neuer Kunde".
- **shared/tag-input.js** (+ `.taginput*` in tokens.css, Katalog, Playbook 3): Tag-Eingabe mit
  Chips und „×", Vorschläge als An/Aus-Chips (zweiter Klick wählt ab). Eingesetzt in know
  (Erfassen/Bearbeiten), doku (Datensätze, Sammel-Tags inkl. „Tags entfernen", Dokumente,
  Assets), customers (Sondertags) und speak (Bibliothek). Die doku-eigene Chip-Eingabe entfällt.
- **know: mehrere Anhänge direkt beim Anlegen.** Anlegen-Dialog mit Drop-Zone (Mehrfachauswahl,
  Drag&Drop), Upload nach dem Speichern; Detailansicht lädt ebenfalls mehrere Dateien auf einmal.
  Grenzen unverändert (25 MB je Datei, Gesamt- und Plattenprüfung am Server).
- **`.drop-zone`/`.file-queue` zentral** in tokens.css (vorher app-eigene Kopie in share).

### Behoben
- **runbooks öffnete ungefragt „Durchlauf anlegen"**, sobald ein Kunde gewählt war (Modullink mit
  `?customer=`). Jetzt erscheint die Übersicht; Anlegen nur per Knopf oder `#/runs/new`.

### Geändert
- **remote (MeshCentral): Branding und moderne Oberfläche.** Eigenes Image (`remote/Dockerfile`,
  rsvg-convert + Inter), `emha-init.sh` rendert Logo aus `shared/branding` zu Kopf-, PWA- und
  Agent-Bild, Theme-Pack „emha" mit Akzentfarbe aus `brand.css`, Bootstrap-Oberfläche (siteStyle 3),
  deutsche Rückfragetexte. Logo-Änderungen wirken nach `docker compose restart remote`.
- **Fernsteuerung ohne Rückfrage, wenn niemand angemeldet ist** (`autoAcceptIfNoUser`); Server mit
  der Vorgabe-Richtlinie kommen in die Gruppe ohne Rückfrage (ausdrücklich gesetzte Richtlinie gilt).
- **Fernsteuerung wird automatisch eingerichtet**: beim ersten Heartbeat eines aktiven Agenten im
  Dienstmodus ohne MeshAgent reiht doku REMOTE_INSTALL ein (höchstens alle 6 h, Richtlinie
  „gesperrt"/Notaus/Vorfall halten auf; `REMOTE_AUTO_INSTALL=0` schaltet ab).

### Geändert
- **Agent 2.7.3 + doku: MSI per Doppelklick.** Der Knopf „Installationsdatei (MSI)" lieferte seit
  AP-1 nur Fehler 500 (Platzhalter entfernt). Jetzt kommt die unveränderte, signierbare MSI; der
  Token steht im Dateinamen, das Paket reicht `[OriginalDatabase]` an `--setup --msi-path` weiter.
  Das ZIP mit Skript bleibt für GPO/Freigaben. Download-Fenster zeigt die bereitgestellte Version
  (`agent/dist/VERSION`).
- doku/RMM: Wiederanlauf-Hinweis eingeklappt, „Aktuelle Alarme" statt „Offene Alarme" (enthält
  unterdrückte), Gruppen als Tabelle, Agentenstatus als deutscher Satz statt „Agent ist quarantined.".

### Geändert
- **doku: eine Geräteansicht statt zwei.** Ein Klick auf ein Doku-Gerät öffnet immer die Ansicht
  mit der Geräteliste links; rechts Überblick (jetzt mit Leistungsverlauf), Werkzeuge, Inventar,
  neuer Reiter **Dokumentation** (Zugänge, Schrank, Tickets, Runbooks, Notfallplan, Überwachung,
  Wissen), Richtlinie, Verlauf; Ticket anlegen, Etikett, Überwachung, Netzwerkplan, Wartung und
  Vorfall im Kopf. `#/kunden/:id/geraet/g<id>` leitet dorthin um; nur nicht verknüpfte
  Schrankgeräte behalten die alte Akte.
- **doku/RMM: Reiterleiste** über allen RMM-Seiten (Übersicht, Geräte, Alarme, Software,
  Windows Update, Skripte, Jobs, Richtlinien, Checks — je nach Recht), Softwarekatalog damit
  nicht mehr nur im Mehr-Menü.

### Hinzugefügt
- **doku/RMM: Geräte-Lagebild** `#/rmm/geraete` (`GET /api/rmm/fleet`, `lib/rmm-fleet.js`): je
  Gerät Zustand, Kunde/Standort, Befunde als Sätze, Auslastung, Sicherheit, Kontakt; Filter nach
  Zustand/Kunde/Suche, Dringendstes oben. Die RMM-Übersicht zeigt die dringendsten Geräte.

### Behoben
- **Agent 2.7.2: Taskleistensymbol fehlte** auf deutschem Windows: die Anmelde-Aufgabe nutzte
  `/RU "*S-1-5-32-545"`, das schtasks nicht auflöst; jetzt der lokalisierte Gruppenname aus der SID.
- **doku/RMM: deinstallierte Geräte kamen nie wieder rein** (403 „Zugang gesperrt"): nach der
  Abmeldung bei der Deinstallation ('disabled') darf derselbe Rechner mit gültigem Token neu
  registrieren; nur 'revoked' sperrt.
- **Agent 2.7.1: Deinstallation ging nicht** (Exitcode 1603): wixl ignorierte `Before="RemoveFiles"`
  und legte `RunUninstall` auf Sequence 1. Jetzt feste Nummer 3499, `agent/build.sh` prüft die
  Sequenzen nach jedem Bau. Umgehung für installierte Pakete ≤2.7.0 in `agent/README.md`.
- **doku/RMM: neue Geräte kamen nicht rein**: das Installationspaket nahm das neueste Profil des
  Standorts, bei Demo-Kunden eins mit Token ohne `emha_`-Präfix, den die Agent-API still verwirft.
  Pakete, MSI und Skript liefern nur noch gültige Tokens (sonst wird ein neuer ausgestellt bzw.
  409); der Demo-Seed erzeugt Tokens im richtigen Format. `Installieren.ps1` holt die Registrierung
  nach, wenn das Paket schon installiert war.

### Hinzugefügt
- **doku/RMM: Bedenkzeit für riskante Aktionen** (Härtung Welle 3, Paket w3-vieraugen, Migration
  051): je Kunde einschaltbar (Standard aus). PowerShell/CMD/Terminal und Neustart auf Servern, neue
  Skriptversionen, Massenaktionen über 20 Geräte, Sperren und Deinstallieren von Agenten laufen erst
  nach 10 Minuten (`RMM_HOLD_MINUTES`, 1–60); alle Admins werden benachrichtigt (Ereignis
  `doku.rmm_hold`, neu in settings), jeder Berechtigte kann abbrechen, keine Umgehung. Riskante Jobs
  mit Zeitplan warten beim Anlegen/Ändern; Ausschalten der Bedenkzeit wartet selbst. Anzeige mit
  Restzeit im Befehlsverlauf, auf der RMM-Übersicht und beim Kunden unter Agenten.
- **share: eingegangene Dateien intern herunterladen und Protokoll je Freigabe** (Härtung Welle 2):
  Download-Knopf an jeder Datei (auch Kunden-Eingänge, die sich bisher nirgends abholen liessen),
  immer als Anhang in CSP-Sandbox, markiert als gesehen. „Protokoll" zeigt Downloads, Eingänge und
  falsche Passwörter mit gekürzter IP und Browserfamilie (höchstens 200 Einträge).
- **labels: Druckprotokoll** (Härtung Welle 2, Paket w2-klein; Tiefe-Audit A7/S4 „Nummernkreise
  und Druckprotokoll je Kunde", hier nur der Protokoll-Teil): jede erzeugte PDF-/PNG-/ZPL-Ausgabe
  trägt sich mit Zeit, Techniker, Kunde, Art, Anzahl und einem kurzen Beispielwert in ein
  Ringpuffer-Protokoll ein (`lib/printLog.js`, 1000 Einträge, nie der volle Etiketteninhalt),
  einsehbar im aufklappbaren „Druckprotokoll" am Seitenende, Recht `labels.vorlagen` (Review-
  Nachbesserung; kein neues Recht), Einträge von Kunden im Papierkorb herausgefiltert wie bei den
  Vorlagen. `customerCentralId`/`customerName`/Beispielwert werden vor dem Speichern geprüft und
  bei ungültigem Format bzw. Überlänge abgelehnt statt lautlos gekürzt (Bauregel 16); eine kaputte
  Protokolldatei wird beiseitegelegt (`print-log.json.corrupt-<Zeitstempel>`) statt das Protokoll
  dauerhaft zu blockieren. Nummernkreise (automatische, je Kunde eindeutige Inventarnummern)
  bleiben offen.
- **labels: Rechte-Katalog** (Re-Audit R4, Paket labels-1; Nutzerbefund: labels kannte bisher nur
  App-Zugang/Admin): `labels.drucken` (Etiketten erzeugen/drucken, CSV einlesen) und
  `labels.vorlagen` (Vorlagen anlegen, ändern, löschen, im-/exportieren), beide ohne Rolle an —
  wie vor der Rollenverwaltung. Server prüft über `lib/permissions.js`/`lib/stack-perms.js` (Kopie
  aus `settings/client/`), Oberfläche blendet über `data-perm` aus.
- **lookup ↔ status: Abgleich übernommener Monitore** (Feinschliff A, L-9): wird ein aus der
  Watchlist übernommener Monitor in status gelöscht, prüft lookup den Eintrag wieder selbst und zeigt
  „! Monitor in status gelöscht“ mit **Erneut nach status übernehmen** und **Hinweis ausblenden**;
  ein pausierter Monitor lässt lookup solange mitprüfen („! In status pausiert“). Beides auch unter
  „Heute“ (lookup liefert jetzt `attention`). status: `GET /api/internal/monitors/states`.
- **emergency: Einwilligungs-Abgleich der Mitarbeiterkontakte** (E13, Migration 10 additiv): ein aus
  „Mein Profil“ übernommener Kontakt merkt sich die Person. Zieht sie die Zustimmung zurück, markiert
  der tägliche Abgleich den Kontakt (nichts wird überschrieben): seine Nummern sind für Kunden
  geschwärzt (Portal, Handbuch-PDF, auch freigegebene Fassungen), „Heute“ meldet „Einwilligung
  widerrufen — Kontakt prüfen“ mit „Nummer entfernen“ (alter Wert im Änderungsprotokoll) oder
  „Erledigt“. Erneute Zustimmung hebt die Markierung auf; eine von Hand geänderte Nummer löst die
  Verknüpfung.

- **lookup: Kundenkontext** (Tiefe-Paket lookup-go-tiefe, L-3): Feld „Kunde“ über den Prüfungen
  (vorbelegt aus dem Shell-Kunden), Prüfungen im Verlauf mit Kunde, Verlauf und Watchlist nach Kunde
  filterbar, neue Kachel „Netzwerkanalyse“ in der Kundenakte (Watchlist, Prüfungen 30 Tage, letzte
  Prüfung). lookup ist damit `customerAware`.
- **lookup → status aus allen Ergebnisreitern** (L-1): „In status überwachen“ unter SSL, Whois,
  Blacklist, E-Mail-Sicherheit, DNS und Gesamt-Check, „Alle nach status übernehmen“ nach der
  Stapelprüfung und je Watchlist-Kundengruppe, dazu ein Angebot über der Watchlist für den Bestand
  (nur mit Rückfrage). status nimmt dafür Blacklist, Mail-Konfiguration und DNS-Änderungen an.
- **go: Berichte je Kampagne und je Kunde** (G-5): Zeitraum, Klicks/Öffnungen/Aufrufe/Downloads,
  Conversions, je Träger, Gerät/Land/OS/Browser; CSV und Druck/PDF mit beiden Logos.
- **go: Link-Gesundheit** (G-6): täglicher Check der Link-Ziele mit Statuswort am Link und
  „Jetzt prüfen“; zweimal kaputt → Hinweis unter „Heute“. Schema additiv (`links.health_*`).
- **Notfallhandbuch nach BSI 200-4 / NIS2** (Tiefe-Runde emergency-tiefe, Audit S3 E4–E6; emergency
  Migration 8, rein additiv; Hinweis „keine Rechtsberatung“ überall):
  - **Meldepflichten**: Einstufung je Kunde (NIS2-Klasse, KRITIS, Datenschutz-Aufsicht je Bundesland,
    Cyberversicherung mit Meldefrist/Hotline) und Meldepflicht-Matrix (DSGVO Art. 33 72 h, Art. 34
    unverzüglich bei hohem Risiko, § 32 BSIG 24 h/72 h/1 Monat, Versicherung laut Police, optional
    ZAC und Bank), Standard oder je Kunde angepasst.
  - **Fristen-Uhr und Meldeprotokoll im Vorfall-Modus** von doku (Karte „Meldepflichten und
    Fristen“: Kenntnisnahme änderbar, Einschätzung, Restzeit je Meldung, „Protokollieren …“ mit
    Empfänger, Zeitpunkt, Aktenzeichen oder begründet „nicht erforderlich“); Vorfälle ohne Gerät
    direkt im Notfallhandbuch. Fristen in „Heute“ und der Glocke (`kind: frist`, `dueAt`), solange
    eine Frist offen ist. **Neues Geheimnis `EMERGENCY_INCIDENT_SECRET`** (nur doku + emergency, in
    `.env` ergänzen; leer = Anbindung aus); Einträge aus doku stehen als „über doku: <Name>“ im Protokoll.
  - **Alarmierungsstufen** Störung/Notfall/Krise mit Kriterien, „Wer ruft aus“ und
    Alarmierungskette aus den Kontakten; im PDF und im Kundenportal.
  - **Geschäftsprozesse (BIA light)** mit MTPD, RTO-/RPO-Ziel, Schadensstufen, Notbetrieb und
    Systemen; Warnung bei RTO > MTPD oder Sicherungsintervall > RPO, Vorschlag der
    Wiederanlauf-Reihenfolge; Systeme haben ein Sicherungsintervall.
  - **Übungen mit Nachweis** (jährlich fällig je Kunde/Szenario, Ergebnis, Maßnahmen mit Frist),
    optional als runbooks-Durchlauf (neue interne Endpunkte in runbooks); Fälligkeit in „Heute“ und
    in der Sammelmail.
  - Vollständigkeit (13 Punkte), Offline-PDF, Druckansicht und Freigabe-Snapshot um die neuen
    Kapitel ergänzt; bestehende Freigaben bleiben gültig, solange nichts Neues erfasst ist.
- **Kundenportal: Code für ein anderes Gerät** (Nahtstellen R3, S2-Audit Bug 6; portal Migration 4):
  Wird der Anmeldelink am Handy geöffnet, aber am PC angefordert, steht in derselben Mail ein
  6-stelliger Code, den man am PC eingibt („Link auf einem anderen Gerät geöffnet? Code eingeben“).
  Gleiche Browserbindung und Einmaligkeit wie der Link, 5 Versuche je Browser/20 je Adresse in 15 min,
  danach verfallen die offenen Links dieses Browsers. settings nimmt `code` (genau 6 Ziffern) für
  die Anmeldemail an.
- **doku: Offboarding-Automatik für Jobs** (S1-Audit S6/N14, Migration 050): stündlicher Abgleich mit
  settings; Jobs mit Zeitplan, deren Besitzer in Authentik deaktiviert ist, gehen aus (Grund in der
  Jobliste, Protokoll „Offboarding-Abgleich“). Bei unbekanntem Verzeichnis oder unbekanntem Besitzer
  passiert nichts.
- **customers: „Anonymisierung im Service Desk offen“** in Queue und „Heute“ (S2-Audit Bug 4), als
  Fehler mit Hinweis, wenn `CONTACT_SCRUB_SECRET` fehlt.
- **settings: `channels` für `/api/internal/notify`** — `["inapp"]` füllt nur den Posteingang.
- **runbooks: Rückkanal ins Ticket** (Tiefe-Runde runbooks-tiefe, Audit A5/S3 R3): ein aus einem
  Ticket gestarteter Durchlauf übernimmt Zuständigen, Frist und Gerät des Tickets und meldet Beginn,
  Abschluss, erneutes Öffnen, Wiederaufnahme und Abbruch (mit Begründung) als internen Kommentar ins
  Ticket — über eine geordnete Outbox mit Wiederholung (`ticket_outbox`) und den neuen tickets-Endpunkt
  `POST /api/internal/tickets/:id/runbook-note` (neues Geheimnis `TICKETS_RUNBOOKS_SECRET`, leer =
  aus). Optional setzt der Abschluss das Ticket auf „gelöst“/„geschlossen“ (Häkchen beim Start bzw.
  „Bei Abschluss“ am Durchlauf, Vorgabe aus, nur vorwärts). Die Ticketakte zeigt verknüpfte
  Durchläufe mit Status, „! Überfällig“, Zuständigem und Frist.
- **runbooks: Formularfelder und Datei-Uploads je Schritt** (R4, Migration 10): Text, Zahl, Ja/Nein,
  Auswahl, Datum, Datei; Pflichtfelder blockieren „Erledigt“; Uploads mit Whitelist, 10 MB und
  Magic-Bytes-Prüfung, Ablage im Volume `runbooks_data`. Werte und Dateien (mit SHA-256) stehen im
  gedruckten Nachweis und im festgeschriebenen Abschlussstand, nicht im Kundenportal.
- **runbooks: Bedingungen und Gruppe je Schritt** (R8): „nur zeigen, wenn Feld X = Y“ (entfallene
  Schritte zählen nicht zum Fortschritt) und „nur Gruppe G darf diesen Schritt bearbeiten“.
- **runbooks: Massenaktionen und CSV-Export** (R6): Durchläufe ankreuzen und zuweisen, Frist setzen
  oder mit Begründung abbrechen (Recht „Durchläufe starten und abarbeiten“, Abgeschlossene nur mit
  „wieder öffnen oder ändern“); CSV mit denselben Filtern, Semikolon + BOM, Formelschutz.
- **runbooks: Erinnerungen** (R7): fällig in den nächsten 24 Stunden erscheint in „Heute“/Glocke;
  neues Ereignis `runbooks.run_due` (Mail/Posteingang „morgen fällig“/„überfällig“, je Frist einmal,
  Vorgabe aus).
- **Websites: Papierkorb, Protokoll, 404-Seite, Kontaktformular-Postfach** (Re-Audit S4, sites P1):
  Löschen verschiebt die Website 30 Tage in den Papierkorb (Wiederherstellen, solange Adresse und
  Domain frei sind; Bestätigung serverseitig), Protokoll aller Verwaltungsaktionen, die
  `404.html` einer Kundensite wird mit Status 404 ausgeliefert, und jede Kontaktformular-Nachricht
  liegt 90 Tage im Postfach der Website — auch wenn der Mail-Konnektor ausfällt (neuer
  beschreibbarer Mount `/opt/client-sites/.inbox` für den Gateway).
- **Mein Profil als „Mein Konto“** (Re-Audit S4, profile P1/P2): Mobil, Einwilligungen für
  Ticket-Signatur und Notfallhandbuch, Benachrichtigungen je Ereignis (über settings), Sicherheit
  (letzte Anmeldung, Links zu Passwort/MFA/Sitzungen), Abwesenheit und Vertretung.
  tickets: Signatur-Platzhalter `{{techniker.name|email|telefon|mobil}}` und Abwesenheitshinweis
  beim Zuweisen; emergency: Kontakt aus Mitarbeiterprofil übernehmen.
- **Dateiversand in Heute, Posteingang und Suche** (Re-Audit S4, share P1): ungesehene
  Kunden-Uploads als Eingang (fällig nach 4 h), leere Anfragen kurz vor Ablauf als Frist,
  Freigaben in der Befehlspalette; neues Ereignis `share.upload.received` (Vorgabe nur Posteingang).
- **Totmannschalter beim Isolieren** (Re-Audit R1, Paket S3; Bibliotheksskripte `isolate-device`/
  `unisolate-device` v2, ohne Agent-Update): geplante Aufgabe `emha-Isolierung-Totmann` hebt die
  Vorfall-Isolierung selbst auf, wenn der Server `DeadmanHours` lang nicht erreichbar war (Vorgabe
  24 h, 0 = aus, im Vorfall-Dialog einstellbar); die Rücknahme entfernt sie mit.
- **Rückkanal Ticket → Alarm** (Re-Audit R1, N9): Einstellung in tickets „RMM-Alarm auflösen, wenn
  das Ticket gelöst oder geschlossen wird“ (Vorgabe aus) über den neuen internen Endpunkt
  `POST /api/internal/rmm/alert-ticket-closed` in doku (Geheimnis `TICKETS_ALERTS_SECRET`);
  Ergebnis als interne Notiz im Ticket.
- **Steuerfall je Kunde** (Re-Audit R2, Paket R-C1, customers Migration 14): Karte „Abrechnung“
  im Kundenstamm mit **Inland** (19 %/7 % nach Vertrag), **EU-Ausland, Reverse Charge** (nur mit
  USt-ID eines anderen EU-Staats) und **Drittland**. Der Abrechnungslauf setzt dann 0 % mit
  Pflichthinweis auf Beleg und Laufakte, DATEV bucht auf ein eigenes Erlöskonto je Steuerfall
  (Vorlage, Vorgabe SKR03 8336/8338), lexoffice/sevDesk bekommen die passende Steuerart
  (externalService13b/thirdPartyCountryService bzw. eu/noteu — mit echten Sandbox-Zugängen noch
  zu prüfen). Ein seit dem Entwurf geänderter Steuerfall stoppt das Festschreiben („Daten geändert“).
  Reverse Charge nur mit gültiger USt-ID eines anderen EU-Staats — sonst rechnet der Entwurf wie
  Inland und das Festschreiben ist gesperrt; die USt-ID eines solchen Kunden lässt sich nicht
  löschen oder durch eine deutsche ersetzen. DATEV füllt „EU-Land u. UStID (Bestimmung)“.
- **Kontakt-Anonymisierung erreicht den Service Desk** (R-T3): anonymisiert der Kundenstamm einen
  Ansprechpartner (Frist oder „Jetzt anonymisieren“), werden in tickets Melder, Portal-Antworten,
  Mail-Verfasser, Mail-Absender im Mailprotokoll, Unterzeichner von Einsatzprotokollen (Unterschrift
  und Zeitpunkt bleiben), Freitext der Bewertung und Namen in Verlaufseinträgen zu „Ehemaliger Kontakt“
  (`POST /api/internal/contacts/:id/anonymize`, neues Geheimnis `CONTACT_SCRUB_SECRET`,
  Warteschlange `pending_ticket_scrubs` mit Wiederholung). Nachrichtentexte und
  Abrechnungs-Snapshots bleiben.
- **Kundenportal: Anmeldelink an den Browser gebunden** (R-P1, portal Migration 3): der Link gilt
  nur in dem Browser, in dem er angefordert wurde (Cookie-Nonce); ein fremder Browser bekommt einen
  Hinweis und verbraucht ihn nicht. Dazu `/.well-known/security.txt` (`SECURITY_CONTACT`),
  `robots.txt` „Disallow: /“, `Permissions-Policy`, kein `X-Powered-By` — Befunde der
  ZAP-Baseline (siehe docs/module/portal.md, „Go-Live-Gate“).
- **Debitor-Konflikte als Befund** (R-C1): gleicher wirksamer DATEV-Debitor bei mehreren Kunden
  erscheint im Abgleich als „Debitor doppelt vergeben“; ohne Konflikt entsteht ein UNIQUE-Index
  auf das DATEV-Debitorenkonto.
- **Wartung × Sicherheit** (Re-Audit R1, Paket S1, Befunde N1/N2, Migration 046): Kategorie
  **„Auch im Wartungsfenster melden“** je Check (`rmm_checks.ignore_maintenance`). Checks der
  Vorlagen Sicherheit und Backup sowie Defender/Firewall öffnen ihren Alarm und benachrichtigen
  auch während einer Wartung (keine automatische Behebung); Vorfall- und Hilfe-Alarme
  (`kind 'incident'/'help'`) melden immer. Schalter im Check-Formular, Hinweis „Sicherheitsprüfungen
  bleiben aktiv“ im Wartungsdialog; Altbestand per Migration nachgezogen.
- **Offboarding** (Tiefe-Runde rmm-p1-offboarding, Audit A8 P1-4, Szenarien 7/8, Migration 045):
  **„Techniker scheidet aus“** in doku (Verwaltung, verlinkt aus settings → Benutzer & Rechte, nur
  Admins): Authentik-Stand, Fernsteuerung entziehen (Rechte, Desktop-Sitzungen, MeshCentral-Konto),
  Jobs mit Zeitplan übergeben (`rmm_jobs.owner`) oder pausieren, Alarmregeln abschalten bzw. Adresse
  ersetzen (eigene ntfy-/Webhook-Ziele „Empfänger prüfen“), Alarme umhängen, Tickets und
  Runbook-Durchläufe als Liste mit gefiltertem Link (`?assignee=`) zur Sammelaktion, in den letzten
  90 Tagen aufgedeckte Kennwörter als **„Rotieren empfohlen“** markieren (Plakette am Kennwortfeld,
  erledigt sich mit neuem Wert) und LAPS neu setzen. **„Kunde abbauen“** an der Kundenübersicht:
  Checkliste (Export, Übergabe, Abrechnung, Agenten, Profile, Papierkorb), Massenaktion
  „Fernsteuerung entfernen“ und Agent deinstallieren (ab Agent 2.7 über `UNINSTALL_AGENT`, derselbe Weg wie am Gerät), nur mit
  eingetipptem Kundennamen; Profile gesammelt widerrufen. Neue interne, nur lesende Schnittstellen:
  settings `GET /api/internal/users`, tickets und runbooks `GET /api/internal/offboarding`.
- **Agent 2.7.0 „Betriebsfestigkeit" — gebaut, Rollout nach Code-Signing** (Tiefen-Audit A8,
  P1-8; EXE/MSI unsigniert unter `/opt/work/agent-27-artefakte/`, nicht veröffentlicht):
  Postausgang hält bei 429/503 mit Retry-After an statt zu verwerfen (Reihenfolge bleibt,
  Ergebnisse eigener Postausgang); `CANCEL_COMMAND` beendet einen laufenden Befehl samt
  Prozessbaum (Job-Objekt) und meldet „abgebrochen"; `--setup` legt den Dienst auch bei
  gescheiterter Registrierung an, der Dienst registriert mit Backoff nach (Status sichtbar);
  vorheriges Credential 48 h als Rückfall bei 401 (Server-Restore), sonst stündlich nachfragen;
  Ablaufzeiten nach `serverTime`, Uhrabweichung im Heartbeat, Verworfenes als `expired` mit
  Grund; `UNINSTALL_AGENT` entkoppelt über eine geplante Aufgabe (Dienst, Aufgaben, Registry,
  Dateien, Abschlussmeldung, Abmeldung); `--enroll-file <pfad>` (Datei wird gelöscht). xUnit-Tests
  der plattformneutralen Logik laufen in `agent/build.sh` vor jedem Build.
- **doku: Agent 2.7 auf dem Server** (rückwärtskompatibel, `minAgent 2.7.0`): Befehlstypen
  `CANCEL_COMMAND`/`UNINSTALL_AGENT` (`agent-lifecycle.js`), neues Recht
  `rmm.agent.uninstall` (Rollen-Katalog, rmm-admin), Knopf „Deinstallieren…" mit Bestätigung per
  Rechnername, „Abbrechen" auch für laufende Befehle an 2.7-Agenten, Anzeige „was kann dieser
  Agent" unter der Version; bei Notaus bekommen 2.7-Agenten weiter `CANCEL_COMMAND` und
  `PROCESS_KILL` (Heartbeat `agentQuarantined`); Ergebnisse `cancelled`/`expired`;
  `clockOffsetSeconds` aus dem Heartbeat. Agent-API-Vertrag 1.4.
- **doku** Vorfall-Modus (Ransomware-Verdacht): „Vorfall melden …“ in der Geräteakte isoliert das
  Gerät (nur RMM-Server und MeshCentral bleiben erreichbar, Freigaben gestoppt, Selbsttest mit
  sofortiger Rücknahme), sichert Beweise (Prozesse, Ereignisse, Verbindungen, Sitzungen, Autostart),
  legt ein kritisches Ticket mit Link zum Notfallhandbuch an und hält die Automatik für das Gerät an.
  Liste und Zeitleiste unter RMM → Vorfälle; eigenes Recht „Vorfall-Modus“. Migration 043 (additiv).
- **doku** Skriptbibliothek: Gerät isolieren / Isolierung aufheben, Beweis-Snapshot, Prüfskripte für
  Virenschutz, BitLocker, neue lokale Admins und letzte erfolgreiche Sicherung, KB deinstallieren.
- **doku** Check-Vorlagen „Sicherheit“ (Defender-Ereignisse 1116/1015/1118 sofort mit Ticket,
  Echtzeitschutz aus, Prüfskripte) und „Backup-Überwachung Server“ (Veeam, Windows-Server-Sicherung).
- **doku** Patch-Notbremse (alle Kunden oder einer; bricht wartende Installationen ab),
  Gesundheits-Tor zwischen den Ringen (Halt bei auffälligen Geräten nach der Installation,
  Beobachtungszeit je Ring), Zurückhalten bzw. Rückzug einer Freigabe; am Alarm „zuletzt installiert“.
- **doku** Plattencheck für alle Laufwerke (`*`) mit Grenze in Prozent und/oder GB, Prognose je
  Laufwerk im Leistungsverlauf.
- **doku/RMM** Freigabe-Quarantäne für neue Agenten (Tiefen-Audit A8, P0-5, Migration 042): neue
  Installationszugänge lassen neue Agenten auf Freigabe warten — ohne Befehle, Onboarding-Jobs,
  geheime Parameter, SNMP-Zugangsdaten und Geräteverknüpfung. Liste „Wartet auf Freigabe“ mit
  Netz- und Hardwaredaten und Sammelfreigabe im Agent-Lebenszyklus, Umschalter „Sofort
  aktivieren“ je Zugang (Bestandszugänge bleiben sofort aktiv), Knopf „Token geleakt …“ (Zugang
  sperren, seither registrierte Agenten zurück in die Freigabe), Rollout-Fortschritt je Zugang
  (24 h, wartend, abgewiesen) und Zähler `agent_enroll_rejected_total`.
- **doku/RMM** Notaus in Stufen (P1-2): neues Veto-Flag „Skripte und Automatik ausliefern“
  (`automation_commands`); der volle Notaus lässt „Prozesse anzeigen“ und „Prozess beenden“ durch,
  damit sich ein Amok-Skript beenden lässt.
- **doku/RMM** Massen-Neustart abgesichert (P1-2): Bestätigung mit eingetippter Anzahl, Server und
  Domänencontroller nur mit Haken und dem neuen Recht „Massen-Neustarts ohne Obergrenze“
  (`rmm.mass.unlimited`, auch für mehr als 100 Geräte), 5 Minuten Vorlauf mit Abbruch in der
  Laufansicht, Hinweis zur Geschäftszeit.
- **Kundenportal: freigegebene Inhalte** (Tiefe-Runde portal-inhalte, Audit A5 K2/E3/R10, A4 Paket 8):
  gemeinsames Freigabemuster — je Datensatz Schalter „Im Kundenportal zeigen" (Vorgabe aus),
  interner Endpunkt der besitzenden App mit `PORTAL_API_SECRET` + signiertem Kontext, Filter in
  SQL, Integrationstest „Kunde A sieht nichts von B" je Inhaltsart. **know**: Anleitungen (nur
  „alle Kunden" oder Kunde aus dem Kundenstamm) mit PDF und einzeln freigegebenen Anhängen,
  Handbuch-Kundenkapitel; **emergency**: Anrufliste und Handbuch-PDF der jüngsten freigegebenen
  Fassung; **runbooks**: Wartungsnachweise erledigter Durchläufe (Schritt/Status/Datum, PDF);
  **tickets**: Monatsberichte, beim Freigeben als PDF festgeschrieben. Notfall, Berichte und
  Nachweise nur für Kontakte mit „alle Tickets". Portal-Bereiche Anleitungen, IT-Notfall,
  Berichte & Nachweise.
- **Kundenportal: Ticketliste mit Tiefe, Bestätigen/Schließen, Zufriedenheit, Mein Profil** (A4
  Pakete 5–7): Reiter „Alle", Suche in Titel und Nummer, Statusfilter, „Nur meine", Sortierung;
  „Problem ist behoben"/„Besteht weiter", offenes Ticket selbst schließen, Bewertung 1–5 mit
  Kommentar (interne Notiz im Ticket); Mein Profil: Name, Telefon, Mobil, Mail-Benachrichtigungen
  an/aus (customers, Protokoll in der Kundenakte).
- **doku/RMM** Datenbank für 3.000 Geräte (Tiefe-Runde P0-1/P0-4, Migration 040): Messwerte werden
  Roh → Stunde → Tag verdichtet (neue Tabelle `rmm_device_metrics_daily`, Stundenwerte mit Spitzen
  und je Laufwerk), Fristen über `RMM_METRICS_RAW_DAYS`/`_HOURLY_DAYS`/`_DAILY_DAYS` einstellbar
  (Vorgabe 30/365/1825 Tage). Grenzen je Agent und Endpunkt: Inventar 6 je Stunde und 24 je Tag,
  aktuelle Messwerte 30 je Sammelstunde, nachgereichte aus eigenem Budget (2.000/h, eigener
  Minutenzähler — 600 Spool-Pakete gehen durch), klare 413/429 mit `Retry-After`, Zähler `agent_rejected_total` und
  gedrosseltes Audit (`rejected-413`/`rejected-429`). Ein aktiver Agent je Gerät: Zuordnen zu
  einem Gerät mit aktivem Agenten fragt „Ersetzen?“ (alter geht in den Papierkorb, Identität vom
  neuen), die Registrierung verknüpft in diesem Fall nicht still, und der Agent-Lebenszyklus zeigt
  „Mehrere Agenten für ein Gerät“. Lasttest-Werkzeug `doku/dev/loadtest-agents.js`.
- **customers** Änderungsprotokoll mit Feld-Diff (alt → neu) für Stammdaten, Ansprechpartner,
  Abrechnung und Zusatzfelder; in der Kundenakte filterbar nach Bereich, Ansprechpartner und Text.
  Nur echte Änderungen erzeugen einen Eintrag. Migration 12 (additiv).
- **customers** Ansprechpartner mit Rollen (Entscheider, Technik, Buchhaltung, Notfall),
  Hauptkontakt je Rolle, bevorzugtem Kanal und Erreichbarkeit; Kontakt-Zusammenführung mit
  Vorschau (Portalzugang = der engere); DSGVO-Auskunft je Person als JSON (inkl. Tickets aus dem
  Service Desk und Portal-Aktivität).
- **customers** Ansprechpartner-Papierkorb: Entfernen legt in den Papierkorb (wiederherstellbar),
  nach der Frist wird anonymisiert statt gelöscht — Verweise in Tickets zeigen „Ehemaliger
  Kontakt“, interne API `GET /api/internal/contacts/:id` löst auf (auch über Zusammenführungen).
- **customers** Abrechnungsstamm am Kunden: Debitorennummer (eindeutig), DATEV-Debitorenkonto,
  Zahlungsziel, abweichende Rechnungsanschrift/-E-Mail, lexoffice-/sevDesk-Kontakt-Id; interne API
  `GET /api/internal/customers/:id/billing`.
- **customers** Kundenliste mit Spaltensortierung, serverseitigen Seiten, Filter „Zuständig“,
  gespeicherten Filtern je Nutzer und Massenaktionen (Tag, Status, Zuständiger, Papierkorb).
- **customers** CSV-Import/-Export der Ansprechpartner mit Vorschau, Dublettenprüfung und Modus
  „ergänzen“ (nur leere Felder); Kontakt-Dubletten (gleiche E-Mail/Telefonnummer) als Befund im
  Abgleich.
- **tickets** interne Auskunft `GET /api/internal/contacts/:id/auskunft` für den Kundenstamm.
- **settings** Rechte-Katalog: `customers.abrechnung` (Vorlage Buchhaltung), `customers.export`
  (Vorlagen Techniker, Buchhaltung), `customers.auskunft` (nur Admins); alle Standard aus.
- **shared** `.th-sort`, `.select-cell` und `.bulk-bar` zentral in `tokens.css`.
- **Rechte-Katalog für alle Apps mit Datenbestand** (Tiefe-Audit A5 K3/R5/E7, A6, A7): know (lesen,
  schreiben, eigene löschen, Anhänge löschen, exportieren, Freigabelinks), runbooks (ausführen,
  abgeschlossene wieder öffnen, Vorlagen, Zeitpläne/Regeln, Protokoll), emergency (bearbeiten,
  **freigeben** als eigenes Recht, drucken/PDF), status (quittieren, Monitore, Wartung,
  Statusseiten, Alarmregeln), lookup (Watchlist, nach status übernehmen), go (Links,
  Statistiken/Export, Einstellungen), share und pass (anlegen, fremde sehen, löschen, fremde
  verwalten). Kippschalter in Einstellungen → Rollen; Server prüft über eine Regeltabelle je App
  (`<app>/lib/permissions.js`, Baustein `createGuard` in `stack-perms.js`), fail-closed wie
  bisher (503 im gesperrten Zustand), Admins immer. Oberfläche: `shared/perms-ui.js`
  (`data-perm` deaktiviert mit Hinweis, Hinweis bei nicht erreichbarer Rechteverwaltung).
- **settings** Neue Katalog-Schlüssel werden beim Start einmalig in bestehende Rollen einsortiert
  (`catalog_keys`, Protokoll „rolle.katalog-ergaenzt“): Standard-Rolle nach Standard, Vorlagen nach
  ihrem Umfang, eigene Rollen nur lesende Standardrechte (`read: true`) — ohne das verlöre jeder
  Nicht-Admin z. B. das Lesen in know. go: Mailing-Empfänger ansehen braucht `go.statistiken`. Neues enges Geheimnis
  `PERMS_READ_SECRET` (nur settings + pass, öffnet nur `GET /api/internal/permissions`).
- **doku** Betriebsfestigkeit RMM (Tiefen-Audit A8, P0-2/P1-5/P1-7): Schonfrist nach Ausfall,
  Neustart oder Restore — Offline-Zeiten zählen ab dem Wiederanlauf, kein Alarmsturm. Erkennung
  „Agent-Eingang gestört" (Zertifikat, Netz) mit EINER Meldung an die kundenübergreifenden
  Alarmregeln statt Offline-Alarmen je Gerät. Sammelalarm „Standort offline" (Stromausfall beim
  Kunden) statt eines Alarms und Tickets je Server. Check-Typ `clock_skew` („Uhrzeit weicht ab",
  in beiden Grundschutz-Vorlagen), Uhrzeit-Hinweis in der Geräteakte, `serverTime` im Heartbeat.
  Wiederanlauf nach Restore: Liste der seitdem stillen Agenten und der abgewiesenen Credentials,
  „Neu registrieren über MeshCentral" mit Einmal-Token je Kunde (RMM → Agent-Lebenszyklus).
  Runbook `docs/betrieb/wiederanlauf.md`. Migration `041_rmm_resilienz.sql` (additiv).
- **tickets/status/doku/lookup** Alarm → Ticket (Tiefe-Runde, Paket alarm-ticket): zentraler
  Alarm-Eingang `POST /api/internal/alerts` in tickets (eigenes Geheimnis
  `TICKETS_ALERTS_SECRET`, neu in `.env`). Ein offenes Ticket je Alarm (Quelle + externe ID),
  „erneut ausgelöst (n×)“ und „Erholt um …“ als interne Notiz, Auto-Lösen per Einstellung
  (Vorgabe aus), Sturmschutz je Kunde mit Sammelticket, Priorität aus der Schwere (einstellbar),
  Kategorie „Alarm“, Vertrag/SLA wie immer. Anbindung: status je Monitor „Ticket anlegen bei
  Störung“ (nicht im Wartungsfenster, nicht für Folgestörungen), doku Knopf am RMM-Alarm,
  Auto-Regel je Check und Tray-Hilfe als Ticket (Feature Flag), lookup „Ticket bei Befund“ je
  Watchlist-Eintrag (Ablauf, Blacklist). Rückverweis in beide Richtungen: Ticket zeigt Quelle und
  Link zum Alarm, Monitor/Alarm/Eintrag die Ticketnummer. Alarm-Tickets sind im Kundenportal
  verborgen (Schalter), Deep-Links nur auf die eigene Domain, `/api/internal/*` von tickets am Rand
  404, fehlgeschlagene Meldungen aus status und doku werden mit Backoff wiederholt (Outbox).
  Alles standardmäßig aus. Migrationen: tickets 23, status 12, doku `039_alert_tickets.sql`
  (alle additiv).
- **settings/tickets** Abrechnungslauf als Rechnungs**entwurf** nach lexoffice oder sevDesk
  übertragen (P2): Laufakte → „Übertragen …“. Feste Ziel-Hosts, Kontakt über die Kundennummer
  (kein Treffer → Abbruch mit Hinweis, nie stilles Anlegen), doppelte Übertragung über die
  Laufnummer gesperrt, fehlgeschlagene darf wiederholt werden. Ohne API-Schlüssel Demo-Modus
  (simuliert, nichts verlässt den Server). „Verbindung testen“ in den Einstellungen. Storno eines
  übertragenen Laufs löscht einen sevDesk-Entwurf; bei lexoffice kommt der Hinweis, den Beleg dort
  zu stornieren. Mit echten Zugangsdaten noch nicht gegen die Live-APIs geprüft.
- **settings/tickets** Exportvorlagen der Abrechnung zentral in den Einstellungen (neuer Reiter
  „Abrechnung“, nur Admins): DATEV-Buchungsstapel (EXTF 700, CP1252, eine Buchung je Steuersatz,
  Belegfeld 1 = Laufnummer, Debitor = Kundennummer oder Sammeldebitor, Storno als Gegenbuchung),
  frei konfigurierbares CSV (Spalten wählen und sortieren, Trennzeichen, Dezimal, Datum, BOM),
  PDF-Beleg mit Kopf-/Fußtext, lexoffice und sevDesk (API-Schlüssel verschlüsselt über
  `lib/secrets.js`, nie ausgeliefert, beim Artwechsel verworfen). Positionstext mit Platzhaltern
  und datensparsamer Variante. Beispieldatei je Vorlage, jede Änderung im Protokoll. Gemeinsamer
  Baustein `settings/client/billing-formats.js` (byteidentische Kopie in tickets, Drift-Test).
  tickets holt die Vorlagen über `GET /api/internal/billing/templates` (bestehendes
  `SETTINGS_INTERNAL_SECRET`, keine neue Variable), merkt sich die letzte Liste für Ausfälle; die
  beim Festschreiben gewählte Vorlage wird Teil des Snapshots (gleiche Datei bei jedem Export).
- **tickets** Abrechnungsläufe (Tiefe-Audit A3, Paket 1, Migration 22): neue Seite „Abrechnung“
  (Mehr-Menü → Abrechnung) mit Monatsübersicht je Kunde und Laufakte. Ablauf Entwurf →
  Festschreiben (Neuberechnung mit Prüfsumme, 409 bei geänderten Daten, Laufnummer
  `AB-JJJJ-MM-nnnn`, unveränderlicher Snapshot) → Beleg-PDF → Storno nur mit Grund (Positionen wieder
  frei, Lauf bleibt sichtbar). Festgeschriebene Zeiten und Materialien sind gesperrt (409 beim
  Ändern/Löschen, Kunden-/Vertragswechsel und Zusammenführen nehmen sie nicht mit). Nachzügler
  aus schon abgerechneten Monaten landen im nächsten Lauf. Hinweise als Zeichen + Wort („Preis
  offen“, „ohne Vertrag“ blockieren das Festschreiben; „Ticket offen“, „Timer läuft“,
  „Nachzügler“). Festgeschriebene Läufe bleiben als Snapshot erhalten, auch wenn der Kunde
  endgültig gelöscht wird (GoBD); nur Entwürfe und Rohdaten gehen. Neue Rechte
  „Abrechnungsläufe“ und „Abrechnungsläufe stornieren“ (Vorgabe aus). „Gelöst, nicht abgerechnet“
  zählt jetzt wirklich nur nicht abgerechnete Zeit. Demo-Daten: ein festgeschriebener Lauf.
- **tickets** Vertragsmodell für Geld (Tiefe-Audit A3, Paket 3, Migration 20): Beträge in ganzen
  Cent (`hourly_rate_cents`, alter Euro-Wert bleibt als Abbild), Pauschale je Periode,
  Mehrstundensatz, Steuersatz, Artikel und optionaler Kontingent-Übertrag (eine Periode, Vorgabe
  aus). Eine Rechenstelle `lib/pricing.js` für Leistungsnachweis, Rechnungs-CSV (neue Zeilen
  `pauschale`/`mehrstunden`), Monatsbericht und Abrechnungslauf. Beträge nur mit „Preise sehen“.
- **tickets** SLA-Pause bei „Wartet auf Kunde“ als Schalter je Vertrag (Vorgabe aus, Migration 21):
  die Uhr steht, solange das Ticket auf den Kunden wartet; beim Verlassen werden die offenen,
  noch nicht überschrittenen Fristen um die Pausendauer verschoben und gespeichert (Verlauf „SLA-Uhr
  angehalten“/„läuft wieder“). Anzeige „‖ pausiert“, SLA-Wachen und Console-Hinweis „läuft bald
  ab“ überspringen pausierte Tickets; Prioritäts- und Vertragswechsel behalten die Pausenzeit.
- **doku/RMM** Arbeitslisten (Tiefe-Runde, Paket rmm-tiefe, Migration `038_rmm_worklist.sql`):
  **Alarm-Arbeitsliste** `#/rmm/alarme` über alle Kunden (Filter nach Kunde, Schwere, Check-Art,
  Zustand, Alter in der Adresse; Mehrfachauswahl zum Bestätigen mit Notiz, Unterdrücken bis,
  Auflösen; Notiz/Zuständiger, Verlauf, Deep-Link je Alarm); **Wartungsmodus** je Gerät, Standort
  oder Kunde mit Ende (keine Alarme, Eskalation, Behebung oder Benachrichtigung, Audit);
  **Checks per Formular** mit Geltungsbereich Rolle/Gruppe/Standort, Ausnahmen je Gerät,
  Vorlagen „MSP-Grundschutz“ Server/Arbeitsplatz, Bearbeiten und Duplizieren;
  **Leistungsverlauf** (CPU/RAM/C: über 24 h/7/30 Tage, Schwelle, Prognose) in der Geräteakte;
  **Jobs** abbrechen, Fehlgeschlagene erneut, stufenweise Ausrollung mit Testgruppe;
  **Mehrfachauswahl in „Alle Geräte“** (Skript/Befehl, Geräterolle, Tag, Wartung);
  **Patch-Sammelfreigabe**, Schnellregel „Sicherheit/kritisch des Monats“, Drill-down je Update
  mit Fehlercode im Klartext und „jetzt installieren“; **Agent-Lebenszyklus** (veraltet,
  Dubletten, Enrollment-Ablauf, außer Betrieb nehmen mit Papierkorb).
- **shared/customers** Glocke in der App-Shell (neben der Suche, `Alt+Umschalt+N`): Reiter
  **„Heute"** mit allem, was überfällig, heute oder in den nächsten 48 h fällig ist, quer über alle
  Apps und nach Fälligkeit sortiert (SLA, Fristen/Lizenzen/Garantien, RMM- und Monitoring-Alarme,
  Runbook-Durchläufe, Prüfungen), mit Öffnen, Quittieren und Zurückstellen (1 h / morgen 8 Uhr /
  nächste Woche) als Nutzerzustand; Reiter **„Posteingang"** mit persönlichen Meldungen,
  gelesen/ungelesen. Zähler = ungelesen + überfällig + heute fällig. Neue Routen
  `/api/console/today|bell|inbox|inbox/read|attention/state`, intern `POST /api/internal/inbox`
  (nur settings). Migration customers 11 (`inbox_items`, `attention_state`).
- **Vertrag 2.3** für Attention-Einträge: optionale Felder `dueAt`, `kind`, `actions[]`; geliefert
  von tickets, doku, status, runbooks, emergency und know.
- **settings** Kanal „In der App" je Ereignis neben E-Mail (Mein Konto und Vorgaben), Standard an
  für Zuweisungen, Kundenantworten, SLA und Alarme; `/api/internal/notify` füllt den Posteingang.
- **settings/doku** Microsoft-365-/Entra-Import je Kunde (Tiefe-Runde, Paket M365): eine
  mandantenfähige App-Registrierung in **Einstellungen → Microsoft 365** (Client-ID, Zertifikat
  oder Clientschlüssel verschlüsselt über `lib/secrets.js`), je Kunde „Microsoft 365 verbinden“
  per Admin-Consent-Link (Einmal-`state`, Rücksprung `/m365/callback`, Tenant-ID auch von Hand),
  Token je Tenant per Client-Credentials mit Paging und 429-Retry-After. doku holt täglich und per
  „Jetzt abgleichen“ Benutzer, Lizenzen, MFA-Registrierung (ohne Entra ID P1: „unbekannt“) und
  Admin-Rollen (Migration `037_m365.sql`), zeigt sie im Reiter Benutzer mit Filtern (ohne MFA,
  deaktiviert aber lizenziert, Gäste, Admins), unter Lizenzen & Verträge, als Kachel „MFA x/y“
  und Verlängerungen in Abläufen/Fristen-Erinnerungen (Art `m365`). Abweichungen zu Benutzern
  und Lizenzen nur als Vorschläge (neu, verknüpfen, Offboarding prüfen, Lizenz neu/aktualisieren),
  nie still überschrieben. Neues Recht `doku.m365`, Demo-Modus mit Beispieldaten (Schalter oder
  `M365_DEMO=1`, `seed-demo.js --m365`). Neue Umgebungsvariable `M365_SYNC_SECRET` (nur settings
  und doku). Anleitung: [docs/betrieb/m365.md](docs/betrieb/m365.md).
- **doku** Passwort-Einzelabruf: Listen, Detailansichten und Schreibantworten liefern kein
  Passwort mehr, nur „hinterlegt ja/nein". Auge und Kopieren holen den Wert je Datensatz und Feld
  (`POST …/reveal`, Recht „Passwörter sehen", Grenze je Nutzer, `no-store`), jeder Abruf steht mit
  Datensatz, Feld und „aufgedeckt"/„kopiert" im Verlauf. Gilt für Zugänge, Geräte, Benutzer,
  Lizenzen, WLANs und das Domänen-Admin-Passwort (Tiefen-Audit A1).
- **doku** Passwort-Historie: ein geändertes Passwort bleibt als frühere Fassung verschlüsselt
  erhalten (letzte 10, gleiche Schlüsselbindung), einsehbar im Bearbeiten-Dialog unter „Frühere
  Passwörter" per Einzelabruf. Migration `036_secret_history.sql`.
- **doku** Feldprüfung für IP (v4/v6), CIDR, MAC (normalisiert), VLAN-ID (1–4094, eindeutig je
  Kunde) zusätzlich zum Datum; alte ungültige Werte bleiben lesbar und blockieren das Speichern
  nicht.
- **doku** Papierkorb auch für Standort (mit Netzwerkdaten und WLANs samt Passwörtern),
  WLAN, Schrank, Schrankgerät und Verbindung; Wiederherstellen mit derselben Kennung, 409 mit
  Hinweis, wenn zuerst etwas anderes zurückmuss (Tiefen-Audit A1). Migration
  `034_device_key_aliases.sql`: alte Geräteakte-Schlüssel zusammengeführter Geräte leiten weiter.
- **tickets/portal** Sichtbarkeit je Ticket steuerbar: Auswahl „Im Kundenportal“ in der Ticketakte
  (automatisch/freigegeben/verborgen, Migration 19 `tickets.portal_hidden`). **Verborgen schlägt
  Stichtag und Freigabe** in Liste, Detail, Anhang, Antwort, Hinweismail und Portal-Link.
- **tickets** Einstellung „Kundenantwort auf erledigte Tickets“ (Verwaltung → SLA): bis N Tage nach
  dem Schließen öffnet eine Kundenantwort das Ticket wieder, danach entsteht ein verknüpfter
  Folgevorgang (Vorgabe 14 Tage, 0 = immer Folgevorgang).
- **portal** Ticketliste mit „Weitere Vorgänge laden“ (50 je Seite).
- **settings** enger Pfad `POST /api/internal/portal/address-changed-mail` (nur `{to}`,
  `PORTAL_INVITE_SECRET`): Hinweis an die bisherige Adresse eines Portal-Kontakts.
- Integrationstests „Kunde A sieht nichts von Kunde B“ über alle Portal-Routen (tickets und portal).
- **settings** Schlüsselrotation für die gespeicherten Geheimnisse: neues Format `v2:<kid>:…` mit
  Key-ID, frühere Schlüssel in `SETTINGS_ENCRYPTION_KEYS_RETIRED` (nur Lesen), Altwerte `v1:`
  bleiben lesbar. Beim Start Selbsttest mit klarer Log-Meldung und, nach einer Rotation,
  automatische Umschlüsselung (idempotent, in einer Transaktion, vorher Kopie der Datenbank mit
  Zeitstempel, die letzten drei bleiben). Reine v1-Altwerte werden nicht von selbst gehoben, damit
  ein Rückschritt auf den alten Code möglich bleibt. Dazu „Jetzt umschlüsseln“ und
  Zustandsanzeige unter E-Mail → „Verschlüsselung der Geheimnisse“. Passt kein gespeicherter Wert
  zum Schlüssel, ist das Speichern neuer Geheimnisse gesperrt, außer der Admin bestätigt das
  Verwerfen ausdrücklich. Gemeinsame Schnittstelle `settings/lib/secrets.js` (`seal`/`open`,
  `registerStore`) für kommende Geheimnisse (M365, Buchhaltung). Anleitung:
  `docs/betrieb/schluesselrotation.md`.
- **settings** Übersprungene („giftige“) Eingangsmails erscheinen unter E-Mail als Liste mit
  Versuchen und letztem Fehler, „Erneut versuchen“ gibt ihnen drei neue Versuche. Vorher standen
  sie nur als Protokollzeile da.
- **runbooks** Zeitplan-Durchläufe mit Frist (Termin + „Frist je Durchlauf“, Vorgabe 7 Tage) — sie
  werden überfällig und lösen „Wartung fällig“ aus; Gruppen als Zuständige (`assignee_group`,
  „Meine Durchläufe“ zeigt Durchläufe meiner Gruppen); Stapelschutz „Nicht starten, solange der
  vorige offen ist“ (Vorgabe an, Übersprung protokolliert und als Hinweis gemeldet).
- **runbooks** Revisionssicherer Nachweis: unveränderliches Ereignisprotokoll mit alten/neuen Werten
  (Verlauf im Durchlauf, Protokoll im Reiter Automatisierung), Zurücksetzen erledigter Schritte nur
  mit Begründung, festgeschriebener Abschlussstand (SHA-256), „nach Abschluss geändert“, Druck mit
  Nachweis-Links, Quelle, Ticket, Gerät und Änderungen nach Abschluss.
- **emergency** Freigabe mit festgeschriebenem Versionsstand (Version, Freigeber beim Kunden, JSON +
  SHA-256, frühere Fassungen als PDF), Status „geändert seit Freigabe“ in Liste, Kopf, Druck und PDF.
- **emergency** Erinnerungen: „Gültig bis“ abgelaufen (kritisch) / in ≤ 30 Tagen (Warnung) in der
  Console, monatliche Sammelmail `emergency.review_due` (Vorgabe aus); Änderungsprotokoll mit alten
  und neuen Werten.
- **know** Kundenbezug über die zentrale Kunden-ID: Filter, Assistent, Console-Suche und Cockpit
  bleiben nach Umbenennen/Zusammenführen korrekt; nachträgliche Verknüpfung per eindeutigem
  Namensabgleich, Unklares unter Mehr → „Kundenzuordnung prüfen“. Protokoll `entry_events`.
- **know** Handbuch unter `know.<domain>/handbuch`: Anleitung für Mitarbeiter, Administratoren und
  Kunden, getrennt von den Wissenseinträgen (eigene Seite, eigene Suche, nicht im KI-Assistenten).
  25 Kapitel in fünf Teilen (Einstieg, Abläufe im Alltag, Apps, Verwaltung, Für Kunden) als
  Markdown in `know/handbuch/*.md`, mit dem Image ausgeliefert und beim Start gerendert
  (`know/lib/handbook.js`, `marked`). `{{MARKE}}`, `app:`- und `kapitel:`-Links statt fester Namen
  und Adressen; `know/test/handbook.test.js` prüft Links, Anker, Whitelabel und du/Sie je
  Zielgruppe. Kundenkapitel siezen und lassen sich drucken. Jedes Kontomenü bekommt den Eintrag
  „Handbuch“ (`shared/account-menu.js`, `stack.links.help` in `shared/links.js`).

UX-Tiefe-Runde 2026-09-26, Paket `ux-tiefe`:
- **doku** Reiter „Benutzer“: ohne verbundenen Microsoft-365-Tenant ein dezenter Hinweis
  „Microsoft 365 verbinden — in den Einstellungen“ (Link auf settings), nur für Nutzer mit dem
  Recht `doku.m365`. „Lizenzen & Verträge“ bleibt ohne Tenant weiterhin leer.
- **status** Wartungsfenster-Formular: Zeitzone bei jedem wöchentlichen Fenster sichtbar
  („Europe/Berlin“ bzw. „UTC“ für Altbestand); Altbestand ohne gesetzte Zeitzone bekommt den
  Knopf „Auf Ortszeit umstellen“ (`POST /api/maintenance/:id/localize`, Wochentag/Uhrzeit/Dauer
  bleiben unverändert, nur die Interpretation wechselt von UTC auf Europe/Berlin).

Re-Audit R4, Paket `shell-ux`:
- **pass** Einmal-Geheimnis-Link: Pflichtfeld „Bezeichnung“ (≤120 Zeichen) beim Erzeugen, damit
  „Meine Links“ mehr als eine Liste von IDs ist; Statuswort **aktiv/abgerufen/abgelaufen/
  widerrufen/zerstört** je Zeile (nie nur Farbe) mit Filter in „Meine Links“. Eigentümer
  zusätzlich über die stabile Authentik-UID erkannt, nicht mehr nur über die E-Mail-Adresse.
- **scripts/test/ui-conventions.test.js**: zwei neue Prüfungen — kein `<h1>` mehr als erstes
  Element einer `.card` (vorher prüfte die CI nur „irgendwo view-header in der App“, nicht je
  Ansicht) und zentrale Bausteine (`.badge`/`.icon-btn`/`.data-table`/`.chip`/`.view-header`/
  `.empty-state`) dürfen in App-CSS nicht als blanke Basisregel neu gesetzt werden (Allowlist für
  begründete Druck-/Handy-Ausnahmen).

### Geändert
- **doku: CSS-Entschlackung** (Runde „CSS-Entschlackung", Paket c1-doku): `doku/public/styles.css`
  1918 → 1874 Zeilen. Tote Regeln entfernt, die seit der Umstellung auf `.badge` (tokens.css)
  nicht mehr referenziert werden (`.health-strip`/`.health-cell`/`.health-label`/`.health-value`/
  `.health-chips`/`.health-chip`), dazu `.header-search(-input)`, `.agent-card-row`,
  `.akte-bereiche`/`.bereich-zahl` und der tote Selektorteil `.netplan-node-type`.
- **tickets/status/runbooks/go/customers/settings: Vereinheitlichung** (Design-Runde „Einheitlich",
  Paket e1-listen): `style=""` in tickets/status/runbooks/go durch Hilfsklassen aus
  `shared/tokens.css` ersetzt (neue `.mr-1`, `.mw-160`…`.mw-420`/`.mw-9rem`/`.mw-10rem`, `.pre-box`,
  `.w-35`/`.w-55` in Block 10b), go-Löschknöpfe nutzen jetzt `.btn-danger` statt eigener Farbe;
  `go/public/views-mailings.js` und `tickets` (Ticketliste, Planungsraster) bekommen
  `class="data-table"` bzw. eine begründete Ausnahme, `go/public/styles.css` verliert die
  Nachbau-Regeln von `.hits-table` (Aussehen kommt jetzt aus `.data-table`). Ticketliste: zwischen
  641 und 1480 px blenden Zuständig/SLA-Rest/Aktualisiert aus (`.col-mid`), damit sie ohne
  waagerechtes Scrollen passt (Handy-Karten unter 640 px unverändert).
- **doku, emergency: Design vereinheitlicht** (Runde „Einheitlich", Paket e1-doku, keine
  Funktionsänderung): `style=""` mit Farb-/Größen-/Abstandsangaben in doku/app.js, offboarding-ui.js,
  rmm-access/-automation/-checks/-incident/-monthly-report/-worklist-ui.js, index.html und
  emergency/app.js durch Hilfsklassen aus `shared/tokens.css` §9/§10a oder App-Klassen ersetzt (nur
  Balken-/Legendenfarben und -breiten aus Geräte-/Rackdaten sowie die Baumtiefe der Dokumente bleiben
  echte Laufzeitwerte); Hex-/rgb()-Farben in doku/styles.css auf Tokens umgestellt, wo kein Druck-
  oder Konsolen-Sonderfall vorliegt.
- **Werkzeuge (convert/lookup/pass/share/speak/know): Reiter aus der Karte** (Design-Runde „Einheitlich“, Paket e1-werkzeuge): Werkzeug- und Betriebsart-Reiter (convert je Werkzeugseite,
  lookup Diagnoseart, pass Generator-Art, share Art der Freigabe/Freigaben-Filter, speak
  Bereich) stehen jetzt wie überall sonst über der Karte, nicht mehr darin — auch die
  lookup-Ausnahme aus Runde 3 ist damit aufgehoben (`TABS_IN_CARD_ALLOWLIST` in
  `scripts/test/ui-conventions.test.js` ist jetzt leer). Playbook (Abschnitt 7e) und Katalog
  (`/shared/design.html#werkzeug-muster`) stellen klar, dass die Regel auch für Werkzeuge gilt.
  Dazu style-Attribute abgebaut (Hilfsklassen `mt-1…6`/`mb-0…5`/`.w-full` neu, `.cluster`/`.mono`/
  `.btn-danger` statt eigener Inline-Stile), pass' zwei QR-Weiß-Stellen auf `--qr-bg` (neu,
  `shared/tokens.css` §10c) statt Hex-Wert, lookups Batch-Tabellen und pass' Crack-Zeiten-Tabelle
  bekommen `data-table`, know/public/styles.css von einer doppelten Werkzeugleiste befreit
  (`.filter-bar` statt eigener Kopie).
- **Nachbesserung Runde „Einheitlich" (Paket e1-fix)**: das Ersetzungsskript der drei e1-Pakete hatte
  beim `style=""`→Klassen-Umbau stellenweise alle Attribute zwischen `class="…"` und `style="…"`
  mitgelöscht — ein Skript-gestützter Abgleich jeder geänderten Zeile gegen `origin/main` deckt
  genau die bekannten Fälle auf (sonst keine): tickets' Verwaltung (`id="cat-form"`/`"tag-form"`/
  `"team-form"`, brach mit TypeError), Kalender-Reiter (`role`/`aria-label`), runbooks' `#tf-error`
  (`aria-live`) — alle wiederhergestellt. Dazu: `.pre-box` jetzt echte Komponente ohne `!important`
  (Bauregel 20), tickets blendet Spalten in „Spalten und Dichte" nicht mehr aus, wenn die Auswahl
  einmal gespeichert wurde, lookups Reiterzeile wird unter 640px zur wischbaren Zeile je Fachgruppe
  (Eingabefeld bei 375×812 wieder ohne Scrollen sichtbar), share stellt Überschrift/Reiter/Suche der
  Freigabenliste als eine Einheit über der Karte zusammen, `shared/design.html` verlor sein
  Range-Regler-Beispiel beim Einfügen des neuen Reiter-Abschnitts (wiederhergestellt).
- **Deep-Links, Leerzustände, Speicher-Rückmeldung** (Design-Runde 4, Paket d4-rest): lookup öffnet
  mit `?host=<Eingabe>` (streng geprüft — nur Hostname/Domain/IPv4, sonst ignoriert, kein
  Auto-Start) vorbelegt und startet den Gesamt-Check; die Befehlspalette bietet dazu passend
  „Domain prüfen: <Eingabe>“ an, sobald der Suchtext wie ein Host aussieht (`hostLikeQuery`,
  shared/app-shell.js). tickets bekommt `#/zeit` (mit `?ticket=` direkt zur Akte und zum Knopf
  „Tätigkeit erfassen“, ohne Ticket zur Ticketliste) und die Palettenaktion „Zeit erfassen“ — kein
  `data-shortcut="new"` daran, das bleibt echten Anlegen-Knöpfen vorbehalten. Leerzustände von
  Listen mit Anlegen-Recht zeigen jetzt überall denselben Primärknopf statt nur eines Verweises auf
  den Kopf (doku Schränke/Assets/Dokumente, status Monitore/Heartbeats/Kunden-Statusseiten,
  settings Exportvorlagen); Filter-Leerzustände (doku Assets/Dokumente, lookup-Verlauf, customers)
  bekommen „Filter zurücksetzen“. Speicher-Rückmeldung vereinheitlicht auf
  `stackDialog.notice("✓ …")`: tickets' eigener `flash()`-Callout und settings' eigener
  Toast-Nachbau delegieren jetzt an `shared/dialog.js` (keine Aufrufstelle musste sich ändern);
  go und speak zeigten bisher nur unauffälligen Fließtext „Gespeichert.“ ohne Symbol. FAB-Überdeckung
  in tickets (Audit-Befund „⚡ überdeckt ✓ erfüllt“) live geprüft (Playwright, 375px, echter
  Viewport-Screenshot bis ans Listenende) — reproduziert nicht: `shared/tokens.css` reserviert
  unter 640px bereits zentral Platz für den Assistenten (`:root main { padding-bottom: … }`); der
  Befund war ein Full-Page-Screenshot-Artefakt (fixierte Elemente werden im Composite an ihrer
  Viewport-Position eingefroren). `scripts/ci.sh` lief `scripts/test/app-shell-palette.test.js`
  bisher gar nicht mit — nachgetragen, zusammen mit dem neuen `scripts/test/lookup-host-param.test.js`.
- **Befehlspalette, Kürzel, Drift-Zähler** (Design-Runde 3, Paket d3-palette): Strg+K zeigt ohne
  Eingabe „Zuletzt geöffnet“ (Kunden), ein zentrales Aktionsregister (Ticket/Kunde/Monitor anlegen,
  Runbook starten, Domain prüfen, Passwort erzeugen, Kurzlink, Datei freigeben, Etikett drucken,
  Notfallkarte) und Module mit Kategorie statt Kurzname; doppelte Kundentreffer und doppelte
  Kundennamen in Ticketzeilen entfallen. Neue Kürzel `/` (Listensuche), `n` (Anlegen-Knopf), `?`
  (Übersicht, auch im Kontomenü); `?neu=1` öffnet das Anlegen-Formular. `ui-conventions.test.js`
  zählt Hex-Farben in App-CSS, `style=""` mit Größe/Farbe, `<table>` ohne `data-table` und Reiter in
  Karten je Datei (darf nur sinken). doku (561 → 86) und emergency (112 → 10) `style=`-Angaben auf
  die neuen Hilfsklassen in `tokens.css` Abschnitt 9 umgestellt. Service Desk versteht
  `#/tickets?sla=gefaehrdet|gerissen|bald` und `view=<Ansicht>`; das Dashboard verlinkt „SLA
  gefährdet“ dorthin. sites-admin: Handy-Karten über die zentralen `data-card`-Rollen.
- **Dashboard „Dein Arbeitsplatz“ (Design-Runde 3, Paket d3-dashboard)**: normale App-Shell statt
  eigener 72-px-Kopfleiste und Seitenleiste (`main.page-wide`, Kopfleisten-Stufen wie überall).
  Oben Kennzahlen (`.kpi-grid`: Meine Tickets, SLA gefährdet, Offene Alarme, Runbooks fällig,
  Geräte offline — je ein Link `#probleme=<art>` auf die gefilterte Problemliste), darunter
  zweispaltig ab 1280 px „Meine Tickets“ und „Offene Probleme“ (je 5, zentrale `.attention-row`).
  Quelle bleibt der eine Fan-out `/api/console/attention?includeMine=1`; jeder Block lädt und
  scheitert für sich. App-Katalog kompakt (Icon, Name, Beschreibung, ~80 px, 4 Spalten; Handy 2),
  ohne technische Kurznamen, Favoriten als eigene Gruppe oben, Bereiche als `.segmented`. Der
  Problem-Dialog hat einen Filter „Art“ und „In der App öffnen“ (Service Desk nach Zuständigem,
  Runbooks überfällig). Entfallen: „Zuletzt verwendet“ (Apps nach Nutzung) und die Fußzeile.
- **Arbeitslisten zentral (Design-Runde 2, Paket d2-listen)**: neue Bausteine in shared/tokens.css —
  Kennzahlen `.kpi-grid/.kpi` (Zahl oben, Wort darunter, Ton als Kante + Zeichen ✕/!, als Link ein
  Filter), Listen-Werkzeugleiste `.list-toolbar` (Filter · Suche · Aktionen in einer Zeile, auf dem
  Handy Suche zuerst), Segmente `.segmented/.seg-btn` (aus tickets übernommen), Tabellendichte für
  alle Apps über den Schalter „Kompakte Tabellen" im Kontomenü (`html[data-density="compact"]`,
  Cookie `stack_density`, Zeilen ~36–40 px), Handy-Karten mit Rollen (`data-card="title|status|
  meta|hide"`, ≤ 100 px je Eintrag). Katalog `/shared/design.html#arbeitslisten`, Playbook 7d; die
  CI meldet app-eigene `.kpi*`/`.list-toolbar*`/`.segmented`-Regeln.
- **tickets**: Ticketliste mit EINER Werkzeugleiste statt vier Filterreihen — Select „Ansicht"
  (gespeicherte Ansichten + Zuständigkeit, „Nicht zugewiesen" nur noch einmal), Status-Segmente,
  Suche; Kunde und Sortierung unter „Weitere Filter", Ansicht speichern/umbenennen/löschen über „⋯".
  Die Knöpfe „+"/Uhr je Zeile sind weg (Tätigkeit erfassen / Zeit messen stehen im Zeilenmenü),
  „Aktualisiert" nur als Datum, Titelspalte nimmt den Rest: bei 1280 px kein waagerechtes Scrollen
  mehr. Handy-Karten mit Titel, Status und einer Metazeile. Ticketakte: Status/Priorität nicht mehr
  doppelt als Etikett unter dem Titel; „Im Kundenportal" als eigene Karte. Kennzahlen (Übersicht,
  Berichte, Monatsbericht) auf die zentralen Kacheln umgestellt.
- **customers**: Kundenliste mit `.list-toolbar`, Seitenleiste nur bei mehr als einer Seite, Spalten
  ohne jeden Wert auf der Seite ausgeblendet, Handy-Karten; Kennzahlen der Kundenakte auf `.kpi`.
- **runbooks**: Kennzahlen der Übersicht auf `.kpi` („Überfällig" nur bei > 0 als Warnung).

- **doku, emergency, know: Arbeitslisten statt Kacheln** (Design-Runde 2, Paket d2-doku): die
  doku-Kundenliste ist eine sortierbare Tabelle (Standard „Dringlichkeit": Alarme und nicht
  erreichbare Agenten zuerst) mit Suche in der gemeinsamen `.list-toolbar` und Handy-Karten
  (`data-card`); `/api/customer-risks` liefert zusätzlich `agentsTotal`. RMM-Übersicht: je Alarm
  eine Primäraktion plus „⋯"-Menü, offene Alarme ankreuzen und „Ausgewählte bestätigen"
  (bestehende Route `/api/rmm/alerts/bulk`); alle doku-Kennzahlen nutzen `.kpi-grid/.kpi` aus
  tokens.css (eigene `.kpi-row/.kpi-tile` gelöscht). Kundendetail ohne Leerraum unter den
  Reitern, Stammdaten als Karte. Notfallhandbuch-Liste als Tabelle, H1 auf der Höhe der anderen
  Apps. know-Suchergebnisse als kompakte Zeilen, 25 je Schritt mit „Mehr laden".
- **Kopfleiste und Seitenbreiten einheitlich** (Design-Runde 2026-09-28, Paket d1-shell): die
  Kopfleiste ist ab 1280 px in jeder App einzeilig und 64 px hoch (vorher mit Kundenchip 93 px,
  ohne 64 px — der Inhalt sprang beim App-Wechsel), unter 1280 px in jeder App zweizeilig. Dafür
  stehen die Bereiche oberhalb 640 px als Wort ohne Zeichen, die Suche unter 1600 px nur als
  Zeichen (Name und Strg+K im Tooltip), der Kundenchip ist dort höchstens 9rem breit. Zwei
  Seitenbreiten über eine Klasse am `<main>`: `page-narrow` 720 px (pass, share, convert, lookup,
  speak, labels, profile; vorher 560/640) und `page-wide` 1280 px (alle übrigen), dazu die
  Ausnahme `page-full` 1760 px für tickets; keine app-eigenen `--page-max`-/`max-width`-Regeln
  mehr. tickets: alle Reiter gleich breit (vorher Liste/Board/Planung/Akte 1760 px, Übersicht und
  übrige Seiten 1280 px — H1 und „Ticket anlegen" sprangen beim Reiterwechsel).
  Neuer Aktionen-Slot `.view-header-actions` im Seitenkopf; Playbook und Katalog um Regeln für
  Anlegen-Knopf, Reiter-Ort, Layoutbreiten und ein verbindliches Glossar ergänzt.
- **Tabellenköpfe**: Beschriftungen sortierbarer und nicht sortierbarer Spalten stehen auf einer
  Höhe (vorher sortierbare rund 4 px tiefer, z. B. Kundenliste).
- **Design-Runde, Paket d1-apps**: `shared/format.js` (neu, de-DE/Europe-Berlin, `date`/`dateTime`/
  `dateTimeSeconds`/`number`/`percent`/`relative`) ersetzt app-eigene Datums-/Prozentformatierer in
  tickets, customers, status, runbooks, settings und doku-RMM -- behebt u. a. das zweistellige Jahr
  in tickets ("26.09.26, 20:37") und das englische Dezimalkomma in status ("100.0 %"). status: der
  `stack:customer`-Listener sprang beim Laden ohne Kundenwahl immer auf „Monitore", `#/overview`
  liess sich nie öffnen (Bug behoben, nur bei echtem Kundenwechsel umschalten). Primäraktion
  „<Objekt> anlegen" jetzt einheitlich rechts im `.view-header-actions`-Slot mit SVG-Plus (Vorbild
  tickets/customers/emergency): status (Monitor/Heartbeat/Alarmregel, je nach Reiter), runbooks
  (Durchlauf/Vorlage), settings (Benutzer), doku (SVG-Plus im bestehenden Reiterkopf ergänzt).
  Begriffe nach Glossar: „Nutzer" → „Benutzer" (settings, doku-Offboarding), „Alerts" → „Alarme"
  (doku-RMM), „✓ aktiv" → „✓ Aktiv" (tickets, settings, doku, sites-admin), doku-Start-H1 „Kunden"
  → „Dokumentation" mit Einleitung, emergency-Anlegen-Knopf „Kunde anlegen" → „Notfallhandbuch
  anlegen", sites-admin „Uebernehmen" → „Übernehmen", `<title>` von tickets/customers jetzt mit
  Markenname (`window.stack.name`, nicht hart codiert) wie know/handbuch.js es vormacht.
- **customers: eigenes Geheimnis je aufrufendem Dienst + Allowlist je Route** (Härtung, haert-secrets):
  `/api/internal/*` prüft `CUSTOMERS_SECRET_<APP>` (zwölf neue `.env`-Schlüssel, Nachrüsten mit
  `scripts/secrets/add-customers-secrets.sh`) statt des von allen geteilten
  `CUSTOMERS_INTERNAL_SECRET`; jeder Dienst erreicht nur noch die Endpunkte, die er braucht
  (`customers/lib/caller-auth.js`, Tabelle in `docs/module/customers.md`). Die Aufrufer stempeln
  über `lib/customers-caller.js` um. Übergang ohne Ausfall: ohne eigenes Geheimnis gilt für den
  Dienst weiter das gemeinsame (Warnung im Log). Falsches/fehlendes Geheimnis antwortet jetzt
  **401** statt 403, 403 heißt „Dienst nicht in der Allowlist“. Die Oberfläche von customers hat
  ein eigenes Geheimnis `CUSTOMERS_UI_SECRET` (nur Caddy + customers), statt des gemeinsamen.
- **settings: SSRF-Schutz des Mail-Konnektors** (Härtung, haert-secrets): zusätzlich zur
  vorhandenen Auflösung werden IPv4-gemappte IPv6-Adressen in jeder Schreibweise und alle
  Adressen in den eigenen Docker-Netzen (inkl. Gateway) abgelehnt, und SMTP/IMAP verbinden mit
  der geprüften IP (Pinning gegen DNS-Rebinding, Zertifikat weiter gegen den Namen). Nicht
  auflösbare Namen, die eigene öffentliche Adresse und das docker0-Gateway werden abgelehnt.
- **doku → emergency: Vorfall abschließen prüft offene Meldefristen** (E11): sind Fristen offen,
  zeigt der Abschluss sie an; weiter nur nach Einschätzung oder mit „Abschließen, Fristen laufen
  weiter“ (Zeitleiste + Audit). emergency erfährt den Abschluss (Migration 9 additiv:
  `incidents.closed_at/closed_by/duties_continue`); abgeschlossene Vorfälle verschwinden aus „Heute“,
  außer die Fristen laufen ausdrücklich weiter.
- **go: „Treffer ganz löschen“ bewahrt Conversions** (G-9): Treffer mit Conversion werden nicht mehr
  gelöscht, sondern anonymisiert (Rohdaten leer, ohne Besucher-, Empfänger- und Token-Bezug) —
  Berichte zählen alte Conversions weiter.
- **runbooks: Durchlaufliste filtert nach Quelle** (R11), auch „Notfallübung (Notfallhandbuch)“.

- **lookup: Verlauf in SQLite** (L-2): `/data/lookup.db` statt `history.json` (einmalige
  Übernahme mit Merker in der Datenbank, `history.json` bleibt unverändert als Sicherung und für
  einen Rückfall aufs alte Image), Filter nach Host/Art/Kunde/Nutzer, Seiten,
  180 Tage Aufbewahrung statt der festen 500 Einträge.
- **lookup: nach status übernommene Watchlist-Einträge** prüft lookup nicht mehr selbst (keine
  Doppelüberwachung); „Ticket bei Befund“ wird zu „Ticket anlegen“ am Monitor.
- **doku: Gesundheits-Tor in Wartung** (S1-Audit B6): Im Wartungsfenster zählt statt des stummen
  Alarms der Check-Zustand (Fehler/kritisch über der Schwelle); ohne Messung seit der Installation
  gibt es kein Urteil, das Gerät steht nicht mehr als „gesund“ im Nenner („in Wartung ohne Messung“).
- **tickets: Meldungen auch mit eigenem SMTP im zentralen Posteingang** (S2-Audit Bug 7): mit
  `TICKETS_SMTP_HOST` gehen Ereignisse mit `channels: ["inapp"]` an settings (Mail weiter selbst);
  Start-Warnung ohne `SETTINGS_INTERNAL_SECRET`, CI-Test `scripts/test/inbox-env.test.js`.
- **Handy: lange Knöpfe in Leisten brechen um** (tokens.css 7c): `.toolbar/.cluster/.actions > .btn`
  unter 640px mit Zeilenumbruch — doku „Windows Update“ scrollte bei 320/390 px waagerecht.
- **Kundenportal-Doku: Go-Live-Gate** ZAP live (0 FAIL/4 WARN/63 PASS, 10015 begründet) und
  Playwright-Abnahme abgehakt; offen: überwachtes `security@<DOMAIN>` bzw. `SECURITY_CONTACT`,
  echter Magic-Link-Test mit eigenem Testkontakt.
- **runbooks: Durchlaufliste und Übersicht in SQL** (R6): Filter, Sortierung (Status, Fälligkeit,
  neueste, zuletzt abgeschlossen, Kunde, Titel) und Seiten („Mehr laden“) in der Datenbank statt
  alle Durchläufe samt Schritten in den Speicher zu laden; `GET /api/runs` liefert zusätzlich
  `total`/`hasMore`, die Übersicht zeigt höchstens 50 Zeilen je Liste. Neue Indizes
  `runs(status, due_at)`, `runs(customer_id)`, `runs(template_id)`.
- **Umwandeln** (Re-Audit R4/S4): die hochgeladene Datei bleibt nach dem Download bis zu 30 Minuten
  gewählt — zweites Format oder erneuter Download ohne neues Hochladen.
- **CI** (Re-Audit S4, D10): die H1-in-Karte-Prüfung erkennt auch `<section|article class="card">`
  und ein H1 an beliebiger Stelle in der Karte; die öffentliche Ticket-Statusseite hat ihren Titel
  jetzt in einem Seitenkopf.
- **Fernsteuerung an Notaus, Agent-Status und Richtlinie gekoppelt** (Re-Audit R1, Paket S5, N12):
  keine Sitzung auf Agenten außer Betrieb oder in Wartestellung; Quarantäne und Notaus „alles“ nur
  noch Bildschirm und nur mit `rmm.incident` (ebenso jedes Gerät mit offenem Vorfall); Konsole nur
  mit `rmm.terminal.powershell`, `scriptsEnabled` + `terminalEnabled` und ohne Notaus „Skripte“,
  Dateien nur mit `rmm.files.write` und `filesAccess = full`. Notaus, Quarantäne und Sperren
  entziehen laufende Rechte (Bildschirm wird bei „alles“ getrennt). Gesperrte Modi grau mit Grund.
- **Vorfall-Befehle auch an Agenten in Quarantäne** (Re-Audit R1, N13): Isolieren und Beweise gehen,
  ohne die Quarantäne aufzuheben; nie an Agenten, die auf Freigabe warten.
- **Sonderalarme** (Vorfall, Gesundheits-Tor, Standort offline) lassen sich in der Arbeitsliste nicht
  mehr von Hand auflösen; die Zeile zeigt die Folgeaktion (Re-Audit R1, N10). Von Hand aufgelöste
  Alarme und der Vorfall-Abschluss melden sich mit Notiz im Ticket (N9).
- **Portal-Freigaben mit festgeschriebener Fassung und eigenem Recht** (Re-Audit R3, Paket
  kre-nachzug): **know** zeigt im Kundenportal nur noch die beim Freigeben festgeschriebene Fassung
  einer Anleitung; Bearbeiten und Versionen wiederherstellen ändern sie nicht, „Änderungen seit der
  Freigabe“ mit „Neu freigeben“. Freigeben (auch Anhänge, Handbuch-Kundenkapitel) und
  portal-sichtbare Einträge löschen brauchen das neue Recht `know.portal` (K-R1). **runbooks**:
  Wartungsnachweise freigeben mit neuem Recht `runbooks.portal`; das Portal zeigt die Kopie des
  festgeschriebenen Abschlussstands (PDF mit SHA-256); Zurücksetzen/Wiederöffnen nimmt die Freigabe
  zurück, nach erneutem Abschluss erst nach neuer Freigabe sichtbar (R-R1, Migration 9). Beide
  Rechte stehen im Katalog (Standard an, Vorlage Azubi ohne); eigene Rollen bekommen sie nicht
  automatisch.
- **go: Aufbewahrung standardmäßig 90 Tage** für neue Installationen und vollständiger: Seitenverlauf,
  Adress-Parameter, Mailing-Empfänger (pseudonymisiert), Besucher ohne Treffer; optional Treffer
  ganz löschen; Hinweis in den Einstellungen, wenn der Bestand noch „unbegrenzt“ ist (G-R1).
- **status: Wartung vererbt sich** über „hängt ab von“; „Ticket anlegen“ an einem gestörten Monitor
  meldet sofort (S-R1).
- **lookup: Blacklist-Befund im Stundenlauf** statt erst im Wochen-Digest, Digest-Erstlauf nach
  10 min (L-R1).
- **Buchhaltungsweg mit eigenem Geheimnis** (Re-Audit R2, R-S1): settings' `POST
  /api/internal/billing/push|cancel` nimmt nur noch `BILLING_PUSH_SECRET` (nur tickets und
  settings), nicht mehr `SETTINGS_INTERNAL_SECRET`; ohne das Geheimnis ist „Übertragen“ aus.
  Beleg-Plausibilität: Nettosumme = Summe der Positionen. Kontaktsuche erst über die
  Debitorennummer, dann über die Kundennummer.
- **Rechte fail-closed auch ohne Geheimnis** (R-S2): in Produktion (`STACK_ENV=production`,
  setzt docker-compose.yml für jede App) gelten ohne `SETTINGS_INTERNAL_SECRET`/
  `SETTINGS_PERMS_SECRET` keine Standardrechte mehr, sondern „gesperrt“ mit Start-Log. CI prüft,
  dass jede App mit stack-perms das Geheimnis in Compose hat.
- **Export eines Abrechnungslaufs** verlangt zusätzlich „Exportieren“ (R-T2); die Laufakte warnt
  vor einem zweiten CSV-/DATEV-Export und vor einem Lauf ohne Abrechnungsstamm.
- **Debitorennummer und DATEV-Debitorenkonto** sind über Debitorenkonto, Debitoren- und
  Kundennummer aller Kunden eindeutig; Nummern endgültig gelöschter Kunden bleiben 10 Jahre gesperrt.
- **Fernsteuerung: eigener MeshCentral-Benutzer je Techniker** (rmm-p1-offboarding, Rest von A1):
  Sitzungen laufen nicht mehr als Dienstkonto `user//emha` (Site-Admin), sondern als
  `user//t-<Authentik-UID-Präfix>` ohne Admin-Rechte, von doku über den Steuerkanal angelegt, mit
  Rechten nur auf das eine Gerät und den Modus, 2 h gültig (`REMOTE_GRANT_MINUTES`). Aufräumlauf alle
  5 Minuten: Abgelaufenes zurücknehmen, Konten deaktivierter Authentik-Nutzer und 30 Tage unbenutzte
  löschen. Scheitert MeshCentral, gibt es keine Sitzung statt eines Rückfalls aufs Dienstkonto.
  Der Passwort-Einzelabruf schreibt Tabelle und Datensatz ins Audit (`record_table/record_id`).
- **doku** Server- und Arbeitsplatz-Vorlage prüfen den Plattenplatz aller Laufwerke (Prozent und GB)
  statt nur C:; bestehende Anwendungen der Vorlage bleiben unverändert.
- **doku** Update-Installationen hängen am neuen Notschalter `patch_rollout` (Standard an); ab Ring 1
  wird erst installiert, wenn der Ring darunter das Update seit 24 Stunden hat (Richtlinie
  „Gesundheits-Tor“, 0 = aus).
- **doku/RMM** Registrierung: Grenze je Token 600 statt 120 und je Quelle 300 statt 120 pro Minute
  (Rollouts hinter einem NAT); Updates mit Neustart zählen in der Neustart-Bremse und brauchen in
  Masse dieselbe Bestätigung; Jobs mit Neustart-Schritt lassen Server/DC aus; der Notaus beendet
  Terminal-Sitzungen und Dateiübertragungen, Aufheben nur mit dem neuen Recht „Notaus lösen“
  (`rmm.notaus.loesen`); ein neuer Agent wird nicht mehr über die Seriennummer allein einem
  Gerät zugeordnet (nur MachineGuid, SMBIOS-UUID, AD-Konto). Neustart-Bremse zählt auch Neustarts
  der letzten 30 Minuten und hat eine globale Grenze (100).
- **know/runbooks/emergency** bekommen `PORTAL_API_SECRET` und `PORTAL_CONTEXT_SECRET` (bestehende
  Geheimnisse, keine neuen); runbooks bringt pdfkit mit. Migrationen: tickets 24, customers 13,
  emergency 6, runbooks 8, know `schema.sql` (additiv).
- **doku/RMM** Messwert-Intervall mindestens 300 s (ältere kleinere Werte werden angehoben);
  Postgres-Pool 20 Verbindungen mit 10 s Wartegrenze (`PGPOOL_MAX`, `PGPOOL_CONNECT_TIMEOUT_MS`).
  Ein neues Agent-Inventar ersetzt die offenen älteren desselben Agenten (`superseded`, nach
  7 Tagen gelöscht, unbearbeitete nach 90 Tagen). Audit: Prüfskript-Ergebnisse und automatische
  lesende Befehle nur bei Statuswechsel, Inventar-Eingang nur mit Vorschlägen.
- **tickets/settings** Abrechnungslauf nimmt beim Festschreiben den Abrechnungsstamm des Kunden in
  den Beleg: DATEV-Debitor = DATEV-Konto bzw. Debitorennummer (unpassend → Fehler statt
  Ausweichen), sonst Kundennummer → Sammeldebitor; customers nicht erreichbar → 503 statt
  Festschreiben ohne Stamm;
  lexoffice/sevDesk nehmen die hinterlegte Kontakt-Id ohne Suche; Zahlungsziel des Kunden vor dem
  der Vorlage; neue CSV-Spalte „Debitorennummer“.
- **status/lookup/go/pass/share** Rechte statt fester Gruppe `admins` (Rechte-Katalog 2026-09-26):
  Alarme quittieren/übernehmen/eskalieren per Recht (Vorlage Techniker; befristet höchstens 7 Tage,
  ohne Frist nur admins); Monitore, Wartung, Statusseiten, Alarmregeln, lookup „Dauerhaft überwachen“,
  go-Einstellungen sowie fremde Einmal-Links/Freigaben verwalten sind vergebbare Rechte (ohne
  Rolle weiter aus). runbooks/emergency/status: Kunden im Kundenstamm anlegen/umbenennen/
  deaktivieren braucht zusätzlich die Kundenstamm-Rechte (runbooks: deaktivieren vorher für jeden).
- **doku** Agent-API speichert die korrigierte Sammelzeit (collectedAt + agenttypische
  Uhr-Abweichung, A8 P1-5): ein Agent mit nachgehender Uhr stand bisher still auf „unbekannt";
  nachgereichte Pakete aus seiner Warteschlange urteilen nicht als frisch.
- **doku/RMM** Die Alerts-Kachel und die Alarmzahlen der Kundentabelle der RMM-Übersicht führen in die
  Alarm-Arbeitsliste; die Übersicht zeigt nur noch die zehn wichtigsten Alarme mit „Alle anzeigen“.
  Alarm-Benachrichtigungen verlinken auf den einzelnen Alarm. Die Massenaktion kann Skripte aus
  der Bibliothek.
- **doku** Der Ausdruck der IT-Dokumentation zeigt Passwörter nur noch als „hinterlegt"; mit
  Passwörtern gibt es sie über „Alles exportieren" (Verlauf: „Export mit Passwörtern") oder das
  Notfallblatt. „Erneuerung fällig" zählt nur noch ab einer echten Passwortänderung.
- **status** Alarm-Hygiene: quittierte Alarme und Alarme im Wartungsfenster werden weder
  wiederholt noch eskaliert; jede Nachricht trägt den Deep-Link auf den Monitor und die Zeit in
  Europe/Berlin, der allgemeine Webhook zusätzlich `monitorId`, `customerCentralId`, `url`,
  `severity`. Alarmregeln sind bearbeitbar und werden validiert. Wöchentliche Wartungsfenster in
  Ortszeit (Europe/Berlin per `Intl`, Migration 11, Altbestand bleibt UTC), auch über Mitternacht.
  SLA-Vorlagen Kalendermonat/Kalenderquartal. `GET /api/monitors` mit gesammelter Verfügbarkeit
  statt acht Abfragen je Monitor, optional seitenweise.
- **lookup** Wochen-Digest merkt sich den letzten Lauf auf dem Volume und übersteht Neustarts;
  der Verlauf wird gepuffert und asynchron geschrieben statt bei jeder Prüfung synchron.
- **go** Aufbewahrung leert zusätzlich GPS-Koordinaten, Geräte-Merkmale (`hits.client`) und die
  IP-Adressen der Besucher; Einstellungen ändern nur Administratoren; Listen serverseitig
  seitenweise („Weitere laden"); Löschen eines Trägers nimmt seine Treffer mit.
- **doku** Gerätezusammenführung in einer Transaktion: Verknüpfungen, Dokumente, Anhänge und
  RMM-Agent/-Richtlinie/-SNMP-Ziel wandern mit, die Dubletten liegen im Papierkorb, zwei Geräte
  mit je eigenem Agenten ergeben 409. `doku.export` gilt jetzt für Notfallblatt, Netzwerkplan,
  Asset-CSV und Dokument-Export, `doku.delete` für alle Löschwege (`lib/permission-gates.js`).
  Datenschritte `034_dates_data.js` (TT.MM.JJJJ → ISO) und `034_orphan_links_data.js`.
- **doku** RMM-Check-Engine: Messwert-Checks zählen Messungen statt Minuten (eine CPU-Spitze
  reicht nicht mehr für einen Alarm), veraltete Messwerte (älter als 15 min) ergeben den Zustand
  „unbekannt“ statt eines Dauer-Alarms; ein Alarm bei unbekanntem Zustand schließt nach 24 h von
  selbst. Zustände werden nur bei Änderung und gesammelt in einer Anweisung geschrieben
  (Migration `035_check_state_samples.sql`: `rmm_check_state.last_sample_at`, `unknown_since`).
- **doku** „Alle Geräte“ kundenübergreifend seitenweise vom Server statt fester 500 Zeilen: Suche
  (Name, IP, Seriennummer, Kunde) und Filter (Typ, Standort, Agent online/offline/ohne, offener
  Alarm, Neustart ausstehend, nur mit Problemen) über den ganzen Bestand, in der Adresse
  gespeichert. Die KPI-Kacheln der RMM-Übersicht verlinken auf die passend gefilterte Liste statt
  auf sich selbst; die Kundentabelle bekommt die Spalte „Ohne Gerät“.
- **tickets/portal** Kundenantwort an EINER Stelle (`onCustomerReply`): Mail-Eingang, Statuslink und
  Kundenportal holen „Wartet auf Kunde“ und „Gelöst“ auf „Offen“ zurück, geschlossene Tickets nach
  derselben Regel (wieder öffnen oder Folgevorgang); das Portal nimmt Antworten auf geschlossene
  Tickets an. Wiedereröffnung rechnet die Lösungsfrist neu.
- **tickets** SLA-Warnung und -Verletzung je Frist (Reaktion UND Lösung) und Fälligkeit statt einmal
  je Ticket.
- **shared** Rechte fail-closed (`stack-perms.js`, alle Kopien): Ist settings nicht erreichbar, gilt
  die zuletzt bekannte Rolle höchstens 8 Stunden, danach nur Lesen (customers/tickets: 503 beim
  Ändern, doku: ohne Passwörter/RMM) statt der Standardrechte.
- **emergency** Vollständigkeit: „Freigegebene Fassung entspricht dem aktuellen Stand“ ersetzt
  „Freigegeben durch ist gesetzt“; Version und Freigeber setzt nur noch die Freigabe. Migration 5
  legt für Altbestand mit „Freigegeben durch“ eine übernommene Alt-Freigabe (Version aus dem
  gespeicherten Stand) an, damit die Vollständigkeit nicht zurückfällt.
- **runbooks** Ereignisprotokoll mit Kundenbezug (Migration 7, `audit_log.customer_id`): geht beim
  endgültigen Löschen eines Kunden mit, Trigger verhindern jede andere Änderung/Löschung; das
  Protokoll der Automatisierung (`/api/audit-log`) sehen nur Administratoren.
- **know** Gleichnamige Kunden im Papierkorb machen einen Namen mehrdeutig (Meldung statt
  Verknüpfung); Namensfilter normalisiert Unicode (NFC).
- **know** Kundenfilter trägt die Kennung statt des Namens (gespeicherte Suchen/Links per Name
  werden abgebildet); Freigabelinks für interne/kundenspezifische Einträge nur nach Bestätigung;
  Bearbeiten erkennt Konflikte (409 statt still überschreiben).
- **shared** `.view-header` auf schmalen Bildschirmen: kein Leerraum mehr zwischen Einleitung und
  Aktionsknopf (die Flex-Basis von 18rem wirkte in der Spalte als Höhe).

- **doku** (RMM, vorbereitet — wirksam erst mit der nächsten signierten Agent-Version): eigener
  Jobstatus **„! Warnung"** für Skripte aus der Skriptbibliothekskonvention (`doku/data/script-library`,
  Exit 0/1/2 = ok/Warnung/Fehler). Server rückwärtskompatibel: ein RUN_SCRIPT-Befehl, den ein
  älterer Agent weiterhin als `failed` + `exitCode: 1` meldet, wird serverseitig als `warning`
  eingeordnet (`command-state.js` `normalizeResultStatus`); ein neuerer Agent meldet `warning`
  direkt. Anzeige überall, wo Jobstatus erscheint (RMM-Oberfläche, Skript-/Befehlsverlauf,
  Jobübersicht samt Lauf-Details). Ein `script_check` (Prüfskript als Check) löst bei `warning`
  keinen Fehler-Alarm mehr aus — nur ein echter Fehlschlag zählt gegen die Fehlerschwelle; eine
  eigene Alarmstufe für Warnungen ist bewusst (noch) nicht gebaut. Keine Migration nötig (die
  Status-Spalten sind reines `TEXT` ohne CHECK-Constraint). Agent (C#) im Skript-Runner
  vorbereitet, aber **nicht gebaut/signiert/veröffentlicht** — siehe `agent/README.md`.
- **portal** (Kundenportal, Spec `docs/superpowers/specs/2026-09-24-kundenportal-design.md`,
  Schritt 1+2 von 4): neue, öffentlich erreichbare App `portal.<domain>`, ohne Authentik.
  Anmeldung per Magic-Link (256-Bit-Token, nur Hash gespeichert, 15 Minuten, einmalig, Bestätigung
  vor dem Verbrauch, immer dieselbe Antwort für bekannte/unbekannte Adresse), Sitzungen
  (`__Host-`-Cookie, 3 Tage Leerlauf/14 Tage absolut, Rotation, „überall abmelden"), Live-Prüfung
  des Kontakts bei jeder Anfrage (kein Zwischenspeicher), DB-gestützte Mengenbremsen, Ticketliste
  und -detail **nur lesend**. customers bekommt `portal_enabled` je Kunde (Vorgabe aus) und
  `portal_access` je Kontakt (`none`/`own`/`all`, Vorgabe `none`; beim Einschalten automatisch
  „alle Tickets" für den Hauptansprechpartner) sowie eng geschnittene, nur lesende interne
  Endpunkte (`/api/internal/portal/*`, eigenes Geheimnis `PORTAL_API_SECRET`). tickets bekommt
  `contact_central_id`, `attachments.public`, opake Kennungen (`portal_ref`) und dieselben
  nur lesenden Portal-Endpunkte (Ticketliste, -detail, Anhang-Download), gefiltert auf den Kunden
  bzw. Kontakt in SQL. Neue Umgebungsvariablen `PORTAL_INTERNAL_SECRET`, `PORTAL_API_SECRET`.
- **portal**, Schritt 3+4: Schreiben (neues Ticket, Antworten mit Anhängen, dieselben Grenzen wie
  tickets), Benachrichtigungsmails ohne Inhalt bei Techniker-Antwort, Verwaltung in der Kundenakte
  („Einladung senden", „Auf allen Geräten abmelden", Portal-Aktivität + CSV), DSGVO-Aufräumlauf,
  Verzahnung mit `/t/` und den Vorlagenmails. Details `docs/superpowers/specs/2026-09-24-kundenportal-design.md`
  §11.
  **Sicherheitsreview 2026-09-24** (Spec §10): signierter Kontext statt Klartext-Header zwischen
  portal/customers/tickets (neues Geheimnis `PORTAL_CONTEXT_SECRET`, nur customers+tickets),
  Sichtbarkeits-Stichtag (`customers.portal_enabled_at`, `tickets.portal_visible` mit Schalter „Im
  Kundenportal sichtbar" in der Ticketakte), Portal verliert `SETTINGS_INTERNAL_SECRET` (Mailversand
  jetzt über einen engen Pfad in settings), `/anmelden`-404 aus der Anmeldemail behoben, engere
  Mengenbremsen, IPv6-Kürzung korrigiert, sowie eine neue Karte „Kundenportal" in der Kundenakte
  (Schalter + Zugriffsumfang je Ansprechpartner, nur für Administratoren).
- **portal** (Kundenportal, Schritt 3+4 von 4 — Schreiben, Verwaltung, DSGVO, Verzahnung):
  ein Kontakt kann jetzt im Portal ein neues Ticket anlegen (`Neues Ticket`, Kategorie aus einer
  vom Betreiber freigegebenen kurzen Liste — neuer Schalter „Im Kundenportal wählbar" je Kategorie
  in tickets, `categories.portal_visible`) und auf sichtbare Tickets antworten (öffnet ein
  gelöstes Ticket wieder, nicht bei geschlossen), jeweils mit Anhängen (Typliste/Größe/Anzahl wie
  intern, sofort `public=1`). Neue, nur eng geschnittene Schreib-Endpunkte in tickets
  (`GET /api/internal/portal/meta`, `POST /api/internal/portal/tickets`,
  `POST /api/internal/portal/tickets/:ref/replies`, weiterhin hinter `PORTAL_API_SECRET` +
  signiertem Kontext, Kunde/Kontakt kommen ausschließlich aus dem Kontext, nie aus dem Rumpf).
  DB-gestützte Mengenbremsen im Portal (neue, gewichtete `rate_events.value`-Spalte, additive
  Migration): 10/Std. + 30/Tag neue Tickets, 30/Std. Antworten je Kontakt, 50 MB/Tag Uploads je
  Kunde. Ansprechpartner-Abgleich beim Mail-Eingang (`tickets.contact_central_id`, nur bei genau
  einem Treffer), Feld „Ansprechpartner" in der Ticketakte (Anzeige + Auswahl), Schalter „für
  Kunden sichtbar" an Anhängen eines Mitarbeiters, Bugfix: der Schalter „Im Kundenportal sichtbar"
  aktualisiert sein Statuswort jetzt sofort statt erst nach Neuladen. Eine Techniker-Antwort löst
  eine kurze Benachrichtigung ohne Inhalt an einen Portal-Kontakt aus (neuer, enger settings-Pfad
  `POST /api/internal/portal/reply-notify`, Auth `PORTAL_API_SECRET`, fester Text). Verwaltung in
  der Kundenakte je Ansprechpartner: „Einladung senden" (neuer, enger settings-Pfad
  `POST /api/internal/portal/invite-mail`, Auth `CUSTOMERS_INTERNAL_SECRET`, fester Text, Link vom
  Portal gemintet über den neuen internen Pfad `POST /api/internal/contacts/:id/invite-link`),
  „Sitzungen beenden" (`POST /api/internal/contacts/:id/revoke`), Anzeige „zuletzt angemeldet" und
  „Portal-Aktivität (CSV)" (`GET /api/internal/contacts/:id/activity`) — alle drei neu im Portal,
  ebenfalls hinter `PORTAL_API_SECRET`, registriert vor dem allgemeinen App-Gate wie die
  bestehenden `/api/internal/portal/*`-Pfade in customers/tickets. DSGVO: endgültiges Löschen
  eines Kontakts beendet seine Portal-Sitzungen/-Token sofort und pseudonymisiert sein
  Prüfprotokoll (`POST /api/internal/contacts/:id/purge`, Kontakt-Kennung → `geloescht`), die
  bestehende stündliche Aufräumroutine im Portal deckt die Aufbewahrungsfristen (Audit 180 Tage,
  Mengenbremsen-Zähler 2 Tage) weiterhin ab. `/t/<token>` zeigt jetzt einen Hinweis aufs
  Kundenportal, wenn der KUNDE ein Portal hat (nie kontaktbezogen); Vorlagenmails (angelegt/gelöst)
  verlinken für einen Ticket-Ansprechpartner mit Portalzugang aufs Portal statt auf `/t/`. Der
  signierte Portal-Kontext (`lib/portal-context.js`, byte-identische Kopie in customers und
  tickets) trägt seither zusätzlich den Kontaktnamen (`name`, nötig als Autor einer
  Portal-Antwort). Neuer Kommentar-Herkunftsmarker `ticket_comments.origin` (additive Migration),
  damit eine Portal-Antwort nie mit einer Mitarbeiterantwort verwechselt wird. Additive
  Migrationen: tickets 16 (`categories.portal_visible`) und 17 (`ticket_comments.origin`), portal 2
  (`rate_events.value`). Keine neuen Geheimnisse — alle neuen Pfade nutzen vorhandene
  (`PORTAL_API_SECRET`, `CUSTOMERS_INTERNAL_SECRET`); neu verdrahtet: `settings`/`portal` je ein
  weiterer akzeptierter Pfad unter dem jeweils bestehenden Geheimnis, `customers` bekommt
  `SETTINGS_URL`/`PORTAL_URL` (Docker-interne Adressen, keine Geheimnisse).
- **tickets: Monatsbericht und Wartungskalender** (Ausbau-Runde 2026-09-24, Paket Q): SLA-/
  Leistungsbericht je Kunde und Monat (Deckblatt, Kennzahlen — Tickets neu/gelöst/offen,
  Reaktions- und Lösungszeit Median/90.-Perzentil, SLA-Einhaltung in %, Kontingentverbrauch je
  Vertrag, abrechenbar/nicht abrechenbar je Zeitart —, Ticketliste, Tätigkeiten je Mitarbeiter und
  Zeitart) als PDF mit Logos (Kopfband aus `lib/nachweis-pdf.js` verallgemeinert, nicht kopiert:
  `headerBand`/`tableHead`/`tableRow`/`ensureSpace`/`winAnsi` jetzt gemeinsame Bausteine für
  `lib/monthly-report-pdf.js`). Aufruf über „Monatsbericht" an jedem Kunden
  (`#/monatsbericht?customer=`, Monat wählbar, Vorgabe Vormonat) und als Sammel-ZIP für alle
  Kunden mit Aktivität (`lib/simple-zip.js`, ohne neue npm-Abhängigkeit). Optionaler monatlicher
  Versand an tool-tickets über settings-notify mit PDF-Anhang (neues Ereignis
  `tickets.report_monthly`, Vorgabe aus, Schalter in der Verwaltung). Neuer Wartungskalender
  (`#/kalender`, Monatsraster/Liste auf dem Handy) zeigt vorberechnete Termine aller
  Wartungspläne im gewählten Zeitraum (`lib/recurring.js` neu: `occurrencesInRange`), mit Filtern
  Kunde/Zuständig und heute markiert. `lib/reports.js` (Median/SLA-Quote/Durchlaufzeit/
  Tätigkeiten) bekam dafür einen optionalen `customerId`-Filter statt eigener Kopien, plus
  `percentile()` und `responseTime()`. Keine Migration nötig (rein additive Auswertung
  vorhandener Tabellen).
- **doku**: Netzwerkplan je Kunde (und je Standort filterbar) — automatisch aus Schränken,
  Verbindungen und Geräteliste erzeugte Grafik (Internet → Firewall/Router → Switch → Endgerät),
  selbst gerendertes SVG mit Zoom/Pan (Mausrad/Ziehen/Tastatur, „Einpassen"), Klick auf ein Gerät
  öffnet dessen Geräteakte; Geräte ohne dokumentierte Verbindung in einer eigenen Gruppe „Nicht
  verkabelt dokumentiert" je Standort. Export als SVG-Datei und als PDF (A4/A3 quer) mit Logos.
  Einstiege: Mehr-Menü der IT-Dokumentation, Geräteliste, und „Im Netzwerkplan zeigen" aus der
  Geräteakte.
- **sites/sites-admin** (Ausbau-Runde 2026-09-24, Paket P): eigene Kundendomain je Website
  (sites-admin trägt Domain ein, DNS-Prüfknopf per CNAME/A-Eintrag, erst danach "aktiv"; optionale
  apex↔www-Weiterleitung; Caddy bekommt einen zusätzlichen, engstmöglichen `https:// {}`-Catch-all
  mit `tls{on_demand}`, weiterhin fail-closed über denselben `/ask`-Endpunkt). Kontaktformular je
  Website über den zentralen Mail-Konnektor (`POST /__form/contact`, an/aus + Empfänger-Adresse in
  sites-admin; Honeypot, signierter Mindest-Ausfüllzeit-Token, Mengenbremse je IP+Website, CORS nur
  für die eigene Site). Website-Version als ZIP direkt in sites-admin hochladen statt per
  `scp`/Server-Skript (Zip-Slip-/Symlink-Schutz, Größen-/Dateityp-Grenzen, atomischer Wechsel über
  einen `current`-Symlink, die letzten 3 Versionen bleiben mit „Zurückrollen" erhalten). Ältere,
  per `scp` befüllte Websites laufen unverändert weiter.
- **Rückverweise** (Ausbau-Runde 2026-09-24, Paket U): fehlende Rückrichtungen bestehender
  Verknüpfungen, über die vorhandenen internen Endpunkte (Fehler → Abschnitt/Karte blendet sich
  aus, nie die Seite blockierend). know zeigt an einem aus einem Ticket entstandenen Artikel
  „Entstanden aus Ticket T-<Nr>" (neue Spalten `ticket_number`/`ticket_url`, additiv) und
  „Verwendet in Tickets" (live von tickets' neuem `GET /api/internal/tickets/by-know-entry/:id`).
  runbooks-Durchläufe können jetzt optional ein Gerät aus doku tragen (`device_key`/`device_name`,
  additiv); doku's Geräteakte bekommt dafür eine Karte „Runbooks" (`GET
  /api/customers/:id/device-file/:key/runbooks` → runbooks' neuer `GET
  /api/internal/devices/runs`). doku's Geräteakte zeigt außerdem „Im Notfallplan: Kritikalität …
  (Wiederanlauf-Reihenfolge N)", wenn das Gerät dort als System geführt wird (emergency's neuer
  `GET /api/internal/customers/:centralId/systems/by-source`). share bekam erstmals eine
  Kundenstamm-Anbindung: eine Freigabe lässt sich optional einem Kunden (Vorschlagsfeld,
  Freitext bleibt möglich) und/oder einem Ticket (Nummer/URL) zuordnen; tickets zeigt „Freigaben
  zu diesem Ticket" und „Datei sicher teilen" (Vorbelegung per Deep-Link), customers' Kundenakte
  die Zahl aktiver Freigaben. Die öffentlichen `/d`/`/u`-Pfade von share zeigen die Zuordnung
  nirgends (eigener Integrationstest).
- **speak**: Musikbett unter eine Ansage mischen (eigene MP3/WAV-Bibliothek global oder je Kunde,
  Ducking in dB, Vor-/Nachlauf, Ein-/Ausblenden, per ffmpeg — Hinweis auf GEMA/Lizenzen im
  Formular); Pausen im Text (`[pause 1s]`, Schaltfläche „Pause einfügen“, bei allen drei Engines
  über Segmente + Stille statt SSML, damit Azure/ElevenLabs/Piper gleich behandelt werden) und ein
  Aussprache-Wörterbuch (global bzw. je Kunde, Wortgrenzen-sicher auch bei Umlauten, vor der
  Synthese angewandt, in einer Vorschau „Wird gesprochen als“ sichtbar); neuer Reiter
  „Zweisprachig“ für ein Ansagen-Set in Deutsch + Englisch in einem Rutsch (eigene Engine/Stimme je
  Sprache, optionale KI-Übersetzung sofern `ANTHROPIC_API_KEY` gesetzt ist, Ausgabe als zwei
  Dateien + ZIP oder eine Datei „Deutsch, dann Englisch“ mit Pause dazwischen).
- **Geräteakte**: eine zentrale Seite je Gerät in doku (`#/kunden/<id>/geraet/<g<id>|r<id>>`), wie
  die Kundenakte für einen Kunden — Stammdaten (inkl. neuem Feld „Garantie bis"), Zugänge, RMM,
  Tickets, Überwachung, Wissen (know-Suche), Dokumente & Anhänge, Verlauf, mit Sprüngen in die
  jeweilige App; ein Schrankgerät lässt sich über eine echte Vorschlags-Oberfläche (statt Freitext)
  mit einem Eintrag der Geräteliste verknüpfen/entknüpfen. Neue kombinierte Geräteliste je Kunde
  und kundenübergreifend („Alle Geräte“) mit Patches/Überwachung/Tickets/Garantie je Zeile und
  Hinweis auf mögliche Verknüpfungen. tickets' Ticket-anlegen-Dialog übernimmt ein Gerät aus der
  Geräteakte automatisch; labels' Etikettendruck aus doku und dessen QR-Code führen auf die
  Geräteakte, auch für Schrankgeräte. customers' Kundenakte zeigt „Geräte: N, davon M mit
  Problemen".
- **Logos in PDFs und Druckansichten**: Logo des IT-Betriebs (Einstellungen → Unternehmen) und
  Kundenlogo (Kundenakte) — in doku (IT-Dokumentation, Schrank, Dokumente), tickets
  (Leistungsnachweis, Einsatzprotokoll), know (Eintrag), lookup (Bericht), status (SLA-Bericht) und
  den Druckansichten von doku, tickets, runbooks, emergency (`shared/print-brand.js`). Gemeinsame
  Bibliothek `settings/client/stack-branding.js` mit Drift-Test.
- **tickets → know**: „Als Wissensartikel übernehmen" im Mehr-Menü gelöster/geschlossener Tickets;
  know strukturiert Beschreibung und Verlauf per KI (ohne API-Schlüssel ein einfacher Entwurf),
  Passwörter/Token werden vorher maskiert. Das Ticket verlinkt danach auf den Artikel.
- **doku → labels**: Etiketten direkt aus doku-Geräten („Aus doku übernehmen" in labels,
  „Etikett drucken" an Geräten in doku); der QR-Code führt zurück auf das Gerät in doku.
- **customers**: eigene Zusatzfelder (Text, Zahl, Datum, Ja/Nein, Auswahl, Link), gepflegt in
  Einstellungen → Werkzeuge, Karte „Weitere Angaben" in der Kundenakte, im CSV-Export/-Import und
  beim Zusammenführen.
- **lookup → status**: Watchlist-Eintrag per „Dauerhaft überwachen" als Zertifikats- bzw.
  Domain-Ablauf-Monitor in status anlegen (nie doppelt).
- **doku**: RMM-Monatsbericht je Kunde als PDF mit Logos (Geräte, Patchstand, Speicher, Sicherheit,
  Alarme des Monats), alle Kunden als ZIP, optional monatlich per Mail an tool-doku (Ereignis
  „RMM-Monatsbericht“, Vorgabe aus). settings-Benachrichtigungen können jetzt Anhänge tragen.
  **Nachlieferung**: der automatische Versand schickt jetzt EINE Sammelmail mit allen Kunden-PDFs im
  Anhang statt einer Mail je Kunde (kurze Übersicht je Kunde im Mailtext: Geräte, offline, Patches
  offen, Speicher knapp), aufgeteilt in „Teil 1/2 …“, sobald Anzahl oder Größe der PDFs die
  settings-Anhang-Grenzen (20 Anhänge/10 MB) sprengen — nie fällt dabei ein Kunde weg. Der Abschnitt
  Sicherheit zeigt jetzt zusätzlich die Windows-Firewall (Zeichen + Wort), zusammengefasst aus dem
  einen Bit, das der Agent dafür liefert (alle drei Profile an/aus), „unbekannt“ ohne Messwert.
- **go**: Kurzlinks mit Passwortschutz, Klick-Limit und Ablaufdatum, Vorschau für Messenger
  (OG-Tags), Weiterleitung nach Gerät oder Land, wöchentlicher Klickbericht per Mail.
- **doku**: Fristen-Erinnerungen mit Vorlaufstufen (Standard 60/30/7 Tage je Fristart, je Frist
  änderbar oder abschaltbar), täglich eine Sammelmail mit neu erreichten Stufen; der Wochen-Digest
  bleibt.
- **status**: Monitor-Abhängigkeiten — ist der Eltern-Monitor (z. B. Firewall) gestört, laufen
  Störungen dahinter als „Folge von …“ ohne eigene Alarmierung und gruppiert unter dem Eltern-Alarm;
  im SLA-Bericht als Folge markiert. Öffentliche Statusseite mit Kundenlogo und optional „betreut
  von“ mit Logo des IT-Betriebs.
- **settings**: DMARC-Berichtsordner auch bei Microsoft 365 (Graph, Ordner per Name).
- **runbooks**: Durchläufe nach Zeitplan (wöchentlich/monatlich/quartalsweise/jährlich, je
  Kundenauswahl, mit Zuständigen) automatisch starten, Mail „Runbook automatisch gestartet“;
  Regeln Ticket-Kategorie → Runbook, in der Ticketakte „Runbook starten“ per Klick, Durchlauf und
  Ticket verlinken sich gegenseitig.
- **emergency**: Notfallplan aus doku befüllen (Kontakte, Systeme, Internet, Backup, M365,
  Dienstleister — nie Passwörter) mit Vorschau und Auswahl, Hinweis bei neuen Daten in doku,
  Offline-PDF mit beiden Logos und großen Telefonnummern; doku-Notfallblatt verlinkt auf den Plan.
- **doku**: Skript-Vorlagenbibliothek (RMM → Skripte → „Bibliothek"), 22 geprüfte PowerShell-
  Bausteine (Datenträgerbereinigung, Windows-Update-Status, Defender-Schnellscan, BitLocker,
  lokale Admins, Autostart, Uptime, …). Nicht direkt ausführbar — „Als eigenes Skript übernehmen"
  legt es über dieselbe Prüfung/Versionierung wie ein selbst geschriebenes Skript an; bei einer
  neuen Bibliotheksversion zeigt das übernommene Skript einen Hinweis mit Zeilen-Diff.
- **doku**: Geräteakte je Gerät (Stammdaten, RMM, Tickets, Überwachung, Dokumente, Verlauf,
  Aktionen) und gemeinsame Geräteliste je Kunde; Tickets verlinken ihr Gerät auf die Akte.
- **convert**: Videos verkleinern — höchstens 1080p/720p/480p/360p, Qualität hoch/mittel/klein,
  Bildrate, Ton entfernen.
- **status/settings**: DMARC-Sammelberichte auswerten. settings liest einen eigenen IMAP-Ordner
  des Mail-Konnektors („Ordner für DMARC-Berichte"), packt XML/.gz/.zip aus und stellt die
  Berichte über `GET /api/internal/dmarc/reports` bereit; status holt sie ab und bietet die
  Monitor-Art „DMARC-Berichte" je Domain (Warnung ab einstellbarem Anteil durchgefallener Mails,
  Detail mit Absender-IPs und SPF/DKIM-Ergebnis).
- **tickets** (Nachrunde 2026-09-24): Wochenansicht im Wartungskalender (`#/kalender`) neben der
  bestehenden Monatsansicht — Umschalter Monat/Woche, Tagesspalten Mo–So, Blättern um eine Woche,
  heute markiert (Wort, nicht nur Farbe), auf dem Handy weiterhin als Liste, dieselben Filter
  (Kunde, Zuständig). Runbook-Zeitpläne stehen weiterhin nicht im Kalender (dokumentierte Grenze).

Re-Audit R4, Paket `shell-ux`:
- **tickets** Kopfleiste: die app-eigene Glocke (`#notif-btn`/`.notif-dropdown`) ist entfernt.
  Zuweisung, Kundenantwort und Kommentar/Erwähnung auf beobachteten Tickets laufen jetzt über
  `settings` `/api/internal/notify` (Kanal „In-App“, `tickets.watch_update` dafür jetzt
  `inapp: true`) in denselben Posteingang, den die Shell-Glocke schon zeigt — eine Glocke statt
  zwei. `pass/lib/secrets.js`: Widerrufen ist kein `DELETE` mehr, sondern setzt `revoked_at`/
  `revoked_by` und nullt nur das Chiffrat; der Sweep löscht erst 30 Tage nach dem spätesten von
  Ablauf/Abruf/Widerruf statt sofort nach Ablauf.
- **convert** (12 Werkzeuge, 21 Ansichten) und **go** (öffentliche Landingpages in
  `go/lib/pages.js`, 7 Stellen): `<h1>` stand in der `.card`, jetzt darüber (convert über einem
  neuen `toolHeader()` in `public/shared.js`, go als eigenständige Überschrift vor der Karte —
  diese Seiten kennen kein Konto/keine Shell und bekommen deshalb kein `.view-header`).
- **share**: eigene `.badge`-Basisregel entfernt, Status läuft über das zentrale `.badge` samt
  `badge-info`/`badge-danger`/`badge-solid`. **dashboard**: `.icon-btn`-Basisregel auf
  `.app-header .icon-btn` gescoped, statt jeden Icon-Knopf im Dashboard umzufärben.
- **Design-Runde 2, Paket d2-klein — sites/go/Glocke**: sites-admin: Websiteliste jetzt
  `.data-table` (Website, Domain, Link als Text + Kopieren-Icon, Status), Passwortfeld/„Übernehmen"
  aus der Zeile in einen eigenen „Zugriffsschutz“-Block im „Verwalten“-Panel verschoben (Domain/
  Zugriffsschutz/Kontaktformular/Veröffentlichen); Statuswörter jetzt mit Zeichen (`✓ Offen`/
  `! Geschützt`), Datum/Zeit über `shared/format.js`. go: Kurzlink je Zeile sichtbar + Kopieren-
  Knopf in der Linkliste; Reiter „Kampagnen“ (Gruppierung) stand direkt unter der H1 „Kampagnen“
  (App-Name) und las sich doppelt — Reiter zieht ins Mehr-Menü, „Links“ bleibt der sichtbare
  Hauptreiter, App-Name unverändert; `*.example`/`example.com`/`.test`/`.invalid`-Ziele laufen als
  „– nicht prüfbar“ statt „! Ziel kaputt“ (`lib/link-health.js`, neuer Status `nicht_pruefbar`,
  kein Alarm); Übersicht: Verlauf/Heatmap und die acht Aufschlüsselungs-Spalten jetzt zwei
  einklappbare Unterabschnitte statt immer ausgeklappt. Glocke (`shared/bell.js`): „Heute“
  gruppiert jetzt nach Schwere (Kritisch/Warnung/Hinweis, mit Zeichen) statt nach Fälligkeit, je
  Gruppe höchstens 5 Einträge + „Alle anzeigen“; der Zähler an der Glocke zählt nur Kritisch+
  Warnung (Hinweise nicht im roten Punkt) — vor dem ersten Öffnen des Panels zeigt er noch den
  groben, ungefilterten Wert aus `/api/console/bell` (die Schwere je Eintrag liefert erst
  `/api/console/today`, keine Serveränderung in diesem Paket).
- **Werkzeug-Muster (Design-Runde 3, Paket d3-werkzeuge)**: neuer Abschnitt in shared/tokens.css —
  `.tool-input` (Hauptfeld(er) + Primärknopf in einer Zeile), `.tool-result` (Ergebnis-Karte mit
  Kopieren/Download rechts oben), Range-Regler zentral in Akzentfarbe statt Browser-Blau. Katalog
  `/shared/design.html#werkzeug-muster`, Playbook 7e. Umgestellt: **pass** (Ergebnis mit Kopieren
  ganz oben, Einstellungen/Presets/Verlauf unter „Erweitert" bzw. zentralem `.fold`), **lookup**
  (Host-Feld + „Prüfen" vor der gruppierten Werkzeugauswahl, Feld „Kunde" übernimmt automatisch den
  in der Kopfzeile gewählten Kunden statt einer zweiten Auswahl), **labels** (CSV-Import/„Aus doku
  übernehmen" ins Mehr-Menü, Spaltenköpfe über der Zeilenliste statt Platzhaltertext als einziger
  Beschriftung, Kalibrierung unter „Erweitert", Primärknopf nennt das Zielformat), **speak**
  (Anbieter Azure/ElevenLabs/Piper als Select statt verschachtelter Reiter, „Mehr" im
  Aktionen-Slot, ElevenLabs-Kontingent-Hinweis nur für Admins als `.callout-warn`), **convert** (H1
  „Umwandeln", Werkzeug-Kacheln statt einspaltiger Liste), **share** (Dateiwähler im Sendeformular
  von Anfang an sichtbar statt erst nach dem Erstellen, zentrale `.list-toolbar` statt eigener
  Kopie), **profile** (Kontakt/Benachrichtigungen/Sicherheit/Abwesenheit/Visitenkarte als Reiter
  mit Hash-Deep-Link statt einer 4500-px-Seite mit Ankerlinks).
- **tickets: CSS entschlackt** (Paket c1-tickets, CSS-Entschlackung 2026-09-28): `styles.css` 749→682 Zeilen — tote Regeln entfernt (`.filter-bar`, `.ticket-head`, `.ticket-facts`, `.status-actions`, `.overflow-*`, unbenutzt bzw. durch shared/-Komponenten ersetzt); „Löschen"-Menüpunkte von app-eigenem `.is-critical` auf zentrales `.is-danger` umgestellt.

### Behoben
- **shared/mobile.js**: automatische Kartenbeschriftungen verloren jedes „s" (`/s+/` statt `/\s+/`).
- **share: Härtung öffentlicher Pfade** (Welle 2): gesperrte/abgelaufene Anfragen nehmen über
  angefangene Sitzungen keine Dateien mehr an; `maxFiles`/`maxTotalSize` und der Gesamtspeicher
  zählen parallel gestartete Uploads mit (angekündigte Größe); Vorschau nur bei passenden Kopfbytes,
  Bilder/Text in CSP-Sandbox; Rate-Limit nicht mehr per gefälschtem `X-Forwarded-For` umgehbar
  (`trust proxy` nur localhost/privat); Ticket-URLs nur `http(s)`; verwaiste Teildateien in
  `tmp/` werden aufgeräumt.
- **doku: Unterressourcen von Kunden im Papierkorb per ID erreichbar** (Härtung 2026-09-26): die
  Papierkorb-Sperre kannte nur einen Teil der ID-Routen — Dokumentfassungen, Tags, Verbindungen,
  Alarme, Befehle, Dateiübertragungen, Enrollment-Profile u. a. gingen an einem gelöschten Kunden
  durch. Jetzt einheitlich 404 außer über die Papierkorb-Routen; ein Test hält die Liste vollständig.
- **Kundenportal-Demo zeigte 0 Vorgänge** (Härtung haert-tickets): der Stichtag `portal_enabled_at`
  des Demo-Kunden Musterbau GmbH liegt nach den Demo-Tickets. `tickets/seed-demo.js` gibt jetzt
  seine eigenen Demo-Tickets dieses Kunden einzeln frei (`portal_visible = 1`, erkannt an Kunde,
  Titel und Demo-Beschreibung; verborgene bleiben verborgen, idempotent). Die Stichtag-Regel für
  echte Kunden bleibt unverändert.
- **portal: Login-Tests unter CI-Last flaky**: die Laufzeitprüfung maß die kalte erste Anfrage
  (unter Last > 200 ms), negative Prüfungen schliefen fest 100/150 ms und Hintergrundarbeit lief in
  den nächsten Test hinein. Tests warten jetzt auf `app.whenLoginsSettled()`; der Beleg „Antwort
  hängt nicht an der Kandidatensuche“ ist deterministisch (angehaltene Suche), die Stoppuhr nimmt
  den Bestwert aus drei Läufen nach einer Aufwärm-Anfrage.
- **UI-Texte nannten App-Kurznamen statt Anzeigenamen** (Re-Audit R4, Nutzerbefund; u. a. „In
  status überwachen“, „Aus doku übernehmen“): lookup, doku (Mehr-Menü der Geräteakte), labels,
  emergency, runbooks und know nennen jetzt die Anzeigenamen aus `APP_NAMES`
  (`window.stack.appName()`, `shared/links.js`); serverseitig (kein Zugriff auf `shared/`) fest als
  Text. Handbuch-Zitate (`know/handbuch/it-notfall.md`, `werkzeuge.md`, `zusammenhaenge.md`)
  mitgezogen.
- **know: Tag-Wolke und Handbuch-Inhaltsverzeichnis unter 44px Touch-Ziel auf dem Handy**: die
  Tag-Pillen hatten den Bauregel-5-Fix schon (`::before`, unsichtbar auf 44px vergrößert); das
  Inhaltsverzeichnis (`.hb-toc a`) bekommt jetzt dieselbe Mindesthöhe unter 640px, Desktop bleibt
  unverändert.
- **doku/emergency: Ansehen eines alten Vorfalls startete Meldefristen** (E11): die Fristen-Karte
  meldete jeden in emergency unbekannten Vorfall nach, auch abgeschlossene und bei reinem Lesezugriff —
  mit sofort „überfälligen“ Art.-33-/NIS2-Fristen in „Heute“. Jetzt nur offene Vorfälle und nur mit
  „Vorfälle bearbeiten“; Altfälle zeigen „nicht erfasst“. Schon so entstandene Einträge räumt der
  Nachzug beim Start von doku ab.
- **emergency: Kundenzusammenführung verdoppelte Einstufung, Alarmstufen und Meldepflichten** (E12):
  jetzt eine Einstufung, die strengere gewinnt (NIS2, KRITIS, kürzere Versicherungsfrist), fehlende
  Stufen/Pflichten und Kettenglieder der Quelle werden übernommen, Ergebnis im Änderungsprotokoll.
  Nebenbei: das Zusammenführen scheiterte, wenn beide Kunden Handbuch-Stammdaten hatten
  (`handbook_meta`, Primärschlüssel).
- **lookup: Verlauf endgültig gelöschter Kunden** (L-10) wird entfernt (samt Watchlist-Einträgen);
  die Altdatei `history.json` wird 30 Tage nach der Übernahme in SQLite gelöscht.

- **sites-admin/sites: Postfach an die Website (siteId) statt an den Slug gebunden** (Tiefe-Audit
  T2, Paket feinschliff-b, T-S1): wurde eine Adresse innerhalb der 30-Tage-Papierkorb-Frist neu
  vergeben, löschte der stündliche Aufräumlauf bislang das Postfach der NEU angelegten Website
  (Befund 1), und beim endgültigen Löschen blieben alte Nachrichten unter der wiederverwendeten
  Adresse sichtbar (Befund 2). Jeder Registry-/Papierkorb-Eintrag bekommt jetzt eine eigene,
  dauerhafte `siteId` (additiv, bestehende Einträge werden beim Start einmalig nachgetragen,
  bestehende Postfach-Ordner werden auf die passende siteId umbenannt). Dazu getrennte
  Statusdateien für Versand (`<id>.mail.json`, vom Gateway) und Gelesen-Markierung
  (`<id>.read.json`, von sites-admin) statt einer gemeinsam beschriebenen Datei — ein Lost Update
  zwischen den beiden Prozessen ist damit strukturell ausgeschlossen (Befund 3).
- **sites: gescheiterter Kontaktformular-Versand erscheint in „Heute“** (Tiefe-Audit T2, T-S2,
  Befund 4): neuer Endpunkt `GET /api/internal/attention` im Gateway (`sites/lib/app.js`, nicht
  sites-admin — der Kundenstamm ruft das Modul „sites“ über den Docker-Dienst `sites-gateway`),
  sites ist jetzt an die Attention Queue des Kundenstamms angebunden
  (`capabilities: ["attention"]` in `customers/lib/console/modules.js`) — eine Karte je Website mit
  „n Kontaktanfrage(n) nicht gemailt“, nicht mehr nur ein Badge in der zugeklappten
  „Verwalten“-Zeile von sites-admin. Kein neues Geheimnis: dieselbe `CUSTOMERS_INTERNAL_SECRET`,
  jetzt auch im sites-gateway-Dienst verdrahtet.
  **Nebenbefund beim Bauen:** die Modultabelle kannte für den Slug „sites“ keinen passenden
  Docker-Dienstnamen (`docker-compose.yml` hat nur `sites-gateway`/`sites-admin`, keinen Dienst
  „sites“) — jeder Fan-out-Aufruf wäre auf einen DNS-Fehler gelaufen und die Karte nie erschienen.
  Neues Feld `containerName` in `customers/lib/console/modules.js` (`fanout.js` ruft
  `mod.containerName || mod.slug`), bislang nur bei „sites“ nötig.
- **profile: Ausgeschiedene bleiben nicht Notfallkontakt oder Vertretung** (Tiefe-Audit T2, Paket
  feinschliff-b, T-P1, Befund 5): `/api/internal/staff-contacts` und `/api/internal/absences`
  prüfen jetzt gegen die aktiven Authentik-Konten (über settings, wie `/api/colleagues`) und
  blenden ausgeschiedene Personen bzw. einen ausgeschiedenen Vertreter aus — fail-closed (leere
  Liste), solange settings nicht erreichbar ist. Neuer Hintergrund-Abgleich
  (`lib/directory-sync.js`, alle 15 Minuten): leert das Profil eines in Authentik deaktivierten
  Kontos (Offboarding) und führt `anzeige_name`/`email` für aktive Konten nach — dieses Nachführen
  lief vorher bei JEDEM `GET /api/profile` mit, ein lesender Endpunkt sollte nie schreiben
  (Befund 7). Dazu ein Startup-Check: `INTERNAL_SECRET` und `CUSTOMERS_INTERNAL_SECRET` dürfen bei
  profile nicht denselben Wert haben (Befund 6).
- **status: Folgestörung nach Wartung** (Tiefe-Audit S3): Fehlprüfungen des Kinds im Wartungsfenster
  des Eltern-Monitors zählten beim Lösen der „Folge von …“-Markierung mit; die eigene Störung wurde
  direkt nach Fensterende gemeldet, bevor das Kind neu geprüft war.
- **emergency**: Das Kundenportal zeigt eine abgelaufene freigegebene Notfallkarte mit dem Warnwort
  „Gültigkeit abgelaufen“ statt nur mit Datum (Re-Audit S3).
- **emergency**: Die Attention-Liste antwortete mit 500, sobald eine Notfallkarte über zwölf Monate
  nicht geprüft war (fehlender Import von `STALE_REVIEW_MS`).

- **doku: Ticket gelöst schließt Hilfe-Alarme** (S1-Audit B1): der Rückkanal suchte nur `kind ''`,
  Hilfe-Alarme haben seit 046 `kind 'help'`.
- **doku: vom Vorfall stornierte Job-Schritte** (B2) stehen sofort auf „Wegen Vorfall abgebrochen“
  statt bis zum Fensterende auf „läuft“; stornierte Schritte zählen nie als Fehlschlag (kein
  Wiederholen, kein nächster Schritt).
- **doku: kein Update-Angebot an Agenten in Quarantäne** (B3), auch nicht, solange ein Vorfall-Befehl wartet.
- **doku: Zusammenführung behält die Ticket-Verknüpfung** (B4, Migration 050
  `rmm_alerts.ticket_external_id`): kein zweites Ticket, „Ticket gelöst → Alarm lösen“ greift weiter.
- **doku: Prüfung nach Stille atomar** (B5): gleichzeitige Heartbeats reihen genau eine Prüfung ein.
- **tickets: PDF-Export löscht die Doppelimport-Warnung nicht mehr** (S2-Audit Bug 1, Migration 30
  `accounting_exported_at/_by`, nur CSV/DATEV).
- **tickets: Reverse Charge/Drittland mit alter DATEV-Vorlage** (Bug 2): Festschreiben 409 mit
  klarer Meldung statt eines nie exportierbaren Laufs.
- **customers: Debitor-Konflikt über die Kundennummer sofort** (Bug 3): Import-Nummer = Debitor
  eines anderen → abgelehnt; vergebene Nummern überspringen Debitoren; Abgleich auch täglich.
- **tickets: Anonymisierung auch im lokalen Kundenspiegel und in Mail-Betreffzeilen** (Bug 5).
- **runbooks**: die mit einem Ticket verknüpften Durchläufe (`/api/internal/tickets/:id/runs`)
  verlinkten ohne `?customer=<centralId>` und verloren beim Sprung aus der Ticketakte den
  Kundenkontext.
- **pass**: Widerruf nur für aktive Links (sonst 409) — der Nachweis „abgerufen“ wird nicht mehr
  überschrieben; abgelaufene Chiffrate werden sofort geleert, die Metadaten bleiben 30 Tage.
- **Brotkrumen auf dem Handy**: ein Endzeichen wie „)“ springt nicht mehr an den linken Rand (LRM).
- **Ansagen**: Azure-Fehler erscheinen als feste Texte, der Antwortkörper nur im Log.
- **Dateiversand**: Widerspruch „keine Zuordnung zu Kunden“ in der Moduldoku bereinigt.
Re-Audit R4, Paket `shell-ux`:
- **Handy-Kopfleiste**: `.shell-bar` (Suche, Glocke, Menü) schrumpfte unter ihren eigenen Inhalt,
  sobald die Glocke dazukam (+48px) — der Menüknopf lief bei unter ~345px rechts aus dem Bild
  (live gemessen: tickets 320px 12px Überlauf). `.shell-bar` wächst/schrumpft jetzt nicht mehr
  unter 640px; der App-Name kürzt stattdessen allein mit „…“.
- **Tief verschachtelte Brotkrumen** (doku-RMM-Unterseiten, bis zu vier Ebenen) sprengten auf dem
  Handy die Breite. `.view-header .crumb` kürzt dort jetzt einzeilig von vorne („… letzte Ebene“);
  nur die letzte, noch sichtbare Ebene bleibt anklickbar.
- **doku**: der Assistent-Knopf erschien nie, weil `shared/assistant-widget.js`s OPTIONS-Sonde auf
  `/api/assistant/interpret` im `/api`-Catch-all landete (404 statt Express' automatischer
  OPTIONS-Antwort mit `Allow: POST`) — dazu ein roter 404 in der Konsole jeder doku-Seite. Der
  Catch-all lässt OPTIONS jetzt durch.
- **Totmannschalter (Review)**: Wächter jetzt als `-EncodedCommand` in der geplanten Aufgabe statt als
  Datei, Zustand im geschützten Profil von SYSTEM mit eigener ACL und Prüfung von Eigentümer, Rechten
  und Werten (vorher konnte ein Benutzer unter ProgramData Dateien unterschieben, die SYSTEM
  ausführt). Aufgehoben wird nur nach Fehlschlägen im laufenden Betrieb (keine Wanduhr): ein Gerät,
  das Tage aus war, bleibt nach dem Start isoliert. Der Stand wird vor Ort geprüft (Knopf und
  automatisch nach Stille) und im Vorfall nachgeführt. Bibliotheksskripte v3.
- **Fernsteuerung (Review)**: laufende Rechte werden auch beim Öffnen eines Vorfalls, bei verschärfter
  Richtlinie, Massen-Quarantäne, Profil-Widerruf und Abmeldung durch den Agenten entzogen; der
  Aufräumlauf gleicht alle 5 Minuten mit Richtlinie und Agent-Status ab. Compliance-Bericht ohne
  interne Alarme; der Ticket-Rückkanal meldet nur, wenn der neue Status gespeichert ist.
- **doku/RMM Vorfall**: die Automatikpause wirkte nur beim Anlegen — schon eingereihte Job-Schritte,
  Update-Installationen eines Wartungsfensters und Massen-Neustarts gingen an das isolierte Gerät.
  Jetzt storniert das Öffnen Wartendes, und der Zustellpfad hält Automatik zurück (Re-Audit R1, N3).
- **doku Gerätezusammenführung** vergaß Vorfälle, Wartungsfenster, Check-Ausnahmen und Notaus je
  Gerät (ein offener Vorfall ließ sich danach nicht mehr aufheben); zwei offene Vorfälle sind jetzt
  ein Konflikt (Re-Audit R1, N4).
- **Alarm → Ticket**: „Zustand seit 24 h unbekannt“ ging als Erholung an tickets und konnte das
  Ticket automatisch lösen, obwohl das Problem weiter bestand — jetzt eigener Zustand `stale`, nur
  Notiz (Re-Audit R1, N8; doku-Migration 047). Standort-Alarme bekommen eine stabile externe ID,
  ein wieder geöffneter landet im offenen Ticket statt in einem zweiten (N10).
- **RMM-Monatsbericht** zeigte interne Alarme (Vorfall, Gesundheits-Tor, Standort offline) als
  kritische Alarme im Kunden-PDF (Re-Audit R1, N11).
- **emergency: übernommene Alt-Freigaben** (Migration 5) gelten nicht mehr als geprüft: gekennzeichnet
  „übernommen, nicht geprüft“, nie im Kundenportal, zählen nicht als „Freigabe aktuell“; die nächste
  Freigabe zählt nicht rückwärts (nach „3.2“ kommt „4.0“) (E-R1, Migration 7).
- **status: Folgestörung bleibt nicht stumm** — erholt sich der Eltern-Monitor und der abhängige
  bleibt gestört, kommen Alarm, Mail und Ticket nach; die Ticket-Warteschlange hält die Reihenfolge,
  ein späteres `resolved` verschluckt kein wartendes `firing` mehr (S-R1, Migration 13).
- **lookup: Befund-Tickets** — Löschen eines Eintrags meldet `resolved`, gescheiterte Meldungen
  warten in einer Outbox, Stunden- und Wochenlauf überschreiben den Ticket-Zustand nicht mehr (L-R1).
- **runbooks: Protokoll-Löschschutz** greift auch für Kunden im Papierkorb — gelöscht wird nur beim
  endgültigen Löschen (R-R1).
- **SLA nach Wiedereröffnung** (Re-Audit R2, R-T1, tickets Migration 25): Priorität, Vertrag,
  Kunde, Regeln und Massenaktion rechneten die Lösungsfrist wieder ab der Anlage und machten ein
  vom Kunden wiedereröffnetes Ticket sofort „verletzt“. Basis ist jetzt die Wiedereröffnung
  (`tickets.sla_base_at`). PATCH/Massenaktion mit Status **und** Priorität verloren die gerade
  beendete SLA-Pause — die Zeile wird nach dem Statuswechsel neu gelesen.
- **Übertragen × Storno** (R-T2): ein Storno während der Übertragung ließ einen verwaisten
  Rechnungsentwurf in lexoffice/sevDesk zurück. Jetzt Sperre „wird übertragen“ (Storno 409),
  externe Kennung wird auch nach einem Storno gespeichert und der Entwurf drüben zurückgenommen
  bzw. ein Hinweis gegeben; Storno nach unklarer Übertragung fragt settings trotzdem.
- **Kunden-Zusammenführung × Abrechnung** (R-T2): Läufe des Quellkunden ziehen zum Ziel mit;
  Nachzügler der Quelle fielen vorher aus jedem Entwurf.
- **Windows Update: Update blieb nach verpasstem Wartungsfenster für immer „wird installiert“**
  (Re-Audit R1, N7, Migration 046): ein abgelaufener oder vor der Zustellung abgebrochener
  `PATCH_INSTALL` setzt das Update jetzt zentral im Patch-Takt zurück (ausstehend, Versuch zählt
  nicht, Grund in der Zeile; zugestellt ohne Ergebnis → fehlgeschlagen) — es kommt im nächsten
  Fenster wieder. Altbestand per Migration zurückgesetzt.
- **Gesundheits-Tor: Halte- und Alarmsturm bei gestörtem Agent-Eingang** (Re-Audit R1, N5): das
  Tor kennt den Fehlalarm-Schutz — bei Eingangslücke, in der Schonfrist und vor der ersten
  Bewertung nach dem Start kein Urteil; „offline“ zählt ab „wir hören wieder zu“, stille Standorte
  sind „ohne Urteil“ — außer der Standort verstummte binnen 4 h nach einer Installation (Patch-Verdacht).
- **Gesundheits-Tor im Wartungsmodus** (Re-Audit R1, N6): für Geräte, deren Beobachtungszeit ein
  Wartungsfenster berührt, zählt das Alarm-Kriterium nicht (dort öffnen nur „immer melden“-Checks);
  gescheitert und offline zählen weiter, gesunde Geräte bleiben im Nenner.
- **doku/RMM** Long-Poll-Aufräumen und `expireStaleCommands` liefen als Seq Scan über
  `rmm_commands` (0,5–1 s je Abruf bei 864.000 Befehlen; 3.000 Agenten sättigten die Datenbank),
  jetzt Index-Scan unter 1 ms. Stündliche Verdichtung las alle Rohwerte (23 s), jetzt nur frisch
  eingegangene Stunden der letzten drei Tage über BRIN (auch nachgereichte Pakete). Agent-Inventare blieben für immer `pending`. Große Agent-Körper
  wurden vor Anmeldung und Ratenprüfung gelesen. Ohne `pool.on('error')` beendete eine
  abgebrochene Leerlauf-Verbindung den Prozess.
- **customers** E-Mail-Zuordnung (lookup, Portal-Kandidaten) und Tag-Filter vergleichen Umlaute
  richtig (`lower_u()` statt SQLite-`lower()`, Tiefe-Audit A4 Befund 7).
- **customers** Tag-Filter der Kundenliste wirkte erst nach der 500er-Grenze — jetzt in SQL.
- **customers** Entfernte Ansprechpartner blieben unbefristet mit allen Daten stehen (Audit-Befund
  4); Protokoll und Befunde hielten nach dem Löschen eines Kunden Namen und Adressen fest.
- **tickets/settings** Abrechnung nach Review: unklare Übertragung (Zeitüberschreitung, 5xx) sucht
  vor einer Wiederholung nach der Laufnummer; Positionen gehen centgenau hinaus; Pauschale
  doppelt nach geändertem Periodenbeginn ausgeschlossen (Periodenfelder gesperrt, solange
  Pauschalen/Mehrstunden abgerechnet sind); Mehrstunden-Nachberechnung für Nachzügler; Zeitart-
  Umschalten ändert keine festgeschriebenen Zeiten; Vertrag mit abgerechneten Positionen nur
  archivierbar; SLA-Neuberechnung heilt keine eingetretene Verletzung; DATEV lehnt Läufe über die
  Wirtschaftsjahresgrenze ab.
- **tickets** Rechnungs-CSV bepreiste Zeit unter Stundenpaket und Flatrate mit dem Stundensatz des
  Vertrags (Doppelabrechnung); jetzt Betrag 0 „im Vertrag enthalten“, nur Einzelabrechnung
  bepreist Zeit (Tiefe-Audit A3).
- **tickets** Kunden- oder Vertragswechsel am Ticket (Bearbeiten und Massenaktion) schrieb alle
  bestehenden Zeiteinträge um, auch vergangener Perioden. Jetzt gilt der neue Kunde/Vertrag für neue
  Einträge; bestehende, nicht abgerechnete ziehen nur mit, wenn im Dialog ausdrücklich gewählt
  (`moveEntries`). Der Verlauf nennt, was mitging und was blieb.
- **tickets** Neue Tickets bekommen keinen abgelaufenen Vertrag mehr automatisch (Ablaufdatum vor
  heute); ausdrücklich gewählt bleibt es möglich.
- **tickets** `PUT /api/tickets/:id` schreibt einen Verlaufseintrag „Ticket bearbeitet“ mit den
  geänderten Feldern (Kunde, Vertrag, Titel, Beschreibung, Kategorie, Melder, Fälligkeit).
- **doku/RMM** Ankreuzfelder in Skript-, Geräte-, Benachrichtigungs-, Patch- und Werkzeugansichten
  nutzten noch `label.checkbox` statt des zentralen `label.check` (Bauregel 23).
- **status** Verfügbarkeit/SLA: `compact()` addierte stündlich den ganzen 30-Tage-Rohbestand erneut
  auf die Stundenwerte, und ein SLA-Bericht für einen vergangenen Zeitraum las nur die noch
  vorhandenen Rohzeilen. Jetzt mit Wasserstand (`meta.compacted_until`); Migration 10 repariert die
  Stundenwerte (neu aufgebaut bzw. normiert). Tagesbalken der Statusseite zählten Rohzeilen doppelt.
- **status** `from-device` legte Ping-Monitore auf private LAN-IPs an (dauerhaft „gestört") — jetzt
  422 mit Hinweis auf den RMM-Agenten; Dubletten bei `from-device`/`from-lookup` je Kunde statt
  kundenübergreifend. Statusseite ohne Kunde zeigte fremde Wartungsfenster (`null === null`),
  Monitore anderer Kunden ließen sich auf eine Kundenseite legen. Unbekannte/Papierkorb-Kunden und
  -Monitore in Formularen gaben 500 bzw. wurden angenommen; Updates von Störungsmeldungen prüften
  den Papierkorb nicht. Löschen von Kanälen, Regeln und Wartungsfenstern ohne Rückfrage, app-eigene
  Kopie des Bestätigungsdialogs entfernt. Gelöschte Monitore stehen im Änderungslog.
- **lookup** „Dauerhaft überwachen" startete zusätzlich den teuren Gesamt-Check-Bericht, der Link
  „In status überwacht" warf einen TypeError. Watchlist-Einträge wurden ohne Rückfrage gelöscht,
  Fehler verschluckt; DELETE prüfte den Papierkorb nicht, `customerCentralId` wurde ungeprüft
  übernommen. PDF-Zeit in Europe/Berlin.
- **go** CSV-Export ohne Schutz vor Formel-Injektion; `PUT /api/settings` ohne Rechteprüfung;
  Statistik-Routen gaben `err.message` zurück; Upload-Datei wurde vor dem DB-Delete entfernt;
  `customer_central_id` ungeprüft, PATCH/Archiv/Löschen ohne Papierkorb-Prüfung; jeder
  Insert-Fehler bei Mailing-Empfängern hieß „Bereits vorhanden", echte Dubletten wurden doppelt
  angelegt.
- **remote/doku/caddy** Fernsteuerung (MeshCentral) war samt Login-Formular des Admin-Dienstkontos
  ohne SSO öffentlich erreichbar (Tiefen-Audit A2, Paket A1, Sofortteil). `remote.<domain>` liegt
  jetzt hinter Authentik (neue Anwendung `remote`, Richtlinie wie doku) und danach hinter
  `GET /api/remote/gate` in doku, das das Recht „Fernsteuerung (Remote Desktop)“ aus dem
  Rollen-Katalog prüft. Öffentlich bleiben nur die Agent-Pfade (`agent.ashx`, `meshrelay.ashx`,
  `devicefile.ashx`, `agenttransfer.ashx`, `agentdownload.ashx`, `meshagents?id=…`); die Agenten
  bleiben verbunden. Das Login-Token aus doku gilt 5 statt 60 Minuten und nur einmal; `?login=`,
  `?auth=`, `?rauth=` stehen nicht mehr im Caddy-Zugriffsprotokoll. `scripts/remote-setup.sh`
  braucht kein Kennwort des Dienstkontos mehr (meshctrl `--loginkey`). Tests:
  `doku/remote-routes.test.js`, `scripts/test/remote-edge.test.js`.
- **doku** Ein ungültiges Datum (`2026-02-30`) in Ablaufdatum oder Garantie legte Fristen,
  Kundenliste, Kunden-Dashboard und Cockpit für alle Kunden mit einem 500er lahm; jetzt beim
  Speichern abgelehnt und in den Abfragen übergangen. `PUT …/network-overview` löschte fehlende
  Felder samt Domänen-Admin-Passwort. Massenlöschen meldet Teilerfolge statt still abzubrechen.
- **doku** RMM: Alarme öffnen sich wieder, wenn der Fehler nach abgelaufener Unterdrückung oder
  nach manuellem Auflösen weiter besteht (vorher erst nach einer Erholung); dasselbe in der
  SNMP-Schleife, die beim Auflösen jetzt auch einen Verlaufseintrag schreibt und einen USV-Alarm
  nicht mehr schließt, nur weil das Gerät gerade nicht antwortet.
- **doku** RMM: Ein Check mit kundeneigenem Behebungsskript lässt sich nicht mehr auf einen anderen
  Kunden oder „alle Kunden“ umstellen (klare Meldung, Behebung zuerst entfernen); zusätzlich reiht
  `command-queue` kein kundeneigenes Skript auf dem Gerät eines anderen Kunden ein.
- **customers** Die interne API konnte Portal und Portalzugang ohne Recht vergeben; sie lehnt das
  jetzt ab. Die Adresse eines Portal-Kontakts ändert nur `customers.portal`, danach enden alle
  Portal-Sitzungen und die alte Adresse bekommt einen Hinweis. Zusammenführen entzieht den
  Kontakten der Quelle den Portalzugang. Das Protokoll nennt Portalzugang-Änderungen.
- **tickets** Mail-Eingang: „dieselbe Domain wie ein Kontakt“ gilt nicht mehr für Freemail;
  eine Antwort mit nicht authentifiziertem Absender hängt nur markiert an, ohne Statuswirkung.
  Ein im Portal verborgenes Ticket zeigt auch der Statuslink nicht.
- **tickets/portal** Absender im Portal: „Sie“ nur für den lesenden Kontakt, Kollegen mit Namen,
  Mail-Dritte als „Weitere Person“ statt unter dem Namen des Melders.
- **portal** Upload-Tagesbudget erst nach Annahme gebucht; `/api/public-config` zwischengespeichert
  und gebremst; Anhänge gestreamt; Anmeldung bucht das Adress-Kontingent nur für bekannte Adressen
  und bremst IPv4 zusätzlich je /24.
- **doku** `DOKU_ENCRYPTION_KEYS_RETIRED` wurde nie an den Container durchgereicht (fehlte in
  `docker-compose.yml` und `.env.example`). Eine Rotation des doku-Schlüssels hätte alle alten
  Werte unlesbar gemacht. Jetzt als `${DOKU_ENCRYPTION_KEYS_RETIRED:-}` ergänzt.
- **know** (Tiefen-Audit A5): CSV-/KI-Import umging die Eingabeprüfung und setzte nie die
  Kunden-ID; Snapshot und Änderung liefen nicht in einer Transaktion; Löschen/Anhang-Entfernen
  löschten Dateien vor der Datenbankzeile; Umlaute in Anhang-Dateinamen; Hilfreich-Feedback ohne
  Mengenbremse; Assistenten-Protokoll ohne Löschfrist (jetzt 180 Tage bis zur Anonymisierung);
  Wissensportal zeigte Titel von Einträgen eines Kunden im Papierkorb; Datei ohne Endung wurde als
  CSV importiert.
- **runbooks** (Tiefen-Audit A5): Cockpit-Zahlen für Kunden im Papierkorb und mit abgebrochenen
  Durchläufen im Nenner; Nachweis-Links mit `javascript:`/`data:` wurden angenommen; Kopfdaten
  fremder Durchläufe, Zeitpläne und Regeln änderten sich ohne Protokoll.
- **emergency** (Tiefen-Audit A5): Hinweis „neue Daten in doku“ verschwand nach einer
  Teilübernahme; Deep-Links fest auf `emergency.<DOMAIN>` statt `PUBLIC_BASE_URL`; Kommentar zum
  Papierkorb-Verhalten widersprach dem Code.
- **portal/tickets/customers/settings**: 13 Befunde eines Opus-Sicherheitsreviews von Kundenportal
  Schritt 3+4 behoben — Speicher-DoS über Uploads (Multer-Grenzen, Content-Length-Vorabprüfung,
  Upload-Semaphor je Sitzung, Caddy `request_body`-Grenze), `/t/`-Absenderanzeige verwechselte
  Portal-Antworten nie mehr mit Mitarbeiterantworten, Mail-Eingang ordnet einen Ansprechpartner nur
  noch bei bestätigtem Absender (DMARC/DKIM) automatisch zu und hängt eine Antwort nur noch bei
  zugehörigem Absender an ein bestehendes Ticket, Ticket-Anhänge fehlten in der Portal-
  Detailansicht, Dateinamen mit Umlauten kamen verstümmelt an, drei statt einem gemeinsamen
  internen Geheimnis für Portal-Verwaltung/Benachrichtigung/Einladung, Portal-Link/Hinweismail nur
  noch bei Zugang und sichtbarem Ticket, Portal-Kommentare in der Mitarbeiter-Oberfläche jetzt mit
  Wort „über Kundenportal" gekennzeichnet, DSGVO-Purge räumt jetzt auch beim endgültigen Löschen
  eines Kunden und versucht fehlgeschlagene Versuche erneut, Uploads bekommen eine Magic-Bytes-
  Inhaltsprüfung samt Warnhinweis bei riskanten, vom Kunden hochgeladenen Formaten, Kontingente
  werden erst nach erfolgreicher Annahme verbucht, `PATCH /api/attachments/:id` hat jetzt dieselbe
  Rechteprüfung wie das Löschen. Details `docs/superpowers/specs/2026-09-24-kundenportal-design.md`
  §12. Neue Umgebungsvariablen `PORTAL_ADMIN_SECRET`, `PORTAL_NOTIFY_SECRET`, `PORTAL_INVITE_SECRET`.
- **tickets** (Nachrunde 2026-09-24, „keine doppelte Mail"): schreibt ein Techniker einem
  Portal-Kontakt mit Zugang die klassische „An Melder senden"-Mail, geht künftig genau EINE Mail
  statt zwei — die Antwortmail trägt jetzt selbst den Kundenportal-Link statt des öffentlichen
  Statuslinks (`contactLinkFor()`, wie bei den Vorlagenmails), der separate Portal-Hinweis über
  settings entfällt für diesen Fall. Antwortet der Techniker nur im Portal/als Kommentar (kein
  Mailversand), bleibt der Hinweis wie bisher der einzige Weg.
- **tickets**: Magic-Bytes-Inhaltsprüfung (bisher nur beim Kundenportal-Upload) jetzt auch bei
  Mitarbeiter-Uploads am Ticket (Ablehnung mit verständlicher Meldung statt stiller Übernahme)
  und beim Mail-Eingang (ein inhaltlich nicht passender Anhang fällt weg, ohne die Mail zu
  verwerfen — Hinweis dazu im Ticketverlauf statt stiller Verwerfung).
- **tickets**: Massenaktions-/Regel-Fallbackliste für „Quelle" kannte „Kundenportal" nicht.

### Geändert
- doku: PDF-Tabellen ohne versetzte Kopfzeilen, Überschriften wieder am linken Rand.
- labels: „Aus doku übernehmen" stellt eine unpassende Etikettenart selbst auf „Gerätename" um.
- Logo-Vorschau in Einstellungen und Kundenakte: leer im Theme, weißes „Papier" nur mit Logo.

### Behoben
Tiefen-Audit A7 (kleine Apps, Dashboard, Shell), Paket `kleine-bugs`:
- **pass**: der letzte Abruf bzw. zehn falsche Passphrasen löschten die Zeile ersatzlos — nur noch
  das Chiffrat wird entfernt, „Meine Links" zeigt den Abruf/die Zerstörung als Nachweis bis zum
  Ablauf. „Widerrufen" fragt jetzt nach und zeigt Fehler an. `isAdmin` erlaubt zusätzlich die
  Gruppe `pass-admins`.
- **profile**: PLZ und Telefon wurden nur auf Länge geprüft (kaputte Werte landeten im vCard-QR);
  jetzt mit Format-Prüfung und sichtbarer Fehlermeldung. Hinweistext, dass Adresse/Telefon
  freiwillig sind und nirgendwo sonst gelesen werden.
- **dashboard**: zwei komplette Fan-outs pro Tab und Minute (alles + „meine Arbeit") wurden zu
  einem; Polling pausiert jetzt vollständig im Hintergrund-Tab (`visibilitychange`) statt nur den
  Callback zu no-oppen.
- **sites-admin**: `loadRegistry` schluckte Lese-/Parse-Fehler und lieferte `{}` — der nächste
  Schreibvorgang hätte alle Kundenwebsites bis auf eine gelöscht. Wirft jetzt bei einer kaputten
  Registry, statt einen leeren Anfangszustand vorzutäuschen; alle schreibenden Routen laufen über
  eine Warteschlange (Sperre gegen parallele Schreiber); die Domain-Prüfung schreibt nach dem
  DNS-Warten nicht mehr den alten, vor dem Warten geladenen Stand zurück.
- **convert**: qpdf-Passwörter standen in argv (sichtbar in `/proc/<pid>/cmdline`) — laufen jetzt
  über eine `@Argumentdatei` (0600). `/api/pdf/*` und `/api/images/*` bekommen ein
  Gesamtgrößen-Limit (300 MB) vor dem Puffern sowie ein Nebenläufigkeits- und Minutenlimit
  (`merge`/`from-images` erlaubten bis zu 3-5 GB RAM je Anfrage ohne jedes Limit).
- **speak**: der Temp-Sweep konnte den Prozess durch eine unbehandelte Ausnahme beenden
  (`fs.statSync`/`unlinkSync` ohne try/catch, wenn eine Datei zwischen `readdirSync` und dem
  eigentlichen Löschen verschwand). Bibliothekseinträge landen beim Löschen jetzt für 30 Tage in
  einem Papierkorb statt Zeile und WAV-Datei sofort zu entfernen.
- **labels**: eine CSV über 200 Zeilen bzw. ungültige Zeilen wurden lautlos gekürzt/übersprungen —
  `parse-csv` und die Etiketten-Erzeugung melden jetzt `totalRows`/`truncated`/`skipped`
  (Antwort-Header `X-Labels-Count`/`X-Labels-Skipped`), die Oberfläche warnt entsprechend.
  „Vorlage löschen" fragt jetzt nach und prüft die Antwort, statt „gelöscht" auch bei einem Fehler
  zu melden.
- **share**: Listen-Aktionen (widerrufen/wiederherstellen/purge/verlängern/sperren/Datei löschen/
  gesehen) liefen ohne Fehlerbehandlung; „endgültig löschen", „Datei löschen" und „Sperren" fragen
  jetzt zusätzlich nach. Download-Zählung auf einem Einmal-Link war eine TOCTOU-Lücke (zwei
  gleichzeitige Anfragen konnten beide durchkommen) und zählte schon vor dem Senden (ein
  abgebrochener Download verbrauchte den Link) — beide behoben (Reservierung atomar mit der
  Prüfung, Freigabe bei Verbindungsabbruch). Freigabe-Cookies (`grants`) wurden nie aufgeräumt und
  blieben nach einem Passwortwechsel/Sperren bis zu 6 Stunden gültig.

UX-Tiefe-Runde 2026-09-26, Paket `ux-tiefe`:
- Fehlendes Firmen-/Kundenlogo antwortet mit 204 statt 404 (`/api/branding/company-logo`,
  `/api/branding/customer-logo/:id` — `lib/stack-branding.js` in customers/doku/tickets/know/
  lookup/status/runbooks/emergency/portal — sowie portal `/logo/it` und `/logo/kunde`): kein
  Logo ist der Normalfall, kein Fehler, und 404 erzeugte bei jedem Laden unnötigen Konsolen-Lärm.
- **shared/assistant-widget.js** fragt per OPTIONS nur noch nach, wenn die Seite es per
  `<meta name="stack-assistant" content="on">` selbst ankündigt (bisher nur doku und tickets, die
  einzigen mit echtem `POST /api/assistant/interpret`) — vorher erzeugte die Sonde auf jeder
  anderen Seite ohne Assistant-Backend einen Konsolen-404.
- **tickets** `public/styles.css`: doppelte `.th-sort`/`.select-cell`/`.bulk-bar`-Regeln entfernt,
  die seit 2026-09-26 zentral in `shared/tokens.css` stehen.

Gutachten-Befunde 2026-09-26 (Review-Nachträge):
- **Off-Site-Backup** (`scripts/backup-offsite.sh`, neu): ein Rechner außerhalb des VPS holt das
  jüngste vollständige Nachtbackup GPG-verschlüsselt ab (öffentlicher Schlüssel, `prepare`),
  erzwungener SSH-Befehl (`prepare`/`get`/`confirm`), Hash-Bestätigung, Marker `last-confirmed`;
  `backup.sh` legt `.complete` ab und schreibt eine WARNUNG, wenn die letzte bestätigte Abholung
  älter als 3 Tage ist. Details [betrieb/backup.md](betrieb/backup.md). Damit ist die seit
  2026-09-14 offene Off-Site-Lücke geschlossen; als nächster Ausbauschritt bleibt eine zweite,
  unabhängige Kopie (z. B. Storage Box) neben dem ersten Abholrechner.
- **Caddy**: Tokens im Pfad öffentlicher Links (`/d /u /s /share /f /t /h /p`) im Zugriffslog und
  im Referer auf 4 Zeichen gekürzt statt im Klartext mitgeloggt; Query-Schlüssel wie bisher
  vollständig geschwärzt.
- **settings/Rechte-Katalog**: `doku.secrets`, `doku.secrets-edit` und `doku.export` sind kein
  Standardrecht mehr — wer ohne eigene Rolle in doku landet, sieht keine Zugangsdaten und kann
  nicht exportieren. Die Vorlagen Techniker und Techniker mit RMM-Vollzugriff bekommen alle drei
  ausdrücklich zurück, Werkstatt nur die beiden Passwortrechte (`settings/lib/roles.js`); Details
  [betrieb/rechte.md](betrieb/rechte.md).
- **doku**: der Assistent behält mit geöffnetem Kunden nur noch die Namen aller Kunden (keine
  Schränke, Geräte, Ports oder Verbindungen fremder Kunden mehr in der Anfrage), damit eine Frage
  zu einem anderen Kunden nicht auf dem gerade geöffneten landet.

### Behoben
- **convert: /api/contacts/convert ohne Ratenlimit** (Härtung Welle 2, Paket w2-klein, kleiner
  Fund nebenbei): diese Route parst eine hochgeladene Excel-/CSV-Datei (bis 20 MB, echte
  CPU-Arbeit) und war die einzige Konvertierungsroute ohne `uploadLimit` — vermutlich älter als
  der A7-Audit-Umbau (Ressourcen absichern) und dabei nicht mit angefasst. Jetzt wie
  `/api/upload` gedrosselt (30/Minute je Nutzer).

## [v2026.09] — 2026-09-24

Erster Versions-Tag. Er umfasst alles bis zu diesem Tag, also auch die datierten Abschnitte
darunter.

### Hinzugefügt
- **settings** (neu): zentrales Einstellungen-Portal — Firmendaten, E-Mail-Konnektor (SMTP/IMAP
  oder Microsoft 365) für Versand und Eingang des ganzen Stacks, Mail-Benachrichtigungen je Nutzer
  und Ereignis, Benutzer & Rechte über die Authentik-API (Einladen, Zurücksetzen, Deaktivieren),
  Werkzeuge-Reiter, Protokoll.
- **tickets**: Gruppen (Ad-hoc/Werkstatt), Mehrfachauswahl, gespeicherte Ansichten, Textvorlagen,
  Zeitmessung, Reisezeit, Materialien, Einsatzprotokoll mit Kundenunterschrift, Planung mit
  Terminen am Ticket und Wochenplan (Termine per Ziehen verschieben), Reklamation.
- **doku/RMM**: Agent 2.1–2.6 — Richtlinien, Skriptbibliothek, Jobs und Massenaktionen,
  Windows-Patchmanagement mit Ringen und Wartungsfenstern, Datei-Browser, Registry, Terminal,
  Fernsteuerung über selbst gehostetes MeshCentral, Selbstupdate mit signierten Manifesten,
  Softwarebestand mit Schwachstellen-Abgleich, SNMP, BitLocker/LAPS, Alarm-Benachrichtigungen per
  E-Mail, Teams, ntfy und Webhook.
- **doku**: wöchentlicher Fristen-Digest per Mail; **status**: Störung/Entwarnung per Mail über den
  zentralen Konnektor.
- **know**: interner Pfad `POST /api/internal/assistant`; der doku-Assistent fällt damit wirklich
  auf die Wissensdatenbank zurück (vorher immer 403).
- **docs**: Handbücher für alle Module (`docs/module/`), UI-Playbook (`docs/ui-playbook.md`),
  Versions-Tags und Auslieferung (`docs/betrieb/releases.md`, `scripts/release.sh`).

### Geändert
- Alle Apps laufen auf **Node 24** (vorher Node 20 ohne Sicherheitsupdates); better-sqlite3 12.
- **Authentik** 2026.5.7 → 2026.8.3.
- Oberfläche stackweit: gestaltete Auswahllisten und Ankreuzfelder, Vorschlagslisten für
  `<input list>`, Klappkarten, Navigation immer ausgeschrieben, Seitenbreite 1280 px,
  `redesign.css` in `tokens.css` aufgegangen.
- **go**: Aufbau nach UI-Playbook (fünf Reiter, Mehr-Menü statt zehn Reitern).
- **know/go/lookup/labels**: Datensätze inaktiver Kunden standardmäßig ausgeblendet (einblendbar),
  überall der aktuelle Kundenname nach Umbenennen oder Zusammenführen.
- **settings**: Verschlüsselung heißt „SSL/TLS"; IMAP mit Auswahl SSL/TLS, STARTTLS (erzwungen)
  oder keine.
- Mehr- und Zeilenmenüs klappen nach oben auf, wenn unten kein Platz ist (auch das
  Zeilenmenü „⋯" in doku).

### Behoben
- Sicherheitsaudit 2026-09-23 in allen Apps: CSRF-Sperren für ändernde Anfragen, SSRF-Lücken
  (status, lookup), XSS im Störungsstatus, Validierung von LLM-Ausgaben (know), Grenzen für
  Uploads und Antworten, Sicherheits-Header am Ursprung (authbrand).
- Angekreuzte Kästchen sahen seit 2026-09-23 überall leer aus; in Dialogen wurden Kästchen zu
  Balken über die ganze Breite.
- **lookup**: Spamhaus-Ablehnungscodes (127.255.255.252–255) galten als „Gelistet",
  Zeitüberschreitungen als „Sauber" — jetzt „Nicht geprüft" bzw. „Fehler".

## 2026-09-22 (doku Runde 3)

### Geändert
- **doku**: IT-Dokumentation von neun auf sechs Reiter konsolidiert (Netzwerk inkl. IP-Plan/VLANs,
  Geräte, Benutzer, Zugänge, Lizenzen & Verträge, Dokumente). Provider und Zugangsdaten sind jetzt
  ein Datensatztyp „Zugänge" mit Feld `kategorie` (Provider/Anwendung/Portal/Sonstiges); Notizen
  sind als Dokumente im Ordner „Notizen" migriert (Markdown-Aufgabenlisten, deren Kästchen jetzt
  in der Dokumentansicht anklickbar sind, `POST /api/documents/:id/task`). Alte `?tab=providers`/
  `?tab=notes`/`?tab=assets`-Aufrufe leiten auf die neuen Reiter um.
- **doku**: Tags, Datei-Anhänge, Sortierung und ein 30-Tage-Papierkorb (neue Ablage `record_trash`,
  Wiederherstellen mit derselben Kennung) gelten jetzt für alle sechs Datensatztypen statt nur für
  einen Teil davon.
- **doku**: Schränke — Gerätestammdaten (Typ/Höhe/Ports/PoE) nachträglich editierbar,
  Port-Beschriftung mit Patchliste zum Drucken, Verbindungen über Schrankgrenzen hinweg,
  Auslastungsanzeige mit Kompakt-Modus, zweiseitige Rack-↔-Inventar-Verknüpfung, Kabelliste als
  CSV/Druck.
- **doku**: die Asset-Typen „Drucker/MFP", „Firewall" und „Telefonanlage" entfallen (nur dort, wo
  kein Asset dieser Art angelegt war); fünf mitgelieferte Arten bleiben.

### Hinzugefügt
- **doku**: IP-Plan je Standort (`GET /api/locations/:id/ip-plan`), Doku-Reifegrad (Kachel auf dem
  Kunden-Dashboard, Badge in der Kundenliste, `GET /api/customers/:id/completeness`), ein
  druckbares Notfallblatt mit/ohne Passwörter (`GET /api/customers/:id/notfallblatt`, eigenes
  Mengenlimit von drei Abrufen je Minute, `Cache-Control: no-store`, jeder Abruf auditiert), eine
  Off-/Onboarding-Checkliste je Benutzer, die aus dessen Verknüpfungen ein Aufgaben-Dokument ohne
  Passwörter erzeugt (`POST /api/it-users/:id/checklist`), eine Fristen-Leiste über den Reitern
  und ein Deep-Link-Muster `?tab=<reiter>&open=<id>`.
- **doku**: Entwicklungsskripte `scripts/dev/doku-db-test.sh` (Datenbanktests gegen eine
  Wegwerf-Datenbank auf dem VPS, Spiegelbild des API-Testabschnitts in `scripts/ci.sh`) und
  `scripts/dev/doku-dev-up.sh` (laufende Entwicklungsinstanz gegen eine Wegwerf-Kopie der
  Staging-Datenbank, erreichbar per SSH-Tunnel auf `http://localhost:8099`).

### Migrationen
- doku `021_zugaenge_notizen_papierkorb.sql` (Schema: `access_credentials.kategorie`/
  `kundennummer`/`provider_legacy_id`, neue Tabelle `record_trash`, reduzierte Asset-Typen-Liste)
  plus ein separater JS-Datenschritt (`doku/data-migrations.js`), der Provider- und Notizen-Zeilen
  in Zugänge bzw. Dokumente überführt. Der Datenschritt kopiert bewusst kein Chiffrat per SQL —
  Passwörter sind an Tabelle/Kunde gebunden (AAD) und werden unter der neuen Zuordnung neu
  verschlüsselt.

### Betrieb (Hinweise für den Rollout)
- Migration 021 wird wie jede andere doku-Migration **automatisch beim Start** angewendet, keine
  Handbedienung nötig.
- Der JS-Datenschritt (Provider → Zugänge, Notizen → Dokumente) läuft **automatisch direkt danach**
  beim selben Start und ist idempotent — ein weiterer Start wirkt nicht doppelt.
- `providers`, `notes` und `note_steps` werden **nicht gelöscht**, sondern zu `providers_legacy`/
  `notes_legacy`/`note_steps_legacy` umbenannt und bleiben als Beleg stehen (Löschung frühestens
  30 Tage nach dem Rollout, eigene spätere Migration).
- Neue CI-Testdateien (siehe `scripts/ci.sh`): `doku/rack-db.test.js`, `doku/trash-db.test.js`,
  `doku/tools-db.test.js`, `doku/data-migrations.test.js`, `doku/attachments-routes.test.js`,
  `doku/lib/ip-plan.test.js`, `doku/lib/completeness.test.js`.

## 2026-09-21 (Runde 2)

### Hinzugefügt
- Neuer Dienst **customers**: zentraler Kundenstamm (Stammdaten, Ansprechpartner, Tags, Notizen,
  Cockpit mit Zahlen aus allen Modulen, Papierkorb mit automatischer endgültiger Löschung,
  Zusammenführen, CSV-Import/Export). Kundenstamm-Anbindung aller Apps (customers selbst, doku,
  tickets, runbooks, emergency, status, speak, know, go, lookup, labels): jede App hält ihre
  Kundenzeile nur noch als lokalen Cache und synchronisiert über die gemeinsame Bibliothek
  `customers-sync.js`.
- **tickets**: Tags, Kategorien, Ticket-Vorlagen, Checklisten, Anhänge, E-Mail-Eingang (IMAP),
  Antworten per E-Mail, Beobachter/Benachrichtigungen und ein Verwaltungsbereich, dazu die Stufe-2-
  Funktionen laut [docs/module/tickets.md](docs/module/tickets.md): Board (Kanban), Massenaktionen,
  Verknüpfen/Zusammenführen von Tickets, Wartungspläne (wiederkehrende Tickets), Timer/Stoppuhr,
  Berichte, PDF-Leistungsnachweis, Rechnungsexport, Statuslink für den Melder,
  Automatisierungsregeln und KI-Assistent.
- **doku**: Kundendokumente (Markdown, Ordner, Schlagworte, Versionshistorie, Vorlagen), Flexible
  Assets (frei definierbare Asset-Typen, acht mitgeliefert), Verknüpfungen (Related Items) zwischen
  Geräten/Assets/Zugangsdaten/Lizenzen/Dokumenten/Standorten/Benutzern, Ablauf-Dashboard (`#/ablauf`
  über Assets, Lizenzen und fällige Zugangsdaten-Erneuerungen) und die Erneuerungs-Erinnerung für
  Zugangsdaten.

### Geändert
- **go** liest Kunden künftig aus dem zentralen Kundenstamm statt aus doku.
- **doku**: die frühere Seite `#/lizenzen-ablauf` leitet auf `#/ablauf?tage=60&art=license` weiter.
- **tickets**: der Sammelkunde „Unzugeordnet" bleibt lokal normal nutzbar (Ziel für nicht
  zuordenbare E-Mails), wird im Kundenstamm nach der Übernahme aber als „inaktiv" geführt, damit er
  in den Auswahlfeldern anderer Apps nicht auftaucht.

### Migrationen
- doku `014_documents.sql` (Kundendokumente), `015_assets_relations.sql` (Flexible Assets,
  Verknüpfungen), `016_central_customers.sql` (Kundenstamm-Anbindung, additive Spalten).

### Umgebungsvariablen
- Neu: `CUSTOMERS_URL`, `CUSTOMERS_INTERNAL_SECRET`, `CUSTOMERS_PUBLIC_URL`/`CUSTOMERS_DATA_DIR`
  (je nach App) in allen angebundenen Apps; `TICKETS_IMAP_HOST`/`_PORT`/`_USER`/`_PASS`/`_SECURE`/
  `_FOLDER` für den E-Mail-Eingang von tickets; `ANTHROPIC_API_KEY` zusätzlich für tickets
  (KI-Assistent).

## 2026-09-21

### Hinzugefügt
- Modul **tickets**: Service Desk mit SLA, Zeiterfassung, Wartungsverträgen mit Stundenkontingent,
  Leistungsnachweis (CSV/Druck) und öffentlichem Kunden-Meldeformular `/f/<token>`.
- Modul **runbooks**: versionierte Prozessvorlagen, Durchläufe mit Pflichtschritten, Notizen und
  druckbarem Nachweis.
- Modul **emergency**: IT-Notfallhandbuch und Notfallkarte (A4 / DIN lang) je Kunde mit
  Vollständigkeits-Prüfliste und Änderungsprotokoll.
- Root-`README.md` mit Modulliste, Installation, Dokumentations-Wegweiser und Aufbau.
- Modul-Handbücher unter `docs/module/` (tickets, runbooks, emergency) mit Index; Produktübersicht
  `docs/produkt/modul-uebersicht.md`; dieser Changelog.
- `SHARE_SMTP_*` wird von `.env.example` über `docker-compose.yml` bis in den Installer
  durchgereicht und ist in `installation.md` dokumentiert (vorher nur im Code vorhanden).
- `no-new-privileges:true` als `security_opt` für die App-Container in `docker-compose.yml`.

### Geändert
- Access-Control-Blueprint deckt jetzt alle Apps ab (zusätzlich go, status, labels, tickets,
  runbooks, emergency); Policies für status, labels, tickets, runbooks, emergency stehen auf
  `return True` und lassen sich per Kommentar-Muster auf Gruppenprüfung umstellen.
- Kundensites (`*.sites.<domain>`) bekommen kein `X-Robots-Tag: noindex` mehr — eigenes
  Caddy-Snippet `hardening_public` für öffentliche Websites.
- Authentik erhält `AUTHENTIK_LISTEN__TRUSTED_PROXY_CIDRS` (Docker-Netz) und Caddy
  `trusted_proxies private_ranges`, damit Client-IPs im Brute-Force-Schutz stimmen.
- Installer legt `/opt/client-sites` (und `-staging`) mit Besitzer uid 1000 an, damit
  `sites-admin` dort schreiben kann; `scripts/backup-scope.sh` sichert das Verzeichnis mit.
- `installation.md`: Dienste-Tabelle um tickets, runbooks, emergency ergänzt; Gruppenabschnitt
  beschreibt die offenen Apps und die vorbereiteten `tool-*`-Gruppen.

### Sicherheit
- **sites**: Fehlversuchs-Drossel für Site-Passwörter, Passwortprüfung mit asynchronem scrypt
  (kein blockierender Event-Loop), Mindestlänge 12 Zeichen in `sites-admin`, Slug-Prüfung vor dem
  Registry-Zugriff gegen Prototyp-Schlüssel (`__proto__`), `Cache-Control: private, no-store`
  für passwortgeschützte Inhalte.
- **status**: Webhook-Ziele laufen durch denselben SSRF-Schutz wie Monitor-Ziele (keine privaten,
  Loopback- oder Link-Local-Adressen, DNS-Pinning beim Versand, Timeout); auf SMTP-Port 587 wird
  STARTTLS erzwungen (`STATUS_SMTP_ALLOW_PLAIN=true` nur für interne Relays); Fehlermeldungen an
  Clients werden gefiltert (`lib/errors.js`, interne Details nur ins Log).
- **Installer/Backup/Staging**: Datenbank-Passwörter stehen nicht mehr in `argv` von
  `docker exec`/`docker run` (kein `-e PGPASSWORD=<wert>`), psql läuft im Container über den
  Unix-Socket, `lib.sh` schaltet Statement-Logging bei Rollenanlage aus; Installer-Tests prüfen das.

## 2026-09-19

### Hinzugefügt
- **status**: Domain-Monitoring mit den Monitor-Typen Blacklist, Domain-Ablauf, E-Mail-Sicherheit
  (SPF/DKIM/DMARC), DNS-Änderung und SMTP; Warn-Alarm als zweite Stufe neben dem Fehleralarm.

### Geändert
- **lookup** verweist für dauerhafte Überwachung auf status statt eigene Watchlist-Funktionen
  auszubauen.

## 2026-09-18

### Hinzugefügt
- Whitelabel: Domain, Markenname, Wortmarke und Slogan kommen aus `.env`; Designsystem und
  Shared-Assets relativ unter `/shared/`; Branding-Overlay (`shared/branding/`) für Logo, Favicon
  und Akzentfarbe; keine App kennt mehr einen festen Hostnamen.
- Demo-Seeds (`seed-demo.js`, `--dry-run`/`--help`) für doku, know, go, status, share, speak,
  lookup, labels mit drei fiktiven Kunden; `scripts/demo/seed-all.sh`.
- Installer `install.sh` (`--check`, interaktiv oder per Flags, `--demo`) und `update.sh`;
  Kundendoku `docs/betrieb/installation.md`; Installer-Funktionstests.
- Authentik-Blueprints vollständig: Provider mit Property-Mappings, Anwendungen, Outpost-Liste
  für alle 13 Apps, `redirect_uris`, Auth-Hardening (Brute-Force-Sperre), Branding ohne
  `data:`-URIs.

### Behoben
- Outpost-Blueprint enthält alle Proxy-Provider (Neuanwendung warf go/status/labels/profile/sites
  aus dem Outpost); Auth-Hardening-Bindung über policy+order statt Flow-pk; doku-Seed überschrieb
  Kundennotizen; go-Seed fehlte im Image.

## 2026-09-17

### Hinzugefügt
- **sites**: Hosting statischer Kundenwebsites unter `*.sites.<domain>` (Wildcard und On-Demand-TLS)
  und **sites-admin** als SSO-geschützte Verwaltungsoberfläche.
- Website-Produktionsschema mit festen `site-*`-Agenten und Starter-Vorlage unter `sites/`.

### Behoben
- **share**: Chunk-Upload lief in den öffentlichen Schreib-Rate-Limiter.
- **pass**: Einmal-Link auch ohne SSO-Sitzung abrufbar.
- **speak**: ElevenLabs im Free-Tarif nutzbar (vorgefertigte Stimmen per API).
- Caddy fehlte `SITES_ADMIN_INTERNAL_SECRET`.

## 2026-09-16

### Hinzugefügt
- Produktivstand unter Versionskontrolle (Git, privates Remote); Lockfiles für profile, status
  und labels — jeder Build reproduzierbar.
- CI (`scripts/ci.sh`): Tests aller Apps, Builds, Caddyfile-Prüfung, Migrationsprüfsummen und
  Backup-Umfang laufen als Pre-Push-Hook.
- Staging-Umgebung auf demselben Host (Overlay, `deploy.sh` → prüfen → `promote.sh`), Doku dazu.
- Große Ausbaustufen: status (Neubau als Monitoring mit Heartbeats, Alarmen, Wartung, öffentlichen
  Seiten, SLA-Berichten), know (Volltextsuche, Versionen, Review-Zyklus, Mandanten, Freigabelink),
  lookup (TLS-Tiefenprüfung, E-Mail-Sicherheit, HTTP-Score, Propagation, Batch, PDF), labels
  (Formate, Barcodes, PNG/ZPL, Vorlagen), convert (Dokumente, PDF, OCR, Zertifikate, .msg), share
  (Dateiaustausch mit Upload-Anfragen), pass (Einmal-Link als Node-Dienst, Übergabe-Zettel),
  speak (Ansagen-Studio); doku: RMM-Übersicht, Agent 2.0.2, Papierkorb, OpenAPI-Vertrag.

### Sicherheit
- Sicherheitsaudit (`docs/sicherheit-audit-2026-09-16.md`): Zugriffsprotokoll für alle Hosts,
  Identitätsfilter auch an der Staging-Kante, Backups nur für root lesbar, Dateifilter/Bremsen/
  Fehlerbehandlung an den öffentlichen Rändern, doku: Enrollment-Token und Agenten-Identität nur
  mit Recht abrufbar, falscher Schlüssel löscht keine Passwörter mehr.
- Backup sichert vier bisher vergessene Volumes und die Datenbank-Rollen mit; monatlicher
  automatischer Restore-Test.
