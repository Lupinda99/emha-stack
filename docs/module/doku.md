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
| Kundenliste | `#/kunden` | sortierbare Tabelle (Kunde, Kundennr., Doku-Stand, Geräte gesamt/offline, offene Alarme, letzte Änderung; Abläufe/Vorschläge klein unter dem Namen), Standard-Sortierung „Dringlichkeit" (`public/customer-list.js`); `.list-toolbar` mit einem Suchfeld für Kundenfilter **und** Volltextsuche, Sortierauswahl, im Kundenstamm inaktive Kunden ein-/ausblendbar. `GET /api/customer-risks` liefert dafür zusätzlich `agentsTotal` |
| Kunde (Reiter) | `#/kunden/:id` · `/geraete` · `/zugaenge` · `/it-doku?tab=…` · `/aktivitaeten` · `/alarme` · `/patching` · `/software` · `/rmm` | Seit 2026-12-23 eine Reiterreihe (siehe „Kundenseite: eine Reiterreihe“ am Ende): Überblick, Geräte (eine Liste: Doku-Geräte, „nur Agent“, „nur Schrank“ `/geraete/r<id>`; Typ-Filter, Überwachung/Tickets je Zeile; Hinweisleiste Freigeben/Neuanmeldungen/Inventar/Verknüpfungsvorschläge; Block „Agent“ mit allen Agent-Aktionen auf der Geräteseite; „Gerät anlegen“, „Importieren“ (Scan, Excel, Dubletten, Typen aus MAC), Ankreuzfelder + Sammelaktionen (Etiketten, Standort, Tags, Papierkorb), Suche `?q=`; Bearbeiten/Standort auf der Geräteseite; Compliance-Bericht unter `/geraete/bericht`), Zugänge, Netzwerk, Standorte & Schränke, Benutzer, Microsoft 365, Lizenzen, Assets, Dokumente, Aktivitäten, Alarme (Offen/Vorfälle/Erledigt, dieselbe Arbeitsliste wie RMM › Alarme, fest auf den Kunden), **RMM-Einstellungen** (Richtlinie, Standorte, Geräte mit eigener Richtlinie, Agent installieren, Agenten mit Aktionen und Inventar, Windows Update, Software-Updates (WinGet), Wartungsfenster, Notaus des Kunden, Bedenkzeit, „Nur für diesen Kunden“ → Konfiguration mit `?kunde=`) |
| Einzelnes Dokument/Asset | `#/kunden/:id/dokumente/:did`, `#/kunden/:id/assets/:aid` | bleiben verlinkbar; Listen sind die Reiter Dokumente und Assets |
| Schrank | `#/schrank/:id` (`?seite=hinten\|3d`, `?neben=<id>`, `?modus=patchen\|pruefen`, `?umstecken=<tausch>`) | Höheneinheiten, Ports, Verbindungen, Patchplan, Prüfung vor Ort, Umsteckliste, QR-Codes |
| **RMM › Lagebild** | `#/rmm` (`?ansicht=kunden` / `?ansicht=geraete`, `&zustand=`) | Kennzahlen, Bedenkzeit-Warteschlange (Abbrechen); nach Kunden; alle Geräte als EINE Liste mit Zustandsspalte/-filter (`GET /api/device-file-list-all?state=`) und Sammelaktionen |
| **RMM › Alarme** | `#/rmm/alarme` (`?ansicht=vorfaelle`, `?status=aufgeloest`), `#/rmm/vorfaelle/:id` | Offen · Vorfälle · Erledigt, ohne Kundenauswahl (Kunde → Kunde › Alarme) |
| **RMM › Globale Einstellungen** (bis 2026-09-29 „Konfiguration“) | `#/rmm/konfiguration` + `#/rmm/richtlinien`, `/checks`, `/benachrichtigungen`, `/wartung`, `/software`, `/updates`, `/skripte`, `/jobs`, `/agenten`, `/agent-versionen`, `/gruppen`, `/flags`, `/monatsberichte` | Seitenleiste ohne Kundenwähler; `?kunde=<id>` filtert auf kundeneigene Einträge; Überblick mit Einrichtungs-Leitfaden; „Richtlinie anlegen“ (Assistent mit Vorlagen aus `policies.POLICY_TEMPLATES`) für Rolle, Kunde, Standort, Gerät; Checks im Dialog; Herkunft je Wert als „geerbt von: …“ mit Link; Funktionsschalter-Notaus nur global (Kunde/Standort/Gerät beim Kunden) |
| **Fristen · Dokumentations-Einstellungen · Änderungsverlauf** | `#/fristen`, `#/einstellungen/asset-typen\|vorlagen\|fristen`, `#/verlauf(/:kunde)` (seitenweise, Filter oben), `#/ausscheiden` (Einstieg settings › Benutzer), `#/uebernahme` (aus dem Abgleich in customers) | „Datenpflege“ aufgelöst (Vereinfachung Welle 2, Paket P); alte `#/datenpflege/*`, `#/verwaltung/*`, `#/ablauf`, `#/vorlagen` leitet `nav-map.js` um, Papierkorb/Abgleich nach customers (`crossAppTarget`) |

Alte Adressen (`#/verwaltung/*`, `#/ablauf`, `#/geraete-alle`, `#/rmm/geraete`, `#/rmm/verwaltung(/kunde/:id(/agenten))`, `#/kunden/:id/agenten`, `#/kunden/:id?agent=1` …) leitet `public/nav-map.js` (`legacyRedirect`) samt Query um.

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
  Datensätze eines Kunden im Papierkorb sind auch per ID nicht erreichbar (404, `lib/trashed-customer-guard.js`,
  eine Middleware vor allen Routen; nur Löschen/Wiederherstellen des Kunden bleiben offen). Seit 26.09.2026
  deckt sie alle kundengebundenen ID-Routen ab, auch Tags, Beziehungen, Verbindungen, Dokumentfassungen
  und -verknüpfungen, Vorschläge, Sync-Regeln, Enrollment-Profile, Alarme, Neustart-Anfragen sowie die
  UUID-Routen Befehle, Dateiübertragungen und Terminal-Sitzungen. Ein Test gleicht die Liste gegen jede
  `/api/<segment>/:id`-Route ab; eine neue Route braucht einen Eintrag in `LOOKUPS`/`UUID_LOOKUPS` oder eine
  begründete Ausnahme in `NOT_CUSTOMER_SCOPED`.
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
- **Zählbasis für Pauschalen je Gerät/Benutzer** (Welle 3, 2026-09-30, für tickets'
  `lib/unit-pricing.js`): `GET /api/internal/customers/:centralId/billing-counts` (gleiches Secret,
  `central-customers.js` `buildBillingCounts`) liefert aktive, freigegebene, nicht ausgemusterte
  RMM-Agenten (Name, Rolle, Gerätetyp, OS), dokumentierte Geräte ohne aktiven Agenten (Name, Typ;
  `general_devices` und Rack-Inventar), `users.documented` (`it_users`) und `users.m365Licensed`
  (aktive Mitglieder mit kostenpflichtiger Lizenz in verbundenen Tenants, `null` ohne Tenant) sowie
  `demo` (`lib/demo-customers.js`; Fehler der Prüfung gilt als Demo). Keine IPs, Seriennummern,
  Hardware-IDs, Zugangsdaten oder Benutzernamen.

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
| `?customer=<uuid>#/zugangsdaten` | Reiter „Zugänge" der IT-Dokumentation (Rechteprüfung bleibt serverseitig) |
| `?customer=<uuid>#/ablauf` | Ablauf-Dashboard, vorgefiltert |

`kunde=<lokale ID>` bleibt unverändert gültig. Eine reine Zahl in `?customer=` wird **ignoriert**
statt geraten — sie wäre eine lokale ID einer anderen App und zeigte hier auf einen fremden Kunden.
Die Auswertung steht in `doku/public/deep-link.js` (ohne DOM, geprüft von `doku/deep-link.test.js`).

### Assistent

Der Assistent-Knopf im Kopf war live unsichtbar (Re-Audit R4, Bug D2, behoben): der `/api`-
Catch-all in `server.js` beantwortete auch die OPTIONS-Sonde von `shared/assistant-widget.js`
(prüft `Allow: POST` auf `/api/assistant/interpret`, statt eines GET, das der SPA-Auffangpfad
ohnehin mit 200 beantworten würde) mit 404 statt Express' eigener automatischer OPTIONS-Antwort.
Der Catch-all lässt OPTIONS jetzt durch (`return next()`), der Rest der Route bleibt unverändert.

Übergabe an andere Apps (Paket P5): Der Prompt bekommt die Fremd-Aktionen aus dem Sammel-Katalog, den der Server seit
Welle A selbst beim Kundenstamm holt (`createCatalogClient` aus `lib/assistant-handoff.js`: `GET /api/internal/assistant-catalog`
per Dienst-Token für den angemeldeten Nutzer, 60 s je Nutzer gecacht, Fehler = keine Fremd-Aktionen); ein Feld
`assistantCatalog` im Browser-Request wird ignoriert. `lib/assistant-foreign.js` wertet eine Modellantwort
`app.aktion` aus: Name und Parameter gegen den Katalog, `customer_id` zur zentralen Kennung (Datenbank), URL aus Slug +
`DOMAIN` — nie aus dem Modelltext. Eigene Aktionen (`ASSISTANT_ACTIONS`) bleiben unverändert. doku liefert selbst
Übergabe-Ziele (`lib/assistant-catalog.js`: Gerät öffnen, Dokumentation eines Kunden öffnen), Route
`GET /api/internal/assistant-catalog` vor der App-Sperre mit dem Fan-out-Geheimnis.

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
  Die Zustandslogik ist `revokeAgentsByProfile()` aus `doku/rmm/agent-api.js`, dieselbe Funktion wie
  bei der Abmeldung durch den Agenten.
- **Notaus sichtbar**: steht das Feature Flag `agent_commands` (Standard **an**) irgendwo auf aus,
  zeigen RMM-Überblick und Agentenliste die Leiste „Befehlsauslieferung angehalten" mit Wort und
  Zeichen. Global auszuschalten verlangt eine Bestätigung mit der Zahl der betroffenen Geräte.
- **Bedenkzeit** (Härtung Welle 3, 26.09.2026; Konzept `2026-09-26-rmm-signatur-konzept` V3,
  Migration 051, `lib/rmm-hold.js`, `hold-routes.js`, `public/rmm-hold-ui.js`): Schalter je Kunde
  `rmm_hold_settings` (Standard aus), Dauer `RMM_HOLD_MINUTES` (Standard 10, Grenzen 1–60). Riskant
  (nur `source = manual` bzw. Massenaktion/Joblauf/Wiederholung von Hand): `RUN_POWERSHELL`/
  `RUN_CMD`/`TERMINAL_OPEN` und `REBOOT`/`SHUTDOWN` auf Servern (`commandGuard.isServerAgent`),
  `RUN_SCRIPT` mit einer Version ohne `success` bei diesem Kunden, `UNINSTALL_AGENT`, mehr als 20
  Ziele, Agent sperren, Profil-Massenwiderruf, Bedenkzeit ausschalten. Ein gehaltener Befehl steht
  auf `rmm_commands.status = 'held'` und damit in keiner Zustell-/Ablauf-/Bremsabfrage; Anträge in
  `rmm_holds` (kind command/job_run/job/agent_revoke/profile_revoke/setting_off). Takt alle 30 s
  (`releaseDue`, atomar je Antrag): Befehl → `refusal()` erneut, dann `queued` (Notaus wertet
  der Zustellpfad aus); Lauf → `jobEngine.releaseRunHold` (bei Ausrollung nur die Testgruppe);
  Job → `rmm_jobs.hold_id = NULL` (Zeitplan/Onboarding/„Jetzt ausführen“ überspringen gehaltene
  Jobs). Abbrechen: `POST /api/rmm/holds/:id/cancel` oder der bisherige Befehls-Abbruch, jeweils
  mit dem Recht der Aktion. Benachrichtigung über settings `/api/internal/notify`, Ereignis
  `doku.rmm_hold` an Gruppe `admins`; ein Fehlschlag steht nur in `notify_error` (fail-closed).
  Audit `hold-create`/`hold-cancel`/`hold-release`. Nachbesserung nach Review: Checks (`rmm_checks.hold_id`,
  Check-Lauf, Watchliste und Metrik-Checks filtern `hold_id IS NULL`), Außerbetriebnahme (Sammelantrag
  `agent_retire` je Kunde), Neustart-Rückfrage an Server (`reboot_request`), `PATCH_INSTALL` mit Neustart
  auf Servern (`power-server`), Update-Sammelinstallation als `command_batch` (`rmm_commands.hold_id`).
  Masse zählt nur Ziele von Kunden mit Bedenkzeit. Freigabe läuft je Antrag in einer Transaktion,
  Befehl + Antrag entstehen in einer Anweisung. Sperr-Routen stehen in `agent-revoke-routes.js`,
  `POST /api/agents/:id/commands` legt über `command-queue.enqueue` an. Vorbereitet für echte Vier-Augen:
  `mode = 'approval'`, `approved_by` mit CHECK `approved_by <> requested_by`.
