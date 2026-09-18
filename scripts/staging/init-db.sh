#!/bin/bash
# Einmalig nach dem ersten Start von staging-postgresql-1: App-Rollen und -Datenbanken anlegen
# (produktiv wurden sie von Hand angelegt; hier reproduzierbar) und die authentik-Datenbank aus
# der Produktion übernehmen — mit umgeschriebenen Hostnamen und ohne Sitzungen, Tokens, Ereignisse.
#
# Warum die authentik-Kopie: die Provider/Applications/Gruppen/Benutzer samt TOTP von Hand nachzubauen
# wäre Tagesarbeit und liefe garantiert auseinander. Die Kopie ist keine Produktivdaten-Kopie im
# Sinne von Kap. 157 (keine Kunden-Doku, keine Agent-Credentials) — nur die SSO-Konfiguration.
set -euo pipefail
cd "$(dirname "$0")/../.."
set -a; source .env; set +a
PROD=/opt/stack
PG="docker exec -i -e PGPASSWORD=$PG_PASS staging-postgresql-1 psql -U authentik -v ON_ERROR_STOP=1"

echo "== Rollen und Datenbanken"
for app in doku know go profile; do
  var="$(echo "$app" | tr a-z A-Z)_PG_PASS"
  pass="${!var}"
  $PG -d postgres -Atc "SELECT 1 FROM pg_roles WHERE rolname = '$app'" | grep -q 1 \
    || $PG -d postgres -c "CREATE ROLE $app LOGIN PASSWORD '$pass'"
  $PG -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname = '$app'" | grep -q 1 \
    || $PG -d postgres -c "CREATE DATABASE $app OWNER $app"
  # Erweiterungen wie in der Produktion (z.B. pg_trgm fuer know) — nur der Superuser darf das,
  # deshalb hier und nicht in den Apps.
  PROD_PASS="$(grep '^PG_PASS=' $PROD/.env | cut -d= -f2-)"
  for ext in $(docker exec -e PGPASSWORD="$PROD_PASS" stack-postgresql-1 psql -U authentik -d "$app" -Atc "SELECT extname FROM pg_extension WHERE extname <> 'plpgsql'"); do
    $PG -d "$app" -c "CREATE EXTENSION IF NOT EXISTS \"$ext\"" >/dev/null
    echo "  $app: Erweiterung $ext"
  done
  echo "  $app ok"
done

echo "== authentik aus der Produktion übernehmen"
PROD_PASS="$(grep '^PG_PASS=' $PROD/.env | cut -d= -f2-)"
docker exec -e PGPASSWORD="$PROD_PASS" stack-postgresql-1 pg_dump -U authentik -d authentik --clean --if-exists \
  | $PG -d authentik -q 2>&1 | grep -vE "^(NOTICE|ERROR:  role|WARNING)" || true

echo "== Hostnamen umschreiben, Flüchtiges löschen"
# Produktiv- und Staging-Domain aus den beiden .env (DOMAIN, Whitelabel) — keine festen Hosts hier.
PROD_DOMAIN="$(grep '^DOMAIN=' $PROD/.env | cut -d= -f2-)"
STAGING_DOMAIN="${DOMAIN:?DOMAIN fehlt in der Staging-.env}"
$PG -d authentik -v prod="$PROD_DOMAIN" -v staging="$STAGING_DOMAIN" <<'SQL'
UPDATE authentik_providers_proxy_proxyprovider
   SET external_host = replace(replace(external_host, 'https://' || :'prod', 'https://' || :'staging'), '.' || :'prod', '.' || :'staging')
 WHERE external_host NOT LIKE '%' || :'staging' || '%';
UPDATE authentik_providers_oauth2_oauth2provider
   SET _redirect_uris = replace(replace(_redirect_uris::text, 'https://' || :'prod', 'https://' || :'staging'), '.' || :'prod', '.' || :'staging')::jsonb
 WHERE _redirect_uris::text NOT LIKE '%' || :'staging' || '%';
UPDATE authentik_outposts_outpost
   SET _config = replace(_config::text, 'https://auth.' || :'prod', 'https://auth.' || :'staging')::jsonb;
TRUNCATE authentik_core_session, authentik_providers_oauth2_accesstoken, authentik_providers_oauth2_refreshtoken,
         authentik_providers_oauth2_authorizationcode, authentik_events_event CASCADE;
SQL
$PG -d authentik -Atc "SELECT external_host FROM authentik_providers_proxy_proxyprovider ORDER BY external_host"
echo "Fertig."
