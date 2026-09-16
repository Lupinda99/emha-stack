#!/usr/bin/env bash
# Stand-in for "git commit" — the go code has no git repo. Tars the local mirror (minus node_modules/data)
# into ../go-snapshots so any task can be rolled back.
set -euo pipefail
cd "$(dirname "$0")/.."
label="${1:-snapshot}"
mkdir -p ../go-snapshots
out="../go-snapshots/$(date +%Y%m%d-%H%M%S)-${label}.tar.gz"
tar czf "$out" --exclude=node_modules --exclude=data .
echo "snapshot: $out"
