#Requires -Version 5.1
<#
.SYNOPSIS
    Isolierung aufheben (Ruecknahme zu isolate-device)
.DESCRIPTION
    Entfernt die Sperrregeln der Gruppe "emha-Isolierung", nimmt die festgenagelten Server-Namen
    wieder aus der hosts-Datei und stellt den Vorzustand aus state.json her: Firewall-Profile, die
    vorher aus waren, wieder aus; Serverdienst (Freigaben) mit altem Starttyp und, falls er lief,
    wieder gestartet. Der Zustand wird danach als state-<Zeit>.json aufbewahrt (Nachweis im Vorfall).
    Entfernt auch den Totmannschalter (geplante Aufgabe "emha-Isolierung-Totmann"). Hat der schon
    selbst aufgehoben, meldet das Skript "nicht isoliert - der Totmannschalter hat ... aufgehoben".

    Zustand: %SystemRoot%\System32\config\systemprofile\AppData\Local\emha\isolation (geschuetzt,
    nur SYSTEM und Administratoren). Ein aelterer Zustand unter C:\ProgramData\emha\isolation
    (isolate-device bis v2) wird nur eingeschraenkt genutzt: dort haette jeder Benutzer schreiben
    koennen, also werden daraus keine Firewall-Profile abgeschaltet, nur der Serverdienst wird wieder
    gestartet. Alle Werte werden geprueft (bekannte Profile, Starttypen, echte abhaengige Dienste).

    Ohne $Apply: nur melden, ob das Geraet isoliert ist und was zurueckgenommen wuerde (auch zum
    Pruefen, ob der Totmannschalter aufgehoben hat).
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
$StateDir = Join-Path $env:SystemRoot 'System32\config\systemprofile\AppData\Local\emha\isolation'
$LegacyDir = Join-Path $env:ProgramData 'emha\isolation'
$HostsFile = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
$MarkBegin = '# emha-isolation BEGIN'
$MarkEnd = '# emha-isolation END'
$DeadmanTask = 'emha-Isolierung-Totmann'
$TrustedSids = @('S-1-5-18', 'S-1-5-32-544')

