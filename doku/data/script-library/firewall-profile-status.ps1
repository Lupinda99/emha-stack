#Requires -Version 5.1
<#
.SYNOPSIS
    Status der drei Windows-Firewall-Profile melden
.DESCRIPTION
    Get-NetFirewallProfile für Domain/Private/Public: Enabled und
    DefaultInboundAction. Ein deaktiviertes Profil zählt als Fehler, ein Profil mit
    Standardaktion 'Allow' eingehend als Warnung.
.NOTES
    emha.app RMM-Skriptbibliothek - firewall-profile-status
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

try {
    $profiles = Get-NetFirewallProfile -ErrorAction Stop
    $lines = New-Object System.Collections.Generic.List[string]
    $off = 0
    $openInbound = 0
    foreach ($p in $profiles) {
        $lines.Add("  $($p.Name): aktiv=$($p.Enabled), eingehend Standard=$($p.DefaultInboundAction)")
        if (-not $p.Enabled) { $off++ }
        if ($p.DefaultInboundAction -eq 'Allow') { $openInbound++ }
    }
    $status = if ($off -gt 0) { 2 } elseif ($openInbound -gt 0) { 1 } else { 0 }

Write-Output "ERGEBNIS: $(if ($off -gt 0) { "$off Profil(e) deaktiviert" } elseif ($openInbound -gt 0) { "$openInbound Profil(e) mit offener Standardregel" } else { "alle Profile aktiv, eingehend blockiert" })"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $status
} catch {
    Write-Output "ERGEBNIS: Fehler beim Lesen der Firewall-Profile - $($_.Exception.Message)"
    exit 2
}
