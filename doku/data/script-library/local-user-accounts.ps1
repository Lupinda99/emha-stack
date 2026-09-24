#Requires -Version 5.1
<#
.SYNOPSIS
    Lokale Benutzerkonten mit Status auflisten
.DESCRIPTION
    Get-LocalUser: Name, Enabled, LastLogon, PasswordRequired. Ein aktiviertes Konto ganz
    ohne Kennwortpflicht zählt als Warnung (klassischer Befund bei alten Gastkonten oder
    Testbenutzern).
.NOTES
    emha.app RMM-Skriptbibliothek - local-user-accounts
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

try {
    $users = Get-LocalUser -ErrorAction Stop | Sort-Object Name
    if (-not $users) {
        Write-Output "ERGEBNIS: Keine lokalen Benutzerkonten gefunden"
        exit 1
    }
    $lines = New-Object System.Collections.Generic.List[string]
    $riskAccounts = 0
    foreach ($u in $users) {
        $lastLogon = if ($u.LastLogon) { $u.LastLogon.ToString('yyyy-MM-dd') } else { 'nie' }
        $lines.Add("  $($u.Name): aktiv=$($u.Enabled), letzte Anmeldung=$lastLogon, Kennwort nötig=$($u.PasswordRequired)")
        if ($u.Enabled -and -not $u.PasswordRequired) { $riskAccounts++ }
    }
    $status = if ($riskAccounts -gt 0) { 1 } else { 0 }

Write-Output "ERGEBNIS: $(@($users).Count) lokale(s) Konto/Konten, $riskAccounts aktiv ohne Kennwortpflicht"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $status
} catch {
    Write-Output "ERGEBNIS: Fehler beim Lesen der Benutzerkonten - $($_.Exception.Message)"
    exit 2
}
