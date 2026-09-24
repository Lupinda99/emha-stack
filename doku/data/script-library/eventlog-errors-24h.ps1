#Requires -Version 5.1
<#
.SYNOPSIS
    Fehler im Ereignisprotokoll der letzten 24 Stunden zählen
.DESCRIPTION
    Durchsucht System und Application (Level Error=2, Critical=1) über den angegebenen
    Zeitraum und listet die zehn häufigsten Quellen mit Anzahl.
.NOTES
    emha.app RMM-Skriptbibliothek - eventlog-errors-24h
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

if ($null -eq $Hours -or "$Hours" -eq '') { $Hours = 24 } else { $Hours = [double]$Hours }

try {
    $since = (Get-Date).AddHours(-1 * $Hours)
    $filter = @{ LogName = @('System', 'Application'); Level = 2, 1; StartTime = $since }
    $events = Get-WinEvent -FilterHashtable $filter -ErrorAction SilentlyContinue
    $count = if ($events) { @($events).Count } else { 0 }

    $lines = New-Object System.Collections.Generic.List[string]
    if ($count -gt 0) {
        $top = $events | Group-Object ProviderName | Sort-Object Count -Descending | Select-Object -First 10
        foreach ($g in $top) {
            $lines.Add("  $($g.Count)x $($g.Name)")
        }
    } else {
        $lines.Add("  keine Fehler im Zeitraum")
    }

    $status = if ($count -gt 50) { 2 } elseif ($count -gt 0) { 1 } else { 0 }

Write-Output "ERGEBNIS: $count Fehler/kritische Einträge in den letzten $Hours Stunde(n)"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $status
} catch {
    Write-Output "ERGEBNIS: Fehler beim Lesen des Ereignisprotokolls - $($_.Exception.Message)"
    exit 2
}
