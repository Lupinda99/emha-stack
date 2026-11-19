// Rechte in status aus den Rollen der Einstellungen (Rechte-Katalog 2026-09-26, Tiefe-Audit A6 Paket 3).
// Katalog und Abfrage: lib/stack-perms.js (Kopie aus settings/client/). Admins dürfen immer alles.
//
// EINE Tabelle Methode + Pfad → Recht vor allen Routen (wie tickets/customers). Vorher war jede
// ändernde Route `requireAdmin`; jetzt lässt `requireAdmin` (server.js) auch durch, wem die
// Tabelle das passende Recht schon bestätigt hat (req.permGranted). Routen OHNE Tabellenregel
// bleiben damit reine Admin-Routen — auch neue, bis sie hier eingetragen sind.
// Kunden legt status im zentralen Kundenstamm an — dafür gelten zusätzlich dieselben Rechte wie im
// Kundenstamm selbst.
"use strict";

const PERMS = require("@emha/stack-core/stack-perms");

const ID = "[^/]+";
const RULES = [
  [/^POST$/, new RegExp(`^/api/monitors/${ID}/(ack|unack|assign|escalate|link-ticket)$`), "status.quittieren"],
  [/^POST$/, /^\/api\/monitors(\/preview-test)?$/, "status.monitore"],
  [/^(PUT|DELETE)$/, new RegExp(`^/api/monitors/${ID}$`), "status.monitore"],
  [/^POST$/, new RegExp(`^/api/monitors/${ID}/(test|rebaseline)$`), "status.monitore"],
  [/^GET$/, new RegExp(`^/api/monitors/${ID}/heartbeat-url$`), "status.monitore"],
  [/^POST$/, /^\/api\/customers$/, ["status.monitore", "customers.anlegen"]],
  [/^PUT$/, new RegExp(`^/api/customers/${ID}$`), ["status.monitore", "customers.bearbeiten"]],
  [/^DELETE$/, new RegExp(`^/api/customers/${ID}$`), ["status.monitore", "customers.deaktivieren"]],
  [/^(POST|DELETE)$/, /^\/api\/maintenance(\/[^/]+(\/localize)?)?$/, "status.wartung"],
  [/^POST$/, /^\/api\/incidents\/manual(\/[^/]+\/updates)?$/, "status.wartung"],
  [/^(GET|POST|PUT|DELETE)$/, /^\/api\/alert-(channels|rules)(\/[^/]+(\/test)?)?$/, "status.alarmregeln"],
  [/^GET$/, /^\/api\/alert-log$/, "status.alarmregeln"],
  [/^(GET|POST|PUT|DELETE)$/, /^\/api\/public-pages(\/[^/]+)?$/, "status.statusseiten"],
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
