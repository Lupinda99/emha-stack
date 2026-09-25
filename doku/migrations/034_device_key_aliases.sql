-- 034_device_key_aliases.sql — Weiterleitung alter Geräteakte-Schlüssel nach einer
-- Gerätezusammenführung (Tiefen-Audit A1, Befund 6 / Paket „Gerätezusammenführung sicher machen").
--
-- tickets, runbooks und emergency speichern den Geräteakte-Schlüssel `g<id>` (general_devices.id)
-- als Text. Führt man zwei Geräte zusammen, verschwindet die zweite Zeile — ihre Rückverweise
-- liefen bisher ins Leere, und ein gespeicherter Link auf die Akte zeigte „Gerät nicht gefunden".
-- Eine Zeile hier sagt: „g<old_id> ist jetzt g<new_id>". Die Geräteakte folgt der Weiterleitung und
-- fragt die Rückverweise zusätzlich unter den alten Schlüsseln ab.
--
-- Kein Fremdschlüssel auf general_devices, weder für old_id (die Zeile ist ja weg, sie liegt im
-- Papierkorb) noch für new_id (liegt der Behalter selbst im Papierkorb und kommt zurück, soll die
-- Weiterleitung noch stehen). Wer auflöst, prüft, ob das Ziel existiert. Wird ein zusammengeführtes
-- Gerät wiederhergestellt, gewinnt die echte Zeile: die Auflösung schaut zuerst in general_devices.
-- Kunde weg (endgültig gelöscht) → Weiterleitungen weg.
--
-- Additiv, eine neue Tabelle, keine bestehende Zeile wird angefasst.
CREATE TABLE IF NOT EXISTS device_key_aliases (
  old_id      INTEGER PRIMARY KEY,
  new_id      INTEGER NOT NULL,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by  TEXT NOT NULL DEFAULT '',
  CHECK (old_id <> new_id)
);
CREATE INDEX IF NOT EXISTS idx_device_key_aliases_new ON device_key_aliases (new_id);
CREATE INDEX IF NOT EXISTS idx_device_key_aliases_customer ON device_key_aliases (customer_id);
