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

test("Papierkorb-Wörter (TX-12): deleted heißt „in den Papierkorb gelegt“, wo es einen Papierkorb gibt – sonst „gelöscht“", () => {
  for (const e of ["customer", "general_device", "asset", "document", "vlan", "connection"]) assert.equal(text.auditActionLabel("deleted", e), "in den Papierkorb gelegt", e);
  for (const e of ["document_template", "asset_type", "relation", "rmm_sync_field_rules", undefined]) assert.equal(text.auditActionLabel("deleted", e), "gelöscht", String(e));
  assert.equal(text.auditActionHeading("deleted", "customer"), "In den Papierkorb gelegt");
  assert.equal(text.auditActionLabel("purged", "customer"), "endgültig gelöscht");
  assert.equal(text.auditActionLabel("restored", "asset"), "wiederhergestellt");
  assert.equal(text.auditActivity({ entity_type: "general_device", entity_name: "PC-01", action: "deleted" }).title, "Gerät „PC-01“ in den Papierkorb gelegt");
  assert.equal(text.auditActivity({ entity_type: "asset_type", entity_name: "Switch", action: "deleted" }).title, "Asset-Typ „Switch“ gelöscht");
});

test("Geräteüberschriften: Befehle und Alarme tragen ihren Gegenstand im Wort", () => {
  for (const [a, w] of [["command-created", "Befehl angelegt"], ["command-success", "Befehl erledigt"], ["alert-noted", "Alarm: Notiz ergänzt"], ["alert-opened", "Alarm geöffnet"], ["remote-session", "Fernsteuerung"]]) assert.equal(text.auditActionHeading(a), w, a);
});

test("Verlauf: die Filterwörter kommen vom Server und sind dieselben wie im Feed", () => {
  const f = text.auditFilterOptions();
  assert.ok(f.entities.length >= 10 && f.actions.length >= 10);
  assert.ok(f.entities.every((o) => o.label && o.label !== o.value), "jeder Gegenstand hat ein deutsches Wort");
  assert.ok(f.actions.every((o) => o.label && o.label !== o.value), "jede Handlung hat ein deutsches Wort");
  assert.equal(f.actions.find((o) => o.value === "deleted").label, "Gelöscht oder in den Papierkorb gelegt");
  const src = read("public", "app-audit.js");
  assert.ok(!/AUDIT_ACTION_LABELS|AUDIT_ENTITY_LABELS/.test(src), "keine zweite Wörterliste im Browser");
  assert.ok(!/AUDIT_WORDS/.test(read("public", "scan-ui.js")), "auch die Scan-Seite hat keine eigene Liste");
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
  const words = src.slice(src.indexOf("function dpFeedDetail"), src.indexOf("function dpFeedHtml"));
  const feed = src.slice(src.indexOf("function dpFeedHtml"), src.indexOf("// Mit rmm.view speist der Feed"));
  const escapeHtml = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const window = { dokuDevicePage: { feedTime: () => "gerade eben" }, stackFormat: { dateTimeSeconds: (v) => String(v) } };
  return new Function("escapeHtml", "window", `${words}\n${feed}\nreturn dpFeedHtml;`)(escapeHtml, window);
}

test("Seite: dpFeedHtml zeigt das Wort des Servers statt des Schlüssels; die Seite hat keine eigene Tabelle mehr (TX-12)", () => {
  const dpFeedHtml = loadFeed();
  const html = dpFeedHtml([
    { action: "maintenance-started", label: "Wartung gestartet", detail: "Wartung (Gerät) bis 02.10.2026, 12:00:00", actor: "anna", created_at: "2026-10-02T10:00:00Z" },
    { action: "maintenance-series-deleted", label: "Wartungsserie gelöscht", detail: "Serie gelöscht", actor: "anna", created_at: "2026-10-02T09:00:00Z" },
    { action: "command-created", label: "Befehl angelegt", detail: "RESTART_SERVICE", actor: "anna", created_at: "2026-10-02T08:00:00Z" },
    { action: "updated", label: "Geändert", detail: "IP geändert", actor: "anna", created_at: "2026-10-02T07:00:00Z" },
  ], 15);
  assert.match(html, /<b>Wartung gestartet<\/b>/);
  assert.match(html, /<b>Wartungsserie gelöscht<\/b>/);
  assert.match(html, /<b>Befehl angelegt<\/b>/, "die Seite zeigt genau das Wort des Servers");
  assert.ok(!/DP_AUDIT_WORDS/.test(read("public", "device-page-ui.js")), "keine zweite Wörterliste im Browser");
  assert.match(html, /<b>Geändert<\/b>/);
  assert.ok(!/maintenance-/.test(html), "kein roher Schlüssel");
});

test("Seite: ein älterer Server ohne label zeigt den Schlüssel", () => {
  const dpFeedHtml = loadFeed();
  assert.match(dpFeedHtml([{ action: "created", detail: "x", actor: "a", created_at: "2026-10-02T10:00:00Z" }], 5), /<b>created<\/b>/);
  assert.match(dpFeedHtml([{ action: "maintenance-ended", detail: "x", actor: "a", created_at: "2026-10-02T10:00:00Z" }], 5), /<b>maintenance-ended<\/b>/);
});

test("Server: Geräte-Detail und Scan-Seite schicken die Überschrift aus derselben Quelle mit", () => {
  // Die Detailroute steht seit der Nachbesserung Welle H in lib/device-detail-routes.js (routes/devices-overview.js
  // registriert sie nur, seit Welle 3 M7 an der Stelle, an der sie vorher in server.js stand).
  assert.match(read("routes", "devices-overview.js"), /require\("\.\.\/lib\/device-detail-routes"\)\.register\(app,/);
  assert.match(read("lib", "device-detail-routes.js"), /audit: audit\.map\(\(r\) => \(\{ \.\.\.r, label: auditActionHeading\(r\.action, r\.entity_type\), detail: auditDetailText\(r\) \}\)\)/);
  assert.match(read("lib", "scan-routes.js"), /label: auditActionHeading\(r\.action, r\.entity_type\)/);
});

test("Schlussreview W3: jede Handlung der früheren Browser-Tabelle hat ein eigenes Wort, nie „geändert“, und steht im Filter", () => {
  // Stand 1751e43a, doku/public/app-audit.js AUDIT_ACTION_LABELS / AUDIT_ENTITY_LABELS.
  const oldActions = ["created", "updated", "deleted", "exported", "denied", "error", "enrolled", "received", "reviewed", "discarded",
    "msi_downloaded", "deregistered", "secret-revealed", "secret-copied", "revoke-agents", "revoked"];
  const oldEntities = ["customer", "rack", "device", "connection", "network_overview", "general_device", "user", "provider",
    "access_credential", "license", "vlan", "location", "wlan", "note", "tag"];
  for (const a of oldActions) if (a !== "updated") assert.notEqual(text.auditActionLabel(a), "geändert", a);
  const opts = text.auditFilterOptions();
  const actions = new Set(opts.actions.map((o) => o.value));
  const entities = new Set(opts.entities.map((o) => o.value));
  for (const a of oldActions) assert.ok(actions.has(a), `Filter-Handlung fehlt: ${a}`);
  for (const e of oldEntities) assert.ok(entities.has(e), `Filter-Gegenstand fehlt: ${e}`);
  assert.equal(text.auditActivity({ entity_type: "rmm_enrollment_profiles", entity_name: "P1", action: "revoke-agents" }).title,
    "Installationsprofil „P1“ Agenten gesperrt");
  assert.equal(text.auditActionLabel("denied"), "abgelehnt");
});
