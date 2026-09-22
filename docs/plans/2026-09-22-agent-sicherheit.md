# Sicherheitsbericht Agent/RMM + Console-API (Analysephase, 2026-09-22)

Auftrag: `docs/superpowers/plans/2026-09-22-auftrag-analyse-security-rmm.md`.
Rahmen: `docs/superpowers/plans/2026-09-22-ops-console-agent-rahmen.md`.
Nur gelesen; keine Änderung an Code, Daten oder Konfiguration. Alle Aussagen sind am Quelltext
belegt (Datei:Zeile, Stand `feat/ops-console`). Nicht ausgeführt wurden Tests, kein Zugriff auf den
VPS — Laufzeitaussagen stammen aus `docs/sicherheit-audit-2026-09-16.md` und `docs/current-state.md`.

Vorwegnahme der Kernaussage (Abschnitt 6 begründet sie):
**Der Agent darf nicht „produktionsreif" genannt werden, solange EXE und MSI unsigniert sind.**
Der sicherheitskritischste Einzelbefund ist aber nicht das fehlende Zertifikat, sondern
**`buildTokenizedMsi` (`doku/server.js:3619-3634`)**: es patcht den Klartext-Enrollment-Token
nachträglich in die MSI-Bytes. Solange das so bleibt, ist das Zertifikat wertlos — jede Signatur
wäre nach dem Patch ungültig. Diese Sperre lässt sich **jetzt** auflösen, ohne Zertifikat.

---

## 1. Prüfung der Nutzerliste (21 Punkte)

Legende Aufwand: S ≤ ½ Tag, M ≈ 1–2 Tage, L > 2 Tage.
Spalte „jetzt": ohne fehlende externe Voraussetzung in dieser Runde umsetzbar.

### 1.1 Code-Signing MSI/EXE

- **Ist:** `agent/build.sh:71-79` und `:100` — `sign_if_possible()` signiert mit `osslsigncode`
  aus einer PFX-Datei (`EMHA_CERT`/`EMHA_CERT_PASS`), Zeitstempel `http://timestamp.digicert.com`.
  Ohne gesetzte Variable wird still übersprungen (`"(nicht signiert — kein EMHA_CERT gesetzt)"`).
  Der Kommentar `build.sh:66-70` benennt das Problem bereits korrekt: seit der CA/Browser-Forum-
  Anforderung 2023 liegen neue Code-Signing-Schlüssel auf Hardware-Token oder im Cloud-HSM, eine
  PFX-Datei gibt es nicht mehr.
- **Lücke:** (a) kein Zertifikat vorhanden; (b) **die Signatur würde durch `buildTokenizedMsi`
  sofort zerstört** (`doku/server.js:3626-3633`: `buf.write(token, at, "latin1")` — Bytes der
  fertigen MSI werden überschrieben); (c) `osslsigncode -pkcs12` kann kein HSM ansprechen, für
  Cloud-HSM braucht es `-pkcs11module`/`-pkcs11engine` oder den Signierdienst des Ausstellers.
- **Maßnahme:**
  1. Token-Patchen abschaffen → Abschnitt 4, Paket **AP-1**. Muss zuerst passieren.
  2. `build.sh`: `sign_if_possible()` um einen zweiten Zweig für PKCS#11 erweitern
     (`EMHA_SIGN_MODE=pkcs11|pkcs12`, Variablen `EMHA_PKCS11_MODULE`, `EMHA_PKCS11_CERT`,
     `EMHA_PKCS11_PIN`), Aufrufstelle bleibt identisch.
  3. Nach dem Signieren `osslsigncode verify` als Abbruchkriterium — ein stillschweigend
     unsigniertes Paket darf nicht mehr ausgeliefert werden können.
- **Aufwand:** AP-1 M; Signier-Zweig S. **jetzt:** AP-1 ja, Signier-Zweig vorbereitbar, Wirkung
  nein (wartet auf Zertifikat).

### 1.2 Signierte Agent-Updates

- **Ist:** `doku/agent-api.js:113-122` (`currentMsi()`) berechnet SHA-256 der bereitliegenden MSI,
  nach mtime gecacht. Der Heartbeat liefert sie mit: `agent-api.js:591-594`
  `update = { version, url: "/api/agent/v1/installer/msi", size, sha256 }`.
  Der Agent **meldet nur**: `agent/Emha.Collector/AgentService.cs:149-163` schreibt
  „Update verfügbar … Installation folgt nach Code-Signing" ins Protokoll und in die Statusdatei.
  Es gibt keinen Download- und keinen Installationspfad im Agenten.
- **Lücke:** Der Hash ist nur so vertrauenswürdig wie die TLS-Verbindung und der Server. Es gibt
  kein signiertes Update-Manifest, keinen im Agenten fest eingebauten öffentlichen Schlüssel, kein
  Hash-Pinning gegen eine zweite Quelle. Ohne Authenticode gäbe es für Windows selbst keine
  Prüfmöglichkeit.
- **Maßnahme:** Update-Manifest `{version, sha256, size, notBefore, notAfter}` + Ed25519-Signatur
  des Servers; öffentlicher Schlüssel als Konstante im Agenten (`Config.cs`, neue Datei
  `UpdateManifest.cs`). Der Agent prüft Signatur **und** SHA-256, bevor er die Datei überhaupt
  ausführt. **Wichtig:** der private Schlüssel darf nicht auf demselben VPS liegen wie der
  Update-Server, sonst löst er genau nichts — er gehört in dieselbe HSM-/Token-Umgebung wie die
  Code-Signatur. Damit ist dieses Stück *technisch jetzt baubar, aber sinnlos ohne die
  Schlüsselverwahrung*, die mit dem Zertifikat kommt.
- **Aufwand:** M. **jetzt:** nein — bewusst „wartet auf Zertifikat" (Begründung oben), sonst
  entstünde eine Signatur mit einem Schlüssel neben dem Angriffsziel.

### 1.3 Abgesicherter Updatekanal

- **Ist:** Alles läuft über HTTPS zu `Config.ServerUrl` (`agent/Emha.Collector/Config.cs:82-97`),
  `HttpClient` mit 60 s Timeout (`ApiClient.cs:20`), Retry 3× mit 5/10 s Pause, 4xx bricht sofort
  ab (`ApiClient.cs:42-61`). Die Installer-Route `GET /api/agent/v1/installer/:kind`
  (`doku/server.js:3575-3595`) verlangt den Enrollment-Token als Bearer und liefert die **rohe**
  MSI (mit Platzhalter), zählt `use_count` bewusst nicht hoch (`:3589-3590`).
