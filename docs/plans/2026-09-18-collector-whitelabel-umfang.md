# Collector-Whitelabel-Umfang (2026-09-18)

Untersuchung im Rahmen der Installer-Runde (`docs/superpowers/specs/2026-09-18-installer-design.md`,
Abschnitt 5). Reiner Bericht, keine Code-Änderungen an `agent/` oder `doku/`.

Frage: Wie tief steckt „EMHA“/„emha“ in Collector und Installer, was passiert mit bereits enrollten
Agenten bei einer Umbenennung, und was würde ein Whitelabel-Umbau kosten.

## 1. emha-Bezüge in `agent/`

| Datei:Zeile | Art | Wert |
|---|---|---|
| `agent/Emha.Collector/Emha.Collector.csproj:6-21` | Assembly-Metadaten | `AssemblyName=EmhaCollector`, `RootNamespace=Emha.Collector`, `Product="EMHA Collector"`, `Company="EMHA"`, `AssemblyTitle="EMHA Collector"`, `ApplicationIcon=emha.ico`, `Description="… für emha.app"` |
| `agent/Emha.Collector/Config.cs:24,28,171-186` | Pfade/Registry | `RegistryPath = "SOFTWARE\EMHA\Collector"`, `DataDir` = `%ProgramData%\EMHA\Collector`, Aufräumcode löscht `HKLM\SOFTWARE\EMHA` und den `EMHA`-Elternordner |
| `agent/Emha.Collector/ScheduledTasks.cs:20-22,92-103` | Aufgabenplanung | Task-Pfade `\EMHA\Collector Messwerte`, `\EMHA\Collector Inventar`, `\EMHA\Collector Symbol`; Aufräumcode löscht den leeren `EMHA`-Ordner in der Aufgabenplanung |
| `agent/Emha.Collector/ServiceInstaller.cs:13-14,35` | Windows-Dienst | interner Name `EmhaAgent`, Anzeigename `EMHA Agent`, Beschreibung „… an emha.app …“ |
| `agent/Emha.Collector/ApiClient.cs:9,21` | Netzwerk | Kommentar „Die Verbindung zu emha.app“, `User-Agent: EmhaCollector/{Version}` |
| `agent/Emha.Collector/Program.cs:90-91,133,159,270,295,313,334-366` | CLI-Text/Dateien | Fehlermeldung „`--server https://doku.emha.app`“, Log „EMHA Collector {Version}“, Hilfetext „EMHA Collector“/„EMHA Agent“, Export-Dateiname `emha-export-*.json` |
| `agent/Emha.Collector/Modes.cs:46,48,56,183,202,262,287,321,335,338` | CLI-Text/Logik | Setup-/Status-/Uninstall-Ausgaben „EMHA Collector“/„EMHA Agent“, **harte Prüfung** `token.StartsWith("emha_TOKENPLACEHOLDER", …)` (erkennt den unersetzten MSI-Platzhalter), Prozessname-Suche `"EmhaCollector"` |
| `agent/Emha.Collector/Tray.cs:117,125,136,152,267,273` | Taskleiste | Mutex/Fensterklasse `EmhaCollectorTray`, Tooltip „EMHA Collector“, Ressourcenpräfix `Emha.Collector.` |
| `agent/Emha.Collector/CommandRunner.cs:66` | Neustart-Grund | `shutdown.exe … /c "Neustart durch EMHA"` |
| `agent/Emha.Collector/AgentService.cs:264` | Dienstschleife | Konsolentext „EMHA Agent {Version} — …“ |
| `agent/Installer/Package.wxs:37,40,51,101,104,112,128,139,189` | MSI | `Name="EMHA Collector"`, `Manufacturer="EMHA"`, `Description="… für emha.app"`, `Property SERVER_URL` Default `https://doku.emha.app`, `Property ENROLLMENT_TOKEN` Platzhalter `emha_TOKENPLACEHOLDER…` (**exakt 48 Zeichen: `emha_` + 43 Base64url**), `Directory Id="EMHAFOLDER" Name="EMHA"` → `C:\Program Files\EMHA\Collector`, `RegistryKey … "SOFTWARE\EMHA\Collector"`, `Feature Title="EMHA Collector"` |
| `agent/Installer/make-icon.py:1-2,24,82-83,173,181` | Icon | rendert das Wort **„emha“ als Pixelgrafik** in `emha.ico` (kein String, ein Bild) |
| `agent/build.sh:2,10-11,21,27-30,38-46,63-64,72-74,79,85-90,96-97,104` | Build | erzeugt `EmhaCollector.exe/.msi`, `PRODUCT_ID` deterministisch aus dem festen String `'EmhaCollector $VERSION'` abgeleitet, Icon-Erzeugung mountet `/opt/stack/shared/fonts` (emha-Host-Pfad, nur beim einmaligen Icon-Bau), Signaturvariablen `EMHA_CERT`/`EMHA_CERT_PASS`, Signaturidentität `-n "EMHA Collector" -i "https://emha.app"`, Docker-Image-Tag `emha-wixl`, Docker-Volume `emha_nuget` |
| `agent/README.md` | Doku | durchgehend „EMHA Collector“/„EMHA Agent“, alle Pfade/Tasknamen wie oben, Beispiel-Token `emha_...` |

