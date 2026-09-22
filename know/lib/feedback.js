"use strict";
// Reiner Helfer für "War das hilfreich?"-Feedback (Tabelle entry_feedback) -- server.js normalisiert
// bisher inline per `!!req.body.helpful`; hier ausgelagert und benannt, damit die Regel (was zählt
// als "hilfreich"?) unabhängig von Express/Postgres testbar ist.
//
// Bewusst tolerant gegenüber dem, was ein Client schickt: `true`, der String "true" und `1`/"1"
// zählen alle als "hilfreich" -- alles andere (false, undefined, "false", 0, ein Objekt, ...) als
// "nicht hilfreich". Kein Fehlerfall: Feedback ist ein niedrigschwelliges Qualitätssignal, kein
// validiertes Formularfeld.
function normalizeHelpful(value) {
  return value === true || value === "true" || value === 1 || value === "1";
}

module.exports = { normalizeHelpful };
