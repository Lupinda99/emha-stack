-- 006_audit_v2.sql — strukturiertes Audit (Masterplan Kap. 112) und append-only (Kap. 113)
--
-- Bisher wusste der Verlauf, WER WAS an WELCHEM Objekt getan hat. Für RMM reicht das nicht mehr:
-- ein Befehl an ein Gerät muss sich bis zur konkreten Anfrage zurückverfolgen lassen (request_id),
-- eine abgelehnte Aktion muss als solche sichtbar sein (result), und die Herkunft gehört dazu.
--
-- Bewusst KEINE Fremdschlüssel auf device_id/agent_id/location_id: der Verlauf soll das Löschen
-- eines Geräts überleben (Kap. 113), genau wie customer_id heute mit SET NULL + customer_name.
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS request_id  TEXT NOT NULL DEFAULT '';
-- Hash der Authentik-Nutzer-ID, nie der Session-Cookie selbst.
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS session_id  TEXT NOT NULL DEFAULT '';
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS source_ip   TEXT NOT NULL DEFAULT '';
-- ok | denied | error
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS result      TEXT NOT NULL DEFAULT 'ok';
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS device_id   INTEGER;
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS agent_id    INTEGER;
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS location_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_audit_request ON audit_log (request_id) WHERE request_id <> '';
CREATE INDEX IF NOT EXISTS idx_audit_device  ON audit_log (device_id)  WHERE device_id IS NOT NULL;

-- Append-only für die App-Rolle (Kap. 113): UPDATE, DELETE und TRUNCATE auf audit_log sind ab
-- jetzt für "doku" technisch unmöglich. Die Superuser-Rolle "authentik" (Backups, Retention durch
-- den Betreiber) bleibt unberührt. Ein Aufräumen des Verlaufs ist damit eine bewusste
-- Betreiberhandlung mit dem Superuser und keine Nebenwirkung eines App-Bugs.
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM doku;
