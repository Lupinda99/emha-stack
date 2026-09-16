#!/usr/bin/env bash
# Refreshes data/ip2asn-combined.tsv from iptoasn.com (free, no key, ~9 MB gz / ~30 MB raw).
# After running: ./deploy.sh (the file is baked into the image).
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p data
curl -fsSL https://iptoasn.com/data/ip2asn-combined.tsv.gz | gunzip > data/ip2asn-combined.tsv.tmp
lines=$(wc -l < data/ip2asn-combined.tsv.tmp)
[ "$lines" -gt 100000 ] || { echo "suspiciously small file ($lines lines)"; exit 1; }
mv data/ip2asn-combined.tsv.tmp data/ip2asn-combined.tsv
echo "ip2asn: $lines ranges, $(date -u +%F) " > data/ip2asn-version.txt
echo "updated: $lines ranges"
