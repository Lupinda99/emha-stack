#!/usr/bin/env node
// Demo-Seed für labels.
//
// labels persistiert absichtlich keine Etiketten-INHALTE: Gerätename/Inventarnummer/Standort
// werden bei jedem Erzeugen frisch im Formular eingegeben und landen nur im erzeugten PDF/PNG/ZPL
// (siehe lib/labelEntries.js, lib/templates.js). Persistiert wird ausschließlich eine Formatvorlage
// (Name, Etikettentyp, Bogen-/Bandformat, Code-Art, S/W-Modus, optionales Logo) im
// labels_data-Volume (/data/templates.json). Dieser Seed legt daher pro Demo-Kunde aus
// docs/superpowers/specs/2026-09-18-whitelabel-domain-branding-design.md §6 genau eine
// Asset-Label-Vorlage an, keine sechs Einzel-Etiketten — die entstehen erst, wenn jemand die
// Vorlage lädt und die Gerätedaten der doku-Demo-Geräte einträgt. Idempotent über den
// Vorlagennamen.
"use strict";

const { createTemplateStore } = require("./lib/templates");

const HELP = `Demo-Seed für labels

labels speichert keine Etiketten-Inhalte, nur Formatvorlagen (Typ/Format/Logo). Dieser Seed legt
für jeden der drei fiktiven Demo-Kunden genau eine Asset-Label-Vorlage an (Typ "asset", passend für
Gerätename, Inventarnummer und Standort der doku-Demo-Geräte, die beim Erzeugen eingetragen werden).

Aufruf:
  node seed-demo.js [--dry-run] [--help]

  --dry-run   zeigt an, was angelegt würde, ohne zu schreiben
  --help, -h  diese Hilfe anzeigen
`;

const DEMO_TEMPLATES = [
  { name: "Musterbau GmbH — Asset-Labels", type: "asset", formatId: "avery-l7160", codeType: "qr" },
  { name: "Zahnarztpraxis Dr. Beispiel — Asset-Labels", type: "asset", formatId: "avery-l7160", codeType: "qr" },
  { name: "Kanzlei Muster & Partner — Asset-Labels", type: "asset", formatId: "avery-l7160", codeType: "qr" },
];

function run({ dryRun = false, store } = {}) {
  const templateStore = store || createTemplateStore(process.env.TEMPLATES_FILE || "/data/templates.json");
  const summary = { created: 0, existing: 0 };
  const existingNames = new Set(templateStore.list().map((t) => t.name));
  for (const tpl of DEMO_TEMPLATES) {
    if (existingNames.has(tpl.name)) {
      summary.existing++;
      continue;
    }
    summary.created++;
    if (!dryRun) {
      templateStore.save({
        name: tpl.name,
        type: tpl.type,
        formatId: tpl.formatId,
        codeType: tpl.codeType,
        blackWhite: false,
      });
    }
  }
  return summary;
}

function printSummary(summary, dryRun) {
  const verb = dryRun ? "würden angelegt" : "angelegt";
  console.log(`labels Demo-Seed${dryRun ? " (--dry-run)" : ""}`);
  console.log(`  Vorlagen ${verb}: ${summary.created} (bereits vorhanden: ${summary.existing})`);
  console.log("  Hinweis: labels speichert keine Etiketten-Inhalte — Gerätename/Inventarnummer/Standort");
  console.log("  der doku-Demo-Geräte werden beim Erzeugen mit dieser Vorlage von Hand oder per CSV-Import eingetragen.");
  if (!dryRun && summary.created === 0) console.log("  Bereits vorhanden — nichts zu tun.");
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    process.exit(0);
  }
  const dryRun = args.includes("--dry-run");
  const summary = run({ dryRun });
  printSummary(summary, dryRun);
}

module.exports = { run, DEMO_TEMPLATES };
