# Umsetzung RMM-/Agent-Härtung (2026-09-22)

Auftrag: `docs/superpowers/plans/2026-09-22-auftrag-umsetzung-doku-rmm.md`.
Bauplan: `docs/plans/2026-09-22-agent-sicherheit.md` (Analyse mit Belegstellen).
Rahmen: `docs/superpowers/plans/2026-09-22-ops-console-agent-rahmen.md`.

Dateihoheit eingehalten: **nicht** angefasst wurden `doku/server.js`, `doku/public/*`,
`doku/Dockerfile`. Alles, was dort nötig ist, steht unten unter „Wünsche".

---

## 1. Was gebaut wurde

Reihenfolge wie im Auftrag: AP-2 → AP-4 → AP-5 → AP-9 → AP-3 → AP-8 → AP-10 → AP-1 → AP-6.
Alle neun Pakete sind umgesetzt. AP-7 (Reveal-Auditierung) liegt in `doku/server.js` und war
nicht meine Datei — steht als Wunsch.

### AP-2 — Notaus über `rmm_feature_flags`

| Datei | Änderung |
|---|---|
| `doku/migrations/017_agent_killswitch.sql` | **neu**: `INSERT ('agent_commands','global',true)`. Keine neue Tabelle — die Ebenen global/customer/location/device hat Migration 010 bereits. |
| `doku/feature-flags.js` | Flag `agent_commands` im Katalog; `resolve(rows, ctx, fallback)` und `isEnabled()` kennen `defaultEnabled`. |
| `doku/agent-api.js` | `commandsAllowed(agent)`; ausgewertet in `GET /api/agent/v1/commands` (→ `{commands: []}`) und im Heartbeat (→ `quarantined: true`, zusätzlich `commandsHalted: true`). |

Zwei Entscheidungen, die nicht im Bauplan standen und die ich begründen muss:

1. **`defaultEnabled: true` statt nur der Migrationszeile.** Ein Flag ohne passende Zeile ist in
   `feature-flags.js` grundsätzlich **aus**. Für einen Notaus wäre das die falsche Richtung:
   eine gelöschte Zeile, eine frisch aufgesetzte Datenbank oder eine vergessene Migration hielte
   die gesamte Flotte an, ohne dass jemand etwas entschieden hätte. `agent_commands` ist deshalb
   das einzige Flag mit `defaultEnabled: true`; ein Test sichert ab, dass es das einzige bleibt.
   Ausgeschaltet wird der Notaus ausdrücklich, durch eine Zeile mit `enabled = false`.
2. **`feature-flags.js` wird in `agent-api.js` direkt `require`-t**, nicht über `register()`
   hereingereicht. Eine Sicherung, die davon abhängt, dass jemand in `server.js` eine Zeile in den
   Abhängigkeits-Block schreibt, ist keine Sicherung. Dadurch braucht AP-2 **keine**
   `server.js`-Änderung und wirkt mit dem nächsten Container-Neustart.

Der Notaus **verwirft nichts**: die Warteschlange bleibt stehen und wird wieder zugestellt, sobald
der Schalter zurückgeht (die Ablauf-Anweisung läuft bewusst erst nach der Flag-Prüfung).

### AP-4 — Zeitgrenzen, der `running`-Zombie

| Datei | Änderung |
|---|---|
| `doku/command-state.js` | `RUNNING_GRACE_MINUTES = 15` + Begründung. |
| `doku/agent-api.js` | Ablauf im Poll jetzt auch für `running`, mit Karenz. |
| `doku/rmm-monitor.js` | `expireStaleCommands(db)`, aufgerufen **am Anfang von `runChecks()`** (außerhalb der dortigen Transaktion, Fehler wird geloggt statt den Check-Lauf mitzunehmen). |
| `agent/Emha.Collector/CommandRunner.cs` | `LimitFor(type)` + `RunAsync(..., CancellationToken)`; die eigentliche Ausführung liegt in `ExecuteAsync`. |
| `agent/Emha.Collector/AgentService.cs` | `CancellationTokenSource` aus `expiresAt`, gedeckelt je Typ, Mindestwert 30 s. |

Warum Karenz: ein `REBOOT` läuft genau dann in sein `expires_at` (10 min), wenn er funktioniert
hat — der Rechner startet neu und meldet danach. Ohne Puffer würde ein erfolgreicher Neustart
regelmäßig als `expired` verbucht, kurz bevor das echte Ergebnis eintrifft.

Warum der Hintergrundjob in `runChecks()` hängt und kein eigenes Intervall bekommt: ein eigenes
`setInterval` stünde in `server.js` (nicht meine Datei). `runChecks()` läuft dort bereits jede
Minute unter Advisory-Lock. Wer es später trennen will, ruft `rmmMonitor.expireStaleCommands(pool)`
eigenständig auf — die Funktion ist exportiert und lock-frei.

Der Agent-Timeout bricht den laufenden Code **nicht ab** (eine halb durchgelaufene WMI-Abfrage
mitten im Prozess abzuschießen ist auf Windows nicht verlässlich möglich). Er gibt die
Dienstschleife frei und meldet `failed` mit Exitcode 4 — Heartbeats, Messwerte und weitere Befehle
laufen weiter, statt dass der Agent nach außen tot aussieht.

### AP-5 — Abmeldung bei der Deinstallation

- `doku/agent-api.js`: `POST /api/agent/v1/deregister` → `status='disabled'`, offene Befehle
  `cancelled` (laufende `expired`, weil `running → cancelled` im Zustandsautomaten bewusst nicht
  existiert), alle Credentials sofort ungültig, Audit `deregistered`.
- `agent/Emha.Collector/ApiClient.cs`: `DeregisterAsync(credential, timeout)` — eigener 5-s-Timeout,
  kein Retry.
