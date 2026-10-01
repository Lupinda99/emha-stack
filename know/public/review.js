// Review-Fälligkeit: reine Datumsrechnung, gebraucht vom Überfällig-Banner am Eintrag (siehe
// app.js). Dual-Modul wie diff.js -- Browser lädt es per <script>, node --test lädt es per
// require, server.js braucht es zur Laufzeit nicht (die Fällig-Liste rechnet direkt in SQL,
// siehe /api/entries-review-due in server.js).
function addMonths(date, months) {
  const d = new Date(date);
  d.setMonth(d.getMonth() + Number(months));
  return d;
}

function reviewDueDate(referenceDate, intervalMonths) {
  return addMonths(referenceDate, intervalMonths);
}

function isReviewDue(referenceDate, intervalMonths, now) {
  const nowDate = now ? new Date(now) : new Date();
  return reviewDueDate(referenceDate, intervalMonths).getTime() <= nowDate.getTime();
}

// Aus einem Ticket entstandener Entwurf (ticket_number), den noch niemand geprüft hat: sofort fällig
// (dieselbe Regel wie lib/review-due.js im Server).
function needsInitialReview(entry) {
  return !!(entry && entry.ticket_number && !entry.last_verified_at);
}

function isEntryReviewDue(entry, intervalMonths, now) {
  if (needsInitialReview(entry)) return true;
  return isReviewDue(entry.last_verified_at || entry.created_at, intervalMonths, now);
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { addMonths, reviewDueDate, isReviewDue, needsInitialReview, isEntryReviewDue };
}
