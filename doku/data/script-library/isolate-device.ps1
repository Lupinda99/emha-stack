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
      2. Vorzustand sichern (C:\ProgramData\emha\isolation\state.json): Firewall-Profile,
         Serverdienst (Freigaben), hosts-Datei.
      3. Server-Namen in der hosts-Datei festnageln (DNS ist danach gesperrt).
      4. Sperrregeln (Gruppe "emha-Isolierung"): alles ausser den erlaubten Adressen, IPv6 ganz,
         DHCP-Server nur fuer DHCP. Sperrregeln haben in der Windows-Firewall Vorrang vor jeder
         Freigaberegel. Firewall-Profile werden eingeschaltet, falls sie aus waren.
      5. Freigaben stoppen ($StopShares, Vorgabe ja): Dienst LanmanServer anhalten und deaktivieren.
      6. Selbsttest: TCP-Verbindung zu mindestens einer Server-Adresse (Port $TestPort). Klappt
         das nicht, wird sofort alles zurueckgenommen (Exit 2) - der Agent sperrt sich nie aus.

    Ohne $Apply: nur pruefen und melden, was geschehen wuerde.
    Ruecknahme: Bibliotheksskript "unisolate-device" (liest state.json).
.NOTES
    emha.app RMM-Skriptbibliothek - isolate-device
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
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

$GroupName = 'emha-Isolierung'
$StateDir = Join-Path $env:ProgramData 'emha\isolation'
$StateFile = Join-Path $StateDir 'state.json'
$HostsFile = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
$MarkBegin = '# emha-isolation BEGIN'
$MarkEnd = '# emha-isolation END'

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
function Undo-Isolation($State) {
    Get-NetFirewallRule -Group $GroupName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    Remove-HostsBlock
    if ($State) {
        foreach ($p in $State.profiles) {
            if (-not $p.enabled) { Set-NetFirewallProfile -Profile $p.name -Enabled False -ErrorAction SilentlyContinue }
        }
        if ($State.lanman -and $State.lanman.stopped) {
            Set-Service -Name LanmanServer -StartupType $State.lanman.startType -ErrorAction SilentlyContinue
            if ($State.lanman.status -eq 'Running') {
                Start-Service -Name LanmanServer -ErrorAction SilentlyContinue
                # Mit LanmanServer angehaltene abhaengige Dienste (z. B. Netlogon, DFS) wieder starten.
                foreach ($d in @($State.lanman.dependents)) { if ($d) { Start-Service -Name $d -ErrorAction SilentlyContinue } }
            }
        }
    }
    Remove-Item -Path $StateFile -Force -ErrorAction SilentlyContinue
}

$state = $null
try {
    $lines = New-Object System.Collections.Generic.List[string]
    $problems = New-Object System.Collections.Generic.List[string]

    # --- 1. Vorab pruefen (aendert nichts) ---------------------------------------------------
    $names = @($AllowHostsText -split '[,;\s]+' | Where-Object { $_ -and $_ -match '^[A-Za-z0-9.\-:]{1,253}$' })
    if ($names.Count -eq 0) { $problems.Add('Keine Server-Adressen angegeben (AllowHosts).') }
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
    New-Item -ItemType Directory -Path $StateDir -Force | Out-Null
    $prev = $null
    if (Test-Path $StateFile) { $prev = Get-Content -Path $StateFile -Raw | ConvertFrom-Json }
    $state = @{
        version = 1; isolatedAt = (Get-Date).ToString('o'); allowHosts = $names; serverIps = $serverIps
        # Bei erneutem Isolieren den URSPRUENGLICHEN Zustand behalten, nicht den schon isolierten.
        profiles = if ($prev) { $prev.profiles } else { $profiles }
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

    Write-Output "ERGEBNIS: Geraet isoliert - erreichbar nur noch $($serverIps -join ', ')$(if ($StopShares -and $lanman) { ', Freigaben gestoppt' })"
    Write-Output ""
    Write-Output "Details:"
    $lines | ForEach-Object { Write-Output $_ }
    Write-Output "  Regeln: $($effective.Count) in Gruppe '$GroupName' aktiv"
    Write-Output "  Selbsttest: $($after -join ', ') auf Port $TestPortNumber erreichbar"
    Write-Output "  Ruecknahme: Bibliotheksskript unisolate-device (Zustand in $StateFile)"
    exit 0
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
