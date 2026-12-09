# EMHA Collector

Sammelt die Inventardaten eines Windows-Systems und schreibt sie als JSON-Datei, die in
doku.emha.app hochgeladen wird.

**Stufe 2** (dieser Stand): registriert sich, sendet alle fünf Minuten Messwerte und einmal täglich
das Vollinventar. Ohne Registrierung funktioniert weiterhin alles wie in Stufe 1 — sammeln und eine
Datei schreiben, ganz ohne Netzwerkverbindung.

## Bauen

```bash
./build.sh
```

Läuft vollständig im Container, braucht kein SDK auf dem Arbeitsplatz und erzeugt beides:

| Datei | Größe | wofür |
|---|---|---|
| `dist/EmhaCollector.exe` | ~34 MB | einzelner Lauf: hinkopieren, starten, fertig |
| `dist/EmhaCollector.msi` | ~30 MB | Verteilung per GPO, Intune oder `msiexec` |

Die EXE ist self-contained (win-x64) — auf dem Zielsystem wird **keine .NET-Laufzeit** gebraucht.

Die Version steht ausschließlich in `Emha.Collector.csproj`. `build.sh` liest sie von dort und
reicht sie an das MSI-Paket weiter, zusammen mit einer daraus deterministisch abgeleiteten
Product-Id — derselbe Stand ergibt also immer dasselbe Paket.

