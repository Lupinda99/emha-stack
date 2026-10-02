// import-date.js — Datum aus einer Importquelle (Windows-Export, RMM-CSV) für das Gerät.
//
// Anders als die Eingabe im Formular bricht ein Import nicht an einem kaputten Datum ab: er stammt
// aus einer Datei, nicht aus einer Eingabe. Ein echtes Datum (JJJJ-MM-TT oder TT.MM.JJJJ) wird als
// ISO übernommen, alles andere bleibt leer (lib/field-validate.js normalizeDate ist die Regel).
"use strict";

const { normalizeDate } = require("./field-validate");

function importDate(raw) {
  const r = normalizeDate(raw);
  return r.ok ? r.value : "";
}

module.exports = { importDate };
