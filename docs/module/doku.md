# doku — Kundendokumentation und CMDB

## Zweck

doku ist die Wissensablage über die Netze der Kunden: was steht wo, wie hängt es zusammen, womit
meldet man sich an, wann läuft es ab. Vergleichbar mit Hudu oder IT Glue, plus Serverschrank-Plan
und RMM-Anbindung. Jeder Datensatz gehört genau einem Kunden; Passwortfelder liegen
feldverschlüsselt in der Datenbank (AES-256-GCM, siehe `doku/crypto-fields.js`), und jede
schreibende Aktion steht im Änderungsverlauf.

**Achtung, echte Daten:** seit dem 14.09.2026 stehen in der Produktionsinstanz echte
Kundenzugangsdaten und Netztopologien. Änderungen an Verschlüsselung, Migrationen sowie Lösch- und
Exportpfaden brauchen entsprechende Sorgfalt.

## Für wen

- **Technik und Service Desk**: nachschlagen, dokumentieren, Geräte und Zugangsdaten pflegen.
- **Azubis / Externe**: Gruppe `doku-no-secrets` — sieht alles außer Passwörtern (Dokumente
  vollständig, siehe unten).
- **Nur-Lesen**: Gruppe `doku-readonly` — jede schreibende Anfrage endet mit 403.
- **Administration**: Gruppe `admins`, Superuser für alles; dazu `rmm-operator` und `rmm-admin`
  für die Agentenverwaltung.

Die vollständige Rechtematrix steht in [docs/betrieb/rechte.md](../betrieb/rechte.md), die Quelle
der Wahrheit ist `doku/permissions.js`.

## Bereiche

| Bereich | Pfad in der Oberfläche | Was darin steht |
|---|---|---|
| Kundenliste | `#/kunden` | alle Kunden mit Risikozeile (nicht erreichbare Agenten, offene Alarme, Abläufe, offene Vorschläge) und letzter Aktivität, darunter der Bestand; ein Suchfeld für Kundenfilter **und** Volltextsuche, im Kundenstamm inaktive Kunden ein-/ausblendbar |
| **Verwaltung** | `#/verwaltung` | Papierkorb, Abgleich mit dem Kundenstamm, Asset-Typen, Änderungsverlauf |
| **Papierkorb** | `#/verwaltung/papierkorb` | gelöschte Kunden 30 Tage lang zurückholen (nur `admins`) |
| **Abgleich** | `#/verwaltung/abgleich` | nicht übernommene Kunden, Zusammenführungen des Kundenstamms mit Datenbestand, Übernahme mit Vorschau |
| Kunden-Dashboard | `#/kunden/:id` | Kennzahlen, offene Alerts, ablaufende Lizenzen, letzte Änderungen |
| **Dokumente** | `#/kunden/:id/dokumente` | Fließtext-Dokumente mit Ordnern, Schlagworten, Versionshistorie |
| **Assets** | `#/kunden/:id/assets` | frei definierbare Datensatz-Arten (Drucker, Firewall, Domain, …) |
| **Abläufe** | `#/ablauf` | alles, was demnächst abläuft — Assets und Lizenzen, über alle Kunden |
| **Asset-Typen** | `#/verwaltung/asset-typen` | Feld-Editor der Asset-Arten (nur `admins`) |
| IT-Dokumentation | `#/kunden/:id/it-doku` | Netzwerk-Übersicht je Standort, WLANs, Geräte, Benutzer, Provider, Zugangsdaten, Lizenzen, Notizen, Dokumente, Assets |
| Geräteansicht | `#/kunden/:id/geraete` | Master-Detail je Gerät: Messwerte, Inventar, Beziehungen, Verlauf |
| Schränke | `#/kunden/:id/schraenke`, `#/schrank/:id` | Höheneinheiten, Ports, Verbindungen, Patchplan, QR-Codes |
| Agenten | `#/kunden/:id/agenten` | Enrollment-Token, gemeldete Agenten, Eingangskorb, Wiederanmeldungen |
| RMM | `#/rmm`, `#/rmm/checks`, `#/rmm/gruppen` | Checks, Alerts, dynamische Gruppen, Agent-Versionen, Feature Flags |
| Änderungsverlauf | `#/verlauf`, `#/verlauf/:kunde` | wer hat was wann geändert, inklusive abgelehnter Anfragen |

## Zentraler Kundenstamm (seit 21.09.2026)

doku führt seine Kundenzeile ab jetzt nur noch als **Cache** des zentralen Kundenstamms
(`customers.<domain>`, siehe [docs/module/customers.md](customers.md)): Anlegen, Umbenennen und
Deaktivieren laufen über die dortige interne API, `doku/lib/customers-sync.js` (byte-identische
Kopie von `customers/client/customers-sync.js`) hält Nummer, Status und die zentrale Kennung lokal
nach. Ist `CUSTOMERS_INTERNAL_SECRET` nicht gesetzt, ist der Abgleich komplett aus und doku
funktioniert wie vor der Anbindung — ohne den Dienst laufen alle bestehenden Tests unverändert.

