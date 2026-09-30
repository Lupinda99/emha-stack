#Requires -Version 5.1
<#
.SYNOPSIS
    Virenschutz ueberwachen: Windows-Sicherheitscenter, Microsoft Defender und bekannte
    Drittprodukte (strukturiert, fuer die Virenschutz-Ueberwachung des RMM)
.DESCRIPTION
    Nur lesend. Liefert Zeilen "EMHA-AV {json}", die der Server (lib/av-parse.js) auswertet:
      - hdr  Kopf: Rechnername, Betriebssystem (ProductType 1 = Arbeitsplatz, 2/3 = Server),
             Zustand des Windows-Sicherheitscenters (root\SecurityCenter2)
      - prod je Virenschutzprodukt aus dem Sicherheitscenter (Name, productState als Zahl)
      - fw   Firewall: Profile (Get-NetFirewallProfile) und Firewall-Produkte des Sicherheitscenters
      - def  Microsoft Defender (Get-MpComputerStatus): Modus, Echtzeitschutz, Signaturalter,
             letzter Scan, Manipulationsschutz
      - tp   je bekanntem Drittprodukt (Sophos, ESET, Bitdefender, Kaspersky, Trend Micro,
             SentinelOne, CrowdStrike, Webroot, G DATA, Avast/AVG): installiert, Dienst laeuft,
             Version (Dienste und Uninstall-Registry)
      - thr  Defender-Erkennungen der letzten 30 Tage (Get-MpThreatDetection), hoechstens 25
      - end  Schlusszeile mit den Zeilenzahlen (Vollstaendigkeit)
    Server-Betriebssysteme haben kein Sicherheitscenter: dann zaehlen Defender und die Dienste.
    Fehlt etwas, steht der Grund als Wort in der Ausgabe - das Skript bricht deshalb nicht ab.
.NOTES
    emha.app RMM-Skriptbibliothek - av-monitor
    Keine Parameter: nichts von aussen gelangt in einen Befehl. Zeiten als Unix-Sekunden (UTC).
    Exit 0 = OK, 1 = Warnung, 2 = Fehler. Ueber den Schutzzustand entscheidet der Server; das
    Skript endet mit 0, wenn die Ausgabe steht, 1, wenn ein Teil nicht lesbar war, und 2 nur,
    wenn es selbst scheitert.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Marker = 'EMHA-AV '
$Since = (Get-Date).AddDays(-30)
$MaxThreats = 25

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
    Write-Output ($Marker + ($Obj | ConvertTo-Json -Compress -Depth 5))
}

function Num([object]$Value) {
    if ($null -eq $Value) { return $null }
    try { return [int64]$Value } catch { return $null }
}

# Bekannte Drittprodukte: Dienstnamen und ein Muster fuer den Anzeigenamen in der Uninstall-Registry.
$Vendors = @(
    @{ key = 'sophos';      svc = @('SEDService', 'SAVService', 'Sophos Endpoint Defense Service', 'Sophos MCS Agent'); rx = '^Sophos (Endpoint|Anti-Virus|Intercept|Server Protection|Central|Home)' },
    @{ key = 'eset';        svc = @('ekrn'); rx = '^ESET (Endpoint|Server|NOD32|Internet|Smart|File Security|Security)' },
    @{ key = 'bitdefender'; svc = @('EPSecurityService', 'EPProtectedService', 'VSSERV', 'bdservicehost'); rx = '^Bitdefender (Endpoint|Total|Internet|Antivirus|Agent)' },
    @{ key = 'kaspersky';   svc = @('AVP', 'kavfs', 'KAVFS', 'klnagent'); rx = '^Kaspersky (Endpoint|Security|Anti-Virus|Small Office|Total|Internet|Standard|Plus|Premium)' },
    @{ key = 'trend';       svc = @('ntrtscan', 'TmCCSF', 'ds_agent', 'TMBMServer', 'Trend Micro Endpoint Basecamp'); rx = '^Trend Micro (Apex|OfficeScan|Worry|Deep Security|Security Agent|Maximum|Internet)' },
    @{ key = 'sentinelone'; svc = @('SentinelAgent'); rx = '^Sentinel Agent' },
    @{ key = 'crowdstrike'; svc = @('CSFalconService'); rx = '^CrowdStrike (Windows Sensor|Falcon)' },
    @{ key = 'webroot';     svc = @('WRSVC', 'WRCoreService'); rx = '^Webroot' },
    @{ key = 'gdata';       svc = @('AVKWCtl', 'AVKService', 'GDScan'); rx = '^G DATA' },
    @{ key = 'avast';       svc = @('avast! Antivirus', 'AvastSvc', 'aswbIDSAgent', 'AVGSvc', 'avgbIDSAgent'); rx = '^(Avast|AVG) ' }
)

