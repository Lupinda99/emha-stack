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
| `--skip <Liste>` | Quellen auslassen: `ad,dhcp,dns,hyperv,printers` |
| `--public-ip` | Öffentliche IP ermitteln. **Die einzige ausgehende Verbindung**, deshalb standardmäßig aus. |
| `--quiet` | Nur Fehler ausgeben. |

Auf einem **Domain Controller** liefert ein Lauf am meisten: Benutzer, Computer, DHCP, DNS und
Hyper-V auf einmal. Auf einem einzelnen PC beschreibt er nur diesen PC.

## Was gesammelt wird

Identität (`MachineGuid`, SMBIOS-UUID, Seriennummer, AD-ObjectGUID), Betriebssystem, Hersteller
und Modell, Netzwerkkonfiguration, AD-Benutzer und -Computer, DHCP-Reservierungen, DNS-A-Einträge,
Hyper-V-VMs, Netzwerkdrucker.

**Nicht** gesammelt: Passwörter, Hashes, Kerberos-Secrets, private Schlüssel, Dateiinhalte,
Dateinamen, Kommandozeilen, Event Logs (Masterplan Kap. 11 und 163).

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

Die EXE ist **nicht signiert**. Für den Pilot auf Testrechnern reicht das (SmartScreen-Warnung
bestätigen). Für den Rollout auf Kundenrechnern ist ein Code-Signing-Zertifikat nötig, sonst
kämpft man gegen SmartScreen und Virenscanner.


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
