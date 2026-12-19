// Design-Welle 5 (customers): Einrichtungs-Checkliste (TX-06), Begriffe (TX-09), Kennungen (ID-R2), Gerüst (TK-11).
// Prüft den Quelltext der Oberfläche und die Schritt-Definition; keine Datenbank nötig.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");
const ONB = require("../lib/onboarding");

test("TX-06: der Agent-Schritt heißt „Agent installieren“, nirgends mehr „Agent-Registrierung“", () => {
  const step = ONB.STEPS.find((s) => s.key === "enrollment");
  assert.equal(step.label, "Agent installieren");
  const link = ONB.linkFor("enrollment", { id: "c1", name: "X" });
  assert.match(link.label, /^Agent installieren/);
  const src = fs.readFileSync(path.join(__dirname, "..", "lib", "onboarding.js"), "utf8");
  assert.doesNotMatch(src, /Agent-Registrierung/);
});

test("TX-06: Einstieg der Kundenliste heißt wie in doku „Neuen Kunden einrichten“; die Karte nennt sich die eine Checkliste", () => {
  assert.match(read("app.js"), /data-shortcut="new">\$\{PLUS_ICON\} Neuen Kunden einrichten<\/a>/);
  assert.match(read("lifecycle.js"), /die eine Checkliste für „Kunde fertig eingerichtet“/);
  assert.match(read("lifecycle.js"), /Reifegrad in der Dokumentation misst nur/);
});
