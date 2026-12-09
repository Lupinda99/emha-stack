#!/bin/bash
# Baut EmhaCollector.exe und EmhaCollector.msi im Container — damit auf keinem Arbeitsplatz ein
# .NET-SDK stehen muss und zwei Builds desselben Standes dasselbe Ergebnis liefern.
#
# Der Build läuft auf Linux und erzeugt trotzdem ein Windows-Binary und ein Windows-Installerpaket;
# dafür sorgen EnableWindowsTargeting in der csproj und WiX ab Version 4, das plattformübergreifend
# arbeitet.
#
# Aufruf:  ./build.sh                  (Marke EMHA)
#          AGENT_BRAND="IT Muster" ./build.sh   (Whitelabel: sichtbarer Name in EXE und MSI)
#          BUILD_STAGE=exe ./build.sh   nur Tests und EXE — danach kann die EXE auf einem anderen
#          BUILD_STAGE=msi ./build.sh   Rechner signiert werden, bevor sie ins MSI wandert
#                                       (agent/release/build-signed.ps1 macht genau das)
# Ergebnis: agent/dist/EmhaCollector.exe
#           agent/dist/EmhaCollector.msi
set -euo pipefail

cd "$(dirname "$0")"
OUT="$(pwd)/dist"
mkdir -p "$OUT"

# Die Version steht ausschließlich in der csproj. Das MSI-Paket bekommt sie von hier übergeben,
# statt sie ein zweites Mal zu führen — zwei Stellen laufen irgendwann auseinander, und das Ergebnis
# wäre ein Update, das Windows nicht als Update erkennt.
VERSION="$(sed -n 's:.*<Version>\(.*\)</Version>.*:\1:p' Emha.Collector/Emha.Collector.csproj | head -1)"
[ -n "$VERSION" ] || { echo "Version nicht aus der csproj lesbar" >&2; exit 1; }

# Windows Installer verlangt bei geänderter Version eine neue Product-Id, die UpgradeCode bleibt
# dieselbe. Aus beiden deterministisch abgeleitet: derselbe Stand ergibt immer dieselbe Id, ein
# erneuter Build erzeugt also kein abweichendes Paket.
PRODUCT_ID="$(python3 -c "
import uuid
ns = uuid.UUID('7C4F1B2E-5A93-4D18-9E6C-2B8F0A3D7E51')
print(str(uuid.uuid5(ns, 'EmhaCollector $VERSION')).upper())
")"

# Sichtbarer Markenname (Whitelabel) für EXE und MSI; technische Namen bleiben fest (siehe csproj).
BRAND="${AGENT_BRAND:-EMHA}"
[[ "$BRAND" =~ ^[A-Za-z0-9][A-Za-z0-9\ .\&-]{0,39}$ ]] || { echo "AGENT_BRAND ungültig: '$BRAND'" >&2; exit 1; }

STAGE="${BUILD_STAGE:-all}"
case "$STAGE" in all|exe|msi) ;; *) echo "BUILD_STAGE ungültig: '$STAGE' (all, exe oder msi)" >&2; exit 1 ;; esac

echo "Version: $VERSION   Product-Id: $PRODUCT_ID   Marke: $BRAND   Stufe: $STAGE"
echo


# Signieren, falls ein Zertifikat hinterlegt ist. Ohne Zertifikat wird uebersprungen — der Build
# soll auf einem Rechner ohne Schluessel weiterhin durchlaufen.
#
# EMHA_CERT      Pfad zu einer PFX-Datei
# EMHA_CERT_PASS Kennwort dazu
#
# WICHTIG: das funktioniert nur mit einem Zertifikat, das als Datei vorliegt. Seit der
# CA/Browser-Forum-Anforderung von 2023 liegen neue Code-Signing-Schluessel auf einem
# Hardware-Token oder in einem Cloud-HSM — dann muss hier stattdessen signtool auf einem Windows
# mit angestecktem Token laufen, oder der Cloud-Signierdienst des Ausstellers. Der Aufruf bleibt
# derselbe, nur der Signierer wechselt.
#
# Liegt der Schluessel auf dem Arbeitsplatz des Betreibers (der Normalfall, auch beim selbst
# ausgestellten Zertifikat): EMHA_CERT leer lassen und agent/release/build-signed.ps1 von dort
# starten — es baut hier in zwei Stufen und signiert dazwischen auf dem Arbeitsplatz.
sign_if_possible() {
  [ -n "${EMHA_CERT:-}" ] || { echo "  (nicht signiert — kein EMHA_CERT gesetzt)"; return 0; }
  [ -f "$EMHA_CERT" ] || { echo "  (nicht signiert — $EMHA_CERT nicht gefunden)"; return 0; }
  docker run --rm -v "$(pwd):/src" -v "$EMHA_CERT:/cert.pfx:ro" -w /src emha-wixl     osslsigncode sign -pkcs12 /cert.pfx -pass "${EMHA_CERT_PASS:-}"       -n "$BRAND Collector" -i "https://emha.app"       -ts http://timestamp.digicert.com       -in "$1" -out "$1.signed" >/dev/null
  mv "$1.signed" "$1"
  echo "  signiert: $1"
}

