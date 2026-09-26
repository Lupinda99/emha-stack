#Requires -Version 5.1
<#
.SYNOPSIS
    Windows-Update (KB) deinstallieren
.DESCRIPTION
    Rueckzug eines Updates, das Geraete lahmlegt (Patch-Notbremse). Ohne $Apply nur pruefen, ob
    das Update installiert ist. Mit $Apply: wusa.exe /uninstall /kb:<Nummer> /quiet /norestart;
    kumulative Updates (LCU), die wusa nicht entfernen kann, ueber Remove-WindowsPackage.
    Neu gestartet wird NICHT - das Ergebnis sagt, ob ein Neustart noetig ist (Warnung).
    Vorher in der Patchverwaltung die Freigabe zurueckziehen, sonst installiert das Wartungsfenster
    das Update wieder.
.NOTES
    emha.app RMM-Skriptbibliothek - uninstall-kb
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function ConvertTo-EmhaBool($Value, [bool]$Default = $false) {
    if ($null -eq $Value -or $Value -eq '') { return $Default }
    if ($Value -is [bool]) { return $Value }
    return [bool]($Value -match '^(?i:true|1|ja|yes)$')
}
$Apply = ConvertTo-EmhaBool $Apply $false
$KbNumber = ([string]$KB) -replace '(?i)^kb', ''

try {
    if ($KbNumber -notmatch '^\d{6,8}$') {
        Write-Output "ERGEBNIS: Keine gueltige KB-Nummer angegeben (z. B. 5034441)"
        exit 2
    }
    $hotfix = Get-HotFix -Id "KB$KbNumber" -ErrorAction SilentlyContinue
    $package = @(Get-WindowsPackage -Online -ErrorAction SilentlyContinue | Where-Object { $_.PackageName -match "(?i)(^|[^0-9a-z])KB$KbNumber([^0-9]|$)" -and $_.PackageState -eq 'Installed' })
    if (-not $hotfix -and -not $package.Count) {
        Write-Output "ERGEBNIS: KB$KbNumber ist auf diesem Geraet nicht installiert"
        exit 1
    }
    if (-not $Apply) {
        Write-Output "ERGEBNIS: KB$KbNumber ist installiert$(if ($hotfix) { " seit $($hotfix.InstalledOn)" }) - mit Apply wird es deinstalliert"
        exit 0
    }
    $proc = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\wusa.exe') -ArgumentList "/uninstall /kb:$KbNumber /quiet /norestart" -Wait -PassThru
    $code = $proc.ExitCode
    $how = 'wusa'
    # 0x80070057 bzw. 87: wusa kann kumulative Updates nicht entfernen -> Paketverwaltung.
    if ($code -ne 0 -and $code -ne 3010 -and $package.Count) {
        $how = 'Remove-WindowsPackage'
        $r = $null
        foreach ($p in $package) { $r = Remove-WindowsPackage -Online -PackageName $p.PackageName -NoRestart }
        $code = if ($r -and $r.RestartNeeded) { 3010 } else { 0 }
    }
    switch ($code) {
        0 { Write-Output "ERGEBNIS: KB$KbNumber deinstalliert ($how)"; exit 0 }
        3010 { Write-Output "ERGEBNIS: KB$KbNumber deinstalliert ($how) - Neustart noetig"; exit 1 }
        2359303 { Write-Output "ERGEBNIS: KB$KbNumber ist nicht installiert (wusa)"; exit 1 }
        default { Write-Output "ERGEBNIS: Deinstallation von KB$KbNumber fehlgeschlagen ($how, Code $code)"; exit 2 }
    }
} catch {
    Write-Output "ERGEBNIS: Fehler beim Deinstallieren - $($_.Exception.Message)"
    exit 2
}
