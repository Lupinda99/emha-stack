<#
.SYNOPSIS
  Baut den Agenten auf dem Build-Rechner und signiert EXE und MSI auf diesem Arbeitsplatz.

.DESCRIPTION
  Der private Schlüssel des Code-Signing-Zertifikats verlässt den Arbeitsplatz des Betreibers nie
  (wie der Release-Schlüssel, sign-release.mjs). Gebaut wird trotzdem im Container auf dem
  Build-Rechner (build.sh), deshalb in zwei Stufen:

    1. Stand HEAD dorthin kopieren, Tests und EXE bauen     (BUILD_STAGE=exe)
    2. EXE holen, hier signieren, zurücklegen
    3. MSI mit der signierten EXE bauen                     (BUILD_STAGE=msi)
    4. MSI holen, hier signieren
    5. Prüfen: beide Dateien unverändert und vom angehefteten Zertifikat signiert

  Der Build-Rechner bleibt dabei eine Vertrauensstelle: signiert wird, was er liefert. Die gebaute
  EXE wird auf diesem Arbeitsplatz deshalb nie gestartet.

  Signiert wird mit dem Zertifikat aus dem Speicher Eigene Zertifikate des angemeldeten Benutzers, dessen
  SHA-256 in Emha.Collector/UpdateKeys.cs angeheftet ist (PinnedSignerSha256). Ein selbst
  ausgestelltes Zertifikat legt man einmalig so an und trägt die ausgegebene Prüfsumme dort ein:

    $c = New-SelfSignedCertificate -Type CodeSigningCert -Subject "CN=<Name> Agent" `
           -KeyAlgorithm RSA -KeyLength 3072 -HashAlgorithm SHA256 -KeyUsage DigitalSignature `
           -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddYears(10)
    [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($c.RawData)).ToLower()

  Zertifikat samt Schlüssel danach sichern (certmgr.msc → Exportieren mit privatem Schlüssel,
  Kennwort in den Tresor): geht es verloren, lassen sich bestehende Agenten nur noch von Hand
  aktualisieren.

.EXAMPLE
  pwsh agent/release/build-signed.ps1 -Server root@build.example
  Ergebnis in agent/dist. Danach: node agent/release/sign-release.mjs --msi agent/dist/EmhaCollector.msi
  --version <x.y.z> und MSI, Manifest und Signatur unter RMM › Agent-Versionen hochladen.
#>
[CmdletBinding()]
param(
  # SSH-Ziel des Build-Rechners (Docker nötig), z. B. root@build.example
  [Parameter(Mandatory)] [string] $Server,
  # Arbeitsordner dort; darin wird der Unterordner emha-agent-build bei jedem Lauf neu angelegt
  [string] $RemoteBase = "/opt/work",
  # Sichtbarer Markenname (Whitelabel), wie AGENT_BRAND in build.sh
  [string] $Brand = "",
  [string] $TimestampServer = "http://timestamp.digicert.com",
  [string] $SshKey = ""
)
$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

if ($Brand -and $Brand -notmatch '^[A-Za-z0-9][A-Za-z0-9 .&-]{0,39}$') { throw "Brand ungültig: '$Brand'" }
if ($RemoteBase -notmatch '^/[A-Za-z0-9._/-]+$') { throw "RemoteBase ungültig: '$RemoteBase'" }

$repo = (& git -C $PSScriptRoot rev-parse --show-toplevel).Trim()
$dist = Join-Path $repo "agent/dist"
$remote = "$($RemoteBase.TrimEnd('/'))/emha-agent-build"
$sshArgs = @("-o", "BatchMode=yes"); if ($SshKey) { $sshArgs += @("-i", $SshKey) }

function Invoke-Native([string] $what, [scriptblock] $call) {
  & $call
  if ($LASTEXITCODE -ne 0) { throw "$what ist fehlgeschlagen (Rückgabe $LASTEXITCODE)" }
}
function Invoke-Remote([string] $what, [string] $command) { Invoke-Native $what { & ssh @sshArgs $Server $command } }

# --- Zertifikat: das angeheftete, mit privatem Schlüssel ---
$pins = @(Select-String -Path (Join-Path $repo "agent/Emha.Collector/UpdateKeys.cs") -Pattern '"([0-9a-fA-F]{64})"' -AllMatches |
  ForEach-Object { $_.Matches } | ForEach-Object { $_.Groups[1].Value.ToLowerInvariant() })
if ($pins.Count -eq 0) { throw "In UpdateKeys.cs ist kein Zertifikat angeheftet (PinnedSignerSha256)." }
function Get-CertSha256($c) { [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($c.RawData)).ToLowerInvariant() }
$cert = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert |
  Where-Object { $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) -and ($pins -contains (Get-CertSha256 $_)) } |
  Sort-Object NotAfter -Descending | Select-Object -First 1
if (-not $cert) { throw "Kein angeheftetes Code-Signing-Zertifikat mit privatem Schlüssel im Speicher Eigene Zertifikate gefunden." }
Write-Host "Zertifikat: $($cert.Subject)  (gültig bis $($cert.NotAfter.ToString('yyyy-MM-dd')))"

