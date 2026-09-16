# EMHA Collector

Sammelt die Inventardaten eines Windows-Systems und schreibt sie als JSON-Datei, die in
doku.emha.app hochgeladen wird.

**Stufe 1** (dieser Stand): sammeln und Datei schreiben.
**Stufe 2** (geplant): dieselbe EXE lädt selbst hoch. Siehe `docs/phase-1a-collector.md`.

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

## Verteilen (MSI)

Per Gruppenrichtlinie, Intune oder von Hand:

```
msiexec /i EmhaCollector.msi /qn
msiexec /i EmhaCollector.msi /qn SERVER_URL=https://doku.emha.app
msiexec /x EmhaCollector.msi /qn          # deinstallieren
```

Installiert nach `C:\Program Files\EMHA\Collector\` (per-machine) und legt
`HKLM\SOFTWARE\EMHA\Collector` mit `ServerUrl`, `InstallPath` und `Version` an. Eine neue Version
ersetzt die alte sauber, weil die UpgradeCode konstant bleibt.

**In Stufe 1 richtet die MSI bewusst keine geplante Aufgabe ein.** Ein Collector, der auf 200
Rechnern JSON-Dateien schreibt, die niemand einsammelt, erzeugt nur Müll. Der Zeitplan kommt mit
Stufe 2, zusammen mit dem Upload. Bis dahin ist die MSI dazu da, die Verteilung selbst zu testen —
und die EXE ist der Weg, um schon jetzt echte Daten zu bekommen.

## Benutzen

Auf dem Zielsystem **als Administrator** ausführen:

```
EmhaCollector.exe
```

Ohne erhöhte Rechte fehlen Rollen-, AD- und Druckerdaten — das Programm sagt das beim Start.

| Option | Bedeutung |
|---|---|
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
