# Baut die DataDirGuard-Probe und startet sie mit erhöhten Rechten (Windows fragt nach).
# Ergebnis: Textdatei, Vorgabe %TEMP%\datadir-probe.txt; letzte Zeile „ERGEBNIS: BESTANDEN“.
# Fasst weder C:\ProgramData\EMHA noch einen laufenden Agenten an (siehe Program.cs).
#
#   pwsh agent/tools/datadir-probe/probe.ps1 [-Result <Datei>]
param([string]$Result = (Join-Path $env:TEMP 'datadir-probe.txt'))
$ErrorActionPreference = 'Stop'
$out = Join-Path $env:TEMP 'datadir-probe-build'
dotnet build (Join-Path $PSScriptRoot 'datadir-probe.csproj') -c Release -o $out --nologo -v quiet
if ($LASTEXITCODE -ne 0) { throw 'Bau gescheitert' }
if (Test-Path $Result) { Remove-Item $Result -Confirm:$false }
$p = Start-Process -FilePath (Join-Path $out 'datadir-probe.exe') -ArgumentList "`"$Result`"" -Verb RunAs -WindowStyle Hidden -Wait -PassThru
Get-Content $Result
exit $p.ExitCode
