// Geschäftszeiten-Kalender (Paket „SLA mit Geschäftszeiten und Feiertagen", seit Welle 2 der
// Vereinfachung 2026-11-18 firmenweit): Quelle der Geschäftszeiten, des Bundeslands und der eigenen
// freien Tage ist settings › Unternehmen. Die Apps holen sie über GET /api/internal/company
// (Feld `calendar`, client/stack-company.js) und rechnen hier.
//
// Liegt einmal in packages/stack-core (Paket @emha/stack-core); die Apps laden sie mit
// require("@emha/stack-core/business-calendar") — keine Kopien mehr (Architektur-Review M1, 2026-11-19).
//
// Alles hier ist reine Rechnung ohne Datenbank und ohne externe Dienste:
//   - Zeitzone fest Europe/Berlin. Die Sommerzeit wird aus der EU-Regel abgeleitet (letzter
//     Sonntag im März bis letzter Sonntag im Oktober, jeweils 01:00 UTC) statt aus Intl — schnell,
//     deterministisch und in Tests ohne Zeitzonen-Datenbank derselbe Wert.
//   - Gesetzliche Feiertage je Bundesland: feste Termine plus bewegliche aus der Osterformel
//     (Gauß/„Anonymous Gregorian"). Regionale Sonderfälle (Mariä Himmelfahrt in katholischen
//     Gemeinden Bayerns, Augsburger Friedensfest, Fronleichnam in einzelnen Gemeinden Sachsens und
//     Thüringens) sind bewusst NICHT enthalten — sie gelten nicht landesweit; wer sie braucht,
//     trägt sie als eigenen freien Tag ein.
//   - Zeitrechnung in ECHTER Zeit: ein Geschäftsblock, der die Zeitumstellung überspannt, ist
//     eine Stunde länger oder kürzer als sein Zifferblatt.
//
// Kalender-Form (nach compileCalendar):
//   { hours: { 1..7: [[vonMinute, bisMinute], …] }  Mo=1 … So=7, Minuten seit Mitternacht (0..1440)
//     state: "BW", days: [{ from, to, label }]      eigene freie Tage, inklusive Grenzen (JJJJ-MM-TT)
//     defaultMode: "24x7" | "business" }            Kalender für Tickets OHNE Vertrag
// Speicherform (settings, Eingabe der Verwaltung): hours mit "HH:MM"-Paaren, sonst identisch.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const MAX_SPAN_DAYS = 3700; // Schutz gegen Endlosschleifen bei leerem Kalender oder absurden Werten

const STATES = {
  BW: "Baden-Württemberg", BY: "Bayern", BE: "Berlin", BB: "Brandenburg", HB: "Bremen", HH: "Hamburg",
  HE: "Hessen", MV: "Mecklenburg-Vorpommern", NI: "Niedersachsen", NW: "Nordrhein-Westfalen",
  RP: "Rheinland-Pfalz", SL: "Saarland", SN: "Sachsen", ST: "Sachsen-Anhalt", SH: "Schleswig-Holstein", TH: "Thüringen",
};
const DEFAULT_STATE = "BW";
const MODES = ["business", "24x7"];

// Mo–Fr 08:00–17:00, ohne Mittagspause (die Verwaltung kann Blöcke teilen).
const DEFAULT_HOURS = {
  1: [["08:00", "17:00"]], 2: [["08:00", "17:00"]], 3: [["08:00", "17:00"]], 4: [["08:00", "17:00"]], 5: [["08:00", "17:00"]],
  6: [], 7: [],
};

// --- Zeitzone Europe/Berlin -------------------------------------------------------------------

function lastSundayUtc(year, month, hourUtc) {
  // Letzter Sonntag des Monats (month 0-basiert) um hourUtc:00 UTC.
  const lastDay = new Date(Date.UTC(year, month + 1, 0));
  const back = lastDay.getUTCDay(); // 0 = Sonntag
  return Date.UTC(year, month, lastDay.getUTCDate() - back, hourUtc);
}

