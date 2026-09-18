<#
  die IT-Dokumentation (doku) - Windows-Server-Export (Version 2)
  --------------------------------------------------
  Read-only inventory script: liest Servername, IP/Domaene/DNS/Gateway, Betriebssystem, alle
  lokalen bzw. Active-Directory-Benutzer UND (falls Active Directory vorhanden) alle Computer/PCs
  der Domaene aus und schreibt alles als eine JSON-Datei auf den Desktop. Nichts wird veraendert -
  die Datei wird anschliessend manuell in die IT-Dokumentation (doku) hochgeladen (Kunde -> IT-Dokumentation ->
  Geraete -> Geraete-Import). Eine einzige Ausnahme von "nichts wird ins Netz geschickt":
  fuer die oeffentliche IP fragt das Skript kurz einen externen "was ist meine IP"-Dienst ab (kein
  Datenversand, nur die eigene sichtbare Adresse kommt zurueck) - schlaegt das fehl (kein Internet,
  Firewall), bleibt das Feld einfach leer statt den Export abzubrechen.

  NEU in Version 2 - alles zusaetzliche Quellen fuer Geraete, die in AD gar nicht auftauchen:
    * DHCP-Reservierungen (Name + IP + MAC) und ALLE DHCP-Bereiche statt nur dem ersten
    * DNS-A-Eintraege der eigenen Zone (findet Geraete mit fester Adresse ohne Domaenenbeitritt)
    * Hyper-V-VMs inkl. IP/MAC (werden in doku als eigene Geraete mit Verknuepfung zum Host angelegt)
    * Netzwerkdrucker vom Printserver
    * Serverrollen (DC, Datei, Hyper-V, RDS ...) und die MAC-Adressen des Servers selbst
    * "Zuletzt angemeldet" bei AD-Benutzern und AD-Computern, damit Karteileichen erkennbar sind
  Jeder dieser Bloecke ist einzeln abgesichert: fehlt die jeweilige Rolle/das Modul (kein DHCP-
  Server, kein Hyper-V, kein Printserver), bleibt die Liste einfach leer.

  Ausfuehren: als Administrator in PowerShell auf dem Zielserver starten, z.B.
    powershell -ExecutionPolicy Bypass -File .\export-windows-server.ps1
#>

$ErrorActionPreference = "SilentlyContinue"

# --- Server-Basisdaten ---
$cs   = Get-CimInstance -ClassName Win32_ComputerSystem
$os   = Get-CimInstance -ClassName Win32_OperatingSystem
$bios = Get-CimInstance -ClassName Win32_BIOS

$primaryIp = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object { $_.IPAddress -notlike "169.254.*" -and $_.IPAddress -ne "127.0.0.1" } |
  Select-Object -First 1

$ipAddresses = @(
  Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -notlike "169.254.*" -and $_.IPAddress -ne "127.0.0.1" } |
    Select-Object -ExpandProperty IPAddress
)

# MAC-Adressen der aktiven Netzwerkkarten: in doku der zuverlaessigste Schluessel, um denselben
# Server/PC ueber mehrere Quellen (Skript, RMM, Netzwerk-Scan) hinweg als EIN Geraet zu erkennen -
# Namen und IPs weichen zwischen den Quellen viel oefter ab.
$macAddresses = @(
  Get-NetAdapter -Physical -ErrorAction SilentlyContinue |
    Where-Object { $_.Status -eq "Up" -and $_.MacAddress } |
    Select-Object -ExpandProperty MacAddress
)

# Installierte Serverrollen - sagt, was die Kiste ueberhaupt tut (DC, Datei, Hyper-V, RDS, ...).
# Get-WindowsFeature gibt es nur auf Server-Betriebssystemen, auf einem Client-Windows schlaegt der
# Aufruf fehl und die Liste bleibt leer.
$roles = @()
if (Get-Command Get-WindowsFeature -ErrorAction SilentlyContinue) {
  $roles = @(
    Get-WindowsFeature -ErrorAction SilentlyContinue |
      Where-Object { $_.Installed -and $_.FeatureType -eq "Role" } |
      Select-Object -ExpandProperty DisplayName
  )
}

$server = [ordered]@{
  hostname     = $env:COMPUTERNAME
  domain       = $cs.Domain
  partOfDomain = [bool]$cs.PartOfDomain
  os           = $os.Caption
  ipAddresses  = $ipAddresses
  macAddresses = $macAddresses
  manufacturer = $cs.Manufacturer
  model        = $cs.Model
  serialNumber = $bios.SerialNumber
  roles        = $roles
}

