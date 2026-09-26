#Requires -Version 5.1
<#
.SYNOPSIS
    Pruefskript: letzte erfolgreiche Sicherung (Windows-Server-Sicherung, Veeam)
.DESCRIPTION
    Fuer Checks (Exitcode 0 = in Ordnung). Den Fehlschlag melden die Ereignis-Checks der Vorlage
    "Backup-Ueberwachung"; dieses Skript meldet, was kein Ereignis meldet: es lief gar nichts.
      - Windows-Server-Sicherung (Get-WBSummary), wenn ein Sicherungsplan eingerichtet ist:
        letzte erfolgreiche Sicherung aelter als $MaxAgeHours Stunden (Vorgabe 26) oder letzter
        Lauf mit Fehlercode = Fehler.
      - Veeam (Backup & Replication bzw. Veeam Agent): juengstes Ereignis 190 (Job beendet) im
        Protokoll "Veeam Backup" bzw. "Veeam Agent". Kein erfolgreiches innerhalb von
        $MaxAgeHours Stunden = Fehler; juengstes mit Stufe Fehler = Fehler, Warnung = Warnung.
    Kein Sicherungsprodukt erkannt: Warnung (1), kein Alarm.
.NOTES
    emha.app RMM-Skriptbibliothek - backup-status-check
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$MaxAge = 26
if ($MaxAgeHours -and ([string]$MaxAgeHours -match '^\d{1,4}$') -and [int]$MaxAgeHours -ge 1) { $MaxAge = [int]$MaxAgeHours }
$since = (Get-Date).AddHours(-$MaxAge)

try {
    $lines = New-Object System.Collections.Generic.List[string]
    $errors = New-Object System.Collections.Generic.List[string]
    $warnings = New-Object System.Collections.Generic.List[string]
    $found = 0

    # --- Windows-Server-Sicherung -------------------------------------------------------------------
    if (Get-Command -Name Get-WBSummary -ErrorAction SilentlyContinue) {
        $policy = $null
        try { $policy = Get-WBPolicy -ErrorAction Stop } catch { $policy = $null }
        if ($policy) {
            $found++
            $s = Get-WBSummary
            $lines.Add("  Windows-Server-Sicherung: letzte erfolgreich $($s.LastSuccessfulBackupTime), letzter Lauf $($s.LastBackupTime) (Ergebnis 0x$('{0:X}' -f [int]$s.LastBackupResultHR))")
            if (-not $s.LastSuccessfulBackupTime -or $s.LastSuccessfulBackupTime -lt $since) { $errors.Add("Windows-Server-Sicherung: letzte erfolgreiche Sicherung aelter als $MaxAge h") }
            elseif ($s.LastBackupResultHR -ne 0) { $errors.Add('Windows-Server-Sicherung: letzter Lauf fehlgeschlagen') }
        }
    }

    # --- Veeam ------------------------------------------------------------------------------------
    foreach ($log in @('Veeam Backup', 'Veeam Agent')) {
        $exists = Get-WinEvent -ListLog $log -ErrorAction SilentlyContinue
        if (-not $exists) { continue }
        $events = @(Get-WinEvent -FilterHashtable @{ LogName = $log; Id = 190 } -MaxEvents 50 -ErrorAction SilentlyContinue)
        if (-not $events.Count) { $lines.Add("  ${log}: noch kein Job-Ende protokolliert"); continue }
        $found++
        $latest = $events[0]
        $okRecent = @($events | Where-Object { $_.Level -eq 4 -and $_.TimeCreated -gt $since })
        $lines.Add("  ${log}: juengstes Job-Ende $($latest.TimeCreated.ToString('dd.MM. HH:mm')) Stufe $($latest.LevelDisplayName)")
        if ($latest.Level -le 2) { $errors.Add("${log}: letzter Job fehlgeschlagen") }
        elseif (-not $okRecent.Count -and $latest.Level -ne 3) { $errors.Add("${log}: kein erfolgreicher Job in $MaxAge h") }
        elseif ($latest.Level -eq 3) { $warnings.Add("${log}: letzter Job mit Warnung") }
    }

    if ($found -eq 0) { $warnings.Add('kein Sicherungsprodukt erkannt (Windows-Server-Sicherung ohne Plan, kein Veeam)') }
    $status = if ($errors.Count) { 2 } elseif ($warnings.Count) { 1 } else { 0 }
    $summary = if ($errors.Count) { $errors -join '; ' } elseif ($warnings.Count) { $warnings -join '; ' } else { "Sicherung innerhalb von $MaxAge h erfolgreich" }
Write-Output "ERGEBNIS: $summary"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
exit $status
} catch {
    Write-Output "ERGEBNIS: Fehler bei der Backup-Pruefung - $($_.Exception.Message)"
    exit 2
}
