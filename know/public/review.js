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

if (typeof module !== "undefined" && module.exports) {
  module.exports = { addMonths, reviewDueDate, isReviewDue };
}
