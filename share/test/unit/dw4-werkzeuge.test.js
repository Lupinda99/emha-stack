// Design-Welle 4, werkzeuge-b (share): Ablage zuerst, ein Knopf legt an und lädt hoch (WZ-01), Ergebnisbereich (WZ-02),
// Ausweg und „gibt es nicht“ für Endkunden (TX-10), Titel-Schema. Quelltext-Prüfungen wie w0d-ui.test.js
// (server.js startet beim Laden und ist nicht als App testbar) plus die reine Seitenausgabe aus lib/render.js.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const render = require("../../lib/render");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", "..", ...p), "utf8");
const app = read("public", "app.js");
const server = read("server.js");

test("WZ-01: die Ablage steht vor dem Formular und dem einen Knopf, ohne Sperre", () => {
  const panel = app.slice(app.indexOf("function renderCreatePanel"), app.indexOf("function renderList"));
  assert.ok(panel.indexOf('id="drop-zone"') > 0 && panel.indexOf('id="drop-zone"') < panel.indexOf('id="create-options-form"'), "Ablage vor den Optionen");
  assert.ok(panel.indexOf('id="create-options-form"') < panel.indexOf('id="create-share-btn"'), "Optionen vor dem Knopf");
  assert.equal((panel.match(/id="create-share-btn"/g) || []).length, 1, "genau ein Knopf");
  assert.doesNotMatch(app, /is-disabled|send-files-hint|Erst Freigabe erstellen/, "keine gesperrte Ablage, kein Hinweis „unten“");
  assert.doesNotMatch(panel, /<input type="file"[^>]*disabled/);
});

test("WZ-01: erst anlegen, dann je Datei hochladen — gleiche Upload-Routen, Fehler bleiben sichtbar", () => {
  const flow = app.slice(app.indexOf("async function createShare"), app.indexOf("function renderQueueHtml"));
  assert.ok(flow.indexOf('apiFetch("/api/shares"') > 0, "legt zuerst an");
  assert.ok(flow.indexOf("runCreateUploads") > flow.indexOf('apiFetch("/api/shares"'), "lädt danach hoch");
  const up = app.slice(app.indexOf("async function runCreateUploads"), app.indexOf("function wireCreateForm"));
  assert.match(up, /initUrl: `\/api\/shares\/\$\{r\.id\}\/uploads`/);
  assert.match(up, /completeUrl: \(id\) => `\/api\/shares\/\$\{r\.id\}\/uploads\/\$\{id\}\/complete`/);
  assert.match(up, /row\.state = "fehler"/, "Fehler je Datei");
  assert.match(app, /retry-upload-btn/, "Erneut hochladen nach einem Fehler");
  assert.match(app, /beforeunload/, "Warnung beim Verlassen während des Hochladens");
  // zu große Dateien werden VOR dem Anlegen abgewiesen (sonst entstünde eine nie vollständige Freigabe)
  assert.ok(flow.indexOf("isTooBig") > 0 && flow.indexOf("isTooBig") < flow.indexOf('apiFetch("/api/shares"'));
  // die Serverprüfungen sind unangetastet: die Upload-Routen verlangen weiter die Eigentümerprüfung
  assert.equal((server.match(/findOwnedShare\(req, res, \{ includeTrash: true \}\)/g) || []).length >= 4, true);
});

