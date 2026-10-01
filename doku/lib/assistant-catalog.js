// Aktionskatalog von doku für den Assistenten (Paket P5). Übergabe-Ziele sind lesend: ein Gerät
// oder die Dokumentation eines Kunden öffnen (doku liest `?customer=`/`?device=` beim Start, siehe
// public/deep-link.js). Die schreibenden Aktionen von doku laufen im doku-Assistenten selbst
// (ASSISTANT_ACTIONS in server.js). Zugangsdaten gibt es hier bewusst nicht. Schema:
// customers/client/assistant-handoff.js; Prüfung: scripts/test/assistant-catalog-schema.test.js.
"use strict";

const APP = "doku";

const ACTIONS = [
  {
    name: "open_device",
    title: "Gerät in der Dokumentation öffnen",
    description: "Öffnet die Geräteakte eines Geräts in der Dokumentation.",
    params: {
      customer: { type: "customer", required: true, hint: "Kunde, dem das Gerät gehört" },
      device: { type: "device", required: true, hint: "Geräteschlüssel (g12 oder r7)" },
    },
    target: "/#/geraet",
    place: "search",
    permission: null,
    contexts: ["device", "ticket"],
  },
  {
    name: "open_customer_doku",
    title: "Dokumentation eines Kunden öffnen",
    description: "Öffnet die IT-Dokumentation eines Kunden.",
    params: {
      customer: { type: "customer", required: true, hint: "Kunde, dessen Dokumentation gezeigt wird" },
    },
    target: "/#/kunde",
    place: "search",
    permission: null,
    contexts: ["customer", "ticket"],
  },
];

module.exports = { APP, ACTIONS };