- `agent/Emha.Collector/Modes.cs`: `Uninstall` → `UninstallAsync(quiet, serverUrl)`, ruft die
  Abmeldung **vor** `Config.RemoveDataDir` auf (danach ist das Credential weg). Fehlschlag ist
  kein Fehler; offline deinstallieren läuft unverändert durch.
- `agent/Emha.Collector/Program.cs`: Aufruf angepasst.

### AP-9 — `rmm.view` an den Leserouten

`doku/rmm-routes.js`: `requirePermission(req, res, "rmm.view")` an den fünf im Auftrag genannten
Stellen (`/api/customers/:id/alerts`, `/api/rmm/alerts`, `/api/rmm/checks`, `/api/rmm/groups`,
`/api/rmm/overview`) **plus** `/api/rmm/groups/:id/devices` und `/api/rmm/groups/preview` — beide
liefern kundenübergreifende Gerätelisten und sind dieselbe Sorte Route; sie auszulassen hieße, in
einem halben Jahr dieselbe Suche noch einmal zu machen. Ein Kommentarblock am Kopf der Datei
erklärt, dass die Prüfungen heute wirkungslos sind (jeder Angemeldete hat `rmm.view`) und wofür sie
trotzdem da sind. Die sechs Stellen in `server.js` fehlen noch — Wunsch Nr. 1.

### AP-3 — Transportsicherheit

- `agent/Emha.Collector/Config.cs`: `NormalizeServerUrl(raw, source)` — nur `https://`, Ausnahme
  `http://localhost|127.0.0.1|::1` mit Protokolleintrag. Abgelehnt = leerer String, womit der
  bestehende Zweig „keine Serveradresse" mit seiner verständlichen Meldung greift. Angewendet auf
  den Registry-Wert **und** auf `--server` (`Program.cs`).
- `doku/agent-api.js`: `GET /api/agent/v1/update` mit **Agent-Credential**. Liefert
  `{version, url, sha256, size, signed: false, installable: false, reason}`. Bewusst nur die
  Auskunft, nie die Datei: ein SHA-256 über HTTPS ist nur so vertrauenswürdig wie der Server, der
  ihn nennt. Die Felder `signed`/`installable` stehen ausdrücklich drin, damit ein künftiges
  Update-Modul an dieser Stelle hängen bleibt statt sie zu erfinden.
- SPKI-Pinning: **nicht gebaut** (im Bauplan als „Option, Standard aus" eingestuft; ohne einen
  Kunden, der es braucht, wäre es unerprobter Code an der empfindlichsten Stelle).

### AP-8 — Token-Hygiene

- `doku/agent-api.js`: `revokeAgentsByProfile(pool, profileId, { dryRun })` exportiert. `dryRun`
  ändert nichts und liefert exakt die Liste, die die Ausführung sperren würde (sonst zeigte die
  Vorschau etwas anderes, als danach passiert). Ausführung: `status='revoked'` + `revoked_at`,
  offene Befehle abgebrochen, alle Credentials sofort ungültig. Idempotent.
- Die **Route** dazu gehört nach `server.js` (Recht `rmm.agent.revoke`, Pflichtbegründung im
  Audit) — Wunsch Nr. 4.
- Die **Ablaufwarnung** für unbefristete/bald ablaufende Profile ist ein Attention-Item und gehört
  in den Console-Bereich — Wunsch Nr. 7. Dokumentiert in `docs/betrieb/agent-sicherheit.md` 9.3.
- `expiresInDays` serverseitig auf 1–90 begrenzen: `server.js` — Wunsch Nr. 3.

### AP-10 — Redaktion und Betriebsdokument

- `doku/command-state.js`: `redactOutput(text)` — vier Regeln (eigene `emha_`-Token; `schlüssel=wert`
  inklusive Verbindungszeichenfolgen; Kommandozeilenschalter `-p`/`--password`/`/P:`; base64-artige
  Blobs ab 40 Zeichen, eng gefasst, damit Hex-Hashes und Pfade **nicht** getroffen werden). Der
  Schlüssel bleibt stehen, nur der Wert wird `[entfernt]` — man soll sehen, dass hier etwas
  entfernt wurde.
- `doku/agent-api.js`: aufgerufen im Ergebnispfad, **vor** dem Kürzen auf 16 KB (andersherum
  könnte das Abschneiden ein Muster zerreißen und die Redaktion liefe ins Leere).
- `agent/Emha.Collector/AgentService.cs`: das lokale Protokoll kürzt die Ausgabe jetzt auf 500
  Zeichen (Bauplan 1.17c) — vorher landete sie dort vollständig, während der Server sie kürzt und
  redigiert.
