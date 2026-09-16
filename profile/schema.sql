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
