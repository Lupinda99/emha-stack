#Requires -Version 5.1
<#
.SYNOPSIS
    Temp-Ordner und Windows-Update-Cache bereinigen
.DESCRIPTION
    Prüft %WINDIR%\Temp, alle Benutzer-Temp-Ordner (C:\Users\*\AppData\Local\Temp) und
    %WINDIR%\SoftwareDistribution\Download. Ohne $Apply wird nur die Größe ermittelt und
    gemeldet, was gelöscht würde - erst mit $Apply = $true werden Dateien wirklich entfernt.
    Offene/gesperrte Dateien werden übersprungen (kein Programm wird beendet).
.NOTES
    emha.app RMM-Skriptbibliothek - temp-cleanup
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

function Get-FolderSizeMB($Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return 0 }
    $sum = (Get-ChildItem -LiteralPath $Path -Recurse -Force -ErrorAction SilentlyContinue |
        Where-Object { -not $_.PSIsContainer } | Measure-Object -Property Length -Sum).Sum
    if (-not $sum) { return 0 }
    return [math]::Round($sum / 1MB, 1)
}

function Remove-FolderContents($Path) {
    $removed = 0
    $skipped = 0
    if (-not (Test-Path -LiteralPath $Path)) { return @{ Removed = 0; Skipped = 0 } }
    Get-ChildItem -LiteralPath $Path -Force -ErrorAction SilentlyContinue | ForEach-Object {
        try {
            Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction Stop
            $removed++
        } catch {
            $skipped++
        }
    }
    return @{ Removed = $removed; Skipped = $skipped }
}

try {
    $targets = New-Object System.Collections.Generic.List[string]
    $targets.Add("$env:WINDIR\Temp")
    Get-ChildItem "$env:SystemDrive\Users" -Directory -ErrorAction SilentlyContinue | ForEach-Object {
        $p = Join-Path $_.FullName "AppData\Local\Temp"
        if (Test-Path -LiteralPath $p) { $targets.Add($p) }
    }
    $wuCache = "$env:WINDIR\SoftwareDistribution\Download"
    if (Test-Path -LiteralPath $wuCache) { $targets.Add($wuCache) }

    $totalMB = 0
    $lines = New-Object System.Collections.Generic.List[string]
    $totalRemoved = 0
    $totalSkipped = 0

    foreach ($t in $targets) {
        $sizeMB = Get-FolderSizeMB $t
        $totalMB += $sizeMB
        if ($Apply) {
            $r = Remove-FolderContents $t
            $totalRemoved += $r.Removed
            $totalSkipped += $r.Skipped
            $lines.Add("  $t : $sizeMB MB vor der Bereinigung, $($r.Removed) Objekte entfernt, $($r.Skipped) übersprungen (in Gebrauch)")
        } else {
            $lines.Add("  $t : $sizeMB MB (nicht angefasst - Vorschau)")
        }
    }

Write-Output "ERGEBNIS: $(if ($Apply) { "$totalMB MB geprüft, $totalRemoved Objekte entfernt, $totalSkipped übersprungen" } else { "$totalMB MB könnten freigegeben werden (Vorschau, kein Löschen - Apply=1 zum Ausführen)" })"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $(if ($totalSkipped -gt 20) { 1 } else { 0 })
} catch {
    Write-Output "ERGEBNIS: Fehler bei der Bereinigung - $($_.Exception.Message)"
    exit 2
}
