"use strict";
// Einzahl/Mehrzahl für Meldungstexte: plural(1, "Datei", "Dateien") -> "1 Datei",
// plural(3, "Datei", "Dateien") -> "3 Dateien". Ersetzt Klammerformen wie „Datei(en)“ und die
// falsche Einzahl „1 Dateien“. Die Zahl steht vorn; wer sie anders setzen will, nimmt pick().
function pick(n, one, many) {
  return Number(n) === 1 ? one : many;
}

function plural(n, one, many) {
  return `${n} ${pick(n, one, many)}`;
}

module.exports = { plural, pick };
