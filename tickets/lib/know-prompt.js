"use strict";
// Wann die Ticketakte nach dem Lösen/Schließen die Karte „Wissen sichern?" zeigt (P8
// „wissen-aus-ticket"). Nicht blockierend: sie bietet nur an, über den vorhandenen Weg
// (lib/know-entry.js, POST /api/tickets/:id/know-entry) einen Wissenseintrag vorzuschlagen.
//
// Ein eigenes Feld „Lösung" gibt es an Tickets nicht -- die Lösung steht in den Kommentaren, und
// genau die bekommt know auch (nie Zeitbuchungen). Als Lösungstext zählen deshalb die Kommentare
// der Mitarbeiter; Portal- und unverifizierte Mail-Kommentare (origin gesetzt), der Melder und die
// Automatik zählen nicht, sonst löste ein langes „Danke, hat geklappt" des Kunden den Vorschlag aus.
const MIN_SOLUTION_CHARS = 80;

const NOT_STAFF_AUTHORS = new Set(["melder", "automatik"]);

function isStaffComment(c) {
  return !!c && typeof c.body === "string" && !c.origin && !NOT_STAFF_AUTHORS.has(c.author);
}

function solutionText(comments) {
  if (!Array.isArray(comments)) return "";
  return comments
    .filter(isStaffComment)
    .map((c) => c.body.trim())
    .filter(Boolean)
    .join("\n");
}

// row: Ticketzeile (status, know_entry_id, know_dismissed_at); comments: { author, origin, body }.
function shouldPromptKnow(row, comments) {
  if (!row) return false;
  if (row.status !== "geloest" && row.status !== "geschlossen") return false;
  if (row.know_entry_id) return false;
  if (row.know_dismissed_at) return false;
  return solutionText(comments).length >= MIN_SOLUTION_CHARS;
}

module.exports = { MIN_SOLUTION_CHARS, solutionText, shouldPromptKnow };
