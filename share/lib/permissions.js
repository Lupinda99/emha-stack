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
const { headerUtf8 } = require("@emha/stack-core/http");

const ID = "[^/]+";
const RULES = [
  [/^POST$/, /^\/api\/shares$/, "share.anlegen"],
  [/^DELETE$/, new RegExp(`^/api/shares/${ID}(/purge|/files/${ID})?$`), "share.loeschen"],
  // Eigene Freigaben ändern: Einstellungen, Wiederherstellen, Logo, Dateien nachladen, „gesehen“.
  [/^(POST|PUT|PATCH|DELETE)$/, new RegExp(`^/api/shares/${ID}(/.*)?$`), "share.anlegen"],
  [/^GET$/, new RegExp(`^/api/shares/${ID}/uploads/${ID}$`), "share.anlegen"],
];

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
  return !!entry && (seeAll || isShareOwner(entry, requester));
}

// Besitz einer Freigabe (Audit C19, 2026-12-02). `requester` ist { id, uid } (id = E-Mail oder
// Benutzername wie bisher, uid = X-Authentik-Uid) oder — Altaufrufer — nur die id als String.
// Freigaben mit gespeicherter Ersteller-uid gehören ausschließlich dieser uid: eine geänderte oder
// doppelt vergebene E-Mail-Adresse macht niemanden mehr zum Besitzer fremder Freigaben. Ältere
// Freigaben ohne uid bleiben über die E-Mail erreichbar, damit nichts verwaist.
function isShareOwner(entry, requester) {
  if (!entry) return false;
  const req = typeof requester === "string" ? { id: requester, uid: "" } : requester || {};
  if (entry.createdByUid) return !!req.uid && entry.createdByUid === req.uid;
  return !!req.id && entry.createdBy === req.id;
}

module.exports = { RULES, guard, PERMS, mayManageForeign, canViewShare, isShareOwner };
