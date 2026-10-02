#Requires -Version 5.1
<#
.SYNOPSIS
    Geraet isolieren (Vorfall-Modus): Netz trennen ausser zum RMM-Server und zu MeshCentral
.DESCRIPTION
    Sperrt per Windows-Firewall jeden Netzverkehr ausser zu den Adressen in $AllowHosts (emha-Server,
    MeshCentral, ggf. Proxy). So bleiben Agent und Fernsteuerung erreichbar, waehrend das Geraet
    sonst vom Netz getrennt ist (keine Ausbreitung ueber Freigaben, kein Kontakt nach aussen).

    Ablauf mit $Apply = $true:
      1. Vorab pruefen: Firewall-Dienst laeuft, lokale Regeln wirken (keine GPO-Sperre), Server-
         Adressen aufloesbar und jetzt erreichbar. Scheitert etwas, wird NICHTS geaendert.
      2. Vorzustand sichern (state.json im Zustandsordner, siehe unten): Firewall-Profile,
         Serverdienst (Freigaben), hosts-Datei.
      3. Server-Namen in der hosts-Datei festnageln (DNS ist danach gesperrt).
      4. Sperrregeln (Gruppe "emha-Isolierung"): alles ausser den erlaubten Adressen, IPv6 ganz,
         DHCP-Server nur fuer DHCP. Sperrregeln haben in der Windows-Firewall Vorrang vor jeder
         Freigaberegel. Firewall-Profile werden eingeschaltet, falls sie aus waren.
      5. Freigaben stoppen ($StopShares, Vorgabe ja): Dienst LanmanServer anhalten und deaktivieren.
      6. Selbsttest: TCP-Verbindung zu mindestens einer Server-Adresse (Port $TestPort). Klappt
         das nicht, wird sofort alles zurueckgenommen (Exit 2) - der Agent sperrt sich nie aus.
      7. Totmannschalter ($DeadmanHours, Vorgabe 24, 0 = aus): geplante Aufgabe
         "emha-Isolierung-Totmann" (SYSTEM, alle 15 Minuten und beim Start). Der Waechter steht
         als -EncodedCommand IN der Aufgabe (keine Skriptdatei, die jemand austauschen koennte).
         Er zaehlt nur Pruefungen im laufenden Betrieb: jede 15-Minuten-Pruefung, bei der keine
         Server-Adresse erreichbar ist, zaehlt eins; Erfolg setzt auf null. Nach dem Start, nach
         dem Aufwachen und nach Zeitspruengen wird nicht gezaehlt (erst die naechste regulaere
         Pruefung), die Wanduhr spielt keine Rolle - ein Geraet, das drei Tage aus war, bleibt
         isoliert. Erst nach DeadmanHours*4 Fehlschlaegen in Folge hebt er die Isolierung auf.
         Scheitert nur das Einrichten der Aufgabe, bleibt das Geraet isoliert (Exit 1, Hinweis).

    Zustandsordner: %SystemRoot%\System32\config\systemprofile\AppData\Local\emha\isolation
    (Profil des Kontos SYSTEM), eigene geschuetzte Rechte (nur SYSTEM und Administratoren,
    keine Vererbung), Eigentuemer wird geprueft. Ein vorhandener Ordner mit anderem Eigentuemer
    oder weiteren Rechten wird beiseitegeschoben und neu angelegt. Werte aus state.json werden
    vor jeder Verwendung geprueft (nur bekannte Profile, Starttypen und echte abhaengige Dienste).

    Ohne $Apply: nur pruefen und melden, was geschehen wuerde.
    Ruecknahme: Bibliotheksskript "unisolate-device" (liest state.json, entfernt auch den
    Totmannschalter).
.NOTES
    emha.app RMM-Skriptbibliothek - isolate-device
    Exit 0 = OK, 1 = Warnung (isoliert, aber Totmannschalter nicht eingerichtet), 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
    Grenzen: ein Proxy zwischen Geraet und Server muss in $AllowHosts stehen; eine per GPO
    verwaltete Firewall ohne lokale Regeln laesst sich so nicht isolieren (Exit 2, nichts geaendert).
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function ConvertTo-EmhaBool($Value, [bool]$Default = $false) {
    if ($null -eq $Value -or $Value -eq '') { return $Default }
    if ($Value -is [bool]) { return $Value }
    return [bool]($Value -match '^(?i:true|1|ja|yes)$')
}
$Apply = ConvertTo-EmhaBool $Apply $false
$StopShares = ConvertTo-EmhaBool $StopShares $true
$AllowHostsText = if ($null -eq $AllowHosts) { '' } else { [string]$AllowHosts }
$TestPortNumber = 443
if ($TestPort -and ([string]$TestPort -match '^\d{1,5}$') -and [int]$TestPort -ge 1 -and [int]$TestPort -le 65535) { $TestPortNumber = [int]$TestPort }
# Totmannschalter: Stunden ohne Server-Kontakt bis zur automatischen Ruecknahme; 0 = aus.
$DeadmanHoursNumber = 24
$DeadmanInvalid = $false
if ($null -ne $DeadmanHours -and [string]$DeadmanHours -ne '') {
    if ([string]$DeadmanHours -match '^\d{1,3}$' -and [int]$DeadmanHours -le 168) { $DeadmanHoursNumber = [int]$DeadmanHours } else { $DeadmanInvalid = $true }
}