- `docs/betrieb/agent-sicherheit.md`: **neu**, nach der Gliederung aus dem Bauplan — Reifegrad
  („Pilotbetrieb, nicht freigegeben für Kundenverteilung in der Breite"), Bedrohungsmodell,
  gestohlenes Credential, gestohlener Enrollment-Token, **Notaus-Anleitung** (Oberfläche und
  SQL), Widerruf/Massenwiderruf, „Was ein Agent ohne Verbindung tut", Signierungsstand,
  Bestellliste Zertifikat/HSM/Zeitstempel, offene Entscheidungen, Spickzettel.
- `docs/betrieb/README.md`: eine Zeile Querverweis.
- `docs/current-state.md`: Abschnitt „Reifegrad des Agenten" mit der vorgegebenen Formulierung;
  Zeile 18 (`rmm_*`-Tabellen: 15 von 24, `agent_credentials` dazu) und Zeile 32 (Auto-Update)
  nachgezogen.

### AP-1 — Token raus aus der MSI

- `agent/Installer/Package.wxs`: der `<Property Id="ENROLLMENT_TOKEN" Value="emha_TOKENPLACEHOLDER…">`
  ist **entfernt**. Die gebaute MSI ist damit für alle Kunden byteidentisch und signierbar. Der
  Token kommt zur Installationszeit als öffentliche Eigenschaft dazu.
- `agent/Emha.Collector/Config.cs`: `ClearEnrollmentToken(reason)` löscht auch bei **endgültiger**
  Ablehnung und protokolliert einen Fehlschlag mit Schweregrad statt ihn zu schlucken.
- `agent/Emha.Collector/Modes.cs`: ruft das bei HTTP 401/403 auf — **nicht** bei Netzfehlern oder
  5xx, denn dann ist der Token in Ordnung und der nächste Versuch braucht ihn.
- Die Platzhalter-Erkennung in `Modes.EnrollAsync` **bleibt** als Diagnose (alte Rohdateien sind
  weiter im Umlauf).
- `buildTokenizedMsi` in `server.js` bleibt vorerst stehen (Eigentümerentscheidung) — Wunsch Nr. 5.
  Solange sie gepatchte Dateien ausliefert, sind genau die nicht signierbar; die frisch gebaute
  MSI ist es.

### AP-6 — Credential-Rotation mit Überlappung

- `doku/migrations/018_agent_credentials.sql`: `rmm_agent_credentials (agent_id, credential_hash
  UNIQUE, valid_from, valid_until, replaced_by, reason)` + Teilindizes + **Backfill** aus
  `rmm_agents.credential_hash` mit `enrolled_at` als `valid_from` (sonst sähe am Tag der Migration
  jedes Credential frisch aus und die Rotation setzte 30 Tage zu spät ein).
- `doku/agent-api.js`:
  - `agentFromToken` prüft gegen die neue Tabelle (`valid_until IS NULL OR > now()`), **mit
    Rückfall** auf `rmm_agents.credential_hash`. Der Rückfall ist keine Bequemlichkeit: `server.js`
    schreibt die Spalte weiterhin bei der Freigabe einer Wiederanmeldung, und ein Agent, der danach
    nicht mehr hereinkäme, wäre ein Ausfall beim Kunden. Wer über den Rückfall hereinkommt, bekommt
    seine Zeile sofort nachgetragen — **ohne Überlappung**, damit der bisherige Inhaber des alten
    Credentials nach einer Freigabe nicht weiterläuft.
  - Heartbeat bietet ab 30 Tagen `rotate: {credential, previousValidHours: 48}` an; das alte bleibt
    48 h gültig; Audit `credential-rotated` mit `actor: "system"`. Scheitert die Rotation, bleibt
    alles beim Alten und es wird beim nächsten Heartbeat erneut versucht.
  - `recordCredential()` befristet **zuerst** das alte und fügt **dann** das neue ein. Der
    partielle eindeutige Index „höchstens ein unbefristetes Credential je Agent" verbietet die
    umgekehrte Reihenfolge — das ist beim Schreiben aufgefallen und ist in der Funktion
    kommentiert, damit es niemand zurückdreht.
  - Enroll-Pfade (Neuanlage und Wiederanmeldung) legen ihre Zeile mit `overlapHours: 0` an: eine
    Wiederanmeldung ist eine Übernahme, keine Ablösung.
- `agent/Emha.Collector/AgentService.cs`: speichert `rotate.credential` über `Config.SaveCredential`.
  Die Schleife liest das Credential zu Beginn jeder Runde neu aus der Datei, ein gerade laufender
  Befehl meldet also noch mit dem alten — genau dafür ist das Fenster da.

### OpenAPI

`docs/agent-api.openapi.yaml` auf **1.3** gehoben: `/update` und `/deregister` als Pfade,
`commandsHalted` und `rotate` in `HeartbeatResponse`, `update` ausformuliert, Beschreibungen von
`/commands` (Notaus + `running`-Ablauf) und `quarantined` nachgezogen. Rein additiv — ein Agent 2.0
ignoriert die neuen Felder. Datei parst (`yaml.safe_load`, 8 Pfade).

---

## 1a. Korrekturrunde 1 (nach `docs/plans/2026-09-22-review1-sicherheit.md`)

Drei Befunde aus meiner Dateihoheit, alle behoben.

### A2 (P1) — Rotation sperrte den Agenten aus, wenn die Antwort verloren ging

Der Befund stimmt und war der schwerste meiner Runde: die Bedingung lautete „das vorgelegte
Credential ist das aktuelle" (`credential_valid_until === null`). Nach einer Rotation trägt die
Zeile des alten Credentials aber ein Datum — meldete sich der Agent weiter damit (Antwort verloren,
Dienst gestorben, `Config.SaveCredential` fehlgeschlagen), bekam er **nie wieder** ein Angebot und
war nach 48 Stunden tot. Genau der Fall, den die Überlappung abdecken soll.

Behoben in `doku/agent-api.js`:

- **Zweiter Anlass „nachgereicht".** Meldet sich ein Agent mit einem Credential aus dem
  Überlappungsfenster, wird erneut rotiert. Das alte Angebot noch einmal zu schicken geht nicht —
  gespeichert ist nur der Hash; der Server vergibt also ein **neues** Credential, entwertet das nie
  benutzte sofort und setzt die Frist des vorgelegten wieder auf volle 48 Stunden. Solange ein
  Agent spricht, sperrt er sich nicht selbst aus.
- **Wiederholungssperre `CREDENTIAL_ROTATE_RETRY_MINUTES = 10`.** Ohne sie erzeugte ein dauerhaft
  schreibunfähiger Rechner (Platte voll, Datei gesperrt) im Minutentakt Zeilen **und**
  Audit-Einträge — in einer Tabelle, die nie aufgeräumt wird.
- **Transaktion.** Neue Funktion `rotateCredential(agent)`: Entwerten, Einfügen, Verketten und
  `UPDATE rmm_agents SET credential_hash` laufen in **einem** `BEGIN/COMMIT` über einen eigenen
  Client. Vorher konnte der `UPDATE` scheitern, während serverseitig schon rotiert war und die
  Antwort `rotate: null` trug.
- **Kommentar in `agent/Emha.Collector/AgentService.cs`** an das echte Verhalten angepasst (er
  behauptete „bekommt beim nächsten Heartbeat dasselbe Angebot noch einmal" — es ist ein neues,
  und die Wiederholung ist gedrosselt). Ebenso die `rotate`-Beschreibung in der OpenAPI-Datei und
  Abschnitt 3 von `docs/betrieb/agent-sicherheit.md`.
- **Test** (DB): `geht die Antwort mit dem neuen Credential verloren, wird erneut rotiert` — prüft
  das zweite, andere Angebot, die Sperre dazwischen, die sofortige Entwertung des nie benutzten,
  den Audit-Eintrag „erneut angeboten" und `rmm_agents.credential_hash`.

### A5 (P2) — der globale Notaus ließ sich von einer engeren `true`-Zeile überstimmen

Auch das stimmt: „die spezifischste Ebene gewinnt" ist für eine Freischaltung richtig und für eine
Not-Abschaltung falsch. Umgesetzt wie vorgeschlagen als **benanntes** Feld, nicht aus
`defaultEnabled` erraten: `FLAGS.agent_commands.killSwitch = true`, und `resolve()` nimmt jetzt
`{ fallback, veto }`. Bei `veto` gewinnt ein `enabled === false` auf **jeder** passenden Ebene
gegen jedes `true`. `isEnabled()` leitet beides aus `FLAGS` ab.

**Betriebsfolge, bewusst in Kauf genommen und dokumentiert:** während eines globalen Halts lässt
sich ein einzelnes Gerät nicht mehr per `device = true` freischalten. Wer weiterarbeiten muss,
hält gezielt eng an statt global. Steht in `docs/betrieb/agent-sicherheit.md` Abschnitt 5,
zusammen mit der Abfrage „welche Zeile hält gerade etwas an".

### A8 (P2) — `resolve()` verwechselte „global ohne scope_id" mit „Kunde 0"

`Number(null) === Number(null)` ist `0 === 0`. Die Kunden-Zeile hatte als einzige keine
Null-Prüfung. Neue Hilfsfunktion `matchesScope(r, ctx)`: eine Ebenen-Zeile **ohne** `scope_id`
passt auf nichts, und ein Kontext ohne Kunde/Standort/Gerät passt auf keine Ebenen-Zeile. Migration
010 bleibt unangetastet (angewendete Datei), die Prüfung sitzt im Code.

### Tests dieser Korrekturrunde

`doku/feature-flags.test.js`: „das einzige Veto-Flag" (prüft zusätzlich, dass kein anderes Flag
`killSwitch` bekommt) · „ein AUS gewinnt gegen jedes engere AN", auf jeder Ebene einzeln, plus
Gegenprobe ohne Veto · „eine Ebenen-Zeile ohne scope_id passt auf nichts — auch nicht auf Kunde 0".
`doku/agent-api.test.js`: der bisherige Test „die engste Ebene gewinnt auch gegen einen globalen
Halt" war nach A5 **falsch herum** und ist umgedreht; dazu „eine Flag-Zeile ohne scope_id hebt den
globalen Notaus nicht auf" und der A2-Test oben.