# --- Netzwerk-Basisdaten (fuer die Netzwerk-Uebersicht in doku) ---
$dnsServers = @(
  Get-DnsClientServerAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.ServerAddresses.Count -gt 0 } |
    Select-Object -ExpandProperty ServerAddresses -First 4 |
    Sort-Object -Unique
)
$gateway = (Get-NetRoute -DestinationPrefix "0.0.0.0/0" -ErrorAction SilentlyContinue |
  Sort-Object RouteMetric | Select-Object -First 1 -ExpandProperty NextHop)

# --- DHCP: alle Bereiche + alle Reservierungen ---
# Bisher wurde nur der erste Bereich gelesen. Die Reservierungen sind der eigentliche Gewinn: jede
# ist Name + IP + MAC, und genau die Geraete, die reserviert sind (Drucker, NAS, Kassen, Waagen),
# stehen weder im AD noch tauchen sie im Netzwerk-Scan mit brauchbarem Namen auf.
$dhcpRange = ""
$dhcpScopes = @()
$dhcpReservations = @()
if (Get-Module -ListAvailable -Name DhcpServer) {
  Import-Module DhcpServer -ErrorAction SilentlyContinue
  $scopes = @(Get-DhcpServerv4Scope -ErrorAction SilentlyContinue)
  foreach ($scope in $scopes) {
    $dhcpScopes += [ordered]@{
      name       = $scope.Name
      startRange = [string]$scope.StartRange
      endRange   = [string]$scope.EndRange
      subnetMask = [string]$scope.SubnetMask
    }
    foreach ($r in @(Get-DhcpServerv4Reservation -ScopeId $scope.ScopeId -ErrorAction SilentlyContinue)) {
      $dhcpReservations += [ordered]@{
        name        = $r.Name
        ipAddress   = [string]$r.IPAddress
        macAddress  = [string]$r.ClientId
        description = $r.Description
      }
    }
  }
  # Der erste Bereich bleibt zusaetzlich als Freitext erhalten - das ist das Format, das doku's
  # Netzwerk-Uebersicht im Feld "DHCP-Bereich" erwartet und fuer den Rauschfilter beim Import nutzt.
  if ($dhcpScopes.Count -gt 0) { $dhcpRange = "$($dhcpScopes[0].startRange) - $($dhcpScopes[0].endRange)" }
}

# --- Oeffentliche IP ---
# Haeufigste Ursache dafuer, dass dieses Feld leer blieb: Windows PowerShell 5.1 (Server 2016/2019)
# verhandelt standardmaessig noch TLS 1.0/1.1, api.ipify.org akzeptiert aber nur TLS 1.2 - der
# Aufruf scheitert dann kommentarlos im catch. Deshalb erst das Protokoll hochsetzen, dann mehrere
# Dienste nacheinander probieren (einer davon ueber reines HTTP, falls die Firewall TLS aufbricht),
# und zum Schluss die DNS-Variante ueber OpenDNS, die ganz ohne HTTP auskommt.
$publicIp = ""
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {}
foreach ($uri in @("https://api.ipify.org", "https://ifconfig.me/ip", "https://icanhazip.com", "http://api.ipify.org")) {
  if ($publicIp) { break }
  try {
    $resp = (Invoke-RestMethod -Uri $uri -TimeoutSec 5 -ErrorAction Stop)
    $candidate = ([string]$resp).Trim()
    if ($candidate -match "^\d{1,3}(\.\d{1,3}){3}$") { $publicIp = $candidate }
  } catch {}
}
if (-not $publicIp) {
  try {
    $dnsAnswer = Resolve-DnsName -Name "myip.opendns.com" -Server "resolver1.opendns.com" -Type A -ErrorAction Stop |
      Where-Object { $_.IPAddress } | Select-Object -First 1 -ExpandProperty IPAddress
    if ($dnsAnswer -match "^\d{1,3}(\.\d{1,3}){3}$") { $publicIp = $dnsAnswer }
  } catch {}
}
if (-not $publicIp) {
  Write-Host "Hinweis: oeffentliche IP konnte nicht ermittelt werden (kein Internetzugriff vom Server?) - Feld bleibt leer."
}

$network = [ordered]@{
  dns           = ($dnsServers -join ", ")
  gateway       = $gateway
  ipRangeHint   = if ($primaryIp) { "$($primaryIp.IPAddress)/$($primaryIp.PrefixLength)" } else { "" }
  dhcpRange     = $dhcpRange
  dhcpScopes    = $dhcpScopes
  publicIp      = $publicIp
  domainAdmin   = ""
}

# --- Benutzer: Active Directory bevorzugt (falls Modul + Domaene vorhanden), sonst lokale Konten ---
$users = @()
$adAvailable = $cs.PartOfDomain -and (Get-Module -ListAvailable -Name ActiveDirectory)

