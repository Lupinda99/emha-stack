# Agent-API — Prüfvorlage

Stand 2026-09-16, Collector 1.3.0. Beschreibt `doku/rmm/agent-api.js` (348 Zeilen), den Caddy-Block
für `doku.emha.app` und die Client-Seite in `agent/Emha.Collector/`.

## Vertrauensmodell

Ein Windows-Dienst auf einem Kundenrechner kann sich nicht per SSO anmelden. `/api/agent/v1/*` ist
deshalb der **einzige Pfad in der gesamten Umgebung, der nicht durch Authentik geht**. Alles andere
auf allen Hosts ist SSO-pflichtig.

Der Entwurf geht davon aus, dass ein Credential irgendwann abhandenkommt. Deshalb:

* Es gibt **keine Befehlswarteschlange**. Der Agent kann nichts ausführen, was der Server ihm sagt.
  Ein gestohlenes Credential erlaubt ausschließlich „Daten einreichen, die ein Mensch prüft".
* Eingereichtes Inventar landet **ausschließlich** in `rmm_inventory_uploads`. Kein Pfad dieses
  Moduls schreibt je in `general_devices`, `it_users` oder `network_overview`. Die Dokumentation
  ändert ein Mensch.
* Kunde und Standort kommen **immer aus dem authentifizierten Token, nie aus dem Body**. Ein Agent
  kann seine eigene Zugehörigkeit nicht behaupten.
* Gespeichert werden **nur SHA-256-Hashes** der Token. Klartext existiert einmal: im Moment der
  Ausgabe.

## Transportweg

```
Agent ──TLS──► Caddy (doku.emha.app) ──► doku:3000
```

Im Caddy-Block für `doku.emha.app`:

```
@agent path /api/agent/v1/*
handle @agent {
    import strip_client_identity          # entfernt alle X-Authentik-* aus der Anfrage
    reverse_proxy doku:3000 {
        header_up X-Internal-Auth {env.DOKU_INTERNAL_SECRET}
    }
}
handle { ... forward_auth authentik-server:9000 ... }     # alles andere
```

Beide Zweige stehen in `handle`-Blöcken. Grund: Caddy sortiert Direktiven nach interner Rangfolge,
nicht nach Dateireihenfolge — ein nacktes `forward_auth` daneben würde auch für den Agent-Pfad
gelten und die Trennung stillschweigend aufheben.

## Authentifizierung

Zwei verschiedene Geheimnisse, beide als `Authorization: Bearer <token>`, beide im Format
`emha_` + 43 Zeichen base64url (32 Byte aus `crypto.randomBytes`, 256 Bit):

| | Enrollment-Token | Agent-Credential |
|---|---|---|
| Gilt für | einen Standort, beliebig viele Geräte | genau ein Gerät |
| Herkunft | wird beim ersten MSI-Download je Standort erzeugt | wird bei `enroll` ausgegeben |
| Liegt beim Client | Klartext in `HKLM\SOFTWARE\EMHA\Collector\EnrollmentToken`, bis das Enrollment einmal geklappt hat | `%ProgramData%\EMHA\Collector\credential.bin`, DPAPI `LocalMachine`, Ordner-ACL nur SYSTEM + Administratoren |
| Erlaubt | nur `enroll` | `metrics`, `inventory` |
| Prüfung | `token_hash`, `enabled`, `revoked_at`, `expires_at`, `max_uses` vs. `use_count` | `credential_hash`, Status ≠ `revoked`/`disabled` |

`status = 'quarantined'` darf weiterhin melden — das ist gewollt.

## Endpunkte

### `POST /api/agent/v1/enroll` — Bearer: Enrollment-Token, Body ≤ 64 KB

```json
{ "hostname": "PC-01", "machineGuid": "…", "smbiosUuid": "…", "serialNumber": "…",
  "adObjectGuid": "…", "collectorVersion": "1.3.0",
  "os": "Windows 11 Pro 24H2", "deviceType": "Notebook",
  "ipAddress": "10.0.1.5", "macAddress": "AA:BB:CC:…" }
```

Pflicht: `hostname` **und** mindestens eines von `machineGuid` / `smbiosUuid`. Identitätsfelder
werden getrimmt, geschweifte Klammern entfernt, großgeschrieben. Alle Freitextfelder werden hart
abgeschnitten (200 / 60 / 45 / 17 / 40 Zeichen).

