#Requires -Version 5.1
<#
.SYNOPSIS
    Isolierung aufheben (Ruecknahme zu isolate-device)
.DESCRIPTION
    Entfernt die Sperrregeln der Gruppe "emha-Isolierung", nimmt die festgenagelten Server-Namen
    wieder aus der hosts-Datei und stellt den Vorzustand aus C:\ProgramData\emha\isolation\state.json
    her: Firewall-Profile, die vorher aus waren, wieder aus; Serverdienst (Freigaben) mit altem
    Starttyp und, falls er lief, wieder gestartet. Der Zustand wird danach als state-<Zeit>.json
    aufbewahrt (Nachweis im Vorfall). Entfernt auch den Totmannschalter von isolate-device (geplante
    Aufgabe "emha-Isolierung-Totmann" samt Waechter-Skript); hat der schon selbst aufgehoben, meldet
    das Skript "nicht isoliert" und nennt den Eintrag aus deadman.log.

    Ohne $Apply: nur melden, ob das Geraet isoliert ist und was zurueckgenommen wuerde.
    Laeuft auch ohne state.json (z. B. nach Handarbeit): dann nur Regeln und hosts-Eintraege weg.
.NOTES
    emha.app RMM-Skriptbibliothek - unisolate-device
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function ConvertTo-EmhaBool($Value, [bool]$Default = $false) {
    if ($null -eq $Value -or $Value -eq '') { return $Default }
    if ($Value -is [bool]) { return $Value }
    return [bool]($Value -match '^(?i:true|1|ja|yes)$')
}
$Apply = ConvertTo-EmhaBool $Apply $false

$GroupName = 'emha-Isolierung'
$StateDir = Join-Path $env:ProgramData 'emha\isolation'
$StateFile = Join-Path $StateDir 'state.json'
$HostsFile = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
$MarkBegin = '# emha-isolation BEGIN'
$MarkEnd = '# emha-isolation END'
$DeadmanTask = 'emha-Isolierung-Totmann'
$DeadmanFile = Join-Path $StateDir 'deadman.ps1'
$ContactFile = Join-Path $StateDir 'last-contact.txt'
$DeadmanLog = Join-Path $StateDir 'deadman.log'

