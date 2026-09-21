// Einfacher Zähler je Schlüssel und Minute, gleiche Bauart wie doku/rate-limit.js.
//
// Warum überhaupt: /api/assistant reicht Frage und Verlauf an ein kostenpflichtiges Modell weiter.
// Die Längenbegrenzungen dort deckeln eine EINZELNE Anfrage, nicht die Anzahl — ein angemeldeter
// Nutzer oder ein fehlerhaftes Skript konnte das Budget also in beliebigem Tempo verbrauchen.
//
// Kein Redis: ein einzelner know-Prozess, da wäre eine weitere Abhängigkeit für dieselbe Wirkung.
// Zieht der Dienst je auf mehrere Instanzen um, muss das hier mitwandern — dann steht es an einer
// Stelle statt in jeder Route einzeln.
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

// Client-IP für die öffentlichen /share/*-Pfade (kein angemeldeter Nutzer, also kein Schlüssel aus
// dem Header). Absichtlich der LETZTE Eintrag von X-Forwarded-For: den hängt Caddy als
// unmittelbarer Vorschalter an, alles davor kann der Client selbst mitschicken. Express'
// `trust proxy` wäre hier die falsche Abkürzung — es nimmt den ERSTEN Eintrag und ließe sich per
// gefälschtem Header aus dem Kontingent herausdrehen.
function clientIp(req) {
  const xff = req.header && req.header("X-Forwarded-For");
  if (xff) {
    const parts = String(xff).split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return (req.socket && req.socket.remoteAddress) || "unknown";
}

// Express-Middleware: Schlüssel aus der Client-IP, Grenze je Route. Antwortet als Text, weil die
// so geschützten Pfade HTML/Dateien liefern, kein JSON.
function perIp(perMinute, name) {
  return (req, res, next) => {
    if (limited(`${name}:${clientIp(req)}`, perMinute)) {
      return res.status(429).type("text/plain").send("Zu viele Anfragen — bitte einen Moment warten.");
    }
    next();
  };
}

function _reset() {
  buckets.clear();
}

module.exports = { limited, perUser, perIp, clientIp, _reset };
