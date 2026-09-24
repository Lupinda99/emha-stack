#Requires -Version 5.1
<#
.SYNOPSIS
    Systemlaufzeit seit dem letzten Start melden
.DESCRIPTION
    Get-CimInstance Win32_OperatingSystem, LastBootUpTime gegen jetzt gerechnet. Lange
    Laufzeiten sind auf Servern normal (deshalb konfigurierbare Schwelle), auf
    Arbeitsplätzen meist ein Zeichen für aufgeschobene Neustarts nach Updates.
.NOTES
    emha.app RMM-Skriptbibliothek - uptime-report
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

if ($null -eq $WarnDays -or "$WarnDays" -eq '') { $WarnDays = 30 } else { $WarnDays = [double]$WarnDays }

try {
    $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
    $boot = $os.LastBootUpTime
    $span = (Get-Date) - $boot
    $days = [math]::Floor($span.TotalDays)
    $lines = New-Object System.Collections.Generic.List[string]
    $lines.Add("  letzter Start: $($boot.ToString('yyyy-MM-dd HH:mm'))")
    $lines.Add("  Laufzeit: $days Tag(e), $($span.Hours) Stunde(n)")
    $status = if ($days -gt $WarnDays) { 1 } else { 0 }

Write-Output "ERGEBNIS: $days Tag(e) seit dem letzten Neustart"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $status
} catch {
    Write-Output "ERGEBNIS: Fehler beim Lesen der Systemlaufzeit - $($_.Exception.Message)"
    exit 2
}
