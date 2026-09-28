"use strict";
// „Updates ausstehend" (Navigations-Umbau, Review Welle 2 M8 / Abschluss-Fixrunde 3 M1): EINE
// Definition für Lagebild-Kachel, Spalte „Patches offen", Befund „n Updates offen" und die
// Sortierung nach Dringlichkeit — ein Update steht aus, solange es nicht installiert ist: erkannt,
// in Installation oder fehlgeschlagen. (Die Seite Windows Update zeigt dieselben Zeilen, dort
// aufgeteilt in „Fehlt" und „Fehlgeschl.")
const PENDING_PATCH_STATES = ["detected", "installing", "failed"];
const PENDING_PATCH_SQL = PENDING_PATCH_STATES.map((s) => `'${s}'`).join(", ");

module.exports = { PENDING_PATCH_STATES, PENDING_PATCH_SQL };
