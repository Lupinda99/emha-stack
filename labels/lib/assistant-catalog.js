// Aktionskatalog von labels für den Assistenten (Paket P5). Übergabe-Ziel: die Etikettenerstellung
// mit vorbefüllter Zeile; erzeugt und gedruckt wird erst nach dem Klick des Menschen. Schema:
// customers/client/assistant-handoff.js; Prüfung: scripts/test/assistant-catalog-schema.test.js.
"use strict";

const APP = "labels";

const ACTIONS = [
  {
    name: "print_label",
    title: "Etikett drucken",
    description: "Öffnet die Etikettenerstellung; mit Kunde und Gerät steht das Gerät aus der Dokumentation darauf.",
    params: {
      title: { type: "string", required: false, hint: "Aufdruck des Etiketts (z. B. Gerätename)", label: "Aufdruck" },
      text: { type: "text", required: false, hint: "Zweite Zeile (z. B. Standort oder Seriennummer)", label: "Zweite Zeile" },
      customer: { type: "customer", required: false, hint: "Kunde, dessen Geräte übernommen werden" },
      device: { type: "device", required: false, hint: "Geräteschlüssel aus der Dokumentation" },
    },
    target: "/",
    permission: "labels.drucken",
    contexts: ["device", "customer"],
  },
];

module.exports = { APP, ACTIONS };
