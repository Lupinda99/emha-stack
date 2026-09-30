#Requires -Version 5.1
<#
.SYNOPSIS
    Datensicherung ueberwachen: Veeam Backup & Replication, Veeam Agent for Windows,
    Windows-Server-Sicherung (strukturiert, fuer die Backup-Ueberwachung des Servers)
.DESCRIPTION
    Nur lesend. Liefert je Sicherungsjob eine Zeile "EMHA-BACKUP {json}" mit den Laeufen der
    letzten 30 Tage (hoechstens 14 je Job). Der Server (lib/backup-parse.js) wertet die Zeilen aus,
    fuehrt den Verlauf, die Ampel und die Alarme.
      - Veeam Backup & Replication: PowerShell-Modul (Get-VBRJob, Get-VBRBackupSession); ist es
        nicht ladbar, das Ereignisprotokoll "Veeam Backup" (Quelle Veeam MP, Ereignis 190).
      - Veeam Agent for Windows: Ereignisprotokoll "Veeam Agent" (110 Start, 190 Ende).
      - Windows-Server-Sicherung: Get-WBSummary und Get-WBJob -Previous; sonst das Protokoll
        Microsoft-Windows-Backup.
    Fehlt ein Produkt, steht es als "not_installed" im Kopf - kein Fehler.
.NOTES
    emha.app RMM-Skriptbibliothek - backup-monitor
    Keine Parameter: nichts von aussen gelangt in einen Befehl. Zeiten als Unix-Sekunden (UTC).
    Exit 0 = OK, 1 = Warnung, 2 = Fehler. Ueber Erfolg oder Fehler der Sicherungen entscheidet der
    Server; das Skript endet mit 0, wenn die Ausgabe steht (auch ohne Sicherungsprodukt), 1, wenn
    ein Produkt nicht lesbar war, und 2 nur, wenn es selbst scheitert.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Marker = 'EMHA-BACKUP '
$Since = (Get-Date).AddDays(-30)
# Der Agent speichert hoechstens 16 KB Ausgabe - die Laeufe je Job richten sich nach der Jobzahl.
$Budget = 12500

function Txt([object]$Value, [int]$Max) {
    if ($null -eq $Value) { return '' }
    $s = ([string]$Value) -replace '[\r\n\t]+', ' '
    $s = $s.Trim()
    if ($s.Length -gt $Max) { $s = $s.Substring(0, $Max) }
    return $s
}

function Unix([object]$Value) {
    if ($null -eq $Value) { return $null }
    try { $t = [datetime]$Value } catch { return $null }
    if ($t.Year -lt 2000 -or $t.Year -gt 2100) { return $null }
    try { return [DateTimeOffset]::new($t.ToUniversalTime()).ToUnixTimeSeconds() } catch { return $null }
}

function Emit([object]$Obj) {
    Write-Output ($Marker + ($Obj | ConvertTo-Json -Compress -Depth 6))
}

# Ereignisse eines Veeam-Protokolls zu Jobs gruppieren. Der Jobname steht im Meldungstext in
# Anfuehrungszeichen ("Backup job 'Server' finished with Success."). 110 = Start, 190 = Ende.
function Get-EventJobs([string]$Log, [string]$Fallback) {
    $jobs = @{}
    $events = @()
    try { $events = @(Get-WinEvent -FilterHashtable @{ LogName = $Log; Id = 110, 190; StartTime = $Since } -MaxEvents 600 -ErrorAction SilentlyContinue) } catch { $events = @() }
    $starts = @{}
    foreach ($e in ($events | Sort-Object TimeCreated)) {
        $msg = Txt $e.Message 240
        $name = $Fallback
        if ($msg -match '[''"]([^''"]{1,120})[''"]') { $name = $Matches[1] }
        if ($e.Id -eq 110) { $starts[$name] = $e.TimeCreated; continue }
        if (-not $jobs.ContainsKey($name)) { $jobs[$name] = New-Object System.Collections.Generic.List[object] }
        $start = $null
        if ($starts.ContainsKey($name) -and $starts[$name] -le $e.TimeCreated) { $start = $starts[$name]; $starts.Remove($name) }
        $run = @{ e = (Unix $e.TimeCreated); l = [int]$e.Level; m = $msg }
        if ($start) { $run.s = Unix $start } else { $run.s = $run.e }
        $jobs[$name].Insert(0, $run)
    }
    return $jobs
}

