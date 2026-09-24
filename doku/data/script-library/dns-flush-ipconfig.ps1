#Requires -Version 5.1
<#
.SYNOPSIS
    Netzwerkkonfiguration melden, DNS-Cache optional leeren
.DESCRIPTION
    Get-NetIPConfiguration für jeden aktiven Adapter (IP, Gateway, DNS-Server). Mit
    $Apply = $true wird zusätzlich Clear-DnsClientCache ausgeführt (entspricht
    ipconfig /flushdns) - unkritisch, aber als Änderung trotzdem hinter dem Parameter.
.NOTES
    emha.app RMM-Skriptbibliothek - dns-flush-ipconfig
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
    $configs = Get-NetIPConfiguration -ErrorAction Stop | Where-Object { $_.NetAdapter.Status -eq 'Up' }
    $lines = New-Object System.Collections.Generic.List[string]
    foreach ($c in $configs) {
        $ips = ($c.IPv4Address | ForEach-Object { $_.IPAddress }) -join ', '
        $gw = if ($c.IPv4DefaultGateway) { $c.IPv4DefaultGateway.NextHop } else { '-' }
        $dns = ($c.DNSServer | Where-Object { $_.AddressFamily -eq 2 } | ForEach-Object { $_.ServerAddresses }) -join ', '
        $lines.Add("  $($c.InterfaceAlias): IP $ips, Gateway $gw, DNS $dns")
    }
    if ($lines.Count -eq 0) { $lines.Add("  kein aktiver Adapter mit IPv4-Konfiguration") }

    if ($Apply) {
        Clear-DnsClientCache -ErrorAction Stop
        $lines.Add("  DNS-Resolver-Cache geleert")
    }
    $status = if ($configs.Count -eq 0) { 1 } else { 0 }

Write-Output "ERGEBNIS: $(@($configs).Count) aktive(r) Adapter$(if ($Apply) { ", DNS-Cache geleert" })"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $status
} catch {
    Write-Output "ERGEBNIS: Fehler beim Lesen der Netzwerkkonfiguration - $($_.Exception.Message)"
    exit 2
}
