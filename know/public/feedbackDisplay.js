// Darstellung des Hilfreich-Zählers in der Ergebniszeile (UX-Konzept Abschnitt 5, "👍 12
// hilfreich"), reine Funktion ohne DOM -- dual-Modul wie diff.js/review.js.
//
// Nur der Positiv-Zähler wird in der Liste gezeigt, nicht auch "nicht hilfreich": das volle Bild
// (beide Zahlen) bleibt der Detailansicht und dem Werkzeug "Kritisches Feedback" vorbehalten. Ein
// Eintrag ganz ohne Feedback (0 hilfreich) zeigt nichts an, statt wie schlecht bewertet zu wirken.
function feedbackSummaryLabel(helpfulCount) {
  const n = Number(helpfulCount) || 0;
  if (n <= 0) return null;
  return `${n} hilfreich`;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { feedbackSummaryLabel };
}
