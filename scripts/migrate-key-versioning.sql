-- D3, 2026-09-11: one-time migration prefixing every existing encrypted password value with the
-- "v1:" key-id that crypto-fields.js now expects. Safe to run more than once (NOT LIKE '%:%'
-- only matches values that don't already carry a prefix; base64 output never contains ":", so
-- this can't misfire on data that was already migrated).
UPDATE network_overview SET domaenen_admin_passwort = 'v1:' || domaenen_admin_passwort
  WHERE domaenen_admin_passwort IS NOT NULL AND domaenen_admin_passwort <> '' AND domaenen_admin_passwort NOT LIKE '%:%';
UPDATE network_overview SET wlan_passwort = 'v1:' || wlan_passwort
  WHERE wlan_passwort IS NOT NULL AND wlan_passwort <> '' AND wlan_passwort NOT LIKE '%:%';
UPDATE general_devices SET passwort = 'v1:' || passwort
  WHERE passwort IS NOT NULL AND passwort <> '' AND passwort NOT LIKE '%:%';
UPDATE it_users SET passwort = 'v1:' || passwort
  WHERE passwort IS NOT NULL AND passwort <> '' AND passwort NOT LIKE '%:%';
-- providers heißt seit Migration 021 providers_legacy (Archiv, nicht mehr in Benutzung). Die Zeile
-- bleibt nur stehen, damit dieses Skript auf einem alten Bestand weiterhin vollständig durchläuft.
UPDATE providers_legacy SET passwort = 'v1:' || passwort
  WHERE passwort IS NOT NULL AND passwort <> '' AND passwort NOT LIKE '%:%';
UPDATE access_credentials SET passwort = 'v1:' || passwort
  WHERE passwort IS NOT NULL AND passwort <> '' AND passwort NOT LIKE '%:%';
UPDATE licenses SET bemerkung_user_passwort = 'v1:' || bemerkung_user_passwort
  WHERE bemerkung_user_passwort IS NOT NULL AND bemerkung_user_passwort <> '' AND bemerkung_user_passwort NOT LIKE '%:%';