---

## 1b. Korrekturrunde 2 (`docs/plans/2026-09-22-review2-backend.md`, Befund D5)

Der Befund stimmt und ist eine Folge meiner eigenen Korrektur aus Runde 1: die „nachgereichte"
Rotation hatte keinen Ausstieg. Ein Agent, der sein Credential dauerhaft nicht speichern kann,
erzeugte alle zehn Minuten eine Credential- **und** eine Audit-Zeile (144 je Tag, für immer) — und
weil die Frist des vorgelegten Credentials dabei jedes Mal neu begann, galt
`CREDENTIAL_MAX_AGE_DAYS = 30` faktisch nicht mehr.

- **Obergrenze `CREDENTIAL_RETRY_MAX_PER_DAY = 5`** (`doku/agent-api.js`). Gezählt werden die Zeilen
  mit `reason = 'nachgereicht'` der letzten 24 h — dafür trägt `rotateCredential(agent, reason)` den
  Grund jetzt durch (`'rotate'` planmäßig, `'nachgereicht'` bei Wiederholung), statt alles `'rotate'`
  zu nennen. Wiederholungssperre und Obergrenze kommen aus **einer** Abfrage.
- **Danach: Schluss.** Kein weiteres Angebot **und keine Verlängerung** der Frist des vorgelegten
  Credentials. Es läuft in seinem bestehenden Fenster aus (bis zu 48 h Vorlauf), der Agent fällt
  sichtbar aus — statt unsichtbar auf einem beliebig alten Credential weiterzulaufen. Melden darf
  er bis dahin weiter.
- **Sichtbarer Zustand**: Migration `020_agent_rotation_stalled.sql` — Spalte
  `rmm_agents.credential_rotation_stalled_at` + Teilindex, dazu **ein** Audit-Eintrag
  `rotation-stalled` mit `result: "error"` (einmalig, nicht im Minutentakt: `UPDATE … WHERE
  credential_rotation_stalled_at IS NULL RETURNING id`). Meldet sich der Agent wieder mit einem
  aktuellen Credential, wird die Spalte geleert. Bewusst eine Spalte statt `rmm_alerts`: Alerts
  hängen an Check **und** `general_device_id`, ein nicht zugeordneter Agent hätte keinen.
- **Aufbewahrung**: `doku/retention.js` bekommt `rmm_agent_credentials`, 90 Tage nach `valid_until`.
  `valid_until IS NOT NULL` ist Pflicht — ohne diese Bedingung löschte die Regel das **gültige**
  Credential jedes Agenten, der sich seit 90 Tagen nicht gemeldet hat, und sperrte ihn endgültig
  aus. Ein Test hält das fest.
