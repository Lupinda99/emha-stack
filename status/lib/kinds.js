// Die eine Quelle für „welche Monitor-Arten gibt es" und „welches Intervall ist je Art erlaubt".
// Server (Validierung, Standardwert beim Anlegen) und Oberfläche (GET /api/kinds → Formular)
// lesen dieselben Zahlen, damit ein Whois-Monitor nicht mit 60-Sekunden-Takt angelegt werden kann,
// nur weil das Formular großzügiger war als die Validierung.
//
// `internal` fehlt bewusst: solche Monitore legt niemand über die API an, sie kommen aus der
// Migration und sind gesperrt (locked).
const MONITOR_KINDS = ["http", "tcp", "ping", "dns", "tls", "blacklist", "domain", "emailsec", "dnsdrift", "smtp", "heartbeat"];

const MINUTE = 60;
const HOUR = 60 * MINUTE;

// min/max/default in Sekunden. Die Grenzen richten sich danach, was das Ziel verträgt: Whois- und
// DNSBL-Abfragen sind bei fremden Betreibern zu Gast (Minutentakt wäre Missbrauch), ein Mailserver
// verträgt dagegen denselben 5-Minuten-Takt wie ein HTTP-Ziel.
const KIND_INTERVALS = {
  http: { min: 1 * MINUTE, max: 1 * HOUR, default: 5 * MINUTE },
  tcp: { min: 1 * MINUTE, max: 1 * HOUR, default: 5 * MINUTE },
  ping: { min: 1 * MINUTE, max: 1 * HOUR, default: 5 * MINUTE },
  dns: { min: 1 * MINUTE, max: 1 * HOUR, default: 5 * MINUTE },
  tls: { min: 1 * MINUTE, max: 1 * HOUR, default: 5 * MINUTE },
  blacklist: { min: 15 * MINUTE, max: 24 * HOUR, default: 6 * HOUR },
  domain: { min: 1 * HOUR, max: 24 * HOUR, default: 24 * HOUR },
  emailsec: { min: 15 * MINUTE, max: 24 * HOUR, default: 6 * HOUR },
  dnsdrift: { min: 5 * MINUTE, max: 24 * HOUR, default: 1 * HOUR },
  smtp: { min: 1 * MINUTE, max: 1 * HOUR, default: 5 * MINUTE },
  // Heartbeats prüfen keine Gegenstelle, sondern nur die Frische des letzten Signals — das
  // Intervall ist hier nur der Takt, in dem der Scheduler nachsieht.
  heartbeat: { min: 1 * MINUTE, max: 1 * HOUR, default: 5 * MINUTE },
};

function intervalBoundsFor(kind) {
  return KIND_INTERVALS[kind] || KIND_INTERVALS.http;
}

// „90 Minuten" liest sich schlechter als „1,5 Stunden" — der Fehlertext nennt die Grenze in der
// Einheit, in der ein Mensch sie im Kopf hat.
function formatSeconds(seconds) {
  if (seconds < HOUR) {
    const minutes = Math.round(seconds / MINUTE);
    return minutes === 1 ? "1 Minute" : `${minutes} Minuten`;
  }
  const hours = seconds / HOUR;
  const rounded = Math.round(hours * 10) / 10;
  const text = String(rounded).replace(".", ",");
  return rounded === 1 ? "1 Stunde" : `${text} Stunden`;
}

function intervalErrorFor(kind) {
  const { min, max } = intervalBoundsFor(kind);
  return `Intervall muss zwischen ${formatSeconds(min)} und ${formatSeconds(max)} liegen`;
}

module.exports = { MONITOR_KINDS, KIND_INTERVALS, intervalBoundsFor, formatSeconds, intervalErrorFor };
