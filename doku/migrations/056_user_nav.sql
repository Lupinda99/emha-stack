-- 056_user_nav.sql — Favoriten, Zuletzt besucht und kleine Nutzereinstellungen für die Seitenleiste
-- der Arbeitsfläche (Ninja-Rahmen Welle 1, 2026-09-30; user-nav-routes.js, public/work-shell-ui.js).
-- Rein additiv, ohne Fremdschlüssel: ein Eintrag verweist per Text auf Kunde bzw. Gerät, damit ein
-- Kunde im Papierkorb (30 Tage) seine Favoriten behält. Die Routen lösen beim Lesen auf und lassen
-- Gelöschtes, Papierkorb und Unbekanntes weg; hier bleibt es stehen und taucht mit der
-- Wiederherstellung wieder auf.
--
-- user_key: kleingeschriebene E-Mail bzw. der Benutzername aus dem Authentik-Kopf (currentUser(req)).
--   Jede Route filtert IMMER auf den eigenen user_key — es gibt keinen Weg, Einträge anderer zu sehen.
-- ref: bei kind 'customer' die Kunden-ID ("33"), bei 'device' "<Kunden-ID>:<Gerätschlüssel>" mit dem
--   Schlüssel wie in der Adresse #/kunden/33/geraete/<schlüssel>: Zahl (Doku-Gerät), a<id> (Agent ohne
--   Gerät) oder r<id> (Schrankgerät).
--
-- user_favorites: Sterne. Höchstens 100 je Nutzer erzwingt die Route.
-- user_recent:    „Zuletzt besucht" — je Nutzer und Objekt eine Zeile (Upsert auf die Zeit), die Route
--                 hält die 10 neuesten und löscht den Rest.
-- user_prefs:     kleine Einstellungen (Schlüssel aus fester Liste in der Route: device-table-columns,
--                 work-side-collapsed), JSON höchstens 4 KB. Die Route misst die 4 KB am Text, den Postgres aus
--                 jsonb macht (mit Leerzeichen nach „:" und „,"); der CHECK unten (8 KB) ist nur der Rückhalt für
--                 einen Fehler in der Route. Zu große Werte lehnt die Route mit 400 und Meldung ab, nie die Datenbank.
CREATE TABLE IF NOT EXISTS user_favorites (
  id         BIGSERIAL PRIMARY KEY,
  user_key   TEXT NOT NULL CHECK (user_key <> ''),
  kind       TEXT NOT NULL CHECK (kind IN ('customer', 'device')),
  ref        TEXT NOT NULL CHECK (ref <> ''),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_key, kind, ref)
);
CREATE INDEX IF NOT EXISTS idx_user_favorites_user ON user_favorites (user_key, created_at);

CREATE TABLE IF NOT EXISTS user_recent (
  id         BIGSERIAL PRIMARY KEY,
  user_key   TEXT NOT NULL CHECK (user_key <> ''),
  kind       TEXT NOT NULL CHECK (kind IN ('customer', 'device')),
  ref        TEXT NOT NULL CHECK (ref <> ''),
  visited_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_key, kind, ref)
);
CREATE INDEX IF NOT EXISTS idx_user_recent_user ON user_recent (user_key, visited_at DESC);

CREATE TABLE IF NOT EXISTS user_prefs (
  user_key   TEXT NOT NULL CHECK (user_key <> ''),
  key        TEXT NOT NULL CHECK (key <> '' AND length(key) <= 60),
  value      JSONB NOT NULL CHECK (octet_length(value::text) <= 8192),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_key, key)
);
