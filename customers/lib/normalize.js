// Normalisierung für den Dublettenabgleich. Der normalisierte Name ist der Schlüssel, über den
// eine App ihre lokale Kundenzeile dem Kundenstamm zuordnet (Adoption, `match`, CSV-Import):
// Kleinschreibung, Mehrfach-Leerzeichen zu einem, außen getrimmt. Umlaute bleiben stehen —
// "Müller GmbH" und "Mueller GmbH" sind bewusst ZWEI Kunden, das darf nur ein Mensch
// zusammenführen.
"use strict";

function normalizeName(name) {
  if (name == null) return "";
  // \s fasst auch geschützte Leerzeichen und Tabs aus Excel-Exporten zusammen.
  return String(name).replace(/\s+/g, " ").trim().toLowerCase();
}

// E-Mail-Vergleich ist im Kundenstamm immer case-insensitiv (lookup, Kontaktsuche).
function normalizeEmail(email) {
  if (email == null) return "";
  return String(email).trim().toLowerCase();
}

module.exports = { normalizeName, normalizeEmail };