try {
    $lines = New-Object System.Collections.Generic.List[string]
    $rules = @(Get-NetFirewallRule -Group $GroupName -ErrorAction SilentlyContinue)
    $state = $null
    if (Test-Path $StateFile) { $state = Get-Content -Path $StateFile -Raw | ConvertFrom-Json }
    $hostsLines = if (Test-Path $HostsFile) { @(Get-Content -Path $HostsFile -Encoding ASCII) } else { @() }
    $hasHostsBlock = $hostsLines -contains $MarkBegin
    $deadmanTaskFound = [bool](Get-ScheduledTask -TaskName $DeadmanTask -ErrorAction SilentlyContinue)

    $lines.Add("  Sperrregeln: $($rules.Count)")
    $lines.Add("  hosts-Eintraege der Isolierung: $(if ($hasHostsBlock) { 'ja' } else { 'nein' })")
    $lines.Add("  Zustand gesichert: $(if ($state) { "ja, isoliert seit $($state.isolatedAt)" } else { 'nein' })")
    $lines.Add("  Totmannschalter: $(if ($deadmanTaskFound) { 'eingerichtet' } else { 'nicht vorhanden' })")

    if ($rules.Count -eq 0 -and -not $hasHostsBlock -and -not $state) {
        if ($Apply -and $deadmanTaskFound) {
            Unregister-ScheduledTask -TaskName $DeadmanTask -Confirm:$false -ErrorAction SilentlyContinue
            Remove-Item -Path $DeadmanFile, $ContactFile -Force -ErrorAction SilentlyContinue
            $lines.Add('  Totmannschalter entfernt')
        }
        if (Test-Path $DeadmanLog) {
            $lastLog = @(Get-Content -Path $DeadmanLog -Encoding UTF8 | Where-Object { $_ -match 'aufgehoben' }) | Select-Object -Last 1
            if ($lastLog) { $lines.Add("  Letzter Eintrag des Totmannschalters: $lastLog") }
        }
        Write-Output "ERGEBNIS: Geraet ist nicht isoliert - nichts zurueckzunehmen"
        Write-Output ""
        Write-Output "Details:"
        $lines | ForEach-Object { Write-Output $_ }
        exit 1
    }
    if (-not $Apply) {
        Write-Output "ERGEBNIS: Geraet ist isoliert - mit Apply wird die Isolierung aufgehoben"
        Write-Output ""
        Write-Output "Details:"
        $lines | ForEach-Object { Write-Output $_ }
        exit 0
    }

    $rules | Remove-NetFirewallRule
    # Totmannschalter zuerst: er soll nicht mitten in der Ruecknahme dazwischenfunken.
    if ($deadmanTaskFound) { Unregister-ScheduledTask -TaskName $DeadmanTask -Confirm:$false -ErrorAction SilentlyContinue; $lines.Add('  Totmannschalter entfernt') }
    Remove-Item -Path $DeadmanFile, $ContactFile -Force -ErrorAction SilentlyContinue
    if ($hasHostsBlock) {
        $out = New-Object System.Collections.Generic.List[string]
        $skip = $false
        foreach ($l in $hostsLines) {
            if ($l -eq $MarkBegin) { $skip = $true; continue }
            if ($l -eq $MarkEnd) { $skip = $false; continue }
            if (-not $skip) { $out.Add($l) }
        }
        Set-Content -Path $HostsFile -Value $out.ToArray() -Encoding ASCII
    }
    $warn = New-Object System.Collections.Generic.List[string]
    if ($state) {
        foreach ($p in @($state.profiles)) {
            if (-not $p.enabled) {
                Set-NetFirewallProfile -Profile $p.name -Enabled False
                $lines.Add("  Firewall-Profil $($p.name) wieder aus (wie vorher)")
            }
        }
        if ($state.lanman -and $state.lanman.stopped) {
            Set-Service -Name LanmanServer -StartupType $state.lanman.startType
            if ($state.lanman.status -eq 'Running') {
                try { Start-Service -Name LanmanServer; $lines.Add('  Freigaben (Serverdienst) wieder gestartet') }
                catch { $warn.Add("Serverdienst liess sich nicht starten: $($_.Exception.Message)") }
                # Mit LanmanServer angehaltene abhaengige Dienste (z. B. Netlogon, DFS) wieder starten.
                foreach ($d in @($state.lanman.dependents)) {
                    if (-not $d) { continue }
                    try { Start-Service -Name $d; $lines.Add("  Dienst $d wieder gestartet") }
                    catch { $warn.Add("Dienst $d liess sich nicht starten: $($_.Exception.Message)") }
                }
            }
        }
        Move-Item -Path $StateFile -Destination (Join-Path $StateDir ("state-{0}.json" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))) -Force
    }
    $left = @(Get-NetFirewallRule -PolicyStore ActiveStore -Group $GroupName -ErrorAction SilentlyContinue)
    if ($left.Count -gt 0) { throw "$($left.Count) Sperrregeln sind noch aktiv." }

    Write-Output "ERGEBNIS: Isolierung aufgehoben$(if ($warn.Count) { " - mit Hinweis: $($warn[0])" })"
    Write-Output ""
    Write-Output "Details:"
    $lines | ForEach-Object { Write-Output $_ }
    $warn | ForEach-Object { Write-Output "  ! $_" }
    exit $(if ($warn.Count) { 1 } else { 0 })
} catch {
    Write-Output "ERGEBNIS: Fehler beim Aufheben der Isolierung - $($_.Exception.Message)"
    exit 2
}
