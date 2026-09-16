CREATE TABLE IF NOT EXISTS customers (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS racks (
  id SERIAL PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  height_u INTEGER NOT NULL CHECK (height_u > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_racks_customer ON racks (customer_id);

-- Standorte (2026-09-15): a customer can have more than one physical site. Schränke belong to a
-- location; the Netzwerkübersicht below moves from one-per-customer to one-per-location, since
-- different sites of the same customer legitimately have their own internet line/WLANs/phone
-- system. Kept as its own table (not a text column on racks) so it can carry its own
-- Netzwerkübersicht row and be managed independently of any rack existing yet.
CREATE TABLE IF NOT EXISTS locations (
  id SERIAL PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_locations_customer ON locations (customer_id);

ALTER TABLE racks ADD COLUMN IF NOT EXISTS location_id INTEGER REFERENCES locations(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_racks_location ON racks (location_id);
-- The actual backfill (racks + network_overview -> a "Hauptstandort" per customer) runs further
-- down, after the network_overview table below is guaranteed to exist (a fresh database has no
-- network_overview table yet at this point in the file).

CREATE TABLE IF NOT EXISTS device_templates (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  height_u INTEGER NOT NULL DEFAULT 1 CHECK (height_u > 0),
  port_count INTEGER NOT NULL DEFAULT 0 CHECK (port_count >= 0),
  sfp_port_count INTEGER NOT NULL DEFAULT 0 CHECK (sfp_port_count >= 0),
  poe BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE device_templates ADD COLUMN IF NOT EXISTS sfp_port_count INTEGER NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'device_templates_name_unique') THEN
    ALTER TABLE device_templates ADD CONSTRAINT device_templates_name_unique UNIQUE (name);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS devices (
  id SERIAL PRIMARY KEY,
  rack_id INTEGER NOT NULL REFERENCES racks(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  position_u INTEGER NOT NULL CHECK (position_u > 0),
  height_u INTEGER NOT NULL DEFAULT 1 CHECK (height_u > 0),
  port_count INTEGER NOT NULL DEFAULT 0 CHECK (port_count >= 0),
  sfp_port_count INTEGER NOT NULL DEFAULT 0 CHECK (sfp_port_count >= 0),
  poe BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS sfp_port_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS know_url TEXT NOT NULL DEFAULT '';
ALTER TABLE devices ADD COLUMN IF NOT EXISTS power_source TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_devices_rack ON devices (rack_id);

CREATE TABLE IF NOT EXISTS ports (
  id SERIAL PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  port_number INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'rj45',
  label TEXT NOT NULL DEFAULT '',
  UNIQUE (device_id, port_number)
);
ALTER TABLE ports ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'rj45';
CREATE INDEX IF NOT EXISTS idx_ports_device ON ports (device_id);

CREATE TABLE IF NOT EXISTS connections (
  id SERIAL PRIMARY KEY,
  port_a_id INTEGER NOT NULL REFERENCES ports(id) ON DELETE CASCADE,
  port_b_id INTEGER NOT NULL REFERENCES ports(id) ON DELETE CASCADE,
  vlan INTEGER,
  cable_type TEXT NOT NULL DEFAULT '',
  speed TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (port_a_id <> port_b_id)
);
ALTER TABLE connections ADD COLUMN IF NOT EXISTS speed TEXT NOT NULL DEFAULT '';
ALTER TABLE connections ADD COLUMN IF NOT EXISTS trunk BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE connections ADD COLUMN IF NOT EXISTS tagged_vlans TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_connections_port_a ON connections (port_a_id);
CREATE INDEX IF NOT EXISTS idx_connections_port_b ON connections (port_b_id);

-- Change history, kept independent of the audited row (SET NULL + a denormalized customer_name)
-- so a deleted customer/rack/device doesn't take its own audit trail down with it via CASCADE.
CREATE TABLE IF NOT EXISTS audit_log (
  id SERIAL PRIMARY KEY,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL DEFAULT '',
  entity_type TEXT NOT NULL,
  entity_name TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  actor TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_customer ON audit_log (customer_id);

-- Kunden-IT-Dokumentation (2026-09-11) — ported from the customer's existing Excel template
-- ("neueVorlage040825.xlsx": Geräte/Benutzer/Provider/Zugangsdaten/Lizenzen tabs). Every *_passwort
-- / *_user_passwort column stores an AES-256-GCM ciphertext (see crypto-fields.js), never
-- plaintext — encrypted at the storage layer regardless of the fact that the app itself shows
-- these fields openly to anyone with doku access, same as every other field (explicit user
-- choice) — this only protects against the database or a backup leaking on its own.

-- Originally one row per customer; moved to one row per Standort (location) on 2026-09-15 — see
-- the migration block right below. customer_id is kept (denormalized, always equal to
-- locations.customer_id) purely so existing AAD-bound ciphertexts in domaenen_admin_passwort/
-- wlan_passwort keep decrypting unchanged (see crypto-fields.js's fieldAad, still keyed by
-- customer, not location — re-keying would mean a decrypt+re-encrypt data migration for no real
-- security benefit, since a location always belongs to exactly one customer anyway).
CREATE TABLE IF NOT EXISTS network_overview (
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  telefonanlage TEXT NOT NULL DEFAULT '',
  mailsystem TEXT NOT NULL DEFAULT '',
  azure_connect TEXT NOT NULL DEFAULT '',
  oeffentliche_ip TEXT NOT NULL DEFAULT '',
  ip_adressbereich TEXT NOT NULL DEFAULT '',
  dhcp_bereich TEXT NOT NULL DEFAULT '',
  dns TEXT NOT NULL DEFAULT '',
  gateway TEXT NOT NULL DEFAULT '',
  domaene TEXT NOT NULL DEFAULT '',
  domaenen_admin TEXT NOT NULL DEFAULT '',
  domaenen_admin_passwort TEXT NOT NULL DEFAULT '',
  backup TEXT NOT NULL DEFAULT '',
  managed_service TEXT NOT NULL DEFAULT '',
  cloud_bundle TEXT NOT NULL DEFAULT '',
  wlan_ssid TEXT NOT NULL DEFAULT '',
  wlan_passwort TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE network_overview ADD COLUMN IF NOT EXISTS location_id INTEGER REFERENCES locations(id) ON DELETE CASCADE;
ALTER TABLE network_overview ADD COLUMN IF NOT EXISTS telefonanlage_link TEXT NOT NULL DEFAULT '';

-- Backfill (moved here from right after the racks table, so network_overview above is guaranteed
-- to exist first): every customer that already has racks or a Netzwerkübersicht gets one
-- auto-created "Hauptstandort" so nothing existing loses its data, and every such row gets
-- attached to it. Guarded by the "location_id IS NULL" conditions so this whole block is a no-op
-- on every startup after the first (initDb() re-runs this whole file every time the container
-- starts) — and also a no-op on a brand-new database (nothing to backfill there).
DO $$
DECLARE c RECORD; loc_id INTEGER;
BEGIN
  FOR c IN
    SELECT DISTINCT customer_id FROM racks WHERE location_id IS NULL
    UNION
    SELECT DISTINCT customer_id FROM network_overview WHERE location_id IS NULL
  LOOP
    SELECT id INTO loc_id FROM locations WHERE customer_id = c.customer_id ORDER BY id LIMIT 1;
    IF loc_id IS NULL THEN
      INSERT INTO locations (customer_id, name) VALUES (c.customer_id, 'Hauptstandort') RETURNING id INTO loc_id;
    END IF;
    UPDATE racks SET location_id = loc_id WHERE customer_id = c.customer_id AND location_id IS NULL;
    UPDATE network_overview SET location_id = loc_id WHERE customer_id = c.customer_id AND location_id IS NULL;
  END LOOP;
END $$;

-- One-time restructure: now that every existing Netzwerkübersicht row has a location_id, move the
-- primary key from customer_id to location_id so a customer can have more than one row. Guarded so
-- re-running this file on an already-migrated database is a no-op.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'network_overview_pkey') THEN
    ALTER TABLE network_overview DROP CONSTRAINT network_overview_pkey;
  END IF;
END $$;
ALTER TABLE network_overview ALTER COLUMN location_id SET NOT NULL;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'network_overview_pkey') THEN
    ALTER TABLE network_overview ADD CONSTRAINT network_overview_pkey PRIMARY KEY (location_id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_network_overview_customer ON network_overview (customer_id);

-- Multiple WLANs per Standort (2026-09-15), replacing the single wlan_ssid/wlan_passwort columns
-- above (left in place, unused, rather than dropped — see the migration block right below).
CREATE TABLE IF NOT EXISTS wlans (
  id SERIAL PRIMARY KEY,
  location_id INTEGER NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  ssid TEXT NOT NULL DEFAULT '',
  passwort TEXT NOT NULL DEFAULT '',
  verschluesselung TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_wlans_location ON wlans (location_id);

-- General IT assets that aren't necessarily rack-mounted (the template's own device table has no
-- rack/U-position concept) — deliberately a separate table from `devices` rather than making
-- rack_id/position_u nullable there, so the existing rack-view logic stays untouched.
CREATE TABLE IF NOT EXISTS general_devices (
  id SERIAL PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  ip_adresse TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  geraetetyp TEXT NOT NULL DEFAULT '',
  standort TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '',
  passwort TEXT NOT NULL DEFAULT '',
  os TEXT NOT NULL DEFAULT '',
  mac_adresse TEXT NOT NULL DEFAULT '',
  bemerkungen TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_general_devices_customer ON general_devices (customer_id);

CREATE TABLE IF NOT EXISTS it_users (
  id SERIAL PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  benutzer TEXT NOT NULL DEFAULT '',
  passwort TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  geraet TEXT NOT NULL DEFAULT '',
  sonstiges TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_it_users_customer ON it_users (customer_id);

CREATE TABLE IF NOT EXISTS providers (
  id SERIAL PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  anbieter TEXT NOT NULL DEFAULT '',
  benutzername TEXT NOT NULL DEFAULT '',
  passwort TEXT NOT NULL DEFAULT '',
  kundennummer TEXT NOT NULL DEFAULT '',
  sonstiges TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_providers_customer ON providers (customer_id);
ALTER TABLE providers ADD COLUMN IF NOT EXISTS link TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS access_credentials (
  id SERIAL PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  anwendung TEXT NOT NULL DEFAULT '',
  portal TEXT NOT NULL DEFAULT '',
  benutzer TEXT NOT NULL DEFAULT '',
  passwort TEXT NOT NULL DEFAULT '',
  bemerkung TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_access_credentials_customer ON access_credentials (customer_id);

CREATE TABLE IF NOT EXISTS licenses (
  id SERIAL PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  produkt TEXT NOT NULL DEFAULT '',
  lizenz TEXT NOT NULL DEFAULT '',
  sonstiges TEXT NOT NULL DEFAULT '',
  installiert_auf TEXT NOT NULL DEFAULT '',
  bemerkung_user_passwort TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_licenses_customer ON licenses (customer_id);

-- A customer's named VLANs (2026-09-13) -- lets the "Verbindung anlegen" port dialog offer known
-- VLAN IDs (with their name/purpose) instead of the admin retyping a bare number from memory every
-- time. vlan_id is TEXT like every other RECORD_TYPES field, not INTEGER, since the generic
-- registerRecordType() machinery treats all fields as trimmed strings; connections.vlan (an
-- INTEGER) is matched against it via String() comparison in the frontend.
CREATE TABLE IF NOT EXISTS vlans (
  id SERIAL PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  vlan_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  bemerkung TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_vlans_customer ON vlans (customer_id);

-- Photo/file attachments on devices or racks (2026-09-12) -- no FK to a single table since
-- entity_type varies between 'device' and 'rack'; cleanup on delete is handled explicitly in the
-- device/rack DELETE routes instead (same reasoning know.emha.app's attachments table would have
-- if it ever needed to attach to more than one entity type).
CREATE TABLE IF NOT EXISTS attachments (
  id SERIAL PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  filename TEXT NOT NULL,
  original_name TEXT NOT NULL,
  mime_type TEXT,
  size_bytes INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_attachments_entity ON attachments (entity_type, entity_id);

-- Kept as TEXT (not DATE) so it fits the generic registerRecordType() CRUD path unchanged (every
-- field there is a plain trimmed string) -- an empty string is valid (no expiry known/set) and
-- would fail as an invalid DATE value; queries that need real date math use NULLIF(...,'')::date.
ALTER TABLE licenses ADD COLUMN IF NOT EXISTS ablaufdatum TEXT NOT NULL DEFAULT '';

-- Cross-reference (2026-09-12): general_devices (free-text inventory) and the rack-elevation
-- devices table were two disconnected data models with nothing linking a physical device
-- documented in both places. Kept as TEXT (not an INTEGER FK) for the same reason as
-- ablaufdatum above -- fits the generic registerRecordType() CRUD path unchanged, empty string
-- means "not linked". Not a real FK, so no ON DELETE behavior to worry about -- a stale id from a
-- deleted rack device just resolves to nothing in the frontend's lookup rather than erroring.
ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS linked_device_id TEXT NOT NULL DEFAULT '';

-- Cross-reference (2026-09-13): links a documented user to the general_devices entry (usually a
-- server) they belong to -- same TEXT-not-FK pattern as linked_device_id directly above, for the
-- same reason (fits the generic registerRecordType() CRUD path unchanged, empty = not linked, a
-- stale id from a since-deleted device just resolves to nothing rather than erroring). Populated
-- automatically by the Windows-Server-Import (server.js's /windows-import/commit), and available
-- as a manual dropdown on any user entry too.
ALTER TABLE it_users ADD COLUMN IF NOT EXISTS linked_general_device_id TEXT NOT NULL DEFAULT '';

-- Geräte an einem Standort (2026-09-15, Skalierungs-Phase): general_devices only knew a free-text
-- "standort" column, so the Kunden-Dashboard couldn't count devices per Standort without guessing.
-- A real (nullable) FK instead — NULL means "noch keinem Standort zugeordnet", which the dashboard
-- shows as its own bucket rather than silently dropping those devices. ON DELETE SET NULL for the
-- same reason racks use it: losing the organizational grouping must not delete the hardware record.
-- The old free-text column stays (still written by the RMM import, which carries its source's own
-- Standort string) and is shown as import provenance in the row's "⋯" popover — same
-- structured-link-plus-raw-original pattern as it_users.geraet vs linked_general_device_id.
ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS location_id INTEGER REFERENCES locations(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_general_devices_location ON general_devices (location_id);

-- One-time backfill of the column above, in two passes, both guarded by "location_id IS NULL" so
-- this is a no-op on every startup after the first and never overrides a later manual assignment:
--   1. free-text standort matching a Standort's name (case/whitespace-insensitive) -> that Standort
--   2. anything still unassigned at a customer that has exactly ONE Standort -> that Standort
--      (a single-site customer's devices are all at that site by definition; multi-site customers
--      keep their unmatched devices unassigned rather than being guessed into the wrong location)
DO $$
BEGIN
  UPDATE general_devices g SET location_id = l.id
  FROM locations l
  WHERE g.location_id IS NULL
    AND l.customer_id = g.customer_id
    AND btrim(lower(g.standort)) <> ''
    AND btrim(lower(g.standort)) = btrim(lower(l.name));

  UPDATE general_devices g SET location_id = sole.id
  FROM (SELECT customer_id, min(id) AS id FROM locations GROUP BY customer_id HAVING count(*) = 1) sole
  WHERE g.location_id IS NULL AND sole.customer_id = g.customer_id;
END $$;

-- Tags (2026-09-15) — scoped per customer, not global: "Kasse" or "kritisch" means something
-- different per customer, and a global tag list would grow into an unusable mess across all of
-- them. Assignments are deliberately a generic (entity_type, entity_id) pair rather than one join
-- table per taggable type, so adding a third taggable record type later is config, not schema. Same
-- no-FK-on-the-entity tradeoff as `attachments`: the entity side is cleaned up explicitly in the
-- record-type DELETE route (see server.js), the tag side cascades normally.
CREATE TABLE IF NOT EXISTS tags (
  id SERIAL PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by TEXT NOT NULL DEFAULT ''
);
-- Case-insensitive uniqueness per customer: typing "Kasse" when "kasse" exists must reuse the
-- existing tag, not create a near-duplicate that then splits the filter chips in two.
CREATE UNIQUE INDEX IF NOT EXISTS idx_tags_customer_name ON tags (customer_id, lower(name));

CREATE TABLE IF NOT EXISTS tag_assignments (
  id SERIAL PRIMARY KEY,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by TEXT NOT NULL DEFAULT '',
  UNIQUE (tag_id, entity_type, entity_id)
);
CREATE INDEX IF NOT EXISTS idx_tag_assignments_entity ON tag_assignments (entity_type, entity_id);

-- Leichte Geräte-Beziehungen (2026-09-15) — explicitly "eine kleine Variante": one row per
-- documented relationship between two of a customer's general_devices plus a short free-text label
-- ("hostet", "hängt an", "Backup von"), rendered as a compact list in the device dialog. Deliberately
-- NOT a topology/dependency graph — no diagram, no transitive resolution, no port/interface model.
-- Direction is meaningful (A "hostet" B reads differently from B "hostet" A), so the pair is stored
-- once and both sides are shown from each device's own perspective by the API.
CREATE TABLE IF NOT EXISTS device_relations (
  id SERIAL PRIMARY KEY,
  general_device_id INTEGER NOT NULL REFERENCES general_devices(id) ON DELETE CASCADE,
  related_device_id INTEGER NOT NULL REFERENCES general_devices(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by TEXT NOT NULL DEFAULT '',
  CHECK (general_device_id <> related_device_id),
  UNIQUE (general_device_id, related_device_id, label)
);
CREATE INDEX IF NOT EXISTS idx_device_relations_device ON device_relations (general_device_id);
CREATE INDEX IF NOT EXISTS idx_device_relations_related ON device_relations (related_device_id);

-- Notizen / Runbooks (2026-09-15) — a customer-wide IT-Doku tab for the prose that doesn't fit any
-- of the structured record types (wiederkehrende Abläufe, Besonderheiten, Runbooks). Plain text on
-- purpose (no Markdown/WYSIWYG), same simplicity as every "Bemerkungen" field in the app; the
-- frontend preserves line breaks and auto-links URLs at render time.
CREATE TABLE IF NOT EXISTS notes (
  id SERIAL PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  titel TEXT NOT NULL DEFAULT '',
  inhalt TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notes_customer ON notes (customer_id);

-- Optional checklist steps under a note. The checked state is shared (documentation state, not a
-- per-user or per-run checklist) — deliberate, and spelled out in the UI, since the alternative
-- (a run/instance model) is a much bigger feature than "eine kleine Variante" of a runbook.
CREATE TABLE IF NOT EXISTS note_steps (
  id SERIAL PRIMARY KEY,
  note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  text TEXT NOT NULL DEFAULT '',
  done BOOLEAN NOT NULL DEFAULT false,
  done_by TEXT NOT NULL DEFAULT '',
  done_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_note_steps_note ON note_steps (note_id, position);

-- Common Aruba-style hardware presets, seeded once (idempotent — users may rename/delete freely).
INSERT INTO device_templates (name, type, height_u, port_count, sfp_port_count, poe) VALUES
  ('Switch 24-Port', 'switch', 1, 24, 4, false),
  ('Switch 24-Port PoE', 'switch', 1, 24, 4, true),
  ('Switch 48-Port', 'switch', 1, 48, 4, false),
  ('Switch 48-Port PoE', 'switch', 1, 48, 4, true),
  ('Patchfeld 24', 'patchpanel', 1, 24, 0, false),
  ('Patchfeld 48', 'patchpanel', 2, 48, 0, false),
  ('USV', 'ups', 1, 0, 0, false)
ON CONFLICT (name) DO NOTHING;
