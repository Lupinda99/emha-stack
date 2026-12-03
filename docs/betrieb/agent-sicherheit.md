# Agent/RMM — Sicherheit im Betrieb

Stand 2026-09-22. Zielgruppe: wer den Stack betreibt und im Ernstfall handeln muss.
Grundlage: `docs/plans/2026-09-22-agent-sicherheit.md` (Analyse, mit Belegstellen),
`docs/plans/2026-09-22-umsetzung-doku-rmm.md` (was davon gebaut wurde).

Dieses Dokument beschreibt **den Agenten**, nicht den gesamten Stack. Für alles andere:
[README.md](README.md).

---

## 1. Reifegrad — die eine Aussage, die vorn stehen muss

> **Reifegrad des Agenten (Stand 2026-09-22): Pilotbetrieb, nicht freigegeben für
> Kundenverteilung in der Breite.**
> Der Agent ist funktional vollständig und auf echten Systemen erprobt. Zwei Voraussetzungen für
> den Regelbetrieb fehlen: die Programmdateien sind nicht signiert (Code-Signing-Zertifikat
> bestellt, nicht eingetroffen), und der Enrollment-Token wird noch im Installationspaket
> mitgeliefert. Bis beides erledigt ist, gilt: Verteilung nur an Standorte, deren
> Installationspaket wir selbst auf die Freigabe legen und nach dem Rollout wieder entfernen;
> Installationspakete nach spätestens 30 Tagen ersetzen; kein automatisches Update.

Was **nicht** geschrieben werden darf, solange die Signatur fehlt: „produktionsreif",
„freigegeben", „sicher verteilbar", „Enterprise-ready", „abgesichert".

Was der Agent **sehr wohl** ist: ein eng geschnittener Collector mit einer disziplinierten
Befehlsstrecke — vier Befehlstypen, Allowlist auf beiden Seiten, Rechte, Feature Flags,
Mengenbremse, Ablauf, Idempotenz, vollständiges Audit. Es fehlen Vertrauensanker und
Notfallhebel, nicht Sorgfalt.

---

## 2. Bedrohungsmodell in einem Absatz

Der Agent läuft als `LocalSystem` auf Kundenrechnern und spricht **ausschließlich ausgehend** mit
`doku.emha.app` über HTTPS. Es gibt keinen Listener, keinen eingehenden Port, keinen Weg, einen
Agenten von außen anzusprechen: der Server legt Befehle in eine Warteschlange, der Agent holt sie
ab. Ausgeführt werden kann nur, was in `doku/rmm/command-state.js` **und** in
`agent/Emha.Collector/CommandRunner.cs` steht — vier Typen, kein generisches „führe diese
Zeichenkette aus". Die realistischen Angriffswege sind deshalb: (a) ein gestohlenes
Agent-Credential, (b) ein abgeflossener Enrollment-Token, (c) ein übernommenes Technikerkonto in
doku, (d) ein kompromittierter doku-Server selbst. Gegen (d) hilft nichts in diesem Dokument —
gegen (a) bis (c) die folgenden Abschnitte.

---

## 3. Was ein gestohlenes **Agent-Credential** kann — und was nicht

Das Credential ist der Bearer-Token eines einzelnen Geräts. Es liegt auf dem Endgerät unter
`C:\ProgramData\EMHA\Collector\credential.bin`, DPAPI-verschlüsselt an diese Maschine gebunden,
der Ordner auf SYSTEM und Administratoren beschränkt.