$GroupName = 'emha-Isolierung'
# Im Profil von SYSTEM, nicht unter ProgramData: dort darf jeder Benutzer Ordner anlegen.
$StateDir = Join-Path $env:SystemRoot 'System32\config\systemprofile\AppData\Local\emha\isolation'
$StateFile = Join-Path $StateDir 'state.json'
$HostsFile = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
$MarkBegin = '# emha-isolation BEGIN'
$MarkEnd = '# emha-isolation END'
$DeadmanTask = 'emha-Isolierung-Totmann'
$TrustedSids = @('S-1-5-18', 'S-1-5-32-544')

# Waechter der geplanten Aufgabe. Eigenstaendig (laeuft ohne Agent und ohne Server), wird als
# -EncodedCommand in die Aufgabe geschrieben. Zaehlt Fehlschlaege nur im laufenden Betrieb
# (TickCount seit dem Start, keine Wanduhr), prueft den Zustandsordner und die Werte aus state.json.
$DeadmanScript = @'
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Dir = Join-Path $env:SystemRoot 'System32\config\systemprofile\AppData\Local\emha\isolation'
$Task = 'emha-Isolierung-Totmann'
$Trusted = @('S-1-5-18', 'S-1-5-32-544')
$Every = 15; $Settle = 15; $GapMinutes = 40; $MinCountMinutes = 10
function Write-Log([string]$M) { try { Add-Content -LiteralPath (Join-Path $Dir 'deadman.log') -Value ('{0} {1}' -f (Get-Date).ToString('o'), $M) -Encoding UTF8 } catch { } }
function Stop-Task { Get-ScheduledTask -TaskName $Task -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false -ErrorAction SilentlyContinue }
function Get-Sid($Name) { try { return ([System.Security.Principal.NTAccount]$Name).Translate([System.Security.Principal.SecurityIdentifier]).Value } catch { return [string]$Name } }
function Test-SecureDir([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if (-not $item -or -not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
    $acl = Get-Acl -LiteralPath $Path
    if (-not $acl.AreAccessRulesProtected -or $Trusted -notcontains (Get-Sid $acl.Owner)) { return $false }
    foreach ($r in $acl.Access) { if ([string]$r.AccessControlType -eq 'Allow' -and $Trusted -notcontains (Get-Sid ([string]$r.IdentityReference))) { return $false } }
    foreach ($f in @(Get-ChildItem -LiteralPath $Path -Force)) {
        if ($f.Attributes -band [IO.FileAttributes]::ReparsePoint) { return $false }
        if ($Trusted -notcontains (Get-Sid (Get-Acl -LiteralPath $f.FullName).Owner)) { return $false }
    }
    return $true
}
function Test-Tcp([string]$Ip, [int]$Port) {
    $c = New-Object System.Net.Sockets.TcpClient
    try { $t = $c.ConnectAsync($Ip, $Port); if (-not $t.Wait(5000)) { return $false }; return $c.Connected } catch { return $false } finally { $c.Dispose() }
}
try {
    $stateFile = Join-Path $Dir 'state.json'
    if (-not (Test-Path -LiteralPath $stateFile)) { Stop-Task; exit 0 }
    if (-not (Test-SecureDir $Dir)) { Write-Log 'Zustandsordner nicht vertrauenswuerdig (Eigentuemer/Rechte) - nichts getan.'; exit 2 }
    $s = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
    $hours = 0; if ($s.deadman -and ([string]$s.deadman.hours -match '^\d{1,3}$')) { $hours = [int]$s.deadman.hours }
    if ($hours -le 0 -or $hours -gt 168) { Write-Log 'Totmannschalter aus - Aufgabe entfernt.'; Stop-Task; exit 0 }
    $port = 443; if ([string]$s.deadman.testPort -match '^\d{1,5}$' -and [int]$s.deadman.testPort -ge 1 -and [int]$s.deadman.testPort -le 65535) { $port = [int]$s.deadman.testPort }
    $ips = @($s.serverIps | Where-Object { [string]$_ -match '^\d{1,3}(\.\d{1,3}){3}$' })
    # Zeit seit dem Start (ms, laeuft im Energiesparmodus weiter) statt Wanduhr.
    $tick = [int64][Environment]::TickCount; if ($tick -lt 0) { $tick += 4294967296 }
    if ($tick -lt $Settle * 60000) { exit 0 }
    $boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('yyyyMMddHHmm')
    $wf = Join-Path $Dir 'watch.json'
    $w = @{ fails = 0; lastTick = -1; lastCount = -1; boot = '' }
    if (Test-Path -LiteralPath $wf) { try { $j = Get-Content -LiteralPath $wf -Raw | ConvertFrom-Json; $w = @{ fails = [int]$j.fails; lastTick = [int64]$j.lastTick; lastCount = [int64]$j.lastCount; boot = [string]$j.boot } } catch { } }
    $delta = if ($w.lastTick -lt 0) { [int64]::MaxValue } else { ($tick - $w.lastTick + 4294967296) % 4294967296 }
    $gap = ($w.boot -ne $boot) -or ($delta -gt $GapMinutes * 60000)
    $w.lastTick = $tick; $w.boot = $boot
    $save = { $w | ConvertTo-Json | Set-Content -LiteralPath $wf -Encoding UTF8 }
    # Neustart, Aufwachen, verpasste Laeufe, Zeitsprung: diese Pruefung zaehlt nicht.
    if ($gap) { & $save; exit 0 }
    foreach ($ip in $ips) { if (Test-Tcp $ip $port) { $w.fails = 0; & $save; exit 0 } }
    # Mindestabstand zwischen gezaehlten Fehlschlaegen: nachgeholte Laeufe (kurzer Schlaf,
    # StartWhenAvailable) zaehlen nicht mehrfach.
    $sinceCount = if ($w.lastCount -lt 0) { [int64]::MaxValue } else { ($tick - $w.lastCount + 4294967296) % 4294967296 }
    if ($sinceCount -lt $MinCountMinutes * 60000) { & $save; exit 0 }
    $w.fails = [int]$w.fails + 1; $w.lastCount = $tick; & $save
    $limit = [int][math]::Ceiling($hours * 60 / $Every)
    if ($w.fails -lt $limit) { exit 0 }

    Get-NetFirewallRule -Group 'emha-Isolierung' -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    $hosts = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
    if (Test-Path -LiteralPath $hosts) {
        $out = New-Object System.Collections.Generic.List[string]; $skip = $false
        foreach ($l in @(Get-Content -LiteralPath $hosts -Encoding ASCII)) {
            if ($l -eq '# emha-isolation BEGIN') { $skip = $true; continue }
            if ($l -eq '# emha-isolation END') { $skip = $false; continue }
            if (-not $skip) { $out.Add($l) }
        }
        Set-Content -LiteralPath $hosts -Value $out.ToArray() -Encoding ASCII
    }
    foreach ($p in @($s.profiles)) { if (@('Domain', 'Private', 'Public') -contains [string]$p.name -and $p.enabled -eq $false) { Set-NetFirewallProfile -Profile ([string]$p.name) -Enabled False -ErrorAction SilentlyContinue } }
    if ($s.lanman -and $s.lanman.stopped -eq $true -and @('Automatic', 'Manual', 'Disabled') -contains [string]$s.lanman.startType) {
        Set-Service -Name LanmanServer -StartupType ([string]$s.lanman.startType) -ErrorAction SilentlyContinue
        if ([string]$s.lanman.status -eq 'Running') {
            Start-Service -Name LanmanServer -ErrorAction SilentlyContinue
            $deps = @(Get-Service -Name LanmanServer -DependentServices -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
            foreach ($d in @($s.lanman.dependents)) { if ($deps -contains [string]$d) { Start-Service -Name ([string]$d) -ErrorAction SilentlyContinue } }
        }
    }
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    Move-Item -LiteralPath $stateFile -Destination (Join-Path $Dir "state-deadman-$stamp.json") -Force
    @{ releasedAt = (Get-Date).ToString('o'); failedChecks = $w.fails; hours = $hours } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Dir 'deadman-released.json') -Encoding UTF8
    Remove-Item -LiteralPath $wf -Force -ErrorAction SilentlyContinue
    Write-Log ("Isolierung automatisch aufgehoben: {0} Pruefungen in Folge ohne Server-Kontakt (Grenze {1} h)." -f $w.fails, $hours)
    Stop-Task
    exit 0
} catch {
    Write-Log "Fehler: $($_.Exception.Message)"
    exit 2
}
'@

function Get-Sid($Name) { try { return ([System.Security.Principal.NTAccount]$Name).Translate([System.Security.Principal.SecurityIdentifier]).Value } catch { return [string]$Name } }
# Nur SYSTEM/Administratoren als Eigentuemer und in den Rechten, keine Vererbung, keine
# Umleitungen (Junction/Symlink), jede enthaltene Datei gehoert SYSTEM oder Administratoren.
function Test-SecureDir([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if (-not $item -or -not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
    $acl = Get-Acl -LiteralPath $Path
    if (-not $acl.AreAccessRulesProtected -or $TrustedSids -notcontains (Get-Sid $acl.Owner)) { return $false }
    foreach ($r in $acl.Access) { if ([string]$r.AccessControlType -eq 'Allow' -and $TrustedSids -notcontains (Get-Sid ([string]$r.IdentityReference))) { return $false } }
    foreach ($f in @(Get-ChildItem -LiteralPath $Path -Force)) {
        if ($f.Attributes -band [IO.FileAttributes]::ReparsePoint) { return $false }
        if ($TrustedSids -notcontains (Get-Sid (Get-Acl -LiteralPath $f.FullName).Owner)) { return $false }
    }
    return $true
}
# Zustandsordner sicher bereitstellen. Ein fremder Ordner wird beiseitegeschoben (umbenannt, nie
# rekursiv geloescht - eine Junction wuerde sonst ihr Ziel mitnehmen) und neu angelegt.
function Initialize-SecureDir([string]$Path) {
    if ((Test-Path -LiteralPath $Path) -and -not (Test-SecureDir $Path)) {
        Rename-Item -LiteralPath $Path -NewName ('isolation.untrusted-{0}' -f (Get-Date -Format 'yyyyMMddHHmmss')) -Force
    }
    if (-not (Test-Path -LiteralPath $Path)) { New-Item -ItemType Directory -Path $Path -Force | Out-Null }
    $acl = New-Object System.Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($sid in $TrustedSids) {
        $id = New-Object System.Security.Principal.SecurityIdentifier($sid)
        $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($id, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
    }
    $acl.SetOwner((New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')))
    Set-Acl -LiteralPath $Path -AclObject $acl
    if (-not (Test-SecureDir $Path)) { throw 'Zustandsordner laesst sich nicht absichern.' }
}
# Vorzustand nur aus dem gesicherten Ordner und nur mit gueltigen Werten.
function Read-ValidState {
    if (-not (Test-Path -LiteralPath $StateFile) -or -not (Test-SecureDir $StateDir)) { return $null }
    $raw = Get-Content -LiteralPath $StateFile -Raw | ConvertFrom-Json
    $profilesOk = @($raw.profiles | Where-Object { @('Domain', 'Private', 'Public') -contains [string]$_.name } | ForEach-Object { @{ name = [string]$_.name; enabled = ($_.enabled -eq $true) } })
    $lan = $null
    if ($raw.lanman -and @('Automatic', 'Manual', 'Disabled') -contains [string]$raw.lanman.startType) {
        $deps = @(Get-Service -Name LanmanServer -DependentServices -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
        $lan = @{ status = [string]$raw.lanman.status; startType = [string]$raw.lanman.startType; stopped = ($raw.lanman.stopped -eq $true)
                  dependents = @($raw.lanman.dependents | Where-Object { $deps -contains [string]$_ } | ForEach-Object { [string]$_ }) }
    }
    return @{ profiles = $profilesOk; lanman = $lan }
}

function ConvertTo-IpNumber([string]$Ip) {
    $b = ([System.Net.IPAddress]::Parse($Ip)).GetAddressBytes()
    [Array]::Reverse($b)
    return [uint64][BitConverter]::ToUInt32($b, 0)
}
function ConvertFrom-IpNumber([uint64]$N) {
    $b = [BitConverter]::GetBytes([uint32]$N)
    [Array]::Reverse($b)
    return (New-Object System.Net.IPAddress -ArgumentList (,$b)).ToString()
}
# Alle IPv4-Bereiche AUSSER den erlaubten Einzeladressen, als "von-bis"-Liste fuer -RemoteAddress.
function Get-ComplementRanges([string[]]$Allowed) {
    $nums = @($Allowed | ForEach-Object { ConvertTo-IpNumber $_ } | Sort-Object -Unique)
    $ranges = New-Object System.Collections.Generic.List[string]
    [uint64]$start = 0
    foreach ($n in $nums) {
        if ($n -gt $start) { $ranges.Add("$(ConvertFrom-IpNumber $start)-$(ConvertFrom-IpNumber ($n - 1))") }
        $start = $n + 1
    }
    if ($start -le [uint64]4294967295) { $ranges.Add("$(ConvertFrom-IpNumber $start)-255.255.255.255") }
    return ,$ranges.ToArray()
}
function Test-TcpReachable([string]$Ip, [int]$Port, [int]$TimeoutMs = 5000) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $task = $client.ConnectAsync($Ip, $Port)
        if (-not $task.Wait($TimeoutMs)) { return $false }
        return $client.Connected
    } catch { return $false } finally { $client.Dispose() }
}
function Remove-HostsBlock {
    if (-not (Test-Path $HostsFile)) { return }
    $lines = @(Get-Content -Path $HostsFile -Encoding ASCII)
    $out = New-Object System.Collections.Generic.List[string]
    $skip = $false
    foreach ($l in $lines) {
        if ($l -eq $MarkBegin) { $skip = $true; continue }
        if ($l -eq $MarkEnd) { $skip = $false; continue }
        if (-not $skip) { $out.Add($l) }
    }
    Set-Content -Path $HostsFile -Value $out.ToArray() -Encoding ASCII
}
function Remove-Deadman {
    # Jede Aufgabe dieses Namens, egal in welchem Ordner und von wem angelegt.
    Get-ScheduledTask -TaskName $DeadmanTask -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath (Join-Path $StateDir 'watch.json') -Force -ErrorAction SilentlyContinue
}
# Aufgabe anlegen (bzw. ersetzen). Der Waechter steht als -EncodedCommand in der Aufgabe selbst,
# die Aufgabe im eigenen Ordner \emha\ (im Stammordner duerfen Standardbenutzer Aufgaben anlegen).
# Vorher jede gleichnamige Aufgabe entfernen, danach nachpruefen: Konto SYSTEM, hoechste Rechte,
# genau diese eine Aktion. Weicht etwas ab, wird die Aufgabe wieder entfernt und die Isolierung
# bleibt ohne Totmannschalter (Aufrufer: Exit 1 mit Hinweis). Wirft bei Fehler.
$DeadmanTaskPath = '\emha\'
function Register-Deadman {
    Remove-Item -LiteralPath (Join-Path $StateDir 'watch.json'), (Join-Path $StateDir 'deadman-released.json') -Force -ErrorAction SilentlyContinue
    Get-ScheduledTask -TaskName $DeadmanTask -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false -ErrorAction Stop
    if (Get-ScheduledTask -TaskName $DeadmanTask -ErrorAction SilentlyContinue) { throw 'Eine gleichnamige Aufgabe liess sich nicht entfernen.' }
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($DeadmanScript))
    $exe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand $encoded"
    $action = New-ScheduledTaskAction -Execute $exe -Argument $arguments
    $every = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(15) -RepetitionInterval (New-TimeSpan -Minutes 15) -RepetitionDuration (New-TimeSpan -Days 3650)
    $boot = New-ScheduledTaskTrigger -AtStartup
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $DeadmanTask -TaskPath $DeadmanTaskPath -Action $action -Trigger @($every, $boot) -Principal $principal -Settings $settings -Force `
        -Description 'emha: hebt die Vorfall-Isolierung auf, wenn der RMM-Server laengere Zeit im laufenden Betrieb nicht erreichbar war (Totmannschalter).' | Out-Null
    $all = @(Get-ScheduledTask -TaskName $DeadmanTask -ErrorAction SilentlyContinue)
    $t = $all | Where-Object { $_.TaskPath -eq $DeadmanTaskPath } | Select-Object -First 1
    $why = $null
    if (-not $t) { $why = 'Aufgabe nach dem Anlegen nicht auffindbar' }
    elseif ($all.Count -ne 1) { $why = 'weitere gleichnamige Aufgabe gefunden' }
    elseif ((Get-Sid $t.Principal.UserId) -ne 'S-1-5-18') { $why = "falsches Konto ($($t.Principal.UserId))" }
    elseif ([string]$t.Principal.RunLevel -ne 'Highest') { $why = "falsche Rechtestufe ($($t.Principal.RunLevel))" }
    elseif (@($t.Actions).Count -ne 1 -or [string]$t.Actions[0].Execute -ne $exe -or [string]$t.Actions[0].Arguments -ne $arguments) { $why = 'Aktion weicht ab' }
    if ($why) {
        $all | Unregister-ScheduledTask -Confirm:$false -ErrorAction SilentlyContinue
        throw "Aufgabe verworfen: $why"
    }
}
function Undo-Isolation($State) {
    Get-NetFirewallRule -Group $GroupName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    Remove-HostsBlock
    if ($State) {
        foreach ($p in $State.profiles) {
            if (-not $p.enabled -and @('Domain', 'Private', 'Public') -contains [string]$p.name) { Set-NetFirewallProfile -Profile $p.name -Enabled False -ErrorAction SilentlyContinue }
        }
        if ($State.lanman -and $State.lanman.stopped -and @('Automatic', 'Manual', 'Disabled') -contains [string]$State.lanman.startType) {
            Set-Service -Name LanmanServer -StartupType $State.lanman.startType -ErrorAction SilentlyContinue
            if ($State.lanman.status -eq 'Running') {
                Start-Service -Name LanmanServer -ErrorAction SilentlyContinue
                # Mit LanmanServer angehaltene abhaengige Dienste (z. B. Netlogon, DFS) wieder starten.
                $known = @(Get-Service -Name LanmanServer -DependentServices -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
                foreach ($d in @($State.lanman.dependents)) { if ($d -and $known -contains [string]$d) { Start-Service -Name $d -ErrorAction SilentlyContinue } }
            }
        }
    }
    Remove-Deadman
    Remove-Item -LiteralPath $StateFile -Force -ErrorAction SilentlyContinue
}

$state = $null
try {
    $lines = New-Object System.Collections.Generic.List[string]
    $problems = New-Object System.Collections.Generic.List[string]

    # --- 1. Vorab pruefen (aendert nichts) ---------------------------------------------------
    $names = @($AllowHostsText -split '[,;\s]+' | Where-Object { $_ -and $_ -match '^[A-Za-z0-9.\-:]{1,253}$' })
    if ($names.Count -eq 0) { $problems.Add('Keine Server-Adressen angegeben (AllowHosts).') }
    if ($DeadmanInvalid) { $problems.Add('DeadmanHours muss eine ganze Zahl von 0 (aus) bis 168 sein.') }
    $pinned = New-Object System.Collections.Generic.List[string]   # "IP name" fuer die hosts-Datei
    $serverIps = New-Object System.Collections.Generic.List[string]
    foreach ($n in $names) {
        $ip = $null
        if ([System.Net.IPAddress]::TryParse($n, [ref]$ip)) {
            if ($ip.AddressFamily -eq 'InterNetwork') { $serverIps.Add($ip.ToString()) } else { $problems.Add("IPv6-Adresse $n wird nicht unterstuetzt (IPv6 wird ganz gesperrt).") }
            continue
        }
        try {
            $v4 = @([System.Net.Dns]::GetHostAddresses($n) | Where-Object { $_.AddressFamily -eq 'InterNetwork' } | ForEach-Object { $_.ToString() })
        } catch { $v4 = @() }
        if ($v4.Count -eq 0) { $problems.Add("$n laesst sich nicht in eine IPv4-Adresse aufloesen."); continue }
        foreach ($a in $v4) { $serverIps.Add($a); $pinned.Add("$a $n") }
    }
    $serverIps = @($serverIps | Sort-Object -Unique)
    $lines.Add("  Erlaubt bleiben: $($names -join ', ') -> $($serverIps -join ', ')")

    $reachable = @($serverIps | Where-Object { Test-TcpReachable $_ $TestPortNumber })
    if ($serverIps.Count -gt 0 -and $reachable.Count -eq 0) { $problems.Add("Keine Server-Adresse ist JETZT auf Port $TestPortNumber erreichbar (Proxy? Dann Proxy-Adresse in AllowHosts).") }

    $fwSvc = Get-Service -Name mpssvc -ErrorAction SilentlyContinue
    if (-not $fwSvc -or $fwSvc.Status -ne 'Running') { $problems.Add('Der Dienst Windows-Firewall (mpssvc) laeuft nicht.') }
    $active = @(Get-NetFirewallProfile -PolicyStore ActiveStore)
    $blocked = @($active | Where-Object { $_.AllowLocalFirewallRules -eq 'False' })
    if ($blocked.Count -gt 0) { $problems.Add("Eine Gruppenrichtlinie laesst keine lokalen Firewall-Regeln zu (Profil $($blocked.Name -join ', ')). Isolieren per GPO oder am Switch.") }
    $profiles = @(Get-NetFirewallProfile | ForEach-Object { @{ name = [string]$_.Name; enabled = ($_.Enabled -eq 'True') } })
    $lines.Add("  Firewall-Profile: $(($profiles | ForEach-Object { "$($_.name) $(if ($_.enabled) { 'an' } else { 'AUS' })" }) -join ', ')")

    $dhcp = @(Get-CimInstance Win32_NetworkAdapterConfiguration -Filter 'IPEnabled=True' | Where-Object { $_.DHCPEnabled -and $_.DHCPServer } |
        ForEach-Object { [string]$_.DHCPServer } | Where-Object { $_ -match '^\d{1,3}(\.\d{1,3}){3}$' -and $serverIps -notcontains $_ } | Sort-Object -Unique)
    $limited = @($dhcp) + @('255.255.255.255')
    if ($dhcp.Count) { $lines.Add("  DHCP-Server (nur DHCP erlaubt): $($dhcp -join ', ')") }

    $lanman = Get-Service -Name LanmanServer -ErrorAction SilentlyContinue
    $shares = @(Get-CimInstance Win32_Share -ErrorAction SilentlyContinue | Where-Object { $_.Type -eq 0 } | ForEach-Object { $_.Name })
    $lines.Add("  Freigaben: $(if ($shares.Count) { $shares -join ', ' } else { 'keine' })$(if ($StopShares) { ' -> werden gestoppt' } else { ' -> bleiben' })")
    $lines.Add("  Totmannschalter: $(if ($DeadmanHoursNumber -gt 0) { "Ruecknahme nach $DeadmanHoursNumber h ohne Server-Kontakt im laufenden Betrieb" } else { 'aus' })")

    if ($problems.Count -gt 0) {
        Write-Output "ERGEBNIS: NICHT isoliert - Voraussetzung fehlt: $($problems[0])"
        Write-Output ""
        Write-Output "Details:"
        $problems | ForEach-Object { Write-Output "  ! $_" }
        $lines | ForEach-Object { Write-Output $_ }
        exit 2
    }
    if (-not $Apply) {
        Write-Output "ERGEBNIS: Pruefung ok - mit Apply wuerde das Geraet isoliert (nur $($serverIps -join ', ') erreichbar)"
        Write-Output ""
        Write-Output "Details:"
        $lines | ForEach-Object { Write-Output $_ }
        exit 0
    }

    # --- 2. Vorzustand sichern ----------------------------------------------------------------
    $prev = Read-ValidState
    Initialize-SecureDir $StateDir
    $state = @{
        version = 3; isolatedAt = (Get-Date).ToString('o'); allowHosts = $names; serverIps = $serverIps
        deadman = @{ hours = $DeadmanHoursNumber; testPort = $TestPortNumber }
        # Bei erneutem Isolieren den URSPRUENGLICHEN Zustand behalten, nicht den schon isolierten.
        profiles = if ($prev -and $prev.profiles.Count) { $prev.profiles } else { $profiles }
        lanman = if ($prev -and $prev.lanman) { $prev.lanman } elseif ($lanman) { @{ status = [string]$lanman.Status; startType = [string]$lanman.StartType; stopped = $false; dependents = @() } } else { $null }
    }
    $state | ConvertTo-Json -Depth 5 | Set-Content -Path $StateFile -Encoding UTF8
    Copy-Item -Path $HostsFile -Destination (Join-Path $StateDir 'hosts.bak') -Force -ErrorAction SilentlyContinue

    # --- 3. hosts-Datei -----------------------------------------------------------------------
    Remove-HostsBlock
    if ($pinned.Count -gt 0) {
        Add-Content -Path $HostsFile -Value (@('', $MarkBegin) + @($pinned | Sort-Object -Unique) + @($MarkEnd)) -Encoding ASCII
    }

    # --- 4. Sperrregeln -----------------------------------------------------------------------
    Get-NetFirewallRule -Group $GroupName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    $allowFull = @($serverIps) + @('127.0.0.1')
    $blockAll = Get-ComplementRanges (@($allowFull) + @($limited))
    $v6 = @('::', '::2-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff')
    foreach ($dir in @('Outbound', 'Inbound')) {
        New-NetFirewallRule -Group $GroupName -DisplayName "emha-Isolierung: alles andere sperren ($dir)" -Direction $dir -Action Block -Profile Any -RemoteAddress $blockAll | Out-Null
        New-NetFirewallRule -Group $GroupName -DisplayName "emha-Isolierung: IPv6 sperren ($dir)" -Direction $dir -Action Block -Profile Any -RemoteAddress $v6 | Out-Null
        New-NetFirewallRule -Group $GroupName -DisplayName "emha-Isolierung: DHCP-Server nur DHCP, TCP ($dir)" -Direction $dir -Action Block -Profile Any -RemoteAddress $limited -Protocol TCP | Out-Null
        New-NetFirewallRule -Group $GroupName -DisplayName "emha-Isolierung: DHCP-Server nur DHCP, ICMP ($dir)" -Direction $dir -Action Block -Profile Any -RemoteAddress $limited -Protocol ICMPv4 | Out-Null
    }
    New-NetFirewallRule -Group $GroupName -DisplayName 'emha-Isolierung: DHCP-Server nur DHCP, UDP (Outbound)' -Direction Outbound -Action Block -Profile Any -RemoteAddress $limited -Protocol UDP -RemotePort @('1-66', '68-65535') | Out-Null
    New-NetFirewallRule -Group $GroupName -DisplayName 'emha-Isolierung: DHCP-Server nur DHCP, UDP (Inbound)' -Direction Inbound -Action Block -Profile Any -RemoteAddress $limited -Protocol UDP -LocalPort @('1-67', '69-65535') | Out-Null
    Set-NetFirewallProfile -Profile Domain, Private, Public -Enabled True
    $effective = @(Get-NetFirewallRule -PolicyStore ActiveStore -Group $GroupName -ErrorAction SilentlyContinue)
    if ($effective.Count -lt 10) { throw "Die Sperrregeln sind nicht wirksam (nur $($effective.Count) von 10 im aktiven Regelsatz)." }

    # --- 4b. Wirkt die Sperre wirklich? ---------------------------------------------------------
    # Alle Profile muessen im AKTIVEN Regelsatz an sein, und eine nicht erlaubte Adresse darf nicht
    # erreichbar sein. Sonst uebersteuert eine Gruppenrichtlinie oder eine Fremd-Firewall die Regeln:
    # dann lieber ehrlich "nicht isoliert" und alles zuruecknehmen.
    $notIsolated = $null
    $inactive = @(Get-NetFirewallProfile -PolicyStore ActiveStore | Where-Object { [string]$_.Enabled -ne 'True' })
    if ($inactive.Count) { $notIsolated = "Firewall-Profil $($inactive.Name -join ', ') ist im aktiven Regelsatz aus (Gruppenrichtlinie oder Fremd-Firewall)" }
    if (-not $notIsolated) {
        $probes = @('1.1.1.1', '8.8.8.8', '9.9.9.9') | Where-Object { $serverIps -notcontains $_ }
        $leak = @($probes | Where-Object { Test-TcpReachable $_ 443 3000 })
        if ($leak.Count) { $notIsolated = "$($leak -join ', ') ist trotz Sperre auf Port 443 erreichbar (Fremd-Firewall oder Gruppenrichtlinie uebersteuert die Regeln)" }
    }
    if ($notIsolated) {
        Undo-Isolation $state
        Write-Output "ERGEBNIS: NICHT isoliert - $notIsolated. Aenderungen zurueckgenommen; Geraet vor Ort oder am Switch trennen."
        Write-Output ""
        Write-Output "Details:"
        $lines | ForEach-Object { Write-Output $_ }
        exit 2
    }

    # --- 5. Freigaben stoppen -----------------------------------------------------------------
    if ($StopShares -and $lanman) {
        # Abhaengige Dienste, die jetzt laufen, merken — die Ruecknahme startet sie wieder.
        if ((Get-Service -Name LanmanServer).Status -eq 'Running') {
            $deps = @(Get-Service -Name LanmanServer -DependentServices | Where-Object { $_.Status -eq 'Running' } | ForEach-Object { $_.Name })
            if ($state.lanman -is [hashtable]) { $state.lanman['dependents'] = $deps }
            else { $state.lanman | Add-Member -NotePropertyName dependents -NotePropertyValue $deps -Force }
        }
        Stop-Service -Name LanmanServer -Force -ErrorAction Stop
        Set-Service -Name LanmanServer -StartupType Disabled
        $state.lanman.stopped = $true
        $state | ConvertTo-Json -Depth 5 | Set-Content -Path $StateFile -Encoding UTF8
    }

    # --- 6. Selbsttest ------------------------------------------------------------------------
    Start-Sleep -Seconds 2
    $after = @($serverIps | Where-Object { Test-TcpReachable $_ $TestPortNumber })
    if ($after.Count -eq 0) {
        Undo-Isolation $state
        Write-Output "ERGEBNIS: Isolierung ZURUECKGENOMMEN - Server danach nicht mehr erreichbar (Selbsttest Port $TestPortNumber)"
        Write-Output ""
        Write-Output "Details:"
        $lines | ForEach-Object { Write-Output $_ }
        exit 2
    }

    # --- 7. Totmannschalter -------------------------------------------------------------------
    # Gehoert nicht zur Isolierung selbst: scheitert nur er, bleibt das Geraet isoliert (Exit 1).
    $deadmanNote = $null
    $deadmanFail = $null
    if ($DeadmanHoursNumber -gt 0) {
        try { Register-Deadman; $deadmanNote = "Totmannschalter: Ruecknahme nach $DeadmanHoursNumber h ohne Server-Kontakt im laufenden Betrieb (Aufgabe $DeadmanTask)" }
        catch { $deadmanNote = $null; $deadmanFail = $_.Exception.Message }
    } else {
        Remove-Deadman
        $deadmanNote = 'Totmannschalter: aus'
    }

    $warnText = if ($deadmanFail) { " - OHNE Totmannschalter: Aufgabe nicht eingerichtet ($deadmanFail); Ruecknahme nur per Rollback-Skript oder vom Server" } else { '' }
    Write-Output "ERGEBNIS: Geraet isoliert - erreichbar nur noch $($serverIps -join ', ')$(if ($StopShares -and $lanman) { ', Freigaben gestoppt' })$warnText"
    Write-Output ""
    Write-Output "Details:"
    $lines | ForEach-Object { Write-Output $_ }
    Write-Output "  Regeln: $($effective.Count) in Gruppe '$GroupName' aktiv"
    Write-Output "  Selbsttest: $($after -join ', ') auf Port $TestPortNumber erreichbar"
    if ($deadmanNote) { Write-Output "  $deadmanNote" }
    Write-Output "  Ruecknahme: Bibliotheksskript unisolate-device (Zustand in $StateFile)"
    exit $(if ($deadmanFail) { 1 } else { 0 })
} catch {
    $msg = $_.Exception.Message
    if ($state) {
        # Halb angewendet ist das Schlimmste: lieber ganz zuruecknehmen.
        try { Undo-Isolation $state } catch { }
        Write-Output "ERGEBNIS: Fehler beim Isolieren, Aenderungen zurueckgenommen - $msg"
    } else {
        Write-Output "ERGEBNIS: Fehler beim Isolieren (nichts geaendert) - $msg"
    }
    exit 2
}
