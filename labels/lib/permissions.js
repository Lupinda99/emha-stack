// Rechte in labels aus den Rollen der Einstellungen (Rechte-Katalog, Re-Audit R4 Paket labels-1,
// Nutzerbefund: labels kannte bisher nur App-Zugang/Admin, keine feineren Rechte).
// Katalog und Abfrage: lib/stack-perms.js (Kopie aus settings/client/). Admins dürfen immer alles.
//
// EINE Tabelle Methode + Pfad → Recht (wie go/share), eingehängt in server.js NACH der internen
// Geheimnis-Prüfung und dem JSON-Parser. Lesende Routen (Kunden, doku-Geräte, Formate, gespeicherte
// Vorlagen ansehen, Kalibrierseite) bleiben offen wie zuvor — nur wer erzeugt/druckt, Vorlagen
// ändert oder das Druckprotokoll einsieht, braucht jetzt eines der beiden Rechte.
"use strict";

const PERMS = require("@emha/stack-core/stack-perms");

const RULES = [
  // Drucken/Erzeugen: PDF-/ZPL-Ausgabe, Patch-Panel-Beschriftung, CSV-Import als Vorstufe dazu.
  [/^POST$/, /^\/api\/labels\/(pdf|export|patch-pdf|parse-csv)$/, "labels.drucken"],
  // Vorlagen: anlegen, löschen, duplizieren, importieren.
  [/^POST$/, /^\/api\/labels\/templates$/, "labels.vorlagen"],
  [/^DELETE$/, /^\/api\/labels\/templates\/[^/]+$/, "labels.vorlagen"],
  [/^POST$/, /^\/api\/labels\/templates\/[^/]+\/duplicate$/, "labels.vorlagen"],
  [/^POST$/, /^\/api\/labels\/templates\/import$/, "labels.vorlagen"],
  // Review-Nachbesserung (Druckprotokoll): zeigt Kunde/Techniker/Zeit vergangener Druckaufträge —
  // kein neues Recht dafür (kein Bedarf für einen dritten Eintrag im Katalog), sondern dasselbe
  // wie die Vorlagenpflege: beides ist "Verwaltung/Einblick", nicht das eigentliche Drucken.
  [/^GET$/, /^\/api\/labels\/print-log$/, "labels.vorlagen"],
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
