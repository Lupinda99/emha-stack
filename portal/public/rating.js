// Bewertungsformular (P16 csat): reine Hilfen ohne DOM -- Grenzen, Wörter zu den Noten, Prüfung vor dem
// Senden und die Texte der Dankeseite. ticket.js benutzt sie, test/csat-form.test.js prüft sie ohne
// Browser. Alle Texte in Sie-Form. Eine Note steht nie nur als Zahl, Stern oder Farbe, immer mit Wort.
"use strict";
window.portalRating = (function () {
  const COMMENT_MAX = 500;
  const SCORE_WORDS = { 1: "gar nicht zufrieden", 2: "wenig zufrieden", 3: "teils, teils", 4: "zufrieden", 5: "sehr zufrieden" };

  // Fehlertext oder null. score: Zahl 1-5 (oder null/NaN, wenn nichts gewählt ist), comment: der getrimmte Text.
  function check({ score, comment }) {
    if (!Number.isInteger(score) || score < 1 || score > 5) return "Bitte wählen Sie eine Bewertung von 1 bis 5.";
    if (String(comment || "").length > COMMENT_MAX) return `Bitte fassen Sie Ihren Kommentar auf höchstens ${COMMENT_MAX} Zeichen zusammen.`;
    return null;
  }

  function counterText(length) {
    const n = Number(length) || 0;
    return n > COMMENT_MAX ? `${n} von ${COMMENT_MAX} Zeichen – bitte kürzen` : `${n} von ${COMMENT_MAX} Zeichen`;
  }

  // Zeile unter „Vielen Dank für Ihre Rückmeldung“: Note mit Wort, optional der eigene Kommentar.
  function doneText(rating) {
    const word = SCORE_WORDS[rating.score];
    return `Ihre Bewertung: ${rating.score} von 5${word ? ` (${word})` : ""}${rating.comment ? ` · „${rating.comment}“` : ""}`;
  }

  return { COMMENT_MAX, SCORE_WORDS, check, counterText, doneText };
})();