- **Kundenliste**: zeigt die Kundennummer; ein im Kundenstamm deaktivierter Kunde erscheint mit dem
  Wort „inaktiv" (nie nur per Farbe) und ist über ein Kontrollkästchen ein-/ausblendbar.
- **Kunde anbinden** (seit 22.09.2026, ersetzt „+ Neuer Kunde"): ein Kunde entsteht **immer** im
  Kundenstamm. In doku wird er nur ausgewählt und angebunden — der Dialog listet die Kunden des
  Stamms mit Nummer und dem Hinweis, ob in doku schon etwas dokumentiert ist, dazu den Link
  „Neuen Kunden im Kundenstamm anlegen" (`customers.<domain>/#/kunden/neu`).
  `POST /api/customers` antwortet ohne `CUSTOMERS_INTERNAL_SECRET` mit **503 „Kundenstamm nicht
  konfiguriert"** statt still einen rein lokalen Kunden anzulegen; der frühere lokale Rückfall ist
  weg, weil er genau die Dubletten erzeugte, die der Abgleich hinterher nicht auflösen kann.
- **Kunde bearbeiten**: nur noch der Name (plus eine rein lokale Notiz) — Anschrift und
  Ansprechpartner gehören in den Kundenstamm, ein Hinweis samt Link im Dialog sagt das.
- **Kundenakte öffnen**: Verknüpfung „Im Kundenstamm öffnen" auf dem Kunden-Dashboard führt zu
  `customers.<domain>#/kunden/<zentrale Kennung>`.
- **Papierkorb** (seit 22.09.2026 unter `#/verwaltung/papierkorb`, nicht mehr unter der
  Kundenliste): Löschen deaktiviert zusätzlich zentral (Soft-Delete im Kundenstamm); dokus eigener
  Papierkorb bleibt bestehen und ist weiterhin die verlässliche Quelle für 30-Tage-Wiederherstellung.
- **Abgleich nach einer Zusammenführung** (`#/verwaltung/abgleich`, Migration
  `019_customer_merge_reconcile.sql`): Führt der Kundenstamm zwei Kunden zusammen, hängen dokus
  Fremdschlüssel weiterhin an der ursprünglichen Zeile (kein automatisches Umbiegen bei echten
  Kundendaten). Die Quellzeile wird inaktiv gesetzt und trägt seit dem 22.09.2026 zusätzlich
  `merged_into_central_id` + `merge_seen_at` — der Befund überlebt damit einen Neustart und steht
  nicht mehr nur im Containerlog. In der Ansicht „Abgleich" steht je Befund, wie viele Datensätze
  betroffen sind; die Aktion **„Datensätze übernehmen"** zeigt vorher die Zählung je Tabelle und
  verlangt, dass der Name des Quellkunden abgetippt wird. Sie läuft in einer Transaktion, hängt
  jede Tabelle mit `customer_id` um (Tabellenliste aus dem Systemkatalog, nicht von Hand gepflegt),
  **schlüsselt zuvor jedes verschlüsselte Feld um** (die AES-GCM-AAD bindet den Kunden — ohne
  diesen Schritt wären alle Passwörter, WLAN-Schlüssel und das Domänen-Admin-Passwort des
  Quellkunden danach dauerhaft unlesbar; betroffen ist auch `wlans`, das über den Standort am
  Kunden hängt). Lässt sich auch nur ein Feld nicht entschlüsseln, bricht die Übernahme mit 409
  ab und es wird nichts verändert. Die Vorschau nennt die Zahl der umzuschlüsselnden Felder je
  Spalte. Danach werden gleichnamige Tags zusammengeführt und der Quellkunde bleibt als inaktive
  Zeile stehen. Nicht
  umgehängt werden `audit_log` (für die App-Rolle append-only und zeitpunktbezogen) und Zeilen,
  die beim Ziel kollidieren würden — ein gleichnamiges Dokument bekommt ein Suffix, eine
  kundenweite Sync-Feldregel des Ziels gewinnt. Nur `admins`.
- **Cockpit des Kundenstamms**: `GET /api/internal/customers/:centralId/summary` (Geräte,
  Standorte, offene Alarme, Dokumente, Abläufe in 90 Tagen, dazu bis zu fünf einzelne nicht
  erreichbare Agenten) und `.../devices` (Bestand ohne Zugangsdaten) — geprüft ausschließlich
  gegen `CUSTOMERS_INTERNAL_SECRET`, nie gegen doku's eigenes `INTERNAL_SECRET` (eigene, früh
  eingehängte Middleware in `doku/server.js`, Logik in `doku/central-customers.js`). Jede Kachel
  trägt ein `kind` (`count`/`alarm`/`license`/`device`), jede URL die zentrale Kunden-ID.

