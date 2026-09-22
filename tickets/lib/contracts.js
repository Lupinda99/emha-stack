// Verträge: Periodenfenster aus period + period_start und Kontingentverbrauch darin. Alle Tage
// sind ISO-Strings "YYYY-MM-DD" und werden als Text verglichen — kein Date-Objekt, keine Zeitzone.
const KINDS = ["stundenpaket", "flatrate", "einzelabrechnung"];
const PERIODS = ["monat", "quartal", "jahr", "einmalig"];
const PERIOD_MONTHS = { monat: 1, quartal: 3, jahr: 12 };

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function isIsoDay(s) {
  if (typeof s !== "string" || !DAY_RE.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1) return false;
  return d <= daysInMonth(y, m - 1);
}

function daysInMonth(year, monthIndex) {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

function pad(n) {
  return String(n).padStart(2, "0");
}

function toIsoDay(date) {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function todayIso(now = Date.now()) {
  return toIsoDay(new Date(now));
}

// Monate addieren, Tag auf die Monatslänge klemmen (31. Januar + 1 Monat = 28./29. Februar).
function addMonths(isoDay, months) {
  const [y, m, d] = isoDay.split("-").map(Number);
  const total = (m - 1) + months;
  const year = y + Math.floor(total / 12);
  const monthIndex = ((total % 12) + 12) % 12;
  const day = Math.min(d, daysInMonth(year, monthIndex));
  return `${year}-${pad(monthIndex + 1)}-${pad(day)}`;
}

// Das Periodenfenster, in dem `today` liegt: { start, end } mit end exklusiv. Für "einmalig"
// gibt es genau ein Fenster ab period_start ohne Ende. Liegt heute vor period_start, ist die
// erste Periode das Fenster (Kontingent gilt dann schon, aber noch ohne Verbrauch).
function periodWindow(contract, today = todayIso()) {
  const start0 = contract.period_start;
  if (!isIsoDay(start0)) return null;
  if (contract.period === "einmalig") return { start: start0, end: null };
  const months = PERIOD_MONTHS[contract.period];
  if (!months) return null;
  let start = start0;
  let end = addMonths(start0, months);
  // Schrittweise statt Division: die Tag-Klemmung (31. → 30.) verschiebt sich sonst.
  let steps = 1;
  while (end <= today && steps < 10000) {
    steps += 1;
    start = end;
    end = addMonths(start0, months * steps);
  }
  return { start, end };
}

// Kontingentverbrauch: zählt nur Tätigkeiten, deren Zeitart `counts_quota = 1` hat (AZ0, MSP1–3,
// AZN — nicht Garantie, Kulanz, Anfahrt). Gezählt wird die echte Dauer; Takt und Faktor gelten nur
// für die Rechnung. Einträge ohne (bekannte) Zeitart fallen auf die alte Regel zurück: abrechenbar
// = verbraucht Kontingent.
const QUOTA_SQL = `SELECT COALESCE(SUM(e.minutes), 0) AS m
  FROM time_entries e LEFT JOIN activity_types a ON a.code = e.activity_type
  WHERE e.contract_id = ? AND COALESCE(a.counts_quota, e.billable) = 1 AND e.worked_on >= ?`;

function minutesInWindow(db, contractId, window) {
  if (!window) return 0;
  const row = window.end
    ? db.prepare(`${QUOTA_SQL} AND e.worked_on < ?`).get(contractId, window.start, window.end)
    : db.prepare(QUOTA_SQL).get(contractId, window.start);
  return row.m;
}

// Verbrauch relativ zum Kontingent. Ohne hours_included (Flatrate, Einzelabrechnung) gibt es
// keinen Prozentwert, nur die Minuten.
function usageFromMinutes(contract, minutesUsed) {
  const included = Number(contract.hours_included);
  const hasQuota = Number.isFinite(included) && included > 0;
  const includedMinutes = hasQuota ? Math.round(included * 60) : null;
  const percent = hasQuota ? Math.round((minutesUsed / includedMinutes) * 1000) / 10 : null;
  return {
    minutesUsed,
    includedMinutes,
    remainingMinutes: hasQuota ? includedMinutes - minutesUsed : null,
    percent,
    exceeded: hasQuota ? minutesUsed > includedMinutes : false,
  };
}

function contractUsage(db, contract, today = todayIso()) {
  const window = periodWindow(contract, today);
  const minutesUsed = minutesInWindow(db, contract.id, window);
  return { window, ...usageFromMinutes(contract, minutesUsed) };
}

// Ablauf-Zustand als Wort: "abgelaufen", "laeuft_ab" (innerhalb 30 Tagen), "ok" oder null ohne Datum.
function renewalState(contract, today = todayIso()) {
  if (!isIsoDay(contract.renews_at)) return null;
  if (contract.renews_at < today) return "abgelaufen";
  const soon = addDays(today, 30);
  return contract.renews_at <= soon ? "laeuft_ab" : "ok";
}

function addDays(isoDay, days) {
  const [y, m, d] = isoDay.split("-").map(Number);
  return toIsoDay(new Date(Date.UTC(y, m - 1, d + days)));
}

module.exports = { KINDS, PERIODS, isIsoDay, addMonths, addDays, todayIso, periodWindow, minutesInWindow, usageFromMinutes, contractUsage, renewalState };
