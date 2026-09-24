#Requires -Version 5.1
<#
.SYNOPSIS
    Zustand der physischen Datenträger prüfen
.DESCRIPTION
    Get-PhysicalDisk (Storage-Modul, seit Windows 8/2012 eingebaut) liefert HealthStatus,
    MediaType und OperationalStatus je Datenträger. Zusätzlich, falls vorhanden, die
    WMI-SMART-Fehlervorhersage (MSStorageDriver_FailurePredictStatus) als Zweitmeinung.
.NOTES
    emha.app RMM-Skriptbibliothek - disk-smart-health
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

try {
    $disks = Get-PhysicalDisk -ErrorAction Stop
    if (-not $disks) {
        Write-Output "ERGEBNIS: Keine physischen Datenträger gefunden"
        exit 1
    }
    $lines = New-Object System.Collections.Generic.List[string]
    $bad = 0
    foreach ($d in $disks) {
        $lines.Add("  Disk $($d.DeviceId) [$($d.FriendlyName), $($d.MediaType)]: $($d.HealthStatus), Betrieb $($d.OperationalStatus)")
        if ($d.HealthStatus -ne 'Healthy') { $bad++ }
    }

    try {
        $predict = Get-CimInstance -Namespace root\wmi -ClassName MSStorageDriver_FailurePredictStatus -ErrorAction Stop
        foreach ($p in $predict) {
            if ($p.PredictFailure) {
                $bad++
                $lines.Add("  SMART-Fehlervorhersage: Ausfall vorhergesagt (InstanceName $($p.InstanceName))")
            }
        }
    } catch {
        $lines.Add("  SMART-Fehlervorhersage über WMI nicht verfügbar (üblich bei RAID-Controllern/virtuellen Platten)")
    }

    $status = if ($bad -gt 0) { 2 } else { 0 }

Write-Output "ERGEBNIS: $(if ($bad -gt 0) { "$bad Datenträger mit Warnung/Fehler" } else { "alle Datenträger gesund" })"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $status
} catch {
    Write-Output "ERGEBNIS: Fehler beim Lesen des Datenträgerzustands - $($_.Exception.Message)"
    exit 2
}