**Eigene Marke (Whitelabel):** `AGENT_BRAND="IT Muster" ./build.sh` setzt den sichtbaren Namen —
Produkt und Hersteller im MSI und in der Softwareliste, Taskleistensymbol, Anzeigename des Dienstes
(„IT Muster Agent"), Neustart-Meldungen an den Anwender und den Kommentar des verwalteten
Administratorkontos. Ohne Angabe bleibt es „EMHA". Technische Namen bleiben absichtlich gleich
(`C:\Program Files\EMHA\Collector`, `HKLM\SOFTWARE\EMHA\Collector`, Dienst `EmhaAgent`,
Aufgabenordner `\EMHA`, Token-Präfix `emha_`), damit Updates bestehende Installationen finden;
auch die UpgradeCode des MSI ändert sich nie. Eine Marke je Installation — ein Update mit anderer
Marke ändert nur die sichtbaren Namen.

## Verteilen (MSI)

Den Enrollment-Token gibt es in doku: Kunde öffnen → **Agent installieren**.

```
msiexec /i EmhaCollector.msi /qn ENROLLMENT_TOKEN=emha_...
msiexec /i EmhaCollector.msi /qn ENROLLMENT_TOKEN=emha_... METRICS_INTERVAL=15
msiexec /i EmhaCollector.msi /qn                     # nur installieren, Einrichtung später
msiexec /x EmhaCollector.msi /qn                     # deinstallieren
```

**Pakete bis 2.7.0 lassen sich so nicht deinstallieren** (Exitcode 1603, Fehler 2731 im Protokoll):
wixl hatte die Aufräumaktion vor `CostInitialize` einsortiert. Abhilfe: auf 2.7.1 aktualisieren
(das Update läuft sauber durch) und danach normal deinstallieren — oder vor Ort als Administrator:

```
"C:\Program Files\EMHA\Collector\EmhaCollector.exe" --uninstall
msiexec /x {ProductCode} /qn UPGRADINGPRODUCTCODE={ProductCode}
```

Der erste Aufruf räumt Dienst, Aufgaben, Daten und Registry ab und meldet beim Server ab; der
zweite entfernt das Paket und überspringt dabei die defekte Aktion. Den Produktcode zeigt
`Get-Package "EMHA Collector" | % { $_.TagId }` oder der Uninstall-Schlüssel in der Registry.

Installiert nach `C:\Program Files\EMHA\Collector\` (per-machine), legt
`HKLM\SOFTWARE\EMHA\Collector` an und startet danach einmalig die Einrichtung: registrieren und
die beiden geplanten Aufgaben anlegen. Eine neue Version ersetzt die alte sauber, weil die
UpgradeCode konstant bleibt.

Seit 2026-09-22 (Sicherheitsbericht AP-1) trägt die gebaute MSI **keinen** Token mehr: der
Platzhalter `emha_TOKENPLACEHOLDER…` ist aus `Installer/Package.wxs` entfernt. Die Datei ist damit
für alle Kunden byteidentisch und signierbar — nachträglich in die Bytes geschriebene Zeichen
machten jede Authenticode-Signatur ungültig. Der Token kommt jetzt ausschließlich zur
Installationszeit dazu, über `ENROLLMENT_TOKEN=…` (so wie es das `Installieren.ps1` aus dem
Paket-ZIP tut). Seit 2026-10-02 (Paket H1) steht `ENROLLMENT_TOKEN` in `MsiHiddenProperties`: der
Wert erscheint nicht im msiexec-Protokoll; `build.sh` prüft das nach jedem Bau. Ein Enrollment-Token
gilt höchstens 90 Tage. Einzelheiten: `docs/betrieb/agent-sicherheit.md`.

Schlägt die Registrierung fehl (Token abgelaufen, Server gerade nicht erreichbar), **gelingt die
Installation trotzdem**. Die Dateien sind dann da, und der Setup-Aufruf holt es nach. Eine bei
jedem Netzwerkhänger zurückgerollte GPO-Verteilung wäre deutlich ärgerlicher als ein Gerät, das
sich später meldet.

### Geplante Aufgaben

| Aufgabe | Takt | Was |
|---|---|---|
| `\EMHA\Collector Messwerte` | alle 5 Minuten | CPU, RAM, Platten, Laufzeit, Sicherheitsstatus |
| `\EMHA\Collector Inventar` | täglich gegen 03:xx | Vollinventar in die Prüfliste |

Beide laufen als SYSTEM. Die krumme Minute beim Inventar ist Absicht: liefen dreitausend Geräte
exakt um 03:00:00 los, träfe das den Server als eine einzige Welle (Kap. 102). Der Versatz kommt
aus dem Rechnernamen, der Server muss dafür nichts verteilen.

### Wo was liegt

```
C:\Program Files\EMHA\Collector\EmhaCollector.exe
C:\ProgramData\EMHA\Collector\credential.bin    DPAPI, an diese Maschine gebunden
C:\ProgramData\EMHA\Collector\spool\            was gerade nicht zugestellt werden konnte
C:\ProgramData\EMHA\Collector\collector.log      selbstbegrenzt auf 512 KB
```

Das Credential liegt **nicht** in der Registry: `HKLM\SOFTWARE` ist für jeden angemeldeten Benutzer
lesbar. Der Enrollment-Token steht dort nur bis zum ersten erfolgreichen Lauf — danach löscht der
Collector ihn selbst.

## Benutzen

Auf dem Zielsystem **als Administrator** ausführen:

```
EmhaCollector.exe
```

Ohne erhöhte Rechte fehlen Rollen-, AD- und Druckerdaten — das Programm sagt das beim Start.

| Betriebsart | Bedeutung |
|---|---|
| (ohne Angabe) | Sammeln und als JSON-Datei ablegen. Braucht keine Registrierung und kein Netz. |
| `--setup` | Einmalige Einrichtung: registrieren und geplante Aufgaben anlegen. |
| `--enroll [token]` | Nur registrieren. Ohne Angabe wird der Token aus der Registry gelesen. |
| `--metrics` | Messwerte sammeln und senden. Läuft normalerweise als geplante Aufgabe. |
| `--upload` | Vollinventar sammeln, ablegen **und** senden. |
| `--status` | Zeigen, was eingerichtet ist. |
| `--remove-tasks` | Geplante Aufgaben wieder entfernen. |

| Option | Bedeutung |
|---|---|
| `--server <url>` | Serveradresse übersteuern. Standard: aus der Registry. |
| `--interval <min>` | Takt der Messwerte bei `--setup`. Standard: 5. |
| `--out <Pfad>` | Zieldatei oder Zielordner. Standard: neben der EXE. |
| `--skip <Liste>` | Quellen auslassen: `ad,dhcp,dns,hyperv,printers,security,hardware` |
| `--public-ip` | Öffentliche IP ermitteln. **Die einzige ausgehende Verbindung**, deshalb standardmäßig aus. |
| `--quiet` | Nur Fehler ausgeben. |

Auf einem **Domain Controller** liefert ein Lauf am meisten: Benutzer, Computer, DHCP, DNS und
Hyper-V auf einmal. Auf einem einzelnen PC beschreibt er nur diesen PC.

## Was gesammelt wird

Identität (`MachineGuid`, SMBIOS-UUID, Seriennummer, AD-ObjectGUID), Betriebssystem, Hersteller
und Modell, Netzwerkkonfiguration, AD-Benutzer und -Computer, DHCP-Reservierungen, DNS-A-Einträge,
Hyper-V-VMs, Netzwerkdrucker. Seit 2.8 der Block `security` (Grundschutz), seit 2.9 der Block
`hardware` (Inventar-Tiefe, Abschnitt unten).

**Nicht** gesammelt: Passwörter, Hashes, Kerberos-Secrets, private Schlüssel, Dateiinhalte,
Dateinamen, Kommandozeilen, Event Logs (Masterplan Kap. 11 und 163) — einzige Ausnahme seit 2.9:
Name und Zeitpunkt der letzten interaktiven Anmeldung (Ereignis 4624), sonst nichts aus dem Protokoll.

## Technische Entscheidungen

**Active Directory über LDAP, nicht über das PowerShell-AD-Modul.** `Get-ADUser`/`Get-ADComputer`
setzen RSAT voraus, das auf normalen Servern oft fehlt — dann lieferte das alte Exportskript
stillschweigend keine Benutzer und keine Computer. LDAP kann jedes domänengebundene Windows ohne
Zusatzinstallation.

**DHCP, DNS und Hyper-V über PowerShell.** Die WMI-Klassen dieser Rollen sind methodenbasierte
CIM-Provider und lassen sich nicht als Instanzen aufzählen. Vertretbar, weil die Module
`DhcpServer`, `DnsServer` und `Hyper-V` zusammen mit ihrer Rolle installiert werden — sie sind
genau dann da, wenn es etwas abzufragen gibt.

**Jedes Modul ist gekapselt.** Ein fehlendes Recht oder ein kaputter Provider kostet eine Quelle,
nicht den Lauf. Was gefehlt hat, steht im Export unter `collector.modules`.

**Kein Trimming beim Build.** `System.Management` und `System.DirectoryServices` lösen Typen per
Reflection auf; ein Trimmer entfernt genau die und das Ergebnis stürzt erst beim Kunden ab.
Stattdessen Komprimierung: rund 34 MB statt 76 MB, ohne dieses Risiko.

**MSI mit wixl, nicht mit WiX.** Das offizielle WiX-Toolset läuft ab Version 4 ausdrücklich nur
unter Windows ("All behavior after this point is undefined") und scheitert beim Linux-Build schon
an einem gewöhnlichen Verzeichnisnamen. `wixl` aus den msitools ist für genau diesen Weg gemacht
und erzeugt eine reguläre MSI. Der Preis: WiX-v3-Dialekt und ein paar fehlende Bequemlichkeiten
(`MajorUpgrade`, `Property/@Secure`), die in `Installer/Package.wxs` von Hand ausgeschrieben sind.

## Signatur

Seit 2.9 sind EXE und MSI **mit einem selbst ausgestellten Zertifikat signiert** (Pilotbetrieb,
Nutzerentscheidung 2026-12-09). Was das bringt und was nicht:

- **Selbstupdate läuft.** Der Agent nimmt ein Paket an, wenn es unverändert ist und genau das
  Zertifikat trägt, dessen SHA-256 in `UpdateKeys.PinnedSignerSha256` angeheftet ist — gleich, ob
  Windows dem Aussteller vertraut (`Core/AuthenticodeRules.cs`, geprüft wird gegen das Zertifikat
  aus dem Prüfzustand von `WinVerifyTrust`). Auf den Kundenrechnern wird dafür **kein**
  Stammzertifikat installiert. Fremde Pakete — auch ordentlich signierte anderer Hersteller —
  werden abgelehnt.
- **Die Warnung bei der Erstinstallation bleibt.** Windows zeigt „Unbekannter Herausgeber", und
  SmartScreen sowie Virenscanner behandeln das Paket wie ein unsigniertes. Das ändert erst ein
  gekauftes Zertifikat; dessen Antragsteller kommt dann nach `UpdateKeys.ExpectedPublishers`, und
  die Version, die ihn zum ersten Mal kennt, wird noch mit dem alten Zertifikat signiert.
- **Ältere Agenten (bis 2.8) kennen das Zertifikat nicht** und aktualisieren sich nicht selbst:
  einmal von Hand die neue MSI darüber installieren.

Der private Schlüssel liegt nur auf dem Arbeitsplatz des Betreibers (Zertifikatsspeicher „Eigene
Zertifikate"), nie auf dem Server. Gebaut und signiert wird von dort mit

    pwsh agent/release/build-signed.ps1 -Server <ssh-ziel-des-build-rechners>

Das Skript baut in zwei Stufen (`BUILD_STAGE=exe`, dann `msi`), signiert dazwischen die EXE und am
Ende die MSI und prüft beide Signaturen. Auf einem Testrechner urteilt der Agent selbst:
`EmhaCollector.exe --verify-package <Datei>` prüft ein Paket genau wie der Selbstupdater. Der
Build-Rechner bleibt eine Vertrauensstelle — signiert wird, was er liefert. Wie man
ein eigenes Zertifikat anlegt (Whitelabel) und sichert, steht im Kopf des Skripts.


## Agent 2.0 — Dienstmodus (seit 2026-09-16)

Dieselbe EXE, ein zusätzlicher Betriebsmodus. `--setup` (vom MSI aufgerufen) legt jetzt den
Windows-Dienst **EMHA Agent** (`EmhaAgent`, Autostart, LocalSystem, Neustart nach Absturz) an und
entfernt die beiden Datenaufgaben; das Taskleistensymbol bleibt eine Aufgabe bei Anmeldung.
Schlägt das Anlegen des Dienstes fehl, bleiben die geplanten Aufgaben als Rückfall — das Gerät
arbeitet dann wie unter 1.x.

Die Dienstschleife (`AgentService.cs`):

| Was | Takt | Endpunkt |
|---|---|---|
| Heartbeat | 60 s ± 25 % | `POST /api/agent/v1/heartbeat` — meldet Version, Zustand; bekommt Intervalle, Versionsstatus, Quarantäne, Update-Hinweis |
| Befehle | 20 s ± 25 % | `GET /api/agent/v1/commands` → ausführen → `POST …/commands/{id}/result` |
| Messwerte | 5 min ± 10 % | wie 1.x |
| Vollinventar | täglich 03:xx | wie 1.x (Minute aus dem Rechnernamen) |

Befehle (`CommandRunner.cs`) — genau vier, kein generischer Pfad:
`RUN_INVENTORY`, `RUN_METRICS`, `RESTART_SERVICE {service}` (Dienstname-Whitelist, nie der Agent
selbst), `REBOOT` (`shutdown /r /t 30`). Jede Befehls-ID wird VOR der Ausführung in
`C:\ProgramData\EMHA\Collector\commands.json` gemerkt (letzte 1000) — auch nach einem Neustart des
Dienstes wird nichts doppelt ausgeführt. Abgelaufenes (`expiresAt`) wird nie ausgeführt.

Update: der Server nennt im Heartbeat eine neuere MSI (Version, URL, SHA-256), und
`GET /api/agent/v1/update` liefert dasselbe auf Anfrage mit dem Agent-Credential. Beide Antworten
tragen ausdrücklich `signed: false` und `installable: false`. Der Agent zeigt das im Symbol und
Protokoll an, **installiert aber nicht** — erst mit signierter MSI (Kap. 155.6).

Seit 2026-09-22 zusätzlich (Sicherheitsbericht 2026-09-22):

- **https-Zwang**: `ServerUrl` aus der Registry und `--server` akzeptieren nur noch `https://`
  (Ausnahme `http://localhost` für Tests). Ein abgelehnter Wert gilt als „keine Serveradresse",
  der Grund steht im Protokoll.
- **Zeitgrenze je Befehl**: die Ausführung läuft unter einem `CancellationToken` aus `expiresAt`,
  gedeckelt je Typ (Inventar 30 min, Messwerte/Dienst 5 min, Neustart 2 min). Ein hängender Lauf
  nimmt die Dienstschleife nicht mehr mit.
- **Credential-Rotation**: bietet der Server in der Heartbeat-Antwort ein neues Credential an
  (`rotate`), speichert der Agent es. Das bisherige bleibt serverseitig 48 h gültig; misslingt
  das Speichern, läuft er mit dem alten weiter.
- **Abmeldung**: `--uninstall` meldet sich vor dem Löschen des Credentials beim Server ab
  (5 s Zeitlimit). Ohne Netz läuft die Deinstallation unverändert durch.

Zum Zusehen: `EmhaCollector.exe --service-console` fährt dieselbe Schleife im Vordergrund.

### Warnung statt Fehlschlag bei Skripten — ab 2.7.0

Enthalten in **2.7.0** (gebaut, noch nicht signiert/veröffentlicht, siehe unten). `AgentService.ExecuteAsync` meldet für
`RUN_SCRIPT` mit Exitcode 1 `status: "warning"` statt `"failed"` — nach der
Skriptbibliothekskonvention (`doku/data/script-library`, `docs/module/doku.md`: Exit 0/1/2 =
ok/Warnung/Fehler) ist das eine Warnung, kein echter Fehlschlag. Andere Befehlstypen (von Hand
eingegebenes PowerShell/CMD, Werkzeuge, Patches, …) bleiben bei `failed` — dort hat Exitcode 1
keine solche Bedeutung.

Der Server versteht `warning` bereits jetzt und ordnet zusätzlich ein `failed` + `exitCode: 1`
eines RUN_SCRIPT-Befehls selbst als `warning` ein — ein Rollout dieser Version ist also **nicht
eilig**: jeder heute laufende Agent (2.0–2.6) wird schon richtig eingeordnet, die neue Version
meldet es nur direkt statt über den serverseitigen Umweg.

**Für den Betreiber beim Release von 2.7.0:** signieren/veröffentlichen wie gewohnt
(`agent/build.sh` mit `EMHA_CERT`, `agent/release`), danach `rmm_agent_versions`
(Kompatibilitätsmatrix, Oberfläche „Agent-Version") auf die neue Version setzen — sonst bleibt
`warning` bei den ausgerollten Agenten nur der serverseitige Umweg.

## Agent 2.7.0 — Betriebsfestigkeit (gebaut, Rollout nach Code-Signing)

**Stand 2026-09-26: 2.7.0 gebaut, Rollout nach Code-Signing.** EXE und MSI liegen unsigniert unter
`/opt/work/agent-27-artefakte/` (nicht im Download-Pfad von doku, nicht veröffentlicht). Grundlage:
Tiefen-Audit A8, Paket P1-8. Die Serverseite ist rückwärtskompatibel: neue Befehlstypen haben
`minAgent 2.7.0`, ältere Agenten bekommen sie nie.

| Thema | Verhalten ab 2.7 | Wo |
|---|---|---|
| Postausgang | 429/503/408/5xx und Netzfehler halten an (Retry-After des Servers, sonst 30 s … 30 min), 401/403/410 halten 1 h an, verworfen wird nur bei 400/404/409/413/422. Reihenfolge bleibt: scheitert das vorderste Paket, wartet alles dahinter — auch das aktuelle Messpaket stellt sich hinten an. Endergebnisse von Befehlen, die nach drei Versuchen nicht ankommen, warten in `spool\results\` (eigener Ordner, max. 500). Die Pause steht in `spool\state.dat` und gilt auch für die geplante Aufgabe. | `Core/Outbox.cs`, `Core/OutboxPolicy.cs`, `ApiClient.cs` (`Spool`) |
| Befehl abbrechen | `CANCEL_COMMAND {commandId}`: jeder Befehl läuft in einem eigenen Windows-Job-Objekt; der Abbruch beendet den ganzen Prozessbaum (auch nachgestartete Installer) und meldet den Zielbefehl als `cancelled`. Wartet der Befehl noch in der Job-Spur, startet er gar nicht. Bei Notaus werden `CANCEL_COMMAND` und `PROCESS_KILL` weiter ausgeführt. Zeitgrenzen beenden jetzt ebenfalls das Job-Objekt. | `ProcessJobs.cs`, `Core/CommandRegistry.cs`, `AgentService.cs` |
| Registrierung nachholen | `--setup` legt den Dienst auch bei gescheiterter Registrierung an. Der Dienst (bzw. die geplante Aufgabe) versucht es mit 1, 2, 4 … 60 min erneut, solange ein Token da ist (Registry oder `enroll-token.bin`). Stand in `status.json` („Registrierung ausstehend (Versuch n, nächster Versuch hh:mm)"), `--status`, Taskleistensymbol. 401/403 löschen den Token wie bisher. | `Modes.cs` (`RetryEnrollmentAsync`), `Core/Backoff.cs` |
| Credential-Rückfall | Bei der Rotation bleibt das bisherige Credential 48 h DPAPI-geschützt in `credential.prev.bin`. Auf 401 wird genau einmal damit versucht (Server aus älterer Sicherung zurückgespielt); klappt es, wird es wieder das aktuelle. Sonst — wie bei 410 — nach 5 min noch einmal, danach nur noch einmal pro Stunde nachfragen; ein ausgetauschtes Credential (Wiederanlauf-Skript) hebt die Pause sofort auf. | `Core/AuthGuard.cs`, `Config.cs` |
| Uhr | `serverTime` aus dem Heartbeat → Versatz (Mitte der Laufzeit). Ablaufzeiten und Zeitgrenzen rechnen nach Serverzeit; der Versatz geht als `clockOffsetSeconds` im Heartbeat mit. Abgelaufenes wird als `expired` samt Grund gemeldet statt still verworfen. | `Core/ClockSync.cs` |
| Deinstallation per Befehl | `UNINSTALL_AGENT {hostname}` (Server: Recht `rmm.agent.uninstall`, Bestätigung mit dem Rechnernamen). Der Agent prüft den Namen, kopiert sich nach `<Datenordner>\uninstall\EmhaUninstall-<id>.exe` (nur SYSTEM/Administratoren, nicht %TEMP%) und startet die Aufgabe `\EmhaAgentUninstall` (SYSTEM). Die Kopie entfernt Dienst, Symbol und Aufgaben, meldet das Endergebnis, ruft `msiexec /x` (UpgradeCode) auf — dessen `--uninstall` meldet ab und löscht Daten/Registry — und räumt ohne MSI selbst auf. Protokoll: `<Datenordner>\uninstall\EmhaUninstall-<id>.log`; `--uninstall` lässt diesen Ordner stehen, die Kopie entfernt ihn am Ende (bei Problemen bleibt das Protokoll). | `SelfUninstall.cs`, `ScheduledTasks.cs` |
| Token aus Datei | `--enroll-file <pfad>` (auch mit `--setup`): Token lesen und die Datei löschen — nur wenn sie wirklich einen Token enthält, über denselben exklusiv geöffneten Handle (kein Austausch zwischen Prüfen und Löschen). Scheitert die Registrierung vorübergehend, wird ein von Hand übergebener Token DPAPI-geschützt in `enroll-token.bin` weitergeführt. `--setup --enroll <token>` bleibt jetzt die Einrichtung (bis 2.6 gewann das letzte Argument). | `Core/EnrollToken.cs`, `Program.cs` |
| Quarantäne ≠ Notaus | Heartbeat-Feld `agentQuarantined` (Server ab diesem Stand): bei Quarantäne wird nicht abgefragt, bei Notaus schon — ausgeführt wird dann nur das Gegenmittel. Ohne das Feld (älterer Server) gilt wie bisher `quarantined`. | `AgentService.ApplyHeartbeat` |

**Tests:** `agent/Emha.Collector.Tests` (xUnit, 56 Tests) prüft die plattformneutrale Logik aus
`Emha.Collector/Core/` unter Linux; `build.sh` führt sie vor jedem Build aus (Rot = kein Paket,
`SKIP_TESTS=1` nur im Notfall). Was an Registry, DPAPI, Job-Objekten, schtasks und msiexec hängt,
lässt sich nur auf Windows prüfen — **Pflicht-Test auf dem Test-PC vor dem Rollout**: Setup ohne
Netz (Dienst da, Status „Registrierung ausstehend", Registrierung nach Netz), laufendes Skript
mit Kindprozess abbrechen, `UNINSTALL_AGENT` (Dienst/Aufgaben/Registry/Dateien weg, Agent in doku
„abgemeldet"), Rotation + Rückfall (credential.prev.bin), `--enroll-file`. Dazu aus dem Review
2026-09-26:

1. **Notaus:** „Befehle ausliefern“ aus → Heartbeat `agentQuarantined: false`, der Agent fragt
   weiter ab und führt nur PROCESS_LIST, PROCESS_KILL und CANCEL_COMMAND aus; ein vorher
   zugestelltes Skript bleibt liegen und kommt nach dem Aufheben. Quarantäne: gar nichts.
2. **Uhr verstellen:** Geräteuhr 15 min vor- bzw. zurückstellen, REBOOT (10 min gültig) anlegen →
   wird nach Serverzeit richtig ausgeführt; einen schon abgelaufenen Befehl meldet der Agent als
   `expired` mit Grund; `clock_offset_seconds` in doku stimmt.
3. **429/Retry-After:** Server bremst (z. B. Ratenlimit senken) → `spool\state.dat` zeigt die
   Pause, nichts wird verworfen, Reihenfolge der Messwerte bleibt; danach läuft alles nach.
4. **Upgrade 2.6 → 2.7 per MSI** (`msiexec /i … /qn` über eine laufende 2.6): Credential bleibt,
   Dienst läuft mit 2.7, Spool-Dateien aus 2.6 werden gesendet, kein zweiter Eintrag in
   „Programme“.
5. **UNINSTALL mit falschem Namen** → Agent meldet „Rechnername passt nicht“, nichts entfernt.
   **EXE-only** (ohne MSI installiert, nur `--setup`) → Deinstallation räumt Dienst, Aufgaben,
   Registry, Daten und Programmordner selbst weg.
6. **ACLs:** `credential.prev.bin`, `enroll-token.bin` und `uninstall\` sind nur für SYSTEM und
   Administratoren lesbar (`icacls`), ein normaler Benutzer kommt nicht heran.
7. **`--enroll-file` mit einer Nicht-Token-Datei** → Fehlermeldung, die Datei bleibt unverändert
   stehen; mit einer echten Token-Datei ist sie danach weg.
8. **Temp-Pfad:** während einer Deinstallation per Befehl liegt nichts von EMHA in `%TEMP%` bzw.
   `C:\Windows\SystemTemp`; Kopie und Protokoll liegen unter `ProgramData\EMHA\Collector\uninstall`.
`--status` zeigt, ob der Dienst eingerichtet ist. `--uninstall` entfernt Dienst, Aufgaben und Daten.

## Agent 2.8.0 — Signaturprüfung, Grundschutz, Köderdateien (gebaut, Rollout nach Code-Signing)

Grundlage: Signaturformat v1 (`docs/rmm/signatur-format.md`, Kopie von H2), Welle G „Grundschutz",
Welle H. Alles Neue ist **standardmäßig aus** bzw. nur lesend: ohne `signedCommands` und ohne
`canary` in der Richtlinie verhält sich 2.8 wie 2.7.4, dazu kommt der Block `security` im Inventar.

| Thema | Verhalten ab 2.8 | Wo |
|---|---|---|
| Vertrauensliste | `GET /api/agent/v1/trustlist` (Bearer, `If-None-Match`) beim Start und stündlich; nach Netz-/Serverfehler in 5 min, ohne Liste beim Server (404) in 15 min erneut; nennt der Heartbeat ein neues `trustlistEtag`, sofort. Signatur gegen `UpdateKeys.PublicKeyPem` (ECDSA P-256 über SHA-256 des kanonischen JSON von `trustlist`; DER laut Format, IEEE-P1363 hilfsweise). Cache `C:\ProgramData\EMHA\Collector\trustlist.signed.json` + `trustlist.etag`, beim Start erneut geprüft. Ungültig, kaputt, **älter** (`generated_at` kleiner als bei der angenommenen) oder mehr als 10 min **in der Zukunft** (Serverzeit, höchstens ± 24 h) oder mit **gleichem Stand, aber anderem Inhalt** → die bisherige bleibt. Optionales Feld `min_mode` (off\|warn\|enforce, fehlt = off; jeder andere Wert → Liste ungültig): signierter Mindestmodus. | `Core/TrustList.cs`, `Signing.cs` |
| Signaturprüfung | Vor der Ausführung signaturpflichtiger Typen, Schritte Format §4 (kid, clientDataJSON, authenticatorData UP+UV, ES256, Nutzlast gegen den tatsächlich gelieferten Befehl, ± 5 min nach Serverzeit — deren Versatz zählt für Signaturen höchstens ± 24 h). Ausgeführte signierte Befehls-IDs merkt sich der Agent bis zum sicheren Ablauf (`signed-replay.txt`). Klassen `ok/missing/invalid/unknown_key/expired/mismatch/no_trustlist`. | `Core/CommandSignature.cs`, `Core/SignedReplayGuard.cs`, `CommandRunner.CheckSignature` |
| Modi `signedCommands` | `off` (Vorgabe, fehlendes Feld = off): wie 2.7. `warn`: ausführen, Ergebnis trägt `signature: <Klasse>` (auch „running"). `enforce`: ohne `ok` nicht ausführen — Ergebnis `failed`, Exitcode 7, Ausgabe „Signatur: <Klasse> — <Grund>". Jeder Fehler in der Prüfung selbst zählt als ungültig. Jeder Moduswechsel steht im Protokoll, eine Herabstufung mit „HERABGESETZT". **Wirksam ist der strengere von Richtlinie und `min_mode` der angenommenen Vertrauensliste** (Review M3); hebt die Liste an, endet die Ausgabe mit „(Modus „enforce“ erzwungen durch die Vertrauensliste)", das Protokoll nennt „erzwungen durch die Vertrauensliste", `--status` beide Werte. Ohne gültige Liste gilt die Richtlinie. | `Core/SignaturePolicy.cs` (`EffectiveMode`), `CommandRunner.CheckSignature` |
| Grundschutz | Block `security` im Vollinventar (Felder unten). Nativ (Registry, NetLocalGroupGetMembers, CIM), gemessen 0,2–0,4 s. | `Collectors/SecurityCollector.cs`, `Core/SecurityParse.cs` |
| Köderdateien | Richtlinie `canary`, Vorgabe aus: Dateien anlegen, überwachen, melden, auf Wunsch isolieren. | `Tools/CanaryTools.cs`, `Core/CanaryLogic.cs` |

### Signierte Befehle — Agentseite

**Signaturpflichtig** (fest im Agenten, nicht vom Server): `RUN_POWERSHELL`, `RUN_CMD`, `RUN_SCRIPT`
(Skriptsignatur), `TERMINAL_OPEN` (nur die Sitzungsöffnung), alle Dateibefehle mit `filesAccess full`
(`FILE_PUSH`, `FILE_MKDIR`, `FILE_RENAME`, `FILE_COPY`, `FILE_MOVE`, `FILE_DELETE`), Registry-Schreiben
(`REG_SET_VALUE`, `REG_DELETE_VALUE`, `REG_CREATE_KEY`, `REG_DELETE_KEY`), **`REMOTE_INSTALL`** (lädt eine
EXE und startet sie als SYSTEM — im Format nicht genannt, ohne Signatur aber der Weg an enforce vorbei), seit
2.9 **`PROCESS_START`**, **`TASK_CREATE`** (Programm starten, Aufgabe mit Befehl hinterlegen) sowie **`TASK_RUN`**,
**`TASK_ENABLE`**, **`TASK_DELETE`** (bestehende Aufgaben; Review Paket B Nr. 3) und
auf Servern `REBOOT`, **`SHUTDOWN`** und **`REBOOT_PROMPT`** (startet ohne angemeldeten Benutzer sofort neu)
— nach der eigenen Einordnung des Agenten (`ProductOptions\ProductType` ServerNT/LanmanNT; unlesbar gilt als
Server). Nicht: `WINGET_INSTALL` (nur aus dem Katalog), `LAPS_ROTATE`/`BITLOCKER_BACKUP` (kein Code; die
Werte liegen ohnehin beim Server), `UNINSTALL_AGENT`. Dieselbe Liste muss doku in `command-state.js`
(`signed`) führen — sonst scheitern solche Befehle in enforce.

**Bewusst nicht gebunden** (Format v1, Stufe 1): eine Skriptsignatur bindet Name, ID, Version und Text —
nicht Argumente, Geheimnisse, Gerät oder Zeit. Ein übernommener Server kann ein signiertes Bibliotheksskript
also mit eigenen Argumenten auf beliebige Geräte lenken (keinen fremden Code). Skripte, die Befehle, Pfade
oder Adressen als Parameter nehmen, deshalb nur mit Bedacht signieren. `agent_id`/`customer_id` kommen
vom Server; die eigentliche Gerätebindung ist `machine_guid`.

**Was der Agent vom Server erwartet** (Abstimmung mit H2):

- am zugestellten Befehl `signature` (Signaturobjekt §3 als Objekt; eine JSON-Zeichenkette wird ausgepackt);
- für `RUN_SCRIPT` die Skriptsignatur als `script_signature` am Befehl (alternativ `script.signature`) und im
  `script`-Objekt zusätzlich `scriptId` und `version` (heute nur `params.versionId`) — sonst `mismatch`;
- in der Heartbeat-Antwort `agentId` und `customerId` (Zahlen). Der Agent merkt sie sich in
  `identity.json`; `agentId` kommt außerdem aus der Registrierung. Fehlen sie: `mismatch` („agent_id
  dieses Agenten unbekannt");
- `command_id` in der Nutzlast als Zeichenkette (doku-Befehle haben UUIDs); eine Zahl wird ebenfalls verglichen;
- `params_sha256` über das gelieferte `params` (fehlt es: `{}`), `secrets_sha256` über das gelieferte
  `secrets` (fehlt es: `null`), `script_sha256` über `script.body` (fehlt es: `null`).

**Strenger als Format §4** (bitte serverseitig gleich prüfen): Origin muss genau `https://<Host der
ServerUrl>` sein — das Format ließe jede Unterdomain der rp_id zu, dort liegen aber auch Kundenwebseiten und
die anderen Apps; Nutzlast exakt kanonisch und genau mit den Feldern aus v1; `crossOrigin: true` ungültig;
`not_before ≤ expires_at` und höchstens 7 Tage; Versatz der Serveruhr für Signaturen höchstens ± 24 h (eine
Geräteuhr, die weiter daneben liegt, lässt signierte Befehle scheitern, bis sie stimmt); schon ausgeführte
signierte IDs gelten bis Ablauf + 5 min + 48 h (eigene Uhr) als Wiederholung; doppelte JSON-Schlüssel und
einzelne Surrogate werden abgelehnt. **CMD-Skripte** (Review Welle H): eine reine Skriptsignatur bindet keine
Argumente und Geheimnisse, cmd.exe setzt `%EMHA_NAME%` aber als Text in die Zeile — ein Wert mit `& | < > ^ " ( ) % !`
oder einem Steuerzeichen macht die Prüfung zu `mismatch` (`SignaturePolicy.ArgumentRule`; doku lehnt in `enforce`
schon beim Anlegen ab). Mit Befehlssignatur (bindet `params_sha256`/`secrets_sha256`) und für PowerShell gilt das nicht.

**Kanonisches JSON** wie `JSON.stringify`, Schlüssel nach UTF-16-Codeeinheiten sortiert (JS `sort()`): `B`
vor `a`, Emoji vor U+FFFF, Zahlen wie `Number#toString` (`1.0` → `1`, `1e21` → `1e+21`), nur `"`, `\` und
Steuerzeichen maskiert. Testvektoren aus einer unabhängigen JS-Umsetzung: `Emha.Collector.Tests/vectors/`
(`canonical.json`, `trustlist.json` mit Test-Releaseschlüssel und 7 Fällen, 3 davon mit `min_mode`, `commands.json`
mit 37 Fällen und erwarteter Klasse), erzeugt von `make-vectors.mjs`. Der Server prüft dieselben Dateien.

**Signierter Mindestmodus** (Review Welle H, M3): `signedCommands` kommt unsigniert mit der Richtlinie — ein
übernommener Server oder eine gestohlene doku-Sitzung mit dem Recht, Richtlinien zu ändern, könnte auf `off`
zurückschalten. Deshalb trägt die offline signierte Vertrauensliste `min_mode`; der Agent nimmt den strengeren Wert
(`SignaturePolicy.EffectiveMode`). Senken geht nur mit einer neu signierten Liste. Grenze: ein Agent ohne angenommene
Liste (neu installiert, Zwischenspeicher verloren) folgt der Richtlinie, und ein übernommener Server kann ihm eine
ältere gültige Liste ohne `min_mode` geben — erst eine angenommene Liste mit `min_mode` schützt.

### Grundschutz-Felder

Block `security` im Inventar-Upload (`POST /api/agent/v1/inventory`, auch in der Exportdatei). Jedes Feld
ist `null`, wenn seine Quelle nicht lesbar war; was fehlte, steht in `collector.modules` (Modul
„Grundschutz", `detail`). `--skip security` lässt den Block weg.

| Feld | Typ | Quelle | `null` heißt |
|---|---|---|---|
| `local_admins` | `[string]` | Mitglieder von S-1-5-32-544 (NetLocalGroupGetMembers, Ebene 2): lokale Konten ohne Rechnernamen (`Administrator`), Domänen-/Azure-AD-Konten und -Gruppen als `DOMÄNE\Name` (Gruppen nicht aufgelöst), nicht auflösbare Konten als SID. Sortiert, ohne Doppelte. | Gruppe nicht lesbar |
| `rdp_enabled` | `bool` | `fDenyTSConnections` (Richtlinie `HKLM\SOFTWARE\Policies\Microsoft\Windows NT\Terminal Services` vor `…\Control\Terminal Server`), 1 = aus | nirgends gesetzt |
| `rdp_nla` | `bool` | `UserAuthentication` (Richtlinie vor `…\WinStations\RDP-Tcp`), 1 = NLA verlangt | nirgends gesetzt |
| `smb1_enabled` | `bool` | `MSFT_SmbServerConfiguration.GetConfiguration().EnableSMB1Protocol` (= `Get-SmbServerConfiguration`), Rückfall Registry `LanmanServer\Parameters\SMB1` | nicht ermittelbar |
| `defender_tamper_protection` | `bool\|null` | `MSFT_MpComputerStatus.IsTamperProtected` (= `Get-MpComputerStatus`) | kein Defender / Wert unbekannt |
| `firewall_profiles` | `{domain, private, public}` je `bool\|null` | `MSFT_NetFirewallProfile.Enabled` im PolicyStore **ActiveStore** (lokal + GPO + MDM, wie das Isolier-Skript) | Objekt `null`: nicht lesbar; ein Profil `null`: NotConfigured |
| `screen_lock_minutes` | `int\|null` | Minuten, aufgerundet: `InactivityTimeoutSecs` (Maschine) und je angemeldetem Benutzer die Bildschirmschoner-**Richtlinie** (aktiv + kennwortgeschützt + Zeit); es greift das Kürzere, über Benutzer zählt der schlechteste | keine Vorgabe (oder ein angemeldeter Benutzer ohne Sperre) |
| `collected_at` | ISO 8601 UTC | Zeitpunkt der Erhebung | — |

### Köderdateien

Richtlinienblock (Heartbeat → `policy.canary`), ablehnend gelesen — Ungültiges fällt auf aus bzw. melden zurück:

```json
{ "enabled": false, "action": "alert", "count": 3, "paths": ["D:\\Daten"],
  "isolateDelaySeconds": 0, "allowHosts": [], "deadmanHours": 24 }
```

`action` `alert` oder `isolate`; `count` 1–6; `paths` höchstens 10 lokale Pfade (`%VARIABLE%` erlaubt,
keine Freigaben, keine Platzhalter, kein `..`). Ergänzt gegenüber der Spec: `isolateDelaySeconds` (0–900,
Bedenkzeit vor der Isolierung — eine Richtlinie ohne `isolate` bricht in der Zeit ab), `allowHosts`
(zusätzlich erreichbar, z. B. MeshCentral oder Proxy, wie `INCIDENT_ALLOW_HOSTS`), `deadmanHours` (0–168,
Totmannschalter des Isolier-Skripts).

- **Orte:** `%PUBLIC%\Documents`, die Dokumente jedes angemeldeten Benutzers (über das Benutzer-Token, also
  auch umgeleitet) und `paths`. Übersprungen: Netzwerkpfade, OneDrive-Ordner (Synchronisation würde
  fehlalarmieren), Umleitungen, Systemordner; höchstens 20 Ordner.
- **Dateien:** `count` aus `!Archiv_Rechnungen_2023.xlsx`, `Zugangsdaten_alt.docx`, `Backup_Kundenliste.csv`,
  `!Buchhaltung_Export_2024.xlsx`, `Vertraege_Uebersicht.docx`, `Notizen_Server_alt.txt` — zufälliger,
  gültiger Inhalt (Office öffnet sie), Zeitstempel ein bis zweieinhalb Jahre alt, nie über eine vorhandene
  Datei. Pfad und SHA-256 in `canary.json` im Datenordner.
- **Überwachung:** FileSystemWatcher (Name, Inhalt, Größe — Attribute und Zugriffszeit nie) und alle 60 s ein
  Hashvergleich. Eigene Schreibvorgänge 10 s ausgenommen. Eine nur kurz gesperrte Datei (Virenscanner) löst
  im Takt nicht aus; nach einem Ereignis gilt eine 3 s lang gesperrte Datei als verändert. Ein fehlender
  Ordner (Laufwerk abgezogen) löst nicht aus; verschwindet der ganze Ordner (Profil beim Abmelden gelöscht,
  Ordner verschoben), werden seine Köder ohne Alarm ausgetragen. Ausgelöste Köder werden nach einer Stunde
  neu gelegt; veränderte bleiben als Beweis liegen.
- **Meldung:** sofort `POST /api/agent/v1/help` mit `user` „Köderdatei (Ransomware-Verdacht)", `text`
  (höchstens 500 Zeichen mit allem Wesentlichen — ein Server ohne Köder-Unterstützung legt daraus einen
  Hilfe-Alarm an) und zusätzlich `kind: "canary"` mit `canary: {event modified|renamed|deleted, path,
  newPath?, at, process?, pid?, loggedOnUser, hits, action, isolation
  none|waiting|pending|isolated|failed|skipped|aborted, isolateInSeconds?, detail?}` für H4. Höchstens eine Meldung je Minute, weitere Treffer werden gezählt und
  nachgereicht (`hits`); `hits: 0` ist eine Zustandsmeldung zur Isolierung. Nicht zugestellt → jede Minute
  neu, höchstens eine Stunde lang. Den Prozess nennt der Restart-Manager (best effort, nur solange die Datei
  offen ist).
- **Isolierung** (`action: isolate`): erst bei eindeutigem Bild — **mindestens zwei verschiedene Köder
  binnen 10 min geändert oder umbenannt** (gibt es nur einen Köder, genügt er); Löschen und Wegverschieben
  melden nur (Ordnerumzug, OneDrive-Umleitung, ein Benutzer löscht eine fremde Datei). Eine Verschlüsselung
  trifft die drei Köder eines Ordners in Sekunden; ein Fehlalarm nimmt so kein Gerät vom Netz
  (Entscheidung 2026-10-02 Nr. 4). Bis dahin meldet der Agent `isolation: waiting`. Dann **nur nach
  angekommener Meldung**, nach `isolateDelaySeconds`, mit `Resources/isolate-device.ps1` — byte-gleiche Kopie des Bibliotheksskripts (Test `IsolationScriptTests`;
  ändert sich die Bibliotheksfassung, Kopie nachziehen und neuen Agenten bauen). Erreichbar bleiben der
  eigene Server (`ServerUrl`) und `allowHosts`; DNS ist wie im Vorfall-Modus gesperrt, die Servernamen stehen
  in der hosts-Datei. Danach eine zweite Meldung „isoliert durch Köder" mit der Ergebniszeile. Ist das Gerät
  schon isoliert (`state.json` des Skripts), wird nicht erneut isoliert. **Aufheben nur vom Server**
  (Vorfall → „Isolierung aufheben" bzw. Skript `unisolate-device`); der Totmannschalter des Skripts gilt.
- **Aus:** Richtlinie ohne `enabled: true` → Wächter weg, unveränderte Köder gelöscht, veränderte bleiben.
  `--uninstall` räumt die Köder ebenfalls weg. `--status` zeigt Zustand und Anzahl.

### Pflicht-Test auf dem Test-PC vor dem Rollout (2.8)

1. **Upgrade 2.7.4 → 2.8.0** per MSI: Dienst läuft, `--status` zeigt „Signaturen off, Vertrauensliste …" und
   „Köderdateien aus"; Befehle laufen wie bisher.
2. **Grundschutz:** „Inventar jetzt" → in doku Block `security` mit allen Feldern, Modul „Grundschutz" ohne
   Hinweise. Gegenproben: RDP an/aus, Firewall-Profil Öffentlich aus, `Set-SmbServerConfiguration
   -EnableSMB1Protocol`, Bildschirmschoner-GPO, Gerät mit Fremd-Virenschutz (Manipulationsschutz `null`).
3. **Vertrauensliste:** zwei Schlüssel registrieren, Liste signieren und hochladen → Protokoll
   „Vertrauensliste übernommen: 2 aktive …", `trustlist.signed.json` im Datenordner. Eine ältere Liste erneut
   hochladen → „abgelehnt … älter", die neue gilt weiter. **Mindestmodus** (Review M3): Liste mit Mindestmodus
   „erzwingen“ exportieren, signieren, hochladen, Richtlinie auf „aus“ → `--status` zeigt „enforce, erzwungen durch die
   Vertrauensliste (Richtlinie: off)“, ein unsignierter RUN_CMD endet mit Exitcode 7 und „… (Modus „enforce“ erzwungen
   durch die Vertrauensliste)“. Danach eine neue Liste ohne Mindestmodus hochladen → wieder „off“.
4. **warn:** signierter und unsignierter PowerShell-Befehl laufen beide; Ergebnis `signature: ok` bzw. `missing`.
5. **enforce:** unsignierter RUN_CMD → `failed`, „Signatur: missing — …", Exitcode 7, nichts ausgeführt;
   signierter läuft; Skript mit signierter Version läuft, nach Änderung ohne neue Signatur nicht; REBOOT,
   SHUTDOWN und Neustart-Rückfrage auf einem Server nur signiert, auf einem PC auch unsigniert; „Fernsteuerung
   einrichten" nur signiert; Geräteuhr 10 min verstellen → signierter Befehl läuft (Serverzeit); Schlüssel
   widerrufen und Liste neu hochladen → `unknown_key`; Moduswechsel steht im Protokoll.
6. **Köder melden:** `canary {enabled, action alert}` → in `%PUBLIC%\Documents` und den Dokumenten des
   Benutzers je 3 Dateien; eine öffnen und ohne Speichern schließen → kein Alarm; Attribut „versteckt" setzen
   → kein Alarm; in Word speichern → Alarm in doku binnen Sekunden mit Pfad, Prozess (WINWORD.EXE) und
   Benutzer; innerhalb derselben Minute eine zweite löschen → Nachmeldung „Treffer: 1".
7. **Köder isolieren** (nur auf dem Test-PC): `action isolate`; eine Köderdatei speichern → nur Alarm
   („Isolierung, sobald ein zweiter Köder geändert wird"); eine löschen → nur Alarm; eine zweite speichern →
   „isoliert durch Köder", nur der Server erreichbar, der Agent meldet weiter; „Isolierung aufheben" bzw.
   `unisolate-device` hebt auf. Mit `isolateDelaySeconds: 120` und Umstellen auf `alert` in der Zeit →
   „Isolierung abgebrochen". Benutzer abmelden/Profil löschen → kein Alarm.
8. **Köder aus:** `enabled: false` → unveränderte Köder verschwinden, die in Schritt 6 geänderte bleibt;
   `--uninstall` entfernt die übrigen.

## Agent 2.9.0 — Inventar-Tiefe (gebaut, Rollout nach Code-Signing)

Grundlage: Spec `agent-29` Paket A (Paket B „Werkzeuge“: eigener Abschnitt unten). Dazu aus dem Review Welle H: **N2** —
`TrustList.TryTime` nimmt nur noch die ISO-8601-Form des Servers (`webauthn-verify.js` `ISO_RE`; ungültige
Kalendertage, 24:00 und fremde Ziffern lehnt der Agent zusätzlich ab), **N3** — ungültiges UTF-8 in
`clientDataJSON` ist „invalid“ mit Grund statt einer Ausnahme. Format v2 (N1) nicht.

Neu ist nur Lesen: im Vollinventar (`POST /api/agent/v1/inventory`, täglich, „Inventar jetzt“, Exportdatei)
der Block `hardware`, Formatversion 4 (`scriptVersion`). Kein Netzwerkzugriff, nichts wird am Gerät verändert.
Jeder Teil läuft als eigener Task, einzeln fehlertolerant, je WMI-Abfrage 6 s, alle zusammen höchstens 10 s
(gemessen auf dem Test-PC: rund 2 s für den ganzen Lauf). Ein Teil, der fehlt, ist `null`, der Grund steht in
`hardware.notes` (Teil → Grund) und als Hinweis im Modul „Hardware“ (`collector.modules`). `--skip hardware`
lässt den Block weg. Modell und reine Auswertung: `Core/HardwareParse.cs`, Windows-Seite:
`Collectors/HardwareCollector.cs`.

| Teil | Felder | Quelle | ohne Administratorrechte |
|---|---|---|---|
| `cpu` | name, cores, logicalProcessors, maxClockMHz, sockets | `Win32_Processor` | vollständig |
| `memory` | totalGb, slotsTotal, slots[bankLabel, capacityGb, speedMHz, manufacturer (JEDEC übersetzt), partNumber] | `Win32_PhysicalMemory`, `Win32_PhysicalMemoryArray` | vollständig |
| `disks` | model, serial, sizeGb, mediaType SSD/HDD/NVMe/SCM, busType, firmware | `MSFT_PhysicalDisk` (= Get-PhysicalDisk), Rückfall `Win32_DiskDrive` | vollständig |
| `nics` | name, description, mac, ipv4[], ipv6[] (ohne link-lokal), dhcp, speedMbps, up, driverVersion — nur physische Adapter | `MSFT_NetAdapter` (= Get-NetAdapter) + `NetworkInterface` | vollständig |
| `bios` | vendor, version, releaseDate, smbiosVersion, firmwareType UEFI/BIOS | `Win32_BIOS`, `GetFirmwareType` | vollständig |
| `tpm` | present, version, ready, manufacturer | `Win32_Tpm` | nur vorhanden + Version (Geräte-Manager), `ready` null |
| `secureBoot` | true, false oder null (BIOS-Start, nicht lesbar) | Registry `SecureBoot\State\UEFISecureBootEnabled` | vollständig |
| `battery` | present, designCapacity, fullChargeCapacity (mWh), cycleCount, healthPercent | `Win32_Battery`, `root\wmi` | je nach Treiber |
| `monitors` | manufacturer, model, serial, yearOfManufacture, sizeInches | `WmiMonitorID` + `WmiMonitorBasicDisplayParams`, Rückfall EDID aus der Registry | vollständig |
| `usb` | name, vendorId, productId, class hub/storage/hid/printer/audio/other — je VID/PID einmal | `Win32_PnPEntity` (Treiberdienst) | vollständig |
| `entra` | joined azureAd/hybrid/workplace/none, tenantId, tenantName, deviceId | `dsregcmd /status` (8 s) | vollständig |
| `os` | edition, displayVersion, build, installDate, lastBootTime, locale, timeZone, netVersions[], powershellVersion, powershellCoreVersion, officeVersion, officeProduct, browsers[], javaVersions[], windowsFeatures[], storeApps[] | WMI, Registry, Dateiversion (Chrome/Edge/Firefox maschinenweit), `dotnet\shared`, `Win32_OptionalFeature`, `Get-AppxPackage` (9 s) | Store-Apps nur des aufrufenden Kontos |
| `lastLogon` | user, at | Sicherheitsprotokoll, Ereignis 4624 Typ 2/10/11 (ohne DWM/UMFD/Computerkonten) | fehlt (Hinweis) |

Der Dienst läuft als SYSTEM und liefert damit alles. Store-Apps ohne Frameworks, Ressourcenpakete und
Systembestandteile, je Name die höchste Version. Browser nur maschinenweit installiert (eine Chrome-Installation
im Benutzerprofil sieht der Dienst bewusst nicht). Listen begrenzt (Riegel 64, Platten 32, Adapter 32, Monitore
16, USB 100, Funktionen und Store-Apps je 300).

**Serverseite (doku, Migration 080):** `lib/hardware-inventory.js` prüft und begrenzt den Block vor dem Speichern
(kein Objekt oder > 256 KB → Block verworfen, das Inventar bleibt), `rmm_device_hardware` hält je Agent den letzten
Stand, ein Inventar ohne Block (Agent < 2.9) lässt ihn stehen. Anzeige: Geräteseite › Details › Hardware und BIOS,
Laufwerke, Netzwerkadapter und der neue Unterpunkt „Betriebssystem und Software“ (`rmm.view`); ein älterer Agent
zeigt „nicht gemeldet (ab Agent 2.9)“. Dazu Gruppenfelder `hw.tpm`, `hw.secureBoot`, `hw.entra`, `hw.batteryHealth`,
`hw.cpuName`, `sw.officeVersion`, Checks `tpm_missing`, `secureboot_off`, `battery_health_below`, `bitlocker_off`,
Grundschutz-Regeln „TPM 2.0 vorhanden und bereit“ und „Secure Boot an“, Zeitleiste `hardware.changed` für
Speicherriegel, Platten und Monitore, Compliance-Bericht mit TPM, Secure Boot und Entra ID. Ein älterer Server
ignoriert den Block (Agent-API 1.6 ist rein additiv).

**Tests:** 105 neue xUnit-Tests (`HardwareParseTests`, `IsoTimeAndClientDataTests`) — CIM-Zeitstempel, JEDEC,
Medientyp, EDID, USB-Gruppierung, dsregcmd, .NET-Release, Java, Store-Apps, 4624-Filter, JSON-Vertrag.
**Rauchtest** ohne Installation (Windows 11 Pro 25H2, Desktop): `EmhaCollector.exe --out <Ordner> --skip
ad,dhcp,dns,hyperv,printers` — als Administrator alle Teile außer `lastLogon` (Sicherheitsprotokoll übergelaufen),
mit eingeschränktem Konto zusätzlich ohne TPM-Bereitschaft und mit Store-Apps nur des Kontos, jeweils mit Grund.

### Pflicht-Test auf dem Test-PC vor dem Rollout (2.9)

1. **Upgrade 2.8.0 → 2.9.0** per MSI: Dienst läuft, „Inventar jetzt“ → doku zeigt unter Details alle vier Stellen
   gefüllt, Modul „Hardware“ ohne Hinweise (als SYSTEM auch `lastLogon` und TPM-Bereitschaft).
2. **Laufzeit:** Protokoll des Inventarlaufs — „Hardware“ unter 10 s; mit angehaltenem WMI-Dienst bleibt der Lauf
   trotzdem fertig, die Teile tragen „keine Antwort in 10 s“.
3. **Gegenproben:** Secure Boot im BIOS aus → „aus“ und Grundschutz-Abweichung; Notebook mit Akku → Gesundheit
   und Ladezyklen; Dockingstation mit Monitor → Monitor erscheint, an einem Notebook kein Zeitleisten-Ereignis;
   Entra-ID-Gerät → „Entra ID (Cloud)“ mit Mandant; RAM-Riegel tauschen → `hardware.changed` „Speicherriegel …“.
4. **Server ohne GUI / Server 2016:** Inventar kommt an, fehlende Klassen (z. B. `MSFT_NetAdapter`, Store-Apps)
   stehen als Grund im Block, nichts scheitert.

## Agent 2.9.0 — Paket B Werkzeuge (gebaut, Rollout nach Code-Signing)

Grundlage: Spec `agent-29` Paket B, Punkte des RMM-Abgleichs Nr. 37, 28, 30, 33. Dieselbe Version 2.9.0 wie die
Inventar-Tiefe; neue Typen im Katalog mit `minAgent: "2.9.0"`, ältere Agenten bekommen sie nie.

| Typ | Was | Recht / Richtlinie | signiert |
|---|---|---|---|
| `RUN_SCRIPT`, `RUN_POWERSHELL`, `RUN_CMD` + `runAs: "user"` | in der aktiven Benutzersitzung statt als SYSTEM, Ausgabe über eine anonyme Pipe | wie bisher | wie bisher |
| `PROCESS_START` {path, args, asUser} | Programm starten — als SYSTEM ohne Fenster oder sichtbar beim Benutzer; wartet nicht | `rmm.script.run` / `scriptsEnabled` | ja |
| `REG_SEARCH` {hive, path, pattern, in, max, timeoutSeconds} | Text in Schlüsseln, Wertnamen, Daten (Groß/klein egal, kein Muster); 200 000 Schlüssel, Zeitlimit | `rmm.registry.read` / `registryAccess` | nein |
| `REG_EXPORT` {transferId, hive, path} | `reg.exe export` → Übertragungskanal von FILE_PULL, höchstens 4 MB | `rmm.registry.read` / `registryAccess` | nein |
| `TASK_LIST` {includeMicrosoft} | `Get-ScheduledTask` + `Get-ScheduledTaskInfo` als JSON (sprachunabhängig) | `rmm.service.read` / `toolsEnabled` | nein |
| `TASK_RUN`, `TASK_ENABLE`, `TASK_DELETE` {path} | `schtasks /Run`, `/Change /ENABLE|/DISABLE`, `/Delete` | `rmm.service.control` / `toolsEnabled` | ja |
| `TASK_CREATE` {name, folder, trigger, time, date, day, command, args, runAs, highest} | Aufgaben-XML (`Core/TaskXml.cs`) → `schtasks /Create /XML`, nur unter `\EMHA\Aufgaben\`, ohne `/F` | `rmm.script.run` / `scriptsEnabled` | ja |

**Sicherheit (Agentseite, `Core/ToolRules.cs`, `Tools/UserRun.cs`):**
- `runAs`: fehlt → SYSTEM wie bisher; ein unbekannter Wert ist ein Fehler, nie stillschweigend SYSTEM. doku lehnt
  `runAs: "user"` an Agenten < 2.9 ab (`command-state.js paramsMinAgent`) — ein 2.8-Agent liefe sonst als SYSTEM.
- Ohne aktive Sitzung: `failed` „Kein angemeldeter Benutzer“, nie ersatzweise SYSTEM. Mehrere Sitzungen
  (Terminalserver): die Konsolensitzung, sonst die einzige aktive; mehrere aktive ohne Konsole → `failed` „Mehrere
  Benutzer angemeldet“ (`ToolRules.PickSession`). Das Ergebnis nennt Benutzer und Sitzung. Schlägt
  `CreateEnvironmentBlock` fehl, startet nichts (sonst erbte der Prozess die SYSTEM-Umgebung).
- Geheime Skriptparameter nie in einen Benutzerprozess (der Benutzer kann dessen Umgebung lesen): doku lehnt beim
  Anlegen ab, der Agent noch einmal.
- Benutzerprozess erbt nur die Pipe-Enden (`PROC_THREAD_ATTRIBUTE_HANDLE_LIST`), startet angehalten, kommt ins
  Job-Objekt des Befehls (Abbruch erreicht ihn). Die Pipe-Enden sind nur unter einer Sperre direkt um
  `CreateProcessAsUser` vererbbar. Skriptdatei im geschützten Datenordner (`…\Collector\userrun\<id>`, nicht mehr
  `Windows\Temp`, wo ein Benutzer den Ordner vorab anlegen könnte), ACL nur SYSTEM/Administratoren/dieser Benutzer
  (lesen); Besitzer und „kein Reparse-Point“ werden nach dem Anlegen geprüft, danach gelöscht. Der Benutzer kann
  Ausgabe und Exitcode seines Laufs fälschen und das Skript lesen — keine Kennwörter fest ins Skript schreiben.
- `runAs` ist nicht Teil der Skriptsignatur (Stufe 1): ein signiertes Skript darf als SYSTEM oder als Benutzer laufen
  (Review Nr. 7, bewusst so — SYSTEM erlaubt die Skriptsignatur ohnehin). RUN_POWERSHELL/RUN_CMD binden `runAs` über
  die Befehlssignatur.
- `PROCESS_START`/`TASK_CREATE`: nur `.exe` mit Laufwerkspfad unter `%ProgramFiles%`, `%ProgramFiles(x86)%`,
  `%SystemRoot%` (Textprüfung ohne `..`, Kurznamen, Datenströme, UNC) **und** an der Datei und den Ordnern darüber
  darf außer SYSTEM, Administratoren und TrustedInstaller niemand etwas ändern (Positivliste inkl. Rechte ändern, Besitz
  übernehmen, löschen, GENERIC_WRITE; der Besitzer muss einer der drei sein — `ToolRules.UntrustedWriter`). Kein
  Bestandteil des Pfads darf ein Reparse-Point sein, `GetFinalPathNameByHandle` muss den geprüften Pfad liefern, und
  bei PROCESS_START bleibt die Datei bis zum Start ohne Schreib-/Löschfreigabe offen (TOCTOU). Lokal geprüft: 40
  Programme unter Programme und System32 ok, eine Kopie im Benutzerprofil und `Windows\Temp` abgelehnt. Die
  Pfadprüfung ist keine Sicherheitsgrenze (`cmd.exe`, `powershell.exe`, `rundll32.exe` mit Argumenten = beliebiger
  Code) — die Grenze sind Signatur, `rmm.script.run` und `scriptsEnabled`. Die ACL wird nur beim Anlegen einer
  Aufgabe geprüft. Die „Bibliotheksskript-Ablage“ der Spec gibt es nicht — nicht gebaut.
- Aufgabenpfade ohne leere, `.`/`..`-Bestandteile und ohne Punkt/Leerzeichen am Rand (`ToolRules.TaskPathError`,
  ebenso doku `taskChangeError`). Geschützt: ganz `\EMHA\` außer `\EMHA\Aufgaben\` sowie `\EmhaAgent…` (weder
  ausführen noch schalten noch löschen); Windows-Aufgaben (`\Microsoft\…`) schalten ja, löschen nie; Schutz-Aufgaben
  unter `\Microsoft\Windows\` (Windows Defender, WindowsUpdate, UpdateOrchestrator, WaaSMedic, Backup, FileHistory,
  SystemRestore, ExploitGuard) nur ausführen und einschalten. Die Deinstallation löscht alle Aufgaben und Ordner
  unter `\EMHA\Aufgaben` (`ToolRules.RemoveCreatedTasksScript`, vor dem Ordner `\EMHA`).
- Registry-Sperrliste für Suchen und Exportieren (`ToolRules.RegistryAccess`, doku `registryAccess`): `HKLM\SAM`,
  `HKLM\SECURITY`, `SYSTEM\<ControlSet>\Control\Lsa\{JD,Skew1,GBG,Data}`, `HKLM\SOFTWARE\EMHA`, unter HKU alles außer
  `.DEFAULT` und den Dienstkonten. Der Export lehnt auch Schlüssel ab, die einen gesperrten enthalten (`HKLM\SYSTEM`,
  `HKLM\SOFTWARE`); die Suche überspringt gesperrte Teilbäume. REG_LIST sperrt SAM/SECURITY/LSA/Agent ebenfalls, HKU
  bleibt dort lesbar. Suche: Warteschlange höchstens 50 000; der Export bricht `reg.exe` ab, sobald die Datei 4 MB
  übersteigt.

**Tests:** `ToolRulesTests`, `TaskXmlTests` (103 xUnit-Fälle, 50 davon aus der Review-Nacharbeit: runAs, Pfadregeln, Befehlszeilen-Quoting,
Aufgabenpfade, XML je Auslöser, Liste aus echter `Get-ScheduledTask`-Ausgabe). doku: `agent29-paket-b.test.js`.

### Pflicht-Test auf dem Test-PC vor dem Rollout (2.9, Paket B)

1. **Als Benutzer:** „Befehl“ mit „Angemeldeter Benutzer“ → `whoami` liefert den Benutzer, `[als <Name>, Sitzung n]`
   steht vorn; ohne Anmeldung `failed` „Kein angemeldeter Benutzer“; Skript mit geheimem Parameter → abgelehnt.
   Abbrechen während `Start-Sleep 300` beendet den Prozess. Prozessliste: kein fremdes Handle im Benutzerprozess
   (Process Explorer › Handles).
2. **Programm starten:** `C:\Windows\System32\notepad.exe` als Benutzer → sichtbar auf dem Desktop; als SYSTEM → nur
   in der Prozessliste; `C:\Windows\Temp\x.exe` und ein Programm in einem Ordner mit „Benutzer: Ändern“ → abgelehnt.
   In `enforce` ohne Signatur → nicht ausgeführt.
3. **Registry:** Suche „Mozilla“ in HKLM\SOFTWARE (Zeitlimit greift bei HKLM gesamt), Export eines Schlüssels →
   .reg lässt sich auf einem anderen PC importieren; Export > 4 MB → klare Ablehnung.
4. **Aufgaben:** Liste deutsch/englisch identisch; anlegen täglich 03:00 als SYSTEM → in der Aufgabenplanung unter
   `\EMHA\Aufgaben\`, „Ausführen“ startet sie, Aus/Ein, Löschen; `\EMHA\Collector Inventar` hat keine Knöpfe.
5. **Lokale Benutzer** (Abschnitt unten): siehe „Pflicht-Test (2.9, lokale Benutzer)“.

## Agent 2.9.0 — Lokale Benutzer (gebaut, Rollout nach Code-Signing)

RMM-Abgleich Nr. 32. Befehle **`LOCALUSER_LIST`** (Werkzeug-Richtlinie, keine Signatur), **`LOCALUSER_CREATE`**,
**`LOCALUSER_PASSWORD`**, **`LOCALUSER_ENABLE`**, **`LOCALUSER_GROUP`** (Skript-Richtlinie, signaturpflichtig
unabhängig von der Richtlinie: der Agent prüft sie immer wie „erzwingen“ (`SignaturePolicy.ModeFor`), doku stellt sie
bei „Signierte Befehle: aus“ nicht aus und behandelt „warnen“ wie „erzwingen“). **Nie auf Domänencontrollern**
(ProductType `LanmanNT`, auch LIST; doku lehnt ab, sobald es die Rolle kennt). Nur über `POST /api/agents/:id/localusers` (doku `rmm/localusers-routes.js`), Recht
`rmm.localusers.manage` (Vorgabe nur Admins), Kundenkreis „nur Unbeschränkte“. Kein Löschen.

- **Kennwort:** nie in `params`, sondern als Geheimnis (`secret_params`, AES-GCM) mit Zufallssalz; die Signatur
  bindet es über `secrets_sha256`. doku stellt es genau einmal zu und leert `secret_params` beim Abruf
  (`DISCARD_SECRETS_SQL`), beim Ablauf und beim Abbrechen. Fehlt es beim Agenten → `failed` „Kennwort fehlt“.
  Der Agent übergibt es per `NetUserAdd`/`NetUserSetInfo(1003)` als Speicherblock (danach überschrieben), nie
  über eine Befehlszeile; kein Log und kein Ergebnis nennt es.
- **Regeln** (`Core/LocalUserRules.cs`, gleich mit doku `command-state.js`): Konten per SID; eingebaute Konten
  nach RID (500, 501, 502 krbtgt, 503, 504) und Dienst-Anmeldekonten (`Win32_Service.StartName` `.\x`,
  `RECHNER\x`, `DOMÄNE\x`, `x@domäne`) sind geschützt; das letzte aktive lokale Konto in `S-1-5-32-544` lässt sich weder sperren noch aus der Gruppe
  nehmen (Domänenkonten zählen nicht). Jede Änderung prüft auf einem frisch gelesenen Zustand.
- **Lesen:** `Get-LocalUser`/`Get-LocalGroup` (64-Bit-PowerShell, Modul LocalAccounts), Mitglieder per
  `NetLocalGroupGetMembers`. „Bei nächster Anmeldung ändern“ per ADSI `PasswordExpired = 1` — der Kontoname
  geht als Umgebungsvariable mit, nie als Skripttext, und nur mit in Windows zulässigen Zeichen (keine
  Anführungszeichen, auch keine typografischen).

**Tests:** `LocalUserRulesTests` (xUnit), doku `agent29-localusers.test.js`, settings `roles-localusers.test.js`.

### Pflicht-Test auf dem Test-PC vor dem Rollout (2.9, lokale Benutzer)

1. Liste deutsch und englisch: Administrator/Gast/DefaultAccount/WDAGUtilityAccount „geschützt“, Gruppen und
   letzte Anmeldung stimmen; ein Dienst unter `.\svc` → Konto geschützt.
2. Anlegen mit Gruppe „Administratoren“ und „bei Anmeldung ändern“ → Anmeldung verlangt neues Kennwort;
   zu kurzes Kennwort nach Richtlinie → klare Meldung, kein halbes Konto.
3. Kennwort setzen, sperren/entsperren, Gruppe hinzu/weg; letzter aktiver Admin sperren → abgelehnt.
4. Kennwort taucht nicht auf: Agent-Log, Ereignisanzeige (4688-Befehlszeilen), doku-Verlauf, `rmm_commands`
   (`secret_params` nach Zustellung leer).
5. In `enforce` ohne Signatur → keine Änderung; Richtlinie `off` → doku stellt Änderungen nicht aus, ein
   unsigniert eingeschleuster Befehl wird vom Agenten abgelehnt; alter Agent (2.8) → Werkzeug zeigt „Ab Agent 2.9“.
6. **Domänencontroller** (Test-DC): jede Aktion inkl. Liste → „Domänencontroller: hier gibt es keine lokalen
   Konten“, nichts geändert; doku mit bekannter Rolle → 409 vor dem Einreihen.
7. Konto mit `’` im Namen (auf dem Testgerät umbenannt) + „bei Anmeldung ändern“ → abgelehnt, kein PowerShell-Code.

## Agent 2.9.0 — Zertifikate, DNS, Traceroute (gebaut, Rollout nach Code-Signing)

RMM-Abgleich Nr. 15 und 17. Alles nur lesend, keine Signatur.

- **`CERT_LIST`** {store} (Recht `rmm.service.read`): Speicher `LocalMachine\My|Root|CA|WebHosting`
  (`Core/CertRules.cs` = doku `CERT_STORES`), geöffnet `ReadOnly | OpenExistingOnly`; gemeldet wird nur
  `HasPrivateKey`, der Schlüssel wird nie geöffnet oder exportiert. `CurrentUser\My` fehlt bewusst (als SYSTEM
  sähe der Agent seinen eigenen Speicher). Probe **`local_cert_expiry`** {store, days, subjectContains?}: je
  Betreff das neueste Zertifikat, davon das am frühesten ablaufende.
- **`NET_NSLOOKUP`** {name, type?, server?} und **`NET_TRACEROUTE`** {host, maxHops ≤ 30} (Recht
  `rmm.network.scan`): DNS als eigenes UDP-Paket (`Core/DnsWire.cs`, 3 s je Server, höchstens drei Server des
  Geräts), Traceroute als Ping mit steigender TTL (1,5 s je Sprung) — kein `nslookup.exe`/`tracert.exe`, keine
  Befehlszeile. Probe **`dns_resolve`** {name, recordType?, expect?}.
- Proben mit `minAgent` (checks.js) bekommt nur ein Agent, der sie kennt (`agent-extras.js watchExtras`).

**Tests:** `CertRulesTests`, `DnsWireTests` (xUnit); doku `agent29-certs-net.test.js`; Parität
`scripts/test/agent29-certs-net-parity.test.js`.

### Pflicht-Test auf dem Test-PC vor dem Rollout (2.9, Zertifikate/DNS)

1. Zertifikate: alle vier Speicher; „WebHosting“ auf einem PC ohne IIS → klare Meldung; Spalte „Schlüssel“
   stimmt (Zertifikat mit Schlüssel im Speicher „Eigene“); kein Ereignis „Zugriff auf privaten Schlüssel“.
2. Check „Zertifikat im Gerätespeicher“ mit 400 Tagen → schlägt an; erneuertes Zertifikat lässt den alten
   liegen → kein Alarm für den alten.
3. DNS: A/MX/TXT/SRV/PTR gegen den DC und gegen `1.1.1.1`; NXDOMAIN → „Name existiert nicht“; gesperrter
   UDP-53-Ausgang → „keine Antwort in 3 s“. Lange TXT-Antwort (> 512 Byte) → „gekürzt“ (kein TCP-Rückfall).
4. Traceroute zu `8.8.8.8` und zu einem internen Server; Firewall blockiert ICMP → Sprünge „keine Antwort“,
   nach 30 Sprüngen Ende (höchstens ~1 Minute).
5. Agent 2.8 im selben Kunden: bekommt die neuen Proben nicht (Agent-Log ohne „Unbekannte Probe“).

## Agent 2.9.0 — Eigene SNMP-OIDs (gebaut, Rollout nach Code-Signing)

RMM-Abgleich Nr. 16, Spec `emha-plans/2026-12-08-spec-agent-snmp.md`. Server bestimmt Ziele und OIDs
(Heartbeat `watch.snmp[].oids` = `[{oid, walk}]`, nur an Agenten ab 2.9.0), der Agent fragt nur ab und
schickt Rohwerte (`snmp[].oidValues` = `[{q, oid, type, v}]`); Grenzen, Walk-Zusammenfassung und Zähler-Raten
rechnet doku (`rmm/snmp-oids.js`, Check `snmp_oid_threshold`).

- `Core/SnmpWire.cs`: BER aus `Tools/SnmpClient.cs` herausgelöst (plattformneutral geprüft), Counter64 über
  `long.MaxValue` → kein Wert, nie eine Ausnahme bei kaputten Paketen, höchstens 64 Werte je Paket.
- `Core/SnmpRules.cs`: OID-Regel (gleich mit doku `oidValid`), **Ziel nur private IPv4-Adressen** (10/8, 172.16/12,
  192.168/16; nicht 169.254/16, nicht .0/.255, kein IPv6; nach Namensauflösung) — gilt ab 2.9 für alle SNMP-Ziele; Texte ohne
  Steuerzeichen, ≤ 200 Zeichen.
- `Core/SnmpOidPoller.cs`: GET in Paketen zu 8 (bei SNMP-Fehler einzeln nach), Walk ≤ 32 Zeilen je OID, ≤ 24 OIDs
  und ≤ 256 Werte je Ziel, 20 s je Ziel; Fehler/Zeitlimit als Eintrag `type: "error"` der OID.
- `SnmpClient` nimmt nur Antworten vom Ziel selbst an (Absenderadresse).

**Tests:** `SnmpRulesTests` (xUnit); doku `agent29-snmp.test.js`.

### Pflicht-Test auf dem Test-PC vor dem Rollout (2.9, SNMP-OIDs)

1. Gerät mit SNMP v2c im LAN (FortiGate, Synology oder UniFi-AP; ersatzweise Windows-SNMP-Dienst auf einem
   zweiten PC): in doku Profil zuordnen, Poller = Test-PC (2.9). Nach ≤ 10 min stehen am Gerät die Werte mit
   „in Ordnung“; beim Zähler (UniFi Empfang/Senden) erst ab der zweiten Messung.
2. Eigenes Profil mit falscher OID (`1.3.6.1.4.1.99999.1.0`) → Wert „unbekannt“, Gerät bleibt „antwortet“.
3. Grenze absichtlich niedrig (CPU über 1) + Check „SNMP-Wert aus dem OID-Profil“ → Alarm nach Schwelle, Text
   nennt Wert und Grenze; Grenze zurück → Alarm löst sich.
4. Ziel mit öffentlicher Adresse lässt doku nicht speichern; Name, der auf eine öffentliche Adresse auflöst →
   am Gerät „Ziel ist keine private Adresse“.
5. Agent 2.8 als Poller: Profilzuordnung wird abgelehnt („ab Version 2.9“); die eingebauten Profile laufen weiter.
6. Agent-Log: keine Community, keine Ausnahme bei nicht erreichbarem Ziel; Laufzeit des Messwertpakets mit
   24 Walk-OIDs ≤ 90 s.