- **Tests:** DB-Test „nach fünf Nachreichungen in 24 h wird nicht weiter rotiert und der Zustand ist
  sichtbar" (Angebote 1–5 kommen, das sechste nicht; `valid_until` unverändert; Spalte gesetzt;
  genau ein Audit-Eintrag, beim nächsten Heartbeat keiner mehr; Erholung leert die Spalte) sowie
  ein Unit-Test in `doku/retention.test.js`. Lokal: **31 Tests, 30 grün, 1 übersprungen** (DB-Block).
- **Wunsch an die doku-Oberfläche/Attention:** `credential_rotation_stalled_at` in der Agentenliste
  anzeigen („Agent kann sein Credential nicht speichern — fällt in Kürze aus") und als
  Attention-Item aufnehmen. Die Abfrage steht in `docs/betrieb/agent-sicherheit.md` Abschnitt 3.

---

## 2. Was getestet wurde — und was nicht laufen konnte

### Gelaufen (lokal, Node 24, ohne Datenbank)

```
cd doku && node --test command-state.test.js feature-flags.test.js agent-api.test.js
→ 26 Tests, 25 bestanden, 1 übersprungen (der DB-Block, siehe unten), 0 Fehler
  (Stand nach Korrekturrunde 1)
```

| Datei | neue Tests |
|---|---|
| `doku/feature-flags.test.js` | einziges Standard-AN- und Veto-Flag · ohne Zeile ist der Notaus AN · ein AUS gewinnt gegen jedes engere AN (je Ebene, mit Gegenprobe) · je Kunde/Standort/Gerät trifft nur die jeweilige Ebene · Ebenen-Zeile ohne `scope_id` passt auf nichts (5 neue) |
| `doku/command-state.test.js` | `running → expired` + Karenzwert · Redaktion von Token, Kennwörtern (9 Schreibweisen), base64-Blobs · **keine** Treffer auf Hex-Hashes, Pfade und gewöhnliche Ausgaben (5 neue) |

Zusätzlich: `node --check` auf allen geänderten JS-Dateien, Ladeprobe aller fünf Module,
YAML-Parse der OpenAPI-Datei.

### Geschrieben, aber hier nicht lauffähig: die DB-Tests

`doku/agent-api.test.js` hat **15 neue Fälle** (13 aus der ersten Runde, 2 aus der
Korrekturrunde; ein weiterer wurde inhaltlich umgedreht). Sie brauchen `TEST_DB=1` und einen
Postgres-Superuser (`test-db.js` legt je Datei eine Wegwerf-Datenbank an und spielt alle
Migrationen ein, also auch 017 und 018). Auf diesem Rechner gibt es weder Postgres noch Docker —
**der Block wurde übersprungen, nicht bestanden.** Er gehört in den CI-Lauf auf dem VPS.

Neu darin: Migration 017 gesetzt · Notaus global (Befehle leer, `quarantined`/`commandsHalted`,
Melden bleibt erlaubt, Warteschlange bleibt erhalten, Rücknahme wirkt) · Notaus je Kunde · Notaus je
Gerät gewinnt gegen global · `running`-Zombie (innerhalb der Karenz bleibt er, danach `expired`,
Reboot-Bremse wieder frei) · `expireStaleCommands` ohne Poll · deregister (disabled, Befehle
abgebrochen, Audit, danach 401, zweiter Aufruf 401, Credentials ungültig) · `/update` (401 ohne,
200 mit, 200 in Quarantäne, 401 gesperrt, `signed:false`) · Backfill/Zeile je Credential · Rotation
nach 31 Tagen inkl. 48-h-Fenster und Ablauf danach · Rotation während laufendem Befehl verliert
kein Ergebnis · Rückfall auf `rmm_agents.credential_hash` wird nachgetragen · Massenwiderruf
(Vorschau ändert nichts, Ausführung sperrt alle, idempotent) · Redaktion vor dem Speichern.

Für die Testumgebung angepasst: `agentApi.register(...)` bekommt in `agent-api.test.js` jetzt ein
`agentFileInfo`-Stub (für `/update`).

### Nicht gelaufen: der Agent-Build

`dotnet --version` → **nicht vorhanden**. `docker` ebenfalls nicht. Weder `dotnet build` noch
`agent/build.sh` (wixl im Container) konnten hier laufen. Die C#-Änderungen sind entsprechend
konservativ gehalten und durchgelesen; die Stellen, an denen ich mir bewusst Mühe gegeben habe,
weil der Compiler sie sonst findet:

- `expiresAt` ist jetzt `DateTime?` statt eines `out var` in einer `&&`-Kette (definite assignment
  hätte den Bau sonst abgebrochen).
- `Task.WhenAny(work, Task.Delay(Timeout.InfiniteTimeSpan, ct))` statt `work.WaitAsync(ct)` —
  `WaitAsync` gibt es erst ab .NET 6 auf `Task<T>` und wirft; die Variante hier braucht keinen
  try/catch um den Normalfall und lässt die Ausnahme eines verwaisten Laufs nicht unbeobachtet.
- `Modes.Uninstall` → `Modes.UninstallAsync`: einziger Aufrufer ist `Program.cs:83` (geprüft).
- `Config.ClearEnrollmentToken()` hat einen Vorgabewert für `reason`, alle Aufrufer sind angepasst.

**Der Orchestrator muss `agent/build.sh` ausführen, bevor irgendetwas verteilt wird.**

### Migrationen 017/018 — Probe auf `doku_migtest`

Nicht hier gelaufen (kein Postgres). Die Abfragen für die Probe:

```bash
cd /opt/stack
docker compose exec -T postgresql psql -U authentik -d postgres \
  -c "CREATE DATABASE doku_migtest TEMPLATE doku"

# --- VORHER ---
docker compose exec -T postgresql psql -U authentik -d doku_migtest -c "
  SELECT count(*) AS agenten,
         count(*) FILTER (WHERE credential_hash <> '') AS mit_credential FROM rmm_agents;
  SELECT flag, scope, scope_id, enabled FROM rmm_feature_flags ORDER BY flag, scope;
  SELECT to_regclass('rmm_agent_credentials') AS tabelle_existiert_vorher;"

# --- ANWENDEN ---
docker compose exec -T postgresql psql -U authentik -d doku_migtest -v ON_ERROR_STOP=1 -f - \
  < doku/migrations/017_agent_killswitch.sql
docker compose exec -T postgresql psql -U authentik -d doku_migtest -v ON_ERROR_STOP=1 -f - \
  < doku/migrations/018_agent_credentials.sql

# --- NACHHER ---
docker compose exec -T postgresql psql -U authentik -d doku_migtest -c "
  -- 1. Notaus-Zeile da und AN
  SELECT flag, scope, enabled, updated_by FROM rmm_feature_flags WHERE flag = 'agent_commands';
  -- 2. Jedes Credential hat genau eine Zeile, valid_from = enrolled_at, keins befristet
  SELECT count(*) AS zeilen,
         count(*) FILTER (WHERE valid_until IS NULL) AS unbefristet,
         count(DISTINCT agent_id) AS agenten FROM rmm_agent_credentials;
  -- 3. Muss 0 ergeben: kein Agent ohne Zeile, keine Zeile ohne Agent
  SELECT count(*) AS agenten_ohne_zeile FROM rmm_agents a
   WHERE a.credential_hash <> ''
     AND NOT EXISTS (SELECT 1 FROM rmm_agent_credentials cr WHERE cr.credential_hash = a.credential_hash);
  -- 4. Muss 0 ergeben: höchstens ein unbefristetes Credential je Agent
  SELECT count(*) AS agenten_mit_zwei_aktuellen FROM (
    SELECT agent_id FROM rmm_agent_credentials WHERE valid_until IS NULL
     GROUP BY agent_id HAVING count(*) > 1) x;
  -- 5. Indizes
  SELECT indexname FROM pg_indexes WHERE tablename = 'rmm_agent_credentials' ORDER BY indexname;"

# --- ZWEIMAL ANWENDEN (beide sind idempotent) ---
docker compose exec -T postgresql psql -U authentik -d doku_migtest -v ON_ERROR_STOP=1 -f - \
  < doku/migrations/018_agent_credentials.sql   # muss ohne Fehler durchlaufen

docker compose exec -T postgresql psql -U authentik -d postgres -c "DROP DATABASE doku_migtest"
```

Erwartung: (1) eine Zeile, `enabled = true`; (2) `zeilen = unbefristet = agenten = mit_credential`
aus der Vorher-Abfrage; (3) und (4) **beide 0**; (5) vier Indizes (PK,
`idx_agent_credentials_agent`, `_live`, `_current`); zweiter Lauf ohne Fehler.

Migrationen 001–016 sind unangetastet (Bauregel 19).

### Anleitung für den Test-PC (AP-1)

Voraussetzung: `agent/build.sh` ist gelaufen, `agent/dist/EmhaCollector.msi` ist neu.

1. **Prüfen, dass kein Platzhalter mehr drinsteckt** (auf dem Build-Rechner):
   ```bash
   grep -c "emha_TOKENPLACEHOLDER" agent/dist/EmhaCollector.msi || echo "kein Platzhalter — richtig"
   ```
   Erwartung: kein Treffer. Vorher war es genau einer.
2. **Alte Installation entfernen** und dabei AP-5 prüfen: `msiexec /x EmhaCollector.msi /qn`.
   In doku muss der Agent danach auf **`disabled`** stehen (nicht mehr `active`), im Audit ein
   Eintrag `deregistered`. `C:\ProgramData\EMHA\Collector\collector.log` (vor dem Löschen kopieren)
   enthält „Beim Server abgemeldet (Deinstallation)".
3. **Frisch installieren, mit Token auf der Kommandozeile:**
   ```
   msiexec /i EmhaCollector.msi /qn ENROLLMENT_TOKEN=emha_… /l*v %TEMP%\emha.log
   ```
   Erwartung: Gerät meldet sich in doku, Dienst `EMHA Agent` läuft.
   `reg query HKLM\SOFTWARE\EMHA\Collector /v EnrollmentToken` → **nicht vorhanden**.
   (Im MSI-Protokoll `%TEMP%\emha.log` steht der Token noch — `MsiHiddenProperties` ist offen,
   siehe unten.)
4. **Fehlerfall prüfen** (das ist der eigentliche AP-1-Test): auf einem zweiten Rechner mit einem
   **widerrufenen** Token installieren. Die Installation gelingt (Return="ignore"), aber:
   `reg query HKLM\SOFTWARE\EMHA\Collector /v EnrollmentToken` → **nicht vorhanden**, und
   `collector.log` enthält „Enrollment-Token aus der Registry entfernt (endgültig abgelehnt,
   HTTP 401)". **Vorher blieb der Token dort unbegrenzt im Klartext stehen.**
5. **Ohne Token installieren:** `msiexec /i EmhaCollector.msi /qn`. Erwartung: Dateien da,
   keine Registrierung, `collector.log` nennt den Grund. Nachholen mit
   `EmhaCollector.exe --setup --enroll emha_…`.
6. **https-Zwang (AP-3):**
   `reg add HKLM\SOFTWARE\EMHA\Collector /v ServerUrl /t REG_SZ /d http://doku.emha.app /f`,
   Dienst neu starten. Erwartung: kein Datenverkehr, `collector.log` enthält „Serveradresse aus
   Registry ABGELEHNT". Danach zurücksetzen. Ebenso
   `EmhaCollector.exe --status --server http://beispiel.de` → „nicht gesetzt".
7. **Notaus (AP-2):** Flag `agent_commands` global aus, dann in doku einen `RUN_METRICS`-Befehl
   anlegen. Erwartung: Taskleistensymbol zeigt „Verbunden (Quarantäne)", der Befehl bleibt
   `queued`. Flag wieder an → derselbe Befehl läuft innerhalb von ~20 s.
8. **Rotation (AP-6):** in doku
   `UPDATE rmm_agent_credentials SET valid_from = now() - interval '31 days' WHERE agent_id = <id>`,
   dann bis zum nächsten Heartbeat warten (≤ 60 s). Erwartung: `collector.log` „Neues Credential
   vom Server übernommen", in `rmm_agent_credentials` zwei Zeilen (eine mit `valid_until` in ~48 h),
   Audit `credential-rotated` mit `actor = system`, Agent läuft ohne Unterbrechung weiter.

---

## 3. Wünsche an andere Bereiche

### An den doku-Console-Agenten (`doku/server.js`, `doku/public`)

1. **AP-9, die sechs verbleibenden Stellen.** `requirePermission(req, res, "rmm.view")` als erste
   Zeile in: `:2895` (`GET /api/agent/info`), `:2913` (`GET /api/agent/download/:kind`), `:3020`
   (`GET /api/customers/:id/agents`), `:3286` (`GET /api/rmm/flags`), `:3399`
   (`GET /api/agents/:id/commands` — liefert `output` und `exit_code` an jeden Angemeldeten),
   `:3429` (`GET /api/rmm/agent-versions`). In `rmm-routes.js` ist es erledigt.
2. **AP-7, Reveal-Auditierung.** `decryptIfAllowed` (`server.js:633-636`) schreibt bei jedem
   erfolgreichen Reveal `logAudit(..., action: "secret-revealed", ...)` mit Entität, Feldname und
   Kunde — **nie** mit dem Wert. Ein Eintrag je Datensatz und Aufruf, nicht je Feld. Das ist bei
   echten Kundendaten die relevanteste Audit-Lücke überhaupt: heute lässt sich nicht sagen, wer
   wessen Passwort gesehen hat.
3. **AP-8, Token-Obergrenze.** `server.js:2963-2964`: `expiresInDays` auf 1–90 begrenzen, `null`
   ablehnen. Zusätzlich Betreiberhandlung: die Altprofile 15 und 16 nachträglich befristen.
4. **AP-8, Route für den Massenwiderruf.** `POST /api/enrollment-profiles/:id/revoke-agents`,
   Recht `rmm.agent.revoke`, Pflicht-Begründung im Audit-Detail. Die Logik ist fertig:
   ```js
   const { revokeAgentsByProfile } = require("./agent-api");
   // Vorschau (GET oder ?preview=1):
   const p = await revokeAgentsByProfile(pool, req.params.id, { dryRun: true });
   res.json({ total: p.total, sample: p.agents.slice(0, 20).map(a => ({ id: a.id, hostname: a.hostname })) });
   // Ausführung:
   const r = await revokeAgentsByProfile(pool, req.params.id);
   await logAudit(pool, { entityType: "rmm_enrollment_profiles", action: "revoke-agents",
                          detail: `${r.total} Agenten gesperrt, ${r.cancelledCommands} Befehle abgebrochen — Begründung: ${grund}`, actor: currentUser(req) });
   ```
5. **AP-1, das letzte Stück** (Eigentümerentscheidung, siehe unten). Stand im heutigen `server.js`
   (Zeilen im aktuellen Baum nachgeschlagen, nicht aus dem Analysebericht übernommen):
   - `buildTokenizedMsi` (`:4061-4076`) patcht den Platzhalter `MSI_TOKEN_PLACEHOLDER` (`:4057`).
   - Aufrufer: `serveAgentMsi` (`:4143`, genutzt von `:4189` Standort-MSI und `:4193` Kunden-MSI)
     und `GET /api/enrollment-profiles/:id/msi` (`:4217`).
   - **`GET /api/enrollment-profiles/:id/package` (`:4242`) ist NICHT betroffen** — es legt die
     unveränderte MSI ins ZIP und übergibt den Token über `Installieren.ps1`
     (`msiexec … ENROLLMENT_TOKEN=$Token`, `installScript` `:4384`). Dieser Weg funktioniert mit
     der neuen MSI sofort und ohne jede Änderung.

   **Auswirkung ab dem nächsten Agent-Build:** die drei Patch-Routen antworten mit HTTP 500 und
   der Meldung „Das Installationspaket enthält keinen Platzhalter — bitte neu bauen." Das ist ein
   sauberer, ehrlicher Abbruch (`:4071`) und keine beschädigte Datei beim Kunden — aber die
   Oberfläche muss vorher oder gleichzeitig auf den Paket-Weg umgestellt werden, sonst greift ein
   Techniker in einen Knopf, der nicht mehr funktioniert. **Das ist der einzige harte
   Kopplungspunkt dieser Runde.**
6. **Oberfläche Notaus.** `GET /api/rmm/flags` liefert `FLAGS` unverändert weiter, `agent_commands`
   taucht also automatisch auf. Gewünscht: (a) ein **Bannerzustand** in der Agentenliste und im
   RMM-Überblick, solange irgendeine Zeile `agent_commands = false` ist — mit Wort und Zeichen,
   nicht nur Farbe (Bauregel 20/21); (b) die Zeile trägt `defaultEnabled: true`, die Verwaltung
   sollte „Standard: an" statt „Standard: aus" anzeigen; (c) eine Sicherheitsabfrage vor dem
   globalen Ausschalten mit der Zahl der betroffenen Geräte.
7. **Attention-Item „Rollout-Paket erneuern"** (AP-8): Profil läuft in < 7 Tagen ab **und** es
   hängen noch Agenten daran; ebenso ein Item für Profile ohne Ablaufdatum. Query-Bausteine:
   `rmm_enrollment_profiles.expires_at`, `rmm_agents.profile_id`.
8. **Agentenliste:** der Status `disabled` bedeutet ab jetzt meistens „sauber abgebaut" und nicht
   „von Hand deaktiviert". Bitte in der Liste entsprechend benennen (z. B. „abgemeldet") und
   `deregistered` im Verlauf anzeigen.