Der Ordner wird nicht blind übernommen (`DataDirGuard.cs`, im Quelltext seit 2026-12-03, noch in
keinem ausgelieferten Paket): `C:\ProgramData` erlaubt jedem Benutzer, Unterordner anzulegen. Findet
der Agent beim Start einen Datenordner mit fremdem Besitzer, mit ausdrücklichen Rechten für andere
oder als Verknüpfung vor, schiebt er ihn beiseite, legt ihn neu an und nimmt nur die Zugangsdatei
als neue Datei mit. Besitzer und Zugriffsliste von `EMHA` und `EMHA\Collector` setzt er dabei neu.
**Vor dem ersten Paket mit dieser Änderung auf einem Testgerät mit erhöhten Rechten prüfen**
(Ordner als Benutzer vorab anlegen, `--setup`, dann `icacls` und Besitzer ansehen) — der Teil, der
den Besitzer auf Administratoren setzt, ließ sich ohne erhöhte Rechte nicht ausführen. Dafür gibt
es die Probe `agent/tools/datadir-probe/probe.ps1`: sie übersetzt dieselbe `DataDirGuard.cs` mit,
fragt nach erhöhten Rechten und spielt in einem Wegwerf-Ordner unter `C:\ProgramData` drei Fälle
durch (neu, vom Benutzer vorab angelegt, Verknüpfung); der echte Datenordner und ein laufender
Agent bleiben unberührt. Letzte Zeile der Ausgabe: `ERGEBNIS: BESTANDEN`.

**Ehrlich dazugesagt:** DPAPI mit `LocalMachine`-Geltungsbereich schützt **nicht** gegen einen
lokalen Administrator des Endgeräts. Wer dort Administrator ist, kann `ProtectedData.Unprotect`
mit demselben Geltungsbereich aufrufen und das Credential im Klartext lesen. Der Schutz wirkt
gegen normale Benutzer und gegen das Kopieren der Datei auf einen anderen Rechner — mehr nicht.

| Kann | Kann nicht |
|---|---|
| Messwerte und Inventar **für dieses eine Gerät** einliefern (Falschdaten in der Dokumentation) | Daten eines anderen Geräts oder Kunden schreiben — Kunde und Standort kommen immer aus dem Token, nie aus dem Body |
| Befehle abholen, die ein berechtigter Techniker **für genau dieses Gerät** angelegt hat | Befehle anlegen (das ist SSO + Recht `rmm.command.*`) |
| Ergebnisse dafür melden | irgendetwas ausführen, das nicht im Katalog steht |
| Die Update-Auskunft abfragen (`GET /api/agent/v1/update`) | Die Dokumentation lesen — es gibt keine Leseroute für Agenten |
| Sich abmelden (`POST /api/agent/v1/deregister`) → Gerät steht danach auf `disabled` | Eine Sperre aufheben |

Seit 2026-09-22 verfällt ein Credential außerdem von selbst: der Server tauscht es **nach 30
Tagen** über die Heartbeat-Antwort aus (`rotate`), das alte bleibt noch 48 Stunden gültig. Ein
abgeflossenes Credential ist damit spätestens nach ~32 Tagen wertlos, ohne dass jemand etwas tun
muss. Vorher galt ein 2026 vergebenes Credential 2030 noch.

Geht die Antwort mit dem neuen Credential verloren, meldet sich der Agent weiter mit dem alten;
der Server erkennt das und rotiert erneut (höchstens alle 10 Minuten), wobei die Frist des
vorgelegten Credentials von vorn beginnt. Ein Agent, der überhaupt sprechen kann, sperrt sich also
nicht selbst aus — nur ein Agent, der 48 Stunden gar nichts mehr sagt, braucht danach eine
Neuregistrierung.

**Aber nicht unbegrenzt.** Nach **fünf** nicht übernommenen Angeboten in 24 Stunden hört der Server
auf: keine weitere Rotation, und die Frist des vorgelegten Credentials wird **nicht** mehr
verlängert. Es läuft in seinem bestehenden Fenster aus (bis zu 48 h Vorlauf), der Agent fällt
sichtbar aus. Das ist Absicht: sonst liefe ein Rechner, der `credential.bin` nicht schreiben kann
(Platte voll, Datei gesperrt, DPAPI defekt), unbegrenzt auf einem beliebig alten Credential weiter
— das 30-Tage-Höchstalter wäre still außer Kraft.

Sichtbar wird das an zwei Stellen: `rmm_agents.credential_rotation_stalled_at` (gesetzt, sobald die
Grenze erreicht ist; geleert, sobald sich der Agent wieder mit dem aktuellen Credential meldet) und
**ein** Audit-Eintrag `rotation-stalled`. Wer betroffen ist:

