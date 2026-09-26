#Requires -Version 5.1
<#
.SYNOPSIS
    Beweis-Snapshot fuer einen Sicherheitsvorfall (nur lesen)
.DESCRIPTION
    Haelt den Zustand des Geraets fest, bevor jemand aufraeumt:
      - angemeldete Benutzer (Sitzungen) und verbundene Freigabe-Sitzungen (SMB)
      - Netzwerkverbindungen (hergestellt und abgehend) mit Prozess und Pfad
      - Autostart: Run-Schluessel, zuletzt angelegte/geaenderte geplante Aufgaben, neu
        installierte Dienste (Ereignis 7045, 7 Tage)
      - Schattenkopien (Ransomware loescht sie gern) und Defender-Erkennungen der letzten 7 Tage
      - Hinweise auf Massenverschluesselung: in den letzten $Minutes Minuten geaenderte Dateien in
        den Benutzerprofilen (Stichprobe, nach Endung gezaehlt) und typische Erpresserschreiben
    Die Prozessliste mit Pfaden und die Ereignisse holt der Vorfall-Modus zusaetzlich ueber die
    Werkzeuge des Agenten. Aendert nichts am System.
.NOTES
    emha.app RMM-Skriptbibliothek - incident-snapshot
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Exit 1 heisst hier: Auffaelligkeiten gefunden (Erpresserschreiben, Defender-Erkennung, keine
    Schattenkopien, viele geaenderte Dateien) - im Vorfall ein Befund, kein Skriptfehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$MinutesBack = 60
if ($Minutes -and ([string]$Minutes -match '^\d{1,4}$') -and [int]$Minutes -ge 5 -and [int]$Minutes -le 1440) { $MinutesBack = [int]$Minutes }
$MaxFiles = 20000
$ScanSeconds = 25

function Cut([string]$Text, [int]$Max = 160) {
    if ($null -eq $Text) { return '' }
    $t = $Text -replace '\s+', ' '
    if ($t.Length -gt $Max) { return $t.Substring(0, $Max) + '...' }
    return $t
}

