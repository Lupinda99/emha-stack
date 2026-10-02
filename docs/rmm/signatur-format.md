# Signaturformat v1 für RMM-Befehle und Skriptversionen

Verbindlich für doku (Paket H2, `doku/lib/webauthn-verify.js`, `doku/lib/signing.js`) und den Agenten 2.8 (Paket H3,
`agent/Emha.Collector/Core/CommandSignature.cs`, `TrustList.cs`, README §2.8). §1–§7 sind die abgestimmte Fassung vom
2026-10-02 (Planung + Festlegungen aus dem Agent-Bau); §8 beschreibt, wie der Server sie umsetzt und wo er
darüber hinausgeht. Ändert sich hier etwas, beide Seiten nachziehen und die Testvektoren neu erzeugen
(`agent/Emha.Collector.Tests/vectors/make-vectors.mjs`, Kopie in `doku/test/vectors/` — Wächter
`scripts/test/signature-agent-parity.test.js`).
Grundlage: Konzept „RMM-Signatur“ (2026-09-26) Variante V1. Kryptographie: WebAuthn ES256 (ECDSA P-256, SHA-256).
Vertrauensanker: Offline-Schlüssel der Release-Signatur (`agent/release/sign-release.mjs`, Prüfung `UpdateKeys.PublicKeyPem`
im Agent, `doku/agent-update-public.pem` im Server).

## 1. Vertrauensliste
```json
{ "v": 1, "rp_id": "<DOMAIN>", "generated_at": "<ISO>", "min_mode": "off|warn|enforce (optional)",
  "keys": [ { "kid": "<credentialId base64url>", "user": "<username>", "alg": "ES256", "spki": "<base64 DER SubjectPublicKeyInfo P-256>",
              "name": "<Anzeigename>", "created_at": "<ISO>", "revoked_at": null } ] }
```
`min_mode` (Review Welle H, M3; Format bleibt v1): signierter **Mindestmodus** für alle Agenten ab 2.8. Fehlt das Feld, gilt
`off`; steht es da, muss es genau `off`, `warn` oder `enforce` sein — sonst ist die ganze Liste ungültig (Agent und Server).
Wirksamer Modus = der strengere von Richtlinie `signedCommands` (§5, kommt unsigniert vom Server) und `min_mode` der geltenden
Liste; ohne gültige Liste gilt die Richtlinie. Weil `min_mode` mitsigniert ist, kann ein übernommener Server oder eine gestohlene
Sitzung ihn nicht senken — nur eine neu offline signierte Liste. Ein `generated_at` mehr als **10 min** in der Zukunft wird
abgelehnt (Signierskript nach der Uhr des Arbeitsplatzes, Server beim Hochladen, Agent beim Annehmen nach der Serverzeit ±24 h):
sonst ließe der Rückspielschutz jede spätere, echte Liste als „älter“ scheitern. Eine Liste mit **gleichem** Stand,
aber anderem Inhalt als die angenommene wird ebenfalls abgelehnt (sonst könnte ein Server zwischen zwei so signierten Listen
hin und her schalten); dieselbe Liste mit neuer Signatur gilt als unverändert.
Signiert als `{ "trustlist": <obj>, "sig": "<base64 ECDSA-P256-DER über SHA-256(kanonisches JSON von trustlist)>", "signed_at": "<ISO>" }`.
Kanonisches JSON = Schlüssel rekursiv alphabetisch sortiert, keine Leerzeichen, UTF-8. Signierer: `node agent/release/sign-trustlist.mjs trustlist.json > trustlist.signed.json`
(neues Skript neben `sign-release.mjs`, derselbe private Schlüssel `%USERPROFILE%\.emha\agent-update-signing.pem`).
Server: `GET /api/rmm/signing-keys/trustlist.json` (unsigniert, Admin, Export), `POST /api/rmm/signing-keys/trustlist` (Admin, lädt signierte Liste hoch,
Server prüft `sig` gegen den Release-Public-Key und lehnt ab, wenn eine `kid` nicht in `rmm_signing_keys` steht oder dort widerrufen ist).
Agent: `GET /api/agent/v1/trustlist` (Bearer-Agent-Credential, ETag/304) → Signatur prüfen → Cache in `%ProgramData%\<Marke>\trustlist.signed.json`;
ungültige Antwort = alte Liste behalten; Abruf stündlich und beim Start. Ohne gültige Liste gelten in `enforce` alle Signaturen als ungültig.

