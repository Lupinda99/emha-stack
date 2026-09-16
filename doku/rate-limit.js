// Einfacher Zähler je Schlüssel und Minute (Masterplan Kap. 31, 162).
//
// Kein Redis: bei einem einzelnen doku-Prozess wäre das eine zusätzliche Abhängigkeit für
// dieselbe Wirkung. Zieht der Dienst je auf mehrere Instanzen um, muss das hier mitwandern —
// dann steht es wenigstens an einer Stelle statt in jeder Route einzeln.
//
// Herkunft: stand bis D5 in agent-api.js (für Credentials). Jetzt geteilt mit den teuren und
// den massenwirksamen Nutzer-Endpunkten, jeweils mit eigenem Schlüsselpräfix und eigener Grenze.
const buckets = new Map();

function limited(key, perMinute, now = Date.now()) {
  const minute = Math.floor(now / 60000);
  const entry = buckets.get(key);
  if (!entry || entry.minute !== minute) {
    buckets.set(key, { minute, count: 1 });
    // Aufräumen, damit die Map nicht mit Einträgen alter Minuten wächst.
    if (buckets.size > 5000) {
      for (const [k, v] of buckets) if (v.minute !== minute) buckets.delete(k);
    }
    return perMinute < 1;
  }
  entry.count += 1;
  return entry.count > perMinute;
}

// Express-Middleware: Schlüssel aus dem angemeldeten Nutzer, Grenze je Route.
function perUser(perMinute, name, currentUser) {
  return (req, res, next) => {
    if (limited(`${name}:${currentUser(req)}`, perMinute)) {
      return res.status(429).json({ error: "Zu viele Anfragen — bitte einen Moment warten." });
    }
    next();
  };
}

function _reset() {
  buckets.clear();
}

module.exports = { limited, perUser, _reset };
