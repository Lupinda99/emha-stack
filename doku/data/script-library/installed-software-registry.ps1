#Requires -Version 5.1
<#
.SYNOPSIS
    Installierte Software aus der Registry lesen
.DESCRIPTION
    Bewusst NICHT Win32_Product (löst bei jedem Aufruf eine MSI-Konsistenzprüfung aus und
    ist auf großen Systemen sehr langsam) - stattdessen die drei Uninstall-Zweige, wie es
    auch der Windows-Programme-und-Funktionen-Dialog tut. Einträge ohne Anzeigenamen
    (Patches, Hotfixes) werden ausgelassen.
.NOTES
    emha.app RMM-Skriptbibliothek - installed-software-registry
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

try {
    $paths = @(
        'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
    )
    $apps = Get-ItemProperty -Path $paths -ErrorAction SilentlyContinue |
        Where-Object { $_.DisplayName -and -not $_.SystemComponent } |
        Select-Object DisplayName, DisplayVersion, Publisher -Unique |
        Sort-Object DisplayName

    $lines = $apps | ForEach-Object { "  $($_.DisplayName) $($_.DisplayVersion) - $($_.Publisher)" }

Write-Output "ERGEBNIS: $(@($apps).Count) installierte Programme gefunden"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit 0
} catch {
    Write-Output "ERGEBNIS: Fehler beim Lesen der installierten Software - $($_.Exception.Message)"
    exit 2
}