# --- Stand: genau HEAD, nichts Unversioniertes ---
if (& git -C $repo status --porcelain -- agent) { throw "agent/ hat nicht eingecheckte Änderungen — gebaut wird der Stand HEAD, also erst committen." }
$head = (& git -C $repo rev-parse --short HEAD).Trim()
Write-Host "Stand: $head"

function Sign-Here([string] $file) {
  $r = Set-AuthenticodeSignature -FilePath $file -Certificate $cert -HashAlgorithm SHA256 -TimestampServer $TimestampServer
  # Ein selbst ausgestelltes Zertifikat meldet hier UnknownError (kein vertrauenswürdiger
  # Aussteller) — das ist erwartet. Entscheidend sind Unterzeichner und Zeitstempel.
  if (-not $r.SignerCertificate -or $r.SignerCertificate.Thumbprint -ne $cert.Thumbprint -or $r.Status -in "HashMismatch", "NotSigned") {
    throw "Signieren von $file fehlgeschlagen: $($r.Status) — $($r.StatusMessage)"
  }
  if (-not $r.TimeStamperCertificate) { throw "$file hat keinen Zeitstempel bekommen ($TimestampServer erreichbar?)" }
  Write-Host "  signiert: $(Split-Path $file -Leaf)"
}

New-Item -ItemType Directory -Force $dist | Out-Null
$tar = Join-Path ([IO.Path]::GetTempPath()) "emha-agent-$head.tar"
try {
  Write-Host "`n=== 1/5  Stand auf den Build-Rechner ==="
  Invoke-Native "git archive" { & git -C $repo -c core.autocrlf=false archive --format=tar -o $tar HEAD agent }
  Invoke-Remote "Arbeitsordner anlegen" "rm -rf '$remote' && mkdir -p '$remote'"
  Invoke-Native "Hochladen" { & scp @sshArgs -q $tar "${Server}:$remote/src.tar" }
  Invoke-Remote "Auspacken" "cd '$remote' && tar -xf src.tar && rm src.tar && chmod +x agent/build.sh"

  $stageEnv = "BUILD_STAGE={0}" + $(if ($Brand) { " AGENT_BRAND='$Brand'" } else { "" })
  Write-Host "`n=== 2/5  Tests und EXE ==="
  Invoke-Remote "Build der EXE" "cd '$remote/agent' && $($stageEnv -f 'exe') ./build.sh"
  $exe = Join-Path $dist "EmhaCollector.exe"
  Invoke-Native "Holen der EXE" { & scp @sshArgs -q "${Server}:$remote/agent/dist/EmhaCollector.exe" $exe }

  Write-Host "`n=== 3/5  EXE signieren ==="
  Sign-Here $exe
  Invoke-Native "Zurücklegen der EXE" { & scp @sshArgs -q $exe "${Server}:$remote/agent/dist/EmhaCollector.exe" }

  Write-Host "`n=== 4/5  MSI ==="
  Invoke-Remote "Build der MSI" "cd '$remote/agent' && $($stageEnv -f 'msi') ./build.sh"
  $msi = Join-Path $dist "EmhaCollector.msi"
  Invoke-Native "Holen der MSI" { & scp @sshArgs -q "${Server}:$remote/agent/dist/EmhaCollector.msi" "${Server}:$remote/agent/dist/VERSION" $dist }
  Sign-Here $msi

  Write-Host "`n=== 5/5  Prüfung ==="
  # Bewusst OHNE die gebaute EXE zu starten: sie kommt vom Build-Rechner, und auf diesem
  # Arbeitsplatz liegen die Schlüssel. Geprüft wird, was der Selbstupdater auch prüft — unverändert
  # und vom angehefteten Zertifikat signiert. Das Urteil des Agenten selbst gibt auf einem
  # Testrechner: EmhaCollector.exe --verify-package <Datei>.
  foreach ($f in $exe, $msi) {
    $sig = Get-AuthenticodeSignature -FilePath $f
    if ($sig.Status -notin "Valid", "UnknownError" -or -not $sig.SignerCertificate -or ($pins -notcontains (Get-CertSha256 $sig.SignerCertificate))) {
      throw "$(Split-Path $f -Leaf) würde vom Agenten abgelehnt: $($sig.Status) — $($sig.StatusMessage)"
    }
    Write-Host "  $(Split-Path $f -Leaf): unverändert, signiert vom angehefteten Zertifikat"
  }
}
finally {
  Remove-Item $tar -ErrorAction SilentlyContinue
  & ssh @sshArgs $Server "rm -rf '$remote'" 2>$null
}

$version = (Get-Content (Join-Path $dist "VERSION") -Raw).Trim()
Write-Host "`nFertig — Version $version, Stand $head, in $dist"
foreach ($f in $exe, $msi) { Write-Host ("  {0,-22} {1}" -f (Split-Path $f -Leaf), (Get-FileHash $f -Algorithm SHA256).Hash.ToLowerInvariant()) }
Write-Host @"

Weiter:
  node agent/release/sign-release.mjs --msi agent/dist/EmhaCollector.msi --version $version
  MSI, Manifest und Signatur unter RMM › RMM-Einstellungen › Erweitert › Agent-Versionen hochladen;
  EXE, MSI und VERSION für das Download-Fenster in den Ordner agent/dist des Servers legen.
"@