if [ "$STAGE" != "msi" ]; then

# Programmsymbol nur erzeugen, wenn es fehlt. Es aendert sich praktisch nie, und der Lauf braucht
# einen eigenen Container samt Paketinstallation — das gehoert nicht in jeden Build.
if [ ! -f Emha.Collector/emha.ico ]; then
  echo "=== 0/2  emha.ico ==="
  docker run --rm     -v "$(pwd)/Installer:/in:ro"     -v "/opt/stack/shared/fonts:/fonts:ro"     -v "$(pwd)/Emha.Collector:/out"     debian:12-slim bash -c '
      apt-get update -qq >/dev/null
      apt-get install -y -qq --no-install-recommends python3-pil python3-fonttools python3-brotli >/dev/null
      python3 /in/make-icon.py
    '
  echo
fi

echo "=== Tests  (plattformneutrale Logik unter Linux, seit 2.7) ==="
# Postausgang, Uhrzeit, Credential-Rückfall, Abbruch-Register, Token-Datei: alles, was nicht an
# Registry/DPAPI/WMI hängt, liegt in Emha.Collector/Core und wird hier vor dem Build geprüft. Rot
# heißt: kein Paket. SKIP_TESTS=1 nur für den Notfall.
if [ "${SKIP_TESTS:-0}" != "1" ]; then
  docker run --rm --memory=2500m --memory-swap=2500m --cpus=2 \
    -v "$(pwd):/src" \
    -v emha_nuget:/root/.nuget/packages \
    -w /src/Emha.Collector.Tests \
    mcr.microsoft.com/dotnet/sdk:8.0 \
    dotnet test -c Release --nologo
  echo
fi

echo "=== 1/2  EmhaCollector.exe ==="
# Speicher und CPU begrenzt: der Build läuft auf dem Produktiv-VPS (8 GB, ohne Swap) neben dem
# ganzen Stack. Ein ungebremster Restore+Trim hat dort am 2026-09-24 den Rechner zum Stehen
# gebracht — lieber scheitert der Build mit "Out of memory" als der Server.
docker run --rm --memory=2500m --memory-swap=2500m --cpus=2 \
  -v "$(pwd):/src" \
  -v emha_nuget:/root/.nuget/packages \
  -w /src/Emha.Collector \
  mcr.microsoft.com/dotnet/sdk:8.0 \
  dotnet publish -c Release -r win-x64 -o /src/dist "-p:BrandName=$BRAND"

# Die Begleitdateien aus dem Publish-Ordner interessieren nicht — geliefert wird eine einzige EXE.
find "$OUT" -type f ! -name 'EmhaCollector.exe' ! -name 'EmhaCollector.msi' -delete
find "$OUT" -mindepth 1 -type d -empty -delete 2>/dev/null || true

sign_if_possible dist/EmhaCollector.exe

fi   # STAGE != msi

if [ "$STAGE" = "exe" ]; then
  echo
  echo "EXE gebaut: $OUT/EmhaCollector.exe — signieren, zurücklegen, dann BUILD_STAGE=msi."
  exit 0
fi
[ -f dist/EmhaCollector.exe ] || { echo "dist/EmhaCollector.exe fehlt — zuerst BUILD_STAGE=exe" >&2; exit 1; }

echo
echo "=== 2/2  EmhaCollector.msi ==="
# Gebaut mit wixl (msitools), nicht mit dem offiziellen WiX-Toolset: das läuft ab v4 ausdrücklich
# nur unter Windows und bricht beim Linux-Build schon an einem gewöhnlichen Verzeichnisnamen ab.
docker build -q -t emha-wixl Installer/ >/dev/null
docker run --rm -v "$(pwd):/src" -w /src emha-wixl \
  --arch x64 \
  -D "Version=$VERSION" \
  -D "ProductId=$PRODUCT_ID" \
  -D "Brand=$BRAND" \
  -o dist/EmhaCollector.msi Installer/Package.wxs

