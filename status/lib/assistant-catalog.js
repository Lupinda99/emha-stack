// Aktionskatalog von status für den Assistenten (Paket P5). Übergabe-Ziel: die Monitorliste,
// gefiltert auf einen Kunden (lesend, nichts wird angelegt). Schema:
// customers/client/assistant-handoff.js; Prüfung: scripts/test/assistant-catalog-schema.test.js.
"use strict";

const APP = "status";

const ACTIONS = [
  {
    name: "open_monitors",
    title: "Monitoring eines Kunden öffnen",
    description: "Öffnet die Monitore der Überwachung, auf einen Kunden gefiltert.",
    params: {
      customer: { type: "customer", required: false, hint: "Kunde, dessen Monitore gezeigt werden" },
    },
    target: "/#/monitors",
    permission: null,
    contexts: ["customer", "device", "monitor"],
  },
];

module.exports = { APP, ACTIONS };
