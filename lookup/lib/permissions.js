// Rechte in lookup aus den Rollen der Einstellungen (Rechte-Katalog 2026-09-26, Tiefe-Audit A6).
// Katalog und Abfrage: lib/stack-perms.js (Kopie aus settings/client/). Admins dürfen immer alles.
//
// EINE Tabelle Methode + Pfad → Recht vor allen Routen (wie tickets/customers). Die Prüfwerkzeuge
// (DNS, SSL, Port …, auch als POST) bleiben für jeden mit App-Zugang offen — sie ändern nichts.
// Geregelt ist, was einen Bestand ändert: die Watchlist und die Übernahme nach status (vorher
// fest nur Gruppe admins).
"use strict";

const PERMS = require("@emha/stack-core/stack-perms");

const ID = "[^/]+";
const RULES = [
  [/^POST$/, new RegExp(`^/api/watchlist/${ID}/to-status$`), "lookup.nach-status"],
  // L-1 (Tiefe-Paket lookup-go-tiefe): Massenübernahme der Watchlist und Übernahme aus den
  // Ergebnisreitern (einzeln und als Stapel) legen ebenfalls Monitore in status an.
  [/^POST$/, /^\/api\/watchlist\/to-status$/, "lookup.nach-status"],
  [/^POST$/, /^\/api\/status-monitors(\/bulk)?$/, "lookup.nach-status"],
  // Alles andere, was die Watchlist ändert: aufnehmen, entfernen, neu prüfen, Bericht und künftige
  // Einstellungen je Eintrag.
  [/^(POST|PUT|PATCH|DELETE)$/, /^\/api\/watchlist(\/.*)?$/, "lookup.watchlist"],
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
