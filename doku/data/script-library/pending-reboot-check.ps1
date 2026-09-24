#Requires -Version 5.1
<#
.SYNOPSIS
    Prüfen, ob ein Neustart aussteht
.DESCRIPTION
    Prüft vier bekannte Registry-Fundstellen: Component-Based Servicing RebootPending,
    Windows Update RebootRequired, PendingFileRenameOperations und einen ausstehenden
    Computernamen-Wechsel (ActiveComputerName vs. ComputerName).
.NOTES
    emha.app RMM-Skriptbibliothek - pending-reboot-check
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

try {
    $reasons = New-Object System.Collections.Generic.List[string]

    if (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending') {
        $reasons.Add('Component-Based Servicing (CBS)')
    }
    if (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired') {
        $reasons.Add('Windows Update')
    }
    $pfro = Get-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' -Name PendingFileRenameOperations -ErrorAction SilentlyContinue
    if ($pfro -and $pfro.PendingFileRenameOperations) {
        $reasons.Add('ausstehende Dateiumbenennungen')
    }
    try {
        $active = (Get-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\ComputerName\ActiveComputerName' -Name ComputerName -ErrorAction Stop).ComputerName
        $pending = (Get-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\ComputerName\ComputerName' -Name ComputerName -ErrorAction Stop).ComputerName
        if ($active -ne $pending) { $reasons.Add('Computername-/Domänenwechsel') }
    } catch { }

    $lines = if ($reasons.Count -gt 0) { $reasons | ForEach-Object { "  - $_" } } else { @("  keiner der geprüften Gründe liegt vor") }

Write-Output "ERGEBNIS: $(if ($reasons.Count -gt 0) { "Neustart ausstehend ($($reasons.Count) Grund/Gründe)" } else { "kein Neustart ausstehend" })"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $(if ($reasons.Count -gt 0) { 1 } else { 0 })
} catch {
    Write-Output "ERGEBNIS: Fehler bei der Prüfung - $($_.Exception.Message)"
    exit 2
}
