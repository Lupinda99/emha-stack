// Ablauf- und Prüf-Erinnerungen (Tiefe-Runde 2026-09-26, Paket E2). Reine Logik: aus „Gültig bis“
// und „Letzte Prüfung“ eines Notfallhandbuchs den Zustand ableiten — für die Attention-Liste der
// Console und die monatliche Sammelmail.
"use strict";

const DAY_MS = 24 * 60 * 60 * 1000;
const EXPIRY_WARN_DAYS = 30;
const STALE_REVIEW_MS = 365 * DAY_MS;

// valid_until ist ein reines Datum (JJJJ-MM-TT). Wie lib/completeness.js: gültig bis zum Ende des
// Tages (UTC-Mitternacht des Folgetags), damit das Ergebnis nicht von der Server-Zeitzone abhängt.
function endOfValidity(validUntil) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(validUntil || "").trim());
  if (!m) return null;
  const end = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1);
  return Number.isFinite(end) ? end : null;
}

// → { state: "missing" | "expired" | "expiring" | "ok", daysLeft }
function validityState(validUntil, now = Date.now(), warnDays = EXPIRY_WARN_DAYS) {
  const end = endOfValidity(validUntil);
  if (end == null) return { state: "missing", daysLeft: null };
  if (end <= now) return { state: "expired", daysLeft: Math.floor((end - now) / DAY_MS) };
  const daysLeft = Math.ceil((end - now) / DAY_MS) - 1;
  return { state: daysLeft < warnDays ? "expiring" : "ok", daysLeft };
}

// → "never" | "stale" | "ok"
function reviewState(lastReviewedAt, now = Date.now()) {
  if (!lastReviewedAt) return "never";
  return now - lastReviewedAt > STALE_REVIEW_MS ? "stale" : "ok";
}

function fmtDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  return m ? `${m[3]}.${m[2]}.${m[1]}` : String(iso || "");
}

// Zeilen für die Sammelmail: je Kunde höchstens eine Zeile mit allen fälligen Punkten.
function reminderLines(customers, now = Date.now()) {
  const lines = [];
  for (const c of customers) {
    const parts = [];
    const v = validityState(c.valid_until, now);
    if (v.state === "expired") parts.push(`abgelaufen seit ${fmtDay(c.valid_until)}`);
    else if (v.state === "expiring") parts.push(`läuft am ${fmtDay(c.valid_until)} ab`);
    const r = reviewState(c.last_reviewed_at, now);
    if (r === "never") parts.push("noch nie geprüft");
    else if (r === "stale") parts.push("seit über 12 Monaten nicht geprüft");
    // emergency-tiefe E6: weitere fällige Punkte des Aufrufers (z. B. „Notfallübung überfällig“).
    for (const extra of c.extra || []) if (extra) parts.push(extra);
    if (parts.length) lines.push({ customerId: c.id, name: c.name, text: `${c.name}: ${parts.join(", ")}` });
  }
  return lines;
}

module.exports = { validityState, reviewState, reminderLines, endOfValidity, fmtDay, EXPIRY_WARN_DAYS, STALE_REVIEW_MS, DAY_MS };