9. **Bestehende Befehlsausgaben** in `rmm_commands.output` sind **nicht** nachträglich redigiert
   (`redactOutput` wirkt ab jetzt). Bei den heutigen vier Befehlstypen entstehen keine
   Geheimnisse; wenn gewünscht, ist ein einmaliger Lauf über die Tabelle trivial.

### An den Orchestrator

10. **`doku/Dockerfile` braucht keine Änderung** — geprüft: es gibt keine neuen Top-Level-JS-Dateien,
    und `COPY migrations ./migrations` nimmt 017/018 mit.
11. `agent/build.sh` ausführen und die neue MSI ausliefern, bevor der Punkt 5 oben umgestellt wird.
12. CI auf dem VPS mit `TEST_DB=1` laufen lassen — die 13 neuen DB-Tests sind der eigentliche
    Nachweis dieser Runde.

### An den Lead Architect

13. Der Notaus ist ein Kandidat für das Console-Dashboard: ein sichtbarer Globalzustand
    („Befehlsauslieferung angehalten") gehört in die Attention Queue, nicht nur in die
    RMM-Einstellungen.

---

## 4. Offene Eigentümerentscheidungen

| # | Frage | Lage |
|---|---|---|
| 1 | **Code-Signing-Zertifikat bestellen** — Empfehlung OV + Cloud-HSM-Signierdienst (Weg B) | Kritischer Pfad. Ohne das bleibt der Reifegrad „Pilotbetrieb". Bestellliste in `docs/betrieb/agent-sicherheit.md` 9.1/9.2, abarbeitbar ohne Rückfrage. Ein USB-Token (Weg A) würde den Container-Build auf dem VPS unmöglich machen. |
| 2 | **AP-1 vollständig durchziehen?** | Der Arbeitsablauf ändert sich von „eine Datei doppelklicken" zu „ZIP auspacken, PS1 starten". Die Agent-Seite ist fertig, der Paket-Weg (`/package` + `Installieren.ps1`) funktioniert mit der neuen MSI unverändert; nur die drei Patch-Routen in `server.js` und die Oberfläche fehlen. **Achtung Kopplung:** siehe Wunsch 5. |
| 3 | **Bleibt `rmm.view` Standardrecht für jeden Angemeldeten?** | Heute sieht jeder Angemeldete das gesamte RMM aller Kunden. Die Prüfstellen sind gesetzt und wirken ab dem Moment, in dem das Recht über `GROUP_GRANTS` vergeben wird. Für den Eigenbetrieb vertretbar, für ein verkauftes Produkt nicht. |
| 4 | **Kundendimension in der Rechte-Matrix?** | `rmm-operator` darf `RESTART_SERVICE` auf jedem Gerät jedes Kunden. Nicht im Alleingang umgebaut — das ist eine Produktentscheidung mit Folgen für jede Route. |
| 5 | **Vier-Augen-Freigabe** für Reboot auf Servern, Massenwiderruf, Purge? | Nicht gebaut. Bei einem Ein-Personen-Betrieb blockiert es alles. Empfehlung: bauen, Feature Flag je Kunde, Standard **aus**, Notfall-Umgehung durch `admins` mit Pflichtbegründung. |
| 6 | **Rotationsfrist 30 Tage / Überlappung 48 h** | Von mir gesetzt (`CREDENTIAL_MAX_AGE_DAYS`, `CREDENTIAL_OVERLAP_HOURS` in `agent-api.js`). Wer ein Notebook hat, das monatelang aus ist: dessen Credential bleibt gültig, bis es sich meldet — bewusst so, sonst sperrt man Geräte aus, die nichts falsch gemacht haben. |
| 7 | **`ENROLLMENT_TOKEN` in `MsiHiddenProperties`** | Ob `wixl` das unterstützt, ist **nicht geprüft** (steht als Kommentar in `Package.wxs`). Bis dahin steht ein auf der Kommandozeile übergebener Token im MSI-Protokoll unter `%TEMP%` und in der Prozessliste. Zu prüfen beim nächsten Agent-Build. |
| 8 | **SPKI-Pinning** | Nicht gebaut. Empfehlung bleibt: nur auf die ISRG-Kette, abschaltbar, Standard aus — und erst, wenn ein Kunde mit TLS-aufbrechendem Proxy es braucht. Pinning auf das Blattzertifikat legt die Flotte alle 60 Tage still. |

---

## 5. Geänderte Dateien

**doku:** `agent-api.js`, `command-state.js`, `feature-flags.js`, `rmm-routes.js`, `rmm-monitor.js`,
`agent-api.test.js`, `command-state.test.js`, `feature-flags.test.js`,
`migrations/017_agent_killswitch.sql` (neu), `migrations/018_agent_credentials.sql` (neu).

**agent:** `Emha.Collector/Config.cs`, `Emha.Collector/Program.cs`, `Emha.Collector/Modes.cs`,
`Emha.Collector/ApiClient.cs`, `Emha.Collector/AgentService.cs`, `Emha.Collector/CommandRunner.cs`,
`Installer/Package.wxs`, `README.md`.

**docs:** `betrieb/agent-sicherheit.md` (neu), `betrieb/README.md` (eine Zeile),
`agent-api.openapi.yaml`, `current-state.md` (Reifegrad-Abschnitt + zwei Tabellenzeilen),
`plans/2026-09-22-umsetzung-doku-rmm.md` (dieser Bericht).

**Nicht angefasst:** `doku/server.js`, `doku/public/*`, `doku/Dockerfile`, `doku/checks.js`
(kein Arbeitspaket berührte ihn), `caddy/`, alle anderen Apps.