if ($adAvailable) {
  Import-Module ActiveDirectory -ErrorAction SilentlyContinue
  $domainAdmins = @()
  try {
    $domainAdmins = (Get-ADGroupMember -Identity "Domain Admins" -Recursive -ErrorAction SilentlyContinue |
      Select-Object -ExpandProperty SamAccountName)
  } catch {}
  # Best-effort only, same as everything else here - a "Domain Admins" group that can't be read
  # (permissions, odd AD setup) just leaves this blank rather than failing the export.
  $network.domainAdmin = ($domainAdmins -join ", ")

  # LastLogonDate kommt mit, damit doku Karteileichen erkennen kann (ein AD voller nie geloeschter
  # Konten ist der Normalfall) - beim Import werden lange inaktive Konten vorausgewaehlt abgewaehlt
  # statt einfach mitimportiert zu werden.
  $adUsers = Get-ADUser -Filter * -Properties EmailAddress, Enabled, DisplayName, LastLogonDate, Department, Title -ErrorAction SilentlyContinue
  foreach ($u in $adUsers) {
    $users += [ordered]@{
      username    = $u.SamAccountName
      displayName = $u.DisplayName
      email       = $u.EmailAddress
      enabled     = [bool]$u.Enabled
      isAdmin     = $domainAdmins -contains $u.SamAccountName
      lastLogon   = if ($u.LastLogonDate) { $u.LastLogonDate.ToString("o") } else { "" }
      department  = $u.Department
      title       = $u.Title
      source      = "ad"
    }
  }
}

if (-not $adAvailable -or $users.Count -eq 0) {
  $localAdmins = @()
  try {
    $localAdmins = (Get-LocalGroupMember -Group "Administrators" -ErrorAction SilentlyContinue |
      Select-Object -ExpandProperty Name)
  } catch {}

  $localUsers = Get-LocalUser -ErrorAction SilentlyContinue
  foreach ($u in $localUsers) {
    $qualifiedName = "$env:COMPUTERNAME\$($u.Name)"
    $users += [ordered]@{
      username    = $u.Name
      displayName = $u.FullName
      email       = ""
      enabled     = [bool]$u.Enabled
      isAdmin     = ($localAdmins -contains $u.Name) -or ($localAdmins -contains $qualifiedName)
      source      = "local"
    }
  }
}

# --- Computer/PCs: nur ueber Active Directory ermittelbar (kein Aequivalent fuer reine
# Arbeitsgruppen-Netzwerke ohne AD - dort muesste stattdessen der Netzwerk-Scan-Import verwendet
# werden, der per IP-Scan auch Nicht-Domaenen-PCs findet). ---
$computers = @()
if ($adAvailable) {
  $adComputers = Get-ADComputer -Filter * -Properties OperatingSystem, IPv4Address, Enabled, Description, LastLogonDate -ErrorAction SilentlyContinue
  foreach ($c in $adComputers) {
    $computers += [ordered]@{
      name        = $c.Name
      os          = $c.OperatingSystem
      ipAddress   = $c.IPv4Address
      enabled     = [bool]$c.Enabled
      description = $c.Description
      lastLogon   = if ($c.LastLogonDate) { $c.LastLogonDate.ToString("o") } else { "" }
    }
  }
}

# --- DNS-A-Eintraege der eigenen Zone ---
# Findet alles, was eine feste Adresse im DNS hat, auch ohne Domaenenbeitritt: Drucker, NAS,
# Switches, Kassensysteme. Bewusst nur A-Records der eigenen Zone, keine Zonentransfers, kein
# Reverse-Lookup. Wildcards, der Zonen-Apex (@) und DomainDnsZones-Servicenamen werden uebersprungen.
$dnsRecords = @()
if ($adAvailable -and (Get-Module -ListAvailable -Name DnsServer)) {
  Import-Module DnsServer -ErrorAction SilentlyContinue
  $zone = $cs.Domain
  foreach ($rec in @(Get-DnsServerResourceRecord -ZoneName $zone -RRType A -ErrorAction SilentlyContinue)) {
    $recName = [string]$rec.HostName
    if ([string]::IsNullOrWhiteSpace($recName)) { continue }
    if ($recName -eq "@" -or $recName -like "*_*" -or $recName -like "*DnsZones*" -or $recName -eq "*") { continue }
    $dnsRecords += [ordered]@{
      name      = $recName
      ipAddress = [string]$rec.RecordData.IPv4Address
    }
  }
}