const dstCache = new Map();
function dstRange(year) {
  let r = dstCache.get(year);
  if (!r) {
    r = { start: lastSundayUtc(year, 2, 1), end: lastSundayUtc(year, 9, 1) };
    dstCache.set(year, r);
  }
  return r;
}

// Abstand Berlin − UTC in ms zu einem UTC-Zeitpunkt (1 h Winter, 2 h Sommer).
function offsetAt(utcMs) {
  const y = new Date(utcMs).getUTCFullYear();
  const { start, end } = dstRange(y);
  return utcMs >= start && utcMs < end ? 2 * HOUR : HOUR;
}

// Lokale Berliner Wandzeit → UTC. `minutes` darf 1440 sein (= Mitternacht des Folgetags).
// In der übersprungenen Stunde (März) gilt die Sommerzeit-Deutung, in der doppelten (Oktober) die frühere.
function localToUtc(y, m, d, minutes) {
  const asUtc = Date.UTC(y, m, d, 0, minutes);
  const summer = asUtc - 2 * HOUR;
  if (offsetAt(summer) === 2 * HOUR) return summer;
  return asUtc - HOUR;
}

// UTC → { y, m (0-basiert), d, wd (Mo=1 … So=7), minutes seit Mitternacht } in Berlin.
function localParts(utcMs) {
  const t = new Date(utcMs + offsetAt(utcMs));
  const dow = t.getUTCDay();
  return { y: t.getUTCFullYear(), m: t.getUTCMonth(), d: t.getUTCDate(), wd: dow === 0 ? 7 : dow, minutes: t.getUTCHours() * 60 + t.getUTCMinutes() };
}

// --- Feiertage --------------------------------------------------------------------------------

// Ostersonntag (Gregorianischer Kalender), Rückgabe { m (0-basiert), d }.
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
  const mm = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * mm + 114) / 31); // 3 = März, 4 = April
  const day = ((h + l - 7 * mm + 114) % 31) + 1;
  return { m: month - 1, d: day };
}

