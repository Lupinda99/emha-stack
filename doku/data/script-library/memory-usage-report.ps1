#Requires -Version 5.1
<#
.SYNOPSIS
    Arbeitsspeicher-Auslastung und Top-Verbraucher melden
.DESCRIPTION
    Win32_OperatingSystem für Gesamt-/freien Speicher, Get-Process für die fünf
    Prozesse mit dem höchsten Working Set - schnelle erste Einordnung, kein Ersatz für
    eine echte Leistungsdiagnose.
.NOTES
    emha.app RMM-Skriptbibliothek - memory-usage-report
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

if ($null -eq $WarnPercent -or "$WarnPercent" -eq '') { $WarnPercent = 90 } else { $WarnPercent = [double]$WarnPercent }

try {
    $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
    $totalMB = [math]::Round($os.TotalVisibleMemorySize / 1KB)
    $freeMB = [math]::Round($os.FreePhysicalMemory / 1KB)
    $usedPct = [math]::Round((($totalMB - $freeMB) / $totalMB) * 100, 1)

    $top = Get-Process -ErrorAction SilentlyContinue | Sort-Object WorkingSet64 -Descending | Select-Object -First 5
    $lines = New-Object System.Collections.Generic.List[string]
    $lines.Add("  gesamt $totalMB MB, frei $freeMB MB, belegt $usedPct %")
    $lines.Add("  Top-Verbraucher:")
    foreach ($p in $top) {
        $lines.Add("    $($p.ProcessName) (PID $($p.Id)): $([math]::Round($p.WorkingSet64 / 1MB)) MB")
    }
    $status = if ($usedPct -gt $WarnPercent) { 1 } else { 0 }

Write-Output "ERGEBNIS: $usedPct % Arbeitsspeicher belegt ($($totalMB - $freeMB) von $totalMB MB)"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $status
} catch {
    Write-Output "ERGEBNIS: Fehler beim Lesen des Arbeitsspeichers - $($_.Exception.Message)"
    exit 2
}
