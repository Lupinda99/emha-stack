// Rechte in share aus den Rollen der Einstellungen (Rechte-Katalog 2026-09-26, Tiefe-Audit A7).
// Katalog und Abfrage: lib/stack-perms.js (Kopie aus settings/client/). Admins dürfen immer alles.
//
// EINE Tabelle Methode + Pfad → Recht vor allen Routen (wie tickets/customers). Dazu in server.js:
//   - Freigaben anderer ändern/löschen nur mit „share.fremde-verwalten“ (vorher nur admins) —
//     zusätzlich zum Recht der Aktion selbst (löschen braucht also auch „share.loeschen“).
//   - Ohne „share.alle-sehen“ zeigt die Liste nur eigene Freigaben (vorher Teamsicht für alle).
// Öffentliche Seiten (/d/…, /u/…) liegen nicht unter /api und sind nicht betroffen.
"use strict";

const PERMS = require("@emha/stack-core/stack-perms");

const ID = "[^/]+";
const RULES = [
  [/^POST$/, /^\/api\/shares$/, "share.anlegen"],
  [/^DELETE$/, new RegExp(`^/api/shares/${ID}(/purge|/files/${ID})?$`), "share.loeschen"],
  // Eigene Freigaben ändern: Einstellungen, Wiederherstellen, Logo, Dateien nachladen, „gesehen“.
  [/^(POST|PUT|PATCH|DELETE)$/, new RegExp(`^/api/shares/${ID}(/.*)?$`), "share.anlegen"],
  [/^GET$/, new RegExp(`^/api/shares/${ID}/uploads/${ID}$`), "share.anlegen"],
];

function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}

const guard = PERMS.createGuard({
  isAdmin: (req) => headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean).includes("admins"),
  username: (req) => headerUtf8(req, "X-Authentik-Username"),
});

// Nach der Tabelle (bzw. guard.load) synchron: darf diese Anfrage Freigaben anderer verwalten?
function mayManageForeign(req) {
  return !!(req.perms && req.perms.has("share.fremde-verwalten"));
}

// Wer eine Freigabe SEHEN (und ihre Dateien intern herunterladen) darf — genau die Regel der
// Liste: mit „share.alle-sehen“ alle, sonst nur eigene. „share.fremde-verwalten“ allein erweitert
// das bewusst nicht (Review Welle 2: der Download war breiter als die Liste).
function canViewShare(entry, requester, { seeAll }) {
  return !!entry && (seeAll || entry.createdBy === requester);
}

module.exports = { RULES, guard, PERMS, mayManageForeign, canViewShare };
