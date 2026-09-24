#Requires -Version 5.1
<#
.SYNOPSIS
    Mitglieder der lokalen Administratorengruppe auflisten
.DESCRIPTION
    Get-LocalGroupMember auf der (sprachunabhängig über die SID S-1-5-32-544
    angesprochenen) Administratorengruppe. Fällt auf 'net localgroup' zurück, falls das
    Cmdlet fehlt (Server-Core-Minimalinstallationen).
.NOTES
    emha.app RMM-Skriptbibliothek - local-admins-list
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

try {
    $members = $null
    try {
        $members = Get-LocalGroupMember -SID 'S-1-5-32-544' -ErrorAction Stop
    } catch {
        $raw = & net localgroup Administratoren 2>$null
        if (-not $raw) { $raw = & net localgroup Administrators 2>$null }
        $members = ($raw | Select-Object -Skip 6 | Where-Object { $_ -and $_ -notmatch '^-+$' -and $_ -notmatch 'Der Befehl' }) |
            ForEach-Object { [pscustomobject]@{ Name = $_.Trim(); ObjectClass = 'unbekannt' } }
    }
    if (-not $members) {
        Write-Output "ERGEBNIS: Warnung - Mitgliederliste konnte nicht gelesen werden"
        exit 1
    }
    $lines = $members | ForEach-Object { "  $($_.Name) ($($_.ObjectClass))" }

Write-Output "ERGEBNIS: $(@($members).Count) Mitglied(er) in der lokalen Administratorengruppe"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit 0
} catch {
    Write-Output "ERGEBNIS: Fehler beim Lesen der Gruppenmitglieder - $($_.Exception.Message)"
    exit 2
}
