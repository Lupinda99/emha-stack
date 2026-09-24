#Requires -Version 5.1
<#
.SYNOPSIS
    Autostart-Einträge des Systems auflisten
.DESCRIPTION
    Get-CimInstance Win32_StartupCommand deckt Registry Run/RunOnce (HKLM und HKCU) sowie
    den Autostart-Ordner ab - keine geplanten Tasks und keine Dienste (dafür gibt es eigene
    Bausteine). Mehr als 25 Einträge gelten als Warnung (typisches Zeichen für
    Software-Wildwuchs auf einem Arbeitsplatz).
.NOTES
    emha.app RMM-Skriptbibliothek - autostart-entries
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

try {
    $entries = Get-CimInstance -ClassName Win32_StartupCommand -ErrorAction Stop
    if (-not $entries) {
        Write-Output "ERGEBNIS: Keine Autostart-Einträge gefunden"
        exit 0
    }
    $lines = $entries | Sort-Object Location, Name | ForEach-Object {
        "  [$($_.Location)] $($_.Name) ($($_.User)): $($_.Command)"
    }
    $count = @($entries).Count
    $status = if ($count -gt 25) { 1 } else { 0 }

Write-Output "ERGEBNIS: $count Autostart-Einträge gefunden"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $status
} catch {
    Write-Output "ERGEBNIS: Fehler beim Lesen der Autostart-Einträge - $($_.Exception.Message)"
    exit 2
}
