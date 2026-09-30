"use strict";
// Rollen-Nachtest N3 (2026-09-30): tickets meldet an doku, ob der Aufrufer Tickets anlegen darf.
// Liegt im Repo-Test, weil die App-Tests in ihrem Container nur die eigene App sehen.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("tickets liefert canCreate an doku (Geräte-Tickets)", () => {
  const tickets = fs.readFileSync(path.join(__dirname, "..", "..", "tickets", "server.js"), "utf8");
  assert.match(tickets, /const canCreate = await consoleHasPerm\(req, "tickets\.anlegen"\)/);
  assert.match(tickets, /res\.json\(\{ open, closed, canCreate \}\)/);
});
