-- Protokollzeilen endgültig gelöschter Kunden schwärzen (Nutzerentscheidung 2026-12-03).
-- lib/customerPurge.js schwärzt seit heute beim Löschen selbst; diese Migration holt das für
-- Einträge nach, die VOR dieser Änderung gelöscht wurden: erkennbar an ihrer Zeile
-- 'customer_purged'. Die Zeilen bleiben (wer, wann, welche Aktion), Titel und detail werden leer.
-- Idempotent; Eintragsnummern sind fortlaufend und werden nicht neu vergeben.
UPDATE entry_events ev
   SET entry_title = '', detail = '{"redacted": true}'::jsonb
 WHERE ev.action <> 'customer_purged'
   AND ev.entry_id IS NOT NULL
   AND (ev.entry_title <> '' OR ev.detail <> '{"redacted": true}'::jsonb)
   AND EXISTS (SELECT 1 FROM entry_events p WHERE p.entry_id = ev.entry_id AND p.action = 'customer_purged');