try {
    $partial = New-Object System.Collections.Generic.List[string]

    # --- Betriebssystem ------------------------------------------------------------------------
    $productType = 0
    $osName = ''
    try {
        $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
        $productType = [int]$os.ProductType
        $osName = Txt $os.Caption 120
    } catch { $partial.Add('Betriebssystem nicht lesbar') }

    # --- Windows-Sicherheitscenter (nur Arbeitsplatz-Windows) -----------------------------------
    $sc = [ordered]@{ state = 'not_available'; detail = '' }
    $prodLines = New-Object System.Collections.Generic.List[object]
    try {
        $avs = @(Get-CimInstance -Namespace 'root/SecurityCenter2' -ClassName AntiVirusProduct -ErrorAction Stop)
        $sc.state = 'ok'
        foreach ($p in $avs) {
            $prodLines.Add([ordered]@{ k = 'prod'; n = (Txt $p.displayName 120); ps = (Num $p.productState); exe = (Txt $p.pathToSignedProductExe 160) })
        }
    } catch {
        if ($productType -eq 2 -or $productType -eq 3) {
            $sc.detail = 'Server-Betriebssystem ohne Sicherheitscenter'
        } else {
            $sc.state = 'error'
            $sc.detail = Txt $_.Exception.Message 200
            $partial.Add('Sicherheitscenter nicht lesbar')
        }
    }

    # --- Firewall ------------------------------------------------------------------------------
    $fw = [ordered]@{ k = 'fw'; profiles = [ordered]@{}; prods = @() }
    try {
        foreach ($pr in @(Get-NetFirewallProfile -ErrorAction Stop)) { $fw.profiles[[string]$pr.Name] = [string]$pr.Enabled }
    } catch { $fw.err = Txt $_.Exception.Message 160 }
    if ($sc.state -eq 'ok') {
        try {
            $fw.prods = @(Get-CimInstance -Namespace 'root/SecurityCenter2' -ClassName FirewallProduct -ErrorAction Stop | ForEach-Object { @{ n = (Txt $_.displayName 120); ps = (Num $_.productState) } })
        } catch { $fw.prods = @() }
    }

    # --- Microsoft Defender --------------------------------------------------------------------
    $def = [ordered]@{ k = 'def'; present = $false }
    $windefend = Get-Service -Name 'WinDefend' -ErrorAction SilentlyContinue
    if ($windefend) { $def.svcState = [string]$windefend.Status }
    $mpOk = $false
    if (Get-Command -Name Get-MpComputerStatus -ErrorAction SilentlyContinue) {
        try {
            $s = Get-MpComputerStatus -ErrorAction Stop
            $mpOk = $true
            $def.present = $true
            $def.mode = Txt $s.AMRunningMode 40
            $def.svc = $s.AMServiceEnabled
            $def.av = $s.AntivirusEnabled
            $def.rtp = $s.RealTimeProtectionEnabled
            $def.tp = $s.IsTamperProtected
            $def.sigAge = Num $s.AntivirusSignatureAge
            $def.sigAt = Unix $s.AntivirusSignatureLastUpdated
            $def.sigVer = Txt $s.AntivirusSignatureVersion 40
            $def.engVer = Txt $s.AMEngineVersion 40
            $def.prodVer = Txt $s.AMProductVersion 40
            $def.qs = Unix $s.QuickScanEndTime
            $def.fs = Unix $s.FullScanEndTime
        } catch {
            $def.present = [bool]$windefend
            $def.err = Txt $_.Exception.Message 200
        }
    } else {
        $def.present = [bool]$windefend
        $def.err = 'Get-MpComputerStatus fehlt (Defender-Modul nicht vorhanden)'
    }

    # --- Bedrohungen (Defender, letzte 30 Tage) -----------------------------------------------
    $thrLines = New-Object System.Collections.Generic.List[object]
    $thrTotal = 0
    if ($mpOk) {
        try {
            $names = @{}
            try {
                foreach ($t in @(Get-MpThreat -ErrorAction Stop)) { $names[[string]$t.ThreatID] = @{ n = (Txt $t.ThreatName 120); sev = (Num $t.SeverityID) } }
            } catch { $names = @{} }
            $det = @(Get-MpThreatDetection -ErrorAction Stop | Where-Object { $_.InitialDetectionTime -gt $Since } | Sort-Object InitialDetectionTime -Descending)
            $thrTotal = $det.Count
            foreach ($d in @($det | Select-Object -First $MaxThreats)) {
                $info = $names[[string]$d.ThreatID]
                $tname = ''
                $tsev = $null
                if ($info) { $tname = $info.n; $tsev = $info.sev }
                $res = ''
                $all = @($d.Resources)
                if ($all.Count -gt 0) { $res = Txt $all[0] 200 }
                $thrLines.Add([ordered]@{ k = 'thr'; id = (Txt $d.DetectionID 80); tid = (Num $d.ThreatID); n = $tname; sev = $tsev
                    st = (Num $d.ThreatStatusID); ok = $d.ActionSuccess; act = (Num $d.CleaningActionID); t = (Unix $d.InitialDetectionTime)
                    rt = (Unix $d.RemediationTime); p = $res; nres = $all.Count })
            }
        } catch {
            $def.thrErr = Txt $_.Exception.Message 160
            $partial.Add('Bedrohungen nicht lesbar')
        }
    }

    # --- Drittprodukte ueber Dienste und Registry ----------------------------------------------
    $uninstall = @()
    foreach ($root in @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*')) {
        try { $uninstall += @(Get-ItemProperty -Path $root -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName } | Select-Object DisplayName, DisplayVersion) } catch { }
    }
    $tpLines = New-Object System.Collections.Generic.List[object]
    foreach ($v in $Vendors) {
        $services = @(Get-Service -Name $v.svc -ErrorAction SilentlyContinue)
        $reg = @($uninstall | Where-Object { $_.DisplayName -match $v.rx } | Select-Object -First 1)
        if (-not $services.Count -and -not $reg.Count) { continue }
        $running = @($services | Where-Object { [string]$_.Status -eq 'Running' })
        $svcName = ''
        if ($running.Count) { $svcName = [string]$running[0].Name } elseif ($services.Count) { $svcName = [string]$services[0].Name }
        $ver = ''
        $disp = ''
        if ($reg.Count) { $ver = Txt $reg[0].DisplayVersion 40; $disp = Txt $reg[0].DisplayName 120 }
        if (-not $ver -and $svcName) {
            try {
                $w = Get-CimInstance -ClassName Win32_Service -Filter ("Name='" + ($svcName -replace "'", "''") + "'") -ErrorAction Stop
                $exe = ([string]$w.PathName).Trim()
                if ($exe -match '^"([^"]+)"') { $exe = $Matches[1] } elseif ($exe -match '^(\S+\.exe)') { $exe = $Matches[1] }
                if ($exe -and (Test-Path -LiteralPath $exe)) { $ver = Txt (Get-Item -LiteralPath $exe).VersionInfo.ProductVersion 40 }
            } catch { $ver = '' }
        }
        $tpLines.Add([ordered]@{ k = 'tp'; key = $v.key; inst = $true; run = [bool]$running.Count; svc = $svcName; svcs = $services.Count; ver = $ver; n = $disp })
    }

    Write-Output ("ERGEBNIS: Virenschutz gelesen - Sicherheitscenter: " + $sc.state + ", " + $prodLines.Count + " Produkt(e), Defender: " + $(if ($def.present) { 'vorhanden' } else { 'nicht vorhanden' }) + ", " + $tpLines.Count + " Drittprodukt(e), " + $thrTotal + " Erkennung(en) in 30 Tagen")
    Emit ([ordered]@{ k = 'hdr'; v = 1; host = $env:COMPUTERNAME; at = (Unix (Get-Date)); os = $osName; pt = $productType; sc = $sc; partial = @($partial) })
    foreach ($l in $prodLines) { Emit $l }
    Emit $fw
    Emit $def
    foreach ($l in $tpLines) { Emit $l }
    foreach ($l in $thrLines) { Emit $l }
    Emit ([ordered]@{ k = 'end'; prods = $prodLines.Count; tps = $tpLines.Count; thr = $thrLines.Count; thrTotal = $thrTotal })
    if ($partial.Count) { exit 1 }
    exit 0
} catch {
    Write-Output "ERGEBNIS: Fehler bei der Virenschutz-Abfrage - $($_.Exception.Message)"
    Emit ([ordered]@{ k = 'err'; m = (Txt $_.Exception.Message 300) })
    exit 2
}
