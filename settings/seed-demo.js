#!/usr/bin/env node
// Demo-Daten für settings: nur fiktive Unternehmensdaten. Legt KEINE Geheimnisse an (kein
// Konnektor, keine Passwörter) und ändert nichts, was schon gepflegt ist.
//
//   node seed-demo.js            Firmendaten anlegen, falls noch keine vorhanden sind
//   node seed-demo.js --m365     zusätzlich Microsoft-365-Demo: Demo-Modus an und Demo-Tenants für
//                                bis zu drei Kunden ohne Tenant (braucht den Kundenstamm)
//   node seed-demo.js --dry-run  nur anzeigen, was passieren würde
//   node seed-demo.js --help
//
// Idempotent: ein zweiter Lauf erkennt die vorhandenen Firmendaten bzw. Tenants und tut nichts.
"use strict";

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(
    [
      "settings/seed-demo.js — fiktive Unternehmensdaten für Vorführungen",
      "",
      "  --m365      zusätzlich Microsoft-365-Demo (Demo-Modus, Demo-Tenants für bis zu drei Kunden)",
      "  --dry-run   nichts schreiben, nur berichten",
      "  --help      diese Hilfe",
      "",
      "Schreibt in SETTINGS_DATA_DIR (Vorgabe /data). Keine Geheimnisse, kein Mail-Konnektor.",
    ].join("\n")
  );
  process.exit(0);
}
const dryRun = args.includes("--dry-run");
const withM365 = args.includes("--m365");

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

function seedCompany(db) {
  const existing = kvGet(db, "company", null);
  if (existing && existing.name) {
    console.log(`Firmendaten vorhanden („${existing.name}“) — nichts zu tun.`);
    return 0;
  }
  const v = validateCompany(DEMO);
  if (v.errors) {
    console.error("Demo-Daten ungültig:", v.errors);
    return 1;
  }
  if (dryRun) {
    console.log(`[dry-run] würde Firmendaten „${v.value.name}“ anlegen.`);
    return 0;
  }
  saveCompany(db, v.value, "seed-demo");
  console.log(`Firmendaten „${v.value.name}“ angelegt.`);
  return 0;
}

// Microsoft-365-Demo: nur Kunden ohne Tenant, höchstens drei, nie ein echter Tenant überschrieben.
async function seedM365(db) {
  const store = require("./lib/m365/store");
  const { createCustomersClient } = require("./lib/customers");
  store.ensureSchema(db);
  const have = store.listTenants(db);
  if (have.length >= 3) {
    console.log(`Microsoft 365: ${have.length} Tenants vorhanden — nichts zu tun.`);
    return 0;
  }
  const r = await createCustomersClient().list();
  if (r.status !== 200) {
    console.error(`Microsoft 365: Kundenstamm nicht erreichbar (${(r.data && r.data.error) || r.status}) — übersprungen.`);
    return 1;
  }
  // Nie Demo neben echten Tenants (Sicherheitsreview 2026-09-26).
  if (have.some((t) => t.tenantId && !t.demo)) {
    console.log("Microsoft 365: echte Tenants verbunden — Demo-Modus bleibt aus.");
    return 0;
  }
  const taken = new Set(have.map((t) => t.customerCentralId));
  const free = (r.data.customers || []).filter((c) => c && c.id && !c.deletedAt && !c.mergedInto && !taken.has(c.id)).slice(0, 3 - have.length);
  if (dryRun) {
    console.log(`[dry-run] würde den Demo-Modus einschalten und Demo-Tenants anlegen für: ${free.map((c) => c.name).join(", ") || "(keinen Kunden)"}.`);
    return 0;
  }
  store.setDemoSwitch(db, true, "seed-demo");
  for (const c of free) store.linkDemoTenant(db, { centralId: c.id, customerName: c.name, actor: "seed-demo" });
  console.log(`Microsoft 365: Demo-Modus an, ${free.length} Demo-Tenant(s) angelegt${free.length ? `: ${free.map((c) => c.name).join(", ")}` : ""}.`);
  return 0;
}

(async () => {
  const db = getDb();
  let code = seedCompany(db);
  if (withM365) code = (await seedM365(db)) || code;
  process.exit(code);
})().catch((err) => {
  console.error("seed-demo:", err.message);
  process.exit(1);
});
