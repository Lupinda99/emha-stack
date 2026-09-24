// Aussprache-Wörterbuch: ersetzt ganze Wörter im Ansagetext durch eine besser sprechbare
// Schreibweise, bevor der Text an eine Engine geht ("emha" -> "Emm-Ha", "GmbH" -> "G m b H").
// Reine Textfunktion (kein DB-Zugriff hier, siehe pronunciation-store.js für CRUD) — server.js
// löst vor der Synthese die für den Kunden gültigen Einträge auf und übergibt sie hier fertig.
//
// Wortgrenzen: \b in JS-Regex kennt nur [A-Za-z0-9_] als "Wortzeichen" — bei Wörtern mit Umlauten
// (ä/ö/ü/ß) reißt \b mitten im Wort, "Wörterbuch" würde an "ö" schon als Wortende gelten. Deshalb
// hier eigene Grenzen über Unicode-Lookaround (\p{L}\p{N}_), nicht \b.
function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function boundaryPattern(escapedWords) {
  return `(?<![\\p{L}\\p{N}_])(?:${escapedWords.join("|")})(?![\\p{L}\\p{N}_])`;
}

// entries: [{ word, replacement, caseSensitive }]. Kunden-Einträge haben in server.js bereits
// Vorrang vor globalen bekommen (siehe pronunciation-store.js mergeEffective) — hier wird nur noch
// angewendet, nicht mehr zwischen Quellen entschieden.
function applyDictionary(text, entries) {
  const input = String(text || "");
  const list = Array.isArray(entries) ? entries.filter((e) => e && e.word) : [];
  if (!input || list.length === 0) return input;

  let result = input;

  const sensitive = list.filter((e) => e.caseSensitive);
  if (sensitive.length) {
    const map = new Map(sensitive.map((e) => [e.word, e.replacement]));
    const words = sensitive.map((e) => escapeRegex(e.word)).sort((a, b) => b.length - a.length);
    const re = new RegExp(boundaryPattern(words), "gu");
    result = result.replace(re, (m) => (map.has(m) ? map.get(m) : m));
  }

  const insensitive = list.filter((e) => !e.caseSensitive);
  if (insensitive.length) {
    const map = new Map(insensitive.map((e) => [e.word.toLowerCase(), e.replacement]));
    const words = insensitive.map((e) => escapeRegex(e.word)).sort((a, b) => b.length - a.length);
    const re = new RegExp(boundaryPattern(words), "gui");
    result = result.replace(re, (m) => {
      const rep = map.get(m.toLowerCase());
      return rep === undefined ? m : rep;
    });
  }

  return result;
}

module.exports = { applyDictionary, escapeRegex };
