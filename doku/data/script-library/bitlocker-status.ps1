#Requires -Version 5.1
<#
.SYNOPSIS
    BitLocker-Verschlüsselungsstatus melden
.DESCRIPTION
    Get-BitLockerVolume je Laufwerk: VolumeStatus, EncryptionPercentage,
    ProtectionStatus. Das Systemlaufwerk ohne aktive Verschlüsselung zählt als Warnung,
    ein Gerät ganz ohne BitLocker-Cmdlet (Home-Edition) als Hinweis, nicht als Fehler.
.NOTES
    emha.app RMM-Skriptbibliothek - bitlocker-status
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

try {
    $volumes = Get-BitLockerVolume -ErrorAction Stop
    if (-not $volumes) {
        Write-Output "ERGEBNIS: Keine BitLocker-fähigen Laufwerke gefunden"
        exit 1
    }
    $lines = New-Object System.Collections.Generic.List[string]
    $sysUnprotected = $false
    foreach ($v in $volumes) {
        $lines.Add("  $($v.MountPoint): $($v.VolumeStatus), $($v.EncryptionPercentage)% verschlüsselt, Schutz $($v.ProtectionStatus)")
        if ($v.MountPoint -eq $env:SystemDrive -and $v.ProtectionStatus -ne 'On') { $sysUnprotected = $true }
    }
    $status = if ($sysUnprotected) { 1 } else { 0 }

Write-Output "ERGEBNIS: $(if ($sysUnprotected) { "Systemlaufwerk NICHT durch BitLocker geschützt" } else { "alle geprüften Laufwerke geschützt" })"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $status
} catch {
    Write-Output "ERGEBNIS: BitLocker-Cmdlet nicht verfügbar (Windows-Edition ohne BitLocker?) - $($_.Exception.Message)"
    exit 1
}
