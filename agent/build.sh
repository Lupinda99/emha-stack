#!/bin/bash
# Baut EmhaCollector.exe und EmhaCollector.msi im Container — damit auf keinem Arbeitsplatz ein
# .NET-SDK stehen muss und zwei Builds desselben Standes dasselbe Ergebnis liefern.
#
# Der Build läuft auf Linux und erzeugt trotzdem ein Windows-Binary und ein Windows-Installerpaket;
# dafür sorgen EnableWindowsTargeting in der csproj und WiX ab Version 4, das plattformübergreifend
# arbeitet.
#
# Aufruf:  ./build.sh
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

echo "Version: $VERSION   Product-Id: $PRODUCT_ID"
echo

echo "=== 1/2  EmhaCollector.exe ==="
docker run --rm \
  -v "$(pwd):/src" \
  -v emha_nuget:/root/.nuget/packages \
  -w /src/Emha.Collector \
  mcr.microsoft.com/dotnet/sdk:8.0 \
  dotnet publish -c Release -r win-x64 -o /src/dist

# Die Begleitdateien aus dem Publish-Ordner interessieren nicht — geliefert wird eine einzige EXE.
find "$OUT" -type f ! -name 'EmhaCollector.exe' ! -name 'EmhaCollector.msi' -delete
find "$OUT" -mindepth 1 -type d -empty -delete 2>/dev/null || true

echo
echo "=== 2/2  EmhaCollector.msi ==="
# Gebaut mit wixl (msitools), nicht mit dem offiziellen WiX-Toolset: das läuft ab v4 ausdrücklich
# nur unter Windows und bricht beim Linux-Build schon an einem gewöhnlichen Verzeichnisnamen ab.
docker build -q -t emha-wixl Installer/ >/dev/null
docker run --rm -v "$(pwd):/src" -w /src emha-wixl \
  --arch x64 \
  -D "Version=$VERSION" \
  -D "ProductId=$PRODUCT_ID" \
  -o dist/EmhaCollector.msi Installer/Package.wxs

echo
echo "Fertig:"
for f in "$OUT/EmhaCollector.exe" "$OUT/EmhaCollector.msi"; do
  [ -f "$f" ] || continue
  printf '  %-28s %6s  %s\n' "$(basename "$f")" "$(du -h "$f" | cut -f1)" "$(sha256sum "$f" | cut -c1-16)…"
done
