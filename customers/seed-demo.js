#!/usr/bin/env node
// Demo-Seed für customers: die drei fiktiven Demo-Kunden des Stacks mit Anschrift, Tags und
// Ansprechpartnern (Musterbau GmbH hat zwei). Idempotent über den NORMALISIERTEN Namen — genau
// den Schlüssel, über den auch die Apps ihre Kunden zuordnen. Ein zweiter Lauf legt nichts
// doppelt an. Läuft im Container per `node seed-demo.js`.
"use strict";

const { getDb, newId, nextVersion, logChange, findByNormalizedName } = require("./lib/db");
const { normalizeName } = require("./lib/normalize");
const { nextNumber } = require("./lib/numbers");

const HELP = `Demo-Seed für customers

Legt die drei fiktiven Demo-Kunden (Musterbau GmbH in Ulm, Zahnarztpraxis Dr. Beispiel in
Augsburg, Kanzlei Muster & Partner in Stuttgart) mit Anschrift, Tags und Ansprechpartnern an
sowie die dazugehörigen Tag-Vorschläge. Erkennt vorhandene Demo-Daten am normalisierten
Kundennamen und legt nichts doppelt an.

Aufruf:
  node seed-demo.js [--dry-run] [--help]

  --dry-run   zeigt an, was angelegt würde, ohne zu schreiben
  --help, -h  diese Hilfe anzeigen
`;

const DEMO_TAGS = [
  { name: "Wartungsvertrag", color: "gruen" },
  { name: "Bau", color: "gelb" },
  { name: "Gesundheitswesen", color: "blau" },
  { name: "Kanzlei", color: "blau" },
  { name: "Schlüsselkunde", color: "rot" },
];

function demoCustomers() {
  return [
    {
      name: "Musterbau GmbH",
      shortName: "Musterbau",
      status: "aktiv",
      industry: "Handwerk",
      website: "https://musterbau.example",
      email: "it@musterbau.example",
      phone: "0731 1234560",
      street: "Industriestraße 4",
      zip: "89073",
      city: "Ulm",
      country: "DE",
      vatId: "DE123456789",
      tags: ["Wartungsvertrag", "Bau", "Schlüsselkunde"],
      notes: "Bauunternehmen mit 25 Arbeitsplätzen, einem Server und Baustellen-Tablets.\nAnsprechpartner für IT ist die Verwaltung, Entscheidungen trifft die Geschäftsführung.",
      contacts: [
        { name: "Petra Musterfrau", role: "Verwaltungsleitung", email: "it@musterbau.example", phone: "0731 1234561", mobile: "0170 1234561", isPrimary: 1, notes: "Erste Anlaufstelle für alle Meldungen." },
        { name: "Jonas Musterbauer", role: "Geschäftsführung", email: "gf@musterbau.example", phone: "0731 1234562", mobile: null, isPrimary: 0, notes: "Entscheidet über Anschaffungen." },
      ],
    },
    {
      name: "Zahnarztpraxis Dr. Beispiel",
      shortName: "Dr. Beispiel",
      status: "aktiv",
      industry: "Gesundheitswesen",
      website: "https://dr-beispiel.example",
      email: "praxis@dr-beispiel.example",
      phone: "0821 9876540",
      street: "Bahnhofstraße 12",
      zip: "86150",
      city: "Augsburg",
      country: "DE",
      vatId: null,
      tags: ["Wartungsvertrag", "Gesundheitswesen"],
      notes: "Praxis mit Praxissoftware auf einem Terminalserver und einem Röntgen-PC.",
      contacts: [
        { name: "Dr. Clara Beispiel", role: "Praxisinhaberin", email: "praxis@dr-beispiel.example", phone: "0821 9876540", mobile: null, isPrimary: 1, notes: null },
      ],
    },
    {
      name: "Kanzlei Muster & Partner",
      shortName: "Muster & Partner",
      status: "aktiv",
      industry: "Kanzlei",
      website: "https://muster-partner.example",
      email: "kanzlei@muster-partner.example",
      phone: "0711 4455660",
      street: "Königstraße 40",
      zip: "70173",
      city: "Stuttgart",
      country: "DE",
      vatId: "DE987654321",
      tags: ["Kanzlei"],
      notes: "Anwaltskanzlei mit beA-Anbindung und Dokumentenmanagement.",
      contacts: [
        { name: "Max Muster", role: "Rechtsanwalt, Partner", email: "kanzlei@muster-partner.example", phone: "0711 4455661", mobile: "0171 4455661", isPrimary: 1, notes: null },
      ],
    },
  ];
}

