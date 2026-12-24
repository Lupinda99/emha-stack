-- Schrank: Anschlüsse markieren, Geräte tauschen, vor Ort prüfen (2026-12-24).
--
-- 1. ports.mark / mark_note: ein Anschluss ist reserviert (für etwas, das noch kommt) oder defekt, mit Grund. „Defekt“ nimmt
--    kein Kabel mehr an, „reserviert“ nur nach Rückfrage und gilt dann als eingelöst (rack-patch-routes.js). Vorschläge
--    („nächster freier Anschluss“) überspringen beide. '' = nichts Besonderes, das gilt für jeden vorhandenen Port.
--
-- 2. device_swaps: ein Gerät durch ein anderes ersetzen (rack-swap-routes.js).
--      geplant   Zuordnung und Umsteckliste liegen bereit, das alte Gerät steht unverändert im Schrank; device_id = altes Gerät.
--      fertig    getauscht; device_id = neues Gerät, das alte liegt im Papierkorb (old_device_id ist nur noch eine Zahl).
--    target    Angaben zum neuen Gerät (Rumpf wie beim Einbauen) oder { device_id } für eines, das schon im Schrank steckt
--    moves     Umsteckliste: [{ port_id, to, sig, from, dest, peer, … , done_by, done_at }], je belegtem Anschluss des alten Geräts;
--              sig = Kennung von Kabel und Dose beim Zuordnen
--    texts     [{ port_id, to }] für Anschlüsse, an denen nur Beschriftung oder Reservierung hängt (nichts umzustecken)
--    undo      was „Tausch rückgängig machen“ zurückstellt (nur fertig)
--    Höchstens ein geplanter Tausch je Gerät. Verschwindet das Gerät, an dem der Eintrag hängt, verschwindet er mit.
--
-- 3. rack_checks: ein Schrank wird vor Ort Anschluss für Anschluss mit der Doku verglichen (rack-check-routes.js).
--    results   { "<port_id>": { r: 'ok' | 'abw', note, by, at } }, bei jedem Antippen gespeichert – zwei Leute können
--    zugleich prüfen, und ein gesperrtes Handy verliert nichts. Höchstens eine offene Prüfung je Schrank; am Schrank steht
--    die letzte abgeschlossene (wann, von wem, wie viele Abweichungen noch offen sind).
--
-- Bestand: unverändert. Ohne Markierung, Tausch und Prüfung sieht alles aus wie bisher.

ALTER TABLE ports ADD COLUMN IF NOT EXISTS mark TEXT NOT NULL DEFAULT '' CHECK (mark IN ('', 'reserviert', 'defekt'));
ALTER TABLE ports ADD COLUMN IF NOT EXISTS mark_note TEXT NOT NULL DEFAULT '' CHECK (char_length(mark_note) <= 200);

CREATE TABLE IF NOT EXISTS device_swaps (
  id SERIAL PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  rack_id INTEGER NOT NULL REFERENCES racks(id) ON DELETE CASCADE,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'geplant' CHECK (status IN ('geplant', 'fertig')),
  old_device_id INTEGER NOT NULL,
  old_name TEXT NOT NULL DEFAULT '',
  new_name TEXT NOT NULL DEFAULT '',
  target JSONB NOT NULL DEFAULT '{}',
  moves JSONB NOT NULL DEFAULT '[]',
  texts JSONB NOT NULL DEFAULT '[]',
  undo JSONB,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  done_by TEXT NOT NULL DEFAULT '',
  done_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_device_swaps_plan ON device_swaps (device_id) WHERE status = 'geplant';
CREATE INDEX IF NOT EXISTS idx_device_swaps_rack ON device_swaps (rack_id);
CREATE INDEX IF NOT EXISTS idx_device_swaps_device ON device_swaps (device_id);
CREATE INDEX IF NOT EXISTS idx_device_swaps_customer ON device_swaps (customer_id);

CREATE TABLE IF NOT EXISTS rack_checks (
  id SERIAL PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  rack_id INTEGER NOT NULL REFERENCES racks(id) ON DELETE CASCADE,
  results JSONB NOT NULL DEFAULT '{}',
  started_by TEXT NOT NULL DEFAULT '',
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_by TEXT NOT NULL DEFAULT '',
  finished_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_rack_checks_open ON rack_checks (rack_id) WHERE finished_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_rack_checks_rack ON rack_checks (rack_id, finished_at DESC);
CREATE INDEX IF NOT EXISTS idx_rack_checks_customer ON rack_checks (customer_id);
