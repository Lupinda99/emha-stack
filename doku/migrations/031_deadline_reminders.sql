-- 031_deadline_reminders.sql — Ablauf-Erinnerungen je Frist mit Vorlauf (Welle 3, Paket I).
--
-- Ergänzt den bestehenden Wochen-Digest (lib/deadline-digest.js, bleibt unverändert bestehen) um
-- gezielte Erinnerungen je einzelner Frist, wenn sie eine ihrer konfigurierten Vorlaufstufen
-- erreicht (z. B. 60/30/7 Tage vorher) — Details und Ablauf in lib/deadline-reminder.js.
--
-- doku_reminder_settings   Standard-Vorlaufstufen je "Fristart", einstellbar für Admins.
--   fristart      'license' | 'credential' | 'asset:<asset_type_id>' — je Asset-Typ eigene Stufen,
--                 weil ein Zertifikat eine andere Reaktionszeit braucht als ein Wartungsvertrag.
--                 Ein neu angelegter Asset-Typ ohne eigene Zeile hier läuft mit den fest im Code
--                 hinterlegten Vorgabestufen (siehe DEFAULT_STAGES in lib/deadline-reminder.js).
--   stages_json   Tage vor Ablauf, z. B. [60, 30, 7]. Eine erreichte, noch nicht gemeldete Stufe
--                 löst eine Erinnerung aus (siehe doku_reminder_log).
--   enabled       false schaltet ALLE Fristen dieser Art ab, ohne die Stufen zu löschen — ein
--                 Wiedereinschalten braucht dann keine neue Eingabe.
--
-- doku_reminder_overrides   Ausnahme je einzelner Frist (kind + record_id + field_key, ein Asset
--   kann mehrere Ablauffelder haben). stages_json überschreibt die Fristart-Vorgabe; ein leeres
--   Array bedeutet "für diese eine Frist nie erinnern". Die Zeile fehlt ganz, solange niemand eine
--   Ausnahme für diese Frist eingerichtet hat — die Fristart-Vorgabe gilt dann unverändert.
--
-- doku_reminder_log   Protokoll "schon erinnert für Frist X, Stufe Y, Ablaufdatum Z" — Grundlage
--   der Idempotenz (genau eine Erinnerung je erreichter Stufe). Ändert sich das Ablaufdatum einer
--   Frist (verlängert, vorgezogen), ist due_date eine andere und der Lauf beginnt für diese Frist
--   neu, sobald die Stufe wieder erreicht wird — alte Zeilen bleiben unverändert als Verlauf stehen.

CREATE TABLE IF NOT EXISTS doku_reminder_settings (
  id           SERIAL PRIMARY KEY,
  fristart     TEXT NOT NULL UNIQUE,
  stages_json  JSONB NOT NULL DEFAULT '[60, 30, 7]'::jsonb,
  enabled      BOOLEAN NOT NULL DEFAULT true,
  updated_by   TEXT NOT NULL DEFAULT '',
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS doku_reminder_overrides (
  id           SERIAL PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('asset', 'license', 'credential')),
  record_id    INTEGER NOT NULL,
  field_key    TEXT NOT NULL DEFAULT '',
  stages_json  JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_by   TEXT NOT NULL DEFAULT '',
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (kind, record_id, field_key)
);

CREATE TABLE IF NOT EXISTS doku_reminder_log (
  id           BIGSERIAL PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('asset', 'license', 'credential')),
  record_id    INTEGER NOT NULL,
  field_key    TEXT NOT NULL DEFAULT '',
  stage_days   INTEGER NOT NULL,
  due_date     DATE NOT NULL,
  sent_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (kind, record_id, field_key, stage_days, due_date)
);
CREATE INDEX IF NOT EXISTS idx_reminder_log_lookup ON doku_reminder_log (kind, record_id, field_key);
