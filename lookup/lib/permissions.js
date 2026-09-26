// Rechte in lookup aus den Rollen der Einstellungen (Rechte-Katalog 2026-09-26, Tiefe-Audit A6).
// Katalog und Abfrage: lib/stack-perms.js (Kopie aus settings/client/). Admins dürfen immer alles.
//
// EINE Tabelle Methode + Pfad → Recht vor allen Routen (wie tickets/customers). Die Prüfwerkzeuge
// (DNS, SSL, Port …, auch als POST) bleiben für jeden mit App-Zugang offen — sie ändern nichts.
// Geregelt ist, was einen Bestand ändert: die Watchlist und die Übernahme nach status (vorher
// fest nur Gruppe admins).
"use strict";

const PERMS = require("./stack-perms");

const ID = "[^/]+";
const RULES = [
  [/^POST$/, new RegExp(`^/api/watchlist/${ID}/to-status$`), "lookup.nach-status"],
  [/^POST$/, /^\/api\/watchlist$/, "lookup.watchlist"],
  [/^DELETE$/, new RegExp(`^/api/watchlist/${ID}$`), "lookup.watchlist"],
  [/^POST$/, new RegExp(`^/api/watchlist/${ID}/(recheck|digest)$`), "lookup.watchlist"],
];

function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}

const guard = PERMS.createGuard({
  isAdmin: (req) => headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean).includes("admins"),
  username: (req) => headerUtf8(req, "X-Authentik-Username"),
});

module.exports = { RULES, guard, PERMS };