## 2. Kanonische Nutzlasten (Schlüssel sortiert, keine Leerzeichen)
- Skriptversion: `{"kind":"script","name":"<Skriptname>","script_id":<int>,"sha256":"<hex SHA-256 des Skripttexts UTF-8>","v":1,"version":<int>}`
- Befehl: `{"agent_id":<int>,"command_id":<int>,"customer_id":<int>,"expires_at":"<ISO>","kind":"command","machine_guid":"<guid>","nonce":"<16 Byte base64url>","not_before":"<ISO>","params_sha256":"<hex SHA-256 des kanonischen JSON der params ohne Geheimnisfelder>","script_sha256":"<hex>|null","secrets_sha256":"<hex SHA-256 des kanonischen JSON der entschlüsselten Geheimnisse>|null","type":"<TYP>","v":1}`
Challenge = SHA-256(Nutzlast-String) als 32 Bytes.

## 3. Signaturobjekt (gespeichert in `rmm_commands.signature` bzw. `rmm_script_versions.signature`, 1:1 an den Agent geliefert)
```json
{ "v": 1, "kid": "<base64url>", "payload": "<kanonischer Nutzlast-String>", "client_data": "<base64url clientDataJSON>",
  "authenticator_data": "<base64url>", "signature": "<base64url DER-ECDSA>" }
```
Browser: `navigator.credentials.get({ publicKey: { challenge, rpId: DOMAIN, allowCredentials: [eigene kids], userVerification: "required", timeout: 60000 } })`.

## 4. Prüfung (Server beim Annehmen, Agent vor dem Ausführen – identische Schritte)
1. `kid` steht in der Vertrauensliste, `revoked_at` null.
2. `clientDataJSON`: `type == "webauthn.get"`, `challenge == base64url(SHA-256(payload))`, `origin` ist `https://<host>` mit host == rp_id oder host endet auf `.`+rp_id.
3. `authenticatorData`: Bytes 0–31 == SHA-256(rp_id); Flags-Byte 32: UP (Bit 0) und UV (Bit 2) gesetzt.
4. ES256: ECDSA-P-256-Prüfung der DER-Signatur über SHA-256(authenticatorData ‖ SHA-256(clientDataJSON)) mit `spki` der kid.
5. Nutzlast gegen den tatsächlich erhaltenen Befehl: `kind`, `command_id`, `agent_id`, `machine_guid` (Agent: eigene), `customer_id`, `type`,
   `params_sha256`, `script_sha256`, `secrets_sha256` müssen übereinstimmen – der Agent berechnet die Hashes selbst aus dem, was er bekommen hat.
   `not_before ≤ jetzt ≤ expires_at` mit ±5 min Toleranz (Agent nutzt `Core/ClockSync`).
6. RUN_SCRIPT: Skriptsignatur (`kind: script`) genügt (Stufe 1); `sha256` muss dem erhaltenen Skripttext entsprechen, `script_id`/`version` dem Befehl.
   Liegt zusätzlich eine Befehlssignatur vor, werden beide geprüft.
Ergebnis-Klassen: `ok`, `missing`, `invalid` (Krypto/Challenge/rpId), `unknown_key` (kid fehlt/widerrufen), `expired`, `mismatch` (Nutzlast ≠ Befehl), `no_trustlist`.

