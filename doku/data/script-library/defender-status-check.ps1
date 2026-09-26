#Requires -Version 5.1
<#
.SYNOPSIS
    Pruefskript: Virenschutz aktiv, Signaturen aktuell, keine offene Bedrohung
.DESCRIPTION
    Fuer Checks (Exitcode 0 = in Ordnung). Prueft Microsoft Defender ueber Get-MpComputerStatus:
    Dienst und Echtzeitschutz an, Signaturen nicht aelter als $MaxSignatureAgeDays Tage (Vorgabe 3),
    keine aktive, nicht entfernte Bedrohung. Laeuft Defender im passiven Modus (anderer
    Virenschutz), wird auf Arbeitsplaetzen das Windows-Sicherheitscenter gefragt: mindestens ein
    Virenschutz an und aktuell.
    Fehler (2): kein Virenschutz aktiv, Echtzeitschutz aus, Signaturen zu alt, Bedrohung offen.
    Warnung (1): nicht pruefbar (Server mit Fremd-Virenschutz ohne Sicherheitscenter),
    Manipulationsschutz aus.
.NOTES
    emha.app RMM-Skriptbibliothek - defender-status-check
    Exit 0 = OK, 1 = Warnung, 2 = Fehler.
    Parameter kommen als vorab gesetzte Variablen herein (kein param()-Block), siehe
    Skriptbibliothek-Detailseite. Ohne Uebernahme (z.B. beim reinen Syntaxtest) sind sie leer -
    jedes Skript faellt dann auf einen sicheren, nicht-veraendernden Standardwert zurueck.
#>

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$MaxAge = 3
if ($MaxSignatureAgeDays -and ([string]$MaxSignatureAgeDays -match '^\d{1,3}$')) { $MaxAge = [int]$MaxSignatureAgeDays }

# Zustand eines Produkts aus root/SecurityCenter2 (productState, hex 0xAABBCC):
# BB 10/11 = an, CC 00 = Signaturen aktuell.
function Read-ProductState([int]$State) {
    $hex = '{0:X6}' -f $State
    return @{ on = @('10', '11') -contains $hex.Substring(2, 2); current = $hex.Substring(4, 2) -eq '00' }
}

try {
    $lines = New-Object System.Collections.Generic.List[string]
    $errors = New-Object System.Collections.Generic.List[string]
    $warnings = New-Object System.Collections.Generic.List[string]

    $mp = $null
    try { $mp = Get-MpComputerStatus -ErrorAction Stop } catch { $mp = $null }
    $defenderActive = $mp -and $mp.AMServiceEnabled -and $mp.AntivirusEnabled -and ($mp.AMRunningMode -ne 'Passive Mode') -and ($mp.AMRunningMode -ne 'SxS Passive Mode')

    if ($defenderActive) {
        $lines.Add("  Defender: Modus $($mp.AMRunningMode), Echtzeitschutz $($mp.RealTimeProtectionEnabled), Signaturen $($mp.AntivirusSignatureAge) Tag(e) alt ($($mp.AntivirusSignatureVersion))")
        if (-not $mp.RealTimeProtectionEnabled) { $errors.Add('Echtzeitschutz ist aus') }
        if ($mp.AntivirusSignatureAge -gt $MaxAge) { $errors.Add("Signaturen $($mp.AntivirusSignatureAge) Tage alt (erlaubt $MaxAge)") }
        if ($mp.PSObject.Properties['IsTamperProtected'] -and -not $mp.IsTamperProtected) { $warnings.Add('Manipulationsschutz ist aus') }
        try {
            $open = @(Get-MpThreat -ErrorAction Stop | Where-Object { $_.IsActive })
            if ($open.Count) { $errors.Add("$($open.Count) aktive Bedrohung(en): $(($open | Select-Object -First 3 | ForEach-Object { $_.ThreatName }) -join ', ')") }
        } catch { $warnings.Add('Bedrohungsliste nicht lesbar') }
    } else {
        $products = @()
        try { $products = @(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct -ErrorAction Stop) } catch { $products = @() }
        if ($products.Count) {
            $good = $false
            foreach ($p in $products) {
                $st = Read-ProductState ([int]$p.productState)
                $lines.Add("  $($p.displayName): $(if ($st.on) { 'an' } else { 'aus' }), Signaturen $(if ($st.current) { 'aktuell' } else { 'veraltet' })")
                if ($st.on -and $st.current) { $good = $true }
            }
            if (-not $good) { $errors.Add('kein Virenschutz ist zugleich an und aktuell') }
        } elseif ($mp) {
            $lines.Add("  Defender: Modus $($mp.AMRunningMode), Dienst $($mp.AMServiceEnabled), Virenschutz $($mp.AntivirusEnabled)")
            $errors.Add('Defender ist nicht aktiv und kein anderer Virenschutz meldet sich')
        } else {
            $warnings.Add('Virenschutz nicht pruefbar (kein Defender, kein Sicherheitscenter - Server mit Fremd-Virenschutz?)')
        }
    }

    $status = if ($errors.Count) { 2 } elseif ($warnings.Count) { 1 } else { 0 }
    $summary = if ($errors.Count) { $errors -join '; ' } elseif ($warnings.Count) { $warnings -join '; ' } else { 'Virenschutz aktiv und aktuell' }
Write-Output "ERGEBNIS: $summary"
Write-Output ""
Write-Output "Details:"
$lines | ForEach-Object { Write-Output $_ }
$warnings | ForEach-Object { Write-Output "  Hinweis: $_" }
exit $status
} catch {
    Write-Output "ERGEBNIS: Fehler bei der Virenschutz-Pruefung - $($_.Exception.Message)"
    exit 2
}
