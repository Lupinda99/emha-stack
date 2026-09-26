// Einfacher Zähler je Schlüssel und Zeitfenster (Masterplan Kap. 31, 162).
//
// Kein Redis: bei einem einzelnen doku-Prozess wäre das eine zusätzliche Abhängigkeit für
// dieselbe Wirkung. Zieht der Dienst je auf mehrere Instanzen um, muss das hier mitwandern —
// dann steht es wenigstens an einer Stelle statt in jeder Route einzeln.
//
// Herkunft: stand bis D5 in agent-api.js (für Credentials). Jetzt geteilt mit den teuren und
// den massenwirksamen Nutzer-Endpunkten, jeweils mit eigenem Schlüsselpräfix und eigener Grenze.
//
// Seit der Tiefe-Runde P0-1 (2026-09-26) auch mit Stunden- und Tagesfenstern: Inventar und
// Messwerte eines Agenten sind je Stunde begrenzt, nicht nur je Minute.
const buckets = new Map();
// Bei 3.000 Agenten mit je bis zu vier Eimern liegen dauerhaft über 5.000 Einträge in der Map.
// Das Aufräumen läuft deshalb höchstens alle zehn Sekunden — sonst ginge bei jedem neuen Fenster
// eines einzelnen Agenten die ganze Map durch.
const SWEEP_AT = 5000;
const SWEEP_EVERY_MS = 10000;
let lastSweep = 0;

// true = über der Grenze. Festes Fenster (floor(now / windowMs)), kein gleitendes: einfacher,
// und an der Fenstergrenze höchstens die doppelte Menge — für einen Schutz vor Überflutung genug.
function limitedWindow(key, max, windowMs, now = Date.now()) {
  const window = Math.floor(now / windowMs);
  const entry = buckets.get(key);
  if (!entry || entry.window !== window || entry.windowMs !== windowMs) {
    buckets.set(key, { window, windowMs, count: 1 });
    if (buckets.size > SWEEP_AT && now - lastSweep > SWEEP_EVERY_MS) {
      lastSweep = now;
      for (const [k, v] of buckets) if (Math.floor(now / v.windowMs) !== v.window) buckets.delete(k);
    }
    return max < 1;
  }
  entry.count += 1;
  return entry.count > max;
}

function limited(key, perMinute, now = Date.now()) {
  return limitedWindow(key, perMinute, 60000, now);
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
  lastSweep = 0;
}

module.exports = { limited, limitedWindow, perUser, _reset, _size: () => buckets.size };
