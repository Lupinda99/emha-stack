// Rechte in pass aus den Rollen der Einstellungen (Rechte-Katalog 2026-09-26, Tiefe-Audit A7).
// Katalog und Abfrage: lib/stack-perms.js (Kopie aus settings/client/). Admins dürfen immer alles.
//
// EINE Tabelle Methode + Pfad → Recht vor allen Routen (wie tickets/customers). Dazu in server.js:
// Einmal-Links anderer sehen nur mit „pass.alle-sehen“, widerrufen nur mit
// „pass.fremde-verwalten“ (vorher beides fest Gruppe admins). Generator, Prüfer und HIBP-Abgleich
// bleiben ohne Recht — sie speichern nichts. Die öffentliche Seite /s/… liegt nicht unter /api.
"use strict";

const PERMS = require("@emha/stack-core/stack-perms");

const RULES = [
  [/^POST$/, /^\/api\/secrets$/, "pass.anlegen"],
  [/^DELETE$/, /^\/api\/secrets\/[^/]+$/, "pass.loeschen"],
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
