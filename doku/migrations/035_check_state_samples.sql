-- Check-Engine (Tiefe-Runde R2, 2026-09-26): Messwert-Checks zählen Messungen statt Minuten, und
-- veraltete Messwerte gelten als "unbekannt" statt als letzter bekannter Zustand.
--
-- last_sample_at: Zeitpunkt der zuletzt gezählten Messung (rmm_device_metrics.collected_at,
--   rmm_snmp_status.collected_at bzw. rmm_commands.finished_at beim Prüfskript). Eine Messung zählt
--   nur, wenn sie neuer ist. NULL bei zeitbasierten Checks (agent_offline_minutes) und bei Zeilen
--   von vor dieser Migration — die erste Messung danach zählt dann einfach als neu.
-- unknown_since: seit wann der Zustand unbekannt ist (keine oder veraltete Messung). Nach 24 h
--   schließt rmm-monitor.js einen noch stehenden Alarm automatisch.
--
-- Rein additiv, keine Datenänderung.
ALTER TABLE rmm_check_state ADD COLUMN IF NOT EXISTS last_sample_at TIMESTAMPTZ;
ALTER TABLE rmm_check_state ADD COLUMN IF NOT EXISTS unknown_since  TIMESTAMPTZ;
