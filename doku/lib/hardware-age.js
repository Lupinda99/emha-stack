// hardware-age.js — SQL-Bausteine zum Hardwarealter (general_devices.anschaffungsdatum, Migration 073).
//
// Dieselbe Regel wie public/device-age.js (isOlderThan): strikt älter als n Kalenderjahre, gerechnet
// ab dem Berliner Kalendertag; ein Freitext-Altwert oder ein Datum in der Zukunft zählt nicht
// (safeDateSql liefert dafür NULL). `col` und `years` kommen immer aus dem Code, nie aus einer Eingabe.
"use strict";

const { safeDateSql } = require("./field-validate");

const BERLIN_TODAY_SQL = "(now() AT TIME ZONE 'Europe/Berlin')::date";

function olderThanSql(col, years) {
  if (!Number.isInteger(years) || years < 1 || years > 50) throw new Error(`olderThanSql: ungültige Jahre ${years}`);
  return `COALESCE(${safeDateSql(col)} < ${BERLIN_TODAY_SQL} - interval '${years} years', false)`;
}

// Gepflegt = echtes Datum, nicht in der Zukunft (das Alter ist dann berechenbar).
function datedSql(col) {
  return `COALESCE(${safeDateSql(col)} <= ${BERLIN_TODAY_SQL}, false)`;
}

module.exports = { BERLIN_TODAY_SQL, olderThanSql, datedSql };
