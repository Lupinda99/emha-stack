-- Fernsteuerung im Kundenkreis, vierte Runde (Review kke-fern3, Befunde 2 und 4): Technikerbenutzer
-- `user//t-…` beschränkter Konten (lib/mesh-users.js dropRestrictedTechUsers).
--   scope_drop_at        letzter Löschversuch; gesetzt heißt: Rechte entzogen und Geräte schon EINMAL
--                        getrennt — Wiederholungen löschen nur noch den Benutzer, ohne erneut zu trennen.
--   scope_drop_failures  Fehlversuche (ab 5 Verlauf „nicht abgleichbar“, danach stündlich still).
--   gate_verdict(_at)    letzte Entscheidung der Schranke (/api/remote/gate) für das Konto:
--                        'unbeschraenkt' | 'beschraenkt'. Sie gewinnt gegen die Einordnung im Hintergrund.
-- rememberUser setzt scope_drop_* zurück, sobald das Konto wieder eine Sitzung startet. Nur Zusätze.
ALTER TABLE rmm_mesh_users
  ADD COLUMN IF NOT EXISTS scope_drop_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS scope_drop_failures INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS gate_verdict TEXT,
  ADD COLUMN IF NOT EXISTS gate_verdict_at TIMESTAMPTZ;
