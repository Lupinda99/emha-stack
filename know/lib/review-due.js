"use strict";
// Fälligkeit der Prüfung als SQL-Fragmente, geteilt von GET /api/entries-review-due und der
// Attention Queue (GET /api/internal/attention). Beide Abfragen laufen über
// `FROM entries e LEFT JOIN review_intervals ri ON ri.category = e.category`.
//
// Fällig ist ein Eintrag, wenn (zuletzt geprüft, sonst erstellt) + Kategorie-Intervall in der
// Vergangenheit liegt -- nie geprüfte Einträge zählen ab ihrem Erstelldatum. Ausnahme (P8
// „wissen-aus-ticket"): ein aus einem Ticket entstandener Entwurf (ticket_number gesetzt), den noch
// niemand geprüft hat, ist SOFORT fällig und steht ab Erstelldatum in „Prüfung fällig". Eine
// automatisch erzeugte Fassung soll nicht ein Jahr lang unbemerkt als Wissen gelten.
const DEFAULT_MONTHS = 12;
const PENDING_SQL = "(e.ticket_number IS NOT NULL AND e.last_verified_at IS NULL)";

function reviewDueSql(defaultMonths) {
  const months = Number.isInteger(defaultMonths) && defaultMonths > 0 ? defaultMonths : DEFAULT_MONTHS;
  const regular = `COALESCE(e.last_verified_at, e.created_at) + (COALESCE(ri.months, ${months}) || ' months')::interval`;
  return {
    pendingSql: PENDING_SQL,
    dueSinceSql: `CASE WHEN ${PENDING_SQL} THEN e.created_at ELSE ${regular} END`,
    whereSql: `(${PENDING_SQL} OR ${regular} <= now())`,
  };
}

module.exports = { reviewDueSql, PENDING_SQL };
