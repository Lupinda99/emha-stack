-- 074_sms_kundengruppen.sql — SMS-Kanal für Alarmregeln und Spiegel der Kundengruppen (Paket P4
-- rl-sms-kundengruppen, 2026-10-02). (066–073 belegen parallele Pakete; diese Datei ist von ihnen unabhängig.)
--
-- Teil A, SMS:
--   rmm_notification_rules.channel erlaubt zusätzlich 'sms'. Die Rufnummern (E.164) stehen wie die
--   Mail-Empfänger in `recipients`; das Gateway kommt aus der Umgebung (lib/sms.js), nicht aus der Tabelle.
--   rmm_notification_log.skipped: Zustellung bewusst nicht versucht (Gateway nicht eingerichtet,
--   Tagesdeckel erreicht). Übersprungen ist weder gesendet noch Fehlversuch (lib/alert-notifier.js).
--   Der CHECK von 029 trägt keinen festen Namen im Quelltext; er wird über den Katalog gefunden.
--
-- Teil B, Kundengruppen:
--   Der Kundenstamm (customers) ist die Quelle der Gruppen (customer_groups dort, Migration 20).
--   Hier liegt nur ein Cache wie bei den Kunden selbst: customer_groups (Katalog mit der Kennung aus
--   dem Kundenstamm), customer_group_members (Kunde dieser Datenbank <-> Gruppe) und
--   customer_groups_sync (höchste gesehene Kundenstamm-Version, damit der Abgleich nach einem Neustart
--   nur das Neue holt). Geschrieben ausschließlich von lib/customer-groups-sync.js; doku ändert
--   Gruppen nie selbst.
--
-- Rein additiv bis auf den ersetzten CHECK; mehrfach ausführbar.

DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'rmm_notification_rules'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%channel%' AND pg_get_constraintdef(oid) LIKE '%webhook%'
  LOOP
    EXECUTE format('ALTER TABLE rmm_notification_rules DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE rmm_notification_rules DROP CONSTRAINT IF EXISTS rmm_notification_rules_channel_check;
ALTER TABLE rmm_notification_rules
  ADD CONSTRAINT rmm_notification_rules_channel_check CHECK (channel IN ('email', 'teams', 'ntfy', 'webhook', 'sms'));

ALTER TABLE rmm_notification_log ADD COLUMN IF NOT EXISTS skipped BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS customer_groups (
  id         TEXT PRIMARY KEY,                       -- Kennung im Kundenstamm
  name       TEXT NOT NULL,
  color      TEXT NOT NULL DEFAULT 'grau' CHECK (color IN ('grau', 'blau', 'gruen', 'gelb', 'rot')),
  sort       INTEGER NOT NULL DEFAULT 0,
  synced_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS customer_group_members (
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  group_id    TEXT NOT NULL REFERENCES customer_groups(id) ON DELETE CASCADE,
  PRIMARY KEY (customer_id, group_id)
);
CREATE INDEX IF NOT EXISTS idx_customer_group_members_group ON customer_group_members (group_id);

CREATE TABLE IF NOT EXISTS customer_groups_sync (
  id         SMALLINT PRIMARY KEY CHECK (id = 1),
  version    INTEGER NOT NULL DEFAULT 0,
  synced_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO customer_groups_sync (id, version) VALUES (1, 0) ON CONFLICT (id) DO NOTHING;
