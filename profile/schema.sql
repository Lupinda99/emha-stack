-- Self-service contact info Authentik doesn't natively store (name/email already live there).
-- Keyed by the Authentik username, not email: usernames don't change, emails sometimes do, and
-- the username is what every request's X-Authentik-Username header reliably carries.
CREATE TABLE IF NOT EXISTS user_profiles (
  authentik_username TEXT PRIMARY KEY,
  strasse TEXT NOT NULL DEFAULT '',
  plz TEXT NOT NULL DEFAULT '',
  ort TEXT NOT NULL DEFAULT '',
  telefon TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Re-Audit S4 („Mein Konto"), rein additiv und wiederholbar (läuft bei jedem Start mit):
--   mobil                 zweite Nummer (vCard, Signatur-Platzhalter, Notfallkontakt)
--   anzeige_name, email   Kopie aus Authentik (beim Öffnen/Speichern des Profils), damit die
--                         Notfall-Kontaktliste Namen zeigen kann, ohne Authentik zu fragen
--   signatur_freigabe     Telefon/Mobil dürfen in tickets' Mail-Signatur (Standard aus)
--   notfall_freigabe      Telefon/Mobil dürfen in emergency übernommen werden (Standard aus)
--   abwesend_von/-bis, vertreter   Abwesenheit & Vertretung (tickets zeigt sie beim Zuweisen)
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS mobil TEXT NOT NULL DEFAULT '';
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS anzeige_name TEXT NOT NULL DEFAULT '';
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS email TEXT NOT NULL DEFAULT '';
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS signatur_freigabe BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS notfall_freigabe BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS abwesend_von DATE;
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS abwesend_bis DATE;
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS vertreter TEXT NOT NULL DEFAULT '';