- **Notaus in Stufen** (Tiefen-Audit A8, P1-2; `lib/command-guard.js`): `agent_commands` aus hält
  alles an **außer `PROCESS_LIST`/`PROCESS_KILL`** (`ALWAYS_DELIVER`) — der Heartbeat meldet dann
  nur so lange `quarantined: false`, wie ein solcher Befehl wartet, damit Agenten bis 2.6 abfragen.
  Zweites Veto-Flag `automation_commands` („nur Skripte"): hält `RUN_SCRIPT`/`RUN_POWERSHELL`/
  `RUN_CMD` und alles aus den Quellen job/check/automation/patch/onboarding/reboot zurück;
  `commandQueue.refusal` legt Automatik dann gar nicht erst an. Beide im Zustell-UPDATE
  (`deliverableSql`), Heartbeat-Feld `scriptsHalted`. Offen (Agent 2.7): `CANCEL_COMMAND`.
- **Neustart-Bremse** (P1-2): REBOOT/SHUTDOWN zählen **offen oder in den letzten 30 min angelegt**,
  je Kunde höchstens 20, global 100 (`powerBrake`, in `command-queue.js` und
  `POST /api/agents/:id/commands`). Massenaktion REBOOT/SHUTDOWN (`jobs-routes.js`
  `checkMassPower`): Server/DC (Rolle aus `policy-store.roleOf`) ohne `includeServers` ausgelassen,
  mit nur mit `rmm.mass.unlimited` (403); über 100 Ziele ohne dieses Recht 409 `power-limit`;
  passt die Aktion nicht in die Bremse 409 `power-brake` (mit Recht: `power_override` am Lauf);
  ohne `confirmCount` = Zielzahl 409 `power-confirm` (mit `businessHours`, Servern, Vorlauf);
  `delayMinutes` 0–60, Standard 5 → `rmm_job_runs.not_before`/`rmm_commands.not_before`
  (Migration 042), vorher keine Zustellung, `cancelRun` zieht zurück. Recht `rmm.mass.unlimited`
  steht in keiner rmm-*-Gruppe und nicht in der Vorlage „RMM-Vollzugriff“.
- **Freigabe-Quarantäne** (Tiefen-Audit A8, P0-5; `lib/enroll-guard.js`, Migration 042):
  `rmm_enrollment_profiles.auto_approve` (Spaltenstandard **true** für Bestandsprofile, neue über
  Formular und Standort-/Kundendownload **false**, `PATCH /api/enrollment-profiles/:id
  {autoApprove}`). Ohne Freigabe: Agent `quarantined` + `approval_pending_at`, keine Verknüpfung
  (vermutetes Gerät in `pending_device_id`/`pending_match`), keine Onboarding-Jobs (erst beim
  ersten Heartbeat nach der Freigabe), keine SNMP-/Prüfziele im Heartbeat, `POST /secrets` 403,
  keine automatischen Feldübernahmen. Auch die Übernahme einer stillen Identität (Neuinstallation)
  über so ein Profil wartet. Freigabe: `POST /api/rmm/agents/approve {agentIds}` (≤ 1000, Recht
  `rmm.agent.quarantine`) oder „Quarantäne aufheben"; verknüpft nur bei starkem Signal.
  Liste `GET /api/rmm/agents/pending` und im Lebenszyklus (`pending`). Höchstens 5.000 Wartende je
  Profil (429). „Token geleakt": `POST /api/enrollment-profiles/:id/leaked {since, confirm}`
  (Vorschau ohne `confirm`; Zugang gesperrt, Agenten seit `since` zurück in die Freigabe, wartende
  Befehle zurückgezogen).
- **Review-Nachträge P0-5/P1-2**: PATCH_INSTALL mit `reboot` window/force_after_deadline zählt als
  Neustart (`isPowerCommand`, `POWER_SQL`, Index `idx_commands_power`) und durchläuft in der
  Massenaktion und in `POST /api/rmm/patches/:updateId/install` dieselben Hürden
  (`massPowerCheck`); Wartungsfenster der Patchverwaltung (source `patch`) werden gezählt, aber
  nicht gebremst. Bremse atomar (Advisory-Lock 7761, `withPowerLock`, auch in
  `POST /api/agents/:id/commands`). Jobs/Zeitpläne mit Neustart-Schritt lassen Server/DC aus
  (Zieleintrag `skipped`), außer `target.includeServers` (Anlegen nur mit `rmm.mass.unlimited`).
  Notaus „alles" und Quarantäne schließen Terminal-Sitzungen und brechen Dateiübertragungen ab
  (423), kein Selbstupdate-Angebot und kein Paket-Download; Stufe „nur Skripte" hält auch
  `TERMINAL_OPEN` zurück und schließt Terminals. Notaus **lösen** (Flag an, AUS-Zeile löschen)
  nur mit `rmm.notaus.loesen` (keine rmm-*-Gruppe, nicht in der Vorlage). Quarantäne: keine
  SNMP-Communities, `/help`, `/secrets/confirm`, `/secrets/discard` 403. „Token geleakt" in einer
  Transaktion, zählt laufende Befehle (`runningCommands`; Abbrechen erst mit Agent 2.7).
- **Registrierung** (P0-5): Grenze je Token 600/min, je Quelle 300/min; 429 zählen in
  `agent_enroll_rejected_total{reason=token|source|pending}` und je Profil (Rollout-Spalte:
  24 h, wartend, abgewiesen). Automatisch verknüpft wird nur über `machine_guid`/`smbios_uuid`/
  `ad_object_guid` (`deviceMatch.matchForAutoLink`), die Seriennummer allein ist nur ein Vorschlag
  (Audit `link-suggested`).
- **Status `disabled`** heißt in der Agentenliste „abgemeldet (deinstalliert)" — der Agent meldet
  sich beim sauberen Abbau selbst ab; `deregistered` erscheint im Änderungsverlauf.
- **Agent 2.7 — Abbrechen und Deinstallieren** (`agent-lifecycle.js`, gebaut, Rollout nach
  Code-Signing): `POST /api/commands/:id/cancel` bricht wartende Befehle wie bisher sofort ab;
  zugestellte und laufende gehen als `CANCEL_COMMAND` an Agenten ab 2.7 (Recht des Zielbefehls),
  die den Prozessbaum per Job-Objekt beenden und den Zielbefehl als `cancelled` melden.
  `POST /api/agents/:id/uninstall` (`{confirm: "<Rechnername>"}`, Recht `rmm.agent.uninstall`,
  nur rmm-admin/Rollen) reiht `UNINSTALL_AGENT` ein; der Agent prüft den Namen noch einmal,
  plant die Deinstallation entkoppelt über eine geplante Aufgabe, meldet das Ergebnis und meldet
  sich ab (Audit `uninstall-started`, dann `deregistered` „per Befehl deinstalliert"). Beide Typen
  haben `minAgent 2.7.0` — ältere Agenten bekommen sie nie, die Routen antworten 409 mit Grund.
  Bei Notaus werden `CANCEL_COMMAND` und `PROCESS_KILL` an 2.7-Agenten weiter zugestellt
  (`command-state.KILL_SWITCH_EXEMPT`, Heartbeat `agentQuarantined` trennt Quarantäne vom Notaus).
  Agenten melden zusätzlich `cancelled`/`expired` (mit Grund) als Ergebnis und ihre gemessene
  Uhrabweichung (`clockOffsetSeconds` → `rmm_agents.clock_offset_seconds`). Die Agentenliste zeigt
  je Agent, was seine Version kann (`commandState.agentFeatures`).
- **Aufgedeckte Passwörter hinterlassen eine Spur**: jeder erfolgreiche Reveal schreibt
  `secret-revealed` in den Änderungsverlauf, mit Tabelle, Feld und Kunde — **nie** mit dem Wert.
  Entprellt je Anfrage, damit eine Listenansicht eine Zeile erzeugt statt dreißig.
- **Passwort-Einzelabruf** (Paket doku-passwort, 2026-09-26, Tiefen-Audit A1 P1): keine Listen-,
  Detail- oder Schreibantwort enthält mehr ein Passwort. Statt des Werts steht `has_secret`
  (`secret-routes.js` `maskSecret`, für die Datensatztypen `publicRecord` in `server.js`). Den
  Klartext liefert nur `POST <datensatz>/reveal` mit Rumpf `{ purpose: "reveal" | "copy" | "edit" }`
  — für `/api/{access-credentials,general-devices,users,licenses,wlans}/:id` und
  `/api/locations/:id/network-overview`. Recht `doku.secrets` (sonst 403 + Verlaufseintrag
  „denied"), 60 Abrufe je Nutzer und Minute, `Cache-Control: no-store`, je Abruf ein
  Verlaufseintrag `secret-revealed` bzw. `secret-copied` mit Datensatz und Feld (nie dem Wert),
  bei Geräten mit `device_id`, bei WLAN/Netzwerkübersicht mit `location_id`. Die Schreibsperre für
  `doku-readonly` lässt diese POSTs durch (`isRevealPath`), der Same-Origin-Schutz nicht.
  Oberfläche: Auge/Kopieren laden per Klick nach; im Bearbeiten-Dialog bleibt das Feld leer
  („unverändert") und wird nur mitgeschickt, wenn es angefasst wurde (`secretBodyValue`).
  `decryptIfAllowed` gibt es nur noch in den Exporten (IT-Dokumentation-PDF, Notfallblatt);
  `secret-exposure.test.js` hält das am Quelltext fest. Der Assistent bekam nie Passwörter
  (`buildAssistantContext` liest keine Geheimnis-Spalte) und liest Listen jetzt ohnehin maskiert.
  „Alles exportieren" schreibt „Export mit Passwörtern" bzw. „ohne Passwörter" in den Verlauf.
  Nachzug Sicherheits-Review: ein geleertes Feld, das mit gespeichertem Passwort startete, gilt als
  unverändert — Löschen nur über „Passwort entfernen" mit Rückfrage. WLAN-QR-Code und
  BitLocker/LAPS-Abruf teilen den Zähler `secret-reveal` und senden `no-store`;
  `device-secrets` steht im Papierkorb-Kundenschutz. Eine frühere Fassung eines endgültig
  gelöschten Datensatzes ist sofort 404 (`parentExists`). Der Excel-Import prüft die VLAN-ID-
  Eindeutigkeit (Bestand und innerhalb der Datei) vorab.
- **Passwort-Historie** (Migration `036_secret_history.sql`, `lib/secret-history.js`): beim Ändern
  wandert das alte Chiffrat unverändert (gleiche AAD `table:field:customer`) nach
  `secret_history`, in derselben Transaktion wie das UPDATE; höchstens 10 Fassungen je Datensatz
  und Feld. `GET <datensatz>/secret-history` liefert nur Zeitpunkt und Person,
  `POST /api/secret-history/:id/reveal` den Wert (gleiche Regeln wie oben). Papierkorb: die
  Fassungen bleiben, solange der Datensatz (oder sein Standort) im Papierkorb liegt;
  `purgeOrphans()` im stündlichen Aufräumen entfernt sie, sobald beides weg ist. Kundenübernahme
  schlüsselt sie um (`rekeyForTakeover`), endgültiges Löschen des Kunden nimmt sie per CASCADE mit.
  Nebenbei: `last_rotated_at` stempelt nur noch ein wirklich geändertes Passwort.
- **Feldprüfung** (`lib/field-validate.js` `validateField`): `general_devices.ip_adresse`
  (IPv4/IPv6-Liste oder „DHCP"), `mac_adresse` (normalisiert `AA:BB:CC:DD:EE:FF`),
  `vlans.vlan_id` (1–4094, eindeutig je Kunde), in der Netzwerkübersicht `oeffentliche_ip`,
  `gateway` (genau eine IP), `ip_adressbereich` (CIDR, Hostbits abgelehnt mit Vorschlag), `dns`
  (IP oder Hostname). Ablehnend vor dem Schreiben (400); ein unverändert zurückgeschickter Altwert
  bleibt stehen. Die Maschinen-Importe (Windows-Server, kombinierter Geräte-Import) übernehmen eine
  nicht prüfbare IP/MAC als Rohtext (`insertRecordRow(..., { lenient: true })`), statt mitten im
  Lauf abzubrechen; der Excel-Import prüft alle Zeilen vorab.
- **`rmm.view`** wird jetzt auch an den sechs zuvor ungeprüften Leserouten verlangt
  (`/api/agent/info`, `/api/agent/download/:kind`, `/api/customers/:id/agents`, `/api/rmm/flags`,
  `/api/agents/:id/commands`, `/api/rmm/agent-versions`). Heute ohne praktische Wirkung — jeder
  Angemeldete hat das Recht —, aber die Stelle existiert, bevor `rmm.view` je eingeschränkt wird.

**Ein gelöschter Kunde ist auch im RMM-Bereich wirklich weg** (nachgezogen 21.09.2026, Befund: ein
am 18.09.2026 gelöschter Kunde tauchte im RMM weiter auf): Agentenliste, Alerts, Checks, dynamische
Gruppen, Sync-Vorschläge und das RMM-Dashboard (`#/rmm`) schließen einen Kunden mit gesetztem
`deleted_at` aus — zentral über `doku/rmm/rmm-monitor.js`' `loadSnapshots()` (die eine Quelle für
Geräteliste, Gruppen-Mitgliedschaft und Check-Auswertung) sowie über `doku/lib/alive-customer.js`
in `doku/rmm/rmm-routes.js`. Ein Agent, dessen Kunde gelöscht ist, bekommt auf Heartbeat/Metrics/
Inventory/Commands `410 Gone` („Kunde gelöscht") statt weiter Daten anzunehmen; offene Alarme
werden beim Löschen des Kunden automatisch geschlossen (`resolved_by = 'system-customer-deleted'`).
Nach dem Wiederherstellen ist alles sofort wieder normal — keiner dieser Filter cacht etwas.

## Signierte RMM-Befehle (seit 02.10.2026, Paket H2)

Format und alle Regeln: `docs/rmm/signatur-format.md` (§8 = Umsetzung im Server). Kurz:

- **Dateien**: `lib/webauthn-verify.js` (reine Prüfung wie Agent 2.8, Testvektoren `test/vectors/`),
  `lib/webauthn-register.js` (Attestation/CBOR/COSE→SPKI), `lib/signing.js` (Modus, Tor, Nutzlast, Annahme,
  Vertrauensliste, Attention, Ablauf), `signing-routes.js` (Routen), `public/rmm-signing-ui.js` (Seite
  `#/rmm/signierschluessel`, `window.dokuSign` — app.js `api()` reicht jede 202-Antwort „awaiting_signature“ dorthin).
- **Tabellen**: `rmm_signing_keys`, `rmm_trustlist` (unveränderlich), `rmm_signature_blocks`; Spalten an `rmm_commands`
  (`signature`, `signature_kid`, `signed_by/at`, `signature_payload`, `signature_required`, `signature_mode`,
  `signature_state`) und `rmm_script_versions` (`signature`, `signature_kid`, `signed_by/at`).
- **Katalog**: `command-state.js` `signed` (true | "server" | false), Zustand `awaiting_signature`
  (→ queued/held/cancelled/expired), `SIGNED_MIN_AGENT` 2.8.0. Richtlinie `signedCommands` (policies.js).
- **Tor** in `command-queue.check()`/`refusal()`: erzwingen + pflichtig + Agent < 2.8 → abgelehnt; RUN_SCRIPT mit
  unsignierter Version → abgelehnt (Automatik ins Sperrprotokoll). `enqueue({ signing })` legt Befehlssignaturen als
  `awaiting_signature` an (Kopf `X-Doku-Sign` des Browsers). Zustellform gemeinsam: `command-queue.deliveryForm`.
- **Mindestmodus** (Review M3): optionales `min_mode` der offline signierten Vertrauensliste (Export `?minMode=`).
  `signing.effectiveMode` = strengerer Wert von Richtlinie und `min_mode` — für Tor, Automatik, „ohne Signatur“,
  Versionsmatrix, Fernsteuerung, Bibliothek; `PUT /api/rmm/policies` lehnt einen geänderten Wert darunter ab (400),
  `…/policies/effective` zeigt Herkunft `trustlist`. Upload lehnt `generated_at` > 10 min in der Zukunft ab (N4).
- **Takt**: jede Minute `signing.expireAwaiting` (5 Minuten Signierfenster, Sperrprotokoll nach 30 Tagen weg).
- **Tests**: `lib/webauthn-verify.test.js`, `lib/webauthn-register.test.js`, `lib/signing.test.js`, `signing-ui.test.js`,
  `signing-db.test.js` (DB, in `scripts/ci.sh`), Repo: `scripts/test/sign-trustlist.test.js`,
  `scripts/test/signature-agent-parity.test.js` (Typliste und Vektoren gleich dem Agenten).

## Check-Engine (Stand 26.09.2026, Tiefe-Runde R2)

`doku/rmm/rmm-monitor.js` `runChecks()` läuft jede Minute (server.js), der Agent misst alle fünf
Minuten (`metricsIntervalSeconds: 300`). Die Übergänge entscheidet die reine Funktion
`checks.stepCheck()`, das Urteil samt Messzeitpunkt `checks.verdict()` bzw. `snmpVerdict()`:

- **Messungen statt Minuten.** Messwert-Checks (alles außer `agent_offline_minutes` und dem
  Prüfskript) zählen nur eine NEUE Messung: `rmm_device_metrics.collected_at` (seit A8 P1-5 die
  korrigierte Sammelzeit, siehe „Betriebsfestigkeit") > `rmm_check_state.last_sample_at` (Migration 035). Das Prüfskript zählt je `finished_at`.
  `agent_offline_minutes` und `snmp_unreachable` ohne frisches Ergebnis bleiben zeitbasiert.
- **Frische.** Messung älter als 3 Intervalle (15 min; SNMP 20 min) oder SNMP-Gerät antwortet
  nicht → Zustand **unbekannt** (`unknown_since`, Wert „unbekannt: …“): Zähler bleibt stehen,
  nichts öffnet sich, ein lebender Alarm bleibt zunächst (kein nächtliches Schließen/Öffnen) und
  wird nach 24 h ohne Messung automatisch geschlossen (`resolved_by = 'auto'`, Detail-Zusatz,
  Audit `alert-resolved`). Danach beginnt der Zähler bei 0.
- **Wiederöffnen.** Zähler ≥ Schwelle und kein lebender Alarm (von Hand aufgelöst) → mit der
  nächsten neuen Fehl-Messung ein neuer Alarm. Unterdrückt und Frist abgelaufen → derselbe Alarm
  wieder `open` (`opened_at` neu, damit `lib/alert-notifier.js` ihn meldet), Audit
  `alert-reopened`. Eine gute Messung schließt jeden lebenden Alarm, auch einen unterdrückten.
- **Schreiben nur bei Änderung.** Geänderte Zustände gehen gesammelt als EIN UPSERT über
  `unnest()` (Blöcke à 5000) in die Tabelle; Werte im Normalfall sind fest („erreichbar“ statt
  „3 min“), damit ein unveränderter Zustand wirklich unverändert ist. `runChecks()` meldet
  `written`. Lebende Alarme und Behebungsstand kommen in EINER Abfrage.
- **SNMP** läuft durch dieselbe Funktion (Wiederöffnen, Frische, Audit beim Auflösen). Eine
  Behebung gibt es dort nicht (kein Agent).
  Mehrere Ziele am selben Gerät ergeben EIN Urteil (`combineVerdicts`, ein krankes Ziel reicht).
- **Prüfskript** wird ebenfalls „unbekannt“, wenn drei Prüfintervalle lang kein neues Ergebnis kommt
  (Gerät aus, Läufe verfallen), mit derselben 24-h-Schließung.
- **Behebung und Kunde.** PATCH `/api/rmm/checks/:id` mit neuem `customer_id` (auch `null`) lehnt
  mit 400 ab, wenn die gespeicherte Behebung ein kundeneigenes Skript oder Katalogpaket eines
  anderen Kunden nutzt (Meldung nennt Skript und Kunde); mit `remediation: null` im selben Aufruf
  geht der Wechsel. Zusätzlich verweigert `command-queue.enqueue()` jedes `RUN_SCRIPT` mit
  kundeneigenem Skript auf dem Gerät eines anderen Kunden. Dasselbe für `WINGET_INSTALL` mit einem Paket, das nur
  in Katalogeinträgen anderer Kunden steht; ein Katalogeintrag lässt sich keinem Kunden zuordnen,
  solange Jobs oder Behebungen anderer Kunden/aller Kunden ihn nutzen (409).
- Tests: `check-engine.test.js` (Zeitreihen: Spitze, Dauerlast, Gerät aus, über Nacht aus,
  Wiederkehr, von Hand aufgelöst, Unterdrückung, Offline, Prüfskript, SNMP),
  `check-engine-db.test.js` (TEST_DB), `jobs-db.test.js` (Skript-Kundensperre).

## Betriebsfestigkeit: Wiederanlauf, Standort offline, Uhrzeit (seit 26.09.2026, Tiefen-Audit A8 P0-2/P1-5/P1-7)

Runbook: [docs/betrieb/wiederanlauf.md](../betrieb/wiederanlauf.md). Migration
`041_rmm_resilienz.sql` (additiv), keine neue Umgebungsvariable.

- **Fehlalarm-Schutz** (`lib/intake-guard.js`, rein; Zustand im Prozess, `rmm-monitor.js`):
  `noteStartup()` beim Booten (server.js) liest das letzte Lebenszeichen vor dem Start; mehr als
  3 min → `listeningSince` = Start, 3 min Schonfrist, Offline-Zeit zählt ab `listeningSince`
  (`checks.verdict(…, { offlineGuard })`, angehaltene Urteile sind `pending` mit `held`).
  Eingangslücke im Betrieb (totale Stille ≥ 3 min bei ≥ 3 Agenten/≥ 2 Kunden, oder > 30 % der
  Server bei ≥ 3 Kunden; nie in den ersten 3 min nach dem Prozessstart, Stille zählt frühestens
  ab dem Start) → keine Offline-Alarme, EINE Meldung über
  `alert-notifier.notifyInternal()` an Regeln mit `customer_id IS NULL` (Log ohne `alert_id`,
  Art `intake-gap`/`intake-restored`), Audit `rmm_intake`. Veraltete SNMP-Ergebnisse
  (`snmp_unreachable`) werden genauso gehalten.
- **Standort offline**: Grundgesamtheit = aktive Agenten des Standorts (7 Tage), ≥ 3, davon
  ≥ 60 % still; gleichzeitig (6 min) verstummt ≥ 60 % der Server (ohne Server: aller). Bleibt
  offline, solange ≥ 50 % der damals Verstummten still sind (USV/LTE-Agent schließt nichts).
  Offline-Urteile dort `held: "site"`; `syncSiteAlerts()` öffnet je Standort EINEN Alarm
  (`kind = 'site'`, `location_id`, eindeutiger Teilindex `idx_alerts_site_live`; Titel „Standort
  offline", `device_name` = „Standort <Name>" nur zur Anzeige),
  Schwere = schwerster angehaltener Check, Ticket-Ereignis mit der stärksten Ticket-Regel der
  angehaltenen Checks (`mode`, `siteTicketMode`; P7). Geschlossen, wenn der Standort wieder
  meldet — nicht in Schonfrist oder Eingangslücke. Rückkehr setzt je Standort ein neues
  `since` (Offline-Zeit der Nachzügler zählt ab dort). `GET /api/rmm/overview` trägt `intake`.
- **Uhrzeit** (`lib/clock-skew.js`): agenttypische Abweichung `rmm_agents.clock_offset_seconds`
  (Minimum; wächst nur nach zwei Paketen im normalen Takt; ältere/nachgereichte Pakete zählen
  nicht). agent-api.js speichert `collected_at` = `collectedAt` + Abweichung (korrigierte
  Sammelzeit) — Frische, „neueste Messung" und Eskalation hängen daran; Pakete aus der
  Warteschlange des Agenten bleiben alt und urteilen nicht. Check-Typ `clock_skew`
  (`maxSkewMinutes`, Vorlagen Server/Arbeitsplatz: 5 min, Warnung). Geräteakte zeigt ab 2 min.
  Heartbeat-Antwort trägt `serverTime`.
- **Wiederanlauf nach Restore** (`lib/agent-recovery.js`): 401 mit Agent-Token wird je
  Hash-Präfix (12 Zeichen) gezählt, eine Logzeile je Stunde, Metrik `agent_auth_unknown_total`;
  erfolgreiche Quelladressen je Kunde merken („vermutlich"). `GET /api/rmm/recovery[?since=]`
  (rmm.view): seit dem Stichtag nicht gemeldete aktive Agenten + abgewiesene Credentials.
  `POST /api/rmm/recovery/reenroll {agentIds}` (rmm.enrollment.manage): je Kunde ein Profil
  „Wiederanlauf <Zeit>" (`purpose = 'recovery'`, `recovery_agent_ids`, `max_uses` = n, 4 h,
  `token_enc` leer) + PowerShell für MeshCentral (Token über den Registrierungswert, nicht die
  Kommandozeile). Enroll mit einem solchen Profil nur für die gebundenen Identitäten (sonst 403);
  ohne Freigabe nur, wenn der Agent seit dem Ausstellen still ist; danach aus der Liste entfernt.
- Oberfläche: Hinweise über der RMM-Übersicht (`intakeBannerHtml`), Abschnitt „Wiederanlauf nach
  Ausfall" unter RMM → Agent-Lebenszyklus.
- Tests: `intake-guard.test.js` (Zeitreihen ohne DB), `agent-recovery.test.js`,
  `resilienz-db.test.js` (TEST_DB: Serverausfall 2 h, Stromausfall 200 Geräte, Uhr ±3 h, Restore
  mit rotiertem Credential).

## Vorfall-Modus, Patch-Notbremse, Laufwerke und Grundschutz (seit 26.09.2026, Tiefen-Audit A8 P1-1/P1-3/P1-6)

Migration `043_rmm_incidents_patch_gate.sql` (additiv): `rmm_incidents`, `rmm_incident_events`,
`rmm_patch_holds`, Spalte `rmm_device_patches.last_attempt_at`. Neues Recht `rmm.incident`
(Katalog in allen `stack-perms.js`-Kopien, Gruppe rmm-admin). Optionale Umgebungsvariable
`INCIDENT_ALLOW_HOSTS`.

- **Vorfall-Modus** (`lib/incidents.js` rein + DB-Helfer, `incident-routes.js`,
  `public/rmm-incident-ui.js`, Route `#/rmm/vorfaelle[/<id>]`, Banner in der Geräteakte):
  `POST /api/rmm/incidents {deviceId, confirmName, kind, summary, isolate, stopShares, snapshot,
  ticket, extraHosts}` (Recht `rmm.incident`, Gerätename als Bestätigung, höchstens ein offener
  Vorfall je Gerät) legt den Vorfall an und reiht mit `source = 'incident'` ein:
  Bibliotheksskript `incident-snapshot`, `PROCESS_LIST`, drei `EVENTLOG_QUERY` (Defender/Operational,
  Security, System-Fehler, je 24 h), dann `isolate-device` mit `Apply`, `AllowHosts` =
  Host aus `PUBLIC_BASE_URL` (bzw. `doku.<DOMAIN>`) + `REMOTE_HOST` + `INCIDENT_ALLOW_HOSTS` +
  Dialog-Zusatz. Nach dem Setzen prüft das Skript, dass alle Firewall-Profile im ActiveStore an
  sind und 1.1.1.1/8.8.8.8/9.9.9.9 auf 443 NICHT erreichbar sind; sonst Rücknahme und Exit 2
  („NICHT isoliert“). Vorfall-Befehle (`source = 'incident'`) stellt `lib/command-guard.js` auch bei
  Notaus („alles“ wie „nur Skripte“) zu — Notfall-Ausnahme wie PROCESS_KILL; der Dialog nennt den
  Notaus. Automatische Rücknahme seit Re-Audit R1 per **Totmannschalter** im Isolier-Skript
  (siehe Abschnitt „Vorfall konsequent“ unten); für die sofortige Rücknahme vor Ort liefert
  `GET /api/rmm/incidents/rollback-script` (rmm.incident) unisolate-device mit
  `$Apply = $true`. Dazu ein Alarm `kind = 'incident'` (kritisch) und über `lib/alert-tickets.js`
  ein Ticket (Priorität nach Schwere = kritisch) mit Link auf den Vorfall und das Notfallhandbuch
  (`https://emergency.<DOMAIN>/?customer=<central_id>`). Die Bibliotheksskripte werden bei Bedarf
  global übernommen bzw. auf die Bibliotheksfassung gehoben (`lib/library-adopt.js
  ensureLibraryVersion`). Ohne `scriptsEnabled` bzw. `toolsEnabled` in der Geräterichtlinie
  gibt es einen Hinweis im Dialog und in der Antwort (`notes`), die übrigen Schritte laufen.
- **Meldepflichten und Fristen** (Tiefe-Runde emergency-tiefe, E4; `lib/emergency-duties.js`): beim
  Öffnen meldet doku den Vorfall im Hintergrund beim Notfallhandbuch an (Kenntnisnahme = Öffnen,
  `EMERGENCY_URL`, eigenes Geheimnis `EMERGENCY_INCIDENT_SECRET`, leer = aus; der angemeldete Name
  geht im Kopf `X-Doku-Actor` mit und steht in emergency als „über doku: <Name>“). Die Vorfallseite zeigt die
  Karte „Meldepflichten und Fristen“: Einstufung des Kunden, Einschätzung (personenbezogene Daten,
  erheblicher Vorfall), Fristen-Uhr je Meldung und Meldeprotokoll. Routen `GET/PUT
  /api/rmm/incidents/:id/duties`, `POST …/duties/notifications` (lesen `rmm.view`, ändern
  `rmm.incident`, auch nach Abschluss; Einträge in Zeitleiste und Audit). Die Daten liegen in
  emergency (siehe `docs/module/emergency.md`); ist emergency nicht erreichbar, zeigt die Karte das
  mit „Erneut versuchen“, der Vorfall-Modus selbst läuft weiter.
- **Automatik anhalten**: `command-queue.refusal(…, { source })` weist Befehle der Quellen aus
  `commandGuard.AUTOMATION_SOURCES` (dieselbe Liste wie die Notaus-Stufe „Skripte und Automatik“:
  job, check, automation, patch, onboarding, reboot, inventory) ab, solange das Gerät einen offenen
  Vorfall mit `automation_paused` hat; `manual` und `incident` gehen weiter.
- **Beweise**: `agent-api.js` ruft für `source = 'incident'` `incidents.ingestResult()` auf —
  Ausgabe (16 KB) und Ergebnisdaten werden nach `rmm_incident_events.data` kopiert (überleben das
  Leeren von `rmm_commands.result` nach einem Tag), der Stand `isolation` wird nachgeführt
  (`isolated`/`failed`/`released`). Aufbewahrung: `data` ein Jahr nach dem Abschluss
  (`retention.js`).
- Weitere Routen: `GET /api/devices/:id/incident` (Banner + Voraussetzungen),
  `GET /api/rmm/incidents[?customer_id&status]`, `GET /api/rmm/incidents/:id` (Zeitleiste:
  Ereignisse + Alarme, Befehle, installierte Updates des Geräts ab 24 h vor dem Öffnen),
  `GET …/evidence/:eventId` (nur rmm.incident), `POST …/isolate|release|evidence|note|automation|close`
  (Abschluss verlangt ein Ergebnis und bei isoliertem Gerät `keepIsolated` oder vorher Aufheben;
  schließt den Vorfall-Alarm, Automatik wieder an). Alles im Audit (`rmm_incidents`).
- **Bibliotheksskripte** (`data/script-library/`, jetzt 30): `isolate-device` (Sperrregeln der
  Gruppe „emha-Isolierung“ — alles außer den erlaubten IPv4-Adressen, IPv6 ganz, DHCP-Server nur
  DHCP; Servernamen in der hosts-Datei festgehalten; Vorprüfung ohne Änderung: Firewall-Dienst,
  GPO `AllowLocalFirewallRules`, Erreichbarkeit; Vorzustand in
  `C:\ProgramData\emha\isolation\state.json`; Selbsttest per TCP auf Port 443 nach dem
  Isolieren, sonst sofortige Rücknahme, Exit 2), `unisolate-device` (Rücknahme aus
  `state.json`), `incident-snapshot`, Prüfskripte `defender-status-check`, `bitlocker-check`,
  `local-admins-check` (Ausgangsstand in `C:\ProgramData\emha\local-admins-baseline.txt`),
  `backup-status-check` und `uninstall-kb` (wusa bzw. Remove-WindowsPackage, ohne Neustart).
- **Patch-Notbremse** (`patch-routes.js`): Flag `patch_rollout` (`defaultEnabled`, `killSwitch`
  wie `agent_commands`; `PATCH_INSTALL.flag`, `offText`) — `POST /api/rmm/patches/brake
  {customerId?, stop}` (`rmm.patch.approve`) schaltet es global bzw. je Kunde und bricht wartende
  `PATCH_INSTALL` ab (`cancelled`, Updates zurück auf `detected`, Versuch zählt nicht);
  Lösen je Kunde löscht die Kundenzeile. `GET /api/rmm/patches/brake` liefert Stand und alle
  lebenden Halte. `POST /api/rmm/patches/:updateId/hold {customerId?, reason, withdraw}` und
  `…/release`; zurückgehaltene Updates installiert weder `patch-engine.tick` noch die
  Sammelinstallation.
- **Gesundheits-Tor** (`patches.gateStats/gateTripped`, `patch-engine.evaluateGates` im
  Patch-Takt), je Kunde und Update mit Installationen der letzten 48 h und noch offenen Geräten:
  gescheiterte (`last_attempt_at`), Geräte mit neuem Alarm der Schwere Fehler/kritisch und
  offline (> 30 min still, nur Server-Rollen via `commandGuard.isServerAgent` oder seit der
  Installation nie gemeldet, 15 min Karenz). Ab 2 Geräten UND 10 % → Halt `source = 'gate'` für
  den Kunden + Alarm `kind = 'patch-gate'`; bei ≥ 2 Kunden zusätzlich Halt für alle. Nach dem
  Aufheben zählen nur Installationen danach. Fehlalarm-Schutz (Re-Audit R1, N5/N6): `tick()`
  bekommt `intakeState` (server.js: `rmmMonitor.intakeState()`); `intakeGuard.judgeHold()` →
  `startup`/`gap`/`grace` = gar nicht urteilen (`{ held: 0, skipped }`). Je Gerät
  `intakeGuard.guardFor()`: `{since}` → Stille zählt ab dort; `{hold: 'site', siteSince}` → verstummte
  der Standort binnen 4 h nach der Installation, Befund „offline" (Patch-Verdacht), sonst
  `stats.unknown` (nicht in `considered`, `gateText` nennt sie). `maintenance.windowsForDevices()`:
  berührt ein Wartungsfenster die Zeit seit der Installation, entfällt nur das Alarm-Kriterium;
  gescheitert/offline zählen weiter, gesunde Geräte bleiben im Nenner.
- **Hängende Installationen** (Re-Audit R1, N7; `patch-engine.releaseStuckInstalls()`, zu Beginn
  jedes Patch-Takts): `rmm_device_patches.status = 'installing'` ohne offenen `PATCH_INSTALL` des
  Agenten (älter als 2 min beendet) → nie zugestellt (abgelaufen/storniert) `detected`, Versuch
  zurück; zugestellt und ohne Ergebnis `failed` (Versuch zählt, `last_attempt_at` bleibt — kein
  Tor-Befund); beendet mit Ergebnis, das nicht ankam, `detected`. Grund in `last_result`. Deckt alle
  Ablauf- und Stornopfade (expireStaleCommands, Poll, Abbrechen, Token-Widerruf, außer Betrieb,
  Kunde abbauen) an einer Stelle; Migration 046 zieht den Altbestand nach.
- **Beobachtungszeit** (`soakAllows`, `ringInfoByCustomer`, `canInstall`): Ringe je Kunde; Ring n > 0
  installiert erst, wenn der nächstniedrigere Ring mit Geräten, die das Update installieren
  KÖNNEN (freigegeben, Richtlinie installiert, nicht zurückgehalten, < 3 Fehlversuche, Kontakt in
  7 Tagen), es seit `patchGateHours` (Richtlinie, nur Server, Vorgabe 24, 0 = aus) hat;
  spätestens 72 h nach `ringReadyAt` frei (Hinweis im Audit). `GET /api/agents/:id/patches` liefert
  ehrlich `ringReady`, `waitReason`, `gateNote` (`patch-engine.ringStatus`).
  `GET /api/alerts/:id/history` trägt `recentPatches` (24 h vor dem Alarm installiert) und
  `incidentId`.
- **Laufwerke** (`checks.js diskVerdict`): `disk_free_percent` mit `drive: "*"` (alle gemeldeten
  festen Laufwerke, schlechtestes zählt), `lessThan` und/oder `lessThanGb` (mit beiden: beide
  unterschritten), Wert ohne GB, solange keine GB-Grenze gilt (Schreiblast). Prognose je Laufwerk
  in `GET /api/devices/:id/metrics` (`forecast.drives`, Rohwerte 14 Tage, 6-h-Minimum).
- **Vorlagen** `security` (alle Geräte) und `backup` (Server): Einträge mit `library` werden beim
  Anwenden global übernommen (`templateLibraryIds`), `ticket_mode` („always“) wird mitgesetzt.
  Server-/Arbeitsplatz-Vorlage: Plattenchecks mit `*` (bestehende Anwendungen behalten ihre
  C:-Checks).
- Tests: `incidents.test.js`, `patch-gate.test.js`, `checks-p16.test.js` (rein),
  `incident-db.test.js`, `patch-gate-db.test.js` (TEST_DB, Szenarien 1 und 4).
- **Offen (Agent 2.7)**: Bedrohungsliste, Signaturalter und BitLocker im Messwertpaket statt per
  Prüfskript; Kanarienvogel-Dateien/FileSystemWatcher für Massenumbenennung; Isolieren als
  eigener Agent-Befehl ohne `scriptsEnabled` und mit automatischer Rücknahme nach Frist, wenn der
  Server nicht mehr antwortet; Bluescreen-Erkennung (BugCheck 1001) als fester Messwert.

## Vorfall konsequent, Fernsteuerung gekoppelt, Alarm ↔ Ticket (Re-Audit R1, Paket rmm-vorfall-fernst)

Befunde N3, N4, N8–N13 aus `R1-doku-rmm.md`, Pakete S3/S4/S5. Migration `047_ticket_outbox_stale.sql`
(nur die CHECK-Bedingung von `rmm_ticket_outbox.state` um `stale` erweitert). Keine neuen
Umgebungsvariablen, kein neues Recht.

**Vorfall konsequent (S3)**
- **Automatikpause auch beim Ausliefern** (N3): `lib/command-guard.js deliveryState()` =
  Notaus-Stufen + offener Vorfall mit `automation_paused` am Gerät; `deliverableSql`/`isDeliverable`
  halten dann alle `AUTOMATION_SOURCES` zurück (Job-Schritte, `PATCH_INSTALL` eines Wartungsfensters,
  Massen-Neustart mit Vorlauf, Prüfskripte …), `manual` und `incident` gehen durch. Beim Öffnen des
  Vorfalls (und beim Wieder-Anhalten der Automatik) werden wartende (`queued`) Automatik-Befehle aller
  Agenten des Geräts storniert (`incidents.cancelQueuedAutomation`, Eintrag in der Zeitleiste);
  hängende Installationen setzt der Patch-Takt zurück (`releaseStuckInstalls`).
- **Quarantäne-Agenten eindämmbar** (N13): Vorfall-Befehle (`source = 'incident'`, nur mit
  `rmm.incident`) auch an Agenten in Sicherheits-Quarantäne (`commandGuard.incidentReachable`: aktiv
  oder Quarantäne OHNE `approval_pending_at`). Der Heartbeat meldet dann weder Quarantäne noch Notaus,
  solange ein Vorfall-Befehl wartet (`quarantined`/`agentQuarantined`/`commandsHalted` = false), und
  `GET /api/agent/v1/commands` stellt einem Agenten in Quarantäne nur `source = 'incident'` zu
  (`quarantineDeliverableSql`). Die Quarantäne selbst bleibt stehen. Ein Agent, der auf Freigabe
  wartet, bekommt weiterhin nichts (Dialog: klarer Hinweis).
- **Gerätezusammenführung** (N4, `device-merge.js`): `rmm_incidents`, `rmm_maintenance`,
  `rmm_check_overrides` (Ausnahme des Behalters gewinnt) und Feature Flags je Gerät
  (`rmm_feature_flags` scope `device`; bei beiden Geräten gewinnt AUS, damit ein Notaus nie
  verschwindet) wandern mit. Zwei offene Vorfälle = 409 vor dem ersten Schreibschritt.
  Fernsteuerungs-Rechte hängen am Agenten und wandern mit ihm.
- **Totmannschalter** (`isolate-device`/`unisolate-device` v3, Parameter `DeadmanHours`, Vorgabe 24,
  0 = aus, höchstens 168; Dialogfeld „Totmannschalter“, `POST /api/rmm/incidents` und `/isolate`
  nehmen `deadmanHours`): nach erfolgreichem Selbsttest legt das Skript die geplante Aufgabe
  `emha-Isolierung-Totmann` an (SYSTEM, alle 15 min und beim Start). Der Wächter steht als
  `-EncodedCommand` in der Aufgabe selbst (keine Skriptdatei). Zustand liegt im Profil von SYSTEM
  (`%SystemRoot%\System32\config\systemprofile\AppData\Local\emha\isolation`), mit eigener
  geschützter ACL (nur SYSTEM und Administratoren, keine Vererbung); ein fremder Ordner wird
  beiseitegeschoben (nie rekursiv gelöscht) und neu angelegt; Eigentümer, Rechte und
  Umleitungen (Junction) prüfen Skript und Wächter vor jeder Verwendung, Werte aus `state.json`
  werden validiert (nur Domain/Private/Public, bekannte Starttypen, echte abhängige Dienste).
  Gezählt wird nur im laufenden Betrieb: jede 15-Minuten-Prüfung ohne erreichbare Server-Adresse
  zählt eins (`watch.json`), Erfolg setzt zurück; nach dem Start (15 min Wartezeit), nach dem
  Aufwachen, nach verpassten Läufen und Zeitsprüngen (Start-Kennung aus `LastBootUpTime`,
  Abstand über `TickCount` > 40 min) zählt die Prüfung nicht. Aufgehoben wird erst nach
  `DeadmanHours × 4` Fehlschlägen in Folge — ein Gerät, das Tage aus war, bleibt isoliert.
  Danach: Zustand als `state-deadman-<Zeit>.json`, Marker `deadman-released.json`, Eintrag in
  `deadman.log`, Aufgabe entfernt sich. Scheitert nur das Anlegen der Aufgabe: Exit 1 (Warnung,
  Gerät bleibt isoliert). `unisolate-device` v3 entfernt die Aufgabe mit; aus dem alten Ordner
  unter ProgramData (v1/v2) nimmt es nur den Serverdienst zurück, schaltet keine Firewall-Profile ab.
- **Rückmeldung an den Server**: Knopf „Stand vor Ort prüfen“ im Vorfall
  (`POST /api/rmm/incidents/:id/verify`, unisolate-device ohne Apply, ändert nichts). Meldet sich ein
  Agent nach über einer Stunde Stille zurück, während der Vorfall „isoliert“ sagt, beauftragt der
  Heartbeat dieselbe Prüfung selbst (`incident-routes.js verifyAfterSilence`). Das Ergebnis führt
  den Stand nach (`isolationAfter`, Rolle `verify`; Zeitleiste „Vom Totmannschalter aufgehoben“).

**Fernsteuerung gekoppelt (S5, N12)** — `remote-routes.js sessionRefusal()` vor jedem Sitzungsstart:
- Agent außer Betrieb (`revoked`, `disabled`, …) oder wartet auf Freigabe → 409, auch mit rmm.incident.
- „Gesperrt“ = Quarantäne oder Notaus „alles“: nur mit `rmm.incident`, und dann nur der Bildschirm
  (keine Konsole, keine Dateien). Offener Vorfall am Gerät: nur mit `rmm.incident`, sonst normale Regeln.
- Konsole (viewmode 12, SYSTEM-Shell): zusätzlich Recht `rmm.terminal.powershell`, Richtlinie
  `scriptsEnabled` UND `terminalEnabled`, kein Notaus „Skripte und Automatik“.
- Dateien (viewmode 13, schreibt und löscht): zusätzlich Recht `rmm.files.write`, Richtlinie
  `filesAccess = full`, kein Notaus „Skripte und Automatik“.
- Ablehnungen stehen im Verlauf (`remote-session`, Ergebnis `denied`). `GET /api/agents/:id/remote`
  liefert `blocked` je Modus; der Reiter Fernsteuerung graut gesperrte Knöpfe aus und nennt die Gründe.
- Entzug laufender Rechte (`lib/mesh-users.js revokeForLock`, im Hintergrund, Unbestätigtes zieht der
  Aufräumlauf nach): Notaus „alles“ → alle Modi + Bildschirm trennen, „Skripte und Automatik“ →
  Konsole und Dateien (je Ebene global/Kunde/Standort/Gerät, `PUT /api/rmm/flags`); Quarantäne,
  Sperren, Massen-Quarantäne (Token geleakt), Profil widerrufen, Abmeldung durch den Agenten und ein
  neu geöffneter Vorfall am Gerät → alle Modi. Nach jeder Richtlinienänderung und im Aufräumlauf
  (alle 5 min) entzieht `remote-routes.js revokeByPolicy`, was die heutige Richtlinie bzw. der
  Agent-Status nicht mehr erlaubt (Fernsteuerung gesperrt, keine Skripte/kein Live-Terminal, kein
  voller Dateizugriff, Agent außer Betrieb). Grund in `rmm_remote_grants.revoke_reason`: `notaus`,
  `quarantaene`, `gesperrt`, `vorfall`, `abgemeldet`, `profil`, `richtlinie`.

**Alarm ↔ Ticket (S4)**
- **„Zustand unbekannt“ ist keine Erholung** (N8): `rmm-monitor.js` meldet `resolve-unknown` als
  `state: "stale"`; tickets schreibt „Alarm ohne Erholung geschlossen …“ als interne Notiz, löst
  nie automatisch, und der Alarm zählt dort weiter als nicht erholt.
- **Von Hand auflösen meldet** (N9): Einzel- und Sammel-Auflösen in der Arbeitsliste schicken
  `resolved` mit `note` („Von Hand aufgelöst von …: <Notiz>“), der Vorfall-Abschluss mit dem Ausgang.
  tickets schreibt dann „Aufgelöst um …“ statt „Erholt um …“. Die Notiz geht bei einer Wiederholung
  aus der Outbox verloren, die Meldung nicht.
- **Rückkanal Ticket → Alarm** (N9): Einstellung in tickets „RMM-Alarm auflösen, wenn das Ticket gelöst
  oder geschlossen wird“ (`resolveSourceOnClose`, Vorgabe aus). An: tickets schickt die noch nicht
  erholten doku-Alarme an `POST /api/internal/rmm/alert-ticket-closed` (Geheimnis
  `TICKETS_ALERTS_SECRET`, vor der App-eigenen Sperre, ohne Geheimnis 404; `lib/alert-tickets.js
  ticketClosedRouter`). doku löst normale Alarme auf (`resolved_by = "Ticket T-… (<wer>)"`, Audit),
  Sonderalarme bleiben offen und kommen als „übersprungen“ zurück; beides als interne Notiz im Ticket.
- **Sonderalarme** (N10, `lib/alert-kinds.js`: `incident`, `patch-gate`, `site`): in der Arbeitsliste
  nicht von Hand auflösbar (Einzeln 409 `special-alert` mit Hinweis, Sammelaktion zählt sie als
  `special`); die Zeile zeigt statt „Auflösen“ die Folgeaktion (Vorfall öffnen, Zurückgehaltene
  Updates) bzw. den Hinweis. Bestätigen und Unterdrücken bleiben. Standort-Alarme haben die stabile
  externe ID `site:<Kunde>:<Standort>` — ein wieder geöffneter Standort-Alarm landet im offenen Ticket.
- **Kunden-Monatsbericht ohne interne Alarme** (N11): `rmm-monthly-report-routes.js alertStats`
  schließt `incident`, `patch-gate` und `site` aus Summen und Tabelle aus.

### Meldefristen und Vorfall-Lebenszyklus (Feinschliff A, E11)

- `GET /api/rmm/incidents/:id/duties` meldet einen in emergency unbekannten Vorfall nur nach, wenn
  er **offen** ist und der Aufrufer `rmm.incident` hat; abgeschlossene Altfälle zeigen „nicht erfasst“.
- `POST /api/rmm/incidents/:id/close` fragt vorher die offenen Fristen ab (`openDuties`). Offen →
  409 `{ code: "open-duties", openDuties }`; mit `dutiesConfirmed: true` wird abgeschlossen,
  Zeitleiste „Meldefristen laufen weiter“, danach `close` an emergency mit `continueDuties`.
  emergency nicht erreichbar blockiert nicht (`dutiesUnchecked: true`).
- Nachzug `syncClosedIncidents`: beim Start (abgeschlossen in den letzten 400 Tagen) und täglich
  (2 Tage) werden Abschlüsse an emergency gemeldet (ohne `continueDuties`, emergency entscheidet).

## Nahtstellen Runde 3 (S1-Audit, Paket nahtstellen-r3, Migration 050)

- **B1 Rückkanal schließt Hilfe-Alarme**: `alertWhereFor` sucht `help:device:<id>` jetzt unter
  `kind IN ('', 'help')` (seit 046 tragen Hilfe-Alarme `kind 'help'`). Der Test legt den Alarm wie
  `agent-extras.js` an.
- **B2 Vorfall storniert Job-Schritte sauber**: `cancelQueuedAutomation` meldet jeden stornierten
  Befehl an `jobEngine.onCommandFinished` (`reason: "Wegen Vorfall abgebrochen"`). Ein stornierter
  Befehl beendet den Lauf auf diesem Gerät als **abgebrochen** — nicht als Fehlschlag (kein
  „Fehlgeschlagene wiederholen“ mitten im Vorfall, kein nächster Schritt trotz `continueOnError`).
  Gilt auch für Stornos über Token-Leck/Abbruch, die der Minutentakt nachzieht.
- **B3 kein Update-Angebot an nicht aktive Agenten**: Heartbeat liefert `agentUpdate` und `update`
  nur bei `status 'active'` — auch nicht, solange ein Vorfall-Befehl wartet (`incidentWaiting`).
- **B4 Zusammenführung × Ticket**: Alarme mit Ticket merken sich beim Umhängen die externe ID des
  alten Geräts (`rmm_alerts.ticket_external_id`, 050). `externalIdOf` nimmt sie zuerst — weitere
  Meldungen gehen an dasselbe Ticket, und „Ticket gelöst → Alarm lösen“ findet den Alarm unter der
  alten ID; die neu abgeleitete ID trifft ihn nicht mehr.
- **B5 Prüfung nach Stille atomar**: `verifyAfterSilence` nimmt je Vorfall eine Zwei-Schlüssel-
  Sperre (`pg_try_advisory_lock(7761, <Vorfall>)`); gleichzeitige Heartbeats reihen genau einen
  Prüfbefehl ein.
- **B6 Gesundheits-Tor in Wartung**: Im Wartungsfenster tritt der Check-Zustand an die Stelle des
  stummen Alarms (`patch-engine.js checkSignal`: Checks Fehler/kritisch über ihrer Schwelle ohne
  lebenden Alarm). Ohne Messung nach der Installation gibt es **kein Urteil** — das Gerät zählt
  weder als gesund noch im Nenner („N ohne Urteil: N in Wartung ohne Messung“). Wartungsfenster
  verdünnen die 10-%-Schwelle damit nicht mehr.
- **S6/N14 Offboarding-Automatik**: `lib/job-owner-guard.js`, stündlich und beim Start. Gleicht
  mit settings `GET /api/internal/users` ab und schaltet Jobs mit Zeitplan aus, deren Besitzer
  (`owner`, sonst `created_by`, Anmeldename oder Mail) in Authentik **deaktiviert** ist. Grund in
  `rmm_jobs.paused_reason` (050, in der Jobliste sichtbar, beim Speichern geleert), Protokoll
  `job-paused` mit Akteur „Offboarding-Abgleich“. Nicht ausgeschaltet wird bei unbekanntem
  Verzeichnis (settings nicht erreichbar) und bei Besitzern, die Authentik gar nicht kennt (Import,
  Systemkonto) — das bleibt dem Offboarding-Assistenten. Wieder eingeschaltet ohne Übergabe →
  beim nächsten Abgleich wieder aus. Derselbe Abgleich schaltet Automatik-Regeln und **Checks mit
  automatischer Behebung** aus, deren Verantwortlicher (`updated_by`, sonst `created_by`;
  `rmm_checks.updated_by` seit Migration `202612031300_checks_updated_by`) deaktiviert ist —
  Protokoll `check-disabled`. Checks ohne Behebung bleiben an. Schaltet ein aktiver Techniker so
  einen Check wieder ein, gehört er ihm.
- **Checks für alle Kunden** (`customer_id` leer) anlegen, ändern und aus einer Vorlage übernehmen
  darf nur, wer `rmm.mass.unlimited` hat (403 sonst); Ausschalten bleibt frei.
- **Gruppe erweitert → Bedenkzeit für ihre Jobs**: kommen durch geänderte Gruppenregeln Geräte dazu,
  bekommt jeder eingeschaltete Zeitplan-/Onboarding-Job auf dieser Gruppe einen Antrag `job`, wenn
  ein Speichern des Jobs mit den neuen Zielen einen ausgelöst hätte (`decideBatch`). Die Gruppe
  ändert sich sofort, die Antwort trägt `heldJobs`.

## RMM-Alarm → Ticket (seit 26.09.2026, Tiefe-Runde Paket alarm-ticket, Audit A2 R1)

doku meldet an den Alarm-Eingang von tickets (`lib/alert-tickets.js`, `TICKETS_ALERTS_SECRET`,
Beschreibung des Eingangs in `docs/module/tickets.md`). Drei Wege:

- **Knopf „Ticket anlegen“** an jedem lebenden Alarm (`POST /api/rmm/alerts/:id/ticket`, Recht
  `rmm.alerts.ack`). Danach zeigt die Alarmzeile „Ticket T-…“ als Link; ein zweiter Klick legt
  kein zweites Ticket an (Dedupe in tickets).
- **Ticket-Regel je Check** (Paket P7, Migration 061: `rmm_checks.ticket_mode` =
  `inherit` Kundenvorgabe (Vorgabe) | `always` | `never`; Checkliste → Zeilenmenü „Ticket bei
  Alarm: …“, im Check-Dialog als Auswahl mit „Kundenvorgabe (derzeit an/aus)“;
  `PUT /api/rmm/checks/:id/ticket-rule` mit `{ mode }` (alter Wahrheitswert `{ enabled }`: an →
  always, aus → inherit), Recht `rmm.checks.edit`; `GET /api/rmm/customer-automation?customer=`
  für den Editor, Recht `rmm.view`). „Kundenvorgabe“ = Kundenschalter „Automatische Vorgänge“ aus
  customers (`lib/customer-automation.js`, Kopie aus `customers/client/`, Cache 60 s, Ausfall →
  letzter Wert, sonst an; Kunde ohne `central_id` → an). Backup/Virenschutz: Richtlinie
  `backupTicket`/`avTicket` an → inherit, aus → never. Der Check-Lauf (`rmm-monitor.js`) sammelt
  geöffnete Alarme und meldet sie **nach dem COMMIT**; ein Alarm, der sich im Wartungsmodus nicht
  öffnet, erzeugt also auch kein Ticket. Der Gerätezustand für tickets (`lib/rmm-status-internal.js`)
  lässt Checks weg, die der Alarm-Weg selbst meldet (`ticketedByAlertPath`).
- **Hilfe-Anfrage aus dem Tray** als Ticket, wenn das Feature Flag „Hilfe-Anfrage als Ticket“
  (`help_request_ticket`, Vorgabe aus) für Kunde/Standort/Gerät greift — im Hintergrund, der Agent
  wartet nicht.

Eine **Erholung** (automatisch aufgelöster Alarm) wird gemeldet, sobald am Alarm ein Ticket hängt
— gleich auf welchem Weg es entstand (auch wenn der Check nicht mehr für das Gerät gilt).
Gemeldet wird erst nach Freigabe der Check-Sperre, höchstens 4 parallel; vorübergehende Fehler
landen in `rmm_ticket_outbox` und werden im Check-Takt mit Backoff wiederholt (je Alarm eine
wartende Meldung, `version` schützt vor Überholen). Dedupe-Schlüssel: Check×Gerät (`check:<id>:device:<id>`),
Hilfe je Gerät, sonst je Alarm. Mit dem Ticket gehen Kunde (`central_id`), Gerät (`g<id>`, damit
die Geräteakte das Ticket zeigt), Schwere und Link auf die Geräteakte mit. Ergebnis und Fehler
stehen im Audit (`alert-ticket`, `alert-ticket-failed`).

- Migration `039_alert_tickets.sql` (additiv: `rmm_checks.create_ticket`,
  `rmm_alerts.ticket_label`/`ticket_url`, Tabelle `rmm_ticket_outbox`). Schalter in der
  Checkliste (`public/rmm-checks-ui.js`) und „Ticket anlegen“ in der Alarm-Arbeitsliste.
- Migration `061_auto_vorgaenge.sql`: `create_ticket` → `ticket_mode` (an → always, aus →
  inherit, CHECK `rmm_checks_ticket_mode_check`), alte Spalte entfernt.
- Tests: `lib/alert-tickets.test.js`, `alert-tickets-db.test.js` (TEST_DB).
- Offen: ein von Hand aufgelöster Alarm meldet (noch) keine Erholung; ein geschlossenes Ticket löst
  den Alarm nicht auf.

## RMM-Arbeitslisten (Stand 26.09.2026, Tiefe-Runde, Paket rmm-tiefe, Migration 038)

- **Alarm-Arbeitsliste** `#/rmm/alarme` (`public/rmm-worklist-ui.js`): `GET /api/rmm/alerts`
  filtert jetzt `status` (live|open|acknowledged|suppressed|resolved|all), `severity` (Komma),
  `check_type`, `customer_id`, `device_id`, `age_hours`, `q`, `id` und liefert `total`
  (`meta=1` zusätzlich die Check-Arten). `POST /api/rmm/alerts/bulk {ids, action, hours|until,
  note}` (≤ 500, nur passende Zustände, Rest „übersprungen“), `PATCH /api/alerts/:id {note,
  assignee}`, `GET /api/alerts/:id/history` (Audit: Einträge mit „(Alarm #id)“ plus die der
  Check-Engine für dasselbe Gerät seit dem Öffnen). Neue Spalten `rmm_alerts.note/assignee/
  note_by/note_at`. Benachrichtigungen verlinken auf `#/rmm/alarme?alarm=<id>`.
- **Wartungsmodus** (`lib/maintenance.js`, Tabelle `rmm_maintenance`, Recht `rmm.alerts.ack`):
  Fenster je Gerät/Standort/Kunde, ≤ 30 Tage, vorzeitig beendbar (`/api/rmm/maintenance`,
  `…/:id/end`, `deviceIds` für viele Geräte). `runChecks()` schreibt den Zustand weiter, lässt
  aber `open`/`reopen`/Eskalation/Behebung aus (`heldByMaintenance`); `lib/alert-notifier.js`
  schweigt für offene Alarme von Geräten in Wartung. „Alle Geräte“, Alarmliste und Geräteakte
  zeigen „‖ Wartung“. **Immer melden** (Re-Audit R1, N1/N2, Migration 046):
  `rmm_checks.ignore_maintenance` (`checks.alwaysReports`) öffnet auch in Wartung (keine
  Eskalation, keine Behebung); gesetzt von „Vorlage anwenden“ für `security`/`backup` und
  `defender_off`/`firewall_off` (`checks.templateAlwaysReports`), Vorgabe beim Anlegen dieser zwei
  Arten, Schalter im Check-Formular. `alert-notifier.mutedByMaintenance()`: nicht stumm für
  `kind IN ('incident','help')` und Checks mit dem Flag. Hilfe-Anfragen tragen jetzt
  `rmm_alerts.kind = 'help'` (`agent-extras.js`). Wartungsdialog und -seite sagen das.
- **Checks** (`public/rmm-checks-ui.js`, ersetzt die JSON-Eingabe): `checks.PARAM_FIELDS`
  beschreibt die Felder, Geltungsbereich `rmm_checks.scope_role` (Rolle aus `policies.ROLES` oder
  `any-server`/`any-workstation`), `scope_group_id`, `scope_location_id` (ohne Fremdschlüssel:
  ein verwaister Bezug trifft nichts und wird angezeigt). Ausnahmen `rmm_check_overrides`
  (`exclude` oder `threshold` mit überschreibbaren Schwellen `OVERRIDABLE_PARAMS`), Routen
  `/api/rmm/checks/:id/overrides[/:deviceId]`. Vorlagen `checks.CHECK_TEMPLATES` über
  `POST /api/rmm/check-templates/:key/apply` (idempotent über `template_key`). Fällt ein Gerät
  aus dem Bereich oder wird ausgenommen, schließt `runChecks()` seinen lebenden Alarm
  (`resolveOutOfScope`). `GET /api/rmm/checks` liefert `matches` je Check.
- **Leistungsverlauf** `GET /api/devices/:id/metrics?range=24h|7d|30d`: 24 h aus Rohwerten
  (5-Minuten-Eimer), 7/30 Tage aus `rmm_device_metrics_hourly` plus noch nicht verdichtete
  Stunden, Schwellen der geltenden Checks, Prognose `diskFullDays` (lineare Regression, nur bei
  fallendem Trend). Anzeige in der Geräteakte (`mountDevicePerformance`).
- **Jobs** (`job-engine.js`): `cancelRun` (wartende Befehle `cancelled`, laufende laufen zu Ende),
  `POST /api/rmm/job-runs/:id/retry` (nur `failed`/`expired`, `retry_of`; geheime Parameter nur
  aus dem unveränderten Job, sonst 409), stufenweise Ausrollung `rollout {testCount|testAgentIds,
  maxFailPercent, auto}` für Job-Start und Massenaktion: Rest steht auf `held`,
  `advanceRollouts()` im Job-Takt stoppt bei zu vielen Fehlern oder gibt (mit `auto`) frei,
  sonst `POST …/release`. Laufliste mit `state`, `trigger`, Seiten.
- **Alle Geräte**: Mehrfachauswahl mit Massenaktion (auch Skripte), Geräterolle
  (`POST /api/rmm/agents/role`), Tag (je Kunde über `/api/customers/:id/tags/bulk`), Wartung.
- **Patches**: `PUT /api/rmm/patches/approval-bulk`, `POST /api/rmm/patches/quick-approve`
  (Sicherheit/kritisch der letzten n Tage, `dryRun`, bestehende Entscheidungen bleiben),
  `GET /api/rmm/patches/:updateId/devices` (mit Klartext häufiger WU-Fehlercodes),
  `POST /api/rmm/patches/:updateId/install {agentIds}`.
- **Agent-Lebenszyklus** `#/rmm/agenten`: `GET /api/rmm/agents/lifecycle?days=30|90|180`
  (veraltet, Dubletten über `machine_guid`/`smbios_uuid` auch kundenübergreifend,
  Enrollment-Profile, Papierkorb), `POST /api/rmm/agents/retire` (Recht `rmm.agent.revoke`:
  `revoked` + `retired_at`, wartende Befehle abgebrochen), `POST /api/rmm/agents/:id/restore`
  (≤ 30 Tage, zurück in `quarantined`). Die Zeile wird nie gelöscht.
- Tests: `rmm-worklist-db.test.js` (TEST_DB), `checks-scope.test.js`, `rmm-enroll-guard-db.test.js`
  (TEST_DB, P0-5/P1-2), `lib/command-guard.test.js`, `lib/enroll-guard.test.js`.

## Last und Aufbewahrung (Tiefe-Runde P0-1/P0-4, 26.09.2026, Migration 040)

- **Ein aktiver Agent je Gerät**: partieller UNIQUE-Index `uq_agents_one_active_per_device`
  (`status IN ('active','quarantined')`). `POST /api/agents/:id/link` antwortet bei belegtem Gerät
  409 `{conflict: {deviceId, deviceName, agent}}`; mit `{replace: true, replaceAgentId}` wird der
  bisherige Agent in einer Transaktion außer Betrieb genommen (wie `retire`, dazu Credentials
  ungültig, offene Befehle abgebrochen) und die Identitätsfelder des Geräts kommen vom neuen.
  Oberfläche: `linkAgentToDevice()` in `app.js` (fragt per `stackDialog.confirm`). Registrierung
  und Wiederherstellen legen einen Agenten, dessen Gerät belegt ist, ohne Gerät mit
  `link_conflict_device_id` ab; `GET /api/rmm/agents/lifecycle` liefert dafür Dublettengruppen
  `kind: "device"` („Ersetzen …“ in der Liste). Migration 040 löst vorhandene Dubletten so auf
  (aktive vor Quarantäne, dann zuletzt gesehener; Audit `unlinked` von `system`). Ersetzen verlangt
  zusätzlich `rmm.agent.revoke`.
- **Befehle**: Indizes `idx_commands_open`/`idx_commands_type_open` (nur offene), `idx_commands_agent`,
  BRIN `idx_commands_created_brin`, `idx_commands_result`. Poll-Aufräumen in zwei Anweisungen
  (`agent-api.POLL_EXPIRE_SQL`).
- **Grenzen je Endpunkt** (`agent-api.ENDPOINT_LIMITS`): Inventar 6/h und 24/Tag. Messwerte mit
  eigenem Minutenzähler (900/min, nicht der gemeinsame 120/min von Heartbeat/Poll) und nach
  korrigierter Sammelzeit getrennt: aktuelle höchstens 30 je Sammelstunde (serverseitiger
  Mindesttakt), nachgereichte (älter als 15 min) aus einem Budget von 2.000 je Stunde — der Agent
  2.6 verwirft Spool-Pakete bei 4xx, 600 Pakete nach Offline-Zeit müssen durchgehen. Agent 2.7
  (gebaut, Rollout nach Code-Signing) hält bei 429/503 an und wartet Retry-After ab, statt zu
  verwerfen; verworfen wird nur noch bei echten Validierungsfehlern (400/404/409/413/422). Bei Inventar, Messwerten und Ergebnissen läuft
  `agentGate()` (Anmeldung, Grenzen, Content-Length) VOR dem JSON-Parser; zu groß → 413, zu oft →
  429 mit `Retry-After`. Jede Abweisung zählt in `agent_rejected_total{reason="<endpunkt>_<code>"}`,
  Log und Audit (`rejected-413|429`, `result: denied`) höchstens einmal je Agent/Endpunkt/Grund
  und Stunde. `rate-limit.limitedWindow()` für Stunden-/Tagesfenster.
- **Audit-Flut**: Ergebnisse mit `source = 'check'` und lesende Befehle mit `source IN
  ('patch','inventory')` nur beim ersten Lauf und bei Statuswechsel; Inventar-Eingang nur mit
  Vorschlägen.
- **Inventar-Eingang**: neuer Status `superseded` (ein neueres Inventar desselben Agenten ist da).
  Aufbewahrung: `superseded` 7 Tage, `pending` 90 Tage, `reviewed/discarded` 90 Tage.
- **Messwerte** (`retention.js`): `AGGREGATE_HOURLY` rechnet die (Gerät, Stunde)-Paare der letzten
  drei Tage neu, zu denen in den letzten 6 h etwas eingegangen ist (BRIN `idx_metrics_received_brin`,
  Rohwerte über `idx_metrics_device_time`, `DO UPDATE`) — nachgereichte Pakete landen so in Stunde
  und Tag; mit `cpu_max`, `mem_max`, `disks_min` (je Laufwerk). `AGGREGATE_DAILY` (heute + 3 Tage)
  in `rmm_device_metrics_daily` (Tag in Europe/Berlin, gewichtet). Leistungsverlauf: `range=1y`
  aus den Tageswerten (fehlende Tage aus Stundenwerten); 7d/30d füllen jede noch nicht verdichtete
  Stunde aus den Rohwerten. Fristen `RMM_METRICS_RAW_DAYS` (2–90, Vorgabe 30),
  `RMM_METRICS_HOURLY_DAYS` (31–730, 365), `RMM_METRICS_DAILY_DAYS` (366–3650, 1825).
  `metricsSeconds` mindestens 300 (`effectivePolicy` hebt ältere Werte an).
- **Pool** (`lib/db-pool.js`): `PGPOOL_MAX` (Vorgabe 20, 2–100), `PGPOOL_CONNECT_TIMEOUT_MS`
  (10 s), Leerlauf 30 s, `pool.on('error')`.
- **Lasttest** `doku/dev/loadtest-agents.js` (nur Wegwerf-Postgres, Datenbankname muss `load`
  enthalten): `migrate`, `seed` (3.000 Agenten, 3 Tage Befehle/Messwerte), `explain`, `serve`,
  `drive` (Long-Poll, Heartbeat, Messwerte, Prüfskripte), `burst`, `size`. Messung 26.09.2026
  (864.000 Befehle, 2,6 Mio. Messwerte): Poll-Aufräumen 523–1041 ms → 0,2/0,8 ms; Long-Poll-
  Zuschlag p50 147 s (Datenbank gesättigt) → 5 ms; Heartbeat p50 149 s → 6 ms; stündliche
  Verdichtung 23–27 s → 1,8 s; Messwerte bis ~1.200 Einfügungen/s. Größe je Tag bei 3.000
  Geräten: Rohwerte 538 MB, Stunden 11 MB, Befehle 131 MB. Migration 040 auf dieser Kopie: 5,4 s.
- Tests: `rmm-scale-db.test.js` (TEST_DB, Pläne mit `enable_seqscan = off`, Verdichtung, Grenzen,
  Audit, Dubletten, Migration gegen Altbestand), `retention.test.js`, `rate-limit.test.js`,
  `db-pool.test.js`, `policies.test.js`.

## Software-Updates von Drittanbietern als Richtlinie (seit 30.09.2026, Welle 1)

WinGet-Aktualisierungen mit denselben Sicherheitsnetzen wie Windows Update. **Kein Agent-Update
nötig**: die Abfrage (`SOFTWARE_UPGRADES`, Tagestakt `software-inventory.js`) und die
Aktualisierung (`WINGET_UPGRADE`, ein Paket je Befehl, Argumente über `ArgumentList`, keine Shell)
kann der Agent seit 2.5; die Richtlinie wertet nur der Server aus.

- **Richtlinie** (`policies.js`, Gruppe „Software-Updates", nur Server): `swUpdateMode`
  off/report/auto (Vorgabe report), Fenster `swUpdateDay`/`swUpdateHour`/`swUpdateHours`
  (Vorgabe täglich 12 Uhr, 2 h, Europe/Berlin), `swUpdateRing` 0–3 (Vorgabe 3) und
  `swUpdateDelayDays` (Ring n wartet n × Tage, Vorgabe 2), `swUpdateAllow`/`swUpdateBlock`
  (neuer Typ `idlist`: Paket-IDs in Whitelist-Form `^[A-Za-z0-9][A-Za-z0-9.+_-]{1,120}$`, höchstens
  200, dedupliziert), `swUpdateReboot` never/notify (nie erzwungen), `swUpdateAlertAfter` (Erweitert,
  Vorgabe 3). Vorlagen: „Arbeitsplätze pflegeleicht" = automatisch, „Server vorsichtig" = nur
  melden. Editor: Textfeld mit Komma-Liste (`rmm-tools-ui.js`, `policyInputValue`).
- **Daten** (Migration 052): `rmm_swupdate_state` je Gerät × Paket (`available_since` = seit wann
  diese Version gemeldet ist, `attempts` je Version, `fail_streak`, Status detected/installing/
  installed/reboot_required/failed; bleibt nach der Aktualisierung als `installed` stehen, weil die
  Beobachtungszeit des nächsten Rings den Zeitpunkt braucht), `rmm_swupdate_approvals` (Paket ×
  Kunde bzw. global, approved/declined, `effective_at` für die Bedenkzeit),
  `rmm_swupdate_log` (Verlauf mit Ergebnis-Wort, Aufbewahrung 365 Tage), `rmm_agents.last_swupdate_install_at`.
- **Eingang** (`lib/winget.js`): `normalizeUpgrades` nimmt die Zeilen des Agenten (`data.upgrades`)
  oder eine Rohtabelle (`data.raw`, für künftige Agenten) — `parseUpgradeTable` liest Englisch und
  Deutsch (Id/ID, Available/Verfügbar, Source/Quelle), rechnet Spalten nach Anzeigebreite (breite
  Zeichen), erkennt von WinGet gekürzte IDs („…"), die zweite Tabelle der angehefteten Pakete und
  Fußzeilen. Quelle: gemeldet, sonst aus der ID (Store-Produktnummern `9…`/`XP…` → msstore).
  Nicht verwaltbar: Store, gekürzte ID, angeheftet, Version unbekannt.
- **Entscheidung** (`swupdates.js`, rein): off → unmanaged → Ausschlussliste → „nie" → „Jetzt
  freigeben" (gilt für Versionen mit `available_since ≤ decided_at`, überspringt Ringe, wirkt ab
  `effective_at`) → report = nur melden → Freigabeliste → auto. Bereit (`readiness`): Ring-Zeit,
  Beobachtungszeit des Rings darunter je Kunde, Paket UND Version (`patches.soakAllows`,
  `patchGateHours`), höchstens 3 Versuche je Version.
- **Takt** (`swupdate-engine.js`, alle 5 min, Lock 7748): hängende Befehle zurücksetzen
  (`releaseStuck`: abgelaufen/abgebrochen ohne Zustellung zählt nicht), dann je Gerät im Fenster
  bis zu 10 bereite Pakete als `WINGET_UPGRADE` mit `source 'patch'` und `expiresAt` = Fensterende;
  einmal je Fenster und Gerät; Demo-Kunden ausgenommen. Verweigert `command-queue` (Notbremse,
  Notaus, Vorfall, Richtlinie `softwareEnabled`), steht der Grund an der Zeile.
- **Sicherheitsnetze**: `WINGET_UPGRADE` hängt seit dieser Runde am Flag `patch_rollout`
  (Patch-Notbremse, auch von Hand); `lib/patch-brake.js cancelQueuedSwUpdates` bricht wartende
  Befehle der Richtlinie ab (aus `flag-routes.js` und `POST /api/rmm/patches/brake`). `source
  'patch'` ist Automatik → Notaus „Skripte und Automatik" und Vorfall-Modus greifen.
- **Ergebnis** (`agent-api.js` → `ingestResult`, auch für Aktualisierungen von Hand):
  `classifyResult` übersetzt WinGet-HRESULTs (0x8A15xxxx) und Installer-Codes (1603, 1618, 3010 …)
  in Wörter; „keine anwendbare Aktualisierung" sperrt die Version ohne Alarm; Neustart nötig →
  Neustart-Rückfrage ohne Frist (`swUpdateReboot` notify). `fail_streak ≥ swUpdateAlertAfter` →
  Alarm `kind 'swupdate'` (Warnung, von Hand auflösbar, „Ticket anlegen", im Monatsbericht),
  schließt sich bei Erfolg oder wenn das Paket nicht mehr gemeldet wird.
- **Routen** (`swupdate-routes.js`): `GET /api/rmm/swupdates?customerId=` (rmm.view; Pakete,
  Geräte mit Grund, Verlauf, Richtlinie, Notbremse), `GET /api/rmm/swupdates/summary` (Lagebild),
  `PUT /api/rmm/swupdates/approval` (rmm.patch.approve; Bedenkzeit des Kunden → `effective_at`;
  setzt Fehlversuche zurück), `POST /api/rmm/swupdates/scan` (rmm.patch.scan). Alles im Audit.
- **Oberfläche** (`public/rmm-swupdates-ui.js`): Kunde › RMM-Einstellungen › Software-Updates
  (`?abschnitt=software-updates`) mit Nach Paket / Nach Gerät / Verlauf; Lagebild-Kachel und
  Spalte „Software-Updates" (`app.js`).
- **Tests**: `swupdates.test.js` (Parser mit echten Ausgaben, Ergebnis-Wörter, Injection,
  Entscheidung, Ringe, Fenster), `swupdate-db.test.js` (Ende-zu-Ende gegen Wegwerf-DB, in `ci.sh`).
- **Erst nach Code-Signing** (Agent-Update): Rohliste mit Spalte „Quelle" und ungekürzten IDs vom
  Agenten (`data.raw`), `--source winget` beim Aktualisieren, Ergebnis je Paket strukturiert statt
  aus Exitcode/Text.

## Backup-Überwachung als Integration (seit 30.09.2026, Welle 2)

Strukturierte Überwachung von Veeam Backup & Replication, Veeam Agent for Windows und der
Windows-Server-Sicherung je Gerät und Job. **Kein Agent-Update nötig**: der Server reiht das
Bibliotheksskript `backup-monitor` (`data/script-library/backup-monitor.ps1`, nur lesend, **ohne
Parameter**, ASCII) als `RUN_SCRIPT` mit einer übernommenen Fassung ein (`lib/library-adopt.js`,
wie Prüfskripte der Checks, `source 'check'`) und wertet die Ausgabe aus.

- **Skript**: Veeam B&R über `Import-Module Veeam.Backup.PowerShell` bzw. `VeeamPSSnapIn`
  (`Get-VBRJob`, `Get-VBRBackupSession` der letzten 30 Tage, Ziel-Repository, `ScheduleOptions.NextRun`,
  `IsScheduleEnabled`, `BackupStats.BackupSize`); ohne Modul das Protokoll „Veeam Backup"
  (Quelle Veeam MP, 110/190). Veeam Agent über das Protokoll „Veeam Agent" (110 Start, 190 Ende,
  Jobname aus dem Meldungstext). Windows-Server-Sicherung über `Get-WBSummary` + `Get-WBJob
  -Previous 14`, sonst Protokoll `Microsoft-Windows-Backup` (4/14 ok; 5, 9, 17, 19, 20, 49, 50,
  517, 521, 546, 561 Fehler). Ausgabe: je Job eine Zeile `EMHA-BACKUP {json}` (Kopf `hdr` mit
  Produktzustand ok/not_installed/not_configured/error, Jobs `job`, Schluss `end` mit Jobzahl,
  `err` bei Skriptfehler); Zeiten als Unix-Sekunden, Läufe je Job so gekürzt, dass die 16 KB
  Ausgabe reichen (3–14).
- **Parser** (`lib/backup-parse.js`, rein, wirft nie): eine Zeile je Job, damit Kürzung und
  Schwärzung (`command-state.redactOutput`) höchstens einen Job kosten; fehlt `end` oder ist eine
  Zeile kaputt → `complete: false` (dann gilt kein Job als gelöscht). Ergebnisse aus Veeam-Enum
  (auch 0/1/2/-1), deutschen/englischen Wörtern, Ereignisstufe, WSB-Ereignis-ID, HRESULT und
  Meldungstext; Zeiten aus Unix, ISO, `/Date()/`, „30.09.2026 22:00", „9/30/2026 10:00 PM" (ohne
  Zone = Europe/Berlin, doppelte Herbststunde = erste, fehlende Frühjahrsstunde = +1 h);
  „Modul/Cmdlet fehlt" (EN/DE) → Produkte „nicht installiert".
- **Daten** (Migration 053): `rmm_backup_agents` (Produkte, eigener letzter Befehl
  `last_command_id`, `next_due_at`, `last_result_at`, `last_error`), `rmm_backup_jobs` (je Agent ×
  `job_key` = Produkt:Name; Stand aus den Läufen, Serien, `max_age_hours` je Job, `monitored`,
  `missing`, `alert_state`), `rmm_backup_runs` (eindeutig je Job × Start, Aufbewahrung 45 Tage —
  der Monatsbericht braucht den ganzen Vormonat; Oberfläche zeigt 30). Nicht mehr gemeldete Jobs
  werden nach 30 Tagen gelöscht (`retention.js`).
- **Regeln** (`backups.js`, rein): Fehler (letzter Lauf fehlgeschlagen, Alarm Fehler) vor
  Überfällig (letzte erfolgreiche — Warnung zählt — älter als `max_age_hours` bzw.
  `backupMaxAgeHours`, Vorgabe 26 h, Alarm Fehler; noch nie erfolgreich: ab Erstsichtung + Schwelle)
  vor Warnung (Alarm Warnung ab `backupWarnAfter` in Folge, Vorgabe 3) vor Erfolgreich.
  Unbekannt: kein Ergebnis seit 3 × Intervall + 15 min (Erfolgreich/Warnung werden unbekannt,
  Fehler/Überfällig bleiben; `hold`: Alarm weder öffnen noch schließen). Nicht überwacht: von
  Hand, Zeitplan aus (außer bei Fehler), nicht mehr gemeldet. Alle Vergleiche in absoluten
  Millisekunden — die Zeitumstellung verschiebt nichts; 26 h tragen die 25-h-Nacht.
  `alarmDecision`: öffnen nur bei neuem Grund (`alert_state`), deshalb öffnet ein von Hand
  aufgelöster Alarm nicht je Takt neu.
- **Takt** (`backup-engine.js`, alle 5 min, Lock 7763): je aktivem Agent (ohne Demo-Kunden,
  nur online, höchstens 200 je Takt, nie zwei offene) nach `pollInterval`: Richtlinie
  `backupMonitor` off/auto/on — auto = Server-Rollen im Intervall `backupIntervalMinutes`
  (Vorgabe 120), andere Geräte einmal am Tag, bis ein Produkt gefunden ist. Danach Ampel und
  Alarme aller Jobs (Überfällig entsteht durch Zeitablauf). Verweigert `command-queue` (Notaus
  „Skripte und Automatik", Vorfall, `scriptsEnabled`), steht der Grund in `last_error`.
- **Ergebnis** (`agent-api.js` → `ingestIfOwn`): nur der eigene Befehl des Agenten zählt (ein von
  Hand gestartetes `backup-monitor` bleibt Rohausgabe). Jobs/Läufe per Upsert, `summarize`
  (letzter Lauf, Serien, letzte erfolgreiche inkl. `LastSuccessfulBackupTime`), `missing` bei
  vollständigem Ergebnis, dann `evaluateAgent`.
- **Alarme**: `rmm_alerts kind 'backup'`, Titel „Datensicherung: <Job>", `ticket_external_id =
  backup:job:<id>` (stabil je Job: ein neuer Alarm landet im offenen Ticket; `alertWhereFor` in
  `lib/alert-tickets.js` kennt die Form, damit „Ticket geschlossen" den Alarm auflöst). Ticket über
  `alertTickets.flush` mit `force` = Richtlinie `backupTicket` (Vorgabe an). Normal von Hand
  auflösbar, steht im Monatsbericht.
- **Routen** (`backup-routes.js`): `GET /api/rmm/backups?customerId=|deviceId=` (rmm.view; Jobs mit
  Ampel und Laufleiste, Geräte mit Produkten, Richtlinie), `GET /api/rmm/backups/jobs/:id`
  (Verlauf 30 Tage, Alarme), `PATCH /api/rmm/backups/jobs/:id` (rmm.checks.edit; `maxAgeHours`
  1–720 oder null, `monitored`; bewertet sofort neu), `POST /api/rmm/backups/poll`
  (rmm.command.inventory; Demo-Kunde 409), `GET /api/rmm/backups/summary` (Lagebild). Audit.
- **Oberfläche** (`public/rmm-backup-ui.js`): Kunde › RMM-Einstellungen › Datensicherung
  (`?abschnitt=datensicherung`), Geräteansicht › Überblick (nur mit gefundenem Programm), Kachel
  „Sicherungen mit Problemen" und Spalte „Datensicherung" im Lagebild (`app.js`). Laufleiste
  `.run-strip` zentral in `shared/tokens.css` (Katalog `design.html`), jede Zelle mit Zeichen.
  Spalte „Letzte erfolgreiche Sicherung“ = Start des letzten Laufs mit Ergebnis Erfolg
  (`backups.successView`, aus `rmm_backup_runs`); Warnungen stehen getrennt („danach nur Warnung …“,
  im Detail „Letzte Warnung“). `rmm_backup_jobs.last_success_at` bleibt unverändert und treibt die
  Überfällig-Prüfung (eine Warnung zählt dort als durchgeführte Sicherung).
- **Monatsbericht** (`rmm-monthly-report-routes.js backupStats`): Kennzahl in der Übersicht und
  Abschnitt „Datensicherung" (Läufe, Erfolgsquote, Warnung, Fehler, letzte erfolgreiche, Stand heute).
- **Demo**: Musterbau HV-01 (Veeam: „Server täglich" ok, „Exchange und SQL" 3 Warnungen → Alarm,
  „Offsite-Kopie" 3 Tage ohne Lauf, Schwelle 48 h → Überfällig-Alarm), SRV-DC01 (WSB ok),
  SRV-FILE01 ohne Programm. Nachzug für schon befüllte Demo-Kunden: `seed-demo.js runBackups`
  (Marke `rmm_demo_backups`).
- **Tests**: `lib/backup-parse.test.js` (DE/EN, leer, Modul fehlt, gekürzt, Schwärzung, Zeiten
  über die Zeitumstellung, Skript nur lesend), `backups.test.js` (Ampel, Überfällig inkl.
  Zeitumstellung, Frische, Alarmentscheidung), `backup-db.test.js` (Ende-zu-Ende gegen Wegwerf-DB,
  in `ci.sh`), `seed-demo-rmm.test.js` (Demo passt zur Regel).
- **Grenzen**: Veeam-Agent-Jobs, die ein B&R-Server verwaltet, erscheinen dort nur, soweit
  `Get-VBRJob` sie liefert; Veeam Agent standalone ohne Ziel/Größe (nur Ereignisprotokoll).
- **Doppelt überwacht**: Checks mit `template_key 'backup'` (ältere Vorlage „Backup-Überwachung
  Server") urteilen auf Geräten, die die Datensicherung überwacht (`backup-engine.coveredDevices`:
  überwachter Job, `rmm_backup_agents.monitoring` = Richtlinie nicht aus, Ergebnis < 2 Tage),
  „in Ordnung" mit Wert „unterdrückt: …" (`backups.supersedes`, `rmm-monitor.js`) — kein Skript,
  kein Alarm, ein offener schließt sich. Hinweis „Doppelt überwacht" im Abschnitt (Route `legacy`).
  Gewählt statt eines bloßen Hinweises, weil die Unterdrückung an der Quelle auch greift, wenn
  niemand die Vorlage entfernt.
- **Demo fortschreiben** (`backup-engine.refreshDemo`, im Takt, nur Kunden aus
  `lib/demo-customers.js`): je Tag ein Lauf mit dem Ergebnis des letzten, Meldung „[Demo] …",
  Job mit Seed-`alert_state 'overdue'` bleibt ohne Lauf; `last_result_at` bleibt frisch.

## Virenschutz-Überwachung, herstellerunabhängig (seit 30.09.2026, Welle 4)

Gleiche Architektur wie die Backup-Überwachung: **kein Agent-Update**, der Server reiht das
Bibliotheksskript `av-monitor` (`data/script-library/av-monitor.ps1`, nur lesend, **ohne
Parameter**, ASCII) als `RUN_SCRIPT` einer übernommenen Fassung ein (`source 'check'`) und wertet
die Ausgabe aus. Dieselben Sicherungen: Notaus/Vorfall/`scriptsEnabled` über `command-queue`,
Demo-Ausschluss, ein offener Befehl je Gerät, Takt mit Lock, Alarm-Dedup über `alert_state` und
stabile Ticket-IDs.

- **Skript**: `root/SecurityCenter2` `AntiVirusProduct`/`FirewallProduct` (nur Arbeitsplatz-Windows;
  auf Servern — `Win32_OperatingSystem.ProductType` 2/3 — fehlt der Namespace, das ist „not_available",
  kein Fehler), `Get-MpComputerStatus` (AMRunningMode, AMServiceEnabled, AntivirusEnabled,
  RealTimeProtectionEnabled, IsTamperProtected, AntivirusSignatureAge/-LastUpdated, Quick-/FullScanEndTime,
  Versionen), `Get-MpThreatDetection` der letzten 30 Tage (höchstens 25, Name/Schwere aus `Get-MpThreat`),
  `Get-NetFirewallProfile`, Drittprodukte über Dienstnamen und die Uninstall-Registry (Sophos, ESET,
  Bitdefender, Kaspersky, Trend Micro, SentinelOne, CrowdStrike, Webroot, G DATA, Avast/AVG;
  installiert, Dienst läuft, Version aus DisplayVersion bzw. der Dienst-EXE). Zeilen `EMHA-AV {json}`:
  `hdr`, `prod`, `fw`, `def`, `tp`, `thr`, `end` (Zeilenzahlen), `err`. Teilfehler → Exit 1 und
  `partial` im Kopf, nie Abbruch.
- **Parser** (`lib/av-parse.js`, rein, wirft nie): `decodeProductState` — Masken aus `iwscapi.h`:
  Zustand `0xF000` (0 aus, 0x1000 an, 0x2000 pausiert, 0x3000 abgelaufen), Signatur `0x00F0` (0
  aktuell, 0x10 veraltet), Hersteller `0x0F00` (0x100 Microsoft). Belegt mit 397568 (Defender an),
  393472 (Defender aus), 266240 (Drittprodukt an), 397584 (veraltet), 270352 (pausiert).
  Wahrheitswerte/Dienststatus/Erkennungsstatus deutsch und englisch (auch `ThreatStatusID`, Rückfall
  auf `ActionSuccess`+`CleaningActionID`), Zeiten über `backup-parse.parseWhen`, Pfade gekürzt
  (`shortenPath`: Präfix weg, Laufwerk + „…" + letzte zwei Teile, ≤ 120 Zeichen).
- **Daten** (Migration 054): `rmm_av_agents` (je Agent: eigener letzter Befehl, `next_due_at`,
  `last_result_at`, `last_error`, `os_server`, `sc_state`, `products` = `av.mergeProducts`,
  `defender`, `firewall`, `sig_updated_at`, `last_scan_at`, `alert_state` '' | none | rtp_off |
  outdated, `monitoring`), `rmm_av_threats` (eindeutig je Agent × DetectionID, `alerted`;
  Aufbewahrung 45 Tage, `retention.js`).
- **Regeln** (`av.js`, rein): `mergeProducts` führt Sicherheitscenter (maßgeblich für „aktiv" auf
  Arbeitsplätzen), Defender (Modus Normal = aktiv, Passiv/EDR = nicht aktiv; Echtzeitschutz) und
  Dienste zusammen; ein Drittprodukt nur über seinen Dienst zählt als aktiv, solange der Dienst läuft.
  `evaluate`: none (kein aktives Produkt, Alarm Fehler) vor rtp_off (alle aktiven ohne Echtzeitschutz,
  Alarm Fehler) vor outdated (alle wirksamen Produkte veraltet — Defender nach Alter aus
  `sig_updated_at` gegen `avMaxSignatureAgeDays`, sonst Flag des Sicherheitscenters; Warnung) vor ok.
  Hinweis (kein Alarm) bei zwei aktiven Produkten (Dienst-only-Produkte auf Arbeitsplätzen zählen
  nicht mit). Frische wie Backup: ok/outdated → unknown mit `hold` nach 3 × Intervall + 15 min.
  `threatsToAlert`: nicht gemeldet und (aktiv/nicht entfernt/unbekannt oder ≤ 72 h alt).
- **Sperre** (Nachprüfung Welle 4, `lib/engine-lock.js`): `ingestIfOwn` (Ergebnis aus agent-api) und
  die Neubewertung nach einer Änderung in der Oberfläche bewerten per `evaluateLocked` in einer
  Transaktion unter `pg_advisory_xact_lock(LOCK)` — derselbe Schlüssel wie der Takt, sonst legten
  beide gleichzeitig je einen Alarm an. Zweite Sicherung: Migration 055, partieller Eindeutigkeits-
  index `idx_alerts_engine_open_unique` (ein offener Alarm je `kind` 'backup'/'av' und
  `ticket_external_id`; vorhandene Doppelte schließt die Migration, der jüngste bleibt), Anlegen mit
  `ON CONFLICT DO NOTHING` und Übernahme des vorhandenen. Gilt genauso für `backup-engine.js`.
- **Takt** (`av-engine.js`, alle 5 min, Lock 7773): je aktivem Agent (ohne Demo-Kunden, nur online,
  höchstens 200 je Takt, nie zwei offene) im Intervall `avIntervalMinutes` (Vorgabe 240); danach
  `evaluateAgent` für alle mit Stand. Richtlinie aus → kein Befehl, Zustandsalarm schließt.
- **Alarme**: `rmm_alerts kind 'av'`, Zustand `ticket_external_id = av:agent:<agentId>` (Titel
  „Virenschutz: Kein wirksamer Virenschutz | Echtzeitschutz aus | Virensignaturen veraltet", ein
  Alarm, der bei Zustandswechsel umgestellt wird), Bedrohungen `av:threats:<agentId>` (kritisch,
  „Bedrohung erkannt: <Name>" bzw. „n Bedrohungen erkannt"; neue Funde landen im offenen Alarm,
  schließt nur von Hand/Ticket). `lib/alert-tickets.js`: `alertWhereFor` und `EXTERNAL_ID_RE` kennen
  `av:agent|threats:<id>` — dabei auch `backup:job:<id>` nachgetragen (vorher lehnte „Ticket
  geschlossen" eine Meldung mit Backup-ID komplett ab). Ticket mit `force` = `avTicket`.
- **Schnellscan** (`POST /api/rmm/av/agents/:id/quick-scan`, Recht `rmm.command.service` — hat auch
  `rmm-operator`; ein eigenes Recht hätte alle `stack-perms.js`-Kopien berührt): nur wenn Defender
  aktiv ist, nicht bei Demo-Kunden. `av-engine.quickScan` reiht das Bibliotheksskript
  `defender-quick-scan` mit `Apply: true` als `RUN_SCRIPT source 'manual'` ein — damit greifen
  Richtlinie, Notaus und die **Bedenkzeit** (`rmm-hold.decideCommand`, Antwort 202 „held")
  unverändert. `defender-quick-scan` bekam dafür `timeoutSeconds: 1200` (Bibliothek v2; vorher
  schnitt das Standardlimit von 300 s Signatur-Update + Scan ab). Die nächste Abfrage rückt auf
  +30 min.
- **Routen** (`av-routes.js`): `GET /api/rmm/av?customerId=|deviceId=` (rmm.view),
  `GET /api/rmm/av/agents/:id` (Produkte, Firewall, Erkennungen 30 Tage, Alarme),
  `POST /api/rmm/av/poll` (rmm.command.inventory; Demo 409), Schnellscan (oben),
  `GET /api/rmm/av/summary` (Lagebild). Audit bei Abfrage und Befehl.
- **Oberfläche** (`public/rmm-av-ui.js`): Kunde › RMM › Virenschutz (`?abschnitt=virenschutz`,
  Kennzahlen als Filter, Tabelle je Gerät), Geräteansicht › Überblick (`#dev-av`), Detaildialog,
  Kachel „Geräte ohne wirksamen Virenschutz" und Spalte „Virenschutz" im Lagebild (`app.js`).
- **Doppelt überwacht**: Checks der Art `defender_off` urteilen auf frisch überwachten Geräten
  (`av-engine.coveredDevices`: `monitoring`, Ergebnis < 2 Tage) „in Ordnung" mit „unterdrückt: …"
  (`av.supersedes`, `rmm-monitor.js`) — beseitigt die Fehlalarme bei Drittanbieter-Virenschutz.
  Die `eventlog_match`-Checks der Vorlage „Sicherheit" für Defender-Erkennungen (1116/1015/1117/1118;
  Schlüssel aus der Vorlagendefinition abgeleitet, `av.DEFENDER_DETECTION_TEMPLATES`) alarmieren
  weiter (Entscheidung: eine Bedrohung nie später als vorher). Hat das Gerät einen offenen Alarm aus
  einem dieser Checks, legt `av-engine.evaluateAgent` keinen Bedrohungsalarm an, sondern hängt
  `av.threatAppendText` (Name, Status, Pfad gekürzt) an dessen `detail` und markiert die Funde als
  gemeldet; sonst eigener Alarm `av:threats:<id>`. Kommt die Abfrage vor dem Ereignis-Check (selten),
  kann es zwei Alarme geben.
- **Backup-Vorlage (Fehler aus Welle 2 behoben)**: `rmm_checks.template_key` trägt den Schlüssel des
  Vorlageneintrags (`bak-…`), nicht die Vorlagen-ID `backup` — die Unterdrückung griff bei echten
  Vorlagen-Checks nie. `backups.LEGACY_KEYS` leitet die Schlüssel aus `CHECK_TEMPLATES.backup` ab
  (`supersedes`, `rmm-monitor.js`, Zähler `legacy` in `backup-routes.js`).
- **Monatsbericht** (`rmm-monthly-report-routes.js avStats`, `avKpiLine`): Zeile in der Übersicht
  und Abschnitt „Virenschutz" (Geräte mit/ohne wirksamen Schutz, Signaturen veraltet, ohne Stand;
  Tabelle je Gerät mit Produkt, Stand heute, Signaturen, Bedrohungen im Monat; Liste der Erkennungen
  des Monats). Ohne überwachte Geräte ein Hinweissatz.
- **Demo**: Musterbau — Defender geschützt (Arbeitsplätze, Server ohne Sicherheitscenter), PC-VOGEL
  Sophos (Defender passiv), PC-BAUHOF-01 Signaturen 9 Tage (Warnung + Alarm), NB-HOFFMANN ohne
  Virenschutz (Alarm), PC-EMPFANG Erkennung in Quarantäne (kritischer Alarm). Produkte über
  `av.mergeProducts` aus einem erfundenen Skriptergebnis (`seed-demo-rmm.avDemoParsed`). Nachzug:
  `seed-demo.js runAv` (Marke `rmm_demo_av`). **Fortschreiben** (`av-engine.refreshDemo`, nur
  Demo-Kunden): alle Zeitpunkte (Stand, Signaturen, Scan, Erkennungen) wandern um die vergangene Zeit.
- **Tests**: `lib/av-parse.test.js` (productState mit echten Werten, DE/EN, Server, gekürzt,
  Fehlerfälle, Skript nur lesend), `av.test.js` (Regeln, Hinweis, Frische, Alarmentscheidung,
  Bedrohungen, Demo passt zur Regel), `av-db.test.js` (Ende-zu-Ende gegen Wegwerf-DB, in `ci.sh`).
- **Hersteller-Cloud (Erweiterungsstelle, noch kein Code)**: Sophos Central (OAuth2
  Client-Credentials → `whoami` → Tenant-Region; `GET /endpoint/v1/endpoints` mit `health`,
  `tamperProtectionEnabled`, `assignedProducts`; Alerts `GET /common/v1/alerts`) und ESET PROTECT
  (Cloud-API bzw. On-Prem-Server mit Dienstkonto; Geräte, Status, Erkennungen). Vorgesehen: ein
  Modul `lib/av-cloud-<hersteller>.js` mit `fetchDevices(creds)` → `[{ hostname, serial?, product,
  version, rtp, sigCurrent, lastSeen, threats[] }]`, Zugangsdaten verschlüsselt je Kunde
  (`crypto-fields`, Einstellungen des Kunden), Abgleich über Hostname/Seriennummer (`device-match.js`)
  und Einspeisung als weitere Quelle in `av.mergeProducts` (`source: "cloud"`), ohne die Regeln zu
  ändern. Handbuch sagt „kommt, sobald Zugangsdaten vorliegen".

## RMM-Monatsbericht (seit 24.09.2026, Sammelmail-Umbau ebenfalls 24.09.2026)

PDF je Kunde (Geräte, Patchstand, Speicherplatz, Sicherheit, Alarme des Monats) aus vorhandenen
RMM-Tabellen (Migrationen 003–030), keine eigene Tabelle. Abrufbar einzeln in der RMM-Ansicht eines
Kunden ("Monatsbericht" im Mehr-Menü, `GET /api/customers/:id/rmm-monthly-report?month=JJJJ-MM`,
Vormonat als Vorgabe) und als ZIP für alle Kunden mit Agenten (`GET
/api/rmm/monthly-reports.zip?month=JJJJ-MM`, `doku/rmm/rmm-monthly-report-routes.js`,
`doku/lib/rmm-monthly-report.js`).

**Abschnitt Sicherheit** zeigt neben Virenschutz und Verschlüsselung jetzt auch die
Windows-Firewall (Zeichen + Wort, z. B. „✓ aktiv" / „✕ nicht aktiv" / „– unbekannt"). Der Agent
meldet dafür nur EIN Bit — `firewallOk` ist nur `true`, wenn alle drei Profile (Domäne, Privat,
Öffentlich) an sind (`agent/Emha.Collector/Collectors/MetricsCollector.cs`); eine Aufschlüsselung
je Profil gibt es weder im Agenten noch in der Datenbank (`rmm_device_metrics.firewall_ok` ist eine
einzelne Spalte). Der Bericht zeigt deshalb den einen zusammengefassten Stand, „unbekannt" ohne
Messwert — nie geraten. Dieselbe Reihenfolge (Virenschutz, Firewall, Verschlüsselung) wie im
Compliance-Bericht (`rmm-report.js`).

**Automatischer Versand** (Ereignis `doku.rmm_report_monthly`, Vorgabe aus — der Betreiber schaltet
ihn selbst in seinem Konto ein) läuft am 1. jedes Monats, 06:00–07:59 Europe/Berlin
(`createMonthlyReportJob`, Muster wie `lib/deadline-digest.js`). Er schickt **EINE Sammelmail** an
die Abonnenten von `tool-doku` mit den PDFs ALLER Kunden mit Geräten im Anhang und einer kurzen
Übersicht je Kunde im Mailtext (Geräte, davon offline, Patches offen, Laufwerke knapp — keine
Gerätenamen, keine Einzelalarme). Sprengen Anzahl (> 20) oder Gesamtgröße (> 10 MB) der PDFs die
Anhang-Grenzen aus `settings/lib/validate.js`' `parseAttachments()`, teilt
`packReportsByLimit()` die Sammelmail in mehrere Mails „Teil 1/2 …" auf — nie fällt dabei still ein
Kunde raus, ein einzelnes PDF über der Grenze bekommt notfalls einen eigenen Teil. `dedupeKey` ist
`doku.rmm_report_monthly:JJJJ-MM` bzw. mit Teilnummer `doku.rmm_report_monthly:JJJJ-MM:N`; settings
schützt darüber eine Stunde lang vor Doppelversand desselben Teils.

## Skript-Vorlagenbibliothek (RMM, seit 24.09.2026)

Fertige, geprüfte PowerShell-Bausteine aus dem Alltag eines Systemhauses (Datenträgerbereinigung,
Laufwerksbelegung, Windows-Update-Status, Defender-Schnellscan, BitLocker-Status, lokale Admins,
Autostart-Einträge, Uptime, …), damit niemand ein Skript für „Temp-Ordner leeren" jedes Mal neu
schreibt. Die Bibliothek ist **nicht direkt ausführbar** — sie ist read-only, ein Admin übernimmt
einen Baustein erst per Klick als eigenes Skript (`rmm_scripts`/`rmm_script_versions`, Migration
023) und durchläuft dabei dieselbe Prüfung, Versionierung und Freigabelogik wie ein von Hand
eingegebenes Skript.

### Dateien

- `doku/data/script-library/index.json` — Liste der Bausteine: `id` (kebab-case), `name`,
  `category`, `description`, `file`, `version` (ganzzahlig, hochgezählt bei jeder inhaltlichen
  Änderung), `language`, `parameters` (dieselbe Form wie bei einem selbst angelegten Skript —
  `scripts.js`s `validateParamSpec`), `requiredRights`, `estimatedRuntime`, `changesSystem`
  (bool), `minWindowsVersion`.
- `doku/data/script-library/*.ps1` — der eigentliche Text, referenziert über `file`. Jedes Skript:
  `#Requires -Version 5.1`, `$ErrorActionPreference = 'Stop'`, try/catch, eine kurze
  `ERGEBNIS:`-Zeile gefolgt von `Details:`, Exit 0/1/2 (ok/Warnung/Fehler). Server (`command-state.js`
  `normalizeResultStatus`, `doku/rmm/agent-api.js`, `job-engine.js`, `checks.js`, `rmm-monitor.js`,
  `retention.js`) und Oberfläche (`rmm-tools-ui.js`/`rmm-automation-ui.js` `runBadge`, `app.js`
  `COMMAND_STATUS_LABELS`) kennen seit dieser Vorbereitung einen eigenen Endzustand `warning`
  (Anzeige „! Warnung"): Exitcode 1 bei einem RUN_SCRIPT-Befehl gilt als Warnung, Exitcode ≥ 2
  weiterhin als Fehlschlag. Ein `script_check` (Prüfskript als Check) löst bei `warning` KEINEN
  Fehler-Alarm aus — nur `failed` zählt gegen die Fehlerschwelle; eine eigene Alarmstufe für
  Warnungen ist bewusst nicht gebaut (Betreiberentscheidung, optional für später). **Wirksam wird
  das erst mit der nächsten signierten Agent-Version** (`AgentService.cs`: `RUN_SCRIPT` mit
  Exitcode 1 meldet dann direkt `status: "warning"` statt `"failed"`) — bis dahin (und für jeden
  Agenten, der nicht aktualisiert wurde) meldet der Agent weiterhin `failed` + `exitCode: 1`, und
  der Server ordnet das für RUN_SCRIPT-Befehle bereits jetzt serverseitig als `warning` ein
  (Rückwärtskompatibilität, kein Warten auf den Rollout nötig). Für von Hand eingegebene
  PowerShell-/CMD-Befehle (RUN_POWERSHELL/RUN_CMD) gilt die Konvention nicht — dort bleibt
  Exitcode 1 ein echter Fehlschlag. 1 vs. 2 unterschied vorher nur die Kurzausgabe/das Vorzeichen
  der Meldung, nicht den gemeldeten Laufstatus — das ist mit `warning` behoben. Kein
  Netzwerkzugriff, keine Geheimnisse, keine destruktive Aktion ohne einen booleschen Parameter
  `Apply` (Standard `false` = nur melden). Parameter kommen wie
  bei jedem übernommenen Skript als vorab gesetzte Variablen herein, kein `param()`-Block — ohne
  Übernahme (z. B. beim reinen Syntaxtest) sind sie leer, jedes Skript fällt dann auf einen
  sicheren Standardwert zurück.
- `doku/rmm/script-library.js` — liest und prüft `index.json` + `*.ps1` (Schema, Bijektion Datei↔
  Eintrag, verbotene Muster wie `Invoke-WebRequest`/`iwr`/`curl`/`wget`/`DownloadString`/
  `Invoke-Expression`/`iex`/Klartext-Kennwörter, und lässt jeden Text zusätzlich durch
  `scripts.validateVersionInput` laufen), zwischengespeichert nach dem ersten Laden.
- `doku/rmm/script-library-routes.js` — `GET /api/rmm/script-library` (Liste, `rmm.view`),
  `GET /api/rmm/script-library/:id` (Detail, Code nur mit `rmm.script.run`/`rmm.scripts.edit`),
  `POST /api/rmm/script-library/:id/adopt` (**Admin-Pflicht `rmm.scripts.edit`**) — ohne
  `targetScriptId` legt das ein neues `rmm_scripts`-Objekt an, mit `targetScriptId` veröffentlicht
  es eine neue Version eines bereits übernommenen eigenen Skripts (Sperre: das Zielskript muss aus
  demselben Bibliothekseintrag stammen).
- `doku/public/rmm-script-library-ui.js` — Reiter „Bibliothek" unter RMM → Skripte
  (`#/rmm/skripte/bibliothek`): Suche/Kategorie-Filter, Detailseite (Beschreibung, Parameter,
  Rechte/Laufzeit/Mindestversion, Code in `<pre>`), „Als eigenes Skript übernehmen" (eigene Seite
  mit Name/Kunde/Kategorie, `#/…/uebernehmen`). Ist eine bereits übernommene Fassung veraltet,
  zeigt sowohl die Bibliotheks-Detailseite als auch das übernommene Skript selbst einen Hinweis
  „Neue Bibliotheksversion verfügbar" mit Zeilen-Diff (wiederverwendet `DokuDiff`/`docDiffRowHtml`
  aus der Dokumenten-Versionshistorie, kein zweites Diff-Bauteil) und einem Knopf „Als neue Version
  übernehmen".

### Herkunft und Versionsvergleich

Migration `033_script_library_adoption.sql` fügt `rmm_scripts.library_id` und
`.library_version` hinzu (beide `NULL` bei einem selbst angelegten Skript). Beim Übernehmen wird
die Bibliotheks-`id`/`version` gespeichert; `library.isOutdated(adoptedVersion, currentVersion)`
vergleicht das gegen die aktuelle `index.json`-Version desselben Eintrags.

### Tests

`doku/script-library.test.js` (Schema, Bijektion, Pflichtkopf/Exit-Code-Konvention per
Textprüfung, verbotene Muster, Versionsvergleich, Fehlerpfade gegen eine Fixture-Bibliothek),
`doku/script-library-routes.test.js` (Admin-Pflicht, Validierung, Herkunft — Pool-Double wie bei
`device-file-routes.test.js`), `doku/script-library-dockerfile.test.js` (die eigentliche
Bibliothek liegt unter `data/`, `dockerfile-copy.test.js` prüft nur `.js`-`require()`-Ketten und
würde ein fehlendes `COPY data ./data` nicht bemerken). Ein echter PowerShell-Parse
(`[System.Management.Automation.Language.Parser]::ParseFile`) jeder `.ps1` lief einmalig gegen
`mcr.microsoft.com/powershell:lts-alpine-3.20` (danach wieder entfernt) — im Testcontainer selbst
ist kein PowerShell verfügbar, die laufende CI verlässt sich auf die Textprüfung.

## IT-Dokumentation Runde 3: sechs Reiter, Zugänge, Papierkorb, Schränke, Werkzeuge (seit 22.09.2026)

Befund vor der Runde: neun Reiter, davon zwei fachlich derselbe Datensatztyp (Provider und
Zugangsdaten unterschieden sich nur in Kundennummer bzw. Rotationsintervall) und einer von
Dokumenten überholt (Notizen); Tags, Papierkorb, Anhänge und Sortierung waren über die
Datensatztypen ungleich verteilt; Schränke hatten mehrere seit Längerem bekannte Lücken (siehe
unten). Diese Runde führt auf sechs Reiter zusammen, gleicht die Querfunktionen für **alle**
Datensatztypen an und baut Schränke sowie drei neue Werkzeuge aus. Vertrag und Entscheidungen:
[docs/superpowers/specs/2026-09-22-doku-runde3-design.md](../superpowers/specs/2026-09-22-doku-runde3-design.md).

### Die sechs Reiter

> Stand September 2026. Seit 2026-12-23 ist jeder Abschnitt ein eigener Reiter des Kunden, die `?tab=`-Schlüssel sind geblieben
> (Assets, Microsoft 365 und Schränke kamen als eigene Abschnitte dazu); siehe „Kundenseite: eine Reiterreihe“.

| Reiter (`?tab=`) | Bezeichnung | Inhalt |
|---|---|---|
| `network-overview` | Netzwerk | wie bisher je Standort, plus Abschnitt **IP-Plan** (siehe Werkzeuge unten) und ein **VLAN**-Abschnitt (Kurzliste, Link auf die eigene Seite `#/kunden/:id/vlans`) |
| `general-devices` | Geräte | seit dem Navigations-Umbau kein IT-Doku-Reiter mehr: Kunde › Geräte (Liste, „Gerät anlegen“, „Importieren“, Sammelaktionen); `?tab=general-devices` leitet um |
| `users` | Benutzer | unverändert, plus Tags, Verknüpfungen und die Off-/Onboarding-Checkliste (siehe unten) |
| `access-credentials` | Zugänge | Zugangsdaten **und** die ehemaligen Provider in einer Liste, Feld `kategorie` |
| `licenses` | Lizenzen & Verträge | oben die Lizenztabelle, darunter unverändert der frühere Assets-Reiter als Abschnitt „Verträge & Dienste" |
| `documents` | Dokumente | unverändert, die ehemaligen Notizen sind darin migrierte Dokumente im Ordner „Notizen" |

Alte Aufrufe bleiben gültig und leiten um: `?tab=providers` → `access-credentials`,
`?tab=notes` → `documents`, `?tab=assets` → `licenses` (springt zusätzlich einmalig zum Abschnitt
„Verträge & Dienste"). `#/kunden/:id/dokumente` ist unverändert erreichbar.

Über den Reitern steht bei anstehenden oder überfälligen Fristen eine **Fristen-Leiste**
(„N Fristen in 90 Tagen · M überfällig", aus `GET /api/ablauf?customerId=&days=90`, Link auf
`#/ablauf`); bei 0/0 wird nichts angezeigt. Die Toolbar trägt zusätzlich „Verlauf"
(`#/verlauf/:id`) und „Fristen" (`#/ablauf?kunde=:id`). Ein Deep-Link `?tab=<reiter>&open=<id>`
öffnet den Bearbeiten-Dialog des betreffenden Datensatzes direkt (z. B. aus dem IP-Plan oder aus
der Schrank-Ansicht heraus).

### Zugänge (vormals Provider + Zugangsdaten)

Der frühere Reiter „Provider" ist weg; `access-credentials` heißt jetzt **Zugänge** und führt
beide früheren Datensatztypen in einer Liste. Neues Pflichtfeld `kategorie` mit vier Werten:
**Provider**, **Anwendung**, **Portal**, **Sonstiges** (Vorgabe „Anwendung"), dazu `kundennummer`
(frei, nur bei Providern typischerweise gefüllt). Die Kategorie ist als Auswahlfeld, Spalte und
Filter-Chip vorhanden, genau wie der Gerätetyp-Filter bei Geräten. Ein ungültiger Wert wird
**vor** dem Speichern mit 400 abgelehnt, nie stillschweigend übernommen. Der PDF-Export gruppiert
die Zugänge nach Kategorie (eine Tabelle je Kategorie mit Anzahl in der Überschrift) statt eines
eigenen Provider-Abschnitts. Der Bulk-Import kennt `providers` weiterhin als Alias-Ziel
(importiert nach `access-credentials`, Kategorie fest auf „Provider").

### Dokumente: migrierte Notizen und abhakbare Aufgabenlisten

Notizen (`notes`/`note_steps`) sind als eigener Reiter und Datensatztyp entfallen — sie waren
durch Dokumente ohnehin überholt (siehe unten, „Wofür — und wofür nicht"). Jede vorhandene Notiz
ist als Dokument im Ordner „Notizen" migriert: der Freitext plus die Schritte als
Markdown-Aufgabenliste (`- [ ]`/`- [x]`), erledigte Schritte tragen einen Hinweis, wer und wann
abgehakt hat. Die alten Routen (`/api/customers/:id/notes`, `/api/notes/:id`,
`/api/note-steps/:id`) gibt es nicht mehr.

Der Markdown-Renderer stellt `- [ ]`/`- [x]`-Zeilen als Checkbox-Listen dar — in der
Dokument-Ansicht sind diese Checkboxen jetzt **klickbar** (mit Schreibrecht, außerhalb des
Papierkorbs): ein Klick ruft `POST /api/documents/:id/task {index, checked}` auf, ersetzt die
n-te Aufgabenzeile im Text, erhöht die Fassung und schreibt die Vorfassung in die
Versionshistorie („Aufgabe abgehakt"/„Aufgabe geöffnet"). Die Häkchen gelten für alle, die das
Dokument sehen — ein Hinweissatz unter der (letzten) Liste sagt das ausdrücklich.

### Querfunktionen, jetzt für alle sechs Datensatztypen

- **Tags**: zusätzlich zu Geräten/Lizenzen/Dokumenten/Assets jetzt auch für Benutzer
  (`it_user`) und Zugänge (`access_credential`) — Tag-Feld im Dialog, Tags-Spalte, Filter-Chip.
- **Anhänge**: jeder der sechs Datensatztypen (Geräte, Benutzer, Zugänge, Lizenzen, VLANs, plus
  Rack-Geräte/Schränke wie bisher) sowie Dokumente und Assets haben einen Abschnitt „Anhänge"
  (Liste mit Name, Größe, Datum, hochladender Person; Bilder mit Vorschau). Herunterladen erzwingt
  serverseitig `Content-Disposition: attachment`, `Content-Type: application/octet-stream` und
  `X-Content-Type-Options: nosniff` — ein Upload wird im Browser nie ausgeführt, nur
  heruntergeladen. Ein Anhang an einem unbekannten Datensatz ist ein 404, nicht ein stiller Erfolg.
- **Papierkorb** für Geräte, Benutzer, Zugänge, Lizenzen und VLANs (Dokumente und Assets hatten
  bereits einen eigenen). Löschen legt Zeile, Tags, Verknüpfungen und Anhang-Metadaten in eine
  gemeinsame Ablage (`record_trash`), löscht dann erst die Originalzeile; Anhang-**Dateien**
  bleiben liegen, bis der Papierkorb-Eintrag selbst verschwindet. „Wiederherstellen" fügt die
  Zeile **mit derselben Kennung** wieder ein (409, falls diese Kennung inzwischen neu vergeben
  wurde) und stellt Tags/Verknüpfungen/Anhänge mit. Aufbewahrung **30 Tage**, danach automatischer
  Aufräumlauf (inklusive verwaister Anhang-Dateien). Bedienung: „Papierkorb (n)" im
  Werkzeuge-Menü der IT-Dokumentation, ein Dialog mit Liste (Typ, Name, gelöscht von/am) und
  „Wiederherstellen"-Knopf je Zeile; ohne Schreibrecht steht dort das Wort „nur lesbar" statt des
  Knopfes.
- **Sortierung** jetzt auch für Dokumente (Titel, Ordner, geändert am) und Assets (Name, Art,
  Ablauf) — eine Sortierleiste über der jeweiligen Liste, Klick wählt das Feld, zweiter Klick
  dreht die Richtung, dritter hebt sie auf.

### Migration `021_zugaenge_notizen_papierkorb.sql` + Datenschritt

Die Migration selbst legt nur Schema an (neue Spalten `kategorie`/`kundennummer`/
`provider_legacy_id` an `access_credentials`, die Tabelle `record_trash`, die reduzierte
Asset-Typen-Liste). **Sie kopiert keine Datenzeilen** — Passwörter sind über eine AAD an Tabelle,
Spalte und Kunden gebunden (`fieldAad()`), ein reines SQL-`INSERT … SELECT` des Chiffrats wäre
danach unentschlüsselbar. Das Kopieren übernimmt ein separater JS-Schritt
(`doku/data-migrations.js`), der beim Start direkt nach den SQL-Migrationen läuft, in derselben
`schema_migrations`-Tabelle Buch führt und wie diese nur einmal wirkt:

- **Provider → Zugänge**: pro Zeile wird das Passwort mit der alten AAD entschlüsselt und mit der
  neuen (Tabelle `access_credentials`) neu verschlüsselt; Anbieter/Benutzername/Link/Sonstiges
  werden auf Anwendung/Benutzer/Portal/Bemerkung abgebildet, Kategorie fest „Provider". Lässt sich
  ein Passwort ausnahmsweise nicht entschlüsseln, entsteht die Zeile trotzdem — mit leerem
  Passwort und einem Hinweis in der Bemerkung — statt den ganzen Lauf abzubrechen.
- **Notizen → Dokumente**: je Notiz ein Dokument im Ordner „Notizen", Schritte als
  Markdown-Aufgabenliste, Slug-Kollisionen werden automatisch durchnummeriert.
- Ein Änderungsverlauf-Eintrag je Kunde und Migrationsschritt, nie mit einem Feldwert.

In `schema_migrations` stehen seitdem neben den `.sql`-Dateinamen auch die beiden Buchungszeilen
der JS-Datenschritte (`021_providers_data.js`, `021_notes_data.js`); zu ihnen gehört keine Datei
unter `doku/migrations/`, ihre Prüfsumme ist die des Schritt-Quelltexts. Die
Unveränderlichkeitsprüfung in `scripts/ci.sh` überspringt `.js`-Versionen deshalb.

Die alten Tabellen werden **nicht gelöscht**, sondern umbenannt: `providers` →
`providers_legacy`, `notes`/`note_steps` → `notes_legacy`/`note_steps_legacy`. Sie bleiben als
Beleg stehen (Löschung frühestens 30 Tage nach dem Rollout, eigene spätere Migration) und werden
von keiner laufenden Abfrage, keinem Verschlüsselungs-Selbsttest und keiner Kunden-Umschlüsselung
mehr angefasst. Die drei Asset-Arten **Drucker/MFP, Firewall, Telefonanlage** entfallen (nur wenn
kein Asset dieser Art existiert) — es bleiben **fünf** mitgelieferte Arten: Domain,
SSL-Zertifikat, Microsoft-365-Tenant, Backup-Job, Wartungsvertrag.

### Schränke (Paket A)

- **Gerätestammdaten sind nach dem Anlegen editierbar**: Typ, Höheneinheiten, Port-/SFP-Anzahl,
  PoE. Jede Prüfung (Höhe passt, Ports mit Verbindung werden nicht kommentarlos entfernt) ist ein
  eigener, ablehnender Schritt vor dem Speichern.
- **Port-Beschriftung**: ein Klick auf einen Port öffnet ein Popover mit Beschriftungsfeld
  (`PATCH /api/ports/:id`); die Beschriftung erscheint unter der Portnummer und in der
  Kabelliste als eigene Spalte je Seite.
- **Patchliste**: „Patchliste drucken" im Gerätemenü erzeugt ein Druckblatt mit Kopf
  (Kunde · Schrank · Gerät · Datum) und einer Tabelle aller Ports inkl. Gegenstelle.
- **Verbindungen über Schränke hinweg**: der Verbindungsdialog bietet „Gegenstelle in anderem
  Schrank" mit Kaskade Schrank → Gerät → freier Port; die Anzeige am Port nennt den echten
  Schrank- und Gerätenamen statt „anderer Schrank".
- **Auslastung**: jede Rack-Karte und der Schrank-Kopf zeigen „belegt x / y HE" mit Balken.
  **Kompakt-Modus** (Werkzeuge-Menü, `localStorage`) verkleinert die Höheneinheit von 76 auf
  44 px für einen schnellen Überblick über viele Geräte.
- **Rack ↔ Inventar**: ein Rack-Gerät kann mit einem Inventar-Gerät (`general_devices`)
  verknüpft werden; die Gerätebox zeigt dessen IP, MAC/OS/Standort im Tooltip und einen Link
  „Inventar öffnen" (`#/kunden/:id/geraete/<id>`).
- **Kabelliste**: „CSV herunterladen" (UTF-8 mit BOM, Semikolon, Formel-Schutz) und „Drucken" für
  `#/kunden/:id/verbindungen`.

### Werkzeuge (Paket C)

Drei neue, aus vorhandenen Daten abgeleitete Ansichten, plus eine Person-Sicht für Benutzer:

- **IP-Plan** (Abschnitt im Reiter Netzwerk, `GET /api/locations/:id/ip-plan`, reine Funktion
  `lib/ip-plan.js`): errechnet aus dem CIDR der Netzwerkübersicht und den IPs der Geräte eines
  Standorts Zusammenfassung (belegt/frei), freie Bereiche und eine Tabelle je IP mit Hinweisen als
  Wort **und** Zeichen (`!` doppelt vergeben, `↗` außerhalb des Netzes, `Gateway`/`DNS`/`DHCP`).
  Ohne erkennbares CIDR steht dort „nicht berechenbar" mit Begründung statt eines leeren
  Abschnitts.
- **Doku-Reifegrad** (`lib/completeness.js`, `GET /api/customers/:id/completeness`): zwölf
  gewichtete Prüfungen (Netzwerk-Grunddaten, Domäne/Domänen-Admin, Backup, mindestens ein
  Provider-Zugang, Geräte mit Standort/IP, Benutzer, Lizenzen mit Ablaufdatum, Dokumente/Schränke,
  Ansprechpartner, keine überfälligen Fristen) ergeben einen Prozentwert 0–100. Kachel
  „Doku-Reifegrad NN %" auf dem Kunden-Dashboard mit aufklappbarer Liste (✓/✗ + Hinweis + Link zum
  jeweiligen Reiter), Badge in der Kundenliste — beides mit Wort, nie nur mit Farbe.
- **Notfallblatt** (`GET /api/customers/:id/notfallblatt?passwoerter=0|1`): eine eigenständige,
  serverseitig gerenderte HTML-Seite mit eigenem Druck-CSS, ohne `app.js` und ohne Skript
  (`script-src 'self'`, kein Inline-Skript nötig). Enthält Standorte mit Netzwerk-Kerndaten,
  Domäne/Domänen-Admin, Backup, Telefonanlage/Mailsystem, Provider-Zugänge, Schränke, ablaufende
  Verträge/Domains/Zertifikate und angepinnte Dokumente. Passwörter stehen standardmäßig als
  `••••••` mit Fußnote; `passwoerter=1` verlangt das Secret-Recht (sonst **403**, kein stilles
  Maskieren) und wird auditiert (`action: 'exported'`, nie mit dem Wert selbst). Die Antwort trägt
  `Cache-Control: no-store` (auch bei Fehlern) und teilt sich mit dem Gesamt-Export
  (`export-all`) ein gemeinsames Mengenlimit von drei Abrufen je Minute und Nutzer. Erreichbar über
  „Notfallblatt" bzw. „Notfallblatt mit Passwörtern" im Werkzeuge-Menü des Kunden-Dashboards und
  der IT-Dokumentation, öffnet in einem neuen Tab.
- **Off-/Onboarding-Checkliste**: im Zeilenmenü eines Benutzers erzeugt
  „Offboarding-Checkliste"/„Onboarding-Checkliste" (`POST /api/it-users/:id/checklist`) ein
  Dokument im Ordner **„Onboarding und Offboarding"** mit Aufgabenlisten je Abschnitt (Geräte,
  Zugänge, Lizenzen, Sonstiges — aus der verknüpften Inventarzeile und den Verknüpfungen des
  Benutzers) sowie einem Standardblock (AD-Konto, Mail-Weiterleitung, MFA, Gruppen, Hardware, …).
  Passwörter stehen **nie** in diesem Dokument. Der Benutzer-Dialog hat dafür einen Abschnitt
  „Verknüpfungen" (Geräte, Zugänge, Lizenzen, Assets, Dokumente) bekommen.

## Kundendokumente (seit 21.09.2026)

### Wofür — und wofür nicht

Eine **Notiz** war ein Merkzettel mit Haken dran, ein **Dokument** ist der Fließtext, den man einem
Kunden oder einem neuen Kollegen in die Hand gibt: Netzwerkübersicht, Backup-Konzept,
Wartungsvertrag, Notfall-Kontakte. Dokumente haben Ordner, Schlagworte, Verknüpfungen und eine
Versionshistorie — Notizen hatten das nicht, und genau das machte sie seit 21.09.2026 überflüssig:
**seit 22.09.2026 gibt es den eigenständigen Datensatztyp „Notiz" nicht mehr.** Jede frühere Notiz
ist als Dokument im Ordner „Notizen" migriert (Freitext plus Schritte als Markdown-Aufgabenliste,
siehe „IT-Dokumentation Runde 3" oben); die alten `notes`/`note_steps`-Tabellen bleiben zu
Belegzwecken als `notes_legacy`/`note_steps_legacy` bestehen, sind aber über keine Route mehr
erreichbar.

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

Die IT-Dokumentation hat **feste** Datensatz-Typen mit festen Spalten: Geräte, Benutzer, Zugänge,
Lizenzen. Ein Drucker mit Tonertyp, ein Microsoft-365-Tenant mit Lizenzmodell, ein
Wartungsvertrag mit Kündigungsfrist passt in keinen davon — und jede dieser Arten hätte bisher eine
eigene Migration samt Reiter und Formular gebraucht.

Ein **Asset** ist ein Datensatz, dessen Felder ein Administrator selbst festlegt. Der Typ (die
„Art") gilt für alle Kunden, die Datensätze gehören je einem Kunden. Vorbild: Flexible Assets in IT
Glue, Asset Layouts in Hudu.

> **In ein Asset gehört kein Passwort** — dieselbe Regel und derselbe Grund wie bei den Dokumenten:
> die Werte liegen im Klartext und sind volltextindiziert. Auch hier gilt umgekehrt:
> **`doku-no-secrets` darf Assets vollständig lesen.**

### Mitgeliefert

Migration `015` legte ursprünglich acht Arten an; seit Migration `021` (22.09.2026) sind
**Drucker/MFP, Firewall und Telefonanlage** entfernt (nur dort, wo kein Asset dieser Art
existierte — `seed-demo.js` legt sie seither auch nicht mehr an). Es bleiben **fünf** mitgelieferte
Arten: **Domain, SSL-Zertifikat, Microsoft-365-Tenant, Backup-Job, Wartungsvertrag**. Jede bringt
mindestens ein Ablauffeld mit.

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
**Lizenz-Dialog**, in der Seitenspalte der **Dokumentseite**, auf der **Asset-Seite** und (seit
22.09.2026) im **Benutzer-Dialog** — dort trägt er zusätzlich die Off-/Onboarding-Checkliste, die
genau diese Kanten ausliest (siehe „IT-Dokumentation Runde 3" oben).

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

**Erneuerungs-Erinnerung für Zugangsdaten**: der Reiter „Zugänge" (bis 21.09.2026 „Zugangsdaten")
trägt jetzt ein Feld „Erneuerung alle n Tage". Wird beim Speichern ein neues Passwort mitgeschickt, setzt `doku/server.js`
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
| `GET /api/ablauf?days=&customerId=&art=` | Ablauftermine aus Assets, Lizenzen und fälligen Zugangsdaten-Erneuerungen (`art=asset\|license\|credential`), je Zeile mit `reminder` (nächste Vorlaufstufe bzw. abgeschaltet) |
| `GET /api/related?type=&id=` | Verknüpfungen beider Richtungen, inklusive `document_links` |
| `POST /api/relations` · `DELETE /api/relations/:id` | Verknüpfung anlegen/entfernen |
| `GET /api/fristen/einstellungen` | Fristart-Vorgaben: `license`, `credential`, je Asset-Typ mit Ablauffeld (nur `admins`) |
| `PUT /api/fristen/einstellungen/:fristart` · `DELETE/:fristart` | Vorlaufstufen setzen (`{stages, enabled}`) bzw. auf Standard zurücksetzen (nur `admins`) |
| `PUT /api/fristen/override` | Überschreibung/Abschaltung einer einzelnen Frist (`{kind, recordId, fieldKey, stages}`) |

Im Änderungsverlauf stehen diese Aktionen als Entität `asset`, `asset_type` bzw. `relation`.

## Fristen-Erinnerungen und Wochen-Digest (`lib/deadline-digest.js`, `lib/deadline-reminder.js`)

Zwei unabhängige Takte über dieselben drei Ablauf-Quellen (Assets, Lizenzen, Zugangsdaten), beide
über `notify` (`lib/stack-mail.js`) an die Gruppe `tool-doku`:

- **Wochen-Digest** (`doku.deadlines_weekly`, `lib/deadline-digest.js`): montags 06:00–07:59 Berlin
  eine Sammelmail mit allen Fristen der nächsten 30 Tage je Kunde, mit Link auf `#/ablauf`. Unverändert
  seit 21.09.2026.
- **Fristen-Erinnerungen mit Vorlauf** (`doku.deadline_reminder`, `lib/deadline-reminder.js`, seit
  24.09.2026): meldet gezielt, wenn eine EINZELNE Frist eine ihrer konfigurierten Vorlaufstufen
  erreicht (Standard 60/30/7 Tage vorher) — nicht nur eine Wochenübersicht. Täglich ab 06:00 Berlin
  (kein enges Fenster wie beim Digest: eine verpasste Stufe wäre der schlechtere Fehler). Ein Lauf,
  der etwas findet, verschickt eine Sammelmail mit allen in diesem Lauf neu erreichten Stufen.

**Fristart.** Der Schlüssel, unter dem Admins Vorlaufstufen einstellen: `license` (alle Lizenzen),
`credential` (alle Zugangsdaten-Erneuerungen) oder `asset:<asset_type_id>` (je Asset-TYP eigene
Stufen — ein SSL-Zertifikat braucht eine andere Reaktionszeit als ein Wartungsvertrag). Ein neu
angelegter Asset-Typ ohne eigene Zeile läuft automatisch mit den Standardstufen 60/30/7.

**Protokoll und Idempotenz.** `doku_reminder_log` hält `(kind, record_id, field_key, stage_days,
due_date)` einmalig fest — genau eine Erinnerung je erreichter Stufe. Ändert sich das Ablaufdatum
einer Frist (verlängert, vorgezogen), ist `due_date` eine andere und der Lauf beginnt für diese
Frist neu, sobald die Stufe wieder erreicht wird; alte Zeilen bleiben als Verlauf stehen. Ein
Advisory-Lock (Muster wie `lib/alert-notifier.js`) schützt gegen Mehrfachstart.

**Ausschluss.** Kunden im Papierkorb (wie beim Digest) UND inaktive Kunden (`customers.active =
false`, z. B. im Kundenstamm zusammengeführt/gelöscht) bekommen keine Erinnerungen — anders als der
Digest und die Ablauf-Ansicht selbst, die inaktive Kunden weiterhin zeigen (`activeOnly`-Parameter
an `expiringAssets`/`expiringLicenseRows`/`expiringCredentialRows`, nur vom Erinnerungs-Takt gesetzt).

**Einstellen.** Fristart-Vorgaben (Admins): `#/verwaltung/fristen-erinnerungen` bzw.
`GET/PUT/DELETE /api/fristen/einstellungen/:fristart`. Überschreibung/Abschaltung einer einzelnen
Frist (jeder mit Schreibrecht): Knopf „✎" neben der Erinnerungs-Spalte in `#/ablauf`, bzw.
`PUT /api/fristen/override` (`{kind, recordId, fieldKey, stages}` — `stages: null` = Fristart-
Vorgabe wieder verwenden, `[]` = für diese eine Frist nie erinnern). Die Ablauf-Ansicht zeigt je
Zeile die nächste anstehende Stufe oder „Erinnerung aus".

Migration: `031_deadline_reminders.sql` (`doku_reminder_settings`, `doku_reminder_overrides`,
`doku_reminder_log` — rein additiv, keine verschlüsselten Felder).

## Geräteakte und Geräteliste (Paket T/T2, seit 24.09.2026)

Für ein Gerät das, was die Kundenakte für einen Kunden ist: eine Seite, auf der alles zu diesem
Gerät zusammenläuft — aus doku selbst und aus tickets/status/know — mit Sprüngen in die jeweilige
App. `doku/public/device-file-ui.js` (Oberfläche), `doku/device-file-routes.js` und
`doku/rack-routes.js` (Routen). Eigene Dateien statt eines Blocks in `server.js`: beide sind ohne
laufenden Pool/`app.listen()` mit `node --test` ladbar, `server.js` ist das nicht.

**Geräteschlüssel.** `g<id>` für `general_devices`, `r<id>` für ein Schrankgerät (`devices`) — die
nackte `id` ist über beide Tabellen NICHT eindeutig (Schrankgerät 50 und Gerät 50 können beide
existieren), deshalb überall der Schlüssel statt der Zahl. Adresse in doku:
`#/kunden/<id>/geraete/<id>` (Doku-Gerät) bzw. `#/kunden/<id>/geraete/r<id>` (Schrankgerät ohne Datensatz), alte `#/kunden/<id>/geraet/<key>` leiten um; Deep-Link von außen: `https://doku.<domain>/?customer=<centralId>&device=<key>#/geraet`
(`doku/public/deep-link.js`, `normalizeDeviceKey` bildet eine alte nackte Zahl auf `g<Zahl>` ab,
ohne `device` landet die Route auf Kunde › Geräte).

**Ein Gerät, eine Akte.** Ein Schrankgerät lässt sich mit einem Eintrag aus der Geräteliste
verknüpfen (`general_devices.linked_device_id`, additiv seit Migration 001, TEXT-Spalte ohne
Fremdschlüssel). Zwei Wege dahin: der bestehende Rack-Bearbeiten-Dialog (`rn-inventory`-Auswahl,
`PATCH /api/devices/:id/inventory`) und die Karte „Verknüpfen“ der Rack-Akte selbst
(Namensvorschläge zuerst, dann die volle Liste). Ist ein Schrankgerät verknüpft, leitet seine
`r<id>`-Adresse auf die `g<id>`-Akte um; die g-Akte zeigt „Im Schrank: … HE …“ mit Link und
„Verknüpfung lösen“ (`stackDialog.confirm`, ruft denselben `…/inventory`-Endpunkt mit
`general_device_id: null`).

**Karten der Akte** (einklappbar, `fold.js`): Kopf (Typ/Standort/IP/Status-Zeichen, „Ticket
anlegen“, Mehr-Menü mit Etikett drucken/In lookup prüfen/In status überwachen/Bearbeiten/Löschen),
Stammdaten (inkl. „Garantie bis“, general_devices.warranty_until, Migration 032, TEXT wie
`ablaufdatum` — reitet auf dem generischen `registerRecordType()`-String-Pfad mit), Verknüpfung,
Zugänge (general_devices' eigene Benutzername/Passwort-Felder, dieselbe maskierte
Auge/Kopieren-Komponente wie überall — `sensitiveWrapHtml`/`wireSensitiveDisplays`, `app.js`; KEIN
Bezug zu `access_credentials`, das hat kein Gerätefeld), RMM (nur mit Agent), Tickets, Runbooks
(Ausbau-Runde 2026-09-24 "Rückverweise" — Durchläufe aus `runbooks`, die dieses Gerät tragen),
Notfallplan (dieselbe Runde — nur sichtbar, wenn das Gerät in `emergency` als System geführt wird:
„Im Notfallplan: Kritikalität … (Wiederanlauf-Reihenfolge N)" mit Link ins Notfallhandbuch),
Überwachung, Wissen (`know_url` des Schrankgeräts + bis zu 5 know-Treffer zur Modell-/
Gerätebezeichnung), Dokumente & Anhänge, Verlauf. Eine Karte, deren Quelle nicht erreichbar ist,
zeigt „nicht verfügbar“ statt die Seite zu blockieren (3 s Zeitlimit je Fremd-App); die
Notfallplan-Karte bleibt bei „kein System"/Ausfall ganz versteckt statt eine leere Karte zu zeigen.

**Zentrale Geräteliste.** `#/kunden/<id>/geraete-alle` (je Kunde) und `#/geraete-alle`
(kundenübergreifend, Mehr-Menü „Alle Geräte“ der Startseite — Papierkorb immer raus, inaktive
Kunden nur mit Schalter). Kundenübergreifend seit 26.09.2026 serverseitig:
`GET /api/device-file-list-all?page=&pageSize=&q=&type=&location=&customer=&agent=any|none|online&alerts=1&reboot=1&state=&sort=&activeOnly=1`
→ `{ items, total, page, pageSize, types, locations }` (EIN `UNION ALL` über `general_devices`
und unverknüpfte Schrankgeräte, 100 je Seite, höchstens 500; vorher fester Deckel 500 mit
Filtern nur auf den geladenen Zeilen). Die Filter stehen im Hash (`#/rmm?ansicht=geraete&zustand=&agent=mit|ohne|online&
alarme=1&neustart=1&typ=&standort=&kunde=&q=&sortierung=&seite=`; alte Adressen mit `probleme=1`
oder `agent=offline` landen im Zustandsfilter „Mit Befund“ bzw. „Offline“); die KPI-Kacheln der
RMM-Übersicht verlinken dorthin, „Nicht zugeordnet“ auf die Agentenseite des (ersten) Kunden mit
Agenten ohne Gerät, die Kundentabelle der Übersicht verlinkt Offline/Alerts gefiltert und hat eine
Spalte „Ohne Gerät“. Der Zustandsfilter (Mit Befund, Offline, Kritisch, Warnung, In Ordnung)
kommt aus dem Lagebild (`lib/rmm-fleet.js`) und ersetzt die früheren Filter „Nur mit Problemen“
und „Agent offline“; der Überwachungszustand aus status zählt dort nicht (liegt in einer anderen App).
Spalten: Name, [Kunde], Typ, Standort, IP, Online, Patches offen,
Überwachung, Tickets offen, Garantie bis; Standort/Garantie fallen unter 640 px weg
(`.data-table.is-cards .col-desk`, wie tickets' Spaltenwahl). Überwachungszustand und offene
Tickets kommen NICHT aus der Listen-Abfrage selbst, sondern aus je einem Sammelaufruf NACH dem
ersten Rendern (`device-file-monitors`/`device-file-monitors-all`, `device-file-tickets-batch`) —
ein Aufruf je App für die ganze Seite, nicht je Zeile. Die Tickets-Spalte bleibt in der
kundenübergreifenden Liste leer: tickets' interner Endpunkt nimmt bisher genau eine `central_id`
je Aufruf (offener Punkt, siehe unten). Ein Hinweisbanner oben in der Kundenliste („N
Schrankgeräte könnten zu Geräten der Liste gehören — prüfen“) erscheint, wenn unverknüpfte
Schrankgeräte nach Namen zu Geräten der Liste passen (dieselbe Ähnlichkeitsfunktion wie das
Verknüpfen-Formular).

**Interne Endpunkte** (`X-Internal-Auth: CUSTOMERS_INTERNAL_SECRET`, wie die übrigen
`/api/internal/*`-Routen im Stack):

*In doku hinein:* `GET /api/internal/devices/:key/brief?user=&customer=` (Absender nur tickets, Dienst-Token; Übergang
`CUSTOMERS_INTERNAL_SECRET`) liefert die Gerätekarte der Ticketakte — Gerät, Typ, Kunde, Standort, Agent mit Wort und
letztem Kontakt, System, letzte IP, offene Alarme, die letzten fünf Aktivitäten (Befehle, Updates, Fernsitzungen),
ausstehender Neustart, Zugangsdaten nur als Zahl und die Knöpfe-Rechte (`can.remote|reboot|script`). Der Nutzer des Tickets
kommt als `?user=`, seine Gruppen als `X-Console-Groups`; ohne Aufrufer oder tool-doku antwortet die Route `{}`, RMM-Angaben
nur mit `rmm.view`, die Zahl der Zugangsdaten nur mit `doku.secrets`. Code `lib/device-brief.js`, Test `device-brief.test.js`.
Die Oberfläche liest die Übergabe aus der Ticketakte (`?customer&device&from=tickets:T-<Nr>&ticket&action=remote|reboot|script`)
in `public/ticket-handoff.js`: nur diese drei Namen, Ziel Fernsteuerung / Details › Benutzer und Anmeldungen / Skripte,
Hinweis und Fokus, nie ein Klick.

*Aus doku heraus:*

| Endpunkt | App | Zweck |
|---|---|---|
| `GET /api/internal/monitors/by-target?targets=` | status | Monitore zu bis zu 200 Zielen (IP/Hostname) |
| `POST /api/internal/monitors/from-device` | status | legt einen Ping-Monitor auf ein Gerät an |
| `GET /api/internal/devices/tickets?customer=&device=` | tickets | offene/letzte 10 erledigte Tickets EINES Geräts |
| `GET /api/internal/devices/tickets-by-device?customer=&devices=` | tickets | offene Tickets zu bis zu 200 Geräteschlüsseln (Geräteliste) |
| `POST /api/internal/tickets/:id/rmm-note` | tickets | Rückkanal: nach einer Handlung aus einer Ticket-Übergabe (Neustart anfragen, Skript, Fernzugriff) eine interne Notiz ins Ticket (`lib/ticket-note.js`; Kopf `X-Via-Ticket`, nur nach 2xx, Best effort) |
| `GET /api/internal/search?q=` | know | bis zu 5 Wissenstreffer (bestehender Endpunkt, wie in tickets' `lib/know-search.js`) |
| `GET /api/internal/customers/:centralId/summary` | doku | Kachel „Geräte“ für customers (`central-customers.js` `buildSummary`): frei „N“ bzw. „N, davon M mit abgelaufener Garantie“, mit rmm.view „N, davon M mit Problemen“ (zählt offene RMM-Alarme mit) – die volle Fassung als `withPerm` am Eintrag, der Kundenstamm wählt sie je Aufrufer (Welle J) |
| `GET /api/internal/devices/runs?customer=&device=` | runbooks | Durchläufe eines Geräts (Karte „Runbooks“, Ausbau-Runde 2026-09-24 "Rückverweise") |
| `GET /api/internal/customers/:centralId/systems/by-source?key=` | emergency | System im Notfallplan mit diesem `source_key` (Karte „Notfallplan“, dieselbe Runde) |

**Grenzen/offene Punkte:** tickets' Sammelendpunkt braucht eine `central_id` je Aufruf — die
kundenübergreifende Liste kann die Tickets-Spalte deshalb nicht befüllen, ohne einen Aufruf je
Kunde zu machen (bewusst unterlassen). status' Monitor-Detail zeigt noch kein „Gerät: <Name>“ (ein
`GET /api/internal/devices/by-ip?ips=` in doku wäre billig genug, ist aber noch nicht gebaut). Die
Kundenakte-Kachel „mit Problemen“ ist ein günstiger Näherungswert ohne Fan-out zu status/tickets
(offene Alarme, abgelaufene Garantie) — die echte Zahl (inkl. Überwachung/Tickets) steht nur in der
Geräteliste selbst. Die offenen Alarme sind eine RMM-Angabe: wer rmm.view nicht hat, sieht die Kachel
„Geräte“ ohne diese Zählung (nur „N“ oder „N, davon M mit abgelaufener Garantie“, die die Dokumentation
selbst kennt); `value`/`severity` des Eintrags sind die freie Fassung, `withPerm: { perm, value, severity }`
die volle für rmm.view (`rmmVariant`), der Kundenstamm ersetzt je Aufrufer (`customers/lib/cockpit.js`
`withoutGatedItems`) und liefert `withPerm` nie aus.

## Netzwerkplan (Paket R, seit 24.09.2026)

Automatisch aus den vorhandenen Daten erzeugte Grafik je Kunde (und je Standort filterbar):
Internet → Firewall/Router → Switch → Endgerät, abgeleitet aus den Kabelwegen (`connections`
zwischen `ports`), gruppiert nach Standort/Schrank. `network-plan.js` (reine, mit `node --test`
geprüfte Funktionen: Graph bauen, geschichtet layouten, als SVG-Dokument oder mit pdfkit-Befehlen
zeichnen — kein DOM/Pool/pdfkit-Import, siehe Dateikopf für die Begründung gegen eine zusätzliche
Layout-/SVG-Bibliothek), `network-plan-routes.js` (HTTP-Schicht, eigenes Modul aus demselben Grund
wie rack-routes.js: ohne laufenden Pool mit `node --test` ladbar), `public/network-plan-ui.js`
(Oberfläche: `#/kunden/<id>/netzwerkplan`).

**Graph.** Ein Schrankgerät (`devices`) und ein damit verknüpftes Listengerät
(`general_devices.linked_device_id`) werden EIN Knoten (Schlüssel `g<id>`, dieselbe Regel wie die
Geräteakte: „ein Gerät, eine Akte"). Die Hierarchie-Ebene kommt allein aus dem Gerätetyp
(`classifyDevice`: `firewall`/`router` → 1, `switch`/`patchpanel` → 2, alles andere → 3) — nie aus
einer Graph-Traversierung, deshalb robust gegen Ringe/Zyklen in den Verbindungen (es gibt gar
keinen rekursiven Abstieg, der darin hängen bleiben könnte). Der Internet-Knoten je Standort ist
virtuell (kein Datensatz, keine echte Portverbindung) und erscheint nur, wenn der Standort ein
verkabeltes Firewall/Router-Gerät oder eine eigene Netzwerk-Übersicht hat. Ein Gerät ganz ohne
Kabelverbindung — jedes general_devices ohne Verknüpfung eingeschlossen, das Datenmodell erlaubt
dafür gar keine echte `connections`-Zeile — landet je Standort in einer eigenen, gestrichelt
umrandeten Gruppe „Nicht verkabelt dokumentiert" statt in der Hierarchie.

**Layout.** Geschichtet nach Ebene (`layoutTopology`): Ebene 3 zuerst, nach Schrank gruppiert und
der Reihe nach aufgereiht, jede darüberliegende Ebene rückt an den x-Schwerpunkt ihrer schon
platzierten Nachbarn — ein einfacher Schwerpunkt-Durchlauf ohne Kreuzungsminimierung, für eine
Kundentopologie dieser Größe ausreichend (Auftrag: „geschichtetes Layout nach Hierarchie-Ebene
reicht"). Mehrfachverbindungen zwischen denselben zwei Geräten bleiben als eigene, seitlich
versetzte Kanten erhalten statt sich zu überlagern.

**Oberfläche.** Selbst gerendertes SVG (kein CDN, CSP bleibt `script-src 'self'`), Zoom/Pan über
das `viewBox`-Attribut der `<svg>` selbst (Mausrad, Ziehen, Pfeiltasten, „Einpassen"-Knopf) — kein
CSS-Transform auf einer inneren Ebene, damit Strichstärken bei jeder Zoomstufe gleich bleiben.
Symbole aus einem kleinen, immer nur aus `rect`/`circle`/`line` bestehenden Raster (`ICON_SHAPES`),
dieselbe Datenform interpretiert von der Oberfläche (echte SVG-Elemente), vom SVG-Export
(`renderSvgDocument`, String) und vom PDF-Export (`drawTopologyPdf`, pdfkit-Primitive) — die
Oberfläche hält davon eine bewusste, kleine Kopie (dieselbe Begründung wie device-file-ui.js'
`agentOnlineState`: eine Serverdatei lässt sich nicht per `<script>` einbinden). Status nie nur über
Farbe: Zeichen + Wort (✓ Online / – Zuletzt gemeldet, kein Agent / ✕ Offline) direkt am Knoten, wie
überall sonst in doku. Klick auf einen Geräteknoten → Geräteakte; Kanten zeigen Portbezeichnung/
VLAN/Kabeltyp/Notiz als Titel-Tooltip und als eingeblendeten Text bei Hover/Fokus.

**Export.** `GET /api/customers/:id/network-plan/export.svg` (Standalone-SVG-Datei, feste Farben
statt Tokens — eine heruntergeladene Datei hat kein Stylesheet der Seite) und `…/export.pdf?size=
A4|A3` (dieselbe Layout-Geometrie mit pdfkit-Zeichenbefehlen statt SVG — bewusst KEINE zusätzliche
Bibliothek wie `svg-to-pdfkit`: die App zeichnet PDF-Inhalte an anderer Stelle längst von Hand,
siehe `buildRackPdfBuffer` in `server.js`, und die Geometrie ist klein genug, dass sich das ohne
Parser lohnt), Logos über `pdfHeaderBand`/`pdfBrandingFor` wie jeder andere doku-Export. Beide
Routen: reines Lesen, keine eigene Rechteprüfung (wie jedes andere Kundenlesen), ein Kunde im
Papierkorb liefert 404 (`deleted_at IS NULL`, dieselbe Regel wie `export-all`).

**Einstiege.** Mehr-Menü der IT-Dokumentation („Netzwerkplan"), Knopf auf der Geräteliste
(`#/kunden/<id>/geraete-alle`, nur dort — die kundenübergreifende Liste hat keinen Sinn für eine
Grafik, die nach Standort/Schrank EINES Kunden gruppiert), und aus der Geräteakte „Im Netzwerkplan
zeigen“ (`?geraet=<key>`, hebt den Knoten hervor und ignoriert dafür einen aktiven Standort-Filter
— das Gerät soll unabhängig vom gerade gewählten Standort auffindbar sein).

**Grenzen/offene Punkte:** keine Kreuzungsminimierung (siehe oben, laut Auftrag nicht nötig); ein
Gerät, dessen einzige Verbindung zu einem durch den Standort-Filter ausgeblendeten Gerät führt,
erscheint in der gefilterten Ansicht als „nicht verkabelt dokumentiert“ (korrekt für das, was an
diesem Standort dokumentiert ist, aber ohne Standort-Filter wäre dieselbe Verbindung sichtbar).

## Tiefen-Runde A1: Papierkorb, Zusammenführung, Datumsprüfung, Rechte (seit 26.09.2026)

Grundlage: Tiefen-Audit `A1-doku-itdoku.md` (Stand `c17e562`), Befunde 1, 3–8, 16–18.

**Papierkorb für Standort, WLAN, Schrank, Rack-Gerät und Verbindung** (`trash.js`). Diese fünf
Löschwege waren endgültig. Jetzt legen sie Zeile und Kinder in `record_trash` (Payload-Feld
`children`), Wiederherstellen über denselben Dialog wie die übrigen Datensätze:

| Typ | Kinder im Payload | Wiederherstellen |
|---|---|---|
| Standort | `networkOverview` (mit Domänen-Admin-Passwort), `wlans`, `rmmPolicies` (Geltung Standort), `backrefs` (ids von Schränken, Geräten, Agenten … mit `ON DELETE SET NULL`) | alles zurück; ein Bezug bekommt den Standort nur zurück, wenn er noch `NULL` ist |
| WLAN | – | 409, solange der Standort fehlt |
| Schrank | `devices` (je Gerät Zeile, Ports, Anhang-Zeilen, Kanten, Dokument-Links), `connections` (auch in andere Schränke) | Verbindung zu einem inzwischen belegten oder fehlenden Port wird übersprungen und genannt (`skipped` in der Antwort, Hinweis im Verlauf) |
| Rack-Gerät | `ports`, `connections` | 409, wenn der Schrank fehlt oder der Platz belegt ist |
| Verbindung | – | 409, wenn ein Port fehlt oder belegt ist |

Chiffrate bleiben unverändert (AAD = Kunde). Bei einer Kundenübernahme schlüsselt
`rekeyTrashForTakeover` auch die Kind-Payloads um (`trash.encryptedSlots`). Anhang-Dateien bleiben
bis zum Ablauf liegen; `purgeTrash` und das endgültige Kundenlöschen räumen auch die Dateien der
Rack-Geräte eines Schranks (`trash.payloadAttachmentFiles`). Dokument-Links wandern jetzt bei allen
Papierkorb-Typen mit. `GET /api/locations/:id/delete-preview` liefert die Zahlen für die
Rückfrage beim Standort.

**Gerätezusammenführung** (`device-merge.js`, `POST /api/customers/:id/general-devices/merge`):
eine Transaktion; Verknüpfungen, Dokument-Links, Anhänge, Tags, Geräte-Beziehungen, verknüpfte
Benutzer, RMM-Agent, Geräte-Richtlinie, SNMP-Ziel, Alarme, Check-Zustände, Messwerte und
Sync-Vorschläge/-Regeln wandern auf den Behalter. Zwei beteiligte Geräte mit je eigenem aktiven
Agenten, eigener Geräte-Richtlinie oder eigenem SNMP-Ziel ergeben 409 vor dem ersten Schreibschritt.
Die entfernten Zeilen liegen im Papierkorb. Migration `034_device_key_aliases.sql` leitet `g<alt>`
auf `g<neu>` weiter: `GET /api/customers/:id/device-file/:key/resolve`, und die Karten Tickets,
Runbooks und Notfallplan der Akte fragen die alten Schlüssel mit ab. Ein wiederhergestelltes Gerät
gewinnt gegen die Weiterleitung. `pickKeeper` bevorzugt die Zeile mit RMM-Agent. Die Ansicht
Doppel-Einträge zeigt je Gerät, was mitwandert (`carries`), und sperrt Gruppen mit Konflikt
(`conflicts`).

**Datumsfelder** (`lib/field-validate.js`): `licenses.ablaufdatum` und
`general_devices.warranty_until` sind `dateFields` in `registerRecordType`. Angenommen werden ISO
und `TT.MM.JJJJ`, gespeichert wird ISO, ein unmögliches Datum ist ein 400 (auch im Excel-Import,
dort vor dem ersten INSERT mit Zeilennummer). Alle Fristen-Abfragen casten über `safeDateSql()`
(CASE + `pg_input_is_valid`, Postgres ≥ 16), ein Altwert wie `2026-02-30` legt nichts mehr lahm.
Datenschritt `034_dates_data.js` stellt echte `TT.MM.JJJJ`-Werte auf ISO um (Verlaufseintrag je
Kunde), `034_orphan_links_data.js` entfernt verwaiste Kanten, Dokument-Links und Tag-Zuweisungen
(Verweise auf Papierkorb-Einträge bleiben).

**Netzwerkübersicht**: `PUT /api/locations/:id/network-overview` ist ein Teil-Update. Ein nicht
mitgeschicktes Feld bleibt stehen, auch das Domänen-Admin-Passwort.

**Rechte** (`lib/permission-gates.js`): `doku.delete` gilt für alle Löschwege, jetzt auch
Verbindungen, Verknüpfungen, Dokument-Links, Geräte-Beziehungen, Tags, Sync-Regeln,
Gerätevorlagen und die Zusammenführung (auch im kombinierten Import). `doku.export` gilt für
Gesamt-ZIP, Notfallblatt (beide Fassungen), Netzwerkplan SVG/PDF, Asset-CSV und Dokument-Export
PDF/MD; die Menüeinträge erscheinen nur mit dem Recht. `lib/permission-gates.test.js` hält die
Listen vollständig (jede `app.delete`- und Export-Route).

## Microsoft 365 / Entra-Import (seit 26.09.2026, Tiefe-Runde Paket M365)

Benutzer, Lizenzen, MFA-Stand und Admin-Rollen je Kunde aus dessen Microsoft-365-Tenant.
Einrichtung (App-Registrierung, Zustimmung je Kunde): [../betrieb/m365.md](../betrieb/m365.md).

- **Quelle**: settings liefert über `GET /api/internal/m365/tenants` und
  `…/tenants/<id>/snapshot` einen normalisierten Schnappschuss (Auth `M365_SYNC_SECRET`, nur
  settings und doku). doku kennt keine Microsoft-Zugangsdaten.
- **Ablage** (Migration `037_m365.sql`): `m365_tenants` (Kunde über `customers.central_id`,
  `connected`, `mfa_source`, letzter Lauf/Fehler), `m365_users` (UPN, aktiv, Typ, MFA
  `registered|not_registered|unknown`, Methoden, Rollen, letzte Anmeldung, `it_user_id`,
  `removed_in_tenant_at`), `m365_subscriptions` (SKU, gekauft/zugewiesen, Verlängerung,
  `license_id`), `m365_user_licenses`, `m365_sync_runs`, `m365_suggestions`. Die
  CHECK-Bedingungen der Fristen-Erinnerungen kennen die Art `m365`.
- **Nie still überschreiben**: der Abgleich (`lib/m365-sync.js`) schreibt nur in die
  `m365_*`-Tabellen. `lib/m365-match.js` rechnet Vorschläge: `benutzer_neu` (aktiv +
  lizenziert, nicht dokumentiert), `benutzer_verknuepfen` (gleiche Adresse),
  `benutzer_offboarding` (verknüpft und im Tenant deaktiviert/gelöscht, schreibt nichts),
  `lizenz_neu`, `lizenz_aenderung` (gekaufte Menge/Verlängerung, gleichnamige Lizenz
  verknüpfen). Ignoriert bleibt ignoriert bis sich der Fingerabdruck ändert; nicht mehr
  zutreffende offene Vorschläge werden `superseded`. Übernehmen legt über `insertRecordRow`
  an (Verlauf, Verschlüsselung wie in der Oberfläche) und prüft vorher, ob die Lage noch stimmt
  (sonst 409).
- **Wann**: täglich ab 03:00 Berlin (Takt 15 min, Advisory-Lock 7757, Merker in
  `m365_sync_runs`) und `POST /api/customers/:id/m365/sync`. Ein scheiternder Tenant hält die
  übrigen nicht auf; Fehler stehen am Tenant und im Lauf. Ein in settings getrennter Tenant wird
  `connected = false`, die Daten bleiben. Wechselt ein Tenant den Kunden, gehen seine Daten mit
  der alten Tenant-Zeile.
- **Oberfläche** (`public/m365-ui.js`, `dokuM365.mount`): Reiter Microsoft 365 mit einem Kopf (Tenant, letzter Abgleich,
  „Jetzt abgleichen“), darunter **Benutzer** (Status, MFA, Lizenzen, Rollen, letzte Anmeldung, Filter ohne MFA /
  deaktiviert aber lizenziert / Gäste / Admins / gelöscht, Vorschläge), **Lizenzen** (Abonnements, Vorschläge) und das
  Protokoll; Zeile „MFA“ in der Karte Dokumentation des Überblicks,
  Verlängerungen in `#/ablauf` (Art „nur Microsoft-365-Verlängerungen“) und in den
  Fristen-Erinnerungen (Fristart `m365`). Ohne verbundenen Tenant sagt der Reiter, was dort stünde; der Knopf „In den
  Einstellungen verbinden“ steht nur mit dem Recht `doku.m365`.
- **API**: `GET /api/customers/:id/m365` (ohne eigenes Recht), `POST
  /api/customers/:id/m365/sync`, `POST /api/m365/suggestions/:id/accept|ignore` (Recht
  `doku.m365`, im Gruppenmodell am Schreibrecht).
- **Tests**: `lib/m365-match.test.js` (rein), `m365-db.test.js` (Wegwerf-Datenbank, `TEST_DB=1`).

## Öffentliche Pfade und was sie preisgeben

- `/healthz`, `/readyz` — Betriebszustand, keine Daten.
- `/metrics` — Zählwerte für die Überwachung, keine Kundendaten.
- `/api/agent/v1/*` — die Agent-API mit eigener Authentifizierung (Bearer-Credential), siehe
  [docs/agent-api.md](../agent-api.md).

Alles Übrige liegt hinter der Authentik-Anmeldung (`tool-doku`, Superuser-Bypass) und zusätzlich
hinter der Internal-Auth-Prüfung (`X-Internal-Auth`).

## Fernsteuerung (MeshCentral unter `remote.<domain>`, abgesichert seit 26.09.2026)

doku entscheidet, wer ein Gerät fernsteuern darf (`doku/rmm/remote-routes.js`); die Sitzung selbst läuft
zwischen Browser und MeshCentral. Drei Schranken:

1. **Sitzungsstart in doku** (`POST /api/agents/:id/remote/session`): Recht
   `rmm.remote.desktop` („Fernsteuerung (Remote Desktop)“ im Rollen-Katalog), Richtlinie
   `remoteConsent` des Geräts nicht „gesperrt“. Jeder Start steht in `rmm_remote_sessions`
   (Gerät, Kunde, Techniker, Modus, Einwilligung, Zeit) und im Verlauf (`remote-session`); die
   letzten fünf zeigt der Reiter Fernsteuerung am Gerät.
2. **Login-Token**: 5 Minuten gültig und nur einmal einlösbar (`expire` + `once` im Token,
   MeshCentral 1.2.5 wertet beides aus; ohne `expire` gälten 60 Minuten). Caddy ersetzt `?login=`,
   `?auth=`, `?rauth=` im Zugriffsprotokoll durch `REDACTED`, auch in Referer und Location.
3. **Die MeshCentral-Oberfläche** liegt hinter SSO (Authentik-Anwendung `remote`, Richtlinie wie doku)
   und danach hinter `GET /api/remote/gate`: Caddy fragt doku per zweitem `forward_auth`, ob der
   angemeldete Nutzer `rmm.remote.desktop` hat (204, sonst 403 mit Klartext; eine Ablehnung beim
   Seitenaufruf landet im Verlauf). Ohne dieses Recht bekommt niemand das Login-Formular zu sehen.

Öffentlich bleiben nur die Pfade, die MeshCentral auch auf seinem reinen Agent-Port bedient:
`/agent.ashx`, `/meshrelay.ashx`, `/devicefile.ashx`, `/agenttransfer.ashx`, `/agentdownload.ashx`
und `/meshagents` mit `?id=` (Agent-/Kern-Update, Installer für `REMOTE_INSTALL`). Die Agenten
merken von der Umstellung nichts. Geprüft wird das in `scripts/test/remote-edge.test.js` und
`doku/remote-routes.test.js`.

Das Dienstkonto `emha` (MeshCentral-Site-Admin) braucht kein Kennwort mehr: `scripts/remote-setup.sh`
meldet meshctrl mit dem Login-Schlüssel an (`--loginkey`), neue Installationen legen das Konto mit
einem nicht gespeicherten Zufallskennwort an. Ältere Installationen haben noch `REMOTE_ADMIN_PASS` in
`.env`, das nirgends mehr gelesen wird. Das Kennwort bleibt in MeshCentral gültig, bis es geändert
wird; hinter SSO und Recht ist das Formular aber nur noch für Techniker mit Fernsteuerungsrecht
erreichbar. Verwerfen: `scripts/secrets/rotate-meshcentral-admin.sh` (seit 2026-10-01) hält `remote`
kurz an (Agenten verbinden sich danach von selbst neu), setzt mit `--resetaccount emha` ein neues
Zufallskennwort, prüft die Anmeldung per meshctrl und ersetzt `REMOTE_ADMIN_PASS` in `.env`, falls die
Zeile existiert (danach darf sie auch ganz weg). Siehe `docs/betrieb/secrets.md`.

### Eigener MeshCentral-Benutzer je Techniker (Paket rmm-p1-offboarding, Migration 045)

Sitzungen laufen nicht mehr als Dienstkonto. Beim Sitzungsstart legt doku über den Steuerkanal
(`ws://remote:4430/control.ashx`, angemeldet als `emha` mit dem Login-Schlüssel wie
`meshctrl --loginkey`; `doku/lib/mesh-control.js`) den Benutzer `user//t-<erste 12 Zeichen der
Authentik-UID>` an — kein Site-Admin (Site-Rechte 64|128|1024|4096: keine Gruppen, keine
Gruppenbefehle, Einstellungen gesperrt, keine neuen Geräte), Zufallskennwort von MeshCentral selbst
(`randomPassword`), nirgends gespeichert. Er bekommt Rechte nur auf den einen Knoten
(`adddeviceuser`) und nur für den gewählten Modus: Fernsteuerung (8) plus „kein Terminal/keine
Dateien/kein Desktop" für die nicht gewählten Modi, nie Intel AMT, Registry oder Software, nur eigene
Ereignisse. Mehrere Modi auf demselben Gerät werden vereinigt. Jedes Recht steht in
`rmm_remote_grants` und gilt `REMOTE_GRANT_MINUTES` (Vorgabe 120, 10–720). Das Login-Token nennt
diesen Benutzer; `loginToken()` verweigert jedes andere Konto. Scheitert MeshCentral beim Anlegen,
gibt es keine Sitzung (502, Sitzung geschlossen, Verlaufseintrag mit `result=error`).

Als gesetzt bzw. entzogen gilt ein Recht erst, wenn MeshCentral es bestätigt hat
(`rmm_remote_grants.mesh_synced`); bis dahin zählt es als „noch offen“ (Übersicht, Sitzung bleibt
offen) und der Aufräumlauf setzt es erneut. Scheitert das Öffnen (auch Zeitüberschreitung), wird das
Recht sofort entzogen und MeshCentral auf den Soll-Stand zurückgesetzt. Von Hand: `POST
/api/agents/:id/remote/revoke` (nur Admins) nimmt alle Techniker-Rechte auf dem Gerät zurück und
trennt offene Sitzungen (siehe unten).

Aufräumlauf beim Start und alle 5 Minuten (`lib/mesh-users.js cleanup`, Advisory-Lock): abgelaufene Rechte
zurücknehmen (eine schon offene Verbindung trennt der Ablauf nicht), Konten löschen, deren
Authentik-Nutzer deaktiviert oder gelöscht ist (aus settings `GET /api/internal/users`; ist settings
nicht erreichbar, wird deswegen nichts gelöscht), und Konten, die 30 Tage unbenutzt sind (entstehen
beim nächsten Sitzungsstart neu). MeshCentral trennt beim Löschen die Web-Sitzungen des Benutzers,
aber keine offenen Relays.

**Offene Sitzungen trennen (2026-10-01, Agent 2.7.4):** `endDesktopMultiplex` wirkt nur mit
`settings.desktopMultiplex` — das ist aus, weil der Multiplexer WebRTC ausschließt. Deshalb ruft
`revokeGrants` mit `endSessions` den Haken `onSessionReset` (`server.js` → `remote-routes.js
resetSessions`): je betroffenem Gerät ein `REMOTE_RESET` an den EMHA-Agenten, der den Dienst
„Mesh Agent" neu startet (über den Programmpfad gefunden, Resthelfer beendet). Das trennt jede
Sitzung auf dem Gerät. Betroffen: die Geräte der entzogenen Rechte, bei `nodeId` das Gerät, bei
`meshUser` (Offboarding, Aufräumlauf) alle Geräte mit Sitzung des Benutzers in den letzten 48 h,
bei Notaus/Quarantäne (`revokeForLock`, beide Stufen) alle Agenten im Bereich mit gültigem Recht
oder Sitzung der letzten 48 h. `REMOTE_RESET` ist `emergency` (`command-state.js`): zugestellt auch
bei Notaus (`ALWAYS_DELIVER`) und in der Quarantäne (`quarantineDeliverableSql`, Heartbeat lässt den
Agenten dafür abfragen); kein Knopf (`dedicatedRoute`), Quelle `revoke`, ein laufendes Trennen je
Gerät wird nicht doppelt angelegt. Agenten unter 2.7.4: Verlaufseintrag „Offene
Fernsteuerungs-Sitzungen nicht getrennt". Ablauf eines Rechts trennt weiterhin nicht. Beim
Sitzungsstart nach verschärfter Richtlinie wartet doku bis 25 s auf das Trennen, damit der Neustart
nicht die neue Sitzung trifft.

Geprüft gegen ein Wegwerf-MeshCentral 1.2.5 und 1.3.1 (2026-11-13): `doku/lib/mesh-control.live.test.js` (nur mit
`MESH_LIVE_URL`/`MESH_LIVE_KEY`), dazu `lib/mesh-control.test.js` und `mesh-users-db.test.js`.

### Gerätefreigabe für Konten mit Kundenkreis (`lib/remote-scope.js`, Migration `202612081251_fernsteuerung_freigabe`)

Nur wirksam bei `SCOPE_ENFORCE=on` und `SCOPE_REMOTE=on` (Vorgabe `off`, Bedingungen fürs Einschalten in
`docs/betrieb/kundenkreis.md`). Ein beschränktes Konto bekommt beim Sitzungsstart keinen Link am `t-`-Benutzer, sondern
eine Gerätefreigabe von MeshCentral: doku legt den gesperrten Freigabe-Benutzer `user//s-<erste 12 Zeichen der
Authentik-UID>` an (Site-Rechte wie beim `t-`-Benutzer, dazu gesperrt), gibt ihm einen Link nur auf diesen Knoten, prüft
beides bei MeshCentral nach und erzeugt in seinem Steuerkanal die Freigabe (Knoten, Modus, Ende = Ende des Rechts). Die
Antwort ist die Adresse der Freigabeseite statt eines Login-Tokens. Gespeichert werden in `rmm_remote_grants` die
öffentliche Kennung der Freigabe (zum Löschen) und der SHA-256 der Freigabe-Kennung; die Kennung selbst nicht.

Die Schranke (`GET /api/remote/gate`) lässt für beschränkte Konten nur die Freigabeseite mit passendem Hash, eigenem
Konto, gültigem Recht und Gerät im Kreis durch, dazu die statischen Dateien dieser Seite; alles andere 403. Der Kunde
eines Knotens sind alle `rmm_agents` mit diesem Knoten; fällt settings aus, ist der Kreis leer. Ein minütlicher Lauf
(`watchShares`) löscht Freigaben außerhalb des Kreises und bei `SCOPE_REMOTE` ungleich `on` alle; das Löschen trennt offene
Verbindungen. Mit dem Ablauf des Rechts beendet MeshCentral die Freigabe selbst. Nach einer Kundenzusammenführung läuft er sofort. `rmm_remote_sessions.scope_reset_at`
merkt, dass eine Sitzung wegen des Kundenkreises getrennt wurde (je Sitzung einmal). In `rmm_mesh_users` hat eine Person
jetzt bis zu zwei Zeilen (`t-` und `s-`); eindeutig ist die UID je Kontoart.

Nachträge vom selben Tag (Migrationen `202612081400_freigabe_loeschen`, `202612081410_techniker_kundenkreis`,
`202612081420_techniker_trennen`, alle nur Zusätze): Ein gescheitertes Löschen einer Freigabe wird gemerkt und jede Minute
wiederholt (erst als Freigabe-Benutzer, dann als Dienstkonto), beim fünften Fehlversuch mit Eintrag im Verlauf. Ist der
Kundenkreis länger als fünf Minuten nicht prüfbar, werden die Freigaben beschränkter Konten gelöscht. Bei
`SCOPE_ENFORCE=on` löscht `dropRestrictedTechUsers` (`lib/mesh-users.js`) den `t-`-Benutzer eines beschränkten Kontos,
aber nur nach zwei vollständigen, frischen Auskünften von settings in Folge; die Schranke merkt sich ihre letzte
Entscheidung je Konto, und ein Konto, dem sie in den letzten zehn Minuten unbeschränkt erlaubt hat, wird nie gelöscht.
Das Trennen der Geräte läuft über `rmm_mesh_user_resets`: je Benutzer und Gerät ein Auftrag, bestätigt erst durch einen
eigenen `REMOTE_RESET`-Befehl mit Erfolg, sonst höchstens drei Befehle im Abstand von einer Stunde. Die Regeln am Host
der Fernsteuerung (Tunnel-Parameter, `devicefile.ashx`, Client-Köpfe, geschwärztes Protokoll) stehen in
`caddy/Caddyfile` und werden von `scripts/test/remote-edge.test.js` geprüft.

## Offboarding (Paket rmm-p1-offboarding, Tiefe-Audit A8 Szenarien 7 und 8)

Nur für Admins, `doku/offboarding-routes.js` + `public/offboarding-ui.js`.

**Techniker scheidet aus** (`#/verwaltung/ausscheiden?user=<Anmeldename>`, verlinkt aus settings →
Benutzer & Rechte): Authentik-Stand (nur anzeigen, deaktiviert wird in settings), Fernsteuerung
entziehen (`POST /api/offboarding/revoke-remote`: Rechte weg, Desktop getrennt, Mesh-Konto gelöscht,
offene Sitzungen geschlossen), Jobs mit Zeitplan übergeben (`rmm_jobs.owner`; der Zeitplan-Lauf nennt
den Verantwortlichen) oder pausieren, Alarmregeln abschalten oder seine Mailadresse ersetzen (Regeln,
die er angelegt hat, mit ntfy/Webhook: „Empfänger prüfen“), zugewiesene Alarme umhängen,
Wartungsfenster und Ausnahmen als Liste. Tickets und Runbook-Durchläufe/-Zeitpläne kommen über
`GET /api/internal/offboarding?user=` von tickets bzw. runbooks (nur lesend,
`CUSTOMERS_INTERNAL_SECRET`) mit Link auf die gefilterte Liste (`#/tickets?assignee=`,
`#/runs?assignee=`), wo die vorhandene Sammelaktion umhängt.

Regeln in Verantwortung (2026-12-08, Kundenkreis): siehe „Kundenkreis: Bereitschaft, Regeln, SNMP-Profile“ unten
(Routen `POST /api/offboarding/responsible` und `/complete`, Abschnitte 5 und 8 der Seite).

Kennwörter der letzten 90 Tage: aus dem Verlauf (`secret-revealed`/`secret-copied`). Seit Migration
045 schreibt der Einzelabruf `audit_log.record_table/record_id`; ältere Einträge erscheinen als
„ohne Datensatzbezug“. „Rotieren empfohlen“ (`secret_rotation_flags`) zeigt eine Plakette am
Kennwortfeld (`GET /api/secret-rotation-flags?paths=`) und erledigt sich, sobald ein neuer Wert
gespeichert wird (`lib/secret-history.js`) oder jemand sie abhakt. Geräte, deren LAPS-Kennwort er sah,
bekommen auf Knopfdruck `LAPS_ROTATE` (Richtlinie `lapsEnabled` nötig; sonst steht der Grund da).

**Kunde abbauen** (`#/kunden/<id>/abbau`, Mehr-Menü der Kundenübersicht): Checkliste
(`customer_offboarding`: Export, Übergabe, Abrechnung, Agenten, Profile, Papierkorb), Export über
`/api/customers/:id/export-all`, Profile gesammelt widerrufen, Papierkorb über das vorhandene Löschen.
Massenaktion (`POST /api/customers/:id/decommission/uninstall`, nur mit eingetipptem Kundennamen):
`REMOTE_UNINSTALL` für Geräte mit Fernsteuerung und die Deinstallation des Agenten über denselben Weg
wie am einzelnen Gerät (`agent-lifecycle.js requestUninstall`, Befehl `UNINSTALL_AGENT {hostname}`,
ab Agent 2.7.0, Recht `rmm.agent.uninstall`); ältere Agenten nennt die Antwort je Gerät mit Grund.

## Kundenkreis: Bereitschaft, Regeln, SNMP-Profile (Runde „Kundenkreis-Entscheidungen“, 2026-12-08)

Betrieb und Schalter: `docs/betrieb/kundenkreis.md`. Alles Folgende wirkt nur bei `SCOPE_ENFORCE=on`; bei `off` und `log`
ändert sich nichts (bei `log` nur Meldungen).

### Bereitschaftspläne ohne beschränkte Konten (`lib/oncall-scope.js`, Migration `202612081203_oncall_restricted_notices`)

- `checkSave` ist der ablehnende Schritt vor dem Schreiben in `POST/PUT /api/rmm/oncall-plans`: beschränktes Konto
  → 400 `restricted-account` mit Liste, Kreis nicht ermittelbar → 503 `scope-unavailable` (nur für neue Personen mit
  Name oder Mail). Zuordnung Eintrag → Konto (`lib/owner-scope.js restrictionOf`, `matchContact`): **nur eindeutig**
  über Anmeldename oder exakt gleiche Mail, genau ein Konto. Ein Treffer nur über den Anzeigenamen oder über eine
  Mail mehrerer Konten gilt nie als beschränkt, sondern steht in `uncertain` (Plan-Warnung `uncertain`, „? Zuordnung
  unsicher“, Zeilenhinweis im Editor; `uncertain: false` in den Antworten sonst). Bekannte Grenze: Einträge nur mit
  privater Mail, Spitznamen oder Rufnummer werden nicht erkannt (Lösung wäre eine Kennung im Plan, Umbau von
  Datenmodell und Editor). `GET /api/rmm/oncall-plans/restricted-accounts` (nur Unbeschränkte) speist den Hinweis
  beim Tippen im Editor.
- Laufzeit: `escalation.fireStage` fragt vor dem Beanspruchen den Kreis (`excludeFor`); ein beschränktes Konto zählt
  als nicht verfügbar (`oncall.recipientsFor(..., {exclude})`), das Protokoll der Stufe trägt „übersprungen
  (beschränktes Konto)“. Ist der Kreis nicht ermittelbar, wird die Stufe höchstens `HOLD_MAX_MS` (5 min) ab ihrer
  Fälligkeit zurückgestellt (`held`); danach `degraded`: nur der Rückfall-Empfänger bekommt sie (sein Kreis wird nicht
  geprüft), sonst „unbesetzt“ und die nächste Stufe, mit dem Vermerk „Kundenkreis nicht prüfbar“ in Protokoll und Audit.
- Meldung: `noticeRestricted` sendet `doku.oncall_restricted` (Katalog `settings/lib/events.js`, ohne `customerId`,
  Gruppen `admins` und `tool-doku`, settings nimmt nur Unbeschränkte) je Plan und Konto höchstens einmal am Berliner Tag
  (Tabelle `rmm_oncall_restricted_notices`, PK Plan + Konto, `notified_on`); `scanPlans` läuft stündlich (erste Prüfung
  2 min nach dem Start, `rmm/engines.js`) und von der Eskalation aus.
- Oberfläche (`public/rmm-oncall-ui.js`): „! beschränkt, wird nicht alarmiert“ mit Zeichen und Wort, Warnung
  „beschränktes Konto im Plan“, Hinweis unter der Zeile beim Tippen.

### Offboarding: Regeln übergeben, verwaiste Regeln (`offboarding-routes.js`, `lib/rule-orphans.js`)

- `GET /api/offboarding/person` liefert zusätzlich `responsible` (Alarm- und Automatik-Regeln; gefunden über Uid **oder**
  gespeicherten Namen/Mail `responsible_by`, bei Altregeln `created_by`), `responsible_check` (`ok`, `unknown-account`
  wenn die Person nicht im Verzeichnis steht, `unavailable` wenn settings fehlt) und `completed` (letzter
  `offboarding-complete` aus `audit_log`, gefunden über den Vermerk `[konto:<anmeldename>]` im Detailtext; ältere
  Abschlüsse ohne Vermerk erscheinen nicht).
- `POST /api/offboarding/responsible` `{action: transfer|delete, all | items[{kind,id}], to}`: Ziel aus dem Verzeichnis
  (unbekannt, inaktiv, selbst oder mehrdeutig 400, settings aus 503). Beschränktes Ziel: Regel mit Kunde nur im Kreis,
  Regel für alle Kunden nur an Unbeschränkte; ein Verstoß lehnt alles ab (400 mit `outside`). `delete` bricht eine
  wartende Bedenkzeit der Automatik ab. Bei `transfer` wird eine **eingeschaltete Automatik-Regel ausgeschaltet**
  (Antwort `disabled`; das Recht je Aktion prüft der bestehende Weg beim Einschalten durch den Übernehmenden),
  Alarmregeln bleiben an; Verantwortlicher wird der Anmeldename. Alles läuft in einer Transaktion unter
  `pg_advisory_xact_lock(hashtext('offboarding:<anmeldename|mail>'))`; UPDATE/DELETE prüfen Regel-Id, Kunde und
  Verantwortung erneut (`unnest`-Wächter), bei weniger Treffern 409 und Rollback. Audit je Regel
  `responsible-transferred`/`responsible-deleted`, zusammen `offboarding-responsible`.
- `POST /api/offboarding/complete`: 409 mit `open`, solange eine Regel offen ist; 503 „nicht prüfbar“ ohne Eintrag,
  wenn die Person nicht im Verzeichnis steht oder settings fehlt (Reihenfolge: erst abschließen, dann Konto deaktivieren
  und zuletzt löschen); sonst Audit `offboarding-complete` mit Vermerk `[konto:…]`, geprüft und geschrieben unter derselben
  Sperre. Nur Admins. Seite: „5. Regeln in seiner Verantwortung“ (Auswahl, Übergeben …, Löschen), „8. Ausscheiden abschließen“.
- Listen (`GET /api/rmm/notification-rules`, `GET /api/rmm/automation/rules`): je Regel `orphan` (`gone` oder
  `ambiguous`, nur bei `on` und erreichbarem Verzeichnis; Firmenregeln ohne Verantwortlichen nie) und `can_adopt`
  (nur Unbeschränkte). `POST /api/rmm/notification-rules/:id/adopt` und `POST /api/rmm/automation/rules/:id/adopt`:
  409 wenn nicht verwaist, 503 wenn nicht prüfbar, Beschränkte abgelehnt (`regel-uebernehmen` in der scope-map);
  bei Automatik verlangen eine Regel für alle Kunden und eine eingeschaltete Regel dieselben Rechte wie beim Anlegen
  bzw. Einschalten. Audit `responsible-adopted` bzw. `automation-rule-adopted`. Hinweistext in settings (Benutzerpanel)
  nennt die Regelpflicht; ein Zähler „noch n Regeln“ dort ist bewusst nicht gebaut (bräuchte einen neuen internen
  Pfad samt Allowlist).
- Tests: `kke-bereitschaft.test.js` (24), `kke-regeln.test.js` (19).

### Namens-Orakel beim Umbenennen und Anlegen (`routes/customers.js`)

Konten mit Kundenkreis bekommen bei einem Namenskonflikt aus dem Kundenstamm nur 409 „Der Name ist nicht verfügbar.“
(ohne `existing`); Umbenennungen und Anlagen sind je Konto auf 10 je Stunde begrenzt (429, `rate-limit.limitedWindow`,
Schlüssel `kundenname:<Konto>`, im Arbeitsspeicher, nach dem Rechtecheck; Notizänderungen zählen nicht; fehlt
`req.scope`, gilt das Konto als beschränkt). Unbeschränkte und Superuser unverändert. Test `customer-name-oracle.test.js`.

### SNMP: eigene OIDs und Profile (Agent ab 2.9, Migration `202612081230_rmm_snmp_profiles`)

- **Datenmodell.** `rmm_snmp_profiles` (global, keine Kundendaten und keine Geheimnisse: `name` eindeutig ohne
  Beachtung der Schreibweise, `kind` firewall|nas|ap|custom, `oids` jsonb, `builtin_key` für mitgelieferte Profile)
  und `rmm_snmp_targets.oid_profile_id` (NULL = keins; ein Ziel je Gerät, also ein OID-Profil je Gerät). Mitgeliefert,
  schreibgeschützt und von `agent29-snmp.test.js` gegen `rmm/snmp-oids.js BUILTIN_PROFILES` geprüft: FortiGate (CPU,
  Arbeitsspeicher, Sitzungen), Synology (Systemstatus, Temperatur, RAID), UniFi-AP (Clients, Datenrate). Die OIDs stammen
  aus den Hersteller-MIBs und sind nicht an echten Geräten geprüft.
- **Routen** (`rmm/snmp-routes.js`): `GET /api/rmm/snmp-profiles` (`rmm.view`, scope-map global), `POST/PUT/DELETE`
  (`rmm.checks.edit`, scope-map „nur unbeschränkt“; mitgelieferte nicht änderbar, 400; benutztes Profil löschen 409),
  Zuordnung über das vorhandene `PUT /api/devices/:id/snmp` mit dem neuen Feld `oidProfileId` (fehlt es, bleibt die
  Zuordnung; `null` entfernt sie).
- **Grenzen** (`snmp-oids.js LIMITS`, gleiche Regeln im Agenten `Core/SnmpRules.cs`): OIDs numerisch ab `1.3.6.1`,
  höchstens 24 je Profil, Walk höchstens 32 Zeilen, höchstens 256 Werte je Ziel, 400 Werte je Paket, 20 s je Ziel,
  höchstens 10 Ziele mit OID-Profil je Poller (Paketgröße 256 KB; der Agent hält die 10 selbst ein, `MaxOidTargets`,
  und fragt höchstens 8 SNMP-Ziele gleichzeitig ab, `Parallel`). Der Server nimmt nur Werte zu OIDs des zugeordneten
  Profils an; Zählerstände (`counters`) gehen nicht an die Oberfläche.
- **Nur private IPv4-Adressen.** `PUT /api/devices/:id/snmp` prüft über `snmpOids.hostProblem` (Fehlertext oder null):
  erlaubt sind IPv4 aus 10/8, 172.16/12, 192.168/16 oder ein Gerätename. Abgelehnt werden öffentliche Adressen,
  Link-Local 169.254/16 (169.254.169.254 ist der Metadatendienst virtueller Maschinen), Endungen `.0` und `.255`,
  **IPv6** (der Agent fragt nur IPv4), Loopback und 100.64/10. Das gilt für **alle** SNMP-Ziele, auch die alten
  eingebauten Profile; der Agent (`Core/SnmpRules.cs IsPrivate`, gleiche Regel) fragt solche Ziele auch nach der
  Namensauflösung nicht ab (IPv4-gemappte IPv6-Adressen werden zu IPv4 umgesetzt).
- **Community.** Die gespeicherte Community geht nur an das bisherige Ziel über den bisherigen Agenten: bei geänderter
  Adresse oder anderem abfragenden Agenten ohne neu eingegebene Community antwortet `PUT` mit 400 (sonst ließe sie sich
  an eine eigene Maschine im Kundennetz umleiten). Port 161 und v2c sind fest.
  Ein Poller unter 2.9 mit OID-Profil wird abgelehnt (`command-state.js`, Fähigkeit `snmpOids`).
- **Check** `snmp_oid_threshold` (Parameter `label` grenzt auf einen Wert ein, leer = alle; „Trifft“ zählt nur Ziele mit
  Profil). Ohne einen einzigen Messwert urteilt er selbst „unbekannt“ (`unknown`, zählt nicht als Messung). Zähler werden als
  Rate je Sekunde verglichen (Abstand 30 s bis 1 h) auf Basis der korrigierten Sammelzeit des Pakets
  (`countersAt`); ein nachgereichtes, älteres Paket rechnet keine Rate. Ein Rücksprung gilt nur als
  Counter32-Überlauf, wenn der alte Stand im obersten und der neue im untersten Viertel lag und das Gerät nicht
  seit dem vorigen Messpunkt neu gestartet ist (`sysUpTime`); sonst wird der Messpunkt verworfen. Walk-Dubletten werden
  ignoriert, der Agent verlangt streng aufsteigende OIDs (`CompareOid`). Oberfläche: Karte „SNMP-Profile“ in
  `public/rmm-snmp-profiles-ui.js`, Feld „Eigene OIDs“ in `rmm-device-ui.js`.
- **Agent 2.9: gebaut, kein Release.** Die Version bleibt 2.9.0; Windows-Prüfung und Signatur stehen aus
  (`agent/README.md`, Abschnitt „Eigene SNMP-OIDs“, enthält den Pflicht-Test). Nicht gebaut: SNMPv3, mehrere Ziele je Gerät.
- Tests: `agent29-snmp.test.js`, `lib/permission-gates.test.js` (Ausnahme DELETE); Agent `SnmpRulesTests.cs`.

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
| `TICKETS_URL`, `STATUS_URL`, `KNOW_URL` | Basisadressen für die Geräteakte-Karten Tickets/Überwachung/Wissen, Vorgabe `http://tickets:3000`/`http://status:3000`/`http://know:3000` — dasselbe `CUSTOMERS_INTERNAL_SECRET` dient hier als Header |
| `ANTHROPIC_API_KEY` | Assistent-Widget |
| `M365_SYNC_SECRET` | Geheimnis für settings' `/api/internal/m365/*` (Microsoft-365-Abgleich); leer = Abgleich aus |
| `TICKETS_ALERTS_SECRET` | RMM-Alarm → Ticket (Alarm-Eingang von tickets unter `TICKETS_URL`); leer = Knopf antwortet mit Hinweis, Auto-Regel und Hilfe-Ticket sind aus |
| `REMOTE_HOST` | MeshCentral-Host; bleibt beim Isolieren eines Geräts (Vorfall-Modus) erreichbar |
| `INCIDENT_ALLOW_HOSTS` | optional: weitere Hostnamen/IPv4 (Komma), die beim Isolieren erreichbar bleiben, z. B. ein Proxy; kein Geheimnis |
| `AGENT_DIST_DIR` | Ablage der Collector-Dateien |
| `REMOTE_GRANT_MINUTES` | wie lange das Fernsteuerungs-Recht eines Technikers auf ein Gerät gilt, Vorgabe 120 (10–720) — kein Geheimnis, optional |
| `REMOTE_CONTROL_URL` | Steuerkanal zu MeshCentral, Vorgabe `ws://remote:4430/control.ashx` — optional |
| `REMOTE_WEBRTC` | (Container remote) `0` schaltet WebRTC aus, Vorgabe an: der Bildschirm läuft dann, wenn möglich, direkt Browser–Agent, der Browser fragt dafür STUN bei Cloudflare/Google — kein Geheimnis, optional |
| `RUNBOOKS_URL` | Basisadresse von runbooks für die Offboarding-Liste, Vorgabe `http://runbooks:3000` |
| `SCOPE_REMOTE` | `off`/`on`, Vorgabe und leer `off`: Fernsteuerung für Konten mit Kundenkreis (`lib/remote-scope.js`). `off` = gesperrt wie bisher. `on` = Gerätefreigabe für genau ein Gerät und einen Modus statt einer Sitzung in MeshCentral. **Bleibt `off`**, bis die Bedingungen in `docs/betrieb/kundenkreis.md` (Abschnitt Fernsteuerung) erfüllt sind |
| `PORT` | Standard 3000 |

## Datenhaltung und Backup

Postgres-Datenbank `doku`, Anhänge im Volume unter `/app/uploads`. Beides ist im Sicherungsumfang
(`scripts/backup-scope.sh`, geprüft in der CI). Schema-Änderungen laufen ausschließlich über
`doku/migrations/NNN_*.sql`; jede Datei wird beim Start genau einmal angewendet und ist danach
**unveränderlich** — eine Prüfsummenabweichung hält den Dienst an. Die Kundendokumente stehen in
`014_documents.sql` (`documents`, `document_versions`, `document_templates`, `document_links`),
die flexiblen Assets und die Verknüpfungen in `015_assets_relations.sql` (`asset_types`, `assets`,
`relations`), der Papierkorb sowie die Zugänge-/Asset-Typen-Bereinigung in
`021_zugaenge_notizen_papierkorb.sql` (`record_trash`, neue Spalten an `access_credentials`).
Migration 021 kopiert bewusst **keine** Zeilen (Passwörter sind AAD-gebunden, siehe
„IT-Dokumentation Runde 3" oben) — das übernimmt der separate, ebenfalls nur einmal laufende
JS-Schritt `doku/data-migrations.js`.

## Demo-Daten

`docker compose exec doku node seed-demo.js` legt drei frei erfundene Kunden an (Musterbau GmbH,
Zahnarztpraxis Dr. Beispiel, Kanzlei Muster & Partner) — idempotent, nur Einfügen, nie Ändern.
Darin je zwei bis drei ausgefüllte Kundendokumente mit Fassung 1 in der Historie und
Verknüpfungen auf eigene Geräte und Standorte, dazu je vier bis fünf Assets aus den fünf
verbliebenen Arten (SSL-Zertifikat, Microsoft-365-Tenant, Domain, Backup-Job, bei einem Kunden ein
Wartungsvertrag) und zwei Verknüpfungen. Die **Ablaufdaten der Assets liegen relativ zum Lauf**
(die Domain läuft in 40 Tagen ab), damit die Ablauf-Ansicht in einer Vorführung immer etwas zu
zeigen hat — anders als die fest eingetragenen Lizenz-Ablaufdaten. Provider werden seit 22.09.2026
direkt als Zugänge der Kategorie „Provider" angelegt (nicht mehr als eigener Datensatztyp), und
was vorher Runbooks/Notizen waren, entsteht als Dokument mit Aufgabenliste im Ordner „Abläufe"
bzw. „Notizen". `--dry-run` zeigt ohne Datenbank, was entstünde, `--help` erklärt den Aufruf.

## Entwicklung: Wegwerf-Instanz und Datenbanktests auf dem VPS

Lokal gibt es weder Postgres noch Docker; zwei Skripte spiegeln `scripts/ci.sh` bzw. eine echte
Instanz auf den VPS, ohne Staging oder Produktion anzufassen:

- **`scripts/dev/doku-db-test.sh <testdatei> [<testdatei> …]`** kopiert den aktuellen
  `doku/`-Arbeitsbaum (verfolgte **und** neue, nicht ignorierte Dateien) nach
  `/opt/work/doku-dev/<branch>/` auf den VPS, baut dort das Image und führt die genannten
  `TEST_DB=1`-Testdateien gegen eine Wegwerf-Datenbank aus — dasselbe Muster wie der
  API-Testabschnitt in `scripts/ci.sh`, nur mit dem Arbeitsbaum statt `HEAD`. Ein neues Modul muss
  dafür in der `COPY`-Liste des `doku/Dockerfile` stehen.
- **`scripts/dev/doku-dev-up.sh [--fresh|--down]`** startet eine laufende Entwicklungsinstanz
  gegen `doku_dev`, eine **Wegwerf-Kopie der doku-Datenbank des Dev-Servers emha01** (`CREATE
  DATABASE doku_dev TEMPLATE doku` auf `stack-postgresql-1` dort; bis 2026-10-02 Staging auf dem
  VPS) mit einem lokalen Entwicklungs-Proxy statt Caddy/
  Authentik davor, erreichbar über einen SSH-Tunnel auf `http://localhost:8099`. `--fresh` kopiert
  `doku_dev` zusätzlich neu aus der Vorlage (nötig, wenn sich eine bereits angewendete Migration
  geändert hat — `initDb()` lehnt eine veränderte Prüfsumme sonst zu Recht ab), `--down` stoppt den
  Container und löscht `doku_dev` wieder. Geheimnisse (`DOKU_ENCRYPTION_KEY`, Postgres-Passwort)
  liest der VPS in-process aus `/opt/stack-staging/.env`; sie stehen nie in argv oder Ausgabe.
  Produktion (`/opt/stack`) wird von beiden Skripten nie berührt.

**Falle beim Prüfen im Browser:** `/app.js` und `/styles.css` laufen mit `Cache-Control: public,
max-age=300`. Ein einfaches Neuladen — oder sogar ein geleerter Browser-Cache ohne abgeschaltetes
Caching — zeigt danach weiterhin die vorige Fassung; ein bereits geparstes Stylesheet bleibt sogar
nach `Network.clearBrowserCache` in Kraft. Vor jeder Sichtprüfung nach einem Neubau der
Dev-Instanz: Netzwerk-Cache aktiv abschalten (z. B. `Network.setCacheDisabled` in der
DevTools-Protokoll-Automatisierung) **und** neu laden — sonst prüft man den vorigen Build, ohne es
zu bemerken.

## Grenzen / nicht enthalten

- **Software-Updates**: Die Quelle eines Pakets leitet der Server aus der ID ab, solange der Agent
  (2.5–2.7) die Spalte nicht mitschickt; Pakete mit von WinGet gekürzter ID lässt der heutige Agent
  ganz weg. Kein eigener Paketkatalog je App (auto/Freigabe/nie je App über Frei-/Ausschlussliste
  und „Nie aktualisieren“), kein macOS/Linux.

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
- Ein endgültiges Löschen aus dem Papierkorb gibt es nicht — weder für Dokumente/Assets
  (`deleted_at`) noch für die über `record_trash` verwalteten Typen; beide räumen
  automatisch nach 30 Tagen ab, von Hand geht es nicht vorzeitig.
- Der Papierkorb-Eintrag „Papierkorb (n)" steht nur im Werkzeuge-Menü der IT-Dokumentation; ein
  VLAN, das von `#/kunden/:id/vlans` aus gelöscht wird, landet zwar genauso im Papierkorb, das
  Wiederherstellen führt aber über die IT-Dokumentation.

## Downloads und Nur-Lesen (Durchklick 2026-09-30)

- Jeder `<a download>` auf `/api/…` läuft über `downloadFile()` (app.js): fetch, Blob nur bei `ok`, sonst
  Fehlergrund als `stackDialog.error`. Nie wieder eine JSON-Fehlerdatei als Download.
- Installationsdateien (MSI/ZIP) verlangen `rmm.enrollment.manage`; ohne Recht sind die Knöpfe deaktiviert.
  „Paket“/„nur Skript“ eines Zugangs sind deaktiviert, wenn `package_available` false ist (kein Token
  gespeichert oder altes Token-Format; Antwort von `/api/customers/:id/enrollment-profiles`).
- Ansichten, deren API 403/404 liefert, zeigen „Kein Zugriff“ bzw. „Nicht gefunden“ (`dispatchRoute`).
- „Software-Updates ausstehend“ zählt Lagebild und Kundenseite mit `swupdates.countOpen` (nicht verwaltbare
  Pakete getrennt).

## RMM-Dashboard und Kunden-Überblick (Ninja-Umbau Welle 2, Paket C, 2026-09-30)

- **Adressen**: `#/rmm` Überblick · `#/rmm/kunden` · `#/rmm/geraete` · (Patching, Software `#/rmm/programme`, Aktivitäten: Paket D) ·
  `#/rmm/alarme`; Konfiguration wie bisher. Alt `#/rmm?ansicht=kunden|geraete`, `#/geraete-alle` → neue Pfade
  (`nav-map.js`, getestet), `#/rmm/geraete?kunde=<id>` → Kunde › Geräte, Glocken-Links `#/rmm?bedenkzeit=<id>` bleiben.
  Kunde: `#/kunden/:id` (Überblick) · `/geraete` · `/patching` · `/software` · `/alarme` · `/aktivitaeten` · `/it-doku?tab=…`;
  `/rmm` (RMM für diesen Kunden) steht im Mehr-Menü, `/tickets` ist nur noch die Rückfallseite ohne Kundenstamm-Verweis.
- **Kopf und Reiter**: `withRmmTabs(active, rendering)` (`rmm-fleet-ui.js`) ersetzt den einfachen `.view-header` einer RMM-Seite
  durch den `.page-head` „Dashboard" mit Knopf Konfiguration und den Reitern (Zähler Kunden, Geräte, Alarme) und rettet dabei
  die Aktionsknöpfe der Seite; Konfigurationsseiten behalten Kopf und Seitenleiste (Pfad RMM › Konfiguration).
  `withCustomerTabs(customerId, tabKey, rendering)` (`customer-tabs-ui.js`) setzt den Kundenkopf (Zähler aus
  `/api/customers/:id/tab-counts`). Reiter nur mit Recht: Patching/Aktivitäten/Alarme `rmm.view`, Software `rmm.software.read`.
- **Gerätegesundheit** (`lib/rmm-health.js`, Katalog `public/rmm-health-map.js`): aus dem Geräte-Lagebild (`lib/rmm-fleet.js`) und den
  Überwachungen (Datensicherung, Virenschutz, Software-Updates, fehlgeschlagene Windows-Updates) entsteht einmal für alle Kunden je
  Gerät mit Agent eine Liste von Merkern (`flags`), dazu die Eimer gesund/Aufmerksamkeit/kritisch/offline und die Zahlen je Zeile.
  `GET /api/rmm/fleet-summary[?customer=<id>]` (`rmm.view`, 30 s Zwischenspeicher) liefert Eimer, `values` (angezeigte Zahl je
  Zeile), `counts` (Geräte in der verlinkten Liste), Alarme, Agenten und ohne Kunde `customers[]` (dringendste zuerst). Die Liste
  filtert `?filter=<Schlüssel>` in Kunde › Geräte (im Browser aus `/api/rmm/fleet?customer=&flags=1`) und in RMM › Geräte (Server,
  `/api/device-file-list-all?flag=`, gilt auch für die Zähler je Zustand). Zeilen der Karte: Server offline · Kritische Alarme und
  Fehler · Datensicherung fehlgeschlagen oder überfällig · Ohne wirksamen Virenschutz · Virenschutz: aktive Bedrohungen ·
  Fehlgeschlagene Windows-Updates | Warnungen · Hinweise · Offline länger als 30 Minuten · Warten auf Freigabe · In Quarantäne · Agent
  ohne Gerät · Inventar wartet auf Prüfung · Virenschutz-Signaturen veraltet · Datensicherung mit Warnung · Fehlgeschlagene
  Software-Updates · Im Wartungsmodus | Ausstehende Windows-/Software-Updates (Gerät × Update bzw. Paket wie das frühere Lagebild) ·
  Neustart ausstehend | Checks aktiv · Gerätegruppen · Agenten gesamt · Geräte online (Geräte mit Agent, die gerade verbunden sind). Einheiten: Alarme = Alarme, Updates =
  Gerät × Update/Paket, Agenten = Agenten, alles Übrige = Geräte (die Zahl der Liste, auf die die Zeile führt).
- **Bedenkzeit und Neu gemeldet** stehen als Karten in der rechten Spalte des Dashboards (`rmm-dashboard-ui.js`); die frühere Tabelle
  `mountHoldsOverview` und `mountComplianceOverview` (jetzt Spalte Compliance in `#/rmm/kunden`) sind entfallen.
- **Review Welle 2 und Live-Check Welle 1** (Runde 2): `?filter=offline|kritisch|gesund|aufmerksamkeit` und alle Merker filtern in Kunde ›
  Geräte nach denselben Kriterien wie die Zahlen (`r.flags`; Freigabe, Quarantäne und Agent ohne Gerät aus den Agentenfeldern), Zahl =
  Zeilenzahl. `fleet-summary` und `overview` dürfen ausfallen: Bedenkzeit (Abbrechen) und Neu gemeldet bleiben, die Karten sagen es auf
  Deutsch mit „Erneut versuchen"; Kunden ohne Agent zeigen statt Nullen den Hinweis „Keine Geräte mit Agent" und „Agent installieren".
  „Neu laden" schickt `?frisch=1` (der Server baut neu, höchstens alle 5 s, Speicher danach aktuell). Reiterzahlen Kunden/Geräte/Alarme
  kommen aus `GET /api/rmm/tab-counts` (drei Zählabfragen, je die Länge der Liste dahinter). Die Richtlinien für Virenschutz und
  Datensicherung liest `lib/rmm-health.js` einmal gesammelt (`bulkPolicyResolver`, gleiche Auflösung wie `policyStore.effectiveForAgent`,
  in `rmm-health-db.test.js` gegengeprüft) statt je Gerät. Gerätetyp: Schreibweisen zusammengeführt (`mergeCase`), der Filter
  `type` ignoriert die Schreibweise. Tabellenzustand (Suche, Typ, Standort, Sortierung, Filter, Seite) kommt allein aus der Adresse;
  `seite` wird auf die letzte Seite begrenzt. `#/rmm/geraete` startet ohne Filter. Tabellenkopf und Auswahlleiste kleben beim
  Scrollen (Kopf unter der Leiste); wird die Tabelle breiter als die Seite, bekommt sie einen eigenen Bildlaufbereich (`.is-scrolling`).
- **Abnahme Welle 2** (Runde 3): *Eine Definition für Alarme*: offen + bestätigt (`status IN ('open','acknowledged')`) zählen Dashboard,
  Kunden-Tabelle, Reiter und Seitenleiste; die Alarmliste (`rmm-worklist-ui.js`) öffnet mit `status=active` (API `GET /api/rmm/alerts`,
  Vorgabe der API bleibt `live` inkl. unterdrückter), unterdrückte stehen hinter `?status=mit-unterdrueckten` und `?status=unterdrueckt`;
  `lib/rmm-health.test.js` hält die Stellen zusammen. Die Tabelle `#/rmm/kunden` liest die Zahlen aus `fleet-summary` (`customers[].values`,
  gleiche Definitionen wie die Karte) und verlinkt mit `hrefFor("customer", <Schlüssel>)` — nie auf `#/kunden/<id>/rmm?abschnitt=…` (Einstellungen)
  außer beim grünen Haken; `rmm-health-map.test.js` prüft Schlüssel und Ziele. `noteFor(scope, key, ctx)` (Katalog) liefert den Zusatz
  hinter der Beschriftung, wo die Zahl nicht die Zeilen zählt (Gerät × Update, Agent ohne Gerät, „bei n Kunden"). „In Quarantäne" ist wie
  „Agent ohne Gerät" eine Zeile der Art `customers`. `/api/customers/:id/dashboard` liefert `recent[].title` aus
  `lib/rmm-overview-text.js` (`auditActivity`) für „Letzte Änderungen". Die Konfigurationszeilen (`checks`, `gruppen`) bekommen ihren Wert
  über `extra` im Dashboard — Schlüssel wie im Katalog (Test).
- Tests: `rmm-health-map.test.js`, `lib/rmm-health.test.js`, `lib/rmm-health-routes.test.js` (Serverfälle mit express),
  `lib/rmm-health-db.test.js` (`TEST_DB=1`), `nav-map.test.js`, `device-table.test.js`, `device-file-routes.test.js`.

## Arbeitsfläche: Seitenleiste, Favoriten, Zuletzt besucht (Ninja-Rahmen Welle 1, 2026-09-30)

- **Rahmen** (`public/index.html`, Motor `shared/work-shell.js` — seit der Tickets-Leiste gemeinsam mit tickets —, Konfiguration
  `work-shell-ui.js`, reine Logik `work-shell-map.js`): links die Seitenleiste
  (Dashboard `#/rmm` · Geräte `#/rmm/geraete` · Alarme `#/rmm/alarme` mit Zahl offener + bestätigter Alarme,
  höchstens einmal je 60 s aus `GET /api/rmm/alerts?status=open|acknowledged` · Kunden `#/kunden` ·
  Konfiguration `#/rmm/konfiguration` · Favoriten · Zuletzt besucht · Datenpflege). RMM-Einträge nur mit
  `rmm.view`. Einklappbar (`work-side-collapsed`), unter 900 px Schublade (Knopf in der Kopfleiste).
  `main#view` trägt `page-work` (volle Breite) auf `#/rmm…` und `#/kunden/:id…`, sonst `page-wide`.
  `--work-top` (Abstand des ersten `.work-body.is-fit` zum Fensteroberrand) setzt das Skript.
- **Stern**: `button.fav-star[data-fav="customer:<id>" | "device:<kunde>:<schlüssel>" | "rack:<id>" | "room:<id>"]` überall; Zustand,
  Titel, Symbol und Leiste verdrahtet `shared/work-shell.js` (Schlüssel wie in der Adresse: Zahl = Doku-Gerät, `agent-<id>` = Agent ohne
  Gerät — die Kurzform `a<id>` wird angenommen und vereinheitlicht —, `r<id>` = Schrankgerät).
- **Daten** (Migration 056, Schrank und Raum seit `202612232200_user_nav_schrank`, `user-nav-routes.js`): `user_favorites` (höchstens 100 je Benutzer), `user_recent`
  (die 10 neuesten, Upsert), `user_prefs` (Schlüssel `device-table-columns`, `work-side-collapsed`, JSON ≤ 4 KB, gemessen als
  `jsonb::text`; CHECK 8 KB als Rückhalt). Routen `GET/POST /api/me/favorites`, `DELETE /api/me/favorites/:kind/:ref`,
  `GET/POST /api/me/recent`, `GET/PUT /api/me/prefs/:key`. `user_key` = kleingeschriebenes `currentUser(req)`;
  jede Anweisung filtert darauf (Test). Aufgelöst wird beim Lesen: Kunde im Papierkorb, gelöschtes Gerät,
  gesperrter oder inzwischen verknüpfter Agent und (ohne `rmm.view`) jeder Agent fehlen in der Antwort, die Zeile
  bleibt. Die globale Schreibsperre für Lesende (`server.js`) nimmt diese Pfade aus (`isUserNavPath`) — ein
  Stern ist keine Doku-Änderung. Tests: `work-shell-map.test.js`, `user-nav-routes.test.js`,
  `user-nav-db.test.js` (`TEST_DB=1`).

## Gesundheitsscore je Gerät und Kunde (Paket D1, 2026-10-01)

- **Berechnung** `lib/health-score.js` (rein): Start 100, Abzüge als Konstanten (`WEIGHTS`, Grenzen `LIMITS`), Untergrenze 0,
  Gründe `[{ key, points, text }]` absteigend, Garantie nur als Hinweis (`hints`). Stufen `LEVELS`: gut ≥ 85 (✓), beobachten ≥ 60
  (!), kritisch (✕). `customerScore` (Mittel), `trendOf` (▲ besser / ▼ schlechter / – unverändert), `droppedBelow` (≥ 60 → < 60).
- **Eingaben** `lib/health-score-store.js`: aktive Agenten (nicht Quarantäne/Freigabe) lebender Kunden; Offline-Anteil aus
  `rmm_device_metrics_hourly` (letzte 168 Stunden, ohne Stundenwerte keine Aussage), Patches `severity IN (Critical, Important)` im
  Zustand ausstehend nach `first_seen_at`, abgelehnte (Kunde vor global) zählen nicht; Virenschutz über `av.evaluate` mit der
  wirksamen Richtlinie (`bulkPolicyResolver`), Funde `av.threatSummary().open`; überwachte Sicherungsaufträge (`monitored`, nicht
  `missing`, Backup-Überwachung nicht aus); Systemlaufwerk (C:, sonst /) aus dem letzten Messwert; offene Alarme je Gerät;
  Neustart seit dem ersten Messwert der laufenden `pending_reboot`-Strecke; `warranty_until`. Ausgenommene Geräte (`rmm_exempt`)
  haben einen Wert, zählen aber weder im Kundenmittel noch im Lagebild; ein Gerät mit zwei Agenten zählt einmal (schlechterer Wert).
- **Speicher** (Migration 065): `rmm_health_daily (agent_id, day)` mit `reasons_json`, `rmm_health_customer_daily (customer_id, day)`
  mit `devices`. Tageslauf `runDaily` (05:30 Berlin; fehlt gestern, sofort; `createDailyJob().tick()` alle 10 min und beim Start),
  eine Transaktion mit Advisory-Lock, Upsert je Tag (idempotent), heute nicht mehr Zählendes wird gelöscht. Aufbewahrung 400 Tage
  (`retention.js`). Kundenübernahme verwirft die Tageswerte der Quelle (PK-Konflikt, server.js).
- **Ereignis** `device.health_dropped` (`lib/doku-events.js healthDropped`, `data: { device, score, previous?, reason? }`): einmal je
  Unterschreitung (Vergleich mit dem heutigen Stand, sonst dem letzten früheren Tag), in der Transaktion des Tageslaufs, nie für
  Demo-Kunden, nie ohne Vortag.
- **Lesen**: `GET /api/rmm/health-score/agents/:id` (live, `stored`, Verlauf 30 Tage), `/customers/:id` (Kundenwert, Trend gegen vor
  7 Tagen, Zähler, schlechteste Geräte; ohne Tageswert live), `/overview` (Verteilung, schlechteste 10; vor dem ersten Lauf live,
  5 min gemerkt) — alles `rmm.view`. Summary-Fan-out: Kachel „Gesundheitsscore“ (`value` „58 · kritisch“, Schwere aus der Stufe,
  `meta` mit Trend und kritischen Geräten) und Feld `health`; Attention `doku:health-low:<kunde>:<tag>` „Kunde unter 60: n Geräte
  kritisch“ (warning). Oberfläche `public/health-score-ui.js`.
- Demo: `seed-demo-rmm.js` `HEALTH` (Musterbau: PC-KRUEGER kritisch mit Update seit 41 Tagen und offenem Fund samt
  Bedrohungsalarm, SRV-DC01 gut, 30 Tage Verlauf je Agent und Kunde), Nachzug `seed-demo.js runHealth` (Marke `rmm_demo_health`).
- Tests: `lib/health-score.test.js`, `lib/health-score-store.test.js`, `lib/health-score-routes.test.js` (express),
  `lib/health-score-db.test.js` (`TEST_DB=1`), `health-score-ui.test.js`, `central-customers.test.js`, `console-api.test.js`.

## Inventar-Tiefe ab Agent 2.9 (Paket rp-agent29, 2026-10-05)

- **Block `hardware`** im Vollinventar (Formatversion 4, Felder und Quellen in `agent/README.md` §2.9): `lib/hardware-inventory.js`
  `normalizeHardware` prüft ablehnend/begrenzend VOR dem Speichern (kein Objekt oder > 256 KB → nur der Block verworfen; Feld für
  Feld Typen, Bereiche, Aufzählungen, IP/MAC/GUID/Datum, Listen gekürzt, unbekannte Schlüssel weg). Im Eingang (`agent-api.js`)
  ersetzt die bereinigte Form auch den Block im Rohinventar.
- **Speicher** (Migration **080**): `rmm_device_hardware (agent_id PK → rmm_agents CASCADE, data jsonb, collected_at, received_at)`,
  je Agent der letzte Stand; ein Inventar ohne Block (Agent < 2.9) lässt ihn stehen. `lib/hardware-store.js`.
- **Lesen**: `GET /api/rmm/customers/:id/hardware/agents/:agentId` (`lib/hardware-routes.js`, `rmm.view`, Kundenbindung in SQL →
  404) liefert `{ reported, notReported, agentVersion, minAgent, collectedAt, purchaseDate, age, hardware }`; `age` = geschätztes
  Alter aus BIOS-Datum bzw. Monitor-Baujahr nur ohne `anschaffungsdatum` (Berichte und Suche zählen weiter nur das Datum).
- **Oberfläche** `public/hardware-ui.js`: Geräteseite › Details › Hardware und BIOS, Laufwerke, Netzwerkadapter und der Unterpunkt
  `system` „Betriebssystem und Software“ (Agent + `rmm.view`).
- **Gruppen** `device-groups.js`: `hw.tpm` (bereit | nicht bereit | vorhanden | fehlt), `hw.secureBoot`, `hw.entra` (entra | hybrid |
  registriert | keine), `hw.batteryHealth`, `hw.cpuName`, `sw.officeVersion` — `rmm-monitor.loadSnapshots` liest nur diese Pfade.
- **Checks** `checks.js`: `tpm_missing`, `secureboot_off`, `battery_health_below` (`hardware: true`, gezählt je Inventar über
  `sampleAt = collected_at`, nie gemeldet → kein Urteil, älter als 3 Tage → unbekannt; Vorgabe-Schwelle 1 statt 3 in
  `rmm-routes.js checkBody` und im Formular) und `bitlocker_off` (Messwerte).
- **Grundschutz** `lib/compliance.js`: 17 Regelarten — neu `tpm_ready` (TPM ≥ 2.0 und bereit) und `secure_boot_on`, ohne Block
  unbekannt mit `hint: "agent29"`; `loadPictures` liest `tpm`, `secureBoot`, `bios`, `notes` aus `rmm_device_hardware`.
- **Compliance-Bericht** `rmm-report.js`: Kriterien `tpm`, `secureBoot` (ok | warn | unknown — nie fail), Entra ID als Angabe und
  CSV-Spalte. **Zeitleiste** `lib/device-events.js`: `hardware.changed` für Speicherriegel, Platten, Monitore (Fingerabdrücke im
  `event_inventory_state`, Monitore nicht bei Notebooks, höchstens 10 je Inventar; Platten an USB/SD/MMC/1394 und eingehängte
  VHDs zählen nicht, eine leere Monitorliste lässt den gemerkten Stand stehen).
- Demo: `seed-demo-rmm.js demoHardware`/`seedHardwareForCustomer`, Nachzug `seed-demo.js runHardware` (Marke `rmm_demo_hardware`).
- Tests: `lib/hardware-inventory.test.js`, `hardware-ui.test.js`, Ergänzungen in `lib/device-events.test.js`, `device-groups.test.js`,
  `checks.test.js`, `check-engine.test.js`, `lib/compliance.test.js`, `software-network.test.js`, `seed-demo-rmm.test.js`; DB:
  `agent-api.test.js`, `lib/device-detail-routes-db.test.js`, `lib/compliance-db.test.js`, `check-engine-db.test.js`.

## Grundschutz: Soll-Vorgaben, Abweichungen, Nachweis (Paket G2, 2026-10-02)

- **Regeln** (Migration 067) `rmm_policy_rules (policy_id → rmm_policies, kind, config jsonb, severity low|medium|high, active,
  updated_by, created_at, updated_at, UNIQUE(policy_id, kind))` — an denselben Ebenen wie die Einstellungen (keine zweite
  Richtlinienwelt). Je Regelart gewinnt die genaueste Ebene (`lib/compliance.js effectiveRules`), eine abgeschaltete Zeile nimmt die
  Vorgabe von oben zurück; `config.applies_to` all | servers | workstations (Geräterolle). Schreiben nur über `PUT /api/rmm/policies`
  mit `rules` (Recht `rmm.policies.edit`, eine Transaktion mit den Einstellungen, ablehnend geprüft: Muster ≤ 200 Zeichen, ≤ 10 `*`,
  Listen ≤ 100, Zahlenbereiche; Änderungen im Kundenprotokoll); eine Ebene ohne Einstellungen bleibt, solange sie Vorgaben hat.
- **Vergleich** `lib/compliance.js` (rein): 15 Regelarten → `{ state: ok | deviation | unknown, detail: { text, items?, hint? } }`
  aus dem Gerätebild (Software, Updates, Messwerte, Virenschutz-Überwachung, Backup-Überwachung, Sicherheitsblock). Muster ohne
  Regex (Anfang/Ende/Teile), µ/μ als u; Versionen segmentweise numerisch (`rmm-overview-text.compareVersions`). Stand älter als
  30 Tage → unbekannt. Felder ab Agent 2.8 ohne Block → unbekannt mit `hint: "agent28"`; Ersatzquellen: Manipulationsschutz und
  Firewall-Profile aus `rmm_av_agents`, Firewall auch aus `rmm_device_metrics.firewall_ok`.
- **Abgleich** `lib/compliance-store.js`: `rmm_compliance (agent_id, rule_id, state, detail, first_at, last_at, UNIQUE)`. Upsert,
  `first_at` bleibt bei gleichem Zustand; nicht mehr geltende Zeilen fallen weg. Takt: `createDailyJob` (05:45 Berlin, beim Start
  einmal), `createAgentQueue` (nach Inventar und SOFTWARE_LIST, gebündelt), `createRecheck` (nach Regeländerung; Global/Rolle alle,
  sonst je Kunde). Advisory-Lock je Lauf.
- **Ereignis** `policy.deviation` (`lib/doku-events.js policyDeviation`, `data: { device, rule, kind, severity, detail? }`): nur beim
  Wechsel eines bestehenden Paares in eine Abweichung mit Schwere hoch, nicht wenn die Regel seit dem letzten Abgleich geändert wurde,
  nie für Demo-Kunden; in der Transaktion des Abgleichs.
- **Sicherheitsblock** des Inventars (`security`, Feldnamen `docs/rmm/grundschutz-felder.md`): `compliance.normalizeSecurity`
  (Feld für Feld, Unbekanntes fällt weg) → `rmm_device_security (agent_id, data, collected_at, received_at)`.
- **Lesen** (`lib/compliance-routes.js`, alles `rmm.view`): `GET /api/rmm/grundschutz/overview`, `/api/rmm/customers/:id/grundschutz`,
  `/api/rmm/customers/:id/grundschutz/agents/:agentId` (Agent muss zum Kunden gehören, sonst 404),
  `/api/rmm/customers/:id/grundschutz.pdf` (`lib/grundschutz-pdf.js`, PDF-Hilfen wie der Monatsbericht, Verlauf `export`, 409 ohne
  Vorgabe). Summary-Fan-out: Kachel „Grundschutz“ (`value` „87 % · 2 Abweichungen hoch“) und Feld `grundschutz`; Attention
  `doku:grundschutz-verboten:<kunde>:<tag>` „n Geräte mit verbotener Software“ (warning, Deep-Link `/grundschutz`). Monatsbericht:
  `buildMonthlyReport().grundschutz` (Abschnitt im RMM-PDF), Kundenbericht `summarize().grundschutz` (tickets). Gesundheitsscore:
  Abzüge aus `scoreInputs` (verbotene Software −15, Pflicht-Software −10, Verschlüsselung −10). Ausgenommene Geräte zählen nicht.
- Oberfläche `public/grundschutz-ui.js` (Karte Geräteseite, Abschnitt Kunde › RMM-Einstellungen `?abschnitt=grundschutz`, Karte
  RMM-Dashboard, Reiter „Soll-Vorgaben“ in `rmmEditPolicyLayer`).
- Demo: `seed-demo-rmm.js GRUNDSCHUTZ` (Vorlage an der Musterbau-Kundenrichtlinie, AnyDesk auf PC-VOGEL, PC-WEBER ohne BitLocker),
  Nachzug `seed-demo.js runGrundschutz` (Marke `rmm_demo_grundschutz`, danach Abgleich ohne Ereignis).
- Tests: `lib/compliance.test.js`, `lib/compliance-db.test.js` und `grundschutz-routes-db.test.js` (`TEST_DB=1`),
  `grundschutz-ui.test.js`, `server-wiring.test.js`, `lib/health-score.test.js`, `rmm-monthly-report-routes.test.js`.

## Wartung-Delta: Wochenserien, Patches ins Fenster, Score ohne Fensterzeiten (Paket G1, 2026-10-02)

Der Wartungsmodus (R6, Migration 038, `lib/maintenance.js`) bleibt **einer**: eine Tabelle `rmm_maintenance`, und
`ACTIVE_SQL` / `DEVICE_IN_MAINTENANCE_SQL` entscheiden weiter allein, wann ein Gerät in Wartung steht (Check-Lauf,
Benachrichtigung, Lagebild, Patch-Engine, Gesundheitsscore). Das Delta (Migration **066**, `066_rmm_maintenance_series.sql`)
ergänzt nur Spalten und einen Minutentakt:

- **Spalten**: `recurrence jsonb`, `series_id uuid`, `prefer_patching bool` (Vorgabe false), `started_event_at` /
  `ended_event_at` (Marken für die Ereignisse). Indizes: genau eine Serienzeile je `series_id`, `UNIQUE (series_id, starts_at)` für
  konkrete Zeilen (Teilindizes), CHECK `recurrence IS NULL OR series_id IS NOT NULL`. Rein additiv, mehrfach ausführbar; laufende und
  vergangene Fenster bekommen ihre Marken rückwirkend (keine nachträglichen Ereignisse).
- **Serienzeile**: eine Zeile mit `recurrence` ({ weekdays [1..7], start_time "HH:MM", duration_min, tz "Europe/Berlin", until
  "JJJJ-MM-TT" | null }) **ist** die Serie und **kein Fenster**: `ACTIVE_SQL`, `windowsForDevices`, `preferredWindows`,
  `longWindows` schließen sie über `recurrence IS NULL` aus; ihre Spalten `starts_at` / `ends_at` sind Buchführung (Beginn der
  Gültigkeit; `ends_at` = Beginn + Dauer nur wegen NOT NULL/CHECK), sodass eine vergessene Abfrage höchstens ein Fenster lang
  stumm schaltete. Ihre **Termine** sind gewöhnliche Zeilen (`recurrence NULL`, gleiche `series_id`) — die Instanz-Tabelle gibt es
  nicht. Wer `rmm_maintenance` direkt abfragt, nimmt `ACTIVE_SQL` (RMM-Verwaltung und Offboarding wurden darauf umgestellt).
- **`lib/maintenance-series.js`** (rein oben, Datenbank unten): `validateRecurrence` (Wochentage 1–7, HH:MM, Dauer 5 min bis 24 h,
  nur Europe/Berlin, Enddatum nicht vor heute in Berlin, keine Serie, die die ganze Woche abdeckt), `nextOccurrences(rec, from, to,
  {notBefore})` (Überlappung mit `[from, to)`, Kalendertage in Ortszeit über die Berliner Helfer aus `job-schedule.js`: eine nicht
  vorhandene Startzeit am Umstellungstag im März rückt hinter die Umstellung, die doppelte Stunde im Oktober gilt beim zweiten Durchgang;
  die Dauer bleibt), `describeRecurrence` (Klartext), `createSeries`, `materialize` (idempotent, 7 Tage voraus, nie rückwirkend vor
  `starts_at` der Serie, Kunden im Papierkorb und beendete Serien still, kaputte Serienzeile wird gemeldet und übersprungen; das
  Anlegen (`insertTerms`) prüft in derselben Anweisung mit `FOR SHARE`, dass die Serienzeile noch besteht und nicht beendet ist —
  ein gleichzeitiges Beenden/Löschen wartet darauf und räumt danach mit weg, es bleiben keine verwaisten künftigen Termine),
  `endSeries` (`ended_at`, noch nicht begonnene Termine weg, der laufende bleibt), `deleteSeries` (erst die Serienzeile, dann die
  künftigen Termine), `updateSeries` (Enddatum,
  `prefer_patching`, Grund; wirkt auf nicht beendete Termine), `emitTransitions`, `tick` (Advisory-Lock 7774).
- **Takt** `server.js` `runMaintenanceSeries`: alle 60 s (und 20 s nach dem Start, erst nach den Migrationen).
- **Routen** (`rmm-routes.js`): `GET /api/rmm/maintenance` liefert je Zeile `state` (`{key, word, sign, tone}`: aktiv ‖ · geplant ○ ·
  Serie ↻ · beendet ✓), `recurrence_text`, `series_master_id`; `POST` nimmt `recurrence` und `preferPatching` (Serie: eine je Gerät bei
  `deviceIds`, alles oder nichts, Rückgabe mit `series: true` und `text`); `POST …/:id/end` beendet auch Serien; `PATCH …/:id` und
  `DELETE …/:id` nur für Serien. Rechte wie bisher (`rmm.view` lesen, `rmm.alerts.ack` ändern); Audit `maintenance-series-created` /
  `-ended` / `-updated` / `-deleted`. `DELETE` steht in der Ausnahmeliste der Löschrechte (RMM-Recht an der Route).
- **Patches bevorzugt** (`patches.js chooseInstallWindow`, `patch-engine.js tick`): ein laufendes bevorzugtes Fenster ist das
  Installationsfenster (der Befehl verfällt mit seinem Ende; Neustart nach `rebootPolicy`, bei „im Wartungsfenster“ also im Fenster);
  ein kommendes lässt den Lauf warten, wenn es innerhalb der **Ring-Frist** beginnt — Fälligkeit des Updates (`ringReadyAt`) plus
  `PREFER_GRACE_DAYS` (7). Sonst wie bisher. Freigabe, Halte, Beobachtungszeit und Gesundheits-Tor bleiben unberührt; ein Fehler bei
  der Abfrage der Fenster lässt die Installation wie bisher laufen. `tick()` liefert zusätzlich `waiting`.
- **Gesundheitsscore** (`lib/health-score-store.js offlineShare`): Stunden, die ein Wartungsfenster berühren, zählen beim Offline-Anteil
  der letzten 7 Tage weder als erwartet noch als online (`windowsForDevices`); bleiben unter 24 erwartete Stunden oder wurde nur im
  Fenster gemessen, gibt es keine Aussage.
- **Ereignisse** `maintenance.started` / `maintenance.ended` (Katalog `customers/client/stack-events.js` und die neun Kopien;
  `lib/doku-events.js maintenanceStarted/-Ended`): genau einmal je Fenster (Marke und Ereignis in einer Transaktion, atomar
  beansprucht), Betreff Gerät / Standort / Kunde, `data: { scope, target, until, reason?, series?, patches?, early? }`; Demo-Kunden melden
  nie. **Attention** `doku:maintenance-long:<id>` „Dauerwartung prüfen“ (Art `pruefung`, warning): aktive Einzelfenster über 7 Tage,
  Serien nie; der Grund (freier Text) steht nicht im Eintrag.
- **Oberfläche**: `public/maintenance-ui.js` (rein, `maintenance-ui.test.js`) und `public/rmm-worklist-ui.js`: Dialog (Wann einmalig /
  wöchentlich, Wochentage als `label.check`, Beginn, Dauer, Bis, Schalter „Patches bevorzugt“ als `label.switch-line`), Liste mit
  Zustandswort und Zeilenmenü (Serie bearbeiten / beenden / löschen), Geräteseite: „Wartung jetzt (2 h)“ (`stackDialog.prompt` für den
  Grund) in Aktionen und Wartungskarte; RMM-Verwaltung nennt die Serien. Die Hinweisleiste „In Wartung bis …“ und der Zähler „Im
  Wartungsmodus“ (Gerätegesundheit im Lagebild) gab es schon und rechnen über `ACTIVE_SQL`.
- Demo: `seed-demo-rmm.js MAINTENANCE_DELTA` (Musterbau: Serie Sonntag 02:00–05:00 für Zentrale Ulm mit „Patches bevorzugt“, drei
  vergangene und die kommenden Termine; PC-VOGEL mit laufendem „Wartung jetzt“), Nachzug `seed-demo.js runMaintenance` (Marke
  `rmm_demo_maintenance`).
- Aufbewahrung (`retention.js`): abgeschlossene Fenster und Termine 400 Tage; Serienzeilen erst 400 Tage nach Ende bzw. Enddatum der Serie.
- Tests: `lib/maintenance-series.test.js` (Prüfung, Termine inkl. Sommer-/Winterzeit 2026 und 2027, Enddatum, Mitternacht),
  `lib/maintenance.test.js`, `maintenance-ui.test.js`, `patches.test.js`, `lib/health-score-store.test.js`, `lib/doku-events.test.js`;
  `TEST_DB=1`: `lib/maintenance-series-db.test.js` (Migration auf Bestand, Idempotenz, Beenden/Löschen/Ändern, Takt und Ereignisse, Fund
  des Virenschutzes im Serienfenster → Alarm und Ticket, Demo-Nachzug), `maintenance-routes-db.test.js`, `patch-window-db.test.js`,
  `lib/health-score-db.test.js`, `offboarding-db.test.js`, `rmm-worklist-db.test.js` (unverändert grün).

## Köderdateien und Grundschutz mit Agent 2.8 (Paket H4 „Grundschutz-2“, 2026-10-02)

- **Richtlinie**: Gruppe „Köderdateien“ in `policies.js` — `canaryEnabled` (Vorgabe aus), `canaryAction` alert|isolate,
  `canaryCount` 1–6, `canaryPaths` (Typ `pathlist`, ≤ 10, lokal oder `%VARIABLE%`, keine Freigaben/Platzhalter/`..`),
  `canaryIsolateDelaySeconds` 0–900, `canaryAllowHosts` (Typ `hostlist`, ≤ 10), `canaryDeadmanHours` 0–168. Grenzen gleich
  `CanaryConfig` im Agenten (`lib/canary.js`, Wächter `scripts/test/canary-agent-parity.test.js`). Nicht `agent: true`:
  `agentView` hängt EINEN Block `canary: {enabled, action, count, paths, isolateDelaySeconds, allowHosts, deadmanHours}` an;
  `allowHosts` = `lib/incidents.js allowHosts(env)` (eigener Server, `REMOTE_HOST`, `INCIDENT_ALLOW_HOSTS`) + Richtlinie, ≤ 10.
- **Meldung** `POST /api/agent/v1/help` mit `kind: "canary"` (`agent-extras.js`, eigener Zähler `canary` 30/min): auch Quarantäne,
  „wartet auf Freigabe“ und ohne Doku-Gerät; `lib/canary-store.js ingest` in EINER Transaktion (Advisory-Lock je Agent):
  Treffer `rmm_canary_hits` (Migration 076), Vorfall `incidents.openForAgent` (offener des Geräts bzw. des Agenten ohne Gerät,
  sonst neu: ransomware, Automatik angehalten, `opened_by` „Agent (Köderdatei)“), Isolierung `incidents.applyAgentIsolation`
  (isolated/skipped → isoliert, failed → gescheitert, pending → beauftragt, aborted nimmt „beauftragt“ zurück), Alarm
  `rmm_alerts.kind 'incident'` kritisch, `ticket_external_id canary:agent:<id>`, höchstens ein offener je Agent (nachgeführt).
  Ereignis `rmm.canary_triggered` `{ device, file, event, hits, isolation, process? }` bei neuem Alarm und Wechsel auf
  isoliert/gescheitert, nie Demo. Danach im Hintergrund (`afterIngest`): Verlauf `canary-triggered`, `incidents.pauseAutomation`,
  Ticket über `alertTickets.send` (Regel inherit, kein zweites `alarm.raised`). Antwort an den Agenten nur `{ ok: true }`; scheitert
  die Transaktion, 503 (der Agent wiederholt eine Stunde lang minütlich).
- **Vorfall**: `agentOf` fällt ohne Gerät auf `agent_id` zurück (Aufheben vom Server); Zeitleiste mit Quelle `canary`
  (`canary-store.hitsForIncident`); Abschluss schließt auch Köder-Alarme, die über Treffer am Vorfall hängen; `rmm-routes.js`
  findet den Vorfall eines Köder-Alarms auch über die Treffer.
- **Lesen** `lib/canary-routes.js` (`rmm.view`): `GET /api/rmm/customers/:id/canary?deviceId=|agentId=` (Gerät bzw. Agent ohne Gerät
  muss zum Kunden gehören, sonst 404) → Richtlinie mit Herkunft, Agent-Version (≥ 2.8.0), Treffer 30 Tage, offener Vorfall.
  Oberfläche `public/canary-ui.js` (Karte unter dem Grundschutz, nur wenn an oder Treffer), Zeitleisten-Wörter in
  `rmm-incident-ui.js`, Editor-Typen `pathlist`/`hostlist` in `rmm-tools-ui.js`. Attention: offene Köder-Alarme mit Wirkungstext
  und Sprung zum Gerät (`central-customers.js`).
- **Grundschutz mit Agent 2.8**: Abgleich mit dem gebauten Agenten — Feldnamen identisch; `screen_lock_minutes: null` bei gemeldetem
  Block = Abweichung (keine Vorgabe), andere `null` = unbekannt mit Grund (`compliance.securityGate`), kein „ab Agent 2.8“ mehr.
- Aufbewahrung: `rmm_canary_hits` 365 Tage nach Empfang, solange kein Vorfall offen ist bzw. bis ein Jahr nach dessen Abschluss.
- Demo: Musterbau-Kundenrichtlinie mit Köderdateien an (nur melden, `seed-demo-rmm.js ensureCanaryDemo`); Treffer werden nie erfunden.
- Tests: `lib/canary.test.js`, `canary-ui.test.js`, `policies.test.js`, `lib/compliance.test.js`; `TEST_DB=1`: `canary-db.test.js`,
  `grundschutz-routes-db.test.js` („Agent 2.8: Beispiel-Upload …“); Wurzel: `scripts/test/canary-agent-parity.test.js`.

## Nachbesserung Welle H: Rechte der Geräteseite, Signierschlüssel-Seite, Befehl-Hinweis (2026-10-02)

- **Geräteseite ohne `rmm.view`**: `GET /api/general-devices/:id/detail` (seit der Nachbesserung `lib/device-detail-routes.js`, vorher
  inline in `server.js`) liefert Messwerte (`metrics`: Prozessor, Speicher, Laufwerke, Defender, Firewall, BitLocker, Neustart,
  angemeldeter Benutzer), offene Alarme (`alerts`) und im Verlauf (`audit`) alles, was Befehle, Agenten, Alarme und Wartung mit
  `device_id` anhängen, nur mit dem Recht. Ohne: `metrics: null`, `alerts: []`, nur die Änderungen an den Feldern des Geräts; die
  Abfragen auf `rmm_device_metrics`/`rmm_alerts` laufen gar nicht. Seit dem Review Welle I ebenso `agent` (Kopf: Rechnername,
  Version, Kontakt, Freigabe, Quarantäne) und `liveInventory` (`rmm_inventory_uploads`): ohne Recht `null`, keine Abfrage — wie die
  Scan-Seite; der Kopf zeigt dann „– Zustand nur mit RMM-Recht“ (`dpHealth`), nie „ohne Agent“ oder die Karte „Kein Agent“. Die
  Doku-Felder und die Vorschläge zur Datenpflege bleiben. Der Verlauf kommt aus `lib/device-audit.js` (`sql`/`params`/`rows`, ohne Recht ohne den
  `device_id`-Zweig), auch für die Scan-Seite (`lib/scan-routes.js`). Oberfläche (`public/device-page-ui.js`): Reiter **Alarme** und
  Details › **Laufwerke** brauchen `rmm` (Tabellenmodell `need`), `dpLoadDevice` übernimmt ohne Recht nie Messwerte/Alarme, die linke
  Spalte zeigt dann nur das Netzwerk aus der Dokumentation, `dpAlarmsCardHtml` bleibt leer — nie ein „Keine offenen Alarme“, das nur das
  fehlende Recht verdeckt.
- **Signierschlüssel ohne `rmm.script.run`**: `renderSigningKeys` fragt ohne das Recht nicht (Leerzustand `noRightHtml`, kein 403); der
  Seitenleisten-Eintrag fehlte ohnehin. Der Start der Oberfläche reicht das Versprechen von `route()` nicht mehr weiter
  (`.then(() => { route(); })`): `dispatchRoute` fängt den Fehler schon, vorher stand beim Direktaufruf einer 403/404-Seite zusätzlich
  „Uncaught (in promise)“ in der Konsole.
- **Hochladen der Vertrauensliste**: die unsignierte Exportdatei (`rp_id` + `keys`, keine Hülle, kein `sig`) wird in
  `signing-routes.js` (`isUnsignedExport`) mit „Die Datei ist nicht signiert – erst mit sign-trustlist.mjs signieren …“ abgelehnt; die
  Prüfung in `lib/signing.js`/`webauthn-verify.js` bleibt unverändert, alle anderen Fehler bleiben wortgleich.
- **Befehl anlegen (Modus warnen)**: `rmmRun` (rmm-tools-ui.js) und „Skript ausführen“ legen den Befehl ohne `wait` an; der Hinweis
  „Unsigniert gesendet …“ kommt mit der sofortigen Antwort, gewartet wird über `GET /api/commands/:id?wait=25` (gleiche Gesamtwartezeit).
  Die Routen warten weiter nur auf Wunsch (`wait`), die Zustell-Logik ist unberührt.
- **Köderkarte** bei Agent vor 2.8: neutral „– Köder erst ab Agent 2.8“ statt „✓ keine Auslösung“. **Handy**: die Richtlinien-Tabellen
  tragen `data-card="title"` an der Zelle „Einstellung“; `shared/tokens.css` (Handy-Block) gibt der Titelrolle `min-width: 1px`, damit
  eine Titelzeile ohne `status` nicht auf 0 px schrumpft.
- **Kachel „doku Befehlswarteschlange“ (status)**: `GET /metrics` (`commands_queued`, `commands_oldest_queued_seconds`) rechnet in
  `lib/queue-metrics.js`: nur Status `queued`, nur innerhalb der Gültigkeit (`expires_at`), nicht an Agenten von Demo-Kunden
  (`lib/demo-customers.js`, Marke im Prüfprotokoll). Die erfundenen Agenten holen nie ab, der Seed gibt Jobläufen acht Stunden
  Gültigkeit — die kleine Kachel stand deshalb dauerhaft auf „gestört“. Der Aufräumlauf `rmm-monitor.js expireStaleCommands`
  (jede Minute, alle Kunden, auch Demo) setzt abgelaufene Befehle auf „abgelaufen“. Ein `not_before`-Vorlauf (Massen-Neustart)
  zählt weiter als wartend.
- **Statuswörter und Kontrast**: `--ok`/`--warn` (hell) und `--accent` (dunkel) in `shared/tokens.css` um wenige Stufen
  nachgezogen, weil „erledigt“/„wartet“ auf der getönten Fläche `--surface-2` und „Warnung“ in der eigenen 18-%-Pille unter
  4,5:1 lagen; `scripts/test/status-contrast.test.js` rechnet nach (Eichung an den Messwerten).
- Tests: `lib/device-detail-routes.test.js` (+ `…-db.test.js`), `test/device-sections-rmm.test.js`, `signing-ui.test.js`,
  `signing-routes.test.js`, `test/rmm-run-notice.test.js`, `canary-ui.test.js`, `test/policy-cards-phone.test.js`,
  `lib/queue-metrics.test.js` (+ `…-db.test.js`); Wurzel: `scripts/test/policy-cards-phone.test.js`,
  `scripts/test/status-contrast.test.js`.

## Nachbesserung Welle J: Handy-Karten, Gerätekopf, Aufmerksamkeit, Aktivitäten (Paket Q4, 2026-10-02)

- **Kartenzellen mit gemischtem Inhalt**: eine Zelle einer Kartentabelle (`.is-cards`, Handy) ist eine Flex-Zeile Beschriftung | Inhalt
  (`shared/tokens.css` 7c); loser Text neben Elementen wird darin zu mehreren Spalten und schrumpft Buchstabe für Buchstabe. Der Inhalt
  steht deshalb in EINEM Hüllelement, `cardCellHtml` (`public/rmm-tools-ui.js`, neben `rmmStatusBadge`): Richtlinie (Kunde: „Woher“,
  „Weicht ab“ bei Standorten und Geräten; Gerät: „Woher“; RMM › Richtlinien: „Art“, „Ändert“), Datensicherung (Jobs, Sicherungsprogramme),
  Virenschutz, Software-Updates (Pakete, Geräte, Verlauf). Titelrollen (`data-card="title|status|meta"`) und die Zelle mit
  `.row-link` sind Block und brauchen sie nicht. Wächter: `test/card-cells.test.js` rendert diese Tabellenbauer mit den echten
  Funktionen und zählt je beschriftete Zelle die Knoten auf oberster Ebene; `test/policy-cards-phone.test.js` prüft die Vorlagen in den
  Closures, die sich nicht aufrufen lassen. Weitere Tabellenbauer mit Text neben Elementen (z. B. `rmm-software-ui.js`,
  `rmm-worklist-ui.js`) tragen noch keine Hülle – sie stapeln nur bei langem Inhalt; neue Bauer gehören in `RENDERERS` des Wächters.
- **Gerätekopf ohne `rmm.view`** (`dpHeadHtml`): kein Verbindungsabschnitt, nur „– Zustand nur mit RMM-Recht“, Typ · Standort · IP bleiben.
- **Aufmerksamkeit „n Geräte nicht abgleichbar (Fernsteuerung)“** (`central-customers.js` `buildAttention`): ein ENTZOGENER oder
  ABGEMELDETER Agent (`status` `revoked`/`disabled` oder `retired_at`, dieselbe Grenze wie die Zeilen „Agent ohne Gerät“ der Geräteliste)
  ohne Geräteeintrag zählt nicht (steht in keiner Liste, Aufräumlauf schließt nach 7 Tagen); ein aktiver Agent ohne Geräteeintrag zählt
  weiter, sein Name trägt „(Agent ohne Geräteeintrag)“, der Text „… davon n Agent(en) ohne Geräteeintrag“; sind alle Betroffenen so
  einer, führt der Link auf `/ohne-geraet` (Geräteliste mit dem Filter „Agent ohne Gerät“) statt auf die leere gefilterte Liste.
- **Verlauf eines Geräts**: `auditDetailText` (`lib/rmm-overview-text.js`, neben `auditActionHeading`) übersetzt die Details —
  Abgleich mit dem Agenten (`suggestion-accepted/-ignored`, `auto-sync`: „feld: „alt" → „neu"“), Import-Abgleich („Import-Abgleich
  (…): feld: …“) und aufgedeckte Kennwörter („Passwort (tabelle.spalte) von …“) — mit den Beschriftungen der Feldkarte
  (`device-match.js` `IMPORT_FIELDS`). Felder mit Zugangsdaten nie mit Wert („Zugangsdaten geändert“), unbekannte Felder „Angabe
  geändert“. Benutzt von `lib/device-detail-routes.js`, `lib/scan-routes.js` und `auditActivity` (Feed der Aktivitäten).
- **Kachel „Geräte“ im Cockpit** (`buildSummary`): `value`/`severity` sind die freie Fassung (nur abgelaufene Garantie), `withPerm`
  (`rmmVariant`) die für `rmm.view` (offene RMM-Alarme zählen mit). Der Kundenstamm wählt je Aufrufer (siehe oben, Schnittstellen).
- Tests: `test/card-cells.test.js`, `test/policy-cards-phone.test.js`, `test/device-head-no-rmm.test.js`, `audit-detail.test.js`,
  `console-api.test.js`, `central-customers.test.js`, `attention-perm.test.js`; `TEST_DB=1`: `central-db.test.js`,
  `lib/device-detail-routes-db.test.js`; customers: `test/cockpit-with-perm.test.js`, `cockpit-rmm-filter.test.js`,
  `console-rmm-perm.test.js`, `kpi.test.js`; Wurzel: `scripts/test/status-contrast.test.js`, `scripts/test/policy-cards-phone.test.js`.

## Kundenseite: eine Reiterreihe, Überblick nach Gewicht, Kabelverlauf (2026-12-23)

Anlass: Beim ersten echten Kunden ohne Agent waren die vorderen Reiter leer (Patching, Software, Alarme), Netzwerk und Schränke
lagen in einer zweiten Reihe, der Überblick begann mit Patchfeldern, und der Verlauf nannte bei Kabeln keinen Anschluss.

- **Reiter** (`public/nav-map.js` `CUSTOMER_TABS`, rein, `nav-map.test.js`): eine Reihe. `section` = Abschnitt der Seite
  `#/kunden/:id/it-doku?tab=<section>` (Adressen unverändert, `itDokuTab()` kennt auch die deutschen Schlüssel und `notes`),
  `needs: "agent" | "alarm"` blendet aus, was es beim Kunden nicht gibt (`agenten` aus `/api/customers/:id/tab-counts`; fehlt die
  Zahl, fällt nichts weg, der offene Reiter bleibt immer), `group` fasst Patching und Software zu „RMM ▾“ zusammen. Was nicht in die
  Breite passt, wandert in der Reihenfolge `TAB_DROP_ORDER` nach „Weitere ▾“ (`fitCustomerTabs`); am Handy wischt die Reihe.
  **Tickets** führt direkt in den Service Desk, „Neues Ticket“ steht im Mehr-Menü.
- **Kopf**: Hauptknopf und Werkzeuge jedes Reiters kommen aus `customerSlotHtml`/`setItDokuTabActions` in den einen Kundenkopf, auch
  bei der Geräteliste (`dtHeadActionsHtml`). Notiz und „Bearbeiten“ stehen nur im Überblick, sonst „Kunde bearbeiten“ im Mehr-Menü.
- **Überblick** (`customer-overview-ui.js`, Karten `customer-facts-ui.js`): ohne Agent oder ohne Recht (`docuFirst`) Netzwerk und Schränke |
  Geräte | Dokumentation, Läuft ab, Letzte Änderungen; mit Agent Geräte | Zustand | Netzwerk … Ausgeführte Aktionen. Felder und
  Kopierknopf der Karte Netzwerk kommen aus `NETWORK_OVERVIEW_LAYOUT` (`copy`, `short`) und `networkValueHtml` wie im Reiter
  Netzwerk; `&open=bearbeiten` öffnet dort gleich das Formular. Gleicher Zustand sortiert nach `kindRank` (`device-table-ui.js`):
  Server und Netzwerk zuerst, Patchfelder und Fachböden zuletzt.
- **Kabel im Verlauf** (`lib/cable-log.js`): jede Route, die ein Kabel steckt, trennt, umsteckt oder ändert, schreibt
  „<Gerät> Port 7 ↔ <Gerät> SFP 2“ als Namen und „Schrank X“ bzw. „Schränke X und Y“ in die Einzelheiten; derselbe Name steht im
  Papierkorb. `auditActivity` (`lib/rmm-overview-text.js`) macht daraus „Kabel gesteckt: …“ und gibt `sub` mit (`cable.*`,
  `import.<typ>.<handlung>`); `groupActivityRows` (`rmm-overview-ui.js`) fasst gleiche `sub` je Tag und Person zu einem Eintrag
  zusammen. Einträge von vorher bleiben, wie sie sind (ohne Anschluss). Im Schrank öffnet Mehr → „Änderungen in diesem Schrank“ den
  Änderungsverlauf mit dem Schranknamen als Suche.
- **Geräte ohne Agent**: die Tabelle zeigt `docuColumns` und `SEGMENTS_DOCU` statt leerer RMM-Spalten; die Geräteseite zeigt die
  Dokumentation im Überblick (`dpRenderDocuOverview`) und faltet leere Karten zu einer Zeile.
- **Listen**: überall `.list-toolbar.is-dense` und `.data-table.is-dense` im `.table-wrap.is-framed`; mehrere Filter tragen am Handy
  `data-filter-fold` (Playbook, Handy-Schicht). Lange Einleitungen faltet `page-head.js` `foldIntro` ab 170 Zeichen („Mehr dazu“).
- **Nichts gemessen ist kein „✓“**: sind bei Patching bzw. Software alle Zähler 0, steht „Keine Updates gemeldet …“ bzw. „Noch keine Angaben …“
  statt „✓ Keine ausstehenden Updates“.
- **Läuft ab** und die Zeile „Abläufe“ kommen aus `collectAblaufItems` (`assets-routes.js`), derselben Zusammenstellung wie `#/fristen`:
  Assets, Lizenzen, Zugänge, Microsoft 365, Garantien. `expiring` im Dashboard: `{ days, total, overdue, licensesSoon, items }`.
- **`?open=<id>` ohne Schreibrecht** öffnet keinen Bearbeiten-Dialog: Benutzer zeigen ihre Detailansicht, sonst bekommt die Zeile den Fokus.
- **VLANs** werden im Abschnitt „VLANs“ des Reiters Netzwerk angelegt, geändert und in den Papierkorb gelegt (`renderVlanSection`, Dialog
  `openRecordEditDialog` mit `VLAN_RECORD_TYPE`). Bis dahin führte „VLANs bearbeiten“ auf denselben Reiter zurück.
- **Papierkorb**: ein Eintrag im Mehr-Menü des Kunden, auf jedem Reiter (`customer-tabs-ui.js`); die Zahl lädt beim Öffnen des Menüs.
- **Gerät nur im Schrank** (`r<id>`, `renderRackDeviceFile`): dreispaltig wie die anderen Geräteseiten. `/api/devices/:id/detail` liefert im
  Verlauf auch die Kabel des Geräts (Name am Anfang oder nach „↔“, nur mit dem Schrank dieses Geräts).
- **Verlauf eines Schranks**: `cableLog.inRack` hängt „Schrank X“ an jeden Eintrag eines Schrankgeräts, auch bei Dosen, Strecken und beim
  Wiederherstellen (`trash.js` `rackPlace`). Der Änderungsverlauf sucht in Anführungszeichen genau diesen Begriff (`lib/audit-search.js`).
- Tests: `nav-map.test.js`, `customer-overview-ui.test.js`, `customer-facts-ui.test.js`, `lib/cable-log.test.js`,
  `rmm-overview-ui.test.js`, `user-nav-routes.test.js`, `user-nav-db.test.js`, `rack-patch-db.test.js`, `lib/audit-search.test.js`,
  `trash-db.test.js`, `shared/mobile.test.js`.

## Schrankansicht: eigene Gerätefronten, Netzwerk immer vorn, 3D-Schrank (2026-12-23)

Anlass: allgemeine Geräte waren leere Blenden mit Zahlenkästchen, und wer den Netzwerkstecker einer Firewall suchte, musste auf die
Rückseite. Vorgaben des Nutzers: gute Herstellerzeichnungen (Aruba, HP, STARFACE …) unverändert, Portplätze bleiben, große
Portnummern gehen vor Echtheit. Im Raum (2D) und auf dem Schrankblatt ändert sich nichts.

- **`public/racks-fronts.js`** (rein, `window.dokuRackFronts`, lädt vor `racks-library.js`): `lookFor(modell, typ)` wählt das Gesicht (`patch`,
  `server`, `nas`, `usv`, `pdu`, `guide`, `appliance`, `other`), `build({ look, heightU, widthMm, slots })` zeichnet die Platte aus
  denselben Bauteilen wie die Herstellermodelle und gibt die Portplätze zurück. Buchse 15 × 17,5 mm mit der Nummer darin. Gezeichnet
  wird nie ein Zustand: keine Lämpchen.
- **Netzwerk vorn**: `portsInFront(modell, platte)` für Herstellermodelle mit RJ45/SFP auf der Rückseite. Firewall und Router tauschen die Seiten
  samt Strom (`turned`, Haltewinkel bleiben vorn); NAS und USV rücken ihre Front zusammen und bekommen einen Anschlussblock
  (`withPortStrip`, schmale Tischgeräte unten), Strom bleibt hinten. Modelle mit Anschlüssen vorn bleiben dasselbe Objekt (Test vergleicht
  auf Gleichheit). Jeder umgesetzte Anschluss trägt seine Stelle in der Vorlage (`ix`): danach zählt und benennt `panelPorts` die Ports.
- **Am echten Gerät** (`builtPositions`): die unveränderte Lage für die geschätzte Kabellänge (`patchPortLocation`), den Raum
  (`racks-room.js`) und das Schrankblatt. Wer die Schrankansicht zeichnet oder die Seite eines Anschlusses sucht, nimmt `portPositions`.
- **`racks-library.js`** `portPositions(gerät)` liefert `panel`, `generic` (eigene Front), `look` und `tone` und zeichnet nur so viele Buchsen, wie
  das Gerät Anschlüsse hat. Platten sind zwischengespeichert (Map je Maße und Plätze, WeakMap je Modell).
- **Gleiche Zeichnung in 2D und 3D**: `racks-panel.js` malt die neuen Bauteile (`ln`, `scr`, `lab`, `sl`, `brush`, `ring`, `rk`, `blk`) als SVG und
  auf die Canvas-Textur. Farben sind Marken `--rack-*` und `--pn-*` in `styles.css`, hell und dunkel getrennt.
- **3D** (`racks-3d.js`): Schrankkörper mit Holmen, Deckel, Boden und Seitenwänden, die nur von innen zu sehen sind; Höheneinheiten auf dem Holm;
  Namensschilder links (`nameTags` in `racks-3d-layout.js`, dort auch die Kamera samt Platz für die Schilder). Im Raum fehlen
  Schilder und Schatten (`tags`, `floor`).
- **Kabel zeigen**: ein Zustand für 2D und 3D (`rackShownPurposes`, `rackHiddenSet()` in `racks-cables-ui.js`), ab Werk leer. Ein gewähltes Kabel
  ist immer zu sehen.
- **Dosennummer** im Beschriftungsstreifen (`.has-strip`), wenn sie mit mindestens 7 px hineinpasst (`patchMarkRear`), sonst das Zeichen.
- **Kabel in 3D** laufen zwischen Schiene und Holm (`POST_MM`, drei Spuren je Reihe). Im Raum-3D sind alle Kabel zu sehen, dort gibt es keine
  Schalter.
- **Druck** („Ansicht drucken“): die Marken `--rack-*` werden im Druck hell gesetzt, Papier bleibt weiß.
- Tests: `racks-fronts.test.js` (jedes Modell: Netzwerk vorn, auf der Platte, ohne Überlappung), `racks-library.test.js`,
  `racks-stage.test.js`, `racks-3d*.test.js`, `racks-cables.test.js`.

## Schrank: tauschen, prüfen, markieren, „Was hängt daran?“, Dose anschließen, Switch-Abgleich (2026-12-24)

Sechs Funktionen auf demselben Datenbestand (Patch-Graph aus `patchData`, `rack-patch-routes.js`). Jede hat ein reines Rechenmodul mit
`node --test` und eine Oberflächendatei daneben. Migration `202612240900_schrank_tausch_pruefung.sql`.

- **Markierungen** (`ports.mark` '' | reserviert | defekt, `mark_note`; `racks-marks-ui.js`, Regeln in `racks-patch.js`: `markOf`, `markText`,
  `isOpen`, `checkConnect`): `PUT /api/devices/:id/port-marks`. „Frei“ heißt überall `isOpen` (kein Kabel, nicht markiert) – neue Vorschläge
  nehmen diese Funktion, nicht `connByPort`. Stecken an einen defekten Anschluss ist ein Fehler, an einen reservierten ein 409 mit
  `needs_confirm` und danach eingelöst (`redeem`); das Rückgängig stellt die Reservierung über `op.marks` wieder her. Der Assistent bekommt
  den Zustand statt „frei“.
- **Gerät tauschen** (`racks-swap.js`, `racks-swap-ui.js`, `rack-swap-routes.js`, Tabelle `device_swaps`): `suggest` ordnet zu, `check` prüft auf
  beiden Seiten dasselbe, `stepsOf` schreibt die Umsteckliste als Text (das alte Gerät gibt es danach nicht mehr). `POST /api/devices/:id/swap` mit
  `plan: true` legt nur den Plan an (Schreibrecht), sonst wird in einer Transaktion getauscht: neues Gerät anlegen (`prepareDevice` und
  `insertDevice` aus `rack-routes.js`, das alte zählt nicht als belegt), Kabel, Dosen, Texte und Verknüpfungen umhängen, altes Gerät in den
  Papierkorb. `undo` in der Zeile hält fest, was wohin gewandert ist. `sig` je Anschluss (Kennung von Kabel und Dose beim Zuordnen):
  steckt dort inzwischen etwas anderes, gilt „nicht übernehmen“ nicht mehr (`unplaced`, 409 mit `outdated`). Sperrreihenfolge überall
  Schrank → altes Gerät → Tauschzeile → Anschlüsse (`lockOld`), wie beim Löschen eines Geräts. Ausführen, abschließen und zurücknehmen brauchen `doku.delete`
  (`lib/permission-gates.js`). `same_place`: folgt dem alten Gerät, wenn es bis zum Abschluss umzieht. Je Gerät höchstens ein Plan (Index).
  Adresse der Liste: `#/schrank/<id>?umstecken=<tausch>`.
- **Vor Ort prüfen** (`racks-check.js`, `racks-check-ui.js`, `rack-check-routes.js`, Tabelle `rack_checks`): `#/schrank/<id>?modus=pruefen`, am Handy
  die Liste allein. Antworten liegen als `results` (jsonb, je Port `{ r: ok | abw, note, by, at }`) an der Prüfung und werden serverseitig
  je Port zusammengeführt, damit zwei Leute gleichzeitig prüfen können: zurück kommen alle Antworten, `open_only` („Rest stimmt“) lässt
  Beantwortetes stehen, `seen` (Zeitpunkt der gesehenen Antwort) schützt die eines Kollegen, bis man sie gesehen hat (`kept`).
  Höchstens eine offene je Schrank, die letzten fünf bleiben. Die Prüfung ändert nie Kabel; offene Abweichungen stehen am Schrank,
  bis sie abgehakt sind, und ziehen beim Abschluss einer späteren Teilprüfung mit.
- **Was hängt daran?** (`racks-impact.js`, `racks-impact-ui.js`, ohne Server): Strom über eingetragene Stromkabel (die Freitext-Stromquelle steht
  getrennt als „nur beschriftet“), Netz als Suche vom Übergang ins Internet (Router, Firewall) aus. Management, HA/Cluster und Storage tragen kein Netz, außer das Gerät hat sonst kein Datenkabel.
- **Dose anschließen** (`racks-plug.js`, `racks-plug-ui.js`): `outletRows`, `targets` (eigener Schrank, Raum, Rest), `plannedPath`; gesteckt wird mit
  `patchRun` wie im Patch-Modus.
- **Switch-Abgleich** (`racks-portstatus.js`, `racks-portstatus-ui.js`): `GET /api/customers/:id/patch` liefert `port_status` nur mit
  `rmm.view`, aus `rmm_snmp_status.data.interfaces` der über `general_devices.linked_device_id` verknüpften Switches. `mapInterfaces` führt die Namen der Hersteller
  auf Portnummern zurück (logische Schnittstellen fallen weg, eigene 10G-Gruppe → SFP, ab 0 gezählte verschoben) und sagt bei Stapeln
  oder unklaren Namen, dass nichts zuzuordnen ist, statt zu raten. Neue Schreibweise: Fall in `racks-portstatus.test.js` ergänzen.
- **Papierkorb** (`trash.js`): ein getauschtes Gerät kommt nur über „Tausch zurücknehmen“ zurück, solange der Tausch besteht – auch wenn das
  neue selbst im Papierkorb liegt. Gerät und Schrank nehmen ihre Tausche (der Schrank auch Prüfungen) mit und bringen sie wieder; bei einer
  Kundenübernahme ziehen sie um (`customerIdHolders`). Der Platz wird wie beim Einbauen geprüft (`rackModel.slotConflict`, vorn und hinten
  getrennt, dazu die Schrankhöhe). Findet ein Kabel, eine Dose oder Strecke beim Wiederherstellen keinen Platz (Gegenstelle fehlt, belegt,
  reserviert), bekommt sie einen eigenen Eintrag (`keepInTrash`) statt mit dem des Geräts zu verschwinden. Verknüpfungen (`relations`)
  behalten beim Tauschen und Wiederherstellen ihre Kennung; daran findet das Zurücknehmen sie wieder.
- **PDF und Ausdrucke**: Schrank-PDF mit Markierungen, Prüfdatum und dem fernen Ende von Kabeln in andere Schränke; Schrankblatt und Ansicht
  mit Prüfdatum im Kopf.
- **Verlauf**: Handlungen `swapped` und `reviewed` (Worte in `lib/rmm-overview-text.js` und `settings/public/protokoll.js`).
- **DB-Tests ohne Server**: `test/rack-db.js` (`rackDb()`: Wegwerf-Datenbank mit den echten Routen), `test/rack-net.js` (`net()`: Netz aus
  „SW:7-PF:7“-Zeilen), `test/rack-sample.js` (Browser-Attrappe).
- Tests: `racks-marks`, `rack-marks-db`, `racks-swap`, `racks-swap-ui`, `rack-swap-db`, `racks-check`, `rack-check-db`, `racks-impact`,
  `racks-plug`, `racks-portstatus`, `rack-portstatus-db` (je `.test.js`).

## Schrank: Kabel zu einem Gerät außerhalb (2026-12-24)

Ein Kabel vom Switch direkt zu PC, Drucker oder Kamera hat nur einen Anschluss in der Datenbank. Migration
`202612241500_kabel_geraet_ausserhalb.sql`: `connections.port_b_id` darf leer sein, dann tragen `end_device_id` (Inventar, `ON DELETE SET NULL`),
`end_name` und `end_room` das andere Ende. Der CHECK `connections_far_end` lässt nur eines von beiden zu; der Anschluss im Schrank ist immer
`port_a_id`.

- **Rechnen**: `racks-patch.js` `buildGraph` setzt ein gedachtes Gerät (`outside: true`, `rack_id: null`, `type: "outside"`) mit negativer
  Anschlusskennung ans Ende. Weg, Patchliste, Tausch, Prüfung und „Was hängt daran?“ brauchen deshalb keinen Sonderfall. Dasselbe Inventargerät
  an mehreren Kabeln ist ein Gerät. Rohdaten aus den Schrank-Routen bekommen dieselbe Kennung über `withOutsideEnds`; Texte liefern
  `outsideText`, `portText` und `hopPortText` – nie `device.name` und Portnummer selbst zusammensetzen.
- **Stecken**: `POST /api/customers/:id/patch`, Schritt `connect` mit `end: { device_id | name, room }` statt `port_b_id`; Umstecken, Trennen und
  Rückgängig wie bei jedem Kabel. Ändern über `PATCH /api/connections/:id` mit `end`.
- **Namen**: angezeigt wird der heutige Name aus dem Inventar (`cableLog.END_COLUMNS`/`END_JOIN`), `end_name` ist der Stand beim Stecken und bleibt,
  wenn das Inventargerät gelöscht wird. `trash.js` verknüpft es beim Wiederherstellen wieder, `device-merge.js` hängt es um.
- **Oberfläche**: `racks-outside-ui.js` (Felder für Anlegen und Ändern). `general-devices-list` liefert dafür Typ, IP, Ort und `in_rack`.
- Tests: `racks-outside.test.js`, `rack-outside-db.test.js`.

## Schrank: Erinnerung an die Prüfung vor Ort (2026-12-25)

Zur Prüfung vor Ort (`rack-check-routes.js`) kommt der Termin für die nächste. Migration `202612251800_schrank_pruef_abstand.sql`:
`racks.check_months` (`SMALLINT`, 1 bis 60, NULL = keine Erinnerung, das gilt für jeden vorhandenen Schrank), dazu die Fristart `rackcheck` in
den CHECK-Bedingungen von `doku_reminder_overrides`/`doku_reminder_log` und die Vorgabezeile 30/7 Tage in `doku_reminder_settings` (wie Migration
064 für `warranty`).

- **Rechnung**: `lib/rack-check-due.js` ist die einzige Stelle. Fällig am = Berliner Kalendertag der letzten ABGESCHLOSSENEN Prüfung plus
  `check_months`, ohne Prüfung `racks.created_at`; Monatsende wie in Postgres (31.08. + 6 Monate = 28.02.). Eine laufende Prüfung ändert nichts.
  `dueDay` rechnet für einen geladenen Schrank, `DUE_SQL` dasselbe für die Sammelabfrage `expiringRackChecks`; `rack-check-due-db.test.js` hält
  beide an Monatsenden gegeneinander. Den Abstand prüft `parseMonths` als eigener, ablehnender Schritt (Route und Abschließen), nie beim Speichern.
- **Fristart `rackcheck`** (Muster Garantie): `assets-routes.js` `collectAblaufItems` (und der Filter `art`), `OWNER_SQL` und `lib/scope-map.js`
  für die Überschreibung je Frist, `lib/deadline-reminder.js` (Vorgabe 30/7, Wort „Schrankprüfung“, in der Mail „fällig“ statt „Ablauf“),
  `lib/deadline-digest.js`, `deadline-reminder-routes.js` (Liste der Fristarten, Feldschlüssel `rack_check`), `central-customers.js`
  (Fristen-Route mit Link `…#/schrank/<id>`, Attention `doku:rackcheck:<id>`, ohne RMM-Recht sichtbar) und im Kundenstamm
  `customers/lib/console/deadlines.js` (`KINDS` – eine unbekannte Art würde dort stillschweigend verworfen) und `public/fristen.js`.
  Anders als die Garantie hat sie KEINE Untergrenze: überfällig bleibt in Liste, Digest und Attention stehen, bis geprüft ist. Der Takt meldet
  jede Frist je Stufe und Fälligkeitsdatum einmal (Protokoll mit `due_date`), in einer Mail nur mit der engsten; nach der nächsten Prüfung ist das
  Datum ein neues. Im Monatsbericht an den Kunden steht sie nicht: für Aufrufe von `tickets` lässt `central-customers.js` sie weg (`forReport`).
- **Einstellen**: `PATCH /api/racks/:id` (`check_months`; fehlt das Feld, bleibt der Wert) und `POST /api/rack-checks/:id/finish` (`check_months`
  im Rumpf, im selben Zug gespeichert, zurück kommt `due`). Beides schreibt „Prüfung vor Ort: alle 12 Monate“ bzw. „ohne Erinnerung“ in den
  Verlauf, nur bei Änderung. Oberfläche: Dialog „Prüfung abschließen“ in `racks-check-ui.js` (ersetzt die Rückfrage „Trotzdem abschließen?“) und
  Auswahl „Vor Ort prüfen“ in `openEditRackDialog`.
- **Am Schrank**: `GET /api/racks/:id` liefert `rack.check_months` und `check.due` (`months`, `due`, `since`, `never`, `days_left`); `check`
  gibt es auch ohne jede Prüfung, sobald ein Abstand gesetzt ist. Text und Wort in `racks-check.js` (`dueStatus`, `intervalText`).
- Tests: `lib/rack-check-due.test.js`, `rack-check-due-db.test.js`, dazu Ergänzungen in `attention-perm`, `deadline-digest`, `customer-facts-ui`.

## Schrank: Kabelnummern und Planung (2026-12-25)

Migrationen `202612251930_schrank_kabelnummern_planung.sql` (additiv): `connections.cable_no`, `customers.cable_no_next`,
`connections.planned/plan_done_at/plan_done_by`, `devices.planned/plan_note/plan_done_at/plan_done_by`; `202612252130_schrank_planung_gehalten.sql`:
`plan_hold` an beiden.

- **Kabelnummern** (`lib/cable-numbers.js`): höchstens 20 Zeichen, je Kunde einmalig ohne Rücksicht auf Groß- und Kleinschreibung. Es gibt keinen
  Index dafür (der Kunde hängt drei Tabellen weiter am Schrank), die Eindeutigkeit hält die Sperre der Kundenzeile. `cable_no_next` gesetzt = neue
  Kabel bekommen die nächste, NULL = aus. `numbering(client, kunde, fail)` ist der Nummerierer einer Transaktion (`take`, `giveBack`, `save`) und
  sperrt erst, wenn wirklich eine Nummer gebraucht wird. Nummern im Papierkorb werden beim Zählen übersprungen (`inTrash`); eingetippt werden
  dürfen sie, dann kommt das alte Kabel ohne Nummer zurück (`settling`, die Antwort sagt es). Rückgängig des zuletzt gesteckten Kabels zählt
  zurück. Beim Ändern eines Kabels wird die Nummer nur geschrieben, wenn `cable_no` im Rumpf steht. Format, „die nächste“
  (BigInt, führende Nullen) und Reihenfolge beim Nummerieren stehen in `racks-patch.js`.
- **Sperrreihenfolge** jetzt überall: Schränke → Geräte → Anschlüsse (je nach Kennung) → Kunde (`FOR NO KEY UPDATE`), der Kunde immer zuletzt.
  `rackPlan.lock({ deviceIds, cableIds })` sperrt alles, was ein Haken ändern kann, samt Fachböden, Nachbarn darauf und Gegenstellen; es gehört vor jede
  andere Sperre von Anschlüssen. **Zusammenstöße** (`lib/deadlock.js`): gegenseitige Sperre (40P01) oder eine Zeile, die sich zwischen Lesen und
  Sperren geändert hat (`xmin`, `busy()`) – `retrying(handler)` beginnt die Route von vorn, nach drei Versuchen kommt 409. Ein Handler darf deshalb vor
  dem COMMIT nicht antworten und muss alles aus `req` neu lesen.
- **Planung** (`lib/rack-plan.js`): Geplantes sind gewöhnliche Zeilen mit `planned`. Ein Kabel an einem geplanten Gerät ist immer geplant, ein Gerät auf
  einem geplanten Boden auch (`settleCables`, `followShelf`, `AT_PLANNED`). Wer den Zustand eines Geräts oder Kabels ändert, ruft danach diese
  Funktionen auf. Abhaken (`markDone`): ein Kabel nimmt die Geräte an beiden Enden samt ihrem Boden mit; Haken weg (`markPlanned`): ein Gerät nimmt
  seine Kabel mit, ein Boden seine Geräte. Was dabei nur mitgeht, trägt `plan_hold` und behält seinen alten Haken: hakt man **genau das Gerät** wieder
  ab, ist es wieder gesteckt bzw. eingebaut. **Sonst bleibt Geplantes geplant, bis es selbst abgehakt wird**: Kam das Gerät nur als Voraussetzung eines
  Kabels mit, wurde umgesteckt oder getauscht (`cableMoved`) oder umgestellt, oder stand das Gerät schon wieder, als das Kabel aus dem Papierkorb kam,
  fällt nur `plan_hold` weg. `plan_hold` ohne geplantes Gerät (Boden) darf es nie geben.
- **Rückgängig bei der Planung**: `undo` in der Antwort (signiert, `lib/undo-token.js`) bzw. `device_swaps.undo.plan` trägt mit `restore` genau den
  Stand davor ein. Der Fingerabdruck daneben (`stateNow`: Planung und Platz der Geräte und Kabel samt allem, was darauf und daran ist) sagt, ob sich
  seither etwas geändert hat. Beim Haken gibt das 409; ein zurückgenommener Tausch lässt die Planung dann, wie sie ist, und sagt es in `notes`. Seine
  Kabel kommen über `cablesHome` ans alte Gerät zurück. `seen` beim Abhaken nennt, wo Gerät und Kabel laut Liste hingehören (`racks-plan.js
  seatOf`); inzwischen umgeplant gibt 409.
- **Was nicht geht**: Ein gestecktes Kabel auf ein geplantes Gerät umstecken gibt 409. Ein geplantes Gerät lässt sich nicht tauschen, ist aber als
  neues Gerät eines Tauschs erlaubt (es gilt danach als eingebaut, Zurücknehmen macht es wieder geplant).
- **„Geplant zählt nicht“** ist eine Regel für jede Auswertung: Rechenmodule nehmen `racks-patch.js installed(graph)` bzw. `isPlanned`, SQL
  filtert `NOT planned`. So schon in Stromsumme, HE-Zählung, „Was hängt daran?“, Netzwerkplan, Switch-Abgleich, Prüfung vor Ort, Dienstpfaden
  und Assistent. Neue Auswertungen über `devices` oder `connections` müssen sich entscheiden: Platz und Anschlüsse sind belegt, vorhanden ist es nicht.
- **Routen** (`rack-plan-routes.js`): `PUT /api/customers/:id/cable-numbers { start, fill, auto }`, `POST /api/customers/:id/plan/done { devices,
  cables, done, seen }` (Antwort: alles, was sich dadurch geändert hat, und unter `now` der Stand des Genannten, auch wenn ein anderer schneller war). Anlegen und Ändern nehmen `cable_no`, `planned` und `plan_note` an den
  vorhandenen Routen. Verlauf: Handlungen `planned` und `plan-done`.
- **Oberfläche**: `racks-way-ui.js` (`rackWayHtml`: der Weg als Bild, aus `wayOf`), `racks-number-ui.js` (Dialog, `rackLabelsHref` in die App
  Etiketten), `racks-plan.js` und `racks-plan-ui.js` (Planliste `#/schrank/<id>?planung=1|alle`, Material zum Mitnehmen, Felder in den Dialogen).
  Der Schalter „Geplant“ ist ein Eintrag in `rackShownPurposes` und steht nur da, wenn es geplante Kabel gibt. „Nur planen“ (`patchUi.plan`) endet
  mit dem Patch-Modus (`patchModeSet`); Absendeknöpfe sagen „planen“ oder „stecken“ (`patchVerb`, `wireRackPlanCable`). „Vorgemerkt“ heißt nur in „Viele
  Kabel“ etwas anderes: gesammelt, noch nicht gespeichert.
- **Suche**: „107“ und „Kabel 107“ (`routes/search.js`) führen auf `#/schrank/<id>?weg=<anschluss>`.
- **Für die App Etiketten**: `GET /api/internal/customers/:centralId/cabling` (`lib/cabling-labels.js`, nur Dienst `labels`): Schränke, Kabel mit Nummer
  und kurzen Enden („PF1/7“), Dosen und Patchfelder mit Aufdruck je Port. Keine Notizen, IP-Adressen oder Namen außerhalb des Schranks, die nicht am
  Kabel stehen. Inaktive Kunden sind dort unbekannt, `patchData` nennt `central_id` für den Link deshalb nur bei aktiven.
- **Export**: „Räume und Schränke.pdf“ und Kabelliste.csv im Gesamtexport, Raum, Nummer und „geplant“ im Schrank-PDF.
- **Hochkant auf dem Tablet** (`rackSideTight`): neben mehreren Schränken beginnt die Kabelübersicht eingeklappt, mit eigener Vorliebe im Browser.
- Tests: `rack-plan-db.test.js`, `racks-plan.test.js`, `lib/cabling-labels.test.js`, dazu Ergänzungen in `racks-patch`, `racks-stage`, `racks-bulk`.

## Schrank: Modellkatalog (2026-12-25)

Rund 3500 Schrankgeräte von gut 90 Herstellern zusätzlich zu den eingebauten Modellen. Quelle ist die Gerätesammlung der NetBox-Gemeinschaft
(`github.com/netbox-community/devicetype-library`, CC0 1.0). Übernommen sind nur Angaben, keine Bilder (deren Rechte sind ungeklärt).

- **Datei**: `lib/racks-catalog.json` (rund 490 KB, eine Zeile je Modell, Kopf mit Quelle, Lizenz und Stand der Sammlung), erzeugt von
  `scripts/build-racks-catalog.js`, nie von Hand ändern. Zeile und Zeichen erklärt `lib/rack-catalog.js`. Kennung `nb-<slug der Sammlung>`.
- **Umwandler**: Tabelle `VENDORS` ordnet je Hersteller die Modellnamen einer Art zu; was keine Regel trifft, fällt weg. Namen der Anschlüsse
  werden gekürzt wie am Gerät („GigabitEthernet1/0/7“ → 7, „wan1“ → „WAN 1“), die Verwaltung steht hinter den übrigen, SFP bis OSFP
  zählen als SFP. `WRONG` nennt Einträge, deren Angaben dem Gerät widersprechen. Weggelassen sind auch Leisten und USV mit fremden Steckern,
  senkrechte Leisten, leere Gehäuse und Modelle, die es schon mit echter Zeichnung gibt (`racks-vendors.js`).
- **Server**: `lib/rack-catalog.js` lädt die Datei beim ersten Gebrauch (rund 10 ms, 5 MB Speicher). `find(id)` baut ein Modell in der Gestalt der
  Bibliothek, `rackLibrary.findModel` fragt dort nach – Prüfung, Einbau, Tausch, Verlauf und PDF brauchen deshalb keinen Sonderfall.
  `GET /api/rack-models?q=&art=&hersteller=&limit=` sucht (`rack-catalog-routes.js`); ohne Angaben kommen Umfang, Hersteller und Arten.
- **Browser**: kennt nur, was in einer Antwort vorkam. Die Middleware `withModels` legt jeder Antwort der Pfade in `WITH_MODELS` die benutzten
  Modelle als `rack_models` bei (eine Liste trägt sie am ersten Eintrag), `api()` in `public/app.js` meldet sie bei `dokuRackLibrary.addModels`
  an. Neue Route mit Geräten: Pfad in `WITH_MODELS` ergänzen; steht das Modell unter einem neuen Schlüssel, auch `KEYS` in `lib/rack-catalog.js`.
- **Zeichnung**: `racks-fronts.js` `grid` verteilt die Buchsen nach Zahl und Reihenfolge, `build` holt das Netzwerk nach vorn wie bei allen Geräten.
  Auf dem Fachboden richtet sich das Raster nach Breite und Höhe am Gerät.
- **Oberfläche**: `public/racks-catalog-ui.js`: `createRackCatalogSearch` (fragt nach einer Pause, verwirft überholte Antworten),
  `rackCatalogNoteHtml` (Zeile unter den Treffern), `rackCatalogPickHtml`/`wireRackCatalogPick` (Suche unter einer Auswahlliste).
- **Erneuern** (von Hand, etwa einmal im Jahr oder wenn ein Gerät fehlt): Sammlung in einen eigenen leeren Ordner holen
  (`git clone --depth 1 --filter=blob:none --sparse <adresse> && git sparse-checkout set device-types`), `js-yaml` in einem zweiten Ordner
  außerhalb des Repos installieren (`npm install --ignore-scripts js-yaml@4`), dann
  `NODE_PATH=<ordner>/node_modules node scripts/build-racks-catalog.js <sammlung> --bericht <datei>`. Der Bericht nennt Zahlen je Hersteller und Art
  und jeden weggelassenen Eintrag mit Grund. Kennungen bleiben gültig: Was die Sammlung nicht mehr führt, behält seine Zeile mit dem
  Zeichen `x` und wird nur nicht mehr angeboten. Neuer Hersteller: Zeile in `VENDORS`. `--check` vergleicht nur.
- Tests: `racks-catalog-build.test.js` (Regeln an kleinen Beispielen), `racks-catalog.test.js` (jede Zeile der Datei: Kennung, Namen, keine Überlappung;
  Stichprobe bekannter Geräte, Suche, Route, Browser-Attrappe), `racks-catalog-db.test.js` (einbauen, zuordnen, tauschen, Vorlage, Papierkorb).
