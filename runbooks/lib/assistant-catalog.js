// Aktionskatalog von runbooks für den Assistenten (Paket P5). Übergabe-Ziel: der Dialog „Durchlauf
// anlegen" mit vorbefülltem Kunden, Gerät und Betreff; gestartet wird erst nach dem Klick des
// Menschen. Schema: customers/client/assistant-handoff.js; Prüfung:
// scripts/test/assistant-catalog-schema.test.js.
"use strict";

const APP = "runbooks";

const ACTIONS = [
  {
    name: "start_run",
    title: "Runbook starten",
    description: "Öffnet den Dialog „Durchlauf anlegen“ für einen Kunden und ein Gerät.",
    params: {
      title: { type: "string", required: false, hint: "Betreff des Durchlaufs (z. B. Name des Mitarbeiters)", label: "Betreff" },
      customer: { type: "customer", required: false, hint: "Kunde, für den der Durchlauf gilt" },
      device: { type: "device", required: false, hint: "Geräteschlüssel aus der Dokumentation" },
    },
    target: "/#/runs/new",
    permission: "runbooks.ausfuehren",
    contexts: ["ticket", "customer", "device"],
  },
];

module.exports = { APP, ACTIONS };