## 5. Signaturpflichtige Typen und Policy
Katalog `doku/command-state.js`: jeder Typ bekommt `signed: true|false`. `true` für RUN_POWERSHELL, RUN_CMD, RUN_SCRIPT (per Skriptsignatur), TERMINAL_OPEN,
REBOOT nur bei `device_type` server/dc, Datei-Schreiben/-Übertragen zum Gerät, Registry-Schreiben, WINGET_INSTALL außerhalb des Katalogs (prüfen, ob es das gibt).
Inventar, Metriken, Proben, Dienste neu starten, Lesen bleiben `false`.
Policy `signed_commands`: `off` (Agent ignoriert Signaturen, heutiges Verhalten) · `warn` (Agent führt aus, meldet im Ergebnis `signature: <Klasse>`,
Server zeigt Warnhinweis und Attention „n unsignierte Befehle in 24 h“ je Kunde) · `enforce` (Agent lehnt signaturpflichtige Typen ohne `ok` ab:
Ergebnis `failed`, Grund „Signatur: <Klasse>“; Server reiht in `enforce` keine unsignierten signaturpflichtigen Befehle und keine unsignierten Skriptversionen
für Automatik ein, Agents < 2.8.0 bekommen in `enforce` keine signaturpflichtigen Typen – Ablehnungsgrund „Agent zu alt für signierte Befehle“).
`enforce` lässt sich nur setzen, wenn ≥ 2 aktive Schlüssel in der hochgeladenen Vertrauensliste stehen. Zustellung an den Agent im vorhandenen Policy-Objekt
(`Policy.cs`) als `signedCommands: "off"|"warn"|"enforce"`. Der Agent nimmt davon und vom `min_mode` der Vertrauensliste (§1) den strengeren;
hebt die Liste den Modus an, steht im Ergebnis „(Modus „enforce“ erzwungen durch die Vertrauensliste)“ und in `--status` die Quelle.

## 7. Festlegungen aus dem Agent-Bau (H3, 2026-10-02 – verbindlich für H2, Agent 2.8.0 setzt sie so um)
Quelle: `agent/README.md` §2.8 im Branch `feat/vb-agent-28` (Feldtabelle `security`, Abschnitt „Strenger als Format“, Pflicht-Test) und Vektoren
`agent/Emha.Collector.Tests/vectors/` (canonical 8, trustlist 4, commands 37; erzeugt von `make-vectors.mjs`) – H2 prüft seine Umsetzung gegen dieselben Dateien.
1. `command_id` ist die UUID des Befehls als String (doku nutzt UUIDs), kein int.
2. Heartbeat-Antwort liefert `agentId`, `customerId` und optional `trustlistEtag` (Agent lädt die Vertrauensliste bei neuem ETag sofort).
3. Zustellung: Befehlsobjekt trägt `signature` (Befehlssignatur) und `script_signature` (Skriptsignatur; alternativ `script.signature`); das Skriptobjekt trägt
   `script.scriptId` und `script.version` zusätzlich zu `params.versionId`, damit §4.6 prüfbar ist.
4. Kanonische Sortierung = JS `Object.keys().sort()` (UTF-16-Code-Units). Vertrauenslisten-`sig` darf DER oder P1363 sein (wie `sign-release.mjs`).
5. Origin-Prüfung: `origin` muss exakt der Host der ServerUrl des Agenten sein (doku-Host), nicht irgendeine Unterdomain – auf Kundendomains liegen Kundenseiten.
6. Grenzen: Serveruhr/`expires_at` höchstens 24 h nach `not_before`; ausgeführte signierte Befehls-IDs sind gegen Wiederholung gesperrt (Agent-Datei `signed-replay.txt`);
   eine Vertrauensliste mit kleinerem `generated_at` als die gespeicherte wird als Rückspiel abgelehnt.
7. Signaturpflichtige Typen zusätzlich: `REMOTE_INSTALL` (startet EXE als SYSTEM), `SHUTDOWN` und `REBOOT_PROMPT` auf Servern. H2 übernimmt die Typliste aus
   `agent/README.md` §2.8 exakt (Katalogfeld `signed` und die Serverklasse müssen identisch sein, sonst blockiert `enforce` falsche Befehle).
