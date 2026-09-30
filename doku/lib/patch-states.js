"use strict";
// „Updates ausstehend" (Navigations-Umbau, Review Welle 2 M8 / Abschluss-Fixrunde 3 M1): EINE
// Definition für Lagebild-Kachel, Spalte „Patches offen", Befund „n Updates offen" und die
// Sortierung nach Dringlichkeit — ein Update steht aus, solange es nicht installiert ist: erkannt,
// in Installation oder fehlgeschlagen. (Die Seite Windows Update zeigt dieselben Zeilen, dort
// aufgeteilt in „Fehlt" und „Fehlgeschl.")
const PENDING_PATCH_STATES = ["detected", "installing", "failed"];
const PENDING_PATCH_SQL = PENDING_PATCH_STATES.map((s) => `'${s}'`).join(", ");

// Anzahl ausstehender Updates (Gerät × Update) als Unterabfrage. `where` sagt, für wen gezählt wird
// (z. B. "a.customer_id = c.id"); Agenten zählen, solange sie aktiv oder in Quarantäne sind. Lagebild
// (nach Kunden) und Kunde › RMM-Einstellungen › Windows Update benutzen diese eine Definition.
function pendingPatchCountSql(where) {
  return `(SELECT count(*)::int FROM rmm_device_patches p JOIN rmm_agents a ON a.id = p.agent_id AND a.status IN ('active', 'quarantined')
            WHERE ${where} AND p.status IN (${PENDING_PATCH_SQL}))`;
}

module.exports = { PENDING_PATCH_STATES, PENDING_PATCH_SQL, pendingPatchCountSql };
