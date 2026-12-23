"use strict";
// Listen der Datensätze: Ablaufdatum mit Zeichen und Wort (public/app-itdoku.js expiryDateHtml).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const src = fs.readFileSync(path.join(__dirname, "..", "public", "app-itdoku.js"), "utf8");
const start = src.indexOf("function expiryDateHtml(");
const ctx = vm.createContext({ escapeHtml: String, formatDateDe: (v) => String(v || "").split("-").reverse().join(".") });
vm.runInContext(src.slice(start, src.indexOf("\n}", start) + 2), ctx);
const cell = (date, now) => ctx.expiryDateHtml(date, now);
const text = (html) => html.replace(/<[^>]+>/g, "").trim();

test("Ablaufdatum: Farbe nie allein – ✕ abgelaufen, ! bald, sonst nur das Datum", () => {
  const now = new Date(2026, 11, 23, 22, 30);   // spät am Abend: es zählen Kalendertage, nicht 24-Stunden-Blöcke
  assert.equal(text(cell("2026-11-30", now)), "✕ 30.11.2026 (abgelaufen)");
  assert.match(cell("2026-11-30", now), /st-crit" title="abgelaufen"/);
  assert.equal(text(cell("2026-12-23", now)), "! 23.12.2026 (läuft heute ab)");
  assert.equal(text(cell("2026-12-24", now)), "! 24.12.2026 (läuft morgen ab)");
  assert.match(cell("2027-01-06", now), /st-crit" title="läuft ab in 14 Tagen"/);
  assert.match(cell("2027-01-22", now), /st-warn" title="läuft ab in 30 Tagen"/);
  assert.equal(cell("2027-01-23", now), "23.01.2027");
  assert.equal(cell("", now), "");
  assert.equal(cell("unklar", now), "unklar", "ein unlesbares Datum bleibt Text");
});