## 2. emha-Bezüge in `doku`

| Datei:Zeile | Art | Wert |
|---|---|---|
| `doku/agent-api.js:29` | **Protokollkonstante** | `const TOKEN_PREFIX = "emha_"` — Präfix für **beide** Tokenarten: Enrollment-Token (`newToken()`, Zeile 60) und ausgestelltes Geräte-Credential |
| `doku/agent-api.js:135,151` | Auth-Gate | `profileFromToken`/`agentFromToken` lehnen jeden Token ab, der nicht mit `TOKEN_PREFIX` beginnt — **harte Kompatibilitätsschranke** |
| `doku/server.js:2643-2646` | Agent-Download | `AGENT_DIST_DIR` (env-fähig, unkritisch), aber `AGENT_FILES` mit fest verdrahteten Dateinamen `EmhaCollector.msi`/`EmhaCollector.exe` |
| `doku/server.js:3380` | MSI-Patch | `MSI_TOKEN_PLACEHOLDER = "emha_TOKENPLACEHOLDER000000000000000000000000000"` — **muss byteweise mit `Package.wxs` Zeile 112 übereinstimmen** (gleicher Wert, gleiche Länge; die Ersetzung tauscht Zeichen 1:1 in der fertigen MSI, damit `wixl` nicht erneut aufgerufen werden muss) |
| `doku/server.js:3384-3399` | MSI-Patch | `buildTokenizedMsi()` bricht ab, wenn der Platzhalter fehlt/mehrfach vorkommt oder die Länge nicht passt — jede Änderung an Präfix/Länge auf einer Seite ohne die andere bricht **sofort und laut** (kein stiller Fehler) |
| `doku/server.js:3585,3608-3609,3616-3646,3683-3692,3707-3785` | Downloads/Skript | Zip-Basisname `EMHA-Collector-<Kunde>[-<Standort>]`, Archivinhalt `EmhaCollector.msi`, `Installieren.ps1`-Text durchgehend „EMHA Collector“, Pfade `$env:ProgramData\EMHA\Collector\credential.bin`, `$env:ProgramFiles\EMHA\Collector`, README-Text mit GPO-/Intune-Anleitung nennt „EmhaCollector.msi“ |
| `docs/agent-api.md:4,27,30,56,108,111,118` | Architekturdoku | `doku.emha.app`, Caddy-Block-Name, Pfadtabelle `%ProgramFiles%\EMHA\Collector`, `%ProgramData%\EMHA\Collector`, „einzige ausgehende Verbindung außer der zu emha.app“ |

Nicht emha-spezifisch (bewusst neutral, keine Änderung nötig): Component-/File-Ids in `Package.wxs`
(`CollectorExe`, `CollectorConfig`, `EmhaCollectorExe` — Letzteres nur eine interne MSI-Kennung, für
Endnutzer nie sichtbar), `UpgradeCode`/`ProductId` (GUIDs, markenunabhängig).

## 3. Was eine Umbenennung für bereits enrollte Agenten bedeutet

