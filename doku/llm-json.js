// Modellantworten, die JSON sein sollen (Bauregel 17): Code-Zaun entfernen, das erste
// {…}-Objekt greifen, parsen — und bei jedem Fehler null statt einer Ausnahme zurückgeben, damit
// der Aufrufer mit einer degradierten Antwort weitermachen kann, statt als 500 zu enden. Eine
// abgeschnittene, umrahmte oder mit Prosa verzierte Antwort ist kein Serverfehler, nur nicht
// verwertbar.
// Seit dem Live-Check 2026-10-02 eine Stelle für beide Assistenten: lib/assistant-handoff.js
// (Kopie aus customers/client/) repariert zusätzlich rohe Zeilenumbrüche, Anführungszeichen im Text
// und nachgestellte Kommas; eine abgeschnittene Antwort bleibt hier null.
"use strict";

const { parseModelJson } = require("@emha/stack-core/assistant-handoff");

module.exports = { parseModelJson };
