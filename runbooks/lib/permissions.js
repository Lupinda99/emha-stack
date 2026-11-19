// Rechte in runbooks aus den Rollen der Einstellungen (Rechte-Katalog 2026-09-26, Tiefe-Audit A5 R5).
// Katalog und Abfrage: lib/stack-perms.js (Kopie aus settings/client/). Admins dürfen immer alles.
//
// EINE Tabelle Methode + Pfad → Recht vor allen Routen (wie tickets/customers). Dazu in den Routen:
// einen abgeschlossenen Durchlauf ändern braucht zusätzlich „runbooks.nachweis-zuruecksetzen“
// (NACHWEIS), Durchläufe löschen bleibt Admins vorbehalten. Kunden legt runbooks im zentralen
// Kundenstamm an — dafür gelten dieselben Rechte wie im Kundenstamm selbst.
"use strict";

const PERMS = require("@emha/stack-core/stack-perms");

const ID = "[^/]+";
const NACHWEIS = "runbooks.nachweis-zuruecksetzen";
const RULES = [
  [/^POST$/, /^\/api\/customers$/, "customers.anlegen"],
  [/^PUT$/, new RegExp(`^/api/customers/${ID}$`), "customers.bearbeiten"],
  [/^DELETE$/, new RegExp(`^/api/customers/${ID}$`), "customers.deaktivieren"],
  [/^POST$/, new RegExp(`^/api/templates/${ID}/schedules$`), "runbooks.automatik"],
  [/^(PATCH|DELETE)$/, new RegExp(`^/api/schedules/${ID}$`), "runbooks.automatik"],
  [/^(POST|PATCH|DELETE)$/, /^\/api\/rules(\/[^/]+)?$/, "runbooks.automatik"],
  [/^(POST|PATCH|DELETE)$/, /^\/api\/customer-rules(\/[^/]+)?$/, "runbooks.automatik"],
  [/^POST$/, /^\/api\/templates(\/[^/]+\/duplicate)?$/, "runbooks.vorlagen"],
  [/^PUT$/, new RegExp(`^/api/templates/${ID}$`), "runbooks.vorlagen"],
  [/^PATCH$/, new RegExp(`^/api/templates/${ID}/archive$`), "runbooks.vorlagen"],
  [/^POST$/, /^\/api\/runs$/, "runbooks.ausfuehren"],
  [/^PATCH$/, new RegExp(`^/api/runs/${ID}(/steps/${ID})?$`), "runbooks.ausfuehren"],
  // Tiefe-Runde runbooks-tiefe: Massenaktionen (R6) und Nachweis-Dateien je Schrittfeld (R4).
  [/^POST$/, /^\/api\/runs\/bulk$/, "runbooks.ausfuehren"],
  [/^POST$/, new RegExp(`^/api/runs/${ID}/steps/${ID}/files$`), "runbooks.ausfuehren"],
  [/^DELETE$/, new RegExp(`^/api/runs/${ID}/files/${ID}$`), "runbooks.ausfuehren"],
  // Wartungsnachweis im Kundenportal zeigen (Tiefe-Runde portal-inhalte) — eigenes Recht wie in
  // know/emergency (Re-Audit R3 R-R1): Ausführen allein veröffentlicht nichts beim Kunden.
  [/^PATCH$/, new RegExp(`^/api/runs/${ID}/portal$`), "runbooks.portal"],
  [/^GET$/, /^\/api\/audit-log$/, "runbooks.protokoll"],
];

function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}

const guard = PERMS.createGuard({
  isAdmin: (req) => headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean).includes("admins"),
  username: (req) => headerUtf8(req, "X-Authentik-Username"),
});

// Nach der Tabelle ist req.permAnswer geladen: synchron prüfen, ob ein ABGESCHLOSSENER Durchlauf
// geändert werden darf. false = Antwort (403/503) ist schon geschickt.
function mayChangeCompleted(req, res, run) {
  if (!run || run.status !== "erledigt") return true;
  const answer = req.permAnswer;
  if (answer && answer.permissions.has(NACHWEIS)) return true;
  guard.deny(res, answer, NACHWEIS);
  return false;
}

module.exports = { RULES, guard, PERMS, mayChangeCompleted, NACHWEIS };