**a) Token-Präfix (`emha_`) — die gefährlichste Stelle.** Der Präfix ist auf dem Server hart geprüft
(`agent-api.js:135,151`) und im MSI-Platzhalter byteweise fest verdrahtet (`Package.wxs:112` /
`server.js:3380`). Ein bereits ausgegebenes Credential oder ein bereits an einen Standort verteiltes,
aber noch nicht installiertes MSI-Paket **enthält den Token als Wert**, nicht als Referenz — der
tritt bei jedem Rebuild neu auf. Würde `TOKEN_PREFIX` serverseitig auf etwas anderes umgestellt, ohne
gleichzeitig weiterhin `emha_…`-Token zu akzeptieren, würden **alle** bestehenden Enrollment-Profile
und **alle** bereits registrierten Geräte augenblicklich mit „Ungültiges oder gesperrtes Credential“
(401) abgewiesen — ohne jede Übergangszeit, und ohne dass der Kunde etwas geändert hat.

**b) Pfade, Registry, Dienstname.** `C:\Program Files\EMHA\Collector`, `HKLM\SOFTWARE\EMHA\Collector`,
`%ProgramData%\EMHA\Collector` und der interne Dienstname `EmhaAgent` sind heute EIN fester Satz für
alle Installationen (kein Whitelabel pro Kunde). Ändert eine neue MSI-Version diese Pfade/den
Dienstnamen, bleibt bei einem Update **das im Betrieb entstandene Datenverzeichnis unter dem alten
Pfad liegen**: `RunUninstall` (das Credential/Spool/Log entfernen würde) läuft laut Kommentar in
`Package.wxs:80-85` bewusst **nicht** bei einem Versions-Update (`NOT UPGRADINGPRODUCTCODE`), damit
das Credential ein normales Update übersteht. Bei einer Pfadänderung sucht die neue Version aber unter
einem **neuen** Pfad nach dem Credential, findet nichts, hält sich für frisch installiert und braucht
einen gültigen `ENROLLMENT_TOKEN`, um sich neu zu registrieren — der alte Datenordner (samt
Credential) bleibt als Leiche liegen. Der alte Dienst `EmhaAgent` wird von Windows Installer nur dann
sauber entfernt, wenn die alte Produktinstallation regulär deinstalliert wird (`RemoveExistingProducts`
+ funktionierendes `RunUninstall`) — dieselbe `NOT UPGRADINGPRODUCTCODE`-Bedingung verhindert das
gerade während eines Updates.

**c) Auto-Update.** Aktuell rein informativ: der Heartbeat nennt eine neuere MSI, der Agent **installiert
sie nicht selbst** (README, Abschnitt „Agent 2.0“; erst mit signierter MSI geplant). Es gibt also
heute keinen automatischen, unbeaufsichtigten Rollout-Mechanismus, der bei einer Umbenennung
unkontrolliert zuschlagen könnte — jede Verteilung einer umbenannten MSI ist ein bewusster,
manueller Schritt (GPO/Intune/`msiexec`).

## 4. Vorschlag — zwei Varianten

### Variante 1: reine Whitelabel-Parametrisierung, Bestand bleibt kompatibel

Nur das, was ein Endkunde tatsächlich sieht, wird parametrisierbar: Produktname in „Programme und
Features“, Company/Description in den Dateieigenschaften der EXE, der Wortmarken-Text im Icon,
README-Wortlaut. **Alles technisch Interne bleibt fest**: `TOKEN_PREFIX = "emha_"`,
`C:\Program Files\EMHA\Collector`, `HKLM\SOFTWARE\EMHA\Collector`, Dienstname `EmhaAgent`,
Aufgabenordner `\EMHA\…`, Dateiname `EmhaCollector.exe/.msi`. Diese Namen werden als reine
Protokoll-/Implementierungskonstanten behandelt, so wie `Bearer` im HTTP-Header — für den
Whitelabel-Betreiber unsichtbar, aber niemals mit dem Kundenkontakt in Berührung.

- Betroffene Dateien: `agent/Emha.Collector/Emha.Collector.csproj` (Product/Company/AssemblyTitle als
  MSBuild-Properties statt Literal), `agent/Installer/Package.wxs` (`Name`/`Manufacturer`/`Description`
  als `-D`-Variablen aus `build.sh`), `agent/Installer/make-icon.py` (Wortmarken-Text als Parameter),
  `agent/build.sh` (Variablen durchreichen), `agent/README.md` (Text anpassen).