Dann: existiert im selben Kunden bereits ein Agent mit dieser `machineGuid` oder `smbiosUuid`, wird
**dessen Datensatz aktualisiert und ein neues Credential ausgegeben**. Sonst ein neuer Datensatz.
Beim neuen Datensatz wird gegen `general_devices` desselben Kunden abgeglichen; verknüpft wird nur
bei einem Treffer auf einem *Identitätsfeld*, nie auf Namen allein. Angelegt wird hier nie etwas.

Antwort: `{ agentId, credential, deviceLinked, metricsIntervalSeconds: 300 }`.

Rate Limit auch im Fehlerfall, Schlüssel ist der **Tokenhash, nicht die IP** (hinter Kunden-NAT
kommen alle Geräte eines Standorts von derselben Adresse).

### `POST /api/agent/v1/metrics` — Bearer: Credential, Body ≤ 64 KB

Zahlenfelder werden auf `Number.isFinite` geprüft, Boolesche auf echten Typ, sonst `null`.
`disks` wird auf 16 Einträge gekürzt. `collectedAt` wird als `timestamptz` gecastet, bei `null`
`now()`. Ist der Agent keinem Gerät zugeordnet: `202 { accepted:false, reason:"device_not_linked" }`
und die Messwerte werden **verworfen** — bewusst, sie hätten keinen Bezugspunkt.

### `POST /api/agent/v1/inventory` — Bearer: Credential, Body ≤ 8 MB

Das gesamte JSON wird unverändert als `jsonb` in `rmm_inventory_uploads.payload` abgelegt, plus
`customer_id`/`location_id` **aus dem Agenten**. Keine Verarbeitung, keine Übernahme. Ein Mensch
sichtet es später in der Oberfläche.

## Grenzen

| | |
|---|---|
| Rate Limit | 30 Anfragen/Minute je Credential bzw. je Enrollment-Tokenhash |
| Body | 64 KB Messwerte, 8 MB Inventar (eigener Parser, nicht der globale von doku) |
| Zähler | im Prozessspeicher, kein Redis; überlebt keinen Neustart |
| Client-Timeout | 60 s |
| Offline-Warteschlange | 600 Dateien in `%ProgramData%\EMHA\Collector\spool`, älteste fliegen zuerst |

Der Collector liest **keine** Passwörter, Hashes, Kerberos-Geheimnisse oder privaten Schlüssel. Die
einzige ausgehende Verbindung außer der zu emha.app ist `api.ipify.org`, und nur auf ausdrückliche
Anforderung mit `--public-ip` (Vorgabe: aus).

## Was ich selbst für prüfenswert halte

Nicht erschöpfend — das ist der Punkt der Übung. Aber wer prüft, soll hier anfangen:

1. **Der Collector erzwingt kein `https`.** Die Serveradresse kommt aus `HKLM\SOFTWARE\EMHA\Collector\ServerUrl`
   und wird ungeprüft verwendet. Steht dort `http://`, geht der Bearer-Token im Klartext über die
   Leitung. Schreiben darf den Wert nur ein lokaler Administrator — trotzdem fehlt hier eine
   Prüfung, die nichts kostet.

2. **Der Enrollment-Token liegt im Klartext in `HKLM\SOFTWARE`**, bis das Enrollment einmal
   geklappt hat. Dieser Zweig ist für *jeden* lokal angemeldeten Benutzer lesbar. Klappt das
   Enrollment nie (kein Netz, Token abgelaufen), bleibt er dort dauerhaft stehen. Mit ihm kann man
   einen eigenen Agenten in den Standort des Kunden einbuchen.

3. **Die automatisch erzeugten Standort-Token haben weder Ablauf noch Nutzungsgrenze.**
   `expires_at` und `max_uses` bleiben `NULL`. Der einzige über die Oberfläche von Hand erzeugte
   Token hat 30 Tage Ablauf — der automatische Weg ist also der laxere. Inkonsistent.

4. **Der Token steckt im Klartext in der MSI.** Wer die Installationsdatei hat, hat den Token des
   Standorts. Sie liegt beim Kunden üblicherweise auf einer Freigabe.

5. **Übernahme eines bestehenden Agenten.** Wer den Enrollment-Token besitzt *und* die
   `machineGuid` eines vorhandenen Geräts kennt, bekommt über den Update-Zweig von `enroll` ein
   gültiges Credential für genau diesen Datensatz — das echte Gerät verliert seins stillschweigend.
   Die `machineGuid` ist kein Geheimnis.

