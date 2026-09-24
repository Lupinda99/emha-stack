#Requires -Version 5.1
<#
.SYNOPSIS
    Druckwarteschlange melden und optional neu starten
.DESCRIPTION
    Ohne $Apply: meldet Dienststatus, Anzahl Aufträge (Get-PrintJob je Drucker) und Größe von
    %WINDIR%\System32\spool\PRINTERS. Mit $Apply = $true wird der Dienst Spooler gestoppt,
    die Warteschlange geleert und der Dienst wieder gestartet - laufende Druckaufträge gehen
    dabei verloren, deshalb nie ohne den Parameter.
.NOTES
    emha.app RMM-Skriptbibliothek - print-spooler-restart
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
    $svc = Get-Service -Name Spooler -ErrorAction Stop
    $spoolDir = "$env:WINDIR\System32\spool\PRINTERS"
    $filesBefore = @(Get-ChildItem -LiteralPath $spoolDir -Force -ErrorAction SilentlyContinue).Count
    $lines = New-Object System.Collections.Generic.List[string]
    $lines.Add("  Dienststatus vorher: $($svc.Status)")
    $lines.Add("  Dateien in der Warteschlange vorher: $filesBefore")

    if ($Apply) {
        Stop-Service -Name Spooler -Force -ErrorAction Stop
        Get-ChildItem -LiteralPath $spoolDir -Force -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
        Start-Service -Name Spooler -ErrorAction Stop
        Start-Sleep -Seconds 2
        $after = (Get-Service -Name Spooler).Status
        $lines.Add("  Warteschlange geleert, Dienst neu gestartet - Status jetzt: $after")
        $status = if ($after -ne 'Running') { 2 } else { 0 }
    } else {
        $status = if ($svc.Status -ne 'Running') { 1 } elseif ($filesBefore -gt 20) { 1 } else { 0 }
    }

Write-Output "ERGEBNIS: $(if ($Apply) { "Spooler neu gestartet" } else { "$filesBefore Auftrag/Aufträge in der Warteschlange, Dienst $($svc.Status)" })"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $status
} catch {
    Write-Output "ERGEBNIS: Fehler am Druckerspooler - $($_.Exception.Message)"
    exit 2
}
