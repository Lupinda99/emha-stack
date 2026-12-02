// Rechte des Kundenstamms („customers.anlegen“, „customers.bearbeiten“) aus doku heraus abfragen.
// doku legt Kunden zentral an bzw. benennt sie zentral um (central-customers.js, als SYNC-App) —
// der Kundenstamm prüft dabei nur die App, nicht den Menschen. Deshalb fragt doku das Recht des
// Nutzers selbst über den Rechte-Katalog ab (Kunden-Starter, Kundenanlage/-umbenennung; Audit C9).
//
// deps: hasCentralPermission(req, key) (Tests), getPermissions(req) (Admins dürfen alles),
//       stackPerms, headerUtf8, currentUser.
"use strict";

function createCentralPermission(deps) {
  return async function centralPermission(req, key) {
    if (typeof deps.hasCentralPermission === "function") return deps.hasCentralPermission(req, key);
    const perms = typeof deps.getPermissions === "function" ? deps.getPermissions(req) : null;
    if (perms && perms.isAdmin) return true;
    const stackPerms = deps.stackPerms || require("@emha/stack-core/stack-perms");
    const answer = req.rolePerms || await stackPerms.permissionsFor(deps.headerUtf8 ? deps.headerUtf8(req, "X-Authentik-Username") : deps.currentUser(req));
    return !!answer && answer.permissions instanceof Set && answer.permissions.has(key);
  };
}

module.exports = { createCentralPermission };
