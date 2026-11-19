// Rechte in go aus den Rollen der Einstellungen (Rechte-Katalog 2026-09-26, Tiefe-Audit A6).
// Katalog und Abfrage: lib/stack-perms.js (Kopie aus settings/client/). Admins dürfen immer alles.
//
// EINE Tabelle Methode + Pfad → Recht (wie tickets/customers), eingehängt in server.js NACH den
// öffentlichen Routen (Beacon, Konversionen, Klick-Nachträge unter /api/…) — die antworten vorher
// selbst und erreichen die Tabelle nie; zur Sicherheit stehen sie hier trotzdem als offen.
// Einstellungen (Aufbewahrung, Datenschutztext) vorher fest nur Gruppe admins, jetzt ein Recht.
"use strict";

const PERMS = require("@emha/stack-core/stack-perms");

const RULES = [
  [/^POST$/, /^\/api\/(conversions|beacon(\/[^/]+\/engagement)?|hits\/[^/]+\/(client|gps))$/, []],
  [/^PUT$/, /^\/api\/settings$/, "go.einstellungen"],
  [/^GET$/, /^\/api\/(stats\/.+|hits(\.csv)?|hits\/[^/]+|visitors\/[^/]+|live)$/, "go.statistiken"],
  // Berichte je Kampagne/Kunde (Tiefe-Paket lookup-go-tiefe, G-5).
  [/^GET$/, /^\/api\/reports(\.csv)?$/, "go.statistiken"],
  // Empfänger eines Mailings mit ihren Öffnungen/Klicks sind personenbezogene Auswertung (Review M3).
  [/^GET$/, /^\/api\/mailings\/[^/]+\/(recipients|recipient\/[^/]+)$/, "go.statistiken"],
  [/^GET$/, /^\/api\/mailings\/[^/]+\/export\.zip$/, "go.links"],
  // Alles andere, was ändert: Links, Pixel, Seiten, Bilder, Dateien, Mailings, Kampagnen — auch
  // künftige Routen.
  [/^(POST|PUT|PATCH|DELETE)$/, /^\/api\/.+$/, "go.links"],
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
