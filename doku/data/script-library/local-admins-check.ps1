#Requires -Version 5.1
<#
.SYNOPSIS
    Pruefskript: neue Mitglieder der lokalen Administratoren
.DESCRIPTION
    Fuer Checks (Exitcode 0 = in Ordnung). Ein Angreifer legt sich gern einen lokalen Admin an.
    Beim ersten Lauf merkt sich das Skript die aktuellen Mitglieder der Gruppe Administratoren
    (SID S-1-5-32-544, sprachunabhaengig) als Ausgangsstand unter
    C:\ProgramData\emha\local-admins-baseline.txt. Jeder spaetere Lauf meldet Mitglieder, die neu
    dazugekommen sind, als Fehler (2) - bis jemand sie mit $AcceptCurrent = $true als neuen
    Ausgangsstand bestaetigt (von Hand ausfuehren). Mitglieder aus $Allowed (Komma-Liste, z. B.
    "FIRMA\IT-Admins") gelten immer als erwartet. Entfernte Mitglieder sind nur ein Hinweis.
    Auf Domaenencontrollern gibt es keine lokale Gruppe: Warnung (1), nicht pruefbar.
.NOTES
    emha.app RMM-Skriptbibliothek - local-admins-check
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
    Die Ausgangsliste ist ein Zustand des Checks, keine Systemaenderung.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function ConvertTo-EmhaBool($Value, [bool]$Default = $false) {
    if ($null -eq $Value -or $Value -eq '') { return $Default }
    if ($Value -is [bool]) { return $Value }
    return [bool]($Value -match '^(?i:true|1|ja|yes)$')
}
$AcceptNow = ConvertTo-EmhaBool $AcceptCurrent $false
$AllowedList = @(([string]$Allowed) -split '[,;]' | ForEach-Object { $_.Trim().ToLowerInvariant() } | Where-Object { $_ })

$BaselineDir = Join-Path $env:ProgramData 'emha'
$BaselineFile = Join-Path $BaselineDir 'local-admins-baseline.txt'

try {
    $cs = Get-CimInstance Win32_ComputerSystem
    if ($cs.DomainRole -ge 4) {
        Write-Output "ERGEBNIS: Domaenencontroller - keine lokale Administratorengruppe, nicht pruefbar"
        exit 1
    }
    $groupName = (New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')).Translate([System.Security.Principal.NTAccount]).Value.Split('\')[-1]
    $members = @()
    try {
        $members = @(Get-LocalGroupMember -SID 'S-1-5-32-544' -ErrorAction Stop | ForEach-Object { [string]$_.Name })
    } catch {
        # Get-LocalGroupMember scheitert an verwaisten SIDs - ADSI liest sie trotzdem.
        $group = [ADSI]"WinNT://./$groupName,group"
        $members = @($group.psbase.Invoke('Members') | ForEach-Object {
            $path = $_.GetType().InvokeMember('ADsPath', 'GetProperty', $null, $_, $null)
            ($path -replace '^WinNT://', '') -replace '/', '\'
        })
    }
    $current = @($members | ForEach-Object { $_.ToLowerInvariant() } | Sort-Object -Unique)

    if (-not (Test-Path $BaselineFile) -or $AcceptNow) {
        New-Item -ItemType Directory -Path $BaselineDir -Force | Out-Null
        Set-Content -Path $BaselineFile -Value $current -Encoding UTF8
        Write-Output "ERGEBNIS: Ausgangsstand gespeichert ($($current.Count) Mitglieder)"
        Write-Output ""
        Write-Output "Details:"
        $members | ForEach-Object { Write-Output "  $_" }
        exit 0
    }
    $baseline = @(Get-Content -Path $BaselineFile -Encoding UTF8 | ForEach-Object { $_.Trim().ToLowerInvariant() } | Where-Object { $_ })
    $new = @($current | Where-Object { $baseline -notcontains $_ -and $AllowedList -notcontains $_ })
    $gone = @($baseline | Where-Object { $current -notcontains $_ })

    $status = if ($new.Count) { 2 } elseif ($gone.Count) { 1 } else { 0 }
    $summary = if ($new.Count) { "NEU in den lokalen Administratoren: $($new -join ', ')" } elseif ($gone.Count) { "entfernt: $($gone -join ', ')" } else { "unveraendert ($($current.Count) Mitglieder)" }
Write-Output "ERGEBNIS: $summary"
Write-Output ""
Write-Output "Details:"
$members | ForEach-Object { Write-Output "  $_" }
if ($new.Count) { Write-Output "  Bestaetigen: dieses Skript einmal mit AcceptCurrent = Ja ausfuehren." }
exit $status
} catch {
    Write-Output "ERGEBNIS: Lokale Administratoren nicht lesbar - $($_.Exception.Message)"
    exit 2
}
