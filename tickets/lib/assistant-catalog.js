// Aktionskatalog von tickets für den Assistenten (Paket P5). Übergabe-Ziele: die Aktion öffnet das
// Formular der App mit vorbefüllten Feldern, gespeichert wird erst nach dem Klick des Menschen.
// Die eigenen Assistenten-Aktionen von tickets (lib/assistant.js) sind etwas anderes: sie laufen im
// Widget als Vorschlag mit Bestätigung gegen die eigene REST-Schnittstelle. Schema:
// customers/client/assistant-handoff.js; Prüfung: scripts/test/assistant-catalog-schema.test.js.
"use strict";

const APP = "tickets";

const ACTIONS = [
  {
    name: "create_ticket",
    title: "Ticket anlegen",
    description: "Öffnet das Formular für ein neues Ticket, Betreff, Beschreibung, Kunde und Gerät sind vorbefüllt.",
    params: {
      title: { type: "string", required: true, hint: "Betreff des Tickets" },
      text: { type: "text", required: false, hint: "Beschreibung des Problems" },
      customer: { type: "customer", required: false, hint: "Kunde, für den das Ticket gilt" },
      device: { type: "device", required: false, hint: "Geräteschlüssel aus der Dokumentation" },
    },
    target: "/#/new",
    permission: "tickets.anlegen",
    contexts: ["device", "customer", "entry", "run", "monitor", "file"],
  },
  {
    name: "open_tickets",
    title: "Tickets eines Kunden öffnen",
    description: "Öffnet die Ticketliste, gefiltert auf einen Kunden.",
    params: {
      customer: { type: "customer", required: true, hint: "Kunde, dessen Tickets gezeigt werden" },
    },
    target: "/#/tickets",
    permission: null,
    contexts: ["customer", "device"],
  },
];

module.exports = { APP, ACTIONS };
