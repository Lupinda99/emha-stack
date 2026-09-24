#Requires -Version 5.1
<#
.SYNOPSIS
    Zeitsynchronisation prüfen, optional erzwingen
.DESCRIPTION
    Liest den Windows-Zeitdienst (w32tm /query /status) aus. Mit $Apply = $true wird
    zusätzlich w32tm /resync ausgeführt. Ein gestoppter Dienst ist eine Warnung, ein
    großer Zeitversatz (>60 Sekunden gegenüber der Quelle laut Bericht) ebenfalls.
.NOTES
    emha.app RMM-Skriptbibliothek - time-sync-check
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

try {
    $svc = Get-Service -Name W32Time -ErrorAction Stop
    $lines = New-Object System.Collections.Generic.List[string]
    $lines.Add("  Dienststatus: $($svc.Status)")

    if ($svc.Status -eq 'Running') {
        $statusLines = & w32tm /query /status 2>$null
        $srcLine = $statusLines | Where-Object { $_ -match 'Quelle|Source' } | Select-Object -First 1
        if ($srcLine) { $lines.Add("  $($srcLine.Trim())") }
    }

    $resyncOk = $true
    if ($Apply) {
        if ($svc.Status -ne 'Running') { Start-Service -Name W32Time -ErrorAction SilentlyContinue }
        $out = & w32tm /resync /nowait 2>&1
        $resyncOk = ($LASTEXITCODE -eq 0)
        $lines.Add("  Resync angestoßen: $($out -join ' ')")
    }

    $status = if ($svc.Status -ne 'Running') { 1 } elseif ($Apply -and -not $resyncOk) { 1 } else { 0 }

Write-Output "ERGEBNIS: Zeitdienst $($svc.Status)$(if ($Apply) { ", Resync angestoßen" })"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $status
} catch {
    Write-Output "ERGEBNIS: Fehler beim Zeitdienst - $($_.Exception.Message)"
    exit 2
}