try {
    $out = New-Object System.Collections.Generic.List[string]
    $flags = New-Object System.Collections.Generic.List[string]

    # --- Sitzungen -----------------------------------------------------------------------------
    $out.Add('Angemeldete Benutzer:')
    $sessions = @()
    try { $sessions = @(& quser 2>$null | Select-Object -Skip 1) } catch { $sessions = @() }
    if ($sessions.Count) { $sessions | Select-Object -First 20 | ForEach-Object { $out.Add("  $(Cut $_)") } }
    else { $cs = Get-CimInstance Win32_ComputerSystem; $out.Add("  $(if ($cs.UserName) { $cs.UserName } else { 'niemand an der Konsole' })") }
    try {
        $smb = @(Get-SmbSession -ErrorAction Stop)
        $out.Add("Freigabe-Sitzungen (SMB): $($smb.Count)")
        $smb | Select-Object -First 20 | ForEach-Object { $out.Add("  $($_.ClientUserName) von $($_.ClientComputerName), $($_.NumOpens) offene Dateien") }
    } catch { $out.Add('Freigabe-Sitzungen (SMB): nicht lesbar') }

    # --- Netzwerk ------------------------------------------------------------------------------
    $procs = @{}
    Get-CimInstance Win32_Process | ForEach-Object { $procs[[int]$_.ProcessId] = $_ }
    $conns = @(Get-NetTCPConnection -State Established, SynSent -ErrorAction SilentlyContinue |
        Where-Object { $_.RemoteAddress -notin @('127.0.0.1', '::1') })
    $out.Add("Netzwerkverbindungen: $($conns.Count) (hergestellt/abgehend, ohne lokal)")
    $conns | Sort-Object RemoteAddress | Select-Object -First 60 | ForEach-Object {
        $p = $procs[[int]$_.OwningProcess]
        $out.Add("  $($_.State) $($_.LocalPort) -> $($_.RemoteAddress):$($_.RemotePort)  $(if ($p) { "$($p.Name) [$($_.OwningProcess)] $(Cut $p.ExecutablePath 90)" } else { "PID $($_.OwningProcess)" })")
    }

    # --- Autostart -----------------------------------------------------------------------------
    $out.Add('Autostart (Run-Schluessel):')
    foreach ($key in @('HKLM:\Software\Microsoft\Windows\CurrentVersion\Run', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\RunOnce',
                      'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run')) {
        $item = Get-ItemProperty -Path $key -ErrorAction SilentlyContinue
        if (-not $item) { continue }
        $item.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' } | ForEach-Object { $out.Add("  $($key -replace '^HKLM:\\Software\\', ''): $($_.Name) = $(Cut ([string]$_.Value) 120)") }
    }
    $since = (Get-Date).AddDays(-7)
    $tasks = @(Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { $_.TaskPath -notlike '\Microsoft\*' } | ForEach-Object {
        $d = $null; try { if ($_.Date) { $d = [datetime]$_.Date } } catch { }
        [pscustomobject]@{ Name = "$($_.TaskPath)$($_.TaskName)"; Date = $d; Action = (($_.Actions | ForEach-Object { "$($_.Execute) $($_.Arguments)" }) -join '; ') }
    } | Where-Object { -not $_.Date -or $_.Date -gt $since })
    $out.Add("Geplante Aufgaben ausserhalb \Microsoft\ (neu oder ohne Datum): $($tasks.Count)")
    $tasks | Select-Object -First 15 | ForEach-Object { $out.Add("  $(Cut $_.Name 60): $(Cut $_.Action 100)") }
    $svcEvents = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = 7045; StartTime = $since } -MaxEvents 20 -ErrorAction SilentlyContinue)
    $out.Add("Neu installierte Dienste (7 Tage): $($svcEvents.Count)")
    $svcEvents | ForEach-Object { $out.Add("  $($_.TimeCreated.ToString('dd.MM. HH:mm')) $(Cut $_.Message 140)") }

    # --- Schattenkopien und Defender --------------------------------------------------------------
    $shadows = @(Get-CimInstance Win32_ShadowCopy -ErrorAction SilentlyContinue)
    $out.Add("Schattenkopien: $($shadows.Count)")
    if ($shadows.Count -eq 0) { $flags.Add('keine Schattenkopien') }
    try {
        $det = @(Get-MpThreatDetection -ErrorAction Stop | Where-Object { $_.InitialDetectionTime -gt $since } | Sort-Object InitialDetectionTime -Descending)
        $out.Add("Defender-Erkennungen (7 Tage): $($det.Count)")
        $names = @{}
        foreach ($t in (Get-MpThreat -ErrorAction SilentlyContinue)) { $names[[string]$t.ThreatID] = $t.ThreatName }
        $det | Select-Object -First 15 | ForEach-Object {
            $out.Add("  $($_.InitialDetectionTime.ToString('dd.MM. HH:mm')) $($names[[string]$_.ThreatID]) Aktion ok: $($_.ActionSuccess) $(Cut (($_.Resources | Select-Object -First 1) -join '') 90)")
        }
        if ($det.Count) { $flags.Add("$($det.Count) Defender-Erkennungen") }
    } catch { $out.Add('Defender-Erkennungen: nicht lesbar (anderer Virenschutz?)') }

    # --- Massenaenderung in den Benutzerprofilen (Stichprobe) -------------------------------------
    $cut = (Get-Date).AddMinutes(-$MinutesBack)
    $watch = [System.Diagnostics.Stopwatch]::StartNew()
    $seen = 0; $changed = 0
    $ext = @{}
    $notes = New-Object System.Collections.Generic.List[string]
    $noteRe = '(?i)(readme|decrypt|restore|recover|how.?to|help).*(files|decrypt|restore|recover)|\.(locked|encrypted|crypt|enc)$'
    $root = Join-Path $env:SystemDrive 'Users'
    $stack = New-Object System.Collections.Generic.Stack[string]
    $stack.Push($root)
    while ($stack.Count -gt 0 -and $seen -lt $MaxFiles -and $watch.Elapsed.TotalSeconds -lt $ScanSeconds) {
        $dir = $stack.Pop()
        try {
            foreach ($d in [System.IO.Directory]::EnumerateDirectories($dir)) {
                if (([System.IO.File]::GetAttributes($d) -band [System.IO.FileAttributes]::ReparsePoint) -eq 0) { $stack.Push($d) }
            }
            foreach ($f in [System.IO.Directory]::EnumerateFiles($dir)) {
                $seen++
                $info = New-Object System.IO.FileInfo $f
                if ($info.LastWriteTime -gt $cut) {
                    $changed++
                    $e = $info.Extension.ToLowerInvariant(); if (-not $e) { $e = '(ohne)' }
                    $ext[$e] = 1 + [int]$ext[$e]
                }
                if ($notes.Count -lt 10 -and $info.Name -match $noteRe) { $notes.Add($f) }
                if ($seen -ge $MaxFiles) { break }
            }
        } catch { }
    }
    $out.Add("Dateien in den Benutzerprofilen: $seen geprueft$(if ($seen -ge $MaxFiles -or $watch.Elapsed.TotalSeconds -ge $ScanSeconds) { ' (Stichprobe, abgebrochen)' }), $changed in den letzten $MinutesBack Minuten geaendert")
    $ext.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 10 | ForEach-Object { $out.Add("  $($_.Key): $($_.Value)") }
    if ($notes.Count) {
        $flags.Add("$($notes.Count) moegliche Erpresserschreiben/verschluesselte Dateien")
        $notes | ForEach-Object { $out.Add("  ! $(Cut $_ 150)") }
    }
    if ($changed -ge 1000) { $flags.Add("$changed Dateien in $MinutesBack Minuten geaendert") }

    Write-Output "ERGEBNIS: $(if ($flags.Count) { "Auffaellig: $($flags -join '; ')" } else { 'Beweise gesichert, keine offensichtlichen Ransomware-Spuren' })"
    Write-Output ""
    Write-Output "Details:"
    $out | ForEach-Object { Write-Output $_ }
    exit $(if ($flags.Count) { 1 } else { 0 })
} catch {
    Write-Output "ERGEBNIS: Fehler beim Beweis-Snapshot - $($_.Exception.Message)"
    exit 2
}
