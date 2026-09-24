#Requires -Version 5.1
<#
.SYNOPSIS
    Aktives Energieschema und Ruhezustandszeiten melden
.DESCRIPTION
    powercfg /getactivescheme und powercfg /query für den aktiven Plan (Text geparst -
    powercfg hat kein sauberes strukturiertes Ausgabeformat). Server ohne Akku melden
    die Akku-Spalte als 'kein Akku'.
.NOTES
    emha.app RMM-Skriptbibliothek - power-settings-report
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

try {
    $active = & powercfg /getactivescheme 2>$null
    $activeName = ($active -join ' ') -replace '.*\(([^)]+)\).*', '$1'
    $lines = New-Object System.Collections.Generic.List[string]
    $lines.Add("  aktives Schema: $activeName")

    $hasBattery = [bool](Get-CimInstance -ClassName Win32_Battery -ErrorAction SilentlyContinue)
    $query = & powercfg /query 2>$null
    function Get-SettingMinutes($lines, $pattern) {
        $idx = ($lines | Select-String -Pattern $pattern -SimpleMatch:$false).LineNumber
        if (-not $idx) { return $null }
        $block = $lines[($idx[0])..([math]::Min($idx[0] + 4, $lines.Count - 1))]
        $acLine = $block | Where-Object { $_ -match 'Aktueller Netzbetrieb|Current AC' } | Select-Object -First 1
        if (-not $acLine) { return $null }
        $hex = ($acLine -split ':')[-1].Trim()
        try { return [convert]::ToInt32($hex, 16) / 60 } catch { return $null }
    }
    $displayOff = Get-SettingMinutes $query 'Anzeige ausschalten|Turn off display'
    $sleepAfter = Get-SettingMinutes $query 'Standbyzeit|Sleep after'
    if ($null -ne $displayOff) { $lines.Add("  Bildschirm aus nach (Netzbetrieb): $displayOff Minute(n)") }
    if ($null -ne $sleepAfter) { $lines.Add("  Ruhezustand nach (Netzbetrieb): $sleepAfter Minute(n)") }
    $lines.Add("  Akku vorhanden: $hasBattery")

Write-Output "ERGEBNIS: aktives Energieschema: $activeName"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit 0
} catch {
    Write-Output "ERGEBNIS: Fehler beim Lesen der Energieeinstellungen - $($_.Exception.Message)"
    exit 2
}
