#!/usr/bin/env node
// Demo-Daten für settings: nur fiktive Unternehmensdaten. Legt KEINE Geheimnisse an (kein
// Konnektor, keine Passwörter) und ändert nichts, was schon gepflegt ist.
//
//   node seed-demo.js            Firmendaten anlegen, falls noch keine vorhanden sind
//   node seed-demo.js --dry-run  nur anzeigen, was passieren würde
//   node seed-demo.js --help
//
// Idempotent: ein zweiter Lauf erkennt die vorhandenen Firmendaten und tut nichts.
"use strict";

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(
    [
      "settings/seed-demo.js — fiktive Unternehmensdaten für Vorführungen",
      "",
      "  --dry-run   nichts schreiben, nur berichten",
      "  --help      diese Hilfe",
      "",
      "Schreibt in SETTINGS_DATA_DIR (Vorgabe /data). Keine Geheimnisse, kein Mail-Konnektor.",
    ].join("\n")
  );
  process.exit(0);
}
const dryRun = args.includes("--dry-run");

const { getDb, kvGet } = require("./lib/db");
const { validateCompany, defaultHours } = require("./lib/validate");
const { saveCompany } = require("./lib/company");

const DEMO = {
  name: "Musterhaus IT GmbH",
  street: "Beispielweg 12",
  zip: "89073",
  city: "Ulm",
  country: "Deutschland",
  phone: "+49 731 000000",
  email: "service@musterhaus-it.example",
  website: "https://www.musterhaus-it.example",
  vatId: "DE000000000",
  hours: { ...defaultHours(), fri: { closed: false, from: "08:00", to: "15:00" } },
  senderName: "Musterhaus IT Service",
  signature: "Musterhaus IT GmbH\nBeispielweg 12, 89073 Ulm\nTelefon +49 731 000000",
};

const db = getDb();
const existing = kvGet(db, "company", null);
if (existing && existing.name) {
  console.log(`Firmendaten vorhanden („${existing.name}“) — nichts zu tun.`);
  process.exit(0);
}
const v = validateCompany(DEMO);
if (v.errors) {
  console.error("Demo-Daten ungültig:", v.errors);
  process.exit(1);
}
if (dryRun) {
  console.log(`[dry-run] würde Firmendaten „${v.value.name}“ anlegen.`);
  process.exit(0);
}
saveCompany(db, v.value, "seed-demo");
console.log(`Firmendaten „${v.value.name}“ angelegt.`);
