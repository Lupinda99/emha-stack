-- go.emha.app schema v2 (2026-09-16). Idempotent: every statement is IF NOT EXISTS / ADD COLUMN IF NOT EXISTS.
-- Data posture (user decision 2026-09-16): raw IP and a persistent visitor id ARE stored.

CREATE TABLE IF NOT EXISTS campaigns (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS customer_id INTEGER;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS customer_name TEXT;
-- Zentraler Kundenstamm (2026-09-21, docs/module/customers.md): customer_id (Integer, kam bisher
-- aus doku) wird nicht mehr beschrieben, bleibt aber für Altdaten stehen. customer_central_id ist
-- die TEXT-UUID des Kundenstamms.
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS customer_central_id TEXT;
CREATE INDEX IF NOT EXISTS idx_campaigns_customer_central ON campaigns(customer_central_id);

CREATE TABLE IF NOT EXISTS links (
  id SERIAL PRIMARY KEY,
  short_code TEXT UNIQUE NOT NULL,
  target_url TEXT NOT NULL,
  title TEXT,
  utm_source TEXT, utm_medium TEXT, utm_campaign TEXT, utm_term TEXT, utm_content TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ,
  campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL
);
ALTER TABLE links ADD COLUMN IF NOT EXISTS capture_mode TEXT NOT NULL DEFAULT 'redirect';
ALTER TABLE links ADD COLUMN IF NOT EXISTS customer_id INTEGER;
ALTER TABLE links ADD COLUMN IF NOT EXISTS customer_name TEXT;
ALTER TABLE links ADD COLUMN IF NOT EXISTS customer_central_id TEXT;
CREATE INDEX IF NOT EXISTS idx_links_customer_central ON links(customer_central_id);
-- Ausbau 2026-09-24 (Paket H): Passwortschutz, Klick-Limit, Vorschau/OG-Tags, Geraet/Land-
-- Weiterleitung, Wochenbericht je Link. password_hash ist NIE Klartext (lib/link-security.js,
-- crypto.scrypt) und wird nie ueber die API ausgegeben (routes/carriers.js#decorate).
ALTER TABLE links ADD COLUMN IF NOT EXISTS password_hash TEXT;
ALTER TABLE links ADD COLUMN IF NOT EXISTS click_limit INTEGER;
ALTER TABLE links ADD COLUMN IF NOT EXISTS og_title TEXT;
ALTER TABLE links ADD COLUMN IF NOT EXISTS og_description TEXT;
ALTER TABLE links ADD COLUMN IF NOT EXISTS og_image_url TEXT;
-- rules: [{device?: "mobile"|"desktop"|"ios"|"android", country?: "DE", target_url}], erste
-- passende Regel gewinnt (lib/link-security.js#matchRule).
ALTER TABLE links ADD COLUMN IF NOT EXISTS rules JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE links ADD COLUMN IF NOT EXISTS weekly_report BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS mailings (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  subject TEXT,
  body_html TEXT NOT NULL DEFAULT '',
  from_address TEXT,
  pixel_id INTEGER,
  campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
  customer_id INTEGER, customer_name TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ
);
ALTER TABLE mailings ADD COLUMN IF NOT EXISTS customer_central_id TEXT;
CREATE INDEX IF NOT EXISTS idx_mailings_customer_central ON mailings(customer_central_id);

CREATE TABLE IF NOT EXISTS mailing_recipients (
  id SERIAL PRIMARY KEY,
  mailing_id INTEGER NOT NULL REFERENCES mailings(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  name TEXT,
  fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  token TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  sent_at TIMESTAMPTZ,
  send_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_recipients_mailing ON mailing_recipients(mailing_id);

CREATE TABLE IF NOT EXISTS pixels (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  token TEXT UNIQUE NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ,
  campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL
);
ALTER TABLE pixels ADD COLUMN IF NOT EXISTS customer_id INTEGER;
ALTER TABLE pixels ADD COLUMN IF NOT EXISTS customer_name TEXT;
ALTER TABLE pixels ADD COLUMN IF NOT EXISTS customer_central_id TEXT;
ALTER TABLE pixels ADD COLUMN IF NOT EXISTS mailing_id INTEGER REFERENCES mailings(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_pixels_customer_central ON pixels(customer_central_id);

CREATE TABLE IF NOT EXISTS images (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  token TEXT UNIQUE NOT NULL,
  mime TEXT NOT NULL,
  ext TEXT NOT NULL,
  size_bytes BIGINT NOT NULL,
  width INTEGER, height INTEGER,
  storage_path TEXT NOT NULL,
  campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
  customer_id INTEGER, customer_name TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ
);
ALTER TABLE images ADD COLUMN IF NOT EXISTS customer_central_id TEXT;
CREATE INDEX IF NOT EXISTS idx_images_customer_central ON images(customer_central_id);

CREATE TABLE IF NOT EXISTS files (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  token TEXT UNIQUE NOT NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes BIGINT NOT NULL,
  storage_path TEXT NOT NULL,
  campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
  customer_id INTEGER, customer_name TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ
);
ALTER TABLE files ADD COLUMN IF NOT EXISTS customer_central_id TEXT;
CREATE INDEX IF NOT EXISTS idx_files_customer_central ON files(customer_central_id);

CREATE TABLE IF NOT EXISTS sites (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  domain TEXT,
  site_key TEXT UNIQUE NOT NULL,
  campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
  customer_id INTEGER, customer_name TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ
);
ALTER TABLE sites ADD COLUMN IF NOT EXISTS customer_central_id TEXT;
CREATE INDEX IF NOT EXISTS idx_sites_customer_central ON sites(customer_central_id);

CREATE TABLE IF NOT EXISTS visitors (
  id UUID PRIMARY KEY,
  first_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
  first_ip INET, last_ip INET,
  hit_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS hits (
  id BIGSERIAL PRIMARY KEY,
  carrier_type TEXT NOT NULL,
  carrier_id INTEGER NOT NULL,
  event TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  token TEXT UNIQUE,
  ip INET,
  ip_asn INTEGER, ip_org TEXT, ip_type TEXT,
  country TEXT, region TEXT, city TEXT, lat DOUBLE PRECISION, lng DOUBLE PRECISION, timezone TEXT,
  referrer TEXT, referrer_host TEXT,
  user_agent TEXT, browser TEXT, browser_version TEXT, os TEXT, os_version TEXT,
  device_type TEXT, device_vendor TEXT, device_model TEXT,
  email_client TEXT,
  language TEXT,
  is_bot BOOLEAN NOT NULL DEFAULT false, bot_reason TEXT,
  proxied BOOLEAN NOT NULL DEFAULT false,
  visitor_id UUID REFERENCES visitors(id) ON DELETE SET NULL,
  recipient_id INTEGER REFERENCES mailing_recipients(id) ON DELETE SET NULL,
  utm_source TEXT, utm_medium TEXT, utm_campaign TEXT, utm_term TEXT, utm_content TEXT,
  gps_lat DOUBLE PRECISION, gps_lng DOUBLE PRECISION, gps_accuracy_m DOUBLE PRECISION, gps_captured_at TIMESTAMPTZ,
  page_url TEXT, page_title TEXT,
  client JSONB,
  engagement JSONB,
  source_hit_id BIGINT
);
CREATE INDEX IF NOT EXISTS idx_hits_carrier ON hits(carrier_type, carrier_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_hits_occurred ON hits(occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_hits_visitor ON hits(visitor_id);
CREATE INDEX IF NOT EXISTS idx_hits_recipient ON hits(recipient_id);

CREATE TABLE IF NOT EXISTS conversions (
  id SERIAL PRIMARY KEY,
  hit_id BIGINT REFERENCES hits(id) ON DELETE CASCADE,
  converted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  value NUMERIC,
  label TEXT
);
-- pre-v2 databases have conversions(click_id); migrateV2() in lib/db.js fills hit_id and drops click_id.
ALTER TABLE conversions ADD COLUMN IF NOT EXISTS hit_id BIGINT REFERENCES hits(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_conversions_hit ON conversions(hit_id);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- Re-Audit R3 G-R1: Privacy by Default — neue Installationen leeren Rohdaten nach 90 Tagen. Eine
-- bestehende Zeile bleibt unangetastet (ON CONFLICT DO NOTHING, kein stilles Umschalten).
INSERT INTO settings (key, value) VALUES ('ip_retention_days', '90') ON CONFLICT (key) DO NOTHING;
INSERT INTO settings (key, value) VALUES ('privacy_text', '') ON CONFLICT (key) DO NOTHING;

-- Re-Audit R3 G-R1 (2026-09-26): Mailing-Empfänger werden nach der Aufbewahrungsfrist
-- pseudonymisiert (lib/retention.js); der Zeitpunkt steht hier, damit es genau einmal geschieht und
-- die Oberfläche „pseudonymisiert“ zeigen kann. Rein additiv.
ALTER TABLE mailing_recipients ADD COLUMN IF NOT EXISTS pseudonymized_at TIMESTAMPTZ;

-- Tiefe-Paket lookup-go-tiefe (G-6, 2026-09-26): Link-Gesundheit. Einmal am Tag wird das Ziel jedes
-- aktiven Links angefragt (lib/link-health.js); Statuswort ok/eingeschränkt/kaputt/übersprungen.
-- Rein additiv.
ALTER TABLE links ADD COLUMN IF NOT EXISTS health_status TEXT;
ALTER TABLE links ADD COLUMN IF NOT EXISTS health_code INTEGER;
ALTER TABLE links ADD COLUMN IF NOT EXISTS health_detail TEXT;
ALTER TABLE links ADD COLUMN IF NOT EXISTS health_checked_at TIMESTAMPTZ;
ALTER TABLE links ADD COLUMN IF NOT EXISTS health_fail_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE links ADD COLUMN IF NOT EXISTS health_broken_since TIMESTAMPTZ;