8. Ergebnisfeld `signature` kommt in allen Modi mit (auch `off`); Server speichert es immer, zeigt es ab `warn`.
9. Köderdateien melden über `POST /api/agent/v1/help` mit `kind:"canary"` (Pfad, Art, Zeit, Prozess, Benutzer); Policy-Block `canary` im agentView:
   `{enabled, action:"alert"|"isolate", count, paths[], isolateDelaySeconds (Vorgabe 0), allowHosts[], deadmanHours}`; Isolation erst ab ≥ 2 geänderten Ködern in 10 min.
10. Bekannte Grenze (Backlog 2.9): der Modus `signedCommands` kommt unsigniert, ein übernommener Server kann auf `off` stellen → signierter Mindestmodus in der Vertrauensliste.
    **Umgesetzt im Review Welle H (M3) noch für 2.8.0:** `min_mode` in der Liste (§1), siehe §8.11.

## 6. Ablauf im Browser (doku)
Ad-hoc-Befehl signaturpflichtigen Typs: `POST …/commands` mit `sign: true` legt den Befehl mit Status `awaiting_signature` an (nicht zustellbar, Ablauf 5 min)
und liefert `command_id` + kanonische Nutzlast; Browser signiert; `POST …/commands/:id/signature` prüft, speichert, gibt den Befehl frei (Status wie heute).
Skriptversion veröffentlichen: Antwort liefert Nutzlast, Browser signiert, `POST …/scripts/:id/versions/:v/signature`. Ohne registrierten Schlüssel:
`off` → unsigniert wie heute; `warn` → unsigniert mit Hinweis; `enforce` → Abbruch mit Hinweis „Schlüssel registrieren“. Massenaktionen und Jobs laufen nur über
Bibliotheksskripte (Stufe 1), nie über Ad-hoc-Text – eine Signatur je Version statt je Gerät.

## 8. Umsetzung im Server (doku, Paket H2) — Ergänzungen und Abweichungen

Stand 2026-10-02. Die Prüfung im Server (`doku/lib/webauthn-verify.js`) ist eine Zeile-für-Zeile-Entsprechung von
`CommandSignature.Verify`: dieselbe Reihenfolge der Schritte, dieselben Klassen, dieselben Zusatzregeln aus §7
(Origin genau der doku-Host, `crossOrigin: true` ungültig, Nutzlast exakt kanonisch mit genau den v1-Feldern,
Fenster höchstens 7 Tage, P1363 für die Listensignatur hilfsweise). Alle 37 Befehls-, 8 Kanonisierungs- und 7
Listen-Vektoren (3 davon mit `min_mode`) ergeben im Server dieselbe Klasse wie im Agenten (`doku/lib/webauthn-verify.test.js`).

1. **Routen** (§1, §6): `GET /api/rmm/signing-keys/trustlist.json` (Export, Admin), `POST /api/rmm/signing-keys/trustlist`
   (Upload `{signed}`, Admin), `POST /api/rmm/signing-keys/registration` + `POST /api/rmm/signing-keys` (Schlüssel
   anlegen), `POST /api/rmm/signing-keys/:id/revoke`, `POST /api/commands/:id/signature` (Befehlssignatur; `:id` ist die
   UUID — derselbe Präfix wie `/api/commands/:id/cancel`), `GET /api/rmm/scripts/:id/versions/:v/signing` (Nutzlast
   einer Version) und `POST /api/rmm/scripts/:id/versions/:v/signature`; `:v` ist die Versionsnummer.
   Agent: `GET /api/agent/v1/trustlist` (Bearer, ETag in Anführungszeichen, 304, 404 ohne gültige Liste).
2. **Anlegen statt `sign: true`** (§6): der Browser schickt bei jeder schreibenden Anfrage den Kopf `X-Doku-Sign: 1`,
   wenn er WebAuthn kann. Braucht ein Befehl eine Befehlssignatur (Typ pflichtig, Modus warnen/erzwingen, Agent ab
   2.8, MachineGuid bekannt) und hat der Techniker einen nutzbaren Schlüssel (hier aktiv UND aktiv in der
   hochgeladenen Liste), antwortet die anlegende Route mit **202** `{status: "awaiting_signature", id, signing:
   {commandId, payload, rpId, allowCredentials, mode, …}, result}` — `result` ist die Antwort, die die Route ohne
   Signatur gegeben hätte. Wege ohne den Kopf (Assistent, API, Automatik) können nicht signieren: in „warnen“
   unsigniert mit Hinweis (`signatureNotice`), in „erzwingen“ abgelehnt.
