#Requires -Version 5.1
<#
.SYNOPSIS
    Windows-Update-Status auslesen
.DESCRIPTION
    Nutzt die COM-Session (Microsoft.Update.Session) statt eines Moduls - läuft ohne
    zusätzliche Installation auf jedem Windows. Liest die letzten Einträge des
    Update-Verlaufs, meldet Datum/Ergebnis des jüngsten erfolgreichen Eintrags.
.NOTES
    emha.app RMM-Skriptbibliothek - windows-update-status
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

if ($null -eq $WarnAfterDays -or "$WarnAfterDays" -eq '') { $WarnAfterDays = 45 } else { $WarnAfterDays = [double]$WarnAfterDays }

try {
    $session = New-Object -ComObject Microsoft.Update.Session
    $searcher = $session.CreateUpdateSearcher()
    $count = $searcher.GetTotalHistoryCount()
    if ($count -eq 0) {
        Write-Output "ERGEBNIS: Kein Update-Verlauf vorhanden"
        exit 1
    }
    $take = [math]::Min($count, 50)
    $history = $searcher.QueryHistory(0, $take)

    $lastSuccess = $null
    $failedRecent = 0
    foreach ($h in $history) {
        if ($h.ResultCode -eq 2 -and -not $lastSuccess) { $lastSuccess = $h.Date }
        if ($h.ResultCode -ge 4 -and $h.Date -gt (Get-Date).AddDays(-30)) { $failedRecent++ }
    }

    $lines = New-Object System.Collections.Generic.List[string]
    $daysSince = if ($lastSuccess) { [math]::Round(((Get-Date) - $lastSuccess).TotalDays) } else { -1 }
    if ($lastSuccess) {
        $lines.Add("  letztes erfolgreiches Update: $($lastSuccess.ToString('yyyy-MM-dd')) (vor $daysSince Tag(en))")
    } else {
        $lines.Add("  kein erfolgreicher Eintrag in den letzten $take Verlaufseinträgen")
    }
    $lines.Add("  fehlgeschlagene Installationen (30 Tage): $failedRecent")

    $status = if ($daysSince -lt 0 -or $daysSince -gt ($WarnAfterDays * 2)) { 2 } elseif ($daysSince -gt $WarnAfterDays -or $failedRecent -gt 0) { 1 } else { 0 }

Write-Output "ERGEBNIS: $(if ($lastSuccess) { "letztes Update vor $daysSince Tagen" } else { "kein erfolgreiches Update gefunden" })"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $status
} catch {
    Write-Output "ERGEBNIS: Fehler beim Lesen des Update-Verlaufs - $($_.Exception.Message)"
    exit 2
}