const pad = (n) => String(n).padStart(2, "0");
function isoOf(y, m, d) {
  const t = new Date(Date.UTC(y, m, d));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

const ALL = Object.keys(STATES);
// Feste Feiertage: [Monat 1-basiert, Tag, Name, Länder ("*" = bundesweit)]
const FIXED = [
  [1, 1, "Neujahr", "*"],
  [1, 6, "Heilige Drei Könige", ["BW", "BY", "ST"]],
  [3, 8, "Internationaler Frauentag", ["BE", "MV"]],
  [5, 1, "Tag der Arbeit", "*"],
  [8, 15, "Mariä Himmelfahrt", ["SL"]],
  [9, 20, "Weltkindertag", ["TH"]],
  [10, 3, "Tag der Deutschen Einheit", "*"],
  [10, 31, "Reformationstag", ["BB", "HB", "HH", "MV", "NI", "SN", "ST", "SH", "TH"]],
  [11, 1, "Allerheiligen", ["BW", "BY", "NW", "RP", "SL"]],
  [12, 25, "1. Weihnachtstag", "*"],
  [12, 26, "2. Weihnachtstag", "*"],
];
// Bewegliche: Tage nach Ostersonntag.
const MOVABLE = [
  [-2, "Karfreitag", "*"],
  [0, "Ostersonntag", ["BB"]],
  [1, "Ostermontag", "*"],
  [39, "Christi Himmelfahrt", "*"],
  [49, "Pfingstsonntag", ["BB"]],
  [50, "Pfingstmontag", "*"],
  [60, "Fronleichnam", ["BW", "BY", "HE", "NW", "RP", "SL"]],
];

function applies(scope, state) {
  return scope === "*" || scope.includes(state);
}

// Buß- und Bettag: der Mittwoch vor dem 23. November (nur Sachsen).
function bussUndBettag(year) {
  const nov23 = new Date(Date.UTC(year, 10, 23));
  const dow = nov23.getUTCDay(); // 0..6
  const back = ((dow - 3 + 7) % 7) || 7; // Tage bis zum Mittwoch davor (mindestens 1)
  return isoOf(year, 10, 23 - back);
}

const holidayCache = new Map();
// Map "JJJJ-MM-TT" → Name für ein Land und Jahr.
function holidaysOf(year, state) {
  const st = STATES[state] ? state : DEFAULT_STATE;
  const key = `${year}:${st}`;
  let map = holidayCache.get(key);
  if (map) return map;
  map = new Map();
  for (const [m, d, name, scope] of FIXED) if (applies(scope, st)) map.set(isoOf(year, m - 1, d), name);
  const e = easterSunday(year);
  for (const [offset, name, scope] of MOVABLE) if (applies(scope, st)) map.set(isoOf(year, e.m, e.d + offset), name);
  if (st === "SN") map.set(bussUndBettag(year), "Buß- und Bettag");
  holidayCache.set(key, map);
  return map;
}

// Liste { date, name } eines Jahres, sortiert — für die Anzeige in der Verwaltung.
function holidayList(year, state) {
  return [...holidaysOf(year, state)].map(([date, name]) => ({ date, name })).sort((a, b) => (a.date < b.date ? -1 : 1));
}

// --- Kalender bauen / prüfen ------------------------------------------------------------------

function parseHm(s) {
  const m = /^(\d{1,2}):([0-5]\d)$/.exec(String(s == null ? "" : s).trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || (h === 24 && min !== 0)) return null;
  return h * 60 + min;
}
function fmtHm(minutes) {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

const ISO_DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
function validIsoDay(s) {
  if (!ISO_DAY.test(String(s))) return false;
  const [y, m, d] = String(s).split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

// Blöcke eines Tages prüfen und ordnen: von < bis, keine Überlappung. Gibt { error } oder { blocks }.
function normalizeBlocks(list, label) {
  if (list == null) return { blocks: [] };
  if (!Array.isArray(list)) return { error: `${label}: Zeitblöcke müssen eine Liste sein` };
  const blocks = [];
  for (const pair of list) {
    if (!Array.isArray(pair) || pair.length !== 2) return { error: `${label}: jeder Block braucht Beginn und Ende` };
    const from = parseHm(pair[0]);
    const to = parseHm(pair[1]);
    if (from == null || to == null) return { error: `${label}: Uhrzeiten als HH:MM angeben (Ende höchstens 24:00)` };
    if (to <= from) return { error: `${label}: das Ende ${pair[1]} muss nach dem Beginn ${pair[0]} liegen` };
    blocks.push([from, to]);
  }
  blocks.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < blocks.length; i++) {
    if (blocks[i][0] < blocks[i - 1][1]) return { error: `${label}: die Zeitblöcke überschneiden sich` };
  }
  return { blocks };
}

const WEEKDAY_LABELS = { 1: "Montag", 2: "Dienstag", 3: "Mittwoch", 4: "Donnerstag", 5: "Freitag", 6: "Samstag", 7: "Sonntag" };
const MAX_CUSTOM_DAYS = 200;
const MAX_BLOCKS_PER_DAY = 6;

// Eingabe der Verwaltung prüfen. Gibt { error } oder { value } in Speicherform.
function parseCalendarInput(body) {
  const b = body || {};
  const hours = {};
  const rawHours = b.hours && typeof b.hours === "object" ? b.hours : null;
  if (!rawHours) return { error: "Geschäftszeiten je Wochentag erforderlich" };
  let any = false;
  for (let wd = 1; wd <= 7; wd++) {
    const list = rawHours[wd] != null ? rawHours[wd] : rawHours[String(wd)];
    const r = normalizeBlocks(list, WEEKDAY_LABELS[wd]);
    if (r.error) return { error: r.error };
    if (r.blocks.length > MAX_BLOCKS_PER_DAY) return { error: `${WEEKDAY_LABELS[wd]}: höchstens ${MAX_BLOCKS_PER_DAY} Zeitblöcke` };
    hours[wd] = r.blocks.map(([f, t]) => [fmtHm(f), fmtHm(t)]);
    if (r.blocks.length) any = true;
  }
  if (!any) return { error: "Mindestens ein Wochentag braucht Geschäftszeiten — sonst gäbe es keine Zeit, in der die SLA-Uhr läuft" };
  const state = String(b.state || DEFAULT_STATE).toUpperCase();
  if (!STATES[state]) return { error: "Unbekanntes Bundesland" };
  const days = [];
  if (b.days != null) {
    if (!Array.isArray(b.days)) return { error: "Eigene freie Tage müssen eine Liste sein" };
    if (b.days.length > MAX_CUSTOM_DAYS) return { error: `Höchstens ${MAX_CUSTOM_DAYS} eigene freie Tage` };
    for (const d of b.days) {
      if (!d || typeof d !== "object") return { error: "Ungültiger freier Tag" };
      const from = String(d.from || d.date || "").trim();
      const to = String(d.to || from).trim();
      if (!validIsoDay(from) || !validIsoDay(to)) return { error: "Freie Tage brauchen ein gültiges Datum (JJJJ-MM-TT)" };
      if (to < from) return { error: `Freier Tag: das Ende ${to} liegt vor dem Beginn ${from}` };
      const label = String(d.label == null ? "" : d.label).replace(/[\r\n\t]+/g, " ").trim().slice(0, 80);
      days.push({ from, to, label });
    }
    days.sort((a, b2) => (a.from < b2.from ? -1 : a.from > b2.from ? 1 : 0));
  }
  const defaultMode = b.defaultMode == null || b.defaultMode === "" ? "24x7" : String(b.defaultMode);
  if (!MODES.includes(defaultMode)) return { error: "Kalender für Tickets ohne Vertrag: Geschäftszeiten oder 24/7" };
  return { value: { hours, state, days, defaultMode } };
}

// Speicherform (oder Rohdaten, auch kaputte) → Laufzeitform. Kaputtes fällt auf die Vorgabe zurück,
// nie auf eine Ausnahme mitten in einer Ticketanlage.
function compileCalendar(raw) {
  if (raw && raw._compiled) return raw;
  let src = raw;
  let parsed = src && typeof src === "object" ? parseCalendarInput(src) : null;
  if (!parsed || parsed.error) {
    // Teil-Eingaben (nur Stunden kaputt) nicht wegwerfen, aber sicher bleiben: Vorgabe.
    const fallbackMode = src && typeof src === "object" && MODES.includes(src.defaultMode) ? src.defaultMode : "24x7";
    parsed = parseCalendarInput({ hours: DEFAULT_HOURS, state: DEFAULT_STATE, days: [], defaultMode: fallbackMode });
  }
  const v = parsed.value;
  const hours = {};
  for (let wd = 1; wd <= 7; wd++) hours[wd] = v.hours[wd].map(([f, t]) => [parseHm(f), parseHm(t)]);
  return { _compiled: true, hours, state: v.state, days: v.days, defaultMode: v.defaultMode };
}

let defaultCompiled = null;
function defaultCalendar() {
  if (!defaultCompiled) defaultCompiled = compileCalendar({ hours: DEFAULT_HOURS, state: DEFAULT_STATE, days: [], defaultMode: "24x7" });
  return defaultCompiled;
}

// Speicherform der Vorgabe (für die Verwaltung, wenn noch nichts gespeichert ist).
function defaultInput() {
  return { hours: JSON.parse(JSON.stringify(DEFAULT_HOURS)), state: DEFAULT_STATE, days: [], defaultMode: "24x7" };
}

// --- Rechnen ----------------------------------------------------------------------------------

function isFreeDay(cal, y, m, d) {
  const iso = isoOf(y, m, d);
  if (holidaysOf(y, cal.state).has(iso)) return true;
  for (const r of cal.days) if (iso >= r.from && iso <= r.to) return true;
  return false;
}

// Geschäftsblöcke eines bürgerlichen Tages als UTC-Intervalle.
function intervalsOfDay(cal, y, m, d) {
  if (isFreeDay(cal, y, m, d)) return [];
  const dow = new Date(Date.UTC(y, m, d)).getUTCDay();
  const blocks = cal.hours[dow === 0 ? 7 : dow];
  return blocks.map(([f, t]) => [localToUtc(y, m, d, f), localToUtc(y, m, d, t)]);
}

function hasHours(cal) {
  return cal && Object.values(cal.hours).some((b) => b.length);
}

// start + ms Geschäftszeit. Beginnt der Start außerhalb der Geschäftszeit, läuft die Uhr ab dem
// nächsten Blockbeginn. Endet die Zeit genau am Blockende, gilt das Blockende (nicht der nächste Tag).
function addBusinessMs(startMs, ms, cal) {
  const need = Number(ms) || 0;
  if (!(need > 0)) return startMs;
  if (!hasHours(cal)) return startMs + need;
  let remaining = need;
  const p = localParts(startMs);
  for (let i = 0; i < MAX_SPAN_DAYS; i++) {
    const t = new Date(Date.UTC(p.y, p.m, p.d + i));
    for (const [s, e] of intervalsOfDay(cal, t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate())) {
      if (e <= startMs) continue;
      const from = Math.max(s, startMs);
      const avail = e - from;
      if (remaining <= avail) return from + remaining;
      remaining -= avail;
    }
  }
  return startMs + need;
}

// Geschäftszeit zwischen a und b in ms (0, wenn b ≤ a).
function businessMsBetween(aMs, bMs, cal) {
  if (!(bMs > aMs)) return 0;
  if (!hasHours(cal) || bMs - aMs > MAX_SPAN_DAYS * DAY) return Math.max(0, bMs - aMs);
  const p = localParts(aMs);
  let sum = 0;
  const days = Math.ceil((bMs - aMs) / DAY) + 2;
  for (let i = 0; i < days; i++) {
    const t = new Date(Date.UTC(p.y, p.m, p.d + i));
    for (const [s, e] of intervalsOfDay(cal, t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate())) {
      if (s >= bMs) return sum;
      const from = Math.max(s, aMs);
      const to = Math.min(e, bMs);
      if (to > from) sum += to - from;
    }
  }
  return sum;
}

// --- Unternehmen (settings) → Kalender ----------------------------------------------------------
// settings speichert je Wochentag { closed, from, to, from2?, to2? } unter mon … sun, dazu
// holidayState und freeDays. Daraus wird die Speicherform oben (ohne defaultMode — welcher Kalender
// für Tickets OHNE Vertrag gilt, entscheidet tickets selbst).
const COMPANY_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
function fromCompany(company) {
  const c = company && typeof company === "object" ? company : {};
  const src = c.hours && typeof c.hours === "object" ? c.hours : {};
  const hours = {};
  COMPANY_DAYS.forEach((key, i) => {
    const h = src[key] && typeof src[key] === "object" ? src[key] : { closed: true };
    const blocks = [];
    if (!h.closed) {
      if (h.from && h.to) blocks.push([h.from, h.to]);
      if (h.from2 && h.to2) blocks.push([h.from2, h.to2]);
    }
    hours[i + 1] = blocks;
  });
  const state = STATES[c.holidayState] ? c.holidayState : DEFAULT_STATE;
  const days = Array.isArray(c.freeDays) ? c.freeDays.map((d) => ({ from: d.from, to: d.to || d.from, label: d.label || "" })) : [];
  return { hours, state, days };
}

module.exports = {
  STATES, DEFAULT_STATE, MODES, DEFAULT_HOURS, WEEKDAY_LABELS, HOUR, DAY, COMPANY_DAYS, fromCompany,
  easterSunday, holidaysOf, holidayList, parseCalendarInput, compileCalendar, defaultCalendar, defaultInput,
  addBusinessMs, businessMsBetween, isFreeDay, intervalsOfDay, offsetAt, localToUtc, localParts, validIsoDay, fmtHm, parseHm,
};