- **Lücke:**
  - **Kein `https`-Zwang.** `Config.ServerUrl` nimmt jeden String aus
    `HKLM\SOFTWARE\EMHA\Collector\ServerUrl`, `--server` (`Program.cs:438-440`) ebenso. Ein
    `http://`-Eintrag (Tippfehler, GPO-Fehler, lokaler Angreifer mit Registry-Schreibrecht)
    verschickt das Bearer-Credential im Klartext. Kein Test, keine Warnung.
  - **Kein Certificate Pinning** (bekannt, `docs/sicherheit-audit-2026-09-16.md`, „Offen" Nr. 5):
    in Kundennetzen mit TLS-aufbrechendem Proxy sieht die Gegenstelle das Credential.
  - Der Update-Download läuft über den **Enrollment-Token**, nicht über das Agent-Credential —
    ein Agent, der sich selbst updaten wollte, bräuchte einen Token, den er nach der
    Registrierung gar nicht mehr hat (`Config.ClearEnrollmentToken()`, `Config.cs:115-127`).
    Der Kanal ist für Auto-Update also noch gar nicht gebaut.
- **Maßnahme:** (a) `https`-Zwang in `Config.ServerUrl` und `Options.Parse` — `http://` wird
  abgelehnt, Ausnahme nur `http://localhost` für Tests, mit Protokolleintrag; (b) neue Route
  `GET /api/agent/v1/update` mit **Agent-Credential** statt Enrollment-Token; (c) Pinning: **nicht**
  auf das Blattzertifikat (Let's Encrypt rotiert alle 60 Tage → die gesamte Flotte fiele aus),
  sondern optionales SPKI-Pinning auf die ISRG-Kette, abschaltbar per Registry-Wert.
- **Aufwand:** (a) S, (b) S, (c) M. **jetzt:** (a) und (b) ja; (c) ja, aber als Option aus
  (Standard aus, bis ein Kunde es braucht).

### 1.4 Zertifikats-/Schlüsselrotation

- **Ist:** Das Agent-Credential wird **nur** bei einer Wiederanmeldung getauscht
  (`agent-api.js:318-345`, Audit-Eintrag `credential-rotated` `:337-345`). Migration 003 hält
  ausdrücklich fest, dass es genau ein gültiges Credential je Agent gibt und eine eigene Tabelle
  `rmm_agent_credentials` erst nötig wird, „sobald Credential-Rotation mit Überlappung dazukommt".
  Enrollment-Token: automatisch angelegte laufen nach 30 Tagen ab (`server.js:3642`, `:3678`),
  von Hand ausgestellte **können unbefristet sein** (`server.js:2963-2964`: `expiresInDays`
  optional → `expiresAt = null`). Der Feldschlüssel `DOKU_ENCRYPTION_KEY` hat laut
  `docs/current-state.md` (Kap. 52) „Versionierung vorbereitet", aber keinen Rotationspfad.
- **Lücke:** Keine planmäßige Rotation des Agent-Credentials, kein Überlappungsfenster, kein
  serverseitiger Anstoß. Ein Credential, das 2026 vergeben wurde, gilt 2030 noch. Altprofile 15
  und 16 sind weiterhin unbefristet (Audit 2026-09-16, „Offen" Nr. 4).
- **Maßnahme:** Migration 017: `rmm_agent_credentials (agent_id, credential_hash, valid_from,
  valid_until, replaced_by)`; `agentFromToken` (`agent-api.js:154-168`) prüft gegen diese Tabelle
  statt gegen die Spalte. Der Heartbeat liefert bei Alter > N Tagen ein `rotate: {credential}`;
  der Agent speichert es (`Config.SaveCredential`) und benutzt es ab dem nächsten Aufruf, das alte
  bleibt 48 h gültig. Fehlgeschlagene Rotation = altes Credential bleibt, kein Verlust.
  Zusätzlich: `expiresInDays` serverseitig auf max. 90 Tage begrenzen, `null` nicht mehr zulassen.
- **Aufwand:** M (Rotation) + S (Token-Obergrenze). **jetzt:** ja, beides.

### 1.5 Eindeutige Geräteidentität

- **Ist:** `machineGuid`, `smbiosUuid`, `serialNumber`, `adObjectGuid` werden beim Enrollment
  gesendet (`ApiClient.cs:67-83`), normalisiert (`agent-api.js:103-108`), mindestens eines von
  `machine_guid`/`smbios_uuid` ist Pflicht (`agent-api.js:212-214`). Partiell eindeutige Indizes
  **je Kunde** (Migration 003: `idx_agents_machine_guid`, `idx_agents_smbios`). Die Identität ist
  seit dem Audit nur noch für Inhaber von `rmm.agent.link` sichtbar (`server.js:3039-3052`).
- **Lücke:** Die Identität ist **selbst behauptet** — es gibt keine Attestierung (TPM, AD-Nachweis).
  Wer einen gültigen Enrollment-Token und eine fremde MachineGuid hat, kann sich als dieses Gerät
  ausgeben; die Freigabepflicht aus Migration 013 fängt das ab, wenn der echte Agent „lebt"
  (< 24 h), nicht aber bei einem Gerät, das gerade drei Tage aus war. Eindeutigkeit gilt nur je
  Kunde: dasselbe Gerät kann mit zwei Token bei zwei Kunden registriert sein.
- **Maßnahme:** Ohne TPM-Attestierung (L, eigenes Vorhaben) bleibt: die 24-Stunden-Schonfrist
  (`REENROLL_GRACE_MS`, `agent-api.js:51`) konfigurierbar machen und je Kunde auf „immer
  freigeben lassen" stellen können. Zusätzlich: eine Wiederanmeldung, deren `source_ip` aus einem
  anderen Netz kommt als die letzte gesehene, **immer** in die Freigabe schicken.
- **Aufwand:** S. **jetzt:** ja. (TPM-Attestierung: nicht sinnvoll in dieser Runde.)

### 1.6 Enrollment-Tokens kurz gültig

- **Ist:** Automatisch: 30 Tage (`AUTO_TOKEN_DAYS`, `server.js:3642`). Von Hand: frei wählbar,
  auch unbefristet. Prüfung bei jedem Enrollment (`agent-api.js:143-146`: `enabled`, `revoked_at`,
  `expires_at`, `max_uses`).
- **Lücke:** Unbefristet möglich; zwei Altprofile ohne Ablauf; der Ablauf greift erst beim
  *nächsten* Download neu (`tokenForLocation` legt dann einen neuen an, `server.js:3658-3689`) —
  eine MSI auf einer Kundenfreigabe wird dadurch nach 30 Tagen still unbrauchbar, ohne dass jemand
  gewarnt würde.
- **Maßnahme:** Obergrenze 90 Tage erzwingen (siehe 1.4); zusätzlich ein Alarm im Attention-Queue-
  Schema, wenn ein Profil in < 7 Tagen abläuft und noch Agenten dranhängen („Rollout-Paket
  erneuern"). Passt exakt in das `attention`-Element-Schema aus dem Rahmen (Abschnitt 5).
- **Aufwand:** S. **jetzt:** ja.

### 1.7 Token einmalig

- **Ist:** `max_uses`/`use_count` existieren (Migration 003), werden geprüft (`agent-api.js:145`)
  und hochgezählt (`agent-api.js:378-381`). Bei Wiederanmeldung, die auf Freigabe wartet, wird
  bewusst **nicht** hochgezählt (`agent-api.js:302-305`) — richtig.
- **Lücke:** Für den Regelfall (Standort-Token) ist `max_uses` bewusst offen
  (`server.js:3674-3677`, nachvollziehbar begründet: der Server weiß nicht, wie viele Rechner an
  einem Standort stehen). Ein echter Einmal-Token existiert damit nicht, und der vorhandene
  liegt 30 Tage lang mehrfach verwendbar auf einer Kundenfreigabe.
- **Bewertung:** Ein Einmal-Token je Gerät ist mit GPO-Massenverteilung nicht vereinbar. Die
  richtige Kompensation ist nicht „einmalig", sondern: kurze Gültigkeit (1.6) + Widerruf (1.9) +
  die Freigabepflicht aus Migration 013 + ein Zähler, der beim Überschreiten einer erwarteten
  Gerätezahl warnt statt zu sperren.
- **Maßnahme:** Optionales Feld `expected_devices` am Profil; Überschreitung öffnet einen Alert
  („Token für Standort X hat 47 statt erwarteter 40 Registrierungen"), sperrt aber nicht.
- **Aufwand:** S. **jetzt:** ja.

### 1.8 Keine Langzeit-Secrets im Installer — **schwerster Befund dieses Abschnitts**

- **Ist:** Die MSI trägt den Token im Klartext: `buildTokenizedMsi` ersetzt den 48-Zeichen-
  Platzhalter `emha_TOKENPLACEHOLDER…` byteweise (`server.js:3615-3634`). `Package.wxs` schreibt
  ihn nach `HKLM\SOFTWARE\EMHA\Collector\EnrollmentToken` (Komponente `CollectorConfig`) — ein
  Schlüssel, den **jeder angemeldete Benutzer lesen kann** (der Kommentar in `Config.cs:10-20`
  benennt das selbst). `RunSetup` läuft mit `Return="ignore"`; scheitert die Registrierung
  (Netz weg, Token abgelaufen), bleibt der Klartext-Token dort stehen — `ClearEnrollmentToken()`
  (`Config.cs:115-127`) läuft nur nach **erfolgreicher** Registrierung und schluckt fehlende
  Schreibrechte still.
- **Lücke (vollständig):**
  1. Token in der MSI-Datei → jeder, der die Freigabe lesen kann, hat ihn (30 Tage, alle Geräte
     des Standorts).
  2. Token in der Registry, für jeden Benutzer lesbar, unbegrenzt bei fehlgeschlagenem Setup.
  3. Token auf der `msiexec`-Kommandozeile (`LIESMICH.txt`, `server.js:3874-3875`), **nicht** als
     `MsiHiddenProperties` markiert → er steht im MSI-Protokoll unter `%TEMP%` und in der
     Prozessliste (Audit 2026-09-16, „Offen" Nr. 6).
  4. Das Patchen blockiert Code-Signing (1.1).
- **Maßnahme (AP-1, Abschnitt 4):** Den Token **nicht mehr in die Datei patchen**. Der ZIP-Weg
  existiert bereits und ist der richtige: `GET /api/enrollment-profiles/:id/package`
  (`server.js:3800-3847`) liefert die unveränderte MSI + `Installieren.ps1` mit dem Token +
  `LIESMICH.txt`. Damit ist die MSI für alle Kunden byteidentisch und signierbar.
  Zusätzlich: `Config.ClearEnrollmentToken()` auch bei **endgültiger** Ablehnung (HTTP 401/403)
  aufrufen, nicht nur bei Erfolg; scheitert das Löschen, einen Protokolleintrag mit Schweregrad
  schreiben statt still zu schlucken.
- **Aufwand:** M (Umstellung inkl. Oberfläche) + S (Registry-Aufräumen). **jetzt:** ja.
  **Achtung, Produktentscheidung:** der Techniker lädt dann ein ZIP statt einer Doppelklick-MSI.
  Das ist ein bewusster Arbeitsablauf-Wechsel und gehört vor der Umsetzung zum Eigentümer.

### 1.9 Widerruf kompromittierter Agenten

- **Ist:** `POST /api/agents/:id/revoke` (`server.js:3478-3504`, Recht `rmm.agent.revoke`) setzt
  `status='revoked'`, bricht wartende Befehle ab (`:3487-3493`) und auditiert. `agentFromToken`
  lässt nur `active` und `quarantined` durch (`agent-api.js:166`) — eine Positivliste, richtig.
  Eine Wiederanmeldung auf eine gesperrte Identität wird mit 403 und Audit-Eintrag
  `enroll-denied` abgelehnt (`agent-api.js:257-267`) — eine Sperre hebt sich nie von selbst auf.
- **Lücke:**
  - Kein **Massenwiderruf**: ist ein Enrollment-Token abgeflossen, muss jeder damit registrierte
    Agent einzeln gesperrt werden. `rmm_agents.profile_id` ist vorhanden, die Route fehlt.
  - Der Widerruf des Profils (`server.js:2998-3016`) sagt ausdrücklich „bereits registrierte
    Agenten bleiben davon unberührt" — korrekt dokumentiert, aber es gibt keinen Knopf für den
    Fall, in dem man genau das will.
  - Kein Ablaufdatum am Credential (1.4), also keine automatische Verfallsgrenze.
- **Maßnahme:** `POST /api/enrollment-profiles/:id/revoke-agents` (Recht `rmm.agent.revoke`),
  mit Vorschau („37 Agenten betroffen", dasselbe Muster wie `/api/rmm/groups/preview`,
  `rmm-routes.js:160-167`) und Pflicht-Begründung im Audit-Detail.
- **Aufwand:** S. **jetzt:** ja.

### 1.10 Agent-Selbstschutz

- **Ist:** Datenordner `C:\ProgramData\EMHA\Collector` mit abgeschalteter Vererbung, nur SYSTEM +
  Administratoren (`Config.cs:225-250`); Credential zusätzlich mit DPAPI `LocalMachine` verschlüsselt
  (`Config.cs:252-258`); nur `status.json` ist bewusst für alle lesbar (`Config.cs:34-37`,
  `:306-322`). Dienst läuft als `LocalSystem` mit automatischem Neustart 3× nach je 60 s
  (`ServiceInstaller.cs:37`). Kein Listener, nur ausgehend (`ApiClient.cs:9-10`).
- **Lücke:**
  - **DPAPI `LocalMachine` schützt nicht gegen lokale Administratoren.** Jeder lokale Admin auf
    dem Endgerät kann `ProtectedData.Unprotect` mit demselben Scope aufrufen und das Credential im
    Klartext lesen. Das ist begrenzt schlimm (das Credential darf serverseitig wenig, siehe 1.11),
    aber der Kommentar in `Config.cs:10-20` liest sich stärker, als die Wirkung ist.
  - Kein Wächter gegen „Dienst gelöscht/gestoppt": stoppt jemand `EmhaAgent`, meldet der Server
    das erst über den Offline-Check nach 30 Minuten (`rmm_checks`-Startwert, Migration 011) — als
    `warning`, nicht als Manipulationsverdacht.
  - Die EXE unter `C:\Program Files\EMHA\Collector` erbt die Standard-ACL; ein lokaler Admin kann
    sie austauschen. Ohne Authenticode kann niemand das bemerken.
- **Maßnahme:** (a) DPAPI mit zusätzlicher `optionalEntropy` aus einem ACL-geschützten
  Registry-Wert unter `HKLM\SOFTWARE\EMHA\Collector\Secrets` (Hürde, keine Mauer — ehrlich
  dokumentieren); (b) im Heartbeat einen Selbstbefund mitschicken (`serviceMode`, Pfad der EXE,
  SHA-256 der eigenen Datei) und serverseitig einen Check `agent_binary_changed` anbieten;
  (c) Formulierung in `Config.cs` an die tatsächliche Wirkung anpassen.
- **Aufwand:** (a) S, (b) M, (c) S. **jetzt:** (a) und (c) ja; (b) ja, aber erst sinnvoll mit (1.2)
  — ohne Signatur ist ein Selbst-Hash nur eine Veränderungsmeldung, kein Echtheitsnachweis.
  Anti-Tamper gegen lokale Administratoren (PPL, Kernel-Treiber): **nicht sinnvoll**.

### 1.11 Sichere Befehlswarteschlange

- **Ist:** Vorbildlich eng geschnitten:
  - Katalog mit vier Typen, serverseitig (`doku/command-state.js:6-11`) **und** agentseitig
    (`CommandRunner.cs:30-77`) identisch; ein unbekannter Typ wird vom Agenten mit `failed`
    beantwortet (`CommandRunner.cs:75-76`). Kein generischer „führe diese Zeichenkette aus"-Pfad.
  - Parameter werden gegen den Katalog validiert, Unbekanntes abgelehnt, 4 KB-Grenze
    (`command-state.js:30-41`), Dienstname gegen `^[A-Za-z0-9_.\-]{1,80}$` — server- **und**
    agentseitig (`CommandRunner.cs:24`, `:47`).
  - Anlegen verlangt das typspezifische Recht (`server.js:3349-3353`), zusätzlich ein Feature Flag
    für `REBOOT`/`RESTART_SERVICE` (`server.js:3363-3373`, `feature-flags.js`), zusätzlich
    Dienst-Modus-Pflicht (`server.js:3360-3362`), zusätzlich Massenbremse 20 offene Reboots je
    Kunde (`server.js:3375-3382`), zusätzlich `rateLimit.perUser(30, "commands", …)`.
  - Der Agent startet sich nicht selbst neu (`CommandRunner.cs:48-49`).
  - Der Agent holt ab, der Server erreicht ihn nie (`ApiClient.cs:9-10`, `agent-api.js:21-25`).
- **Lücke:**
  - **Keine Mandantengrenze in der Rechte-Matrix.** `permissions.js` kennt nur Rechte, keine
    Kundenzuordnung: wer `rmm-operator` ist, darf `RESTART_SERVICE` auf **jedem** Gerät **jedes**
    Kunden auslösen. Für ein Systemhaus mit wenigen Technikern vertretbar; für ein verkauftes
    Produkt mit Azubis oder externen Dienstleistern nicht. Muss mindestens als bewusste
    Entscheidung dokumentiert sein.
  - Ein Befehl in `running`, dessen Agent stirbt, bleibt **für immer** `running`: die
    Ablauf-Anweisung erfasst nur `queued` und `delivered` (`agent-api.js:616-617`), und
    `TRANSITIONS.running` enthält zwar `expired`, aber niemand setzt es. Nebenwirkung: solche
    Zombies zählen gegen die 20er-Reboot-Bremse (`server.js:3377-3379` filtert auf
    `('queued','delivered','running')`) → nach 20 abgestürzten Reboots kann für diesen Kunden nie
    wieder ein Neustart angelegt werden.
- **Maßnahme:** (a) `UPDATE rmm_commands SET status='expired'` auch für `running` (mit Karenz,
  z. B. `expires_at + interval '15 minutes'`), am besten zusätzlich im Hintergrundjob
  `rmm-monitor.js`, damit es auch ohne Poll des toten Agenten passiert; (b) Mandantenfrage als
  Entscheidung an den Eigentümer, nicht im Alleingang umbauen.
- **Aufwand:** (a) S. **jetzt:** (a) ja.

### 1.12 Replay-Schutz

- **Ist:** Serverseitig: `result_id` macht die Wiederholung unschädlich (`agent-api.js:645`:
  gleiche `resultId` + gleicher Status → `{ok:true, duplicate:true}`), Zustandsübergänge sind
  endlich und final (`command-state.js:14-22`). Fremde Agenten sehen 404 statt 403 — kein Orakel
  (`agent-api.js:641-643`). Agentseitig: die Befehls-ID wird **vor** der Ausführung persistiert
  (`AgentService.cs:196-199`), Historie auf der Platte, 1000 Einträge
  (`Config.cs:43-70`) — „lieber ein verlorener Neustart als zwei".
- **Lücke:** Ein abgefangenes Bearer-Credential lässt sich beliebig wiederverwenden (keine Nonce,
  kein Request-HMAC, kein Zeitfenster). Das ist bei TLS + kurzlebiger Rotation (1.4) akzeptabel;
  ohne Rotation ist es ein unbefristeter Nachschlüssel.
- **Maßnahme:** kein eigener Mechanismus — 1.4 (Rotation) und 1.3 (https-Zwang) decken es ab.
- **Aufwand:** — **jetzt:** über 1.3/1.4.

### 1.13 Zeitlimits für Befehle

- **Ist:** `expiresMinutes` je Typ (`command-state.js:7-10`: Inventar 24 h, Messwerte 30,
  Dienst-Neustart 30, Reboot 10). `expires_at` ist Pflichtspalte (Migration 009). Der Server setzt
  Abgelaufenes beim Poll auf `expired` (`agent-api.js:615-619`), der Agent prüft `expiresAt`
  zusätzlich selbst (`AgentService.cs:189-194`). Ausführungsgrenzen im Agenten:
  `RESTART_SERVICE` wartet 2 × 60 s (`CommandRunner.cs:51-58`), `REBOOT` wartet 10 s auf
  `shutdown.exe` (`:71`), PowerShell-Läufe 120 s mit `Kill(entireProcessTree)`
  (`PowerShellRunner.cs:21`, `:68-72`).
- **Lücke:** Der `running`-Zombie aus 1.11. Außerdem gibt es keine Obergrenze für einen
  `RUN_INVENTORY`-Lauf als Ganzes — die 120 s gelten je PowerShell-Aufruf, ein DC mit vielen
  Rollen kann deutlich länger laufen; der Dienst blockiert währenddessen seine Schleife
  (`AgentService.cs:208` wird `await`-et, Heartbeats fallen aus).
- **Maßnahme:** (a) siehe 1.11; (b) `CommandRunner.RunAsync` mit
  `CancellationTokenSource(TimeSpan)` je Typ umschließen (Ablauf aus `expiresAt`), damit ein
  hängender Lauf die Schleife nicht mitnimmt.
- **Aufwand:** (a) S, (b) S. **jetzt:** beides ja.

### 1.14 Rollen/Rechte

- **Ist:** `doku/permissions.js` — `rmm-operator` (view, inventory, service, link),
  `rmm-admin` (+ reboot, revoke, quarantine, enrollment.manage, versions, flags, checks, alerts),
  `admins` = alles (`permissionsFor`, `:32-41`). `doku-readonly` entzieht jedes Schreibrecht
  (`:37-38`), `doku-no-secrets` das Passwortrecht (`:39`). Gruppen kommen ausschließlich aus
  `X-Authentik-Groups` (`server.js:589-608`), das Caddy nach `forward_auth` setzt und
  `strip_client_identity` vom Client abstreift (`caddy/Caddyfile:16-29`, in *jedem* Zweig,
  auch im Agent-Zweig `:249-256`). Ablehnungen werden auditiert (`server.js:616-625`).
- **Lücke — nachgezählt über alle RMM-nahen Routen in `doku/server.js`:**

  | Zeile | Route | Prüfung | Bewertung |
  |---|---|---|---|
  | 3020 | `GET /api/customers/:id/agents` | keine | Agentenliste für jeden Angemeldeten; Identitätsfelder sind gefiltert (`:3045-3052`), der Rest nicht |
  | 3399 | `GET /api/agents/:id/commands` | **keine** | liefert `output` und `exit_code` jedes Befehls an jeden Angemeldeten |
  | 3286 | `GET /api/rmm/flags` | keine | Konfigurationseinblick |
  | 3429 | `GET /api/rmm/agent-versions` | keine | unkritisch |
  | 2895 / 2913 | `GET /api/agent/info`, `/api/agent/download/:kind` | keine | liefert Prüfsummen und die **rohe** MSI (ohne Token) an jeden Angemeldeten |
  | — | `GET /api/rmm/alerts`, `/checks`, `/groups`, `/overview` (`rmm-routes.js:29,39,75,136,207`) | keine | alle Kunden, alle Alarme, für jeden Angemeldeten |

  Kernpunkt: **`rmm.view` ist heute keine Einschränkung** — `permissionsFor` gibt es jedem
  angemeldeten Nutzer bedingungslos (`permissions.js:35`). Die Routen ohne Prüfung sind damit
  *konsistent* mit dem heutigen Modell, aber das Modell selbst sagt: „jeder Angemeldete sieht
  das gesamte RMM aller Kunden." Für ein verkauftes Produkt ist das die falsche Vorgabe.
  **Für die Console-API ist das unmittelbar relevant** (Abschnitt 3).
- **Maßnahme:** (a) `requirePermission(req, res, "rmm.view")` an den sechs ungeschützten
  Leserouten nachziehen — heute wirkungslos, aber die Stelle ist dann da, wenn `rmm.view`
  irgendwann nicht mehr jedem gehört (S); (b) Entscheidung des Eigentümers: bleibt `rmm.view`
  Standard für alle, oder kommt es in `GROUP_GRANTS` und wird über `tool-doku`-Gruppen vergeben?
  Das ist eine Produktentscheidung, keine Codefrage.
- **Aufwand:** (a) S. **jetzt:** (a) ja; (b) Entscheidung.

### 1.15 Vier-Augen-Freigabe kritischer Aktionen

- **Ist:** Genau eine Freigabestrecke existiert: die Wiederanmeldung
  (`rmm_agent_reenrollments`, Migration 013; Entscheidung `POST /api/agent-reenrollments/:id/decide`,
  `server.js:3084-3155`, Recht `rmm.agent.link`). Sie ist **keine** Vier-Augen-Prüfung: derselbe
  Mensch, der anstößt, darf freigeben.
- **Lücke:** Für `REBOOT` (ganzer Standort), `revoke`, `customers-deleted/purge`,
  `general-devices/merge`, Massenimporte gibt es keine zweite Unterschrift. Die vorhandenen
  Bremsen sind Feature Flags, Rechte und die 20er-Grenze — alle wirken gegen Versehen, keine
  gegen ein übernommenes Technikerkonto.
- **Maßnahme:** Generische Tabelle `rmm_approvals (id, action, payload jsonb, requested_by,
  requested_at, approved_by, approved_at, status, expires_at)` + Middleware `requireApproval(action)`.
  Zwingend: `approved_by <> requested_by`. Bewusst klein halten — nur für: Reboot auf einem Gerät
  mit `device_type='server'`, `revoke-agents` (1.9), `customers-deleted/purge`.
  Anwesenheitsproblem beachten: bei einem Ein-Personen-Betrieb blockiert Vier-Augen alles →
  als Feature Flag je Kunde ausliefern, Standard **aus**, mit Notfall-Umgehung durch `admins`
  **mit Pflichtbegründung im Audit**.
- **Aufwand:** M. **jetzt:** ja, aber nur wenn der Eigentümer die Betriebsfolge will (bei einem
  Techniker ist es reine Reibung). Empfehlung: bauen, Standard aus.

### 1.16 Vollständiges Auditlog

- **Ist:** `audit_log` mit `request_id`, `session_id` (Hash der Nutzer-ID, nie der Cookie),
  `source_ip`, `result` (ok|denied|error), `device_id`, `agent_id`, `location_id`
  (Migration 006; `logAudit`, `server.js:657-669`). Append-only für die App-Rolle:
  `REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM doku` (Migration 006, Ende).
  Auditiert sind u. a.: `enrolled`, `enroll-denied`, `reenroll-requested`, `credential-rotated`,
  `auto-sync`, `received`, `command-created`, `command-cancelled`, `command-success/failed`,
  `quarantined`, `revoked`, `msi_downloaded`, `package_downloaded`, `script_downloaded`,
  `alert-*`, jede abgelehnte Rechteprüfung (`server.js:619-622`).
- **Lücke:**
  1. **`audit_log` gehört der Rolle `doku` selbst** (Audit 2026-09-16, „Offen" Nr. 7): ein
     Eigentümer kann sich entzogene Rechte zurückgeben. Der Schutz hält gegen Versehen und gegen
     DML-Injection, nicht gegen eine übernommene App.
  2. **Lesezugriffe auf Geheimnisse werden nicht auditiert.** `decryptIfAllowed`
     (`server.js:633-636`) entschlüsselt ohne Eintrag. `docs/current-state.md` führt Kap. 53
     („Reveal-Aktionen auditieren") ausdrücklich als **UNGEPRÜFT**. Bei echten Kundendaten
     (Memory `emha-app-testphase-status`) ist das die relevanteste Audit-Lücke überhaupt: man
     kann hinterher nicht sagen, wer wessen Passwort gesehen hat.
  3. `command-running` wird nicht auditiert (`agent-api.js:658` klammert `running` aus) — der
     Beginn einer Ausführung ist damit nur über `delivered_at` rekonstruierbar.
  4. Das Agent-Protokoll bleibt lokal (`Config.Log`, `Config.cs:342-360`, 512 KB + 1 Sicherung)
     und wird beim Deinstallieren gelöscht (`Config.RemoveDataDir`). Nach einem Vorfall auf dem
     Endgerät gibt es serverseitig keine Agent-Spur.
  5. Kein Export/keine Aufbewahrungsfrist für `audit_log` in `retention.js` sichtbar — zu prüfen.
- **Maßnahme:** (a) eigene Postgres-Rolle `doku_audit` als Eigentümer, `doku` behält nur
  `INSERT` + `SELECT` (S, aber Migration auf Wegwerfkopie proben, Bauregel 19!);
  (b) `decryptIfAllowed` auditiert jeden erfolgreichen Reveal mit Feld, Datensatz und Kunde —
  bewusst nicht den Wert (S); (c) `running` mitschreiben (S); (d) Agent schickt bei jedem
  Heartbeat die letzten N Protokollzeilen seit dem letzten Heartbeat (M, Volumen beachten).
- **Aufwand:** (a) S, (b) S, (c) S, (d) M. **jetzt:** (a)–(c) ja. (b) ist der wichtigste davon.

### 1.17 Ausgabe-/Fehlerprotokoll

- **Ist:** `rmm_commands.output` max. 16 KB, doppelt begrenzt (agentseitig `AgentService.cs:209`,
  serverseitig `agent-api.js:631`, `:649`), `exit_code` als Integer. Sichtbar über
  `GET /api/agents/:id/commands` (`server.js:3399-3407`).
- **Lücke:** (a) keine Rechteprüfung an dieser Route (1.14); (b) keine Redaktion — bei den
  heutigen vier Befehlstypen entstehen keine Geheimnisse in der Ausgabe, aber der Katalog ist
  ausdrücklich als erweiterbar angelegt, und dann wäre die Redaktion nachträglich; (c) der
  Agent protokolliert die *vollständige* Ausgabe lokal (`AgentService.cs:217`), auch wenn
  serverseitig gekürzt wird.
- **Maßnahme:** (a) siehe 1.14; (b) eine Redaktionsfunktion `redactOutput()` in `command-state.js`
  (Muster für `emha_…`, `password=`, `-p `, Base64 > 40 Zeichen) jetzt einführen, solange sie
  noch nichts zu tun hat — später ist sie ein Umbau; (c) `Config.Log` kürzt die Ausgabe ebenfalls.
- **Aufwand:** S. **jetzt:** ja.

### 1.18 Quarantäne/Notabschaltung

- **Ist:** Quarantäne je Agent: `POST /api/agents/:id/quarantine` (`server.js:3458-3476`,
  Recht `rmm.agent.quarantine`). Wirkung doppelt abgesichert — der Server liefert keine Befehle
  (`agent-api.js:614`), und der Agent pollt gar nicht erst (`AgentService.cs:79`, Flag aus dem
  Heartbeat `:147`). Melden darf er weiter (`agent-api.js:164-167`), das ist die richtige
  Entscheidung. Eine Freigabe der Wiederanmeldung hebt die Quarantäne **nicht** auf
  (`server.js:3114`) — sauber.
- **Lücke:** **Kein Notaus.** Es gibt keine Quarantäne je Kunde, je Standort oder global. Bei
  einem Verdacht („unser doku ist kompromittiert") müsste jeder Agent einzeln gesperrt werden.
  Der nächstliegende Hebel wäre `rmm_feature_flags` — der hat bereits die Ebenen
  `global|customer|location|device` (Migration 010, `feature-flags.js:15-16`), wird aber nur beim
  **Anlegen** eines Befehls ausgewertet (`server.js:3365-3373`), nicht beim **Ausliefern**.
- **Maßnahme:** Neues Flag `agent_commands` (Standard **an**), ausgewertet **zusätzlich** in
  `GET /api/agent/v1/commands` (`agent-api.js:611-628`): ist es für den Kunden/Standort/das Gerät
  aus, wird `{commands: []}` geliefert und der Heartbeat meldet `quarantined: true`. Ein Schalter
  auf `scope='global'` ist damit der Notaus für die gesamte Flotte, in einer Zeile, ohne neue
  Tabelle. Dazu ein sichtbarer Bannerzustand in der Oberfläche und ein Audit-Eintrag.
- **Aufwand:** M. **jetzt:** ja. **Das ist nach AP-1 das wertvollste Paket dieser Runde.**

### 1.19 Sichere Deinstallation

- **Ist:** `Modes.Uninstall` (`agent/Emha.Collector/Modes.cs`) in fester Reihenfolge: Dienst
  entfernen → laufende Instanzen beenden → geplante Aufgaben entfernen → Streu-Exporte entfernen
  → `Config.RemoveDataDir` (Credential, Warteschlange, Protokoll) → `Config.RemoveRegistry`.
  Aufgerufen vom Installer über `RunUninstall` (`Package.wxs`), korrekt mit
  `REMOVE="ALL" AND NOT UPGRADINGPRODUCTCODE` — bei einem Major Upgrade wird das Credential
  nicht gelöscht. Vor `RemoveFiles`, weil die EXE gebraucht wird.
- **Lücke:**
  1. **Der Server erfährt nichts.** Ein deinstallierter Agent bleibt `active` in `rmm_agents`,
     bis der Offline-Check nach 30 Minuten einen `warning`-Alarm öffnet. Aus „abgebaut" wird so
     dauerhaft „gestört".
  2. `Return="ignore"` auf `RunUninstall` → eine gescheiterte Bereinigung ist unsichtbar.
     Der Rückgabewert ist ohnehin immer 0 (bewusst, `Modes.cs` Kommentar) — die Information geht
     also zweimal verloren.
  3. Der Datenordner wird gelöscht, darunter das Protokoll — genau das, was man nach einem
     Vorfall bräuchte.
- **Maßnahme:** `POST /api/agent/v1/deregister` (mit Agent-Credential): setzt `status='disabled'`,
  bricht offene Befehle ab, schreibt `deregistered` ins Audit. `Modes.Uninstall` ruft ihn **vor**
  dem Löschen des Credentials auf, mit 5 s Timeout und ohne Fehlschlagsfolge (offline
  deinstallieren muss möglich bleiben). Optional: das Protokoll vorher hochladen.
- **Aufwand:** S (Server) + S (Agent). **jetzt:** ja.

### 1.20 Definierte Offline-Aufträge

- **Ist:** Die Offline-Warteschlange ist **nur ausgehend**: `Spool` (`ApiClient.cs:179-265`)
  legt Messwerte und Inventar als Dateien ab, max. 600 (≈ 2 Tage im 5-Minuten-Takt), bricht beim
  ersten 5xx ab, verwirft bei 4xx endgültig (`:236-247`). **Befehle werden offline nicht
  zwischengespeichert** — es gibt keinen Weg, einem Agenten einen Auftrag mitzugeben, den er
  später ohne Serverkontakt ausführt.
- **Bewertung:** Das ist die sichere Auslegung und soll so bleiben. Ein Agent, der offline
  gespeicherte Aufträge abarbeitet, ist ein Agent, dessen Aufträge man nicht mehr zurückziehen
  kann. Die Lücke ist **rein dokumentarisch**: es steht nirgends geschrieben, dass „offline = tut
  nichts" eine Entscheidung ist und keine fehlende Funktion.
- **Maßnahme:** Abschnitt in `docs/betrieb/agent-sicherheit.md` (neu): „Was ein Agent ohne
  Verbindung tut" — Messwerte sammeln und spoolen, Inventar sammeln und spoolen, **keine
  Befehle**, Quarantäne bleibt bis zum nächsten Heartbeat in Kraft (wichtig: ein quarantänierter
  Agent ohne Netz pollt nicht, weil er nicht pollen kann — nicht, weil er sich erinnert; nach
  einem Dienstneustart ohne Netz ist `_quarantined` wieder `false`, aber ohne Netz gibt es auch
  keine Befehle. Kein Loch, aber erklärungsbedürftig).
- **Aufwand:** S. **jetzt:** ja.

### 1.21 Rollback bei Updates

- **Ist:** MSI-Major-Upgrade: `RemoveExistingProducts` an fester Sequenz 1501 (`Package.wxs`,
  mit ausführlicher Begründung), `UpgradeCode` konstant, `ProductId` deterministisch je Version
  aus `build.sh:27-31`. Die Dateiversion wird nachträglich per `msibuild` in die File-Tabelle
  geschrieben (`build.sh:96-98`) — genau wegen eines echten Rollbacks am 2026-09-16
  (1.3.0 → 2.0.1 rollte zurück, Fehler 2753).
- **Lücke:**
  1. **Kein Downgrade-Schutz.** Der `Upgrade`-Block deckt nur `0.0.0 ≤ v < $(var.Version)` ab.
     Eine ältere MSI über eine neuere installiert → die ältere findet nichts zu entfernen und
     installiert sich daneben bzw. überschreibt die Dateien. Es fehlt die übliche zweite
     `UpgradeVersion` mit `Minimum="$(var.Version)" OnlyDetect="yes"` und eine
     `Condition`/`LaunchCondition` auf `NEWERVERSIONDETECTED`. (Ob `wixl` das unterstützt: **zu
     prüfen**, nicht verifiziert.)
  2. **Kein Rollback auf Anwendungsebene.** Windows Installer rollt eine gescheiterte Installation
     zurück; es gibt aber keinen Weg, eine *erfolgreich installierte, aber kaputte* Version
     flottenweit zurückzunehmen. Die Versionsmatrix (`rmm_agent_versions`) kennt
     `current/recommended/minimum`, aber `minimum_version` bewirkt nur ein Etikett
     (`versionStatus`, `command-state.js:55-62`) — ein Agent unterhalb der Mindestversion wird
     **nicht** abgewiesen (`agentFromToken` prüft die Version nicht).
  3. `RunSetup` mit `Return="ignore"`: eine gescheiterte Registrierung lässt die Installation
     „gelingen" — richtig für die Verteilung, aber es gibt keinen Wiederholungsmechanismus außer
     einem manuellen `--setup`.
- **Maßnahme:** (a) Downgrade-Schutz prüfen und, falls `wixl` es kann, ergänzen (S);
  (b) Wiederholung des Setups: wenn der Dienst läuft und kein Credential da ist, versucht er es
  schon heute jede Minute (`AgentService.cs:59-67`) — das deckt den Fall ab, muss aber
  dokumentiert werden (S); (c) echter Update-Rollback: wartet auf 1.1/1.2, weil ein Rollback
  ohne signierte Pakete dieselbe Schwachstelle ist wie das Update selbst.
- **Aufwand:** (a) S, (b) S. **jetzt:** (a) prüfen, (b) ja; (c) nein.

---

## 2. Was extern fehlt — Bestellliste für den Eigentümer

Diese Liste ist so geschrieben, dass sie ohne Rückfrage abgearbeitet werden kann.

### 2.1 Zertifikat

| Punkt | Empfehlung | Begründung |
|---|---|---|
| Typ | **OV Code Signing** (Organization Validation) | EV bringt nur sofortige SmartScreen-Reputation; für eine Handvoll Kundeninstallationen pro Monat baut OV die Reputation in Wochen auf und kostet deutlich weniger. Wenn SmartScreen-Warnungen beim Kunden ab Tag 1 inakzeptabel sind: EV. |
| Aussteller | DigiCert, Sectigo, SSL.com oder GlobalSign | Alle vier bieten Cloud-Signierung (siehe 2.2). |
| Laufzeit | 3 Jahre | Mit RFC-3161-Zeitstempel überleben die Signaturen den Ablauf. |
| Name im Zertifikat | exakt die Firmierung aus dem Handelsregister | Weicht sie von „EMHA" ab, steht im UAC-Dialog beim Kunden der Registername. Vorher entscheiden, welcher Name dort stehen soll. |
| Validierungsunterlagen | Handelsregisterauszug, Gewerbeanmeldung, verifizierbare Telefonnummer (öffentliches Verzeichnis oder Notarbestätigung), Geschäftsadresse, ggf. D-U-N-S | Der Telefonrückruf ist erfahrungsgemäß der langsamste Schritt. |
| Vorlauf | OV 1–5 Werktage, EV bis 2 Wochen | Bestellung ist der kritische Pfad. |

### 2.2 Schlüsselverwahrung — **die eigentliche Entscheidung**

Seit dem 2023-06-01 verlangt das CA/Browser Forum FIPS 140-2 Level 2 (oder Common Criteria EAL4+)
für private Code-Signing-Schlüssel. Es gibt genau zwei Wege:

- **(A) USB-Hardware-Token** (z. B. SafeNet eToken 5110 CC). Billiger, aber: der Token muss beim
  Signieren physisch an einem Windows-Rechner stecken. Der heutige Build läuft in einem
  Linux-Container auf dem VPS (`build.sh:49-54`, `:86-90`) — mit Token ginge das **nicht mehr**,
  der Agent-Build müsste auf einen Arbeitsplatz wandern. Reproduzierbarkeit und CI wären dahin.
- **(B) Cloud-HSM-Signierdienst** — DigiCert KeyLocker, SSL.com eSigner, Sectigo Cloud Signing,
  GlobalSign Atlas. Der Schlüssel liegt im HSM des Ausstellers, signiert wird per API/PKCS#11.
  **Empfehlung: B.** Der bestehende `osslsigncode`-Aufruf in `build.sh:74` bleibt fast unverändert
  (`-pkcs12 /cert.pfx -pass …` → `-pkcs11module … -pkcs11cert … -pass …`), der Container-Build
  bleibt erhalten, und derselbe Schlüssel kann später das Update-Manifest aus 1.2 signieren.

**Konkret zu bestellen/bereitzustellen bei Weg B:**
1. OV-Code-Signing-Zertifikat mit Cloud-Signing-Option (nicht separat nachkaufbar bei allen
   Ausstellern — bei der Bestellung ausdrücklich mitbestellen).
2. Die PKCS#11-Bibliothek des Anbieters für **Linux x86-64** (DigiCert: `libsmpkcs11.so`;
   SSL.com: `eSignerCKA`/`CodeSignTool`). Muss ins `emha-wixl`-Image (`agent/Installer/Dockerfile`).
3. Zugangsdaten für das HSM: API-Key/Client-Zertifikat + Kennwort/TOTP-Seed. **Nicht** in
   `.env` auf dem Produktiv-VPS und nicht ins Repo — der Agent-Build ist ein Release-Vorgang, kein
   Laufzeitvorgang. Ablage: verschlüsselter Speicher auf dem Build-Rechner bzw. CI-Secret.
4. Zeitstempeldienst (RFC 3161): `http://timestamp.digicert.com` steht bereits in `build.sh:74`.
   Beim Aussteller prüfen, ob dessen eigener Dienst verlangt wird. **Ohne Zeitstempel sind alle
   Signaturen nach Zertifikatsablauf ungültig** — nicht optional.
5. Ein Prüfschritt `osslsigncode verify -in dist/EmhaCollector.msi` als harte Abbruchbedingung
   im Build (kein Paket ohne gültige Signatur).
6. Entscheidung: soll die MSI zusätzlich **im Repo** oder nur im Release-Artefakt liegen? Heute
   wird sie aus `agentFileInfo("msi")` vom Dateisystem des doku-Containers gelesen — der
   Ausliefer-Pfad muss die signierte Datei bekommen.

### 2.3 Abgrenzung: jetzt sicher machbar / wartet / nicht sinnvoll

**Jetzt sicher machbar (ohne unsichere Zwischenlösung):**

| # | Was | Verweis |
|---|---|---|
| 1 | Token nicht mehr in die MSI patchen; signierbare, für alle Kunden identische MSI + Paket-Weg | 1.8, AP-1 |
| 2 | Notaus über `rmm_feature_flags` im Auslieferpfad (global/Kunde/Standort) | 1.18, AP-2 |
| 3 | `https`-Zwang + Update-Route über Agent-Credential | 1.3, AP-3 |
| 4 | `running`-Zombies ablaufen lassen; Ausführungs-Timeout im Agenten | 1.11, 1.13, AP-4 |
| 5 | Abmeldung bei Deinstallation (`deregister`) | 1.19, AP-5 |
| 6 | Credential-Rotation mit Überlappung (Migration 017) | 1.4, AP-6 |
| 7 | Reveal-Auditierung (wer hat welches Passwort gesehen) | 1.16, AP-7 |
| 8 | Token-Gültigkeit begrenzen, Massenwiderruf je Profil, Ablaufwarnung | 1.6, 1.7, 1.9, AP-8 |
| 9 | Rechteprüfungen an den sechs offenen Leserouten | 1.14, AP-9 |
| 10 | `redactOutput()` vorbereiten, Betriebsdokument `docs/betrieb/agent-sicherheit.md` | 1.17, 1.20, AP-10 |

**Wartet auf das Zertifikat:**
Authenticode für EXE und MSI · signiertes Update-Manifest mit im Agenten gepinntem Ed25519-
Schlüssel (der private Schlüssel gehört in dieselbe HSM-Umgebung) · automatische Installation von
Updates · Selbst-Hash des Agenten als Echtheitsnachweis · Update-Rollback · Wegfall der
SmartScreen-Warnung.

**Bewusst nicht:**
- **Pinning auf das Blattzertifikat.** Let's Encrypt rotiert alle 60 Tage; ein gepinnter Blatt-
  Fingerabdruck legt die Flotte still. Falls Pinning, dann SPKI der ISRG-Kette und abschaltbar.
- **Eigene PKI / mTLS je Agent** statt Bearer-Credential. Löst dasselbe Problem wie die
  Credential-Rotation (1.4) zu einem Vielfachen des Aufwands, mit eigener CA-Verwaltung.
- **Anti-Tamper gegen lokale Administratoren.** Auf Windows nur mit PPL/Kernel-Treiber
  realistisch; ein signierter Treiber ist ein eigenes Produkt.
- **MFA-Step-Up je Aktion.** Mit Authentik-Proxy-Provider-Headern nicht abbildbar
  (`docs/current-state.md`, Kap. 54); MFA bei der Anmeldung ist aktiv.
- **Echte Einmal-Token für die Massenverteilung.** Unvereinbar mit GPO/Intune-Rollout; ersetzt
  durch kurze Gültigkeit + Freigabepflicht + Massenwiderruf.
- **TPM-Attestierung der Geräteidentität.** Richtig, aber ein eigenes Vorhaben (L+).

---

## 3. Sicherheitsfolgen der Console-API-Hypothese

Geprüft gegen Abschnitt „Architektur-Hypothese" des Rahmens. Die Hypothese ist tragfähig; die
folgenden Punkte sind **Bedingungen**, keine Anmerkungen.

### 3.1 Gruppen-Header als Rechtequelle — tragfähig, mit einer harten Bedingung

Heute gilt: `X-Authentik-*` ist vertrauenswürdig, weil `strip_client_identity` in **jedem**
Caddy-Zweig steht (`caddy/Caddyfile:16-29`, importiert in `sso_app` `:140` und im Agent-Zweig
`:251`) und `forward_auth` sie danach setzt. Das muss für das neue Snippet `console_api` genauso
gelten — inklusive der Bauregel 8 (`handle`-Blöcke, kein nacktes `forward_auth` daneben).

**Die Bedingung:** `customers` würde damit **zwei** Vertrauensmodelle auf einem Port bedienen:
- `/api/internal/*` — vertraut dem geteilten Secret, ignoriert Identitätsheader (heute),
- `/api/console/*` — vertraut den Identitätsheadern.

Jeder Container im Netz `web`, der `CUSTOMERS_INTERNAL_SECRET` kennt (das sind alle Cockpit-Apps,
`customers/lib/apps.js`), könnte `customers:3000/api/console/nav` mit selbst gesetztem
`X-Authentik-Groups: admins` aufrufen. Eine einzige verwundbare App im Stack wäre damit
Administrator der gesamten Console.

**Maßnahme (zwingend):**
1. Ein **eigenes drittes Secret** `CONSOLE_PROXY_SECRET`, das ausschließlich Caddy kennt
   (`{env.CONSOLE_PROXY_SECRET}` im `console_api`-Snippet) und **in keiner App-Umgebung** steht
   außer in `customers`. `/api/console/*` prüft nur dieses.
2. `customers` weist unter `/api/console/*` jede Anfrage ab, die das Console-Secret nicht trägt —
   auch wenn sie `CUSTOMERS_INTERNAL_SECRET` mitbringt. Keine Oder-Verknüpfung.
3. Umgekehrt: `/api/internal/*` in `customers` muss eingehende `X-Authentik-*` **ignorieren**
   (tut es heute, `customers/server.js:367ff` — als Test festschreiben, nicht nur als Verhalten).

### 3.2 Fan-out mit gemeinsamem Secret — die gerufene App kennt den Aufrufer nicht

`GET /api/internal/attention` und `/api/internal/search` würden mit demselben Secret gerufen wie
heute `summary`. Die gerufene App kann nicht unterscheiden, ob hinter dem Aufruf ein Admin oder
ein Azubi steht. Damit gilt:

> Alles, was eine App auf `/api/internal/*` herausgibt, gibt sie **jedem** Console-Nutzer heraus.

Die Rechtefilterung muss also **vollständig in `customers` vor dem Fan-out** passieren (Modul-
Ebene) — das sagt der Rahmen bereits —, **und** die Antworten dürfen innerhalb eines Moduls keine
feinere Rechtestufe verletzen. Genau hier gibt es einen konkreten Treffer:

> **`know/server.js:113-116`**: „dieselbe Volltextsuche wie `/api/entries` … **ohne
> Sichtbarkeitsfilter** — die interne API ist ohnehin nur für vertrauenswürdige Backends
> erreichbar, nie für Endnutzer direkt."

Diese Annahme bricht, sobald die Command Palette über `customers` dorthin fan-outet: dann **ist**
ein Endnutzer der Auslöser. Eingeschränkt sichtbare KB-Einträge würden in der Suche jedes
Console-Nutzers auftauchen.

**Maßnahme:** Das Console-Fan-out ruft **nicht** `GET /api/internal/search` von `know` auf,
sondern eine neue Route mit Aufrufer-Kontext:
`GET /api/internal/search?q=&actor=<user>&groups=<a|b|c>&customer=<centralId>`, und jede App wendet
ihre eigenen Sichtbarkeitsregeln auf diesen Kontext an. `know`s bestehende Route bleibt für
`tickets` unverändert (dort ist die Annahme „Backend, kein Endnutzer" korrekt) und wird im
Kommentar ausdrücklich als „nicht für die Console" markiert.

### 3.3 doku in `/api/internal/search` — niemals Geheimnisse

Das gute Vorbild existiert schon: `GET /api/search` in doku (`server.js:5330-5349`) durchsucht
ausdrücklich **nur** unverschlüsselte Spalten, nie das Chiffrat, und liefert Typ, Etikett und Link.
Die neue interne Route muss genau diese Funktion wiederverwenden, nicht eine zweite bauen.

Zusätzliche Regeln, die aus dem heutigen Code folgen:
- Keine Entschlüsselung im Suchpfad — `decryptIfAllowed` (`server.js:633-636`) darf dort nicht
  vorkommen. Nicht einmal der Platzhalter `SECRET_PLACEHOLDER`.
- **Datensätze vom Typ `access_credentials` gehören nicht in die Console-Suche**, auch nicht mit
  reinem Namen: „Anwendung" verrät, welche Systeme ein Kunde betreibt, und ein Nutzer mit
  `doku-no-secrets` soll genau das nicht über eine Suchleiste aufzählen können. Entweder ganz
  weglassen oder nur liefern, wenn `groups` das Recht `doku.secrets` hergibt.
- `machine_guid`/`smbios_uuid`/`serial` dürfen in keiner Antwort auftauchen — sie sind seit dem
  Audit an `rmm.agent.link` gebunden (`server.js:3045-3052`), und ein Suchergebnis wäre die
  bequemste Umgehung.
- Größen- und Zeitgrenzen: `limit` serverseitig deckeln, 3-s-Timeout, Ergebnis nie als
  Gesamtfehler (steht schon im Rahmen).

### 3.4 Command Palette — nur Navigation und serverseitig geprüfte Aktionen

- Jede Aktion aus der Palette geht über die **reguläre** Route der Zielanwendung mit deren
  `requirePermission` — nie über `/api/internal/*` und nie über `customers`. Sonst würde die
  Palette die gesamte Rechte-Matrix umgehen (genau der Befund „Nur Secret ist kein Ausweis",
  `doku/server.js:163-190`, der 2026-09-16 behoben wurde).
- Die Palette darf keine Aktion anbieten, deren Bestätigungsdialog sie überspringt. Die 29
  `confirm()`-Aufrufe in den Oberflächen sind die einzige Bremse vor vielen Löschungen
  (Abschnitt 4 unten) — eine Palette mit „Enter = ausgeführt" wäre ein Rückschritt.
- CSP bleibt `script-src 'self'` — die Palette darf keine Vorschläge als HTML rendern, sondern
  nur als Text (Suchergebnisse enthalten Kundennamen und Ticketbetreffe, also Fremdeingaben).

### 3.5 Kundenkontext-Cookie — **hier widerspreche ich dem Rahmen**

Der Rahmen schlägt `stack_customer=<centralId>` als Cookie **auf der Basisdomain** vor, „wie
`theme.js`". Für ein Thema ist das harmlos. Für eine Kunden-ID nicht:

`sites.{$DOMAIN}` und `*.sites.{$DOMAIN}` (Kundenwebsites, `caddy/Caddyfile` Sites-Block) sind
Subdomains derselben Basisdomain. Ein Cookie auf `.emha.app` wird **an jede Kundenwebsite
mitgeschickt**. Damit erfährt der Webserver einer Kundenwebsite, an welchem Kunden der Techniker
gerade arbeitet — inklusive der zentralen Kunden-ID, die in den Deep-Links wieder auftaucht.
Das ist ein echter Datenabfluss an eine Zone, die ausdrücklich für Fremde gedacht ist.

**Maßnahme:** Den aktiven Kunden **serverseitig** in `customers` halten — die Hypothese sieht
`GET/PUT /api/console/prefs` ohnehin vor (Favoriten, Zuletzt, Startansicht). Der aktive Kunde
gehört genau dorthin. Die Shell liest ihn beim Laden aus `/api/console/prefs` (same-origin über
das `console_api`-Snippet, also ohne CORS) und hält ihn zur Laufzeit in
`window.stack.customer`. Vorteile: kein Abfluss an `sites`, geräteübergreifend konsistent,
und die Manipulation durch den Nutzer wirkt nur auf seine eigene Ansicht.

Falls der Eigentümer trotzdem ein Cookie will: `Domain` explizit **nicht** setzen (host-only je
App-Subdomain), dafür die Auswahl beim Modulwechsel über den `?customer=`-Parameter mitgeben —
umständlicher, aber ohne Abfluss.

Unabhängig vom Transportweg gilt die Invariante, die auch der Auftrag anspricht:
**Keine Route darf den aktiven Kunden als Autorisierungsquelle benutzen.** Jede serverseitige
Prüfung leitet den Kunden aus dem eigenen Pfadparameter ab. Das ist heute so und muss als
Regressionstest festgeschrieben werden, sonst wird aus einem UI-Zustand irgendwann eine
Rechteentscheidung.

### 3.6 Ereignisse ohne Geheimnisse

- `POST /api/internal/events` muss **allowlist-validieren**, nicht blacklist-filtern: erlaubt sind
  die Felder des Schemas (`schema`, `event_id`, `type`, `ts`, `customer_id`, `actor`, `subject`,
  `data`), alles andere wird abgewiesen — nicht ignoriert. `data` bekommt eine Größengrenze
  (Vorschlag 4 KB, wie `MAX_PARAMS_BYTES` in `command-state.js:27`) und eine Tiefengrenze.
- `event_id` ist der Idempotenzschlüssel — als `UNIQUE` in der Tabelle, nicht nur in der Logik
  (dasselbe Muster wie `result_id` bei den Befehlen).
- `type` gegen einen festen Katalog prüfen, wie der Befehlskatalog. Sonst wird die Ereignisbasis
  zum Ablagefach.
- Die Outbox (`customers/client/stack-events.js`) liegt in jeder App-Datenbank. Sie darf
  **nichts** enthalten, was dort nicht ohnehin liegt — insbesondere keine entschlüsselten
  Passwörter aus doku und keinen Token. Ein Dead-Letter-Eintrag lebt lange; das ist genau der
  Ort, an dem ein Geheimnis vergessen wird.
- Ereignisse sind kundenübergreifend in einer SQLite-Datei. Wer `customers` kompromittiert,
  sieht die Aktivität aller Kunden. Das ist die neue Konzentration, die diese Runde schafft —
  in `docs/betrieb/` festhalten.

### 3.7 Timeline-Berechtigungen

`GET /api/console/timeline?customer=` liest aus `events`. Da Ereignisse aus allen Modulen
zusammenlaufen, muss die Timeline **je Ereignis** gegen die Modulliste des Nutzers filtern —
dieselbe Liste, die `/api/console/nav` aufbaut. Andernfalls sieht ein Nutzer ohne `tool-tickets`
über die Timeline Ticketbetreffe. Filterung als `WHERE module IN (…)` mit der serverseitig
ermittelten Liste, nie als Client-Filter.

### 3.8 Attention Queue

- Nur Module abfragen, für die der Nutzer berechtigt ist (steht im Rahmen).
- „Nicht erreichbar" und „kein Zugriff" **unterschiedlich** darstellen. Ein stilles Weglassen
  wäre ein Sicherheitsproblem in der anderen Richtung: ein kritischer Alarm verschwindet, weil
  die Fan-out-Anfrage einen 403 bekam, und niemand merkt es.
- Das Element-Schema enthält `problem`, `impact`, `owner` als Freitext aus den Modulen — beim
  Rendern als Text behandeln, nie als HTML (CSP schützt gegen `<script>`, nicht gegen
  eingeschleustes Markup).

---

## 4. Aktionshierarchie: kritische Aktionen je Modul und ihre heutige Absicherung

Erhoben aus den Routendefinitionen. „Bestätigung" = `confirm()` in der Oberfläche (stackweit 29
Vorkommen in `customers/public`, `tickets/public`, `runbooks/public`, `doku/public`) — eine
Client-Bremse, kein Schutz. „Undo" = Papierkorb/Wiederherstellung.

| Modul | Aktion | Route | Recht | Bestätigung | Audit | Undo | Lücke |
|---|---|---|---|---|---|---|---|
| customers | Kunde löschen | `customers/server.js:563` | `requireAdmin` | ja | ja | Papierkorb 30 d (`lib/trash.js`) | — |
| customers | Kunde endgültig entfernen | `:585` `/purge` | `requireAdmin` | ja | ja | **nein** | keine Vier-Augen, keine Bedenkzeit |
| customers | Kunden zusammenführen | `:757` `/merge` (+ `:751` Vorschau) | `requireAdmin` | ja | ja | **nein** | Vorschau vorhanden (gut), Zusammenführung nicht umkehrbar |
| customers | CSV-Import | `:782` | `requireAdmin` | ? | ja | **nein** | keine Vorschau-Pflicht vor dem Commit erkennbar |
| customers | Papierkorbfrist ändern | `:712` `/api/settings` | ? | ? | ? | — | eine Einstellung, die Löschfristen aller Apps bestimmt — **zu prüfen** |
| doku | Kunde löschen / wiederherstellen / purgen | `server.js:831`, `:888`, `:952` | `canWrite` bzw. admin | ja | ja | Papierkorb | Purge ohne zweite Unterschrift |
| doku | Zugangsdaten anlegen/ändern | (`access_credentials`-Routen) | `doku.write` | teils | ja | nein | **Lesen eines Passworts wird nicht auditiert** (1.16) |
| doku | Geräte zusammenführen | `:4592` `/general-devices/merge` | `canWrite` | ja | ja | nein | keine Mengenbegrenzung erkennbar |
| doku | Massenaktionen (Tags, Standort) | `:1927`, `:1987` | `canWrite` | ? | ja | nein | keine Vorschau „N Objekte betroffen" |
| doku | Importe (3 Wege, je Preview+Commit) | `:4106/4175`, `:4322/4335`, `:4616/4889` | `canWrite`, `rateLimit.perUser(10)` | Preview ist Pflichtschritt | ja | nein | gut gebaut; Commit vertraut aber der clientseitig durchgereichten Preview — **zu prüfen** |
| doku/RMM | Agent sperren | `:3478` | `rmm.agent.revoke` | ja | ja | Entsperren nicht vorgesehen (Status final) | kein Massenwiderruf (1.9) |
| doku/RMM | Quarantäne an/aus | `:3458` | `rmm.agent.quarantine` | ja | ja | ja (aus) | kein Notaus für Kunde/global (1.18) |
| doku/RMM | Befehl anlegen (REBOOT) | `:3349` | `rmm.command.reboot` + Flag + Dienstmodus + 20er-Bremse | ja | ja | `POST /api/commands/:id/cancel` nur bei `queued` | keine Vier-Augen; Zombie-Zähler (1.11) |
| doku/RMM | Befehl anlegen (RESTART_SERVICE) | `:3349` | `rmm.command.service` (auch `rmm-operator`) + Flag (global **an**) | ja | ja | dito | Operator darf bei **jedem** Kunden (1.14) |
| doku/RMM | Enrollment-Token ausstellen | `:2945` | `rmm.enrollment.manage`, `rateLimit.perUser(10)` | — | ja | Widerruf | unbefristet möglich (1.6) |
| doku/RMM | Installationsdatei/Paket/Skript laden | `:3756`, `:3800`, `:3883`, `serveAgentMsi` `:3704` | `rmm.enrollment.manage` | — | ja (alle drei, seit dem Audit) | — | Datei enthält Klartext-Token (1.8) |
| doku/RMM | Feature Flag umlegen | `:3298`, `:3332` | `rmm.flags.edit` | ? | ja | ja | ein globales Flag wirkt auf 3000 Geräte — keine Vorschau „betrifft N Geräte" |
| doku/RMM | Versionsmatrix ändern | `:3434` | `rmm.versions.edit` | ? | ja | ja | `minimum_version` hat keine erzwingende Wirkung (1.21) |
| doku/RMM | Check anlegen/ändern/löschen | `rmm-routes.js:98/112/127` | `rmm.checks.edit` | ja | ja | nein | Löschen lässt offene Alarme verwaisen (dokumentiert, `:131`) |
| doku/RMM | Alarm quittieren/unterdrücken | `rmm-routes.js:51` | `rmm.alerts.ack` | — | ja | `reopen` | Unterdrückung bis 30 Tage möglich (`:56`) — ohne Vier-Augen |
| tickets | Ticket löschen / Zeit löschen | `tickets/server.js:1896` u. a. | teils `requireAdmin` | ja | ? | **kein Papierkorb erkennbar** | Zeitbuchung löschen ist abrechnungsrelevant |
| tickets | Massenaktion | `:1425` `/api/tickets/bulk` | ? | ? | ? | nein | keine Mengenobergrenze erkennbar — **zu prüfen** |
| tickets | Tickets zusammenführen | `:1560` `/merge` | ? | ja | ? | nein | — |
| tickets | Automation/Recurring ändern | `:1912`–`:2019` | `requireAdmin` | ? | ? | nein | eine Automation kann Massenwirkung haben |
| runbooks | Lauf löschen | `runbooks/server.js:610` | ? | ja | ? | nein | laufende Prozessdokumentation unwiederbringlich |
| runbooks | Vorlage archivieren | `:382` | ? | — | ? | Archiv = Undo | — |
| emergency | Kunde löschen | `emergency/server.js:343` | ? | ja | ? | Papierkorb (`test/customers-trash.test.js`) | — |

**Ablesbares Muster:**
1. Die **RMM-Schreibseite ist die am besten abgesicherte Stelle des Stacks** (Recht + Flag +
   Modus + Mengenbremse + Audit + Katalog auf beiden Seiten). Die Vorbilder für alles andere
   stehen dort.
2. Die **RMM-Leseseite** und die Nicht-doku-Module sind deutlich schwächer: mehrere Routen ohne
   Rechteprüfung (1.14), in `tickets`/`runbooks` kein durchgängiges Audit sichtbar.
3. **Kein einziges Modul hat eine Vier-Augen-Freigabe** (1.15).
4. **Kein Modul zeigt vor einer Massenaktion, wie viele Objekte betroffen sind** — außer
   `rmm/groups/preview` und den Import-Previews. Das Muster ist da, es wird nur nicht angewandt.
5. Der Papierkorb ist in `customers`, `doku` und `emergency` da, in `tickets` und `runbooks`
   nicht (entgegen „Papierkorb 30 Tage systemweit" aus der Runde vom 21.09. — **zu prüfen**,
   möglicherweise nur im Client sichtbar oder in `lib/` statt `server.js`).

---

## 5. Umsetzbar in dieser Runde — Arbeitspakete

Dateihoheit strikt nach Auftrag: `doku/agent-api.js`, `doku/command-state.js`, neue Migrationen
017/018, `agent/**`, `docs/betrieb/agent-sicherheit.md`. Alles, was darüber hinausgeht (server.js,
Caddyfile, customers, Oberflächen), steht unter „Wünsche an andere Bereiche".

### AP-1 — Token raus aus der MSI *(M, Voraussetzung für Code-Signing)*
- **Dateien:** `agent/Installer/Package.wxs` (Property `ENROLLMENT_TOKEN` bleibt, Platzhalter-
  Vorgabe entfällt), `agent/Emha.Collector/Config.cs` (`ClearEnrollmentToken` auch bei
  endgültiger Ablehnung, Fehlschlag protokollieren), `agent/Emha.Collector/Modes.cs`
  (Platzhalter-Erkennung bleibt als Diagnose).
- **Wunsch an doku:** `buildTokenizedMsi` (`server.js:3619-3634`) und die drei MSI-Routen
  (`:3744`, `:3750`, `:3756`) entfallen bzw. liefern das ZIP-Paket (`:3800`).
- **Test:** `agent/build.sh` erzeugt eine MSI ohne Platzhalter; `Installieren.ps1` aus dem Paket
  installiert und registriert (manuell auf dem Test-PC); Registry-Wert `EnrollmentToken` ist
  nach erfolgreichem **und** nach fehlgeschlagenem Setup nicht mehr vorhanden.

### AP-2 — Notaus über Feature Flags *(M, höchster Sicherheitsgewinn nach AP-1)*
- **Dateien:** `doku/feature-flags.js` (neues Flag `agent_commands`, Standard an),
  `doku/agent-api.js:611-628` (Auswertung im Auslieferpfad; bei „aus" leere Liste **und**
  `quarantined: true` im Heartbeat `:595-601`), Migration `017_agent_killswitch.sql`
  (`INSERT INTO rmm_feature_flags ('agent_commands','global',true)`).
- **Test:** `doku/feature-flags.test.js` um die neue Ebene erweitern;
  `doku/agent-api.test.js`: Flag global aus → `GET /commands` liefert `[]` für einen aktiven
  Agenten, Heartbeat meldet Quarantäne; Flag je Kunde aus → nur dessen Agenten betroffen.

### AP-3 — Transportsicherheit *(S)*
- **Dateien:** `agent/Emha.Collector/Config.cs:82-97` (`ServerUrl` lehnt alles ab, was nicht
  `https://` ist, außer `http://localhost`), `Program.cs:438-440` (dasselbe für `--server`),
  `doku/agent-api.js` (neue Route `GET /api/agent/v1/update` mit Agent-Credential, liefert
  `{version, sha256, size, url}` — die Datei selbst weiterhin über die bestehende Route).
- **Test:** `agent-api.test.js`: `/update` ohne Credential → 401, mit Credential eines
  quarantänierten Agenten → 200 (melden darf er), mit gesperrtem → 401. Agentseitig manuell.

### AP-4 — Zeitgrenzen *(S)*
- **Dateien:** `doku/agent-api.js:615-619` (Ablauf auch für `running`, mit 15 Minuten Karenz),
  `doku/rmm-monitor.js` (derselbe Lauf im Hintergrundjob, damit ein toter Agent nicht gebraucht
  wird), `agent/Emha.Collector/AgentService.cs:208` (Ausführung mit
  `CancellationTokenSource` aus `expiresAt`).
- **Test:** `command-state.test.js` (Übergang `running → expired` erlaubt, ist er schon),
  neuer DB-Test in `agent-api.test.js`: Befehl auf `running`, `expires_at` in der Vergangenheit,
  Poll → `expired`, Zähler der Reboot-Bremse wieder frei.

### AP-5 — Abmeldung bei der Deinstallation *(S + S)*
- **Dateien:** `doku/agent-api.js` (neue Route `POST /api/agent/v1/deregister`:
  `status='disabled'`, offene Befehle `cancelled`, Audit `deregistered`),
  `agent/Emha.Collector/Modes.cs` (`Uninstall` ruft sie mit 5 s Timeout auf, **vor**
  `Config.RemoveDataDir`, Fehlschlag ist kein Fehler).
- **Test:** `agent-api.test.js`: deregister → Agent ist `disabled`, danach 401 auf Heartbeat;
  zweiter Aufruf → 401 (idempotent aus Agentensicht unschädlich).

### AP-6 — Credential-Rotation mit Überlappung *(M)*
- **Dateien:** Migration `018_agent_credentials.sql` (`rmm_agent_credentials`),
  `doku/agent-api.js:154-168` (`agentFromToken` gegen die neue Tabelle, mit Rückfall auf
  `rmm_agents.credential_hash` für die Übergangszeit), `:570-603` (Heartbeat liefert `rotate`),
  `agent/Emha.Collector/AgentService.cs:137-168` (neues Credential speichern).
- **Achtung Bauregel 19:** Migration auf `CREATE DATABASE doku_migtest TEMPLATE doku` proben.
  Angewendete Migrationen (001–016) bleiben unangetastet.
- **Test:** `agent-api.test.js`: altes Credential bleibt 48 h gültig, danach 401; Rotation
  während eines laufenden Befehls verliert kein Ergebnis.

### AP-7 — Reveal-Auditierung *(S)*
- **Wunsch an doku/server.js** (außerhalb meiner Dateihoheit): `decryptIfAllowed`
  (`server.js:633-636`) schreibt bei jedem erfolgreichen Reveal einen `logAudit`-Eintrag
  `action: "secret-revealed"` mit Entität, Feldname und Kunde — **nie** mit dem Wert.
  Rate-Limit je Nutzer, damit ein Formular mit 30 Feldern nicht 30 Zeilen erzeugt: ein Eintrag
  je Datensatz und Aufruf.
- **Test:** neuer Fall in `doku/permissions.test.js` bzw. ein DB-Test im Container.

### AP-8 — Token-Hygiene *(S)*
- **Wunsch an doku/server.js:** `expiresInDays` auf 1–90 begrenzen, `null` ablehnen (`:2963-2964`);
  neue Route `POST /api/enrollment-profiles/:id/revoke-agents` mit Vorschau;
  Profile 15 und 16 nachträglich befristen (Betreiberhandlung, nicht Code).
- **Meine Datei:** `doku/command-state.js` bleibt unberührt; die Ablaufwarnung gehört ins
  Attention-Schema (Wunsch an den Console-Bereich).

### AP-9 — Rechteprüfungen nachziehen *(S)*
- **Wunsch an doku/server.js und doku/rmm-routes.js:** `requirePermission(req, res, "rmm.view")`
  an `:3020`, `:3286`, `:3399`, `:3429`, `:2895`, `:2913` sowie an den fünf Leserouten in
  `rmm-routes.js` (`:29`, `:39`, `:75`, `:136`, `:207`). Heute ohne Wirkung (jeder hat
  `rmm.view`), aber die Stelle muss existieren, bevor `rmm.view` je eingeschränkt wird.

### AP-10 — Redaktion und Betriebsdokument *(S)*
- **Dateien:** `doku/command-state.js` (`redactOutput(text)` + Export, aufgerufen in
  `agent-api.js:649`), `docs/betrieb/agent-sicherheit.md` (neu).
- **Inhalt des Dokuments:** Bedrohungsmodell in einem Absatz · was ein gestohlenes Credential
  kann und was nicht · was ein gestohlener Enrollment-Token kann · Notaus-Anleitung (AP-2) ·
  Widerruf und Massenwiderruf · „Was ein Agent ohne Verbindung tut" (1.20) · Signierungsstand mit
  der Formulierung aus Abschnitt 6 · die Bestellliste aus Abschnitt 2.
- **Test:** keiner (Dokument), aber Querverweis aus `docs/betrieb/README.md` (Wunsch).

**Gesamtaufwand AP-1 bis AP-10:** ≈ 5–7 Personentage. Ohne AP-6 und AP-1 (die beiden großen)
≈ 2,5 Tage.

**Reihenfolge:** AP-2 → AP-4 → AP-5 → AP-9 → AP-3 → AP-7 → AP-8 → AP-10 → AP-1 → AP-6.
AP-1 spät, weil es den Arbeitsablauf der Techniker ändert und eine Eigentümerentscheidung braucht;
AP-6 zuletzt, weil es die einzige Migration mit Datenbezug ist.

---

## 6. Darf der Agent „produktionsreif" heißen?

**Nein.** Begründung, in der Reihenfolge des Gewichts:

1. **Die ausgelieferte Software ist nicht signiert.** EXE und MSI tragen keine Authenticode-
   Signatur (`build.sh:71-73` überspringt still). Konsequenzen: SmartScreen warnt bei jeder
   Installation beim Kunden; der Kunde kann nicht prüfen, ob die Datei von uns stammt; **wir**
   können es auch nicht. Eine Fernwartungssoftware, die als SYSTEM läuft und deren Herkunft
   niemand verifizieren kann, ist definitionsgemäß nicht produktionsreif.
2. **Der Auslieferweg trägt ein Langzeitgeheimnis im Klartext.** Die MSI enthält den 30 Tage
   gültigen Enrollment-Token des Standorts (1.8), er landet in einem für jeden Benutzer lesbaren
   Registry-Schlüssel und bleibt dort bei fehlgeschlagener Registrierung stehen.
3. **Es gibt keine Notabschaltung** (1.18). Ein Produkt, das Befehle auf Kundensystemen ausführt,
   braucht einen Schalter, der alles anhält — den gibt es heute nur je einzelnem Agenten.
4. **Kein Update-Pfad.** Eine Sicherheitslücke im Agenten wäre heute nur durch erneute Verteilung
   über GPO/Intune zu schließen — bei 3000 Geräten ist das kein Wartungsplan.
5. Nachrangig, aber real: kein `https`-Zwang (1.3), keine Credential-Rotation (1.4), kein
   Massenwiderruf (1.9), `running`-Zombies (1.11).

**Was der Agent sehr wohl ist:** ein sauber gebauter, eng geschnittener Collector mit einer
bemerkenswert disziplinierten Befehlsstrecke (vier Typen, doppelte Allowlist, Rechte, Feature
Flags, Mengenbremse, Ablauf, Idempotenz auf beiden Seiten, vollständiges Audit). Die
Sicherheitsarchitektur ist da; es fehlen Vertrauensanker und Notfallhebel, nicht Sorgfalt.

### Vorgeschlagene Formulierungen

**Für `docs/betrieb/agent-sicherheit.md` und `docs/current-state.md`:**

> **Reifegrad des Agenten (Stand 2026-09-22): Pilotbetrieb, nicht freigegeben für
> Kundenverteilung in der Breite.**
> Der Agent ist funktional vollständig und auf echten Systemen erprobt. Zwei Voraussetzungen für
> den Regelbetrieb fehlen: die Programmdateien sind nicht signiert (Code-Signing-Zertifikat
> bestellt, nicht eingetroffen), und der Enrollment-Token wird noch im Installationspaket
> mitgeliefert. Bis beides erledigt ist, gilt: Verteilung nur an Standorte, deren
> Installationspaket wir selbst auf die Freigabe legen und nach dem Rollout wieder entfernen;
> Installationspakete nach spätestens 30 Tagen ersetzen; kein automatisches Update.

**Für die Oberfläche (Agentenliste / „Agent installieren" in doku), als Hinweisleiste:**

> Diese Installationsdatei ist **nicht digital signiert**. Windows zeigt beim Start eine
> SmartScreen-Warnung; der Kunde kann die Herkunft der Datei nicht prüfen. Die Datei enthält den
> Zugangsschlüssel dieses Standorts im Klartext — nach dem Rollout von der Freigabe entfernen.

**Für Angebote/Produktunterlagen (`docs/betrieb/produkt-vs-emha.md`), falls dort etwas steht:**

> Fernwartung und Inventarisierung stehen als **Vorschaufunktion** zur Verfügung. Die
> Signierung der Endgeräte-Software ist in Vorbereitung.

**Was nicht geschrieben werden darf**, solange die Signatur fehlt: „produktionsreif", „freigegeben",
„sicher verteilbar", „Enterprise-ready", „abgesichert". Der Unterschied zwischen „sorgfältig
gebaut" und „produktionsreif" ist an genau dieser Stelle nicht rhetorisch.

---

## 7. Wünsche an andere Bereiche

An den **Lead Architect** (Console-Architektur):
1. **Drittes Secret** `CONSOLE_PROXY_SECRET` ausschließlich in `caddy/Caddyfile` und in der
   Umgebung von `customers` — nicht in anderen Apps (3.1). Ohne das ist `/api/console/*` von
   jedem Nachbarcontainer als `admins` aufrufbar.
2. **Kundenkontext nicht als Basisdomain-Cookie**, sondern in `/api/console/prefs` (3.5).
   `sites.{$DOMAIN}` bekäme das Cookie sonst mit.
3. Fan-out-Routen bekommen **Aufrufer-Kontext** (`actor`, `groups`), und `know`s bestehende
   `/api/internal/search` (`know/server.js:117`) wird dafür **nicht** wiederverwendet (3.2).
4. Invariante in die Spezifikation: der aktive Kunde ist nie Autorisierungsquelle (3.5).

An den **Frontend/A11y Engineer**:
5. Command Palette ruft nur reguläre App-Routen, nie `/api/internal/*`; Suchergebnisse und
   Attention-Texte werden als Text gerendert, nie als HTML (3.4, 3.8).
6. „Kein Zugriff" und „nicht erreichbar" sind zwei verschiedene Zustände, beide mit Wort und
   Zeichen, nicht nur mit Farbe (3.8, Bauregel 20/21).

An den **Orchestrator / doku-Bereich** (außerhalb meiner Dateihoheit):
7. `doku/server.js`: `requirePermission("rmm.view")` an `:2895`, `:2913`, `:3020`, `:3286`,
   `:3399`, `:3429` und in `doku/rmm-routes.js` an `:29`, `:39`, `:75`, `:136`, `:207` (AP-9).
8. `doku/server.js:633-636`: Reveal auditieren (AP-7).
9. `doku/server.js:2963-2964`: `expiresInDays` auf 1–90 begrenzen, `null` ablehnen (AP-8).
10. `doku/server.js:3619-3634`: `buildTokenizedMsi` und die drei MSI-Download-Routen entfernen,
    Oberfläche auf den Paket-Weg (`:3800`) umstellen (AP-1). **Eigentümerentscheidung nötig.**
11. Neue Route `POST /api/enrollment-profiles/:id/revoke-agents` mit Vorschau (AP-8).
12. Migration: eigene Rolle `doku_audit` als Eigentümer von `audit_log` (1.16) — auf
    Wegwerfkopie proben.

An den **Eigentümer** (Entscheidungen, nicht Code):
13. Zertifikat bestellen: Abschnitt 2, Empfehlung **OV + Cloud-HSM-Signierdienst**.
14. Bleibt `rmm.view` Standardrecht für jeden Angemeldeten, oder wird es vergeben? (1.14)
15. Soll die Rechte-Matrix eine Kundendimension bekommen? (1.11) — für den Verkauf vermutlich ja,
    für den Eigenbetrieb nein.
16. Vier-Augen-Freigabe: bauen mit Standard „aus"? (1.15)
17. AP-1 ändert den Arbeitsablauf „eine Datei doppelklicken" zu „ZIP auspacken, PS1 starten".

---

## 8. Was ich nicht geprüft habe

Ehrlichkeitshalber, damit niemand daraus Sicherheit ableitet:

- **Keine Tests ausgeführt**, kein Zugriff auf den laufenden Stack. Alle Laufzeitaussagen stammen
  aus dem Quelltext oder aus `docs/sicherheit-audit-2026-09-16.md`.
- **`tickets`, `runbooks`, `emergency` nur oberflächlich** (Routenliste für Abschnitt 4). Ob dort
  Audit und Papierkorb wirklich durchgängig sind, ist **nicht** verifiziert — die Tabelle sagt
  „zu prüfen", wo ich es nicht belegen konnte.
- **Authentik-Blueprints und Policies** nicht gelesen (nicht im Prüfumfang); die Aussage
  „neue Module haben `return True`" stammt aus dem Rahmen.
- **`docs/agent-api.openapi.yaml`** nur als vorhanden zur Kenntnis genommen, nicht gegen die
  Implementierung abgeglichen. Ein Abgleich wäre ein sinnvolles eigenes kleines Paket.
- Ob **`wixl`** `MsiHiddenProperties` und eine zweite `UpgradeVersion` unterstützt (1.8, 1.21):
  nicht verifiziert, nur als „zu prüfen" markiert.
- **`retention.js`** nicht auf eine Aufbewahrungsfrist für `audit_log` geprüft.
