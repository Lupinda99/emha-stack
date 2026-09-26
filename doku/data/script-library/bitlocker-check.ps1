#Requires -Version 5.1
<#
.SYNOPSIS
    Pruefskript: BitLocker schuetzt das Systemlaufwerk
.DESCRIPTION
    Fuer Checks (Exitcode 0 = in Ordnung). Anders als bitlocker-status (nur Bericht) ist ein
    ungeschuetztes Systemlaufwerk hier ein Fehler (2) - damit loest der Check einen Alarm aus.
    Ungeschuetzte feste Datenlaufwerke sind eine Warnung (1). Ohne BitLocker (Home-Edition, Server
    ohne Feature) ebenfalls Warnung: nicht pruefbar, kein Alarm.
.NOTES
    emha.app RMM-Skriptbibliothek - bitlocker-check
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

try {
    $volumes = @(Get-BitLockerVolume -ErrorAction Stop)
    $lines = New-Object System.Collections.Generic.List[string]
    $sysBad = $false
    $dataBad = New-Object System.Collections.Generic.List[string]
    foreach ($v in $volumes) {
        $lines.Add("  $($v.MountPoint) [$($v.VolumeType)]: $($v.VolumeStatus), $($v.EncryptionPercentage)% verschluesselt, Schutz $($v.ProtectionStatus)")
        $isSystem = $v.MountPoint -eq $env:SystemDrive -or [string]$v.VolumeType -eq 'OperatingSystem'
        if ($isSystem -and [string]$v.ProtectionStatus -ne 'On') { $sysBad = $true }
        elseif (-not $isSystem -and [string]$v.VolumeType -eq 'FixedData' -and [string]$v.ProtectionStatus -ne 'On') { $dataBad.Add($v.MountPoint) }
    }
    $status = if ($sysBad) { 2 } elseif ($dataBad.Count) { 1 } else { 0 }
    $summary = if ($sysBad) { "Systemlaufwerk $env:SystemDrive NICHT durch BitLocker geschuetzt" } elseif ($dataBad.Count) { "Datenlaufwerk(e) ungeschuetzt: $($dataBad -join ', ')" } else { 'BitLocker schuetzt alle festen Laufwerke' }
Write-Output "ERGEBNIS: $summary"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $status
} catch {
    Write-Output "ERGEBNIS: BitLocker nicht pruefbar (Windows-Edition ohne BitLocker?) - $($_.Exception.Message)"
    exit 1
}
