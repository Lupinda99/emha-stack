// Vertrauensangabe für Assistent-Antworten: sagt nicht nur WELCHE Einträge die Antwort stützen
// (das zeigen die Quellen-Links schon), sondern auch WIE VERLÄSSLICH das ist -- eine Antwort aus
// lauter nie geprüften Einträgen verdient weniger Vertrauen als eine aus verifizierten.
function buildConfidencePhrase(sources) {
  const total = sources.length;
  if (total === 0) return null;
  const verified = sources.filter((s) => s.verified).length;

  if (verified === total) {
    return `aus ${total} ${total === 1 ? "verifiziertem Eintrag" : "verifizierten Einträgen"}`;
  }
  if (verified === 0) {
    return `nur aus ${total} ${total === 1 ? "unverifiziertem Eintrag" : "unverifizierten Einträgen"}`;
  }
  return `aus ${total} Einträgen (${verified} verifiziert)`;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { buildConfidencePhrase };
}