6. **Das Inventar wird ungeprüft als `jsonb` gespeichert.** Größe und Verschachtelungstiefe sind
   nur über die 8-MB-Grenze begrenzt. Die Ausgabe in der Oberfläche muss also sauber escapen —
   die Prüfung gehört dorthin, nicht hierher.

7. **Das Rate Limit liegt im Prozessspeicher.** Ein Neustart von doku setzt alle Zähler zurück.
   Bei einer zweiten Instanz wäre es wirkungslos.

8. **DPAPI `LocalMachine` schützt nicht gegen den lokalen Administrator.** Das ist bekannt und
   hingenommen: wer auf dem Rechner Administrator ist, kommt an das Credential. Es ist deshalb je
   Gerät verschieden und einzeln sperrbar.


## Maschinenlesbarer Vertrag (Kap. 152)

Die verbindliche Beschreibung aller Endpunkte liegt als OpenAPI 3.1 in
`docs/agent-api.openapi.yaml` und wird mit `docker run --rm -v "$PWD/docs:/d:ro" redocly/cli lint /d/agent-api.openapi.yaml`
geprüft. Dieser Text hier erklärt das Warum; die YAML sagt das Was.

## Änderungen am Vertrag

| Version | Datum | Agent | Änderung | Art |
|---|---|---|---|---|
| 1.0 | 2026-09-16 | Collector 1.1 | `enroll`, `metrics`, `inventory` | — |
| 1.1 | 2026-09-16 | Collector 1.2 | `enroll` trägt zusätzlich `os`, `deviceType`, `ipAddress`, `macAddress` | additiv |
| 1.2 | 2026-09-16 | Agent 2.0 | `heartbeat`, `GET commands`, `POST commands/{id}/result`; `inventory`-Antwort trägt `suggestions` | additiv |
| 1.2 | 2026-09-26 | — | `heartbeat`-Antwort trägt `serverTime` (ISO 8601, Serveruhr) für Ablaufvergleiche ab Agent 2.7 | additiv |
| 1.5 | 2026-10-02 | Agent 2.8 | Signierte Befehle (docs/rmm/signatur-format.md): `GET trustlist` (ETag/304), `heartbeat`-Antwort trägt `agentId`, `customerId`, `trustlistEtag`, `policy.signedCommands`; Befehle tragen `signature`, RUN_SCRIPT `script_signature` + `script.scriptId`/`version`; Ergebnis darf `signature` (Klasse) tragen; Agenten < 2.8 bekommen in „erzwingen“ keine signaturpflichtigen Typen | additiv |

Regel: additive Felder brechen keinen alten Agenten (Collector 1.x ignoriert `suggestions` und
kennt `heartbeat` nicht — er läuft weiter wie bisher). Eine Änderung, die ein Feld umdeutet oder
entfernt, bekäme `/api/agent/v2/`.

## Seit Agent 2.0 (Dienstmodus)

Der Kopfkommentar von `agent-api.js` sagte bis Version 1.x „es gibt keine Befehlswarteschlange".
Das stimmt nicht mehr. Die Sicherheitsgrenze heißt jetzt:

1. Befehle **entstehen** nur mit SSO-Nutzer und Recht `rmm.command.<typ>` (permissions.js), aus
   einem festen Katalog (command-state.js: `RUN_INVENTORY`, `RUN_METRICS`, `RESTART_SERVICE`,
   `REBOOT`) mit Ablauf je Typ. `REBOOT` verlangt zusätzlich das Feature Flag `reboot_command`.
2. Der Agent **holt** Befehle ab (Poll alle 20 s), der Server erreicht ihn nie. Ein gestohlenes
   Credential kann Befehle abholen, die ein Berechtigter für genau diesen Agenten angelegt hat,
   und Ergebnisse melden — sonst nichts.
3. Jeder Befehl hat UUID, Ziel-Agent und `expires_at`; der Agent führt eine ID genau einmal aus
   (lokale Historie `commands.json`, VOR der Ausführung geschrieben). Ergebnisse tragen eine
   `resultId`; eine Wiederholung ändert nichts.
4. `quarantined` bekommt leere Befehlslisten, meldet aber weiter (Kap. 116). `revoked` bekommt
   überall 401, offene Befehle werden beim Sperren abgebrochen (Kap. 115).

Tests: `doku/agent-api.test.js` (11 Fälle gegen eine Wegwerf-Datenbank, `scripts/ci.sh`).
