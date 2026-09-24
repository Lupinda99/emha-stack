#!/bin/bash
# Erzeugt caddy/Caddyfile.staging aus caddy/Caddyfile: dieselbe Routing-Logik, kein TLS (das
# macht der Produktiv-Caddy davor, siehe caddy/extra/emha-staging-edge.Caddyfile). Läuft bei jedem
# Staging-Deploy — die Datei wird nie von Hand gepflegt, sonst laufen die beiden Caddyfiles
# auseinander.
#
# Hostnamen werden NICHT mehr umgeschrieben: die Caddyfile arbeitet mit {$DOMAIN}, und der
# Staging-Stack hat DOMAIN=staging.emha.app in seiner eigenen .env. Hier passiert nur noch:
#   * auto_https off in den globalen Optionen,
#   * http:// vor jeder Site-Adresse (sonst will dieser Caddy Zertifikate holen),
#   * der *.sites.{$DOMAIN}-Block ohne tls{on_demand} (TLS terminiert an der Kante),
#   * der Kundendomain-Catch-all "https:// { ... }" (Ziel 1, Paket P) wird ersatzlos entfernt --
#     eigene Kundendomains werden bewusst nur in Produktion verwaltet (die Registry auf Staging
#     hat nie eine verifizierte Kundendomain), und dieser Block hat kein gemeinsames {$DOMAIN}-
#     Muster, an dem die generische http://-Umschreibung unten anknuepfen koennte -- er wuerde
#     sonst unveraendert (samt eigenem tls{on_demand}) durchrutschen und versuchen, TLS selbst zu
#     terminieren, obwohl auf Staging die Kante das macht.
set -euo pipefail
cd "$(dirname "$0")/../.."
SRC=caddy/Caddyfile
DST=caddy/Caddyfile.staging

{
  echo "# ERZEUGT von scripts/staging/make-caddyfile.sh aus caddy/Caddyfile — nicht von Hand ändern."
  sed -E \
    -e 's#^\{$#{\n\tauto_https off#' \
    -e 's#^\*\.sites\.\{\$DOMAIN\} \{$#\*\.sites\.\{\$DOMAIN\}-GELOESCHT {#' \
    -e '/^\*\.sites\.\{\$DOMAIN\}-GELOESCHT \{$/,/^}$/d' \
    -e 's#^https:// \{$#https://-GELOESCHT {#' \
    -e '/^https:\/\/-GELOESCHT \{$/,/^}$/d' \
    -e 's#^([a-z0-9.*-]*\{\$DOMAIN\}) \{$#http://\1 {#' \
    -e '/^import \/etc\/caddy\/extra\//d' \
    "$SRC"
} > "$DST"

# *.sites.{$DOMAIN} wird oben geloescht statt transformiert -- der richtige Block fuer den
# Staging-internen Caddy wird hier angehaengt (ohne eigenen tls{on_demand}-Block: TLS terminiert
# schon an der Kante, dieser Caddy laeuft mit auto_https off).
cat >> "$DST" <<'SITES_EOF'

http://*.sites.{$DOMAIN} {
	import accesslog
	import security_headers
	import hardening_public
	import perf
	reverse_proxy sites-gateway:3000
}
SITES_EOF

# Sicherheitsnetz: jede Site-Adresse muss http:// tragen, kein fester emha-Host darf auftauchen,
# und der Kundendomain-Catch-all darf es (mit eigenem tls{on_demand}) nicht auf Staging geschafft
# haben.
if grep -qE '^[a-z0-9.*-]*\{\$DOMAIN\} \{' "$DST" || grep -qE '^[a-z.*-]*emha\.app' "$DST" || grep -qE '^https:// \{' "$DST"; then
  echo "FEHLER: unbehandelte Site-Adresse in $DST" >&2; exit 1
fi
echo "$DST erzeugt: $(grep -cE '^http://' "$DST") Hosts"
