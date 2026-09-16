CREATE TABLE IF NOT EXISTS links (
  id SERIAL PRIMARY KEY,
  short_code TEXT UNIQUE NOT NULL,
  target_url TEXT NOT NULL,
  title TEXT,
  gps_enabled BOOLEAN NOT NULL DEFAULT false,
  utm_source TEXT,
  utm_medium TEXT,
  utm_campaign TEXT,
  utm_term TEXT,
  utm_content TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ
);

-- One row per resolved short-link hit. No raw IP is stored (only what geoip-lite derives from it
-- in-process) -- visitor_hash is sha256(ip + user-agent + a day-rotating salt), good enough to
-- approximate "unique visitors" without keeping a persistent per-visitor identifier around.
CREATE TABLE IF NOT EXISTS clicks (
  id BIGSERIAL PRIMARY KEY,
  link_id INTEGER NOT NULL REFERENCES links(id) ON DELETE CASCADE,
  token TEXT UNIQUE NOT NULL,
  clicked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  visitor_hash TEXT NOT NULL,
  country TEXT,
  region TEXT,
  city TEXT,
  referrer TEXT,
  user_agent TEXT,
  utm_source TEXT,
  utm_medium TEXT,
  utm_campaign TEXT,
  utm_term TEXT,
  utm_content TEXT,
  gps_lat DOUBLE PRECISION,
  gps_lng DOUBLE PRECISION,
  gps_accuracy_m DOUBLE PRECISION,
  gps_captured_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_clicks_link_id ON clicks(link_id);
CREATE INDEX IF NOT EXISTS idx_clicks_clicked_at ON clicks(clicked_at);

-- click.token is the opaque public identifier appended to the destination URL as a query param
-- so the customer's own page can report a conversion against it -- never the internal serial id,
-- so a conversion can't be forged/guessed by iterating ids.
CREATE TABLE IF NOT EXISTS conversions (
  id SERIAL PRIMARY KEY,
  click_id BIGINT NOT NULL REFERENCES clicks(id) ON DELETE CASCADE,
  converted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  value NUMERIC,
  label TEXT
);
CREATE INDEX IF NOT EXISTS idx_conversions_click_id ON conversions(click_id);

-- Structured browser/OS/device breakdown, added alongside the tracking-pixel feature (2026-09-12)
-- -- was previously flagged as a gap ("raw user_agent stored, nothing parses it into fields").
ALTER TABLE clicks ADD COLUMN IF NOT EXISTS browser TEXT;
ALTER TABLE clicks ADD COLUMN IF NOT EXISTS os TEXT;
ALTER TABLE clicks ADD COLUMN IF NOT EXISTS device_type TEXT;

-- Email-open tracking pixel (2026-09-12): one row per created pixel, one row per resolved open.
-- Same no-raw-IP posture as clicks -- only what geoip-lite derives from it in-process is stored.
CREATE TABLE IF NOT EXISTS pixels (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  token TEXT UNIQUE NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ
);

-- Campaigns (2026-09-12): a way to group several links and/or pixels from one multi-channel push
-- (e.g. an email containing both a tracked link and an open-tracking pixel) so their numbers show
-- up together instead of only as separate, disconnected rows.
CREATE TABLE IF NOT EXISTS campaigns (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE links ADD COLUMN IF NOT EXISTS campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL;
ALTER TABLE pixels ADD COLUMN IF NOT EXISTS campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS pixel_opens (
  id BIGSERIAL PRIMARY KEY,
  pixel_id INTEGER NOT NULL REFERENCES pixels(id) ON DELETE CASCADE,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  visitor_hash TEXT NOT NULL,
  country TEXT,
  region TEXT,
  city TEXT,
  user_agent TEXT,
  browser TEXT,
  os TEXT,
  device_type TEXT
);
CREATE INDEX IF NOT EXISTS idx_pixel_opens_pixel_id ON pixel_opens(pixel_id);
