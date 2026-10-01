-- 064_warranty_reminder.sql — Garantie als Fristart der Fristen-Erinnerungen (Paket P17 fristen,
-- 2026-10-01).
--
-- general_devices.warranty_until (Migration 032) war bisher nur eine Anzeige. Ab jetzt ist das
-- Garantieende eine Frist wie ein Lizenzablauf: Ablauf-Ansicht, Erinnerungen mit Vorlauf (lib/
-- deadline-reminder.js, Fristart 'warranty'), Wochen-Digest, Attention.
--
-- 1. doku_reminder_overrides / doku_reminder_log kennen die Art 'warranty' (die CHECK-Bedingungen aus
--    Migration 031/037 lassen sie sonst nicht zu — der erste Eintrag ins Protokoll scheiterte und
--    der Erinnerungstakt würde täglich denselben Versand wiederholen).
-- 2. Eine Zeile in doku_reminder_settings: Vorgabestufen 90/30 Tage (eine Garantie verlängert man
--    früh und mit Angebot, nicht in der Woche davor). Ohne diese Zeile gälte derselbe Wert aus dem
--    Code (DEFAULT_STAGES_BY_FRISTART); die Zeile macht sie im Fristen-Vorgaben-Dialog sichtbar und
--    einstellbar. ON CONFLICT DO NOTHING: ein Admin, der 'warranty' schon eingestellt hat, behält
--    seine Werte; mehrfach ausführbar.
--
-- Rein additiv: keine bestehende Zeile ändert sich, kein bestehender Codepfad liest die neue Art, bevor
-- diese Migration gelaufen ist (Migrationen laufen vor dem Start der Takte).

ALTER TABLE doku_reminder_overrides DROP CONSTRAINT IF EXISTS doku_reminder_overrides_kind_check;
ALTER TABLE doku_reminder_overrides ADD CONSTRAINT doku_reminder_overrides_kind_check
  CHECK (kind IN ('asset', 'license', 'credential', 'm365', 'warranty'));

ALTER TABLE doku_reminder_log DROP CONSTRAINT IF EXISTS doku_reminder_log_kind_check;
ALTER TABLE doku_reminder_log ADD CONSTRAINT doku_reminder_log_kind_check
  CHECK (kind IN ('asset', 'license', 'credential', 'm365', 'warranty'));

INSERT INTO doku_reminder_settings (fristart, stages_json, enabled, updated_by)
VALUES ('warranty', '[90, 30]'::jsonb, true, 'Migration 064')
ON CONFLICT (fristart) DO NOTHING;
