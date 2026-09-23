// Zeitpläne für Jobs (Masterplan Kap. 67, 89, 93). Rein: rechnet den nächsten Lauf aus.
//
// Zeiten gelten in der Zeitzone des Betreibers (Standard Europe/Berlin), nicht in UTC — ein
// Techniker, der "täglich 22:00" einstellt, meint 22 Uhr hier, auch im Sommer. Die Umrechnung
// läuft über Intl, damit Sommer-/Winterzeit ohne eigene Tabelle stimmt.
//
// Arten:
//   manual      nur von Hand (und für Massenaktionen)
//   once        {at: ISO-Zeitpunkt}
//   hourly      {everyHours: 1–24}
//   daily       {time: "HH:MM"}
//   weekly      {days: ["mon", …], time: "HH:MM"}
//   onboarding  läuft einmal für jeden neu registrierten Agenten (Kap. 73)
const KINDS = ["manual", "once", "hourly", "daily", "weekly", "onboarding"];
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

function validateSchedule(s) {
  if (!s || typeof s !== "object") return { error: "Zeitplan fehlt." };
  if (!KINDS.includes(s.kind)) return { error: "Unbekannte Zeitplan-Art." };
  switch (s.kind) {
    case "manual":
    case "onboarding":
      return { schedule: { kind: s.kind } };
    case "once": {
      const t = Date.parse(s.at);
      if (!Number.isFinite(t)) return { error: "Zeitpunkt fehlt oder ist ungültig." };
      return { schedule: { kind: "once", at: new Date(t).toISOString() } };
    }
    case "hourly": {
      const n = Number(s.everyHours);
      if (!Number.isInteger(n) || n < 1 || n > 24) return { error: "Stündlich: alle 1 bis 24 Stunden." };
      return { schedule: { kind: "hourly", everyHours: n } };
    }
    case "daily":
      if (!TIME.test(String(s.time || ""))) return { error: "Uhrzeit als HH:MM." };
      return { schedule: { kind: "daily", time: s.time } };
    case "weekly": {
      const days = Array.isArray(s.days) ? [...new Set(s.days.filter((d) => DAYS.includes(d)))] : [];
      if (days.length === 0) return { error: "Mindestens ein Wochentag." };
      if (!TIME.test(String(s.time || ""))) return { error: "Uhrzeit als HH:MM." };
      return { schedule: { kind: "weekly", days, time: s.time } };
    }
    default:
      return { error: "Unbekannte Zeitplan-Art." };
  }
}

// Ortszeit-Bestandteile eines Zeitpunkts in der Zeitzone tz.
function partsIn(date, tz) {
  const f = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hour12: false,
  });
  const o = {};
  for (const p of f.formatToParts(date)) o[p.type] = p.value;
  return {
    year: Number(o.year), month: Number(o.month), day: Number(o.day),
    hour: Number(o.hour) % 24, minute: Number(o.minute), weekday: o.weekday.slice(0, 3).toLowerCase(),
  };
}

// UTC-Zeitpunkt für eine Ortszeit (y-m-d h:m) in tz. Zweimal korrigiert, damit der Tag der
// Zeitumstellung stimmt.
function zonedToUtc(y, m, d, h, min, tz) {
  let guess = Date.UTC(y, m - 1, d, h, min);
  for (let i = 0; i < 2; i++) {
    const p = partsIn(new Date(guess), tz);
    const asIfUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    guess += Date.UTC(y, m - 1, d, h, min) - asIfUtc;
  }
  return new Date(guess);
}

// Nächster Lauf NACH `from`. null = kein weiterer Lauf (manual, onboarding, once in der
// Vergangenheit).
function nextRunAt(schedule, from = new Date(), tz = "Europe/Berlin") {
  const s = schedule || {};
  if (s.kind === "once") {
    const t = new Date(s.at);
    return t > from ? t : null;
  }
  if (s.kind === "hourly") {
    return new Date(from.getTime() + s.everyHours * 3600000);
  }
  if (s.kind === "daily" || s.kind === "weekly") {
    const [hh, mm] = s.time.split(":").map(Number);
    const base = partsIn(from, tz);
    for (let add = 0; add <= 8; add++) {
      // Kalendertag base + add, über UTC-Mittag gezählt, damit keine Zeitumstellung dazwischenfunkt.
      const noon = new Date(Date.UTC(base.year, base.month - 1, base.day + add, 12));
      const y = noon.getUTCFullYear(), mo = noon.getUTCMonth() + 1, d = noon.getUTCDate();
      const candidate = zonedToUtc(y, mo, d, hh, mm, tz);
      if (candidate <= from) continue;
      if (s.kind === "weekly" && !s.days.includes(partsIn(candidate, tz).weekday)) continue;
      return candidate;
    }
    return null;
  }
  return null;
}

// Lesbar für die Oberfläche.
const DAY_LABELS = { mon: "Mo", tue: "Di", wed: "Mi", thu: "Do", fri: "Fr", sat: "Sa", sun: "So" };
function describe(schedule) {
  const s = schedule || {};
  switch (s.kind) {
    case "manual": return "von Hand";
    case "onboarding": return "bei jedem neuen Agenten";
    case "once": return `einmalig ${new Date(s.at).toLocaleString("de-DE", { timeZone: "Europe/Berlin" })}`;
    case "hourly": return s.everyHours === 1 ? "stündlich" : `alle ${s.everyHours} Stunden`;
    case "daily": return `täglich ${s.time}`;
    case "weekly": return `${s.days.map((d) => DAY_LABELS[d]).join(", ")} ${s.time}`;
    default: return "–";
  }
}

module.exports = { KINDS, DAYS, validateSchedule, nextRunAt, describe, zonedToUtc, partsIn };
