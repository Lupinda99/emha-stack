// Kleine HTTP-Bausteine, die jede App gleich braucht (Architektur-Review M1, 2026-11-19).
// Vorher stand headerUtf8() in 27 Dateien und die App-Sperre in 15 server.js je neu geschrieben.
"use strict";
const serviceAuth = require("./service-auth");

// Authentik-/Caddy-Kopfzeilen kommen als Latin-1 an, enthalten aber UTF-8-Bytes (Bauregel 11):
// ohne Umkodierung wird aus „Häberle" „HÃ¤berle".
function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}

// App-Sperre Caddy → App (Bauregel 13): erste Middleware jeder App. Nur wer das eigene
// INTERNAL_SECRET im Kopf X-Internal-Auth mitschickt (das kennt nur Caddy), kommt weiter; sonst
// 403 „Forbidden". `secret` darf eine Zeichenkette, eine Liste oder eine Funktion sein (wie
// serviceAuth.hasLegacySecret). Ein leeres Geheimnis lässt nichts durch.
function appLock(secret) {
  return function appLockMiddleware(req, res, next) {
    if (!serviceAuth.hasLegacySecret(req, secret)) {
      return res.status(403).type("text/plain").send("Forbidden");
    }
    next();
  };
}

// Pfad-Wächter (Audit-Nachprüfung 2026-12-02): zweite Middleware-Zeile jeder App, direkt nach
// express(). Express ordnet Routen ohne Rücksicht auf Groß-/Kleinschreibung zu und dekodiert
// :parameter — die Rechte-Tabellen, Rollenlader und Sperren der Apps vergleichen dagegen den rohen
// Pfad. Zwei Schreibweisen erreichten deshalb denselben Handler an den Prüfungen vorbei:
//   /API/…            → in doku blieb der Rollenlader aus, es galt die offenere Gruppenlogik;
//   /api/racks/%31    → ID-Muster (\d+) der Papierkorb- und Rechte-Prüfungen griffen nicht.
// Beides lehnt der Wächter ab, bevor irgendeine App-Logik läuft: ein /api-Präfix in anderer
// Schreibweise mit 404, prozentkodierte Buchstaben und Ziffern im Pfad mit 400. Kein ehrlicher
// Client schreibt so — encodeURIComponent und Uri.EscapeDataString kodieren A–Z, a–z, 0–9 nie.
// Die Abfragezeichenkette (?…) ist nicht betroffen.
const ENCODED_ALNUM = /%(?:3[0-9]|4[1-9a-f]|5[0-9a]|6[1-9a-f]|7[0-9a])/i;
function apiPathGuard() {
  return function apiPathGuardMiddleware(req, res, next) {
    const p = String(req.path || "");
    const first = p.split("/")[1] || "";
    if (first !== "api" && first.toLowerCase() === "api") {
      return res.status(404).json({ error: "Nicht gefunden." });
    }
    if (ENCODED_ALNUM.test(p)) {
      return res.status(400).json({ error: "Ungültiger Pfad." });
    }
    next();
  };
}

// Gegenstück für den Selbstaufruf einer App über ihre eigene Sperre (Loopback der öffentlichen API
// in tickets/doku): setzt den Kopf, den sonst Caddy stempelt. serviceHeaders entfernt ihn bewusst,
// deshalb NACH serviceHeaders anwenden.
function appLockHeaders(secret) {
  return { "X-Internal-Auth": String(secret || "") };
}

module.exports = { headerUtf8, appLock, appLockHeaders, apiPathGuard };