test("WZ-02: share hat einen echten Ergebnisbereich mit Kopf, Aktionen rechts und Dateiliste", () => {
  assert.match(app, /<section class="tool-result" id="create-result" hidden><\/section>/);
  const result = app.slice(app.indexOf("function renderCreateResult"), app.indexOf("async function runCreateUploads"));
  assert.match(result, /class="tool-result-head"/);
  assert.match(result, /class="tool-result-actions"><button type="button" class="btn btn-primary" id="copy-new-link-btn"/);
  assert.match(result, /class="tool-files"/);
  assert.match(result, /✕ Fehler|rowStatusText/);
  assert.match(app, /✕ \$\{r\.error|✕ Fehler: \$\{r\.error\}/, "Fehlerzeile mit Zeichen und Wort");
});

test("Knopf-Inventar: Seltenes je Freigabe im ⋯-Menü, die Handler-Attribute bleiben", () => {
  const menu = app.slice(app.indexOf("function shareMoreMenuHtml"), app.indexOf("function renderShareDetail"));
  for (const attr of ["data-portal-toggle", "data-branding", "data-revoke", "data-purge"]) assert.ok(menu.includes(attr), attr + " im Menü");
  assert.match(menu, /menu-item is-danger/, "Gefährliches rot");
  assert.ok(menu.lastIndexOf("data-revoke") > menu.indexOf("data-branding"), "Papierkorb als letzter Eintrag");
  const detail = app.slice(app.indexOf("function renderShareDetail"), app.indexOf("function currentAssignmentOptions"));
  assert.match(detail, /data-extend/);
  assert.match(detail, /data-toggle-disabled/);
  assert.match(detail, /data-restore/);
  assert.doesNotMatch(detail, /btn btn-danger btn-xs/, "kein roter Dauerknopf mehr in der Zeile");
  assert.match(read("public", "index.html"), /\/shared\/more-menu\.js/);
});

test("Titel je Reiter, kein eigener Theme-Knopf in der Kopfzeile", () => {
  assert.match(app, /data-view-title="\$\{createViewTitle\(\)\}"/);
  assert.match(app, /"Datei-Anfrage"/);
  // Der Schalter sitzt seit Welle 5 (RA-14) im Kontomenü, nicht mehr als eigener Knopf in der Kopfzeile.
  assert.doesNotMatch(read("public", "index.html"), /theme-toggle|Dark Mode umschalten|Dunkles Design umschalten/);
});

test("TX-10: invalidPage zeigt den Ausweg unter der Begründung, escaped nichts doppelt", () => {
  const html = render.invalidPage({ reason: "Grund", exitHtml: '<div class="exit-help"><p>Bitten Sie den Absender um einen neuen Link.</p></div>', brandName: "Muster IT" });
  assert.ok(html.indexOf("Grund") < html.indexOf("exit-help"));
  assert.match(html, /Bitten Sie den Absender um einen neuen Link\./);
  assert.match(html, /<title>Link nicht mehr gültig · Muster IT<\/title>/);
  assert.match(html, /<html lang="de" data-formal data-no-title data-theme-auto>/);
  assert.doesNotMatch(render.invalidPage({ brandName: "Muster IT" }), /exit-help/, "ohne Baustein bleibt die Seite wie vorher");
});

test("TX-10: server.js nutzt den Baustein und antwortet ohne Freigabe mit der 404-Seite", () => {
  assert.match(server, /require\("@emha\/stack-core\/customer-exit"\)/);
  assert.match(server, /createCustomerExit\(\{ app: "share" \}\)/);
  assert.match(server, /customerExit\.warm\(\)/);
  assert.match(server, /sendNotFoundPage\(res, \{ customer: true/);
  // jede öffentliche Fehlerseite läuft über die Helfer — kein direkter invalidPage-Aufruf mehr in einer Route
  const direct = server.split("\n").filter((l) => /render\.invalidPage\(/.test(l));
  assert.equal(direct.length, 2, "nur die beiden Helfer (sendUnavailable, sendPlainInvalid) rufen invalidPage auf: " + direct.join("|"));
  // Passwort-Aufforderung ist keine Sackgasse: dort kein „neuer Link“
  assert.match(server, /sendPlainInvalid\(res, 401/);
  // Kein Existenz-Orakel: unbekanntes und abgelaufenes Token antworten gleich; die 404-Seite nur für formal falsche Token
  assert.equal((server.match(/return notFoundPublic\(res\)/g) || []).length, 1, "notFoundPublic nur im Token-Formcheck");
  assert.match(server, /app\.param\("token"[\s\S]{0,120}notFoundPublic\(res\)/);
  assert.match(server, /function denyToken\(res\) \{\s*return sendUnavailable\(res, 404\);/);
  assert.doesNotMatch(server, /missing: true/);
});

test("Titel öffentlicher Seiten: „<Seitentitel> · <Marke>“", () => {
  const entry = { token: "tok", title: "Anfrage", message: "" };
  assert.match(render.requestPage({ entry, brandName: "Muster IT" }), /<title>Anfrage · Muster IT<\/title>/);
  assert.match(render.requestPage({ entry, done: true, brandName: "Muster IT" }), /<title>Danke · Muster IT<\/title>/);
  assert.match(render.passwordPage({ entry, action: "/x", brandName: "Muster IT" }), /<title>Passwort erforderlich · Muster IT<\/title>/);
  const dl = render.downloadPage({ entry: { ...entry, expiresAt: Date.now() + 3600e3 }, files: [], brandName: "Muster IT" });
  assert.match(dl, /<title>Anfrage · Muster IT<\/title>/);
});
