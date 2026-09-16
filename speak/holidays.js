// Deutsche Feiertage rein lokal berechnet (keine externe API) — bewegliche Feiertage über den
// Ostersonntag (Gauss/Meeus-Algorithmus), Bundesland-Zuordnung nach den 16 Landesregelungen.
// Bewusst weggelassen: Augsburger Friedensfest (nur Stadt Augsburg) und Mariä Himmelfahrt in
// Bayern (dort nur in überwiegend katholischen Gemeinden, nicht landesweit) — beides ist keine
// landesweite Regelung und würde hier eine falsche Zusicherung machen.
const STATES = {
  BW: "Baden-Württemberg",
  BY: "Bayern",
  BE: "Berlin",
  BB: "Brandenburg",
  HB: "Bremen",
  HH: "Hamburg",
  HE: "Hessen",
  MV: "Mecklenburg-Vorpommern",
  NI: "Niedersachsen",
  NW: "Nordrhein-Westfalen",
  RP: "Rheinland-Pfalz",
  SL: "Saarland",
  SN: "Sachsen",
  ST: "Sachsen-Anhalt",
  SH: "Schleswig-Holstein",
  TH: "Thüringen",
};

function pad(n) {
  return String(n).padStart(2, "0");
}
function toIso(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function addDays(d, n) {
  const r = new Date(d.getTime());
  r.setDate(r.getDate() + n);
  return r;
}

// Meeus/Jones/Butcher-Algorithmus, gültig im gregorianischen Kalender.
function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31); // 3=März, 4=April
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

// Buß- und Bettag: Mittwoch vor dem 23. November (fällt der 23. selbst auf einen Mittwoch, zählt
// er nicht mit — deshalb wird ab dem 22. rückwärts gesucht).
function bussUndBettag(year) {
  let d = new Date(year, 10, 22);
  while (d.getDay() !== 3) d = addDays(d, -1);
  return d;
}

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
  const easter = easterSunday(y);
  const list = [
    { date: new Date(y, 0, 1), name: "Neujahr", states: null },
    { date: addDays(easter, -2), name: "Karfreitag", states: null },
    { date: addDays(easter, 1), name: "Ostermontag", states: null },
    { date: new Date(y, 4, 1), name: "Tag der Arbeit", states: null },
    { date: addDays(easter, 39), name: "Christi Himmelfahrt", states: null },
    { date: addDays(easter, 50), name: "Pfingstmontag", states: null },
    { date: new Date(y, 9, 3), name: "Tag der Deutschen Einheit", states: null },
    { date: new Date(y, 11, 25), name: "1. Weihnachtstag", states: null },
    { date: new Date(y, 11, 26), name: "2. Weihnachtstag", states: null },
    { date: new Date(y, 0, 6), name: "Heilige Drei Könige", states: ["BW", "BY", "ST"] },
    { date: new Date(y, 2, 8), name: "Internationaler Frauentag", states: ["BE"] },
    { date: addDays(easter, 60), name: "Fronleichnam", states: ["BW", "BY", "HE", "NW", "RP", "SL"] },
    { date: new Date(y, 7, 15), name: "Mariä Himmelfahrt", states: ["SL"] },
    { date: new Date(y, 8, 20), name: "Weltkindertag", states: ["TH"] },
    {
      date: new Date(y, 9, 31),
      name: "Reformationstag",
      states: ["BB", "HB", "HH", "MV", "NI", "SH", "SN", "ST", "TH"],
    },
    { date: new Date(y, 10, 1), name: "Allerheiligen", states: ["BW", "BY", "NW", "RP", "SL"] },
    { date: bussUndBettag(y), name: "Buß- und Bettag", states: ["SN"] },
  ];
  return list
    .filter((h) => !h.states || h.states.includes(state))
    .map((h) => ({ date: toIso(h.date), name: h.name }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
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