- **Nicht** angefasst: `Config.cs`, `ScheduledTasks.cs`, `ServiceInstaller.cs`, `agent-api.js`
  (`TOKEN_PREFIX`), `doku/server.js` (`AGENT_FILES`, `MSI_TOKEN_PLACEHOLDER`, Pfade im Skripttext).
- Aufwand: **gering, ca. 0,5–1 Tag.** Kein Kompatibilitätsrisiko, keine Migration nötig, weil intern
  nichts sich ändert.
- Grenze: Ein Kunden-Admin, der `HKLM\SOFTWARE\EMHA` oder den Dienst `EmhaAgent` in der
  Dienstverwaltung sieht, sieht weiterhin „EMHA“ — für ein Produkt, das komplett markenfrei wirken
  soll, ist das nur eine halbe Lösung.

### Variante 2: neutraler Produktname überall, mit Migrationspfad

Alle Konstanten (Pfade, Registry-Schlüssel, Dienstname, Dateinamen, `TOKEN_PREFIX`) werden auf einen
produktneutralen Namen umgestellt.

- **Zuerst und unabhängig von der Marke**: `TOKEN_PREFIX` sollte ohnehin nie an die Kundenmarke
  gekoppelt werden — er ist eine reine Protokollkonstante. Sinnvoller fester, markenunabhängiger
  Wert (z. B. `agt_`), der sich nie wieder ändert, unabhängig davon, wie der Installer die Marke
  später nennt.
- Server (`doku/agent-api.js`): Übergangsweise **beide** Präfixe akzeptieren
  (`["emha_", "<neu>_"]`), bis alle Bestandsgeräte umgestellt sind — ein harter Cutover ist laut
  Abschnitt 3a nicht vertretbar.
- Client: `--setup` müsste eine alte Installation erkennen (alter Pfad/Dienst vorhanden?), das
  Credential in den neuen `ProgramData`-Pfad migrieren, den alten Dienst (`sc delete`) und die alten
  geplanten Aufgaben entfernen, den alten Registry-Schlüssel aufräumen — zusätzlicher Code in
  `Config.cs`, `ServiceInstaller.cs`, `ScheduledTasks.cs`, plus ein Testlauf auf einer echten
  Altinstallation (nicht nur einer frischen VM).
- MSI: `UpgradeCode` bleibt gleich (wie heute), aber `RunUninstall` läuft laut
  `Package.wxs:80-85` bewusst nicht während eines Updates (`NOT UPGRADINGPRODUCTCODE`) — genau dieser
  Schutz (der heute das Credential über normale Versionssprünge rettet) müsste für den **einmaligen**
  Rebrand-Schritt gezielt durch die neue Migrationslogik in `--setup` ersetzt werden, sonst bleiben
  altes Datenverzeichnis und alter Dienst als Leiche liegen (Abschnitt 3b).
- Downloads/Skripte (`doku/server.js`): `AGENT_FILES`, `installScript()`, `packageReadme()`,
  Zip-/Skript-Dateinamen konsistent auf den neuen Namen umstellen.
- Icon/Assets: `make-icon.py` muss für jede Marke neu laufen (oder durch das generische
  Whitelabel-Favicon-Verfahren ersetzt werden, falls dafür schon ein Muster existiert).
- Aufwand: **deutlich höher, ca. 3–5 Tage** inklusive Testlauf auf einer echten Alt-Installation —
  weil ein produktiver Zustand (alte und neue Version parallel im Feld, über Wochen) überbrückt werden
  muss. Reales Risiko: ein Fehler in der Migrationslogik trennt ein Kundengerät unbemerkt von der
  Überwachung.

### Empfehlung

Für die laufende Installer-Runde reicht **Variante 1**: sie macht den Installer sofort
whitelabel-fähig (Produktname/Icon sichtbar für den Endkunden), ohne die enge Kopplung zwischen
`Package.wxs`-Platzhalter und `doku/server.js:MSI_TOKEN_PLACEHOLDER` oder die Kompatibilität mit
bereits enrollten Geräten anzufassen. **Variante 2** erst angehen, wenn eine konkrete Anforderung
entsteht (z. B. ein Kunde verlangt vertraglich, dass „EMHA“ nirgends im Dateisystem seiner Rechner
auftaucht) — dann als eigenes, isoliertes Projekt mit echtem Testlauf gegen eine Alt-Installation,
nicht nebenbei in einer Installer-Runde.
