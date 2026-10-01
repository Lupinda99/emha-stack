// Aktionskatalog des Kundenstamms für den Assistenten (Paket P5). Übergabe-Ziele: die Kundenakte
// öffnen oder den Dialog „Kunde anlegen" (der Mensch trägt die Stammdaten dort selbst ein).
// Schema: customers/client/assistant-handoff.js; Prüfung:
// scripts/test/assistant-catalog-schema.test.js. Der Sammel-Katalog
// (lib/console/assistant-catalog.js) führt diese Aktionen lokal, ohne Netzaufruf.
"use strict";

const APP = "customers";

const ACTIONS = [
  {
    name: "open_customer",
    title: "Kundenakte öffnen",
    description: "Öffnet die Kundenakte eines Kunden im Kundenstamm.",
    params: {
      customer: { type: "customer", required: true, hint: "Kunde, dessen Akte geöffnet wird" },
    },
    target: "/#/kunden",
    place: "search",
    permission: null,
    contexts: ["customer", "ticket", "device"],
  },
  {
    name: "create_customer",
    title: "Kunden anlegen",
    description: "Öffnet den Dialog „Kunde anlegen“; die Stammdaten trägt der Mensch dort selbst ein.",
    params: {},
    target: "/#/kunden/neu",
    permission: "customers.anlegen",
    contexts: ["customer"],
  },
];

module.exports = { APP, ACTIONS };
