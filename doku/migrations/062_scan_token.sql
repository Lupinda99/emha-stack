-- 062_scan_token.sql — Scan-Token je Gerät für den QR-Code auf dem Etikett (Paket P11 „scan-seite").
--
-- Der Aufkleber trägt künftig nur noch eine Kurzadresse (go: /d/<token>) statt der langen
-- doku-Adresse mit Kunden-ID und Gerätekennung. Der Token ist eine opake Kennung: 16 Zufallsbytes
-- als base64url ohne Auffüllung (22 Zeichen). doku löst ihn hinter dem Login zu einem Gerät auf —
-- für Doku-Geräte (general_devices) und Schrankgeräte (devices) gleichermaßen; Tokens sind über
-- beide Tabellen praktisch eindeutig (128 Bit), die Auflösung prüft zuerst general_devices.
--
-- Der Token entsteht als Spaltenvorgabe der Datenbank: jede vorhandene Zeile bekommt beim Anlegen
-- der Spalte ihren eigenen (flüchtige Vorgaben wertet Postgres je Zeile aus), und jede künftige
-- Zeile bekommt ihn auf jedem Schreibweg von selbst — Anlegen im Browser, Import, Agent,
-- Demo-Daten, Wiederherstellen aus dem Papierkorb (dort bringt die Sicherung den alten Token mit).
-- Mehrfach ausführbar: ADD COLUMN IF NOT EXISTS lässt vorhandene Tokens stehen.
--
-- Erzeugung ohne pgcrypto aus zwei gen_random_uuid() (kryptografischer Zufall des Servers). Die
-- festen Stellen einer UUID (Version, Variante) bleiben draußen: 30 Hexzeichen aus der ersten, 2 aus
-- der zweiten ergeben 32 Hexzeichen = 16 Byte mit vollem Zufall.
CREATE OR REPLACE FUNCTION doku_scan_token() RETURNS text
LANGUAGE sql VOLATILE
AS $fn$
  SELECT rtrim(translate(encode(decode(
           substr(a, 1, 12) || substr(a, 14, 3) || substr(a, 18, 15) || substr(b, 1, 2), 'hex'), 'base64'), '+/', '-_'), '=')
    FROM (SELECT replace(gen_random_uuid()::text, '-', '') AS a, replace(gen_random_uuid()::text, '-', '') AS b) u
$fn$;

ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS scan_token TEXT NOT NULL DEFAULT doku_scan_token();
ALTER TABLE devices         ADD COLUMN IF NOT EXISTS scan_token TEXT NOT NULL DEFAULT doku_scan_token();

CREATE UNIQUE INDEX IF NOT EXISTS idx_general_devices_scan_token ON general_devices (scan_token);
CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_scan_token         ON devices (scan_token);

-- Das Muster erzwingt die Datenbank selbst: dieselbe Regel prüft go (go/lib/device-scan.js), bevor
-- es weiterleitet, und doku (lib/scan-token.js), bevor es sucht.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'general_devices_scan_token_format') THEN
    ALTER TABLE general_devices ADD CONSTRAINT general_devices_scan_token_format CHECK (scan_token ~ '^[A-Za-z0-9_-]{22}$');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'devices_scan_token_format') THEN
    ALTER TABLE devices ADD CONSTRAINT devices_scan_token_format CHECK (scan_token ~ '^[A-Za-z0-9_-]{22}$');
  END IF;
END $$;

-- Weiterleitung nach einer Gerätezusammenführung: die entfernte Zeile geht in den Papierkorb, ihr
-- Aufkleber hängt aber noch am Gerät. Wie device_key_aliases (034): kein Fremdschlüssel auf das
-- Ziel (liegt der Behalter selbst im Papierkorb und kommt zurück, soll die Weiterleitung stehen),
-- die echte Zeile gewinnt — die Auflösung schaut zuerst in general_devices. Kunde weg → weg.
CREATE TABLE IF NOT EXISTS device_scan_aliases (
  scan_token  TEXT PRIMARY KEY CHECK (scan_token ~ '^[A-Za-z0-9_-]{22}$'),
  new_id      INTEGER NOT NULL,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_device_scan_aliases_new ON device_scan_aliases (new_id);
CREATE INDEX IF NOT EXISTS idx_device_scan_aliases_customer ON device_scan_aliases (customer_id);
