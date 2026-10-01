// Aktionskatalog von share für den Assistenten (Paket P5). Übergabe-Ziel: das Formular „Neue
// Freigabe" mit vorbefülltem Titel, Kunde und Ticket; angelegt wird erst nach dem Klick des
// Menschen, Dateien wählt er dort selbst. Schema: customers/client/assistant-handoff.js; Prüfung:
// scripts/test/assistant-catalog-schema.test.js.
"use strict";

const APP = "share";

const ACTIONS = [
  {
    name: "create_share",
    title: "Datei freigeben",
    description: "Öffnet das Formular für eine neue Freigabe mit Titel, Kunde und Ticket; die Datei wählt der Mensch selbst.",
    params: {
      title: { type: "string", required: false, hint: "Titel der Freigabe (z. B. Rechnung September)" },
      customer: { type: "customer", required: false, hint: "Kunde, dem die Freigabe zugeordnet wird" },
      ticket: { type: "ticket", required: false, hint: "Ticketnummer, zu der die Freigabe gehört" },
    },
    target: "/",
    permission: "share.anlegen",
    contexts: ["ticket", "customer", "file"],
  },
];

module.exports = { APP, ACTIONS };