```bash
docker compose exec -T postgresql psql -U authentik -d doku -c \
  "SELECT a.id, a.hostname, c.name, a.credential_rotation_stalled_at
     FROM rmm_agents a JOIN customers c ON c.id = a.customer_id
    WHERE a.credential_rotation_stalled_at IS NOT NULL ORDER BY 4"
```

Auf dem Gerät nachsehen (Platte, Rechte auf `C:\ProgramData\EMHA\Collector`) oder neu registrieren.

Abgelaufene Credential-Zeilen räumt der stündliche Aufräumjob **90 Tage nach ihrem Ablauf** weg
(`retention.js`). Das aktuelle Credential eines Agenten wird dabei nie gelöscht — sonst sperrte
die Aufbewahrung Geräte aus, die sich länger nicht gemeldet haben.

**Sofortmaßnahme bei Verdacht:** Agent sperren — doku → Kunde → Agenten → *Sperren*
(`POST /api/agents/:id/revoke`, Recht `rmm.agent.revoke`). Das ist endgültig; ein gesperrtes Gerät
kommt auch über eine Wiederanmeldung nie wieder herein, es muss in doku bewusst neu angelegt
werden. Milder: *Quarantäne* — das Gerät meldet weiter, bekommt aber keine Befehle mehr.

---

## 4. Was ein gestohlener **Enrollment-Token** kann

Der Enrollment-Token gilt für einen **Standort**, nicht für ein Gerät, und läuft immer ab: der
beim Download je Standort entstehende 30 Tage, ein unter „Zugänge verwalten“ ausgestellter 1 bis
90 Tage. Unbefristete gibt es seit Paket H1 (2026-10-02, Migration 068) nicht mehr — die Route
prüft 1–90 Tage ablehnend, die Datenbank verbietet `NULL` und mehr als 90 Tage ab Ausstellung
(Trigger beim Anlegen), die Registrierung lehnt ein Profil ohne Ablauf ab. Altprofile ohne Ablauf
bekamen „Ausstellung + 90 Tage, mindestens Update + 7 Tage“ mit Verlaufseintrag.

| Kann | Kann nicht |
|---|---|
| Neue Geräte bei diesem Kunden/Standort registrieren und dafür je ein Credential bekommen | Ein Gerät übernehmen, das noch lebt — eine Wiederanmeldung auf eine Identität, die in den letzten 24 h gemeldet hat, wartet auf Freigabe durch einen Menschen (Migration 013) |
| Das Installationspaket herunterladen (`GET /api/agent/v1/installer/:kind`) | Eine gesperrte Identität wiederbeleben — das wird mit 403 und Audit-Eintrag `enroll-denied` abgelehnt |
| Sich als ein Gerät ausgeben, dessen MachineGuid der Angreifer kennt und das **seit mehr als 24 h still ist** | Kunde oder Standort wählen — beides steckt im Profil |

**Sofortmaßnahmen:**

1. **Profil widerrufen** — doku → Kunde → *Agent installieren* → Profil → *Widerrufen*. Wirkt
   sofort für neue Registrierungen. **Achtung:** bereits registrierte Agenten bleiben davon
   unberührt — das ist Absicht und meistens richtig.
