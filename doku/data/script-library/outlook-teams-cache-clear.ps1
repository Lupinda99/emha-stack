#Requires -Version 5.1
<#
.SYNOPSIS
    Outlook- und Teams-Cache je Benutzerprofil melden/leeren
.DESCRIPTION
    Läuft als SYSTEM (RMM-Agentdienst), nicht im Kontext eines angemeldeten Benutzers -
    deshalb werden alle Profile unter C:\Users iteriert statt $env:LOCALAPPDATA zu lesen.
    Geprüft werden Outlook (AppData\Local\Microsoft\Outlook, RoamCache) und Teams
    (AppData\Roaming\Microsoft\Teams\Cache und \blob_storage). Ohne $Apply nur eine
    Größenmeldung. ACHTUNG: Outlook und Teams sollten vor dem Löschen beendet sein -
    gesperrte Dateien werden übersprungen, nicht erzwungen beendet.
.NOTES
    emha.app RMM-Skriptbibliothek - outlook-teams-cache-clear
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

function Get-DirSizeMB($Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return 0 }
    $sum = (Get-ChildItem -LiteralPath $Path -Recurse -Force -ErrorAction SilentlyContinue |
        Where-Object { -not $_.PSIsContainer } | Measure-Object -Property Length -Sum).Sum
    if (-not $sum) { return 0 }
    return [math]::Round($sum / 1MB, 1)
}

try {
    $profiles = Get-ChildItem "$env:SystemDrive\Users" -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -notin @('Public', 'Default', 'Default User', 'All Users') }

    if (-not $profiles) {
        Write-Output "ERGEBNIS: Keine Benutzerprofile gefunden"
        exit 1
    }

    $lines = New-Object System.Collections.Generic.List[string]
    $totalMB = 0
    $skippedLocked = 0
    foreach ($p in $profiles) {
        $targets = @(
            (Join-Path $p.FullName 'AppData\Local\Microsoft\Outlook\RoamCache'),
            (Join-Path $p.FullName 'AppData\Roaming\Microsoft\Teams\Cache'),
            (Join-Path $p.FullName 'AppData\Roaming\Microsoft\Teams\blob_storage')
        )
        foreach ($t in $targets) {
            $sizeMB = Get-DirSizeMB $t
            if ($sizeMB -eq 0) { continue }
            $totalMB += $sizeMB
            if ($Apply) {
                $before = $sizeMB
                Get-ChildItem -LiteralPath $t -Force -ErrorAction SilentlyContinue | ForEach-Object {
                    try { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction Stop }
                    catch { $skippedLocked++ }
                }
                $lines.Add("  $($p.Name): $t - $before MB, Löschversuch durchgeführt")
            } else {
                $lines.Add("  $($p.Name): $t - $sizeMB MB")
            }
        }
    }
    if ($lines.Count -eq 0) { $lines.Add("  keine Outlook-/Teams-Caches gefunden") }
    $status = if ($Apply -and $skippedLocked -gt 10) { 1 } else { 0 }

Write-Output "ERGEBNIS: $(if ($Apply) { "Bereinigung durchgeführt, $skippedLocked Datei(en) gesperrt/übersprungen" } else { "$totalMB MB in Outlook-/Teams-Caches (Vorschau)" })"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $status
} catch {
    Write-Output "ERGEBNIS: Fehler beim Bereinigen der Caches - $($_.Exception.Message)"
    exit 2
}
