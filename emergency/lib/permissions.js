// Rechte in emergency aus den Rollen der Einstellungen (Rechte-Katalog 2026-09-26, Tiefe-Audit A5 E7).
// Katalog und Abfrage: lib/stack-perms.js (Kopie aus settings/client/). Admins dürfen immer alles.
//
// EINE Tabelle Methode + Pfad → Recht vor allen Routen (wie tickets/customers). Freigeben ist ein
// eigenes Recht, damit Bearbeiten und Freigeben getrennt vergeben werden können (Vier-Augen).
// Kunden legt emergency im zentralen Kundenstamm an bzw. benennt sie dort um — dafür gelten
// zusätzlich dieselben Rechte wie im Kundenstamm. Kunden löschen bleibt Admins vorbehalten
// (requireAdmin in der Route).
"use strict";

const PERMS = require("@emha/stack-core/stack-perms");

const ID = "[^/]+";
const RULES = [
  [/^POST$/, /^\/api\/customers$/, ["emergency.bearbeiten", "customers.anlegen"]],
  [/^PUT$/, new RegExp(`^/api/customers/${ID}$`), ["emergency.bearbeiten", "customers.bearbeiten"]],
  [/^DELETE$/, new RegExp(`^/api/customers/${ID}$`), []],
  [/^POST$/, new RegExp(`^/api/customers/${ID}/releases$`), "emergency.freigeben"],
  // Schalter „Im Kundenportal zeigen“ (Tiefe-Runde portal-inhalte): gibt die freigegebene Fassung
  // an den Kunden weiter -- dasselbe Recht wie das Freigeben selbst.
  [/^PUT$/, new RegExp(`^/api/customers/${ID}/portal$`), "emergency.freigeben"],
  // Druckansichten (Notfallkarte, Handbuch) und PDF, auch einer freigegebenen Fassung.
  [/^GET$/, new RegExp(`^/api/customers/${ID}/(handbook|handbook\\.pdf|releases/${ID}/handbook\\.pdf)$`), "emergency.exportieren"],
  // Alles andere, was ändert: Kontakte, Systeme, Szenarien, Reihenfolgen, Kopfdaten, doku-Übernahme
  // — auch künftige Routen.
  [/^(POST|PUT|PATCH|DELETE)$/, /^\/api\/.+$/, "emergency.bearbeiten"],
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
