// Kundenkreis, Review Welle 1 Nr. 5: settings steht in der festen Prüfliste (ohne Datenbank lauffähig).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { INTERNAL_SERVICES, INTERNAL_NAMES } = require("../lib/internal-checks");

test("settings wird als fester Dienst überwacht (Rechte und Kundenkreis aller Apps hängen daran)", () => {
  assert.ok(INTERNAL_NAMES.includes("settings"));
  const svc = INTERNAL_SERVICES.find((s) => s.name === "settings");
  assert.equal(svc.url, "http://settings:3000/healthz", "Lebendigkeit vor der App-Sperre von settings");
  assert.equal(new Set(INTERNAL_SERVICES.map((s) => s.name)).size, INTERNAL_SERVICES.length, "Namen eindeutig");
});
