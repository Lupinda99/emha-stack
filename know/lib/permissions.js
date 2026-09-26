// Rechte in know aus den Rollen der Einstellungen (Rechte-Katalog 2026-09-26, Tiefe-Audit A5 K3).
// Katalog und Abfrage: lib/stack-perms.js (Kopie aus settings/client/). Admins dürfen immer alles.
//
// EINE Tabelle Methode + Pfad → Recht vor allen Routen (wie tickets/customers). Zusätzlich zu den
// Rechten bleiben die Regeln in den Routen bestehen: fremde Einträge löschen und Freigabelinks für
// fremde Einträge nur Admins, geteilte Portal-Bereiche nur mit „know.portal-global“.
// Offen ohne Recht: /api/me, das Handbuch, das Assistenten-Profil, die Logos.
"use strict";

const PERMS = require("./stack-perms");

const ID = "[^/]+";
const RULES = [
  // Lesen: ohne „know.lesen“ zeigt know nur das Handbuch.
  [/^GET$/, /^\/api\/(me|handbuch(\/.*)?|assistant\/profile|branding\/.*)$/, []],
  [/^GET$/, /^\/api\/export\.csv$/, ["know.lesen", "know.exportieren"]],
  [/^GET$/, /^\/api\/.+$/, "know.lesen"],
  [/^POST$/, /^\/api\/(assistant|entries\/[^/]+\/feedback)$/, "know.lesen"],
  // Wissensportal: eigene Bereiche pflegt jeder, der lesen darf (geteilte zusätzlich know.portal-global).
  [/^(POST|PATCH|DELETE)$/, /^\/api\/portal\/.+$/, "know.lesen"],
  // Freigabelink widerrufen nimmt nur Zugriff weg — dafür genügt Lesen.
  [/^DELETE$/, new RegExp(`^/api/entries/${ID}/share/${ID}$`), "know.lesen"],
  [/^POST$/, new RegExp(`^/api/entries/${ID}/share$`), "know.freigeben"],
  // Kundenportal (Tiefe-Runde portal-inhalte): Eintrag/Anhang/Handbuch-Kundenkapitel im Portal zeigen.
  [/^PATCH$/, new RegExp(`^/api/(entries|attachments)/${ID}/portal$`), ["know.schreiben", "know.freigeben"]],
  [/^PUT$/, new RegExp(`^/api/handbuch/kapitel/${ID}/portal$`), "know.freigeben"],
  [/^DELETE$/, new RegExp(`^/api/entries/${ID}$`), "know.loeschen"],
  [/^DELETE$/, new RegExp(`^/api/attachments/${ID}$`), "know.anhaenge-loeschen"],
  // Alles andere, was ändert (Einträge, Anhänge hochladen, Import, Verknüpfungen, Prüfen,
  // Anheften, Versionen, Prüfintervalle, KI-Strukturierung) — auch künftige Routen.
  [/^(POST|PUT|PATCH|DELETE)$/, /^\/api\/.+$/, "know.schreiben"],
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