# --- Hyper-V-VMs ---
# VMs sind bisher nur dokumentiert, wenn sie zufaellig im AD stehen oder der Netzwerk-Scan sie
# erwischt. Hier kommen sie direkt von der Quelle, inkl. MAC/IP ihrer virtuellen Netzwerkkarten
# (IP nur, wenn die Integrationsdienste laufen) - doku legt daraus eigene Geraete an und verknuepft
# sie automatisch mit diesem Host.
$vms = @()
if (Get-Command Get-VM -ErrorAction SilentlyContinue) {
  foreach ($vm in @(Get-VM -ErrorAction SilentlyContinue)) {
    $adapters = @(Get-VMNetworkAdapter -VMName $vm.Name -ErrorAction SilentlyContinue)
    $vmIps = @($adapters | ForEach-Object { $_.IPAddresses } | Where-Object { $_ -and $_ -notmatch ":" })
    $vmMacs = @($adapters | Where-Object { $_.MacAddress -and $_.MacAddress -ne "000000000000" } | Select-Object -ExpandProperty MacAddress)
    $vms += [ordered]@{
      name        = $vm.Name
      state       = [string]$vm.State
      ipAddresses = $vmIps
      macAddresses = $vmMacs
      memoryGB    = [math]::Round($vm.MemoryStartup / 1GB, 1)
      cpuCount    = $vm.ProcessorCount
      generation  = $vm.Generation
      notes       = $vm.Notes
    }
  }
}

# --- Netzwerkdrucker (Printserver) ---
# Nur Drucker mit einem echten Netzwerk-Port (IP im Portnamen oder als PrinterHostAddress) - reine
# Datei-/PDF-/Freigabe-Ports sind keine Geraete, die dokumentiert werden muessen.
$printers = @()
if (Get-Command Get-Printer -ErrorAction SilentlyContinue) {
  $ports = @{}
  foreach ($p in @(Get-PrinterPort -ErrorAction SilentlyContinue)) {
    if ($p.PrinterHostAddress) { $ports[$p.Name] = [string]$p.PrinterHostAddress }
  }
  foreach ($pr in @(Get-Printer -ErrorAction SilentlyContinue)) {
    $ip = ""
    if ($pr.PortName -and $ports.ContainsKey($pr.PortName)) { $ip = $ports[$pr.PortName] }
    if (-not $ip -and $pr.PortName -match "^\d{1,3}(\.\d{1,3}){3}$") { $ip = $pr.PortName }
    if (-not $ip -and $pr.PortName -match "(\d{1,3}(\.\d{1,3}){3})") { $ip = $matches[1] }
    if (-not $ip) { continue }
    $printers += [ordered]@{
      name       = $pr.Name
      ipAddress  = $ip
      driverName = $pr.DriverName
      location   = $pr.Location
      shared     = [bool]$pr.Shared
    }
  }
}

$export = [ordered]@{
  scriptVersion    = 2
  server           = $server
  network          = $network
  users            = $users
  computers        = $computers
  dhcpReservations = $dhcpReservations
  dnsRecords       = $dnsRecords
  vms              = $vms
  printers         = $printers
  exportedAt       = (Get-Date).ToString("o")
}

$outPath = Join-Path ([Environment]::GetFolderPath("Desktop")) "doku-export-$($env:COMPUTERNAME)-$(Get-Date -Format 'yyyy-MM-dd').json"
$json = $export | ConvertTo-Json -Depth 6
# UTF-8 ohne BOM schreiben (Out-File -Encoding utf8 in Windows PowerShell 5.1 wuerde eine BOM
# voranstellen, die JSON-Parser typischerweise nicht automatisch entfernen).
[System.IO.File]::WriteAllText($outPath, $json, (New-Object System.Text.UTF8Encoding $false))

Write-Host "Export geschrieben nach: $outPath"
Write-Host "$($users.Count) Benutzer gefunden ($( if ($adAvailable) { 'Active Directory' } else { 'lokale Konten' } ))."
if ($adAvailable) { Write-Host "$($computers.Count) Computer/PCs in der Domaene gefunden." }
if ($dhcpReservations.Count -gt 0) { Write-Host "$($dhcpReservations.Count) DHCP-Reservierungen gefunden." }
if ($dnsRecords.Count -gt 0)       { Write-Host "$($dnsRecords.Count) DNS-Eintraege gefunden." }
if ($vms.Count -gt 0)              { Write-Host "$($vms.Count) virtuelle Maschinen gefunden." }
if ($printers.Count -gt 0)         { Write-Host "$($printers.Count) Netzwerkdrucker gefunden." }
Write-Host "Diese Datei jetzt in die IT-Dokumentation (doku) hochladen (Kunde -> IT-Dokumentation -> Geraete -> Geraete-Import)."