function run({ dryRun = false } = {}) {
  const db = getDb();
  const now = Date.now();
  const summary = { customersCreated: 0, customersExisting: 0, contactsCreated: 0, contactsExisting: 0, tagsCreated: 0 };

  const insertTag = db.prepare("INSERT INTO tags (name, color) VALUES (?, ?) ON CONFLICT(name) DO NOTHING");
  if (!dryRun) {
    for (const t of DEMO_TAGS) {
      const info = insertTag.run(t.name, t.color);
      if (info.changes > 0) summary.tagsCreated++;
    }
  } else {
    for (const t of DEMO_TAGS) if (!db.prepare("SELECT 1 FROM tags WHERE name = ?").get(t.name)) summary.tagsCreated++;
  }

  const insertCustomer = db.prepare(
    `INSERT INTO customers (id, number, name, name_norm, short_name, status, industry, website, email, phone, street, zip, city, country,
       vat_id, notes, tags_json, custom_json, origin_app, created_by, created_at, updated_at, version)
     VALUES (@id, @number, @name, @name_norm, @short_name, @status, @industry, @website, @email, @phone, @street, @zip, @city, @country,
       @vat_id, @notes, @tags_json, '{}', 'seed-demo', 'seed-demo', @created_at, @updated_at, @version)`
  );
  const insertContact = db.prepare(
    `INSERT INTO contacts (id, customer_id, name, role, email, phone, mobile, is_primary, notes, created_at, updated_at, version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  for (const def of demoCustomers()) {
    const existing = findByNormalizedName(db, def.name);
    let customerId = existing ? existing.id : null;
    if (existing) {
      summary.customersExisting++;
    } else {
      summary.customersCreated++;
      if (!dryRun) {
        customerId = newId();
        db.transaction(() => {
          insertCustomer.run({
            id: customerId,
            number: nextNumber(db),
            name: def.name,
            name_norm: normalizeName(def.name),
            short_name: def.shortName,
            status: def.status,
            industry: def.industry,
            website: def.website,
            email: def.email,
            phone: def.phone,
            street: def.street,
            zip: def.zip,
            city: def.city,
            country: def.country,
            vat_id: def.vatId,
            notes: def.notes,
            tags_json: JSON.stringify(def.tags),
            created_at: now,
            updated_at: now,
            version: nextVersion(db),
          });
          logChange(db, customerId, { actor: "seed-demo", app: "customers", ts: now, summary: `Kunde angelegt: ${def.name}` });
        })();
      }
    }

    for (const c of def.contacts) {
      const present = customerId
        ? db.prepare("SELECT 1 FROM contacts WHERE customer_id = ? AND name = ? AND deleted_at IS NULL").get(customerId, c.name)
        : null;
      if (present) {
        summary.contactsExisting++;
        continue;
      }
      summary.contactsCreated++;
      if (dryRun || !customerId) continue;
      db.transaction(() => {
        insertContact.run(newId(), customerId, c.name, c.role, c.email, c.phone, c.mobile, c.isPrimary, c.notes, now, now, nextVersion(db));
      })();
    }
  }

  return summary;
}

function printSummary(summary, dryRun) {
  const verb = dryRun ? "würden angelegt" : "angelegt";
  console.log(`customers Demo-Seed${dryRun ? " (--dry-run)" : ""}`);
  console.log(`  Kunden ${verb}: ${summary.customersCreated} (bereits vorhanden: ${summary.customersExisting})`);
  console.log(`  Ansprechpartner ${verb}: ${summary.contactsCreated} (bereits vorhanden: ${summary.contactsExisting})`);
  console.log(`  Tag-Vorschläge ${verb}: ${summary.tagsCreated}`);
  if (!dryRun && summary.customersCreated === 0 && summary.contactsCreated === 0 && summary.tagsCreated === 0) {
    console.log("  Bereits vorhanden — nichts zu tun.");
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    process.exit(0);
  }
  const dryRun = args.includes("--dry-run");
  try {
    printSummary(run({ dryRun }), dryRun);
  } catch (err) {
    console.error("Demo-Seed fehlgeschlagen:", err.message);
    process.exit(1);
  }
}

module.exports = { run, demoCustomers, DEMO_TAGS };