3. **Ablauf** (§6): `awaiting_signature` ist nicht zustellbar und wird nach **5 Minuten** `expired`. `expires_at` des
   Befehls (= `expires_at` der Nutzlast) enthält das Signierfenster und, falls der Befehl riskant ist, die Bedenkzeit;
   der Bedenkzeit-Antrag entsteht erst nach der angenommenen Signatur. Signieren darf nur, wer den Befehl angelegt
   hat, mit einem eigenen Schlüssel. In „warnen“ kann er stattdessen ausdrücklich ohne Signatur freigeben
   (`{unsigned: true}`, Verlauf `command-unsigned`); Abbrechen über `/api/commands/:id/cancel`.
4. **Nur im Server**: Signaturzähler (`authenticatorData` Bytes 33–36) muss steigen (beide 0 ist erlaubt); ein
   Rückschritt lehnt ab und **widerruft den Schlüssel** (Verdacht auf Klon). Ein hier widerrufener Schlüssel gilt
   im Server sofort als `unknown_key`, auch wenn die hochgeladene Liste ihn noch aktiv führt (die Seite meldet das).
5. **Vertrauensliste hochladen** (§1): Signatur gegen `doku/agent-update-public.pem` (DER, hilfsweise P1363),
   `rp_id` = DOMAIN dieser Installation, `generated_at` nicht älter als die geltende (sonst lehnten die Agenten sie
   als Rückspiel ab), jede `kid` hier registriert, `spki` gleich der Registrierung, kein in der Liste aktiver
   Schlüssel hier widerrufen, nur ES256-Einträge, `generated_at` höchstens 10 min nach der Serverzeit, bei gleichem
   Stand wie die geltende nur derselbe Inhalt (409), `min_mode`
   (falls da) off|warn|enforce und `enforce` nur mit ≥ 2 aktiven Schlüsseln in der Liste. Die Liste wird bei **jedem**
   Laden erneut gegen den Release-Schlüssel geprüft — eine von Hand in `rmm_trustlist` eingefügte Zeile zählt nie. ETag =
   `"` + erste 32 Hex von SHA-256(kanonische Liste ‖ `\n` ‖ sig) + `"`; derselbe Wert steht im Heartbeat als `trustlistEtag`.
6. **Export** (§1): `{v: 1, rp_id: DOMAIN, generated_at: <jetzt>, [min_mode,] keys: [...]}` mit allen registrierten Schlüsseln,
   widerrufene mit `revoked_at`; `?minMode=warn|enforce` (Seite Signierschlüssel, Auswahl „Mindestmodus“) schreibt
   `min_mode` dazu (`off` = Feld fehlt, `enforce` nur mit ≥ 2 aktiven Schlüsseln, sonst 400). Das Signierskript zeigt den
   Mindestmodus groß an und signiert keine Liste mit Stand in der Zukunft. Signieren: `node agent/release/sign-trustlist.mjs trustlist.json` schreibt
   `trustlist.signed.json` neben die Eingabe (mit Umleitung `> datei` auf die Standardausgabe); die Ausgabe ist reines
   ASCII (Umlaute als `\u`-Folge), damit eine PowerShell-Umleitung nichts verändert — der Upload liest auch UTF-16.
7. **Einordnung als Server** (§5, §7.7): REBOOT/SHUTDOWN/REBOOT_PROMPT sind pflichtig, wenn das gemeldete
   Betriebssystem fehlt, „Server“ enthält, ein Mehrbenutzer-Windows ist (multi-session / Virtual Desktops) oder die
   Geräterolle eine Server-Rolle ist — im Zweifel Server, wie der Agent (ProductType unlesbar = Server).
