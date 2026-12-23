"use strict";
// Quelltext-Prüfungen zu den Befunden des Durchklick-Audits 2026-09-30 (doku-Oberfläche hat keinen
// Browsertest im CI). Jede Prüfung nennt den Befund; sie sichern, dass die Reparatur nicht still
// zurückgebaut wird.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const pub = (f) => fs.readFileSync(path.join(__dirname, "public", f), "utf8");
const app = require("./test/app-source").appSource();

test("B4/E1: Download-Links auf /api/ laufen über fetch, Fehler erscheinen als Meldung statt als Datei", () => {
  assert.match(app, /async function downloadFile\(url\)/);
  assert.match(app, /closest\('a\[download\]\[href\^="\/api\/"\]'\)/);
  assert.match(app, /if \(!res\.ok\)[\s\S]{0,200}stackDialog\.error/);
});

test("E1: MSI/ZIP-Knöpfe ohne Recht rmm.enrollment.manage sind deaktiviert, nicht verlinkt", () => {
  assert.match(app, /const mayDownload = can\("rmm\.enrollment\.manage"\)/);
  const fn = app.slice(app.indexOf("function agentDownloadButtons"), app.indexOf("function agentCardHtml"));
  assert.match(fn, /if \(!mayDownload\)[\s\S]*disabled/);
  assert.doesNotMatch(app, /<a [^>]*href="\/api\/(locations|customers)\/\$\{[^}]+\}\/agent-(msi|paket)"/);
});

test("B4: Paket/nur Skript werden bei nicht verfügbarem Token mit Grund deaktiviert", () => {
  assert.match(app, /t\.package_available === false/);
  assert.match(app, /package_reason/);
});

test("F2/F5: Inventar verwerfen fängt Fehler ab; Verknüpfen/Verwerfen nur mit Schreibrecht", () => {
  const discard = app.slice(app.indexOf('root.querySelectorAll(".upload-discard-btn")'));
  assert.match(discard.slice(0, 900), /try \{[\s\S]*catch \(err\)[\s\S]*stackDialog\.error/);
  assert.match(app, /meState\.canWrite \? `<span class="cluster ml-auto">/);
  const df = pub("device-file-ui.js");
  assert.match(df, /if \(!meState\.canWrite\)[\s\S]{0,200}Verknüpfen kann/);
});

test("E2: Sprunglink zielt auf das vorhandene Hauptelement (Klick-Behandlung zentral in shared/app-shell.js)", () => {
  const html = pub("index.html");
  const m = /class="skip-link" href="#([^"]+)"/.exec(html);
  assert.ok(m, "Sprunglink fehlt");
  assert.match(html, new RegExp(`<main[^>]*id="${m[1]}"`));
});

test("E3/K1: 403 und 404 einer Ansicht zeigen Kein Zugriff bzw. Nicht gefunden statt Verbindung unterbrochen", () => {
  assert.match(app, /function accessOrMissingHtml\(err\)/);
  assert.match(app, /err\.status !== 403 && err\.status !== 404/);
  const d = app.slice(app.indexOf("function dispatchRoute"), app.indexOf("function dispatchRoute") + 1200);
  assert.ok(d.indexOf("accessOrMissingHtml") < d.indexOf("Verbindung unterbrochen"));
});

test("B3: Zweitlinks in Alarm- und Vorfallszeilen sind eigene Boxen (row-sublink)", () => {
  assert.match(pub("rmm-worklist-ui.js"), /class="row-sublink" href="#\/kunden\/\$\{a\.customer_id\}\/geraete/);
  assert.match(pub("rmm-worklist-ui.js"), /class="row-sublink" href="#\/kunden\/\$\{a\.customer_id\}\/alarme/);
  assert.match(pub("rmm-incident-ui.js"), /class="row-sublink"/);
  assert.match(pub("styles.css"), /\.data-table \.row-sublink \{ display: inline-block; \}/);
});

test("C: Rückfragen vor Test senden, Ausnahme entfernen, Beziehung entfernen, Skript archivieren, Neustart anfragen", () => {
  const need = [
    ["rmm-notify-ui.js", /data-test\]"\)[\s\S]{0,700}stackDialog\.confirm/],
    ["rmm-checks-ui.js", /data-ovr-del\]"\)[\s\S]{0,500}stackDialog\.confirm/],
    ["assets-ui.js", /rel-remove-btn"\)[\s\S]{0,900}stackDialog\.confirm/],
    ["app-records.js", /relation-delete-btn"\)[\s\S]{0,500}stackDialog\.confirm/],
    ["rmm-automation-ui.js", /\[data-archive\]"\)[\s\S]{0,500}stackDialog\.confirm/],
    ["rmm-device-ui.js", /\[data-reboot\]"\)[\s\S]{0,800}stackDialog\.confirm/],
  ];
  for (const [f, re] of need) assert.match(pub(f), re, f);
  assert.match(pub("rmm-device-ui.js"), /Bitte einen Grund für den Neustart angeben/);
});

test("VLANs werden im Netzwerk-Reiter gepflegt, kein Knopf führt mehr auf denselben Reiter zurück", () => {
  const src = pub("app-itdoku-tabs.js");
  assert.match(src, /openRecordEditDialog\(VLAN_RECORD_TYPE, customerId, null, redraw\)/);
  assert.match(src, /meState\.canWrite \? `<div class="field-group-header">/, "ohne Schreibrecht kein „+ VLAN hinzufügen“");
  assert.doesNotMatch(src, /href="#\/kunden\/\$\{customerId\}\/vlans"/);
});
