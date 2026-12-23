-- Favoriten und „Zuletzt besucht“ der Seitenleiste nehmen auch Schränke und Räume auf (2026-12-23).
--
-- Bis dahin gab es nur Kunden und Geräte (Migration 056): wer täglich denselben Schrank patcht, fand ihn in der Leiste nicht wieder.
-- ref ist bei 'rack' die Schrank-ID, bei 'room' die Raum-ID – wie in den Adressen #/schrank/<id> und #/raum/<id>; der Kunde wird beim
-- Lesen aufgelöst (user-nav-routes.js), auch für den Kundenkreis. Vorhandene Zeilen bleiben unverändert.

ALTER TABLE user_favorites DROP CONSTRAINT IF EXISTS user_favorites_kind_check;
ALTER TABLE user_favorites ADD CONSTRAINT user_favorites_kind_check CHECK (kind IN ('customer', 'device', 'rack', 'room'));

ALTER TABLE user_recent DROP CONSTRAINT IF EXISTS user_recent_kind_check;
ALTER TABLE user_recent ADD CONSTRAINT user_recent_kind_check CHECK (kind IN ('customer', 'device', 'rack', 'room'));
