#Requires -Version 5.1
<#
.SYNOPSIS
    Alle Netzwerkadapter mit Status auflisten
.DESCRIPTION
    Get-NetAdapter: Name, Status (Up/Disconnected/Disabled), Verbindungsgeschwindigkeit,
    MAC-Adresse. Deaktivierte Adapter zählen nicht als Warnung, getrennte physische
    Adapter (kein virtueller/Tunnel-Adapter) schon.
.NOTES
    emha.app RMM-Skriptbibliothek - network-adapter-overview
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

try {
    $adapters = Get-NetAdapter -ErrorAction Stop | Sort-Object ifIndex
    if (-not $adapters) {
        Write-Output "ERGEBNIS: Keine Netzwerkadapter gefunden"
        exit 1
    }
    $lines = New-Object System.Collections.Generic.List[string]
    $downPhysical = 0
    foreach ($a in $adapters) {
        $lines.Add("  $($a.Name) [$($a.InterfaceDescription)]: $($a.Status), $($a.LinkSpeed), MAC $($a.MacAddress)")
        if ($a.Status -eq 'Disconnected' -and $a.Virtual -eq $false) { $downPhysical++ }
    }
    $status = if ($downPhysical -gt 0) { 1 } else { 0 }

Write-Output "ERGEBNIS: $(@($adapters).Count) Adapter, $downPhysical getrennte(r) physische(r) Adapter"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $status
} catch {
    Write-Output "ERGEBNIS: Fehler beim Lesen der Netzwerkadapter - $($_.Exception.Message)"
    exit 2
}