8. **Automatik in „erzwingen“**: nur RUN_SCRIPT mit gültig signierter Version (Schlüssel aktiv); unsignierte Versionen
   und signaturpflichtige Befehle ohne Menschen werden nicht eingereiht und landen im Sperrprotokoll
   (`rmm_signature_blocks`, Attention „n Skripte unsigniert – Automatik ausgesetzt“). „Fernsteuerung automatisch
   einrichten“ pausiert in „erzwingen“ (REMOTE_INSTALL braucht einen Menschen); die Neustart-Steuerung kann
   Servern in „erzwingen“ keine Rückfrage und keinen Neustart schicken.
9. **Versionsmatrix**: in „erzwingen“ lehnt `refusal()` signaturpflichtige Typen an Agenten < 2.8.0 ab
   („Agent zu alt für signierte Befehle“); vor dem Umschalten eingereihte Befehle schließt die Zustellung als
   `failed` mit demselben Grund ab, statt sie einem Agenten zu geben, der nicht prüft.
10. **Ergebnisfeld** (§7.8): `signature` (eine der sieben Klassen) wird immer gespeichert (`rmm_commands.signature_state`),
   gezeigt ab „warnen“. Ablehnung durch das Gerät (failed, Exitcode 7, „Signatur: …“) und durch den Server erzeugen
   Verlauf `signature-rejected` und das Ereignis `rmm.signature_rejected` (warning; Gerät, Klasse, wer abgelehnt hat).
11. **Signierter Mindestmodus (Review Welle H, M3; vorher Backlog 2.9, §7.10)**: der Modus der Richtlinie kommt
   unsigniert — ein übernommener Server oder eine gestohlene Sitzung mit dem Recht, Richtlinien zu ändern, könnte ihn auf
   „aus“ stellen. Dagegen trägt die offline signierte Liste `min_mode` (§1). Wirksam ist überall der strengere Wert
   (`lib/signing.js effectiveMode`): Tor beim Anlegen, Automatik, „ohne Signatur senden“ (nur in „warnen“),
   Versionsmatrix bei der Zustellung, „Fernsteuerung automatisch einrichten“, Bibliothek. `PUT /api/rmm/policies` lehnt
   einen geänderten Wert unter `min_mode` mit 400 ab (`field: signedCommands`, `minMode`); `GET …/policies/effective`
   zeigt den wirksamen Wert mit Herkunft `{scope: "trustlist"}`, der Katalog markiert schwächere Werte „wirkt nicht“.
   Gesenkt wird `min_mode` nur mit einer neu exportierten, offline signierten Liste ohne bzw. mit kleinerem Wert.
   Grenze: ein Agent ohne angenommene Liste (neu installiert, Zwischenspeicher verloren) folgt der Richtlinie — und
   ein übernommener Server kann ihm eine ältere gültige Liste ohne `min_mode` geben; erst eine angenommene Liste mit
   `min_mode` schützt (ältere lehnt der Rückspielschutz dann ab).
12. **CMD-Skripte (Review Welle H)**: eine reine Skriptsignatur (Stufe 1) bindet weder `params.args` noch die
   Geheimnisse. cmd.exe setzt `%EMHA_NAME%` als Text in die Zeile und liest sie danach — ein Wert mit
   `& | < > ^ " ( ) % !` oder einem Steuerzeichen wäre dort Code. Für `script.language == "cmd"` ohne Befehlssignatur
   ergibt so ein Wert `mismatch` (Agent: `SignaturePolicy.ArgumentRule` nach der Kryptoprüfung; Server:
   `enqueue()` lehnt in „erzwingen“ beim Anlegen ab, `lib/signing.js unboundCmdArgument`). PowerShell bekommt Werte
   als Daten (Umgebung bzw. benannte Argumente) und ist nicht betroffen. Nicht gebunden bleibt außerdem
   `script.language` selbst (nicht im UI änderbar, nur in der Datenbank) — Kandidat für Format v2.
