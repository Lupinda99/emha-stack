"use strict";
// Ersteller-Prüfung für Löschen und Freigabelinks (Audit C15, 2026-12-02). Einträge mit
// gespeicherter Authentik-uid (created_by_uid, migrations/202612022100_entries_created_by_uid.sql)
// gehören nur dieser uid — eine geänderte oder doppelt vergebene E-Mail-Adresse reicht nicht mehr.
// Altbestand ohne uid bleibt über created_by (E-Mail bzw. Benutzername) erreichbar.
function isEntryOwner(row, { id, uid } = {}) {
  if (!row) return false;
  if (row.created_by_uid) return !!uid && row.created_by_uid === uid;
  return !!id && row.created_by === id;
}

module.exports = { isEntryOwner };
