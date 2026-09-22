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
-- providers steht hier bewusst NICHT (mehr): die Tabelle heißt seit Migration 021
-- providers_legacy und ist ein reines Archiv. Ihre Zeilen sind vom Datenschritt
-- 021_providers_data.js entschlüsselt und unter der AAD von access_credentials neu verschlüsselt
-- worden — sie stehen also, mit "v1:"-Präfix, in access_credentials (die Zeile darunter). Das
-- Archiv behält absichtlich sein altes Chiffrat und gehört zu keiner Umschlüsselung; ein UPDATE
-- darauf wäre auf einer Datenbank vor 021 ein Abbruch (Tabelle fehlt) und danach eine Änderung an
-- einem Beleg, der unverändert bleiben soll.
UPDATE access_credentials SET passwort = 'v1:' || passwort
  WHERE passwort IS NOT NULL AND passwort <> '' AND passwort NOT LIKE '%:%';
UPDATE licenses SET bemerkung_user_passwort = 'v1:' || bemerkung_user_passwort
  WHERE bemerkung_user_passwort IS NOT NULL AND bemerkung_user_passwort <> '' AND bemerkung_user_passwort NOT LIKE '%:%';