## Ops-Console: Fan-out-Endpunkte und Deep-Links (seit 22.09.2026)

doku beantwortet drei weitere interne Anfragen des Kundenstamms. Alle drei prüfen
ausschließlich `CUSTOMERS_INTERNAL_SECRET`, antworten bei jedem Fehlschlag mit **404** (nie 403)
und werten `X-Authentik-*` **nicht** aus — sie hängen vor der forward_auth-Strecke.

| Endpunkt | Liefert |
|---|---|
| `GET /api/internal/attention` | nicht erreichbare Agenten (kritisch > 24 h, Warnung > 1 h), offene RMM-Alarme nach Schwere, ablaufende Lizenzen und Assets (≤ 30 Tage Warnung, ≤ 7 Tage kritisch), fällige Zugangsdaten **nur als Anzahl je Kunde**, offene Sync-Vorschläge, Enrollment-Profile ohne Ablauf bzw. zum Erneuern — **nach Schwere sortiert**, damit ein kritischer Alarm nicht aus der gekappten Liste der Console fällt. Jeder Befund trägt `owner` (Vergleichswert für „Nur meine") und `ownerName` (Anzeigewert) |
| `GET /api/internal/search?q=&limit=` | dieselbe Funktion wie `GET /api/search` (`globalSearch()` in `server.js`), danach redigiert |
| `GET /api/internal/reconcile` | `{ unadopted, unadoptedNames, mergedSourcesWithData }` — die Antwort auf `refs: []` |

**Was die Console nie zu sehen bekommt** (Sicherheitsbericht 2026-09-22, Abschnitt 3.3):
Datensätze vom Typ `access_credentials` — auch nicht mit reinem Namen, denn „welche Anwendungen
betreibt dieser Kunde" ist selbst schon eine Auskunft; `machine_guid`/`smbios_uuid`/`serial`;
Chiffrate. Der Filter sitzt in `redactConsoleSearch` und wirft ein auffälliges Ergebnis
**komplett** weg, statt es zu bereinigen. Beim Attention-Befund zu Zugangsdaten steht deshalb nur
„n Einträge zur Erneuerung fällig", nie der Name der Anwendung.

**Deep-Links.** Verbindliche Konvention ist `?customer=<zentrale uuid>` (Vertrag Punkt 4). doku
liest den Parameter aus der echten Query **und** aus der Query hinter dem Hash, löst ihn über
`central_id` auf die lokale ID auf und springt auf die vorhandene Ansicht:

| Link | Öffnet |
|---|---|
| `?customer=<uuid>#/kunde` | Kunden-Dashboard |
| `?customer=<uuid>#/geraete` · `#/dokumente` · `#/assets` · `#/agenten` · `#/alarme` · `#/it-doku` | die jeweilige Ansicht des Kunden |
| `?customer=<uuid>#/zugangsdaten` | Reiter „Zugangsdaten" der IT-Dokumentation (Rechteprüfung bleibt serverseitig) |
| `?customer=<uuid>#/ablauf` | Ablauf-Dashboard, vorgefiltert |

`kunde=<lokale ID>` bleibt unverändert gültig. Eine reine Zahl in `?customer=` wird **ignoriert**
statt geraten — sie wäre eine lokale ID einer anderen App und zeigte hier auf einen fremden Kunden.
Die Auswertung steht in `doku/public/deep-link.js` (ohne DOM, geprüft von `doku/deep-link.test.js`).

### Assistent

`GET /api/assistant/profile` liefert dem Widget Titel („Dokumentations-Assistent"), Einleitung,
Beispiele und die Fähigkeiten mit Risikostufe. Neu sind zwei **lesende** Fähigkeiten:
Abhängigkeiten eines Geräts (`GET /api/general-devices/:id/relations`) und Lücken in der
Dokumentation (`GET /api/customers/:id/doku-luecken` — Geräte ohne Standort/Typ/IP, Zugangsdaten
ohne Erneuerungs-Intervall, Dokumente seit über einem Jahr unverändert, Standorte ohne Schrank).
Eine Fernwartungsaktion ist ausschließlich ein **Vorschlag** mit Risiko `critical`; ausgeführt wird
sie erst, wenn der Mensch im Widget „AUSFÜHREN" eingibt, und dann über die reguläre Route mit
Recht, Feature Flag, Dienstmodus und Mengenbremse. Der Kontext, den der Assistent sieht, enthält
weiterhin keine Zugangsdaten; der aktive Kunde der Console (`context.customer`, zentrale uuid)
begrenzt ihn auf diesen einen Kunden.

## RMM/Agent — Reifegrad (Stand 22.09.2026)

> **Pilotbetrieb, nicht freigegeben für Kundenverteilung in der Breite.**
> Der Agent ist funktional vollständig und auf echten Systemen erprobt. Zwei Voraussetzungen für
> den Regelbetrieb fehlen: die Programmdateien sind nicht signiert (Code-Signing-Zertifikat
> bestellt, nicht eingetroffen), und der Enrollment-Token wird noch im Installationspaket
> mitgeliefert. Bis beides erledigt ist, gilt: Verteilung nur an Standorte, deren
> Installationspaket wir selbst auf die Freigabe legen und nach dem Rollout wieder entfernen;
> Installationspakete nach spätestens 30 Tagen ersetzen; kein automatisches Update.

Dieselbe Aussage steht als Hinweisleiste über jedem Installationsdownload in der Oberfläche.
Einzelheiten und das Bedrohungsmodell: [docs/betrieb/agent-sicherheit.md](../betrieb/agent-sicherheit.md).

Was sich am 22.09.2026 dafür geändert hat:

- **Enrollment-Token sind Pflicht befristet**, 1 bis 90 Tage (`POST
  /api/customers/:id/enrollment-profiles` lehnt alles andere mit 400 ab). Unbefristete Zugänge gibt
  es nicht mehr; vorhandene meldet die Attention-Queue.
- **Standardweg ist das ZIP-Paket** (`/api/locations/:id/agent-paket`,
  `/api/customers/:id/agent-paket`, `/api/enrollment-profiles/:id/package`): es enthält die
  unveränderte MSI, der Token steckt im `Installieren.ps1` daneben. Die MSI mit eingebautem Token
  bleibt als Zweitweg erreichbar (Eigentümerentscheidung, bewusst nicht entfernt) — sie verliert
  nach dem nächsten `agent/build.sh` ihren Platzhalter und antwortet dann mit einem ehrlichen
  Fehler statt mit einer beschädigten Datei.
- **Massenwiderruf**: `POST /api/enrollment-profiles/:id/revoke-agents` sperrt alle Agenten eines
  Zugangs. Zwei Schritte — ohne `confirm: true` kommt nur die Vorschau („n Agenten betroffen",
  bis zu 20 Rechnernamen), mit `confirm` ist eine Begründung Pflicht und landet im Verlauf.
  Die Zustandslogik ist `revokeAgentsByProfile()` aus `doku/agent-api.js`, dieselbe Funktion wie
  bei der Abmeldung durch den Agenten.
- **Notaus sichtbar**: steht das Feature Flag `agent_commands` (Standard **an**) irgendwo auf aus,
  zeigen RMM-Überblick und Agentenliste die Leiste „Befehlsauslieferung angehalten" mit Wort und
  Zeichen. Global auszuschalten verlangt eine Bestätigung mit der Zahl der betroffenen Geräte.
- **Status `disabled`** heißt in der Agentenliste „abgemeldet (deinstalliert)" — der Agent meldet
  sich beim sauberen Abbau selbst ab; `deregistered` erscheint im Änderungsverlauf.
- **Aufgedeckte Passwörter hinterlassen eine Spur**: jeder erfolgreiche Reveal schreibt
  `secret-revealed` in den Änderungsverlauf, mit Tabelle, Feld und Kunde — **nie** mit dem Wert.
  Entprellt je Anfrage, damit eine Listenansicht eine Zeile erzeugt statt dreißig.
- **`rmm.view`** wird jetzt auch an den sechs zuvor ungeprüften Leserouten verlangt
  (`/api/agent/info`, `/api/agent/download/:kind`, `/api/customers/:id/agents`, `/api/rmm/flags`,
  `/api/agents/:id/commands`, `/api/rmm/agent-versions`). Heute ohne praktische Wirkung — jeder
  Angemeldete hat das Recht —, aber die Stelle existiert, bevor `rmm.view` je eingeschränkt wird.

**Ein gelöschter Kunde ist auch im RMM-Bereich wirklich weg** (nachgezogen 21.09.2026, Befund: ein
am 18.09.2026 gelöschter Kunde tauchte im RMM weiter auf): Agentenliste, Alerts, Checks, dynamische
Gruppen, Sync-Vorschläge und das RMM-Dashboard (`#/rmm`) schließen einen Kunden mit gesetztem
`deleted_at` aus — zentral über `doku/rmm-monitor.js`' `loadSnapshots()` (die eine Quelle für
Geräteliste, Gruppen-Mitgliedschaft und Check-Auswertung) sowie über `doku/lib/alive-customer.js`
in `doku/rmm-routes.js`. Ein Agent, dessen Kunde gelöscht ist, bekommt auf Heartbeat/Metrics/
Inventory/Commands `410 Gone` („Kunde gelöscht") statt weiter Daten anzunehmen; offene Alarme
werden beim Löschen des Kunden automatisch geschlossen (`resolved_by = 'system-customer-deleted'`).
Nach dem Wiederherstellen ist alles sofort wieder normal — keiner dieser Filter cacht etwas.

## Kundendokumente (seit 21.09.2026)

### Wofür — und wofür nicht

Eine **Notiz** ist ein Merkzettel mit Haken dran. Ein **Dokument** ist der Fließtext, den man einem
Kunden oder einem neuen Kollegen in die Hand gibt: Netzwerkübersicht, Backup-Konzept,
Wartungsvertrag, Notfall-Kontakte. Dokumente haben Ordner, Schlagworte, Verknüpfungen und eine
Versionshistorie — Notizen nicht.

> **In ein Dokument gehört kein Passwort.** Der Text liegt im Klartext in der Datenbank und ist
> volltextindiziert. Zugangsdaten gehören in den gleichnamigen Reiter, wo sie verschlüsselt liegen
> und vor `doku-no-secrets` verborgen bleiben. Die Oberfläche weist in Liste und Editor darauf hin.
> Umgekehrt heißt das: **`doku-no-secrets` darf Dokumente vollständig lesen.**

### Erste Schritte

1. **Kunde → Dokumente** (Schaltfläche auf dem Kunden-Dashboard) oder Reiter „Dokumente" in der
   IT-Dokumentation.
2. **„+ Neues Dokument"**: entweder leer oder aus einer der mitgelieferten Vorlagen
   (Netzwerkübersicht, Backup-Konzept, Wartungsvertrag & SLA, Notfall-Kontakte, Onboarding neuer
   Mitarbeiter, Standort-Beschreibung). Die Vorlage füllt Titel, Ordner und einen ausgefüllten
   Rahmen vor.
3. Der Editor öffnet sich sofort. Geschrieben wird **Markdown**: `## Abschnitt`, `- Liste`,
   `1. Nummerierung`, `**fett**`, `*kursiv*`, `` `code` ``, Tabellen mit `|`, Zitate mit `>`.
   Die Werkzeugleiste setzt das Nötige ein, `Strg`+`B` / `Strg`+`I` ebenfalls.
4. **`Strg`+`S`** speichert. Jedes Speichern mit geändertem Text erhöht die Fassung und legt eine
   Kopie in der Historie ab; die Änderungszusammenfassung ist optional und wird sonst automatisch
   erzeugt („3 Zeilen ergänzt, 1 Zeile entfernt").
5. **Verknüpfen** (linke Spalte) verbindet das Dokument mit einem Gerät, einem Rack-Gerät, einem
   Zugangsdatensatz, einer Lizenz, einem Standort oder einem anderen Dokument. Die Verknüpfung
   erscheint auch an der Gegenstelle — in der Geräte-Detailansicht steht das Dokument unter
   „Aktivität".

### Funktionen im Einzelnen

- **Ordner** als flacher Pfad, höchstens drei Ebenen (`Standorte/Ulm`). Der Baum links entsteht aus
  den tatsächlich vergebenen Pfaden; Zwischenebenen ohne eigenes Dokument erscheinen mit.
- **Schlagworte** frei vergeben, höchstens 20 je Dokument. Die Wolke links filtert.
- **Angepinnt** hebt ein Dokument in der Liste nach oben.
- **Suche** im Reiter durchsucht Titel und Volltext (Postgres-Volltext, deutsche Wortstämme —
  „Backup" findet auch „Backups"). Die globale Kopfzeilen-Suche über alle Kunden führt denselben
  Treffertyp **Dokument**.
- **Inhaltsverzeichnis** entsteht automatisch aus den Überschriften.
- **Versionshistorie** mit zeilenweisem Vergleich zweier beliebiger Fassungen. Unveränderte Bereiche
  werden zusammengefasst; jede Zeile trägt zusätzlich zur Farbe ein Zeichen (`+`, `−`, `·`).
  „Wiederherstellen" setzt eine alte Fassung als **neue** Fassung obenauf — nichts geht verloren.
- **Papierkorb**: Löschen markiert nur (`deleted_at`), wiederherstellen jederzeit möglich. Ein
  inzwischen vergebener Slug wird beim Wiederherstellen automatisch umgangen.
- **Export** als PDF (Hochformat, Überschriften, Listen, Tabellen, Zitate, Codeblöcke; Fett/Kursiv
  fallen auf Klartext zurück) und als Markdown-Datei mit Kopfangaben. **Drucken** nutzt den
  Browser-Dialog und blendet die Bedienung aus.
- **Entwurf**: der Editor sichert ungespeicherten Text im `sessionStorage` des Browsers. Er
  überlebt ein versehentliches Wegklicken innerhalb der Sitzung und verschwindet mit dem Tab — ein
  Entwurf ist kein Stand der Dokumentation und erreicht den Server nie.
- **Vorlagen** gelten für alle Kunden. Anlegen, Ändern und Löschen dürfen nur `admins`; ansehen und
  benutzen darf jeder.

### API

| Methode und Pfad | Zweck |
|---|---|
| `GET /api/customers/:id/documents` | Liste mit Ordnerbaum und Schlagworten; `?folder=`, `?tag=`, `?q=`, `?deleted=1` |
| `POST /api/customers/:id/documents` | anlegen, mit `template_id` aus einer Vorlage |
| `GET /api/documents/:id` | Dokument, Verknüpfungen, Anzahl Fassungen |
| `PATCH /api/documents/:id` | ändern; Textänderung erhöht die Fassung und schreibt die Historie |
| `DELETE /api/documents/:id` · `POST /api/documents/:id/restore` | Papierkorb |
| `GET /api/documents/:id/versions` · `GET /api/document-versions/:id` | Historie, einzelne Fassung im Volltext |
| `POST /api/documents/:id/restore-version` | alte Fassung als neue Fassung setzen |
| `GET/POST /api/documents/:id/links` · `DELETE /api/document-links/:id` | Dokumentverknüpfungen (Altbestand, siehe unten) |
| `GET /api/general-devices/:id/documents` u. a. | Gegenrichtung (auch `devices`, `access-credentials`, `licenses`, `locations`) |
| `GET /api/document-templates` · `POST` · `PATCH/:id` · `DELETE/:id` | Vorlagen (Schreiben nur `admins`) |
| `GET /api/documents/:id/export.pdf` · `export.md` | Download |

Schreibende Anfragen fallen unter die globale Schreibsperre in `doku/server.js` (`doku-readonly`
kommt nicht durch) und landen im Änderungsverlauf als Entität `document`.

## Flexible Assets (seit 21.09.2026)

### Wofür — und wofür nicht

Die IT-Dokumentation hat **feste** Datensatz-Typen mit festen Spalten: Geräte, Benutzer, Provider,
Zugangsdaten, Lizenzen. Ein Drucker mit Tonertyp, ein Microsoft-365-Tenant mit Lizenzmodell, ein
Wartungsvertrag mit Kündigungsfrist passt in keinen davon — und jede dieser Arten hätte bisher eine
eigene Migration samt Reiter und Formular gebraucht.

Ein **Asset** ist ein Datensatz, dessen Felder ein Administrator selbst festlegt. Der Typ (die
„Art") gilt für alle Kunden, die Datensätze gehören je einem Kunden. Vorbild: Flexible Assets in IT
Glue, Asset Layouts in Hudu.

> **In ein Asset gehört kein Passwort** — dieselbe Regel und derselbe Grund wie bei den Dokumenten:
> die Werte liegen im Klartext und sind volltextindiziert. Auch hier gilt umgekehrt:
> **`doku-no-secrets` darf Assets vollständig lesen.**

### Mitgeliefert

Acht Arten legt Migration `015` an (nur auf einer leeren Tabelle, ein zweiter Lauf zaubert sie nicht
zurück): **Drucker/MFP, Firewall, Microsoft-365-Tenant, Backup-Job, Domain, SSL-Zertifikat,
Wartungsvertrag, Telefonanlage**. Jede bringt mindestens ein Ablauffeld mit.

### Feldtypen

`text`, `textarea`, `number`, `date`, `checkbox`, `select` (mit Optionen), `url`, `email`,
`device_ref` (zeigt auf ein Gerät oder Rack-Gerät desselben Kunden), `document_ref` (zeigt auf ein
Dokument desselben Kunden). Je Feld: **Pflicht**, **in der Liste** (bestimmt die Tabellenspalten)
und **läuft ab** (nur bei `date` — das Feld erscheint dann im Ablauf-Dashboard).

Geprüft wird serverseitig als eigener, ablehnender Schritt **vor** dem Speichern
(`doku/assets.js`, `validateValues`): Pflicht, Typ, Auswahloption, ISO-Datum (`2026-02-30` wird
abgelehnt, nicht stillschweigend zum 2. März), `http(s)`-Adresse, E-Mail-Form, und für jeden
Verweis zusätzlich: gibt es das Ziel, und gehört es demselben Kunden?

### Bedienung

- **Kunde → Assets** oder Reiter „Assets" in der IT-Dokumentation. Links die Arten mit Zähler, dazu
  Schlagwortwolke, Suche und Papierkorb.
- Mit gewählter Art wird die Liste eine **Tabelle** aus deren Listenfeldern, und es gibt einen
  **CSV-Export** (Semikolon, BOM, Verweise als Name statt als Kennung).
- Das Formular entsteht aus der Felddefinition. Ablauffelder stehen als Wort da
  („läuft ab in 40 Tagen", „abgelaufen seit 3 Tagen") — nie nur als Farbe.
- **Löschen** legt in den Papierkorb (`deleted_at`), Wiederherstellen jederzeit.
- **Suche**: die globale Kopfzeilen-Suche kennt den Treffertyp **Asset** und findet auch über
  Feldwerte (Postgres-Volltext, deutsche Wortstämme).
- **Asset-Typen** (`#/verwaltung/asset-typen`, nur `admins`): Feld-Editor mit hinzufügen, entfernen,
  hoch/runter, Typ, Optionen und den drei Schaltern. Ein Typ, an dem Assets hängen, lässt sich
  **nicht löschen**, nur **archivieren** — dann verschwindet er aus der Auswahl und bleibt lesbar.
  Ein entferntes Feld wirft seinen Wert **nicht** weg; er bleibt in der Datenbank stehen.

## Verknüpfungen (Related Items, seit 21.09.2026)

Eine **ungerichtete** Kante zwischen zwei Dingen eines Kunden. Verknüpfbar sind: Gerät, Rack-Gerät,
Asset, Zugangsdaten, Lizenz, Dokument, Standort, Benutzer. Die Verknüpfung erscheint an **beiden**
Enden gleich; ein „von/nach" gibt es bewusst nicht, die freiwillige Beschreibung („gehört zu",
„sichert") gilt für beide Leserichtungen.

Der Baustein „Verknüpfungen" sitzt auf der **Geräte-Ansicht** (Reiter Überblick), im
**Lizenz-Dialog**, in der Seitenspalte der **Dokumentseite** und auf der **Asset-Seite**.

Die alten **`document_links`** aus Migration 014 bleiben, wo sie sind — kein Datenumzug. `GET
/api/related` blendet sie mit ein (Feld `source`), ihr Entfernen geht weiterhin an
`DELETE /api/document-links/:id`, und eine neue Kante, die dieselbe Aussage doppeln würde, wird mit
409 abgelehnt.

## Ablauf-Dashboard (`#/ablauf`, seit 21.09.2026)

Eine Liste über alle Kunden aus **drei** Quellen: den Ablauffeldern der Assets, den Ablaufdaten der
Lizenzen (dieselbe Abfrage wie `/api/licenses/expiring`, als Funktion wiederverwendet statt
abgeschrieben) und seit dem 21.09.2026 den fälligen Erneuerungen von Zugangsdaten. Filter: Zeitraum
(30/60/90/180/365 Tage), Kunde, Art (`asset`/`license`/`credential`).
Das Kunden-Dashboard trägt dazu die Kachel „Abläufe in 90 Tagen".

**Erneuerungs-Erinnerung für Zugangsdaten**: der Reiter „Zugangsdaten" trägt jetzt ein Feld
„Erneuerung alle n Tage". Wird beim Speichern ein neues Passwort mitgeschickt, setzt `doku/server.js`
automatisch `last_rotated_at = now()` — ein leer gelassenes Feld (etwa bei `doku-no-secrets`, wo das
Passwort unsichtbar bleibt) ändert daran nichts. Fällig ist eine Erneuerung, wenn
`last_rotated_at` (oder ersatzweise `created_at`, wenn noch nie rotiert wurde) plus das Intervall in
den Filterzeitraum fällt; die Zeile erscheint im Ablauf-Dashboard mit der Art „Zugangsdaten".

Die frühere Seite `#/lizenzen-ablauf` ist hier aufgegangen; der alte Hash leitet auf
`#/ablauf?tage=60&art=license` weiter.

### API

| Methode und Pfad | Zweck |
|---|---|
| `GET /api/asset-types` | Arten (mit `?archived=1` auch archivierte), Feldtypen, Symbolnamen |
| `POST /api/asset-types` · `PATCH/:id` · `DELETE/:id` | Arten pflegen (nur `admins`; Löschen nur ohne Assets) |
| `GET /api/customers/:id/assets` | Liste mit Arten (inkl. Zähler und Listenfeldern) und Schlagworten; `?type=`, `?q=`, `?tag=`, `?deleted=1` |
| `POST /api/customers/:id/assets` | anlegen |
| `GET /api/assets/:id` | Asset, Art, Ablauftermine, aufgelöste Verweise, Verknüpfungen |
| `PATCH /api/assets/:id` | ändern (nur mitgeschickte Felder) |
| `DELETE /api/assets/:id` · `POST /api/assets/:id/restore` | Papierkorb |
| `GET /api/customers/:id/assets/export.csv?type=` | CSV je Art und Kunde |
| `GET /api/ablauf?days=&customerId=&art=` | Ablauftermine aus Assets, Lizenzen und fälligen Zugangsdaten-Erneuerungen (`art=asset\|license\|credential`) |
| `GET /api/related?type=&id=` | Verknüpfungen beider Richtungen, inklusive `document_links` |
| `POST /api/relations` · `DELETE /api/relations/:id` | Verknüpfung anlegen/entfernen |

Im Änderungsverlauf stehen diese Aktionen als Entität `asset`, `asset_type` bzw. `relation`.

## Öffentliche Pfade und was sie preisgeben

- `/healthz`, `/readyz` — Betriebszustand, keine Daten.
- `/metrics` — Zählwerte für die Überwachung, keine Kundendaten.
- `/api/agent/v1/*` — die Agent-API mit eigener Authentifizierung (Bearer-Credential), siehe
  [docs/agent-api.md](../agent-api.md).

Alles Übrige liegt hinter der Authentik-Anmeldung (`tool-doku`, Superuser-Bypass) und zusätzlich
hinter der Internal-Auth-Prüfung (`X-Internal-Auth`).

## Umgebungsvariablen

| Variable | Bedeutung |
|---|---|
| `DOKU_ENCRYPTION_KEY` | Schlüssel der Feldverschlüsselung. Ohne ihn startet der Dienst nicht bereit. |
| `DOKU_ENCRYPTION_KEYS_RETIRED` | frühere Schlüssel, damit alte Werte nach einer Rotation lesbar bleiben |
| `PGHOST`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` | Datenbank |
| `DOMAIN`, `BRAND_NAME` | Whitelabel — nie im Code verdrahtet |
| `PUBLIC_BASE_URL` | feste Basisadresse für erzeugte Artefakte (QR-Codes, Installationsskripte) |
| `INTERNAL_SECRET` | Internal-Auth-Middleware |
| `CUSTOMERS_URL` | Basisadresse des zentralen Kundenstamms, Vorgabe `http://customers:3000` |
| `CUSTOMERS_INTERNAL_SECRET` | Geheimnis für den Kundenstamm-Abgleich; fehlt es, ist der Abgleich komplett aus |
| `ANTHROPIC_API_KEY` | Assistent-Widget |
| `AGENT_DIST_DIR` | Ablage der Collector-Dateien |
| `PORT` | Standard 3000 |

## Datenhaltung und Backup

Postgres-Datenbank `doku`, Anhänge im Volume unter `/app/uploads`. Beides ist im Sicherungsumfang
(`scripts/backup-scope.sh`, geprüft in der CI). Schema-Änderungen laufen ausschließlich über
`doku/migrations/NNN_*.sql`; jede Datei wird beim Start genau einmal angewendet und ist danach
**unveränderlich** — eine Prüfsummenabweichung hält den Dienst an. Die Kundendokumente stehen in
`014_documents.sql` (`documents`, `document_versions`, `document_templates`, `document_links`),
die flexiblen Assets und die Verknüpfungen in `015_assets_relations.sql` (`asset_types`, `assets`,
`relations`).

## Demo-Daten

`docker compose exec doku node seed-demo.js` legt drei frei erfundene Kunden an (Musterbau GmbH,
Zahnarztpraxis Dr. Beispiel, Kanzlei Muster & Partner) — idempotent, nur Einfügen, nie Ändern.
Darin je zwei bis drei ausgefüllte Kundendokumente mit Fassung 1 in der Historie und
Verknüpfungen auf eigene Geräte und Standorte, dazu je vier bis fünf Assets (Firewall,
Microsoft-365-Tenant, Domain, Backup-Job, bei einem Kunden ein Wartungsvertrag) und zwei
Verknüpfungen. Die **Ablaufdaten der Assets liegen relativ zum Lauf** (die Domain läuft in 40 Tagen
ab), damit die Ablauf-Ansicht in einer Vorführung immer etwas zu zeigen hat — anders als die fest
eingetragenen Lizenz-Ablaufdaten. `--dry-run` zeigt ohne Datenbank, was entstünde, `--help` erklärt
den Aufruf.

## Grenzen / nicht enthalten

- **Keine Geheimnisse in Dokumenten und Assets** — bewusst; dafür gibt es die Zugangsdaten.
- Assets haben **keine Versionshistorie** (anders als Dokumente): wer was wann geändert hat, steht
  im Änderungsverlauf, der vorherige Wert nicht. Für eine Tabellenzeile ist das die richtige Tiefe;
  ein Dokument ist Prosa und braucht mehr.
- Ein Asset-Typ kennt **keine bedingten Felder** („zeige dieses Feld nur, wenn …") und keine
  Rechnungen zwischen Feldern. Ein Formular, das sich selbst umbaut, ist eine Anwendung, kein Typ.
- Eine Verknüpfung ist **ungerichtet und ohne Bedeutung für die Anwendung**: sie beschreibt, sie
  steuert nichts. Ein Löschen des einen Endes räumt die Kante nicht ab, sie wird nur nicht mehr
  angezeigt (dieselbe Entscheidung wie bei `document_links`).
- Der Markdown-Renderer ist absichtlich klein: kein rohes HTML, keine Bilder, keine Fußnoten, keine
  Referenz-Links. Ein Kundendokument ist Fließtext, keine Webseite.
- Kein gleichzeitiges Bearbeiten durch mehrere Personen: wer zuletzt speichert, gewinnt. Die
  Versionshistorie macht den überschriebenen Stand wiederherstellbar.
- Im PDF fallen Fett, Kursiv und Inline-Code auf Klartext zurück; die Gliederung bleibt erhalten.
- Anhänge (Bilder, Dateien) hängen an Geräten und Schränken, nicht an Dokumenten.
- Ein endgültiges Löschen aus dem Papierkorb gibt es für Dokumente noch nicht; sie verschwinden
  erst mit dem Kunden.
