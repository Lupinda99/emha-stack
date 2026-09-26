-- 037_m365.sql — Microsoft-365/Entra-Import je Kunde (Tiefe-Runde, Paket M365).
--
-- settings hält die App-Registrierung und je zentralem Kunden den verbundenen Tenant; doku holt
-- über settings' interne API (M365_SYNC_SECRET) täglich und auf Knopfdruck einen normalisierten
-- Schnappschuss und legt ihn hier ab (m365-sync in lib/m365-sync.js). Kein Passwort, kein Token.
--
-- NIE still überschreiben: it_users und licenses werden vom Abgleich nicht angefasst. Abweichungen
-- landen als Vorschlag in m365_suggestions (Muster rmm_sync_suggestions, Migration 007) und werden
-- erst durch einen Klick übernommen.
--
-- Additiv; die einzige Änderung an Bestehendem ist die erweiterte CHECK-Bedingung der
-- Fristen-Erinnerungen (neue Art 'm365' für Verlängerungstermine von Abonnements).

CREATE TABLE IF NOT EXISTS m365_tenants (
  id                SERIAL PRIMARY KEY,
  customer_id       INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  tenant_id         TEXT NOT NULL UNIQUE,
  display_name      TEXT NOT NULL DEFAULT '',
  primary_domain    TEXT NOT NULL DEFAULT '',
  demo              BOOLEAN NOT NULL DEFAULT false,
  -- false: settings liefert den Tenant nicht mehr (getrennt oder Abgleich aus). Daten bleiben
  -- stehen, bis ein Mensch sie löscht — der Kunde verschwindet nicht still aus der Doku.
  connected         BOOLEAN NOT NULL DEFAULT true,
  -- 'ok' = Registrierungsbericht gelesen; 'nicht-verfuegbar' = kein Entra ID P1 / keine Berechtigung
  mfa_source        TEXT NOT NULL DEFAULT 'nicht-verfuegbar',
  sign_in_available BOOLEAN NOT NULL DEFAULT false,
  entra_p1          BOOLEAN,
  last_sync_at      TIMESTAMPTZ,
  -- nie | ok | warnung | fehler
  last_status       TEXT NOT NULL DEFAULT 'nie',
  last_error        TEXT NOT NULL DEFAULT '',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_m365_tenants_customer ON m365_tenants (customer_id);

CREATE TABLE IF NOT EXISTS m365_users (
  id                   SERIAL PRIMARY KEY,
  tenant_row_id        INTEGER NOT NULL REFERENCES m365_tenants(id) ON DELETE CASCADE,
  customer_id          INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  object_id            TEXT NOT NULL,
  upn                  TEXT NOT NULL DEFAULT '',
  display_name         TEXT NOT NULL DEFAULT '',
  mail                 TEXT NOT NULL DEFAULT '',
  account_enabled      BOOLEAN NOT NULL DEFAULT true,
  -- Member | Guest
  user_type            TEXT NOT NULL DEFAULT 'Member',
  job_title            TEXT NOT NULL DEFAULT '',
  department           TEXT NOT NULL DEFAULT '',
  on_prem_synced       BOOLEAN NOT NULL DEFAULT false,
  last_sign_in_at      TIMESTAMPTZ,
  mfa_state            TEXT NOT NULL DEFAULT 'unknown' CHECK (mfa_state IN ('registered', 'not_registered', 'unknown')),
  mfa_methods          TEXT[] NOT NULL DEFAULT '{}',
  is_admin             BOOLEAN NOT NULL DEFAULT false,
  admin_roles          TEXT[] NOT NULL DEFAULT '{}',
  -- Verknüpfung mit dem dokumentierten Benutzer — gesetzt nur durch einen übernommenen Vorschlag.
  it_user_id           INTEGER REFERENCES it_users(id) ON DELETE SET NULL,
  first_seen_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Im Tenant nicht mehr vorhanden (gelöscht): Zeile bleibt als Nachweis, bis der Tenant geht.
  removed_in_tenant_at TIMESTAMPTZ,
  UNIQUE (tenant_row_id, object_id)
);
CREATE INDEX IF NOT EXISTS idx_m365_users_customer ON m365_users (customer_id);
CREATE INDEX IF NOT EXISTS idx_m365_users_it_user ON m365_users (it_user_id) WHERE it_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS m365_subscriptions (
  id                   SERIAL PRIMARY KEY,
  tenant_row_id        INTEGER NOT NULL REFERENCES m365_tenants(id) ON DELETE CASCADE,
  customer_id          INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  sku_id               TEXT NOT NULL,
  sku_part_number      TEXT NOT NULL DEFAULT '',
  friendly_name        TEXT NOT NULL DEFAULT '',
  free                 BOOLEAN NOT NULL DEFAULT false,
  enabled_units        INTEGER NOT NULL DEFAULT 0,
  consumed_units       INTEGER NOT NULL DEFAULT 0,
  suspended_units      INTEGER NOT NULL DEFAULT 0,
  warning_units        INTEGER NOT NULL DEFAULT 0,
  capability_status    TEXT NOT NULL DEFAULT '',
  next_lifecycle_at    TIMESTAMPTZ,
  license_id           INTEGER REFERENCES licenses(id) ON DELETE SET NULL,
  first_seen_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_in_tenant_at TIMESTAMPTZ,
  UNIQUE (tenant_row_id, sku_id)
);
CREATE INDEX IF NOT EXISTS idx_m365_subscriptions_customer ON m365_subscriptions (customer_id);

CREATE TABLE IF NOT EXISTS m365_user_licenses (
  user_row_id         INTEGER NOT NULL REFERENCES m365_users(id) ON DELETE CASCADE,
  subscription_row_id INTEGER NOT NULL REFERENCES m365_subscriptions(id) ON DELETE CASCADE,
  PRIMARY KEY (user_row_id, subscription_row_id)
);

CREATE TABLE IF NOT EXISTS m365_sync_runs (
  id                  BIGSERIAL PRIMARY KEY,
  tenant_row_id       INTEGER REFERENCES m365_tenants(id) ON DELETE CASCADE,
  customer_id         INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  tenant_id           TEXT NOT NULL DEFAULT '',
  -- manuell | taeglich
  trigger             TEXT NOT NULL DEFAULT 'manuell',
  started_by          TEXT NOT NULL DEFAULT '',
  started_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at         TIMESTAMPTZ,
  -- laeuft | ok | warnung | fehler
  status              TEXT NOT NULL DEFAULT 'laeuft',
  users_count         INTEGER NOT NULL DEFAULT 0,
  subscriptions_count INTEGER NOT NULL DEFAULT 0,
  suggestions_created INTEGER NOT NULL DEFAULT 0,
  warnings            JSONB NOT NULL DEFAULT '[]'::jsonb,
  error               TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_m365_sync_runs_tenant ON m365_sync_runs (tenant_row_id, started_at DESC);

CREATE TABLE IF NOT EXISTS m365_suggestions (
  id                   SERIAL PRIMARY KEY,
  customer_id          INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  tenant_row_id        INTEGER NOT NULL REFERENCES m365_tenants(id) ON DELETE CASCADE,
  kind                 TEXT NOT NULL CHECK (kind IN ('benutzer_neu', 'benutzer_verknuepfen', 'benutzer_offboarding', 'lizenz_neu', 'lizenz_aenderung')),
  m365_user_id         INTEGER REFERENCES m365_users(id) ON DELETE CASCADE,
  m365_subscription_id INTEGER REFERENCES m365_subscriptions(id) ON DELETE CASCADE,
  it_user_id           INTEGER REFERENCES it_users(id) ON DELETE CASCADE,
  license_id           INTEGER REFERENCES licenses(id) ON DELETE CASCADE,
  title                TEXT NOT NULL DEFAULT '',
  detail               TEXT NOT NULL DEFAULT '',
  -- Was „Übernehmen" schreibt, Feld → Wert. Nur Felder aus der festen Liste in lib/m365-match.js.
  proposed             JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- Wiedererkennung: derselbe Befund mit denselben Werten entsteht nach „Ignorieren" nicht neu.
  fingerprint          TEXT NOT NULL,
  -- pending | accepted | ignored | superseded
  status               TEXT NOT NULL DEFAULT 'pending',
  detected_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at          TIMESTAMPTZ,
  reviewed_by          TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_m365_suggestions_pending
  ON m365_suggestions (tenant_row_id, kind, fingerprint) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_m365_suggestions_customer
  ON m365_suggestions (customer_id) WHERE status = 'pending';

-- Fristen-Erinnerungen (Migration 031) kennen die neue Art 'm365': Verlängerung eines Abonnements.
ALTER TABLE doku_reminder_overrides DROP CONSTRAINT IF EXISTS doku_reminder_overrides_kind_check;
ALTER TABLE doku_reminder_overrides ADD CONSTRAINT doku_reminder_overrides_kind_check
  CHECK (kind IN ('asset', 'license', 'credential', 'm365'));
ALTER TABLE doku_reminder_log DROP CONSTRAINT IF EXISTS doku_reminder_log_kind_check;
ALTER TABLE doku_reminder_log ADD CONSTRAINT doku_reminder_log_kind_check
  CHECK (kind IN ('asset', 'license', 'credential', 'm365'));
