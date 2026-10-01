// Aktionskatalog von pass für den Assistenten (Paket P5). Übergabe-Ziel: das Formular für einen
// Einmal-Link, nur geöffnet — hier gibt es bewusst KEIN Feld, das ein Passwort oder einen Schlüssel
// tragen könnte, und die Eingabe verlässt den Browser nie im Klartext. Schema:
// customers/client/assistant-handoff.js; Prüfung: scripts/test/assistant-catalog-schema.test.js.
"use strict";

const APP = "pass";

const ACTIONS = [
  {
    name: "create_secret_link",
    title: "Einmal-Link für ein Passwort erstellen",
    description: "Öffnet pass, um ein Passwort oder eine Zugangsinformation als Einmal-Link sicher zu übergeben.",
    params: {
      title: { type: "string", required: false, hint: "Bezeichnung des Links, niemals das Passwort selbst" },
    },
    target: "/",
    permission: "pass.anlegen",
    contexts: ["ticket", "customer"],
  },
];

module.exports = { APP, ACTIONS };
