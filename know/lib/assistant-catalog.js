// Aktionskatalog von know für den Assistenten (Paket P5). Eine Aktion ist ein Übergabe-Ziel: der
// Assistent einer ANDEREN App schlägt sie vor, der Mensch öffnet know und bestätigt dort selbst
// (nichts wird ohne Klick gespeichert). Schema: customers/client/assistant-handoff.js; geprüft in
// scripts/test/assistant-catalog-schema.test.js. Keine Felder, die Geheimnisse tragen.
"use strict";

const APP = "know";

const ACTIONS = [
  {
    name: "create_entry",
    title: "Wissenseintrag anlegen",
    description: "Öffnet den Editor für einen neuen Wissenseintrag (Problem und Lösung, z. B. aus einem Ticket).",
    params: {
      title: { type: "string", required: true, hint: "Titel des Eintrags (Problem in einem Satz)" },
      text: { type: "text", required: false, hint: "Problem und Lösung in Stichworten" },
      customer: { type: "customer", required: false, hint: "Kunde, zu dem der Eintrag gehört" },
      ticket: { type: "ticket", required: false, hint: "Ticketnummer, aus der die Lösung stammt" },
    },
    target: "/",
    permission: "know.schreiben",
    contexts: ["ticket", "customer", "device", "run"],
  },
];

module.exports = { APP, ACTIONS };
