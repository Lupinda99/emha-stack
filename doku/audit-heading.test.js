// Nachbesserung Welle G (Befund 3): Die Geräteseite zeigt Nutzern ohne rmm.view den Verlauf des Geräts. Die neuen
// Wartungsaktionen standen dort roh („maintenance-started“, „maintenance-series-created“ …), der Feed der Admins
// hatte Wörter. Eine Quelle: AUDIT_ACTION in lib/rmm-overview-text.js; der Server schickt je Zeile `label`, die Seite
// (dpFeedHtml) benutzt es, wenn ihre eigene Tabelle die Aktion nicht kennt.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const text = require("./lib/rmm-overview-text");

const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), "utf8");

test("auditActionHeading: die vier Wartungsaktionen heißen wie im Feed, groß geschrieben", () => {
  assert.equal(text.auditActionHeading("maintenance-started"), "Wartung gestartet");
  assert.equal(text.auditActionHeading("maintenance-ended"), "Wartung beendet");
  assert.equal(text.auditActionHeading("maintenance-series-created"), "Wartungsserie angelegt");
  assert.equal(text.auditActionHeading("maintenance-series-deleted"), "Wartungsserie gelöscht");
  assert.equal(text.auditActionHeading("maintenance-series-updated"), "Wartungsserie geändert");
  assert.equal(text.auditActionHeading("maintenance-series-ended"), "Wartungsserie beendet");
});

test("auditActionHeading: unbekannt heißt „Geändert“, abgelehnte Anfragen „Abgelehnt“ — nie der rohe Schlüssel", () => {
  assert.equal(text.auditActionHeading("irgendwas-neues"), "Geändert");
  assert.equal(text.auditActionHeading(undefined), "Geändert");
  assert.equal(text.auditActionHeading("rejected-grund"), "Abgelehnt");
  assert.equal(text.auditActionHeading("created"), "Angelegt");
});

test("jede Wartungsaktion, die der Server in den Verlauf schreibt, hat ein Wort (kein Rückfall auf „Geändert“)", () => {
  const written = new Set();
  for (const file of [["rmm", "rmm-routes.js"], ["lib", "automation-engine.js"], ["lib", "maintenance.js"], ["lib", "maintenance-series.js"]]) {
    for (const m of read(...file).matchAll(/action: "(maintenance-[a-z-]+)"/g)) written.add(m[1]);
  }
  assert.ok(written.size >= 4, `zu wenige Wartungsaktionen gefunden: ${[...written]}`);
  for (const action of written) assert.notEqual(text.auditActionHeading(action), "Geändert", `${action} hat kein Wort in AUDIT_ACTION`);
});

// dpFeedHtml und die Tabelle der Seite aus dem Quelltext, mit Ersatz für Browser-Dinge.
function loadFeed() {
  const src = read("public", "device-page-ui.js");
  const words = src.slice(src.indexOf("const DP_AUDIT_WORDS"), src.indexOf("function dpFeedHtml"));
  const feed = src.slice(src.indexOf("function dpFeedHtml"), src.indexOf("// Mit rmm.view speist der Feed"));
  const escapeHtml = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const window = { dokuDevicePage: { feedTime: () => "gerade eben" }, stackFormat: { dateTimeSeconds: (v) => String(v) } };
  return new Function("escapeHtml", "window", `${words}\n${feed}\nreturn dpFeedHtml;`)(escapeHtml, window);
}

test("Seite: dpFeedHtml zeigt das Wort des Servers statt des Schlüssels; die eigene Tabelle der Seite hat Vorrang", () => {
  const dpFeedHtml = loadFeed();
  const html = dpFeedHtml([
    { action: "maintenance-started", label: "Wartung gestartet", detail: "Wartung (Gerät) bis 02.10.2026, 12:00:00", actor: "anna", created_at: "2026-10-02T10:00:00Z" },
    { action: "maintenance-series-deleted", label: "Wartungsserie gelöscht", detail: "Serie gelöscht", actor: "anna", created_at: "2026-10-02T09:00:00Z" },
    { action: "command-created", label: "Angelegt", detail: "RESTART_SERVICE", actor: "anna", created_at: "2026-10-02T08:00:00Z" },
    { action: "updated", label: "Geändert", detail: "IP geändert", actor: "anna", created_at: "2026-10-02T07:00:00Z" },
  ], 15);
  assert.match(html, /<b>Wartung gestartet<\/b>/);
  assert.match(html, /<b>Wartungsserie gelöscht<\/b>/);
  assert.match(html, /<b>Befehl angelegt<\/b>/, "die Tabelle der Seite hat Vorrang vor dem Wort „Angelegt“");
  assert.match(html, /<b>Geändert<\/b>/);
  assert.ok(!/maintenance-/.test(html), "kein roher Schlüssel");
});

test("Seite: ein älterer Server ohne label verhält sich wie vorher", () => {
  const dpFeedHtml = loadFeed();
  assert.match(dpFeedHtml([{ action: "created", detail: "x", actor: "a", created_at: "2026-10-02T10:00:00Z" }], 5), /<b>Angelegt<\/b>/);
  assert.match(dpFeedHtml([{ action: "maintenance-ended", detail: "x", actor: "a", created_at: "2026-10-02T10:00:00Z" }], 5), /<b>maintenance-ended<\/b>/);
});

test("Server: Geräte-Detail und Scan-Seite schicken die Überschrift aus derselben Quelle mit", () => {
  // Die Detailroute steht seit der Nachbesserung Welle H in lib/device-detail-routes.js (routes/devices-overview.js
  // registriert sie nur, seit Welle 3 M7 an der Stelle, an der sie vorher in server.js stand).
  assert.match(read("routes", "devices-overview.js"), /require\("\.\.\/lib\/device-detail-routes"\)\.register\(app,/);
  assert.match(read("lib", "device-detail-routes.js"), /audit: audit\.map\(\(r\) => \(\{ \.\.\.r, label: auditActionHeading\(r\.action\), detail: auditDetailText\(r\) \}\)\)/);
  assert.match(read("lib", "scan-routes.js"), /label: auditActionHeading\(r\.action\)/);
});
