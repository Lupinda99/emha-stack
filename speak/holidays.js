// Deutsche Feiertage für die Feiertagsansagen. Die Rechnung (Osterformel, Bundesland-Zuordnung,
// bewusst ohne regionale Sonderfälle wie Augsburger Friedensfest oder Mariä Himmelfahrt in Bayern)
// liegt seit Welle 3b der Vereinfachung einmal in @emha/stack-core/business-calendar — dieselbe
// Quelle wie SLA-Fristen und Geschäftszeiten (settings › Unternehmen). Hier bleiben nur die Prüfung
// der Eingaben und die gesprochene Datumsform.
const BC = require("@emha/stack-core/business-calendar");

const STATES = BC.STATES;

function computeHolidays(stateCode, year) {
  const state = String(stateCode || "").toUpperCase();
  if (!STATES[state]) {
    const err = new Error(`Unbekanntes Bundesland: ${stateCode}`);
    err.code = "BAD_STATE";
    throw err;
  }
  const y = Number(year);
  if (!Number.isInteger(y) || y < 1900 || y > 2200) {
    const err = new Error(`Ungültiges Jahr: ${year}`);
    err.code = "BAD_YEAR";
    throw err;
  }
  return BC.holidayList(y, state);
}

function listStates() {
  return Object.entries(STATES).map(([id, name]) => ({ id, name }));
}

const MONTHS_DE = [
  "Januar", "Februar", "März", "April", "Mai", "Juni",
  "Juli", "August", "September", "Oktober", "November", "Dezember",
];
// "2026-04-03" -> "3. April 2026" — die gesprochene Form fürs {Datum}-Platzhalter in der
// Feiertagsvorlage, nicht das ISO-Format, das die API sonst verwendet.
function formatGermanDate(iso) {
  const [y, m, d] = String(iso).split("-").map(Number);
  return `${d}. ${MONTHS_DE[m - 1]} ${y}`;
}

module.exports = { computeHolidays, listStates, formatGermanDate, STATES };