# wixl schreibt KEINE Dateiversion in die File-Tabelle. Ohne sie haelt Windows Installer eine
# bereits installierte, versionierte EXE fuer "neuer" und ueberspringt die Datei beim Upgrade —
# die Setup-Aktion scheitert dann mit 2753 und die Installation rollt zurueck (2026-09-16,
# 1.3.0 → 2.0.1 auf dem Test-PC). Deshalb die Version aus der csproj nachtragen.
docker run --rm --entrypoint msibuild -v "$(pwd):/src" -w /src emha-wixl \
  dist/EmhaCollector.msi -q "UPDATE File SET Version = '$VERSION.0' WHERE File = 'EmhaCollectorExe'"
echo "  File-Version gesetzt: $VERSION.0"

# wixl wertet Before/After an Custom-Aktionen nicht aus (2.7.0: RunUninstall auf Sequence 1,
# jede Deinstallation endete mit 1603). Deshalb die fertige Tabelle pruefen: beide Aktionen
# muessen innerhalb des Installationsskripts liegen, RunUninstall vor RemoveFiles, RunSetup
# nach WriteRegistryValues.
SEQ="$(docker run --rm --entrypoint msiinfo -v "$(pwd):/src" -w /src emha-wixl \
  export dist/EmhaCollector.msi InstallExecuteSequence | tr -d '\r')"
seq_of() { printf '%s\n' "$SEQ" | awk -F'\t' -v a="$1" '$1 == a { print $3 }'; }
INIT="$(seq_of InstallInitialize)"; RMF="$(seq_of RemoveFiles)"; WRV="$(seq_of WriteRegistryValues)"
FIN="$(seq_of InstallFinalize)"; UNI="$(seq_of RunUninstall)"; SET="$(seq_of RunSetup)"
if [ -z "$UNI" ] || [ -z "$SET" ] || [ "$UNI" -le "$INIT" ] || [ "$UNI" -ge "$RMF" ] \
   || [ "$SET" -le "$WRV" ] || [ "$SET" -ge "$FIN" ]; then
  echo "FEHLER: Custom-Aktionen falsch einsortiert (RunUninstall=$UNI, RunSetup=$SET," \
       "InstallInitialize=$INIT, RemoveFiles=$RMF, WriteRegistryValues=$WRV, InstallFinalize=$FIN)" >&2
  exit 1
fi
echo "  Sequenzen geprueft: RunUninstall=$UNI, RunSetup=$SET"

# Paket H1: ENROLLMENT_TOKEN muss in MsiHiddenProperties stehen, sonst landet ein auf der
# Kommandozeile uebergebener Token im msiexec-Protokoll. wixl schreibt die Property-Zeile aus
# Package.wxs unveraendert — hier wird nachgesehen, dass sie im fertigen Paket wirklich steht.
PROPS="$(docker run --rm --entrypoint msiinfo -v "$(pwd):/src" -w /src emha-wixl \
  export dist/EmhaCollector.msi Property | tr -d '\r')"
HIDDEN="$(printf '%s\n' "$PROPS" | awk -F'\t' '$1 == "MsiHiddenProperties" { print $2 }')"
case ";$HIDDEN;" in
  *";ENROLLMENT_TOKEN;"*) echo "  MsiHiddenProperties geprueft: $HIDDEN" ;;
  *) echo "FEHLER: ENROLLMENT_TOKEN fehlt in MsiHiddenProperties (gefunden: '${HIDDEN}')" >&2; exit 1 ;;
esac

# Versionsnummer fuer doku (/api/agent/info zeigt sie im Download-Fenster). Beim Bereitstellen
# zusammen mit EXE und MSI nach /opt/stack/agent/dist kopieren.
echo "$VERSION" > dist/VERSION

sign_if_possible dist/EmhaCollector.msi

echo
echo "Fertig:"
for f in "$OUT/EmhaCollector.exe" "$OUT/EmhaCollector.msi"; do
  [ -f "$f" ] || continue
  printf '  %-28s %6s  %s\n' "$(basename "$f")" "$(du -h "$f" | cut -f1)" "$(sha256sum "$f" | cut -c1-16)…"
done
