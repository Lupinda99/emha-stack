"use strict";
// Nachtest 2026-09-30 (w0b): N1 Token geleakt, N2 Neustart anfragen, N3 Formularüberlauf, N4 Zählung Windows Update.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pendingPatchCountSql, PENDING_PATCH_SQL } = require("./lib/patch-states");

const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), "utf8");

test("N1: „Token geleakt“ erlaubt leere Eingabe (= seit dem Anlegen), der Server nimmt sie an", () => {
  const app = read("public", "app.js");
  assert.match(app, /title: "Token geleakt", value: "", confirmLabel: "Weiter", required: false/);
  assert.match(read("..", "shared", "dialog.js"), /o\.required !== false/);
  assert.match(read("server.js"), /req\.body\?\.since \? new Date\(req\.body\.since\) : new Date\(prof\.created_at\)/);
});

test("N2: Neustart anfragen nennt den Rechnernamen, der Grund ist Pflicht und nicht vorbelegt", () => {
  const ui = read("public", "rmm-device-ui.js");
  assert.match(ui, /<input id="rr-reason" maxlength="200" required placeholder=/);
  assert.doesNotMatch(ui, /id="rr-reason"[^>]*value=/);
  assert.match(ui, /agent\.hostname \|\| "dieses Gerät"/);
  // Der Agent des Gerätekopfs (GET /api/general-devices/:id) trägt den Rechnernamen.
  assert.match(read("server.js"), /SELECT id, hostname, customer_id, location_id, agent_version/);
});

test("N3: Raster-Formularzeilen erzwingen keine Mindestbreite über die Kartenbreite hinaus", () => {
  assert.match(read("..", "shared", "tokens.css"), /\.field-row \{\s*display: grid;\s*grid-template-columns: repeat\(auto-fit, minmax\(min\(var\(--col-min, 220px\), 100%\), 1fr\)\);/);
});

test("N4: Lagebild und Kunde › RMM zählen ausstehende Windows-Updates mit derselben Unterabfrage", () => {
  const sql = pendingPatchCountSql("a.customer_id = c.id");
  assert.ok(sql.includes(`p.status IN (${PENDING_PATCH_SQL})`));
  assert.ok(sql.includes("a.customer_id = c.id"));
  assert.match(sql, /a\.status IN \('active', 'quarantined'\)/);
  assert.match(read("rmm-routes.js"), /pendingPatchCountSql\("a\.customer_id = c\.id"\)/);
  assert.match(read("rmm-admin-routes.js"), /pendingPatchCountSql\(/);
  assert.match(read("public", "rmm-admin-ui.js"), /<dt>Ausstehend<\/dt>/);
});
