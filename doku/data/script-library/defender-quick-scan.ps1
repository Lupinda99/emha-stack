#Requires -Version 5.1
<#
.SYNOPSIS
    Microsoft-Defender-Status prüfen, optional Schnellscan starten
.DESCRIPTION
    Ohne $Apply: liest nur AMServiceEnabled/RealTimeProtectionEnabled/AntivirusSignatureAge
    über Get-MpComputerStatus. Mit $Apply = $true wird zusätzlich Update-MpSignature und
    danach Start-MpScan -ScanType QuickScan ausgeführt (blockierend, bis der Scan fertig ist).
    Ist Defender auf diesem Gerät nicht aktiv (Drittanbieter-AV), meldet das Skript das als
    Warnung statt als Fehler.
.NOTES
    emha.app RMM-Skriptbibliothek - defender-quick-scan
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
    $status = Get-MpComputerStatus -ErrorAction Stop
    $lines = New-Object System.Collections.Generic.List[string]
    $lines.Add("  Dienst aktiv: $($status.AMServiceEnabled)")
    $lines.Add("  Echtzeitschutz: $($status.RealTimeProtectionEnabled)")
    $lines.Add("  Signaturalter: $($status.AntivirusSignatureAge) Tag(e)")

    if ($Apply) {
        Update-MpSignature -ErrorAction SilentlyContinue
        Start-MpScan -ScanType QuickScan -ErrorAction Stop
        $after = Get-MpComputerStatus -ErrorAction SilentlyContinue
        $lines.Add("  Schnellscan ausgeführt, letzter Scan: $($after.QuickScanEndTime)")
        if ($after.QuickScanEndTime -and $after.QuickScanEndTime -gt (Get-Date).AddDays(-1) -and $after.LastQuickScanSource -eq 3) {
            $lines.Add("  Bedrohungen im letzten Scan gefunden - Details in der Windows-Sicherheit prüfen")
        }
    }

    $status2 = if (-not $status.AMServiceEnabled -or -not $status.RealTimeProtectionEnabled) { 2 }
               elseif ($status.AntivirusSignatureAge -gt 7) { 1 } else { 0 }

Write-Output "ERGEBNIS: $(if ($Apply) { "Schnellscan durchgeführt" } else { "Schutzstatus geprüft" }) - Echtzeitschutz $(if ($status.RealTimeProtectionEnabled) { "an" } else { "AUS" })"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $status2
} catch {
    Write-Output "ERGEBNIS: Warnung - Defender-Status nicht lesbar (evtl. Drittanbieter-Virenschutz aktiv) - $($_.Exception.Message)"
    exit 1
}
