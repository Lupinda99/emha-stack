#Requires -Version 5.1
<#
.SYNOPSIS
    Automatisch startende, aber gestoppte Dienste finden
.DESCRIPTION
    Get-CimInstance Win32_Service mit StartMode='Auto' und State != 'Running'. Dienste mit
    DelayedAutostart, die kurz nach dem Systemstart noch nicht liefen, sind ein bekannter
    falscher Alarm knapp nach dem Booten - das Skript meldet die Systemlaufzeit dazu, damit
    das im Kontext eingeordnet werden kann. Mit $Apply = $true wird versucht, jeden
    gefundenen Dienst zu starten (Start-Service, Fehler je Dienst werden nicht abgebrochen).
.NOTES
    emha.app RMM-Skriptbibliothek - services-auto-not-running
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
    $uptengineMin = [math]::Round(((Get-Date) - (Get-CimInstance Win32_OperatingSystem).LastBootUpTime).TotalMinutes)
    $stopped = Get-CimInstance Win32_Service -Filter "StartMode='Auto' AND State!='Running'" -ErrorAction Stop |
        Where-Object { $_.State -ne 'Running' }

    $lines = New-Object System.Collections.Generic.List[string]
    $lines.Add("  Systemlaufzeit: $uptengineMin Minute(n)")
    $started = 0
    $failed = 0
    foreach ($s in $stopped) {
        if ($Apply) {
            try {
                Start-Service -Name $s.Name -ErrorAction Stop
                $started++
                $lines.Add("  $($s.DisplayName) ($($s.Name)): gestartet")
            } catch {
                $failed++
                $lines.Add("  $($s.DisplayName) ($($s.Name)): Start fehlgeschlagen - $($_.Exception.Message)")
            }
        } else {
            $lines.Add("  $($s.DisplayName) ($($s.Name)): $($s.State)")
        }
    }
    if (-not $stopped) { $lines.Add("  alle automatisch startenden Dienste laufen") }

    $count = @($stopped).Count
    $status = if ($Apply) { if ($failed -gt 0) { 2 } elseif ($started -gt 0) { 1 } else { 0 } }
              else { if ($count -gt 0 -and $uptengineMin -gt 10) { 1 } else { 0 } }

Write-Output "ERGEBNIS: $(if ($Apply) { "$started gestartet, $failed fehlgeschlagen" } else { "$count Auto-Dienst(e) nicht laufend" })"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $status
} catch {
    Write-Output "ERGEBNIS: Fehler beim Prüfen der Dienste - $($_.Exception.Message)"
    exit 2
}