function Get-Sid($Name) { try { return ([System.Security.Principal.NTAccount]$Name).Translate([System.Security.Principal.SecurityIdentifier]).Value } catch { return [string]$Name } }
function Test-SecureDir([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if (-not $item -or -not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
    $acl = Get-Acl -LiteralPath $Path
    if (-not $acl.AreAccessRulesProtected -or $TrustedSids -notcontains (Get-Sid $acl.Owner)) { return $false }
    foreach ($r in $acl.Access) { if ([string]$r.AccessControlType -eq 'Allow' -and $TrustedSids -notcontains (Get-Sid ([string]$r.IdentityReference))) { return $false } }
    foreach ($f in @(Get-ChildItem -LiteralPath $Path -Force)) {
        if ($f.Attributes -band [IO.FileAttributes]::ReparsePoint) { return $false }
        if ($TrustedSids -notcontains (Get-Sid (Get-Acl -LiteralPath $f.FullName).Owner)) { return $false }
    }
    return $true
}
# Zustand lesen und pruefen. trusted = aus dem geschuetzten Ordner (dann auch Firewall-Profile).
function Read-ValidState([string]$Dir, [bool]$Trusted) {
    $file = Join-Path $Dir 'state.json'
    $item = Get-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
    if (-not $item -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $null }
    $raw = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
    $profilesOk = if ($Trusted) { @($raw.profiles | Where-Object { @('Domain', 'Private', 'Public') -contains [string]$_.name } | ForEach-Object { @{ name = [string]$_.name; enabled = ($_.enabled -eq $true) } }) } else { @() }
    $lan = $null
    if ($raw.lanman -and @('Automatic', 'Manual', 'Disabled') -contains [string]$raw.lanman.startType) {
        $deps = @(Get-Service -Name LanmanServer -DependentServices -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
        $lan = @{ status = [string]$raw.lanman.status; startType = [string]$raw.lanman.startType; stopped = ($raw.lanman.stopped -eq $true)
                  dependents = @($raw.lanman.dependents | Where-Object { $deps -contains [string]$_ } | ForEach-Object { [string]$_ }) }
        # Aus einem ungeschuetzten Ordner nie „Disabled“ setzen: nur wiederherstellen, nicht abschalten.
        if (-not $Trusted -and $lan.startType -eq 'Disabled') { $lan.startType = 'Manual' }
    }
    return @{ file = $file; dir = $Dir; trusted = $Trusted; isolatedAt = [string]$raw.isolatedAt; profiles = $profilesOk; lanman = $lan }
}

try {
    $lines = New-Object System.Collections.Generic.List[string]
    $rules = @(Get-NetFirewallRule -Group $GroupName -ErrorAction SilentlyContinue)
    $secure = Test-SecureDir $StateDir
    $state = $null
    if ($secure) { $state = Read-ValidState $StateDir $true }
    if (-not $state -and (Test-Path -LiteralPath (Join-Path $LegacyDir 'state.json'))) {
        $state = Read-ValidState $LegacyDir $false
        if ($state) { $lines.Add('  Zustand aus dem alten Ordner (ProgramData): Firewall-Profile werden nicht angefasst') }
    }
    $hostsLines = if (Test-Path $HostsFile) { @(Get-Content -Path $HostsFile -Encoding ASCII) } else { @() }
    $hasHostsBlock = $hostsLines -contains $MarkBegin
    $deadmanTaskFound = [bool](Get-ScheduledTask -TaskName $DeadmanTask -ErrorAction SilentlyContinue)
    $released = $null
    $marker = Join-Path $StateDir 'deadman-released.json'
    if ($secure -and (Test-Path -LiteralPath $marker)) { try { $released = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json } catch { } }

    $lines.Add("  Sperrregeln: $($rules.Count)")
    $lines.Add("  hosts-Eintraege der Isolierung: $(if ($hasHostsBlock) { 'ja' } else { 'nein' })")
    $lines.Add("  Zustand gesichert: $(if ($state) { "ja, isoliert seit $($state.isolatedAt)" } else { 'nein' })")
    $lines.Add("  Totmannschalter: $(if ($deadmanTaskFound) { 'eingerichtet' } else { 'nicht vorhanden' })")

    if ($rules.Count -eq 0 -and -not $hasHostsBlock -and -not $state) {
        if ($Apply -and $deadmanTaskFound) {
            Get-ScheduledTask -TaskName $DeadmanTask -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false -ErrorAction SilentlyContinue
            $lines.Add('  Totmannschalter entfernt')
        }
        if ($released) {
            $lines.Add("  Totmannschalter: $($released.failedChecks) Pruefungen in Folge ohne Server-Kontakt (Grenze $($released.hours) h)")
            Write-Output "ERGEBNIS: Geraet ist nicht isoliert - der Totmannschalter hat die Isolierung am $($released.releasedAt) aufgehoben"
        } else {
            Write-Output "ERGEBNIS: Geraet ist nicht isoliert - nichts zurueckzunehmen"
        }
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
    if ($deadmanTaskFound) { Get-ScheduledTask -TaskName $DeadmanTask -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false -ErrorAction SilentlyContinue; $lines.Add('  Totmannschalter entfernt') }
    if ($secure) { Remove-Item -LiteralPath (Join-Path $StateDir 'watch.json') -Force -ErrorAction SilentlyContinue }
    # Reste von isolate-device v2 (Waechter als Datei) - nur Dateien, nie rekursiv.
    foreach ($old in @('deadman.ps1', 'last-contact.txt')) { Remove-Item -LiteralPath (Join-Path $LegacyDir $old) -Force -ErrorAction SilentlyContinue }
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
        Move-Item -LiteralPath $state.file -Destination (Join-Path $state.dir ("state-{0}.json" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))) -Force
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
