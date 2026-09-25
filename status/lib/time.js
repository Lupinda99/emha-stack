// Zeitangaben für Menschen (Alarmtexte, SLA-PDF, Cockpit-Kacheln) immer in Europe/Berlin. Die
// Container setzen bewusst kein TZ — ohne ausdrückliche Zeitzone gäbe toLocaleString dort UTC aus.
const TIME_ZONE = "Europe/Berlin";

function fmtDateTime(ts) {
  return new Date(ts).toLocaleString("de-DE", { timeZone: TIME_ZONE, dateStyle: "short", timeStyle: "short" });
}

function fmtDate(ts) {
  return new Date(ts).toLocaleDateString("de-DE", { timeZone: TIME_ZONE });
}

module.exports = { fmtDateTime, fmtDate, TIME_ZONE };
