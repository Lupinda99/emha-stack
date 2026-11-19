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

module.exports = { headerUtf8, appLock };
