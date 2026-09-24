#Requires -Version 5.1
<#
.SYNOPSIS
    Laufwerksbelegung aller lokalen Festplatten melden
.DESCRIPTION
    Listet jedes Laufwerk mit Dateisystem (Get-Volume), Gesamtgröße, freiem Platz und Prozent
    frei. Wechseldatenträger und Netzlaufwerke werden ausgelassen.
.NOTES
    emha.app RMM-Skriptbibliothek - disk-usage-report
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

if ($null -eq $WarnPercent -or "$WarnPercent" -eq '') { $WarnPercent = 15 } else { $WarnPercent = [double]$WarnPercent }
if ($null -eq $ErrorPercent -or "$ErrorPercent" -eq '') { $ErrorPercent = 5 } else { $ErrorPercent = [double]$ErrorPercent }

try {
    $volumes = Get-Volume -ErrorAction Stop | Where-Object {
        $_.DriveLetter -and $_.DriveType -eq 'Fixed' -and $_.Size -gt 0
    } | Sort-Object DriveLetter

    if (-not $volumes) {
        Write-Output "ERGEBNIS: Keine lokalen Laufwerke gefunden"
        exit 1
    }

    $lines = New-Object System.Collections.Generic.List[string]
    $worst = 100.0
    foreach ($v in $volumes) {
        $sizeGB = [math]::Round($v.Size / 1GB, 1)
        $freeGB = [math]::Round($v.SizeRemaining / 1GB, 1)
        $pctFree = if ($v.Size -gt 0) { [math]::Round(($v.SizeRemaining / $v.Size) * 100, 1) } else { 0 }
        if ($pctFree -lt $worst) { $worst = $pctFree }
        $label = if ($v.FileSystemLabel) { " ($($v.FileSystemLabel))" } else { "" }
        $lines.Add("  $($v.DriveLetter):$label - $freeGB GB frei von $sizeGB GB ($pctFree % frei)")
    }

    $status = if ($worst -lt $ErrorPercent) { 2 } elseif ($worst -lt $WarnPercent) { 1 } else { 0 }
    $word = if ($status -eq 2) { "Kritisch" } elseif ($status -eq 1) { "Knapp" } else { "OK" }

Write-Output "ERGEBNIS: $word - knappstes Laufwerk $worst % frei"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $status
} catch {
    Write-Output "ERGEBNIS: Fehler beim Ermitteln der Laufwerke - $($_.Exception.Message)"
    exit 2
}