try {
    $jobs = New-Object System.Collections.Generic.List[object]

    # --- Veeam Backup & Replication ---------------------------------------------------------------
    $vbr = [ordered]@{ state = 'not_installed'; detail = '' }
    $vbrService = Get-Service -Name 'VeeamBackupSvc' -ErrorAction SilentlyContinue
    $vbrLog = $null
    try { $vbrLog = Get-WinEvent -ListLog 'Veeam Backup' -ErrorAction SilentlyContinue } catch { $vbrLog = $null }
    if ($vbrService -or $vbrLog) {
        $vbr.state = 'ok'
        $loaded = $false
        try { Import-Module Veeam.Backup.PowerShell -ErrorAction Stop -WarningAction SilentlyContinue -DisableNameChecking; $loaded = $true } catch {
            try { Add-PSSnapin VeeamPSSnapIn -ErrorAction Stop; $loaded = $true } catch { $loaded = $false }
        }
        if ($loaded) {
            try {
                $sessions = @()
                try { $sessions = @(Get-VBRBackupSession | Where-Object { $_.CreationTime -gt $Since }) } catch { $vbr.detail = 'Sitzungen nicht lesbar: ' + (Txt $_.Exception.Message 160) }
                foreach ($job in @(Get-VBRJob -WarningAction SilentlyContinue)) {
                    $target = ''
                    try { $target = Txt $job.GetTargetRepository().Name 160 } catch { $target = '' }
                    $nextRaw = ''
                    try { $nextRaw = Txt $job.ScheduleOptions.NextRun 60 } catch { $nextRaw = '' }
                    $next = $null
                    $parsed = [datetime]::MinValue
                    if ($nextRaw -and [datetime]::TryParse($nextRaw, [ref]$parsed)) { $next = Unix $parsed }
                    $enabled = $null
                    try { $enabled = [bool]$job.IsScheduleEnabled } catch { $enabled = $null }
                    $runs = New-Object System.Collections.Generic.List[object]
                    foreach ($s in @($sessions | Where-Object { $_.JobId -eq $job.Id } | Sort-Object CreationTime -Descending | Select-Object -First 14)) {
                        $size = $null
                        try { $size = [int64]$s.BackupStats.BackupSize } catch { $size = $null }
                        $runs.Add(@{ s = (Unix $s.CreationTime); e = (Unix $s.EndTime); r = [string]$s.Result; st = [string]$s.State; b = $size })
                    }
                    if (-not $runs.Count) {
                        try {
                            $last = $job.FindLastSession()
                            if ($last) { $runs.Add(@{ s = (Unix $last.CreationTime); e = (Unix $last.EndTime); r = [string]$last.Result; st = [string]$last.State }) }
                        } catch { }
                    }
                    $jobs.Add(@{ k = 'job'; p = 'veeam_br'; n = (Txt $job.Name 160); t = [string]$job.JobType; tg = $target; nx = $next; nxr = $nextRaw; en = $enabled; runs = $runs.ToArray() })
                }
            } catch {
                $vbr.state = 'error'
                $vbr.detail = Txt $_.Exception.Message 200
            }
        } else {
            $vbr.detail = 'PowerShell-Modul nicht ladbar - Auswertung ueber das Ereignisprotokoll'
            if ($vbrLog) {
                $byName = Get-EventJobs 'Veeam Backup' 'Veeam Backup'
                foreach ($name in $byName.Keys) { $jobs.Add(@{ k = 'job'; p = 'veeam_br'; n = (Txt $name 160); t = ''; tg = ''; runs = $byName[$name].ToArray() }) }
            }
        }
    }

    # --- Veeam Agent for Windows -----------------------------------------------------------------
    $vaw = [ordered]@{ state = 'not_installed'; detail = '' }
    $vawService = Get-Service -Name 'VeeamEndpointBackupSvc' -ErrorAction SilentlyContinue
    $vawLog = $null
    try { $vawLog = Get-WinEvent -ListLog 'Veeam Agent' -ErrorAction SilentlyContinue } catch { $vawLog = $null }
    if ($vawService -or $vawLog) {
        $vaw.state = 'ok'
        if ($vawLog) {
            $byName = Get-EventJobs 'Veeam Agent' 'Veeam Agent'
            foreach ($name in $byName.Keys) { $jobs.Add(@{ k = 'job'; p = 'veeam_agent'; n = (Txt $name 160); t = 'EndpointBackup'; tg = ''; runs = $byName[$name].ToArray() }) }
        } else {
            $vaw.detail = 'Ereignisprotokoll "Veeam Agent" fehlt'
        }
    }

    # --- Windows-Server-Sicherung -----------------------------------------------------------------
    $wsb = [ordered]@{ state = 'not_installed'; detail = '' }
    if (Get-Command -Name Get-WBSummary -ErrorAction SilentlyContinue) {
        $policy = $null
        try { $policy = Get-WBPolicy -ErrorAction Stop } catch { $policy = $null }
        if (-not $policy) {
            $wsb.state = 'not_configured'
        } else {
            $wsb.state = 'ok'
            try {
                $sum = Get-WBSummary
                $runs = @()
                try {
                    $runs = @(Get-WBJob -Previous 14 -ErrorAction Stop | ForEach-Object {
                        @{ s = (Unix $_.StartTime); e = (Unix $_.EndTime); hr = [int64]$_.HResult; m = (Txt $_.ErrorDescription 200) }
                    })
                } catch {
                    $runs = @(Get-WinEvent -FilterHashtable @{ LogName = 'Microsoft-Windows-Backup'; Id = 4, 5, 9, 14, 17, 19, 20, 49, 50, 517, 521, 546, 561; StartTime = $Since } -MaxEvents 40 -ErrorAction SilentlyContinue | ForEach-Object {
                        @{ s = (Unix $_.TimeCreated); l = [int]$_.Level; id = [int]$_.Id; m = (Txt $_.Message 200) }
                    })
                }
                $jobs.Add(@{ k = 'job'; p = 'wsb'; n = 'Windows-Server-Sicherung'; t = 'Zeitplan'; tg = (Txt $sum.LastBackupTarget 160); nx = (Unix $sum.NextBackupTime)
                    ls = (Unix $sum.LastSuccessfulBackupTime); lr = (Unix $sum.LastBackupTime); hr = [int64]$sum.LastBackupResultHR; runs = $runs })
            } catch {
                $wsb.state = 'error'
                $wsb.detail = Txt $_.Exception.Message 200
            }
        }
    }

    # Laeufe je Job kuerzen, damit alles in die Ausgabe passt (mindestens 3, hoechstens 14).
    $cap = [Math]::Max(3, [Math]::Min(14, [Math]::Floor($Budget / [Math]::Max(1, $jobs.Count) / 90)))
    $failedProducts = @(@($vbr, $vaw, $wsb) | Where-Object { $_.state -eq 'error' }).Count
    Write-Output "ERGEBNIS: $($jobs.Count) Sicherungsjob(s) gelesen - Veeam B&R: $($vbr.state), Veeam Agent: $($vaw.state), Windows-Server-Sicherung: $($wsb.state)"
    Emit ([ordered]@{ k = 'hdr'; v = 1; host = $env:COMPUTERNAME; at = (Unix (Get-Date)); tz = [TimeZoneInfo]::Local.Id; cap = $cap
        products = [ordered]@{ veeam_br = $vbr; veeam_agent = $vaw; wsb = $wsb } })
    foreach ($j in $jobs) {
        $all = @($j.runs)
        if ($all.Count -gt $cap) { $j.runs = @($all[0..($cap - 1)]) } else { $j.runs = $all }
        Emit $j
    }
    Emit ([ordered]@{ k = 'end'; jobs = $jobs.Count })
    if ($failedProducts) { exit 1 }
    exit 0
} catch {
    Write-Output "ERGEBNIS: Fehler bei der Backup-Abfrage - $($_.Exception.Message)"
    Emit ([ordered]@{ k = 'err'; m = (Txt $_.Exception.Message 300) })
    exit 2
}
