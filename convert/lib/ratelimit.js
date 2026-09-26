// Einfacher Zähler je Schlüssel und Minute, Kopie von know/lib/rateLimit.js (jede App ist ein
// eigenes Image, darum keine Importe über App-Grenzen).
//
// Warum überhaupt: Uploads bis 200 MB (×20 im Batch) und CPU-teure Konvertierungen (LibreOffice,
// OCR, sharp) — ein angemeldeter Nutzer oder ein fehlerhaftes Skript konnte den Container mit
// wenigen parallelen Anfragen lahmlegen. Die Grenze gilt je Route und Nutzer, nicht global.
//
// Kein Redis: ein einzelner convert-Prozess, da wäre eine weitere Abhängigkeit für dieselbe Wirkung.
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

// A7-Audit (Ressourcen absichern): perUser bremst nach Anzahl je Minute, aber zwei bis drei
// gleichzeitige Merges/Exporte reichen schon aus, um RAM/CPU des Containers spuerbar zu belasten
// — lange bevor eine Minutengrenze greift. inFlight bremst daher zusaetzlich nach GLEICHZEITIGEN
// Anfragen je Schluessel (nicht je Nutzer: mehrere Nutzer teilen sich dasselbe Budget, weil es um
// die Auslastung des einen Containers geht, nicht um Fairness zwischen Nutzern). Eigene Ergaenzung
// gegenueber know/lib/rateLimit.js, nicht zurueckgespiegelt.
const inFlightCounts = new Map();
function inFlight(max, name) {
  return (req, res, next) => {
    const current = inFlightCounts.get(name) || 0;
    if (current >= max) {
      return res.status(429).json({ error: "Der Dienst ist gerade ausgelastet — bitte in Kürze erneut versuchen." });
    }
    inFlightCounts.set(name, current + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      inFlightCounts.set(name, Math.max(0, (inFlightCounts.get(name) || 1) - 1));
    };
    res.once("finish", release);
    res.once("close", release);
    next();
  };
}

function _reset() {
  buckets.clear();
  inFlightCounts.clear();
}

module.exports = { limited, perUser, inFlight, _reset };