2. **Massenwiderruf**, wenn man genau das nicht will: alle mit diesem Profil registrierten
   Agenten sperren. Die Logik steht in `doku/rmm/agent-api.js` als
   `revokeAgentsByProfile(pool, profileId, { dryRun })`; `dryRun: true` liefert die Vorschau
   („37 Agenten betroffen") und ändert nichts. Die Bedienoberfläche dazu ist noch nicht gebaut
   (offener Punkt, Abschnitt 9) — bis dahin über den Betreiber.
3. **Pakete einsammeln:** die MSI auf der Kundenfreigabe löschen. Bis AP-1 vollständig ausgerollt
   ist, steckt der Token in der Datei (Abschnitt 8).

---

## 5. Notaus — die Flotte anhalten

**Wofür:** „Unser doku könnte kompromittiert sein", „ein Technikerkonto wurde übernommen", „wir
wissen gerade nicht, was in der Warteschlange steht". Es gibt **einen** Schalter für alles.

**Wirkung:** kein Agent bekommt mehr einen Befehl ausgeliefert. Alle melden weiter (Heartbeat,
Messwerte, Inventar) — man verliert also keine Sicht, nur die Handlungsfähigkeit. Bestehende
Befehle werden **nicht verworfen**: sie bleiben in der Warteschlange und werden wieder zugestellt,
sobald der Schalter zurückgeht. Die Agenten zeigen „Quarantäne" im Taskleistensymbol.

**So geht es (Reihenfolge nach Eile):**

*Bedienoberfläche* — doku → RMM → *Feature Flags* → `agent_commands` → Ebene *global* → aus.
Recht `rmm.flags.edit` (Gruppe `rmm-admin` oder `admins`). Wird auditiert.

*Direkt in der Datenbank*, wenn die Oberfläche nicht erreichbar ist:

```bash
cd /opt/stack
docker compose exec -T postgresql psql -U authentik -d doku -c \
  "UPDATE rmm_feature_flags SET enabled = false, updated_by = 'Notaus', updated_at = now()
    WHERE flag = 'agent_commands' AND scope = 'global'"
```

*Enger als global* — nur ein Kunde, ein Standort oder ein Gerät:

```sql
INSERT INTO rmm_feature_flags (flag, scope, scope_id, enabled, updated_by)
VALUES ('agent_commands', 'customer', <customer_id>, false, 'Notaus')
ON CONFLICT (flag, scope, scope_id) WHERE scope_id IS NOT NULL
DO UPDATE SET enabled = false, updated_at = now();
```

**Ein AUS gewinnt immer.** Anders als bei den übrigen Feature Flags entscheidet hier nicht die
spezifischste Ebene: steht irgendeine passende Zeile auf `false`, bekommt dieser Agent keine
Befehle. Ein Notaus ist ein Veto, kein Vorrang — sonst liefe ein Kunde weiter, für den vor Monaten
einmal jemand eine Ausnahme angelegt hat, und es fiele niemandem auf. **Folge für den Betrieb:**
während eines globalen Halts lässt sich ein einzelnes Gerät nicht per `device = true`
freischalten. Wer an einem Gerät weiterarbeiten muss, hält stattdessen gezielt eng an (nur den
betroffenen Kunden/Standort) statt global.

**Zurücknehmen:** die abschaltende Zeile auf `true` setzen oder entfernen — und zwar **alle**.
Solange irgendwo noch ein `false` steht, bleibt der betroffene Bereich stehen:

```bash
docker compose exec -T postgresql psql -U authentik -d doku -c \
  "SELECT scope, scope_id, enabled, updated_by, updated_at FROM rmm_feature_flags
    WHERE flag = 'agent_commands' AND enabled = false"
```

**Grenzen, ehrlich:** Der Notaus wirkt im Auslieferpfad des Servers. Ein Befehl, der bereits
abgeholt und gestartet wurde, läuft zu Ende — den holt kein Schalter zurück. Und ein Agent ohne
Netzverbindung erfährt ohnehin nichts; er bekommt aber auch keine Befehle (Abschnitt 7).

---

## 6. Widerruf und Massenwiderruf

| Fall | Mittel | Wirkung | Rückgängig |
|---|---|---|---|
| Ein Gerät verhält sich auffällig | *Quarantäne* (`rmm.agent.quarantine`) | meldet weiter, keine Befehle | ja |
| Ein Gerät ist kompromittiert | *Sperren* (`rmm.agent.revoke`) | Credential sofort wertlos, offene Befehle abgebrochen | **nein** (Status ist final) |
| Ein Gerät wird abgebaut | Deinstallation | Agent meldet sich selbst ab → `disabled` | Neuinstallation |
| Ein Enrollment-Token ist abgeflossen | Profil widerrufen | keine neuen Registrierungen | ja |
| … und alles damit Registrierte ist verdächtig | Massenwiderruf (`revokeAgentsByProfile`) | alle betroffenen Agenten gesperrt | **nein** |
| Die ganze Flotte ist verdächtig | Notaus (Abschnitt 5) | keine Befehle mehr, Sicht bleibt | ja |

Jede dieser Handlungen steht im Audit (`audit_log`, für die App-Rolle append-only): `quarantined`,
`revoked`, `deregistered`, `credential-rotated`, `enroll-denied`, `command-*`.

---

## 7. Was ein Agent ohne Verbindung tut

Das ist eine **Entscheidung**, keine fehlende Funktion, und sie soll so bleiben.

- **Messwerte** sammelt er weiter und legt sie in die Warteschlange auf der Platte
  (`C:\ProgramData\EMHA\Collector\spool`, höchstens 600 Dateien ≈ 2 Tage im Fünf-Minuten-Takt).
  Beim nächsten erfolgreichen Lauf gehen sie zuerst raus, damit der Verlauf stimmt.
- **Inventar** genauso.
- **Befehle: nichts.** Es gibt keinen Weg, einem Agenten einen Auftrag mitzugeben, den er später
  ohne Serverkontakt ausführt. Ein Agent, der gespeicherte Aufträge abarbeitet, ist ein Agent,
  dessen Aufträge man nicht mehr zurückziehen kann — genau das wollen wir nicht.
- **Quarantäne und Notaus** gelten ohne Netz automatisch, aber nicht, weil der Agent sich daran
  erinnert: nach einem Dienstneustart ohne Netz steht sein interner Zustand wieder auf „nicht in
  Quarantäne". Ohne Netz gibt es aber auch keine Befehle. Kein Loch, nur erklärungsbedürftig.
- **Registrierung** wiederholt der Dienst jede Minute, solange kein Credential da ist. Eine
  Installation, die beim Rollout keinen Server erreicht hat, holt sich das selbst.

---

## 8. Signierungsstand und Auslieferweg

**Stand: EXE und MSI sind nicht signiert.** `agent/build.sh` überspringt das Signieren still, wenn
`EMHA_CERT` fehlt. Folgen: SmartScreen warnt bei jeder Installation beim Kunden; der Kunde kann
die Herkunft der Datei nicht prüfen; **wir** können es auch nicht.

Hinweistext für die Oberfläche („Agent installieren"):

> Diese Installationsdatei ist **nicht digital signiert**. Windows zeigt beim Start eine
> SmartScreen-Warnung; der Kunde kann die Herkunft der Datei nicht prüfen. Die Datei enthält den
> Zugangsschlüssel dieses Standorts im Klartext — nach dem Rollout von der Freigabe entfernen.

**Der Token im Paket (AP-1).** Die MSI trug bis 2026-09-22 den Enrollment-Token im Klartext:
doku patchte einen 48-Zeichen-Platzhalter byteweise in die fertige Datei. Das blockierte jede
Signatur — eine nachträglich veränderte MSI ist keine signierte MSI mehr.

Seit 2026-09-22 ist der Platzhalter aus `agent/Installer/Package.wxs` **entfernt**. Die gebaute MSI
ist für alle Kunden byteidentisch und signierbar. Der Token kommt zur Installationszeit dazu:

```
msiexec /i EmhaCollector.msi /qn ENROLLMENT_TOKEN=emha_…
```

genau so, wie es das `Installieren.ps1` aus dem Paket-ZIP
(`GET /api/enrollment-profiles/:id/package`) bereits tut. **Der Arbeitsablauf ändert sich damit
von „eine Datei doppelklicken" zu „ZIP auspacken, PS1 starten" — das ist eine bewusste
Entscheidung des Eigentümers und noch nicht abschließend getroffen** (siehe Abschnitt 9).

**Übergang beachten:** der Paket-Weg (`/package`) legt die unveränderte MSI ins ZIP und
funktioniert mit der neuen Datei sofort. Die drei Routen, die den Token noch in die Datei patchen
(`buildTokenizedMsi` in `doku/server.js`), finden den Platzhalter dagegen nicht mehr und antworten
mit „Das Installationspaket enthält keinen Platzhalter — bitte neu bauen." Das ist ein sauberer
Abbruch, keine beschädigte Datei — aber ab dem nächsten Agent-Build ist **der Paket-Weg der
einzige, der funktioniert**.

Was sich unabhängig davon bereits gebessert hat: `Config.ClearEnrollmentToken()` löscht den
Klartext-Token aus der Registry jetzt auch nach **endgültiger Ablehnung** (HTTP 401/403), nicht
mehr nur nach Erfolg — vorher blieb er nach einer gescheiterten Verteilung unbegrenzt in einem
für jeden Benutzer lesbaren Schlüssel stehen. Schlägt das Löschen fehl, steht das jetzt mit
Begründung im Agentenprotokoll statt still geschluckt zu werden.

**Updates.** `GET /api/agent/v1/update` liefert dem Agenten mit seinem eigenen Credential
`{version, sha256, size, url, signed: false, installable: false}`. Der Agent **installiert
nichts**. Ein SHA-256 über HTTPS ist nur so vertrauenswürdig wie der Server, der ihn nennt; ohne
Authenticode hat Windows selbst keine Prüfmöglichkeit. Der Kanal existiert, das Vertrauen fehlt —
und genau das steht in der Antwort.

---

## 9. Bestellliste und offene Entscheidungen

### 9.1 Zertifikat

| Punkt | Empfehlung | Begründung |
|---|---|---|
| Typ | **OV Code Signing** | EV bringt nur sofortige SmartScreen-Reputation; bei wenigen Installationen im Monat baut OV die Reputation in Wochen auf und kostet deutlich weniger. Wenn SmartScreen-Warnungen beim Kunden ab Tag 1 inakzeptabel sind: EV. |
| Aussteller | DigiCert, Sectigo, SSL.com oder GlobalSign | Alle vier bieten Cloud-Signierung. |
| Laufzeit | 3 Jahre | Mit RFC-3161-Zeitstempel überleben die Signaturen den Ablauf. |
| Name im Zertifikat | exakt die Firmierung aus dem Handelsregister | Weicht sie von „EMHA" ab, steht im UAC-Dialog beim Kunden der Registername. Vorher entscheiden. |
| Unterlagen | Handelsregisterauszug, Gewerbeanmeldung, verifizierbare Telefonnummer, Geschäftsadresse, ggf. D-U-N-S | Der Telefonrückruf ist erfahrungsgemäß der langsamste Schritt. |
| Vorlauf | OV 1–5 Werktage, EV bis 2 Wochen | Die Bestellung ist der kritische Pfad. |

### 9.2 Schlüsselverwahrung — die eigentliche Entscheidung

Seit 2023-06-01 verlangt das CA/Browser Forum FIPS 140-2 Level 2 (oder CC EAL4+) für private
Code-Signing-Schlüssel. Es gibt zwei Wege:

- **(A) USB-Hardware-Token** (z. B. SafeNet eToken 5110 CC). Billiger, aber der Token muss beim
  Signieren an einem Windows-Rechner stecken. Der Agent-Build läuft heute in einem Linux-Container
  auf dem VPS — mit Token ginge das **nicht mehr**, der Build müsste auf einen Arbeitsplatz
  wandern. Reproduzierbarkeit und CI wären dahin.
- **(B) Cloud-HSM-Signierdienst** — DigiCert KeyLocker, SSL.com eSigner, Sectigo Cloud Signing,
  GlobalSign Atlas. Schlüssel im HSM des Ausstellers, Signatur per PKCS#11.
  **Empfehlung: B.** Der `osslsigncode`-Aufruf in `agent/build.sh` bleibt fast unverändert
  (`-pkcs12 …` → `-pkcs11module … -pkcs11cert …`), der Container-Build bleibt, und derselbe
  Schlüssel kann später das Update-Manifest signieren.

**Konkret zu besorgen bei Weg B:**

1. OV-Code-Signing-Zertifikat **mit Cloud-Signing-Option** (bei der Bestellung ausdrücklich
   mitbestellen — nicht bei allen Ausstellern nachkaufbar).
2. Die PKCS#11-Bibliothek des Anbieters für **Linux x86-64** (DigiCert: `libsmpkcs11.so`;
   SSL.com: `eSignerCKA`/`CodeSignTool`). Muss ins `emha-wixl`-Image
   (`agent/Installer/Dockerfile`).
3. HSM-Zugangsdaten (API-Key/Client-Zertifikat + Kennwort/TOTP-Seed). **Nicht** in die `.env` auf
   dem Produktiv-VPS und nicht ins Repo: der Agent-Build ist ein Release-Vorgang, kein
   Laufzeitvorgang. Ablage im verschlüsselten Speicher des Build-Rechners bzw. als CI-Secret.
4. **Zeitstempeldienst nach RFC 3161** (`http://timestamp.digicert.com` steht bereits in
   `build.sh`). Beim Aussteller prüfen, ob dessen eigener Dienst verlangt wird. **Ohne Zeitstempel
   sind alle Signaturen nach Zertifikatsablauf ungültig — nicht optional.**
5. `osslsigncode verify -in dist/EmhaCollector.msi` als **harte Abbruchbedingung** im Build. Ein
   stillschweigend unsigniertes Paket darf nicht mehr ausgeliefert werden können.
6. Entscheiden: liegt die signierte MSI im Repo oder nur als Release-Artefakt? Der Ausliefer-Pfad
   (`agentFileInfo("msi")` liest vom Dateisystem des doku-Containers) muss die **signierte** Datei
   bekommen.

### 9.3 Offene Entscheidungen des Eigentümers

| # | Frage | Warum sie jemand entscheiden muss |
|---|---|---|
| 1 | Zertifikat bestellen (9.1/9.2) | Ohne das bleibt der Reifegrad „Pilotbetrieb". Kritischer Pfad. |
| 2 | AP-1 vollständig: `buildTokenizedMsi` entfernen, Oberfläche auf den Paket-Weg | Ändert den Arbeitsablauf der Techniker von „Datei doppelklicken" zu „ZIP auspacken, PS1 starten". |
| 3 | ~~Bleibt `rmm.view` Standardrecht für jeden Angemeldeten?~~ — **entschieden: nein** (Paket H1, 2026-10-02) | Im Katalog kein Standardrecht mehr: neue Installationen und neue Rollen starten ohne, die Vorlagen behalten es. Bestehende Rollen (auch „Standard – alle ohne Rolle“) speichern ihre Rechte ausdrücklich — hier ändert sich nichts, bis ein Admin `rmm.view` in der Standard-Rolle ausschaltet. Das ist der eine offene Handgriff für den Eigenbetrieb (Einstellungen → Rollen). |
| 4 | Bekommt die Rechte-Matrix eine **Kundendimension**? | `rmm-operator` darf `RESTART_SERVICE` heute auf **jedem** Gerät **jedes** Kunden. Für ein Systemhaus mit wenigen Technikern vertretbar; mit Azubis oder externen Dienstleistern nicht. |
| 5 | Vier-Augen-Freigabe für Reboot auf Servern, Massenwiderruf, Purge — bauen mit Standard „aus"? | Bei einem Ein-Personen-Betrieb blockiert Vier-Augen alles. Empfehlung: bauen, Standard aus, Notfall-Umgehung durch `admins` mit Pflichtbegründung. |
| 6 | ~~Enrollment-Token: Obergrenze 90 Tage erzwingen, `null` verbieten~~ — **erledigt** (Paket H1, 2026-10-02) | Route `lib/enrollment-routes.js` (1–90 Tage, ablehnend), Migration 068 (NOT NULL, Vorgabe 30, Trigger „höchstens 90 Tage ab Ausstellung“), Registrierung ohne Ablauf abgelehnt. Die Altprofile ohne Ablauf (15, 16) gelten bis Ausstellung + 90 Tage, mindestens 7 Tage ab dem Update; danach neues Paket ausstellen. |

### 9.4 Bekannte Lücken, die bewusst offen sind

- **Kein Certificate Pinning.** In einem Kundennetz mit TLS-aufbrechendem Proxy sieht die
  Gegenstelle das Credential. Pinning auf das Blattzertifikat ist **keine** Lösung — Let's Encrypt
  rotiert alle 60 Tage und legte damit die Flotte still. Falls Pinning: SPKI der ISRG-Kette,
  abschaltbar per Registry-Wert.
- **Keine TPM-Attestierung der Geräteidentität.** MachineGuid und SMBIOS-UUID sind
  selbst behauptet. Kompensiert durch die Freigabepflicht bei Wiederanmeldung lebender Identitäten.
- **Kein Anti-Tamper gegen lokale Administratoren.** Auf Windows nur mit PPL/Kernel-Treiber
  realistisch; ein signierter Treiber ist ein eigenes Produkt.
- **Kein MFA-Step-Up je Aktion.** Mit Authentik-Proxy-Provider-Headern nicht abbildbar; MFA bei
  der Anmeldung ist aktiv.
- **Keine echten Einmal-Token.** Unvereinbar mit GPO-/Intune-Massenverteilung; ersetzt durch kurze
  Gültigkeit, Freigabepflicht und Massenwiderruf.
- **`ENROLLMENT_TOKEN` steht seit Paket H1 (2026-10-02) in `MsiHiddenProperties`** — als
  gewöhnliche Property-Zeile in `agent/Installer/Package.wxs`, nicht als `Hidden="yes"`: wixl kennt
  am Property-Element nur `Value` und `Secure` (msitools `tools/wixl/wix.vala`, `WixProperty`) und
  schreibt jede Property mit Wert unverändert in die Property-Tabelle (`builder.vala`,
  `visit_property`) — genau das wertet Windows Installer aus. `agent/build.sh` prüft die Zeile nach
  jedem Bau (`msiinfo export … Property`) und bricht sonst ab; der erste Bau auf dem VPS bestätigt
  es. Wirkung laut Microsoft: der Wert erscheint nicht im msiexec-Protokoll (`/l*v` oder
  Logging-Richtlinie unter `%TEMP%`). **Bleibt offen:** mit der Debug-Richtlinie 7 protokolliert
  Windows die Kommandozeile trotzdem, und solange msiexec läuft, steht der Token in der Prozessliste
  (`Installieren.ps1` übergibt ihn als `ENROLLMENT_TOKEN=…`). Ob die Aktionsdaten von
  `WriteRegistryValues` im ausführlichen Protokoll ebenfalls maskiert werden, ist nicht belegt — beim
  nächsten Windows-Test mit `msiexec /l*v` nachsehen.

---

## 10. Spickzettel

```bash
cd /opt/stack
PSQL="docker compose exec -T postgresql psql -U authentik -d doku"

# Notaus AN (ganze Flotte)
$PSQL -c "UPDATE rmm_feature_flags SET enabled=false, updated_by='Notaus', updated_at=now()
          WHERE flag='agent_commands' AND scope='global'"
# Notaus AUS
$PSQL -c "UPDATE rmm_feature_flags SET enabled=true, updated_by='Notaus zurück', updated_at=now()
          WHERE flag='agent_commands' AND scope='global'"
# Steht gerade etwas an?
$PSQL -c "SELECT flag, scope, scope_id, enabled, updated_by, updated_at
            FROM rmm_feature_flags WHERE flag='agent_commands' ORDER BY scope"

# Offene Befehle je Kunde
$PSQL -c "SELECT customer_id, type, status, count(*) FROM rmm_commands
           WHERE status IN ('queued','delivered','running') GROUP BY 1,2,3 ORDER BY 1"

# Wer hat welches Credential seit wann (nie den Wert, nur den Hash)
$PSQL -c "SELECT a.id, a.hostname, cr.valid_from, cr.valid_until, cr.reason
            FROM rmm_agent_credentials cr JOIN rmm_agents a ON a.id=cr.agent_id
           WHERE cr.valid_until IS NULL OR cr.valid_until > now() ORDER BY cr.valid_from"

# Audit zu einem Agenten
$PSQL -c "SELECT created_at, action, result, detail FROM audit_log
           WHERE agent_id = <id> ORDER BY created_at DESC LIMIT 50"
```
