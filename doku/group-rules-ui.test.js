// Nachzug rp, Befund F2: der Regel-Editor unter #/rmm/gruppen bot für Ja/Nein-Felder (z. B. „Secure Boot an“) nur
// Freitext an — „ja“ galt still als falsch. Jetzt eine Auswahl ja/nein und nur die passenden Vergleiche. Die reinen
// Bausteine aus public/app.js, mit Ersatz für Browser-Dinge.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const deviceGroups = require("./device-groups");

function load() {
  const src = fs.readFileSync(path.join(__dirname, "public", "app.js"), "utf8");
  const part = src.slice(src.indexOf("const GROUP_OPERATOR_LABELS"), src.indexOf("async function renderRmmGroups"));
  assert.ok(part.length > 500, "Gruppen-Bausteine in app.js nicht gefunden");
  const escapeHtml = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  return new Function("escapeHtml", `${part}\nreturn { groupBoolValue, groupRulesText, ruleRowHtml, rulesFromForm };`)(escapeHtml);
}

const { FIELDS: fields, OPERATORS: operators, BOOLEAN_OPERATORS: boolOps } = deviceGroups;
const opsOf = (html) => [...html.matchAll(/<select class="rule-op"[^>]*>([\s\S]*?)<\/select>/g)][0][1].match(/value="([a-z_]+)"/g).map((m) => m.slice(7, -1));

test("Ja/Nein-Feld: Auswahl ja/nein statt Freitext, nur „ist gleich“, „ist nicht“, „ist leer“", () => {
  const { ruleRowHtml } = load();
  const html = ruleRowHtml(fields, operators, { field: "hw.secureBoot", operator: "equals", value: true }, boolOps);
  assert.match(html, /<select class="rule-value" aria-label="Wert">/);
  assert.ok(!/<input class="rule-value"/.test(html));
  assert.match(html, /<option value="true" selected>ja<\/option><option value="false">nein<\/option>/);
  assert.deepEqual(opsOf(html), boolOps);
  assert.ok(!/bitte wählen/.test(html));
});

test("Ja/Nein-Feld: ältere Werte („ja“, „aus“, 0) zeigen die passende Auswahl, Unlesbares „bitte wählen“", () => {
  const { ruleRowHtml } = load();
  const row = (value) => ruleRowHtml(fields, operators, { field: "metrics.defender_ok", operator: "equals", value }, boolOps);
  assert.match(row("ja"), /<option value="true" selected>ja<\/option>/);
  assert.match(row("aus"), /<option value="false" selected>nein<\/option>/);
  assert.match(row(0), /<option value="false" selected>nein<\/option>/);
  assert.match(row("vielleicht"), /<option value="" selected>bitte wählen<\/option>/);
  assert.match(row(undefined), /bitte wählen/, "neue Zeile: erst wählen, nichts still vorbelegt");
});

test("andere Felder: Freitext wie bisher, alle Vergleiche; neue Zeile ohne Feld nimmt das erste", () => {
  const { ruleRowHtml } = load();
  const html = ruleRowHtml(fields, operators, { field: "os", operator: "contains", value: "Server" }, boolOps);
  assert.match(html, /<input class="rule-value" aria-label="Wert" value="Server" placeholder="Wert">/);
  assert.deepEqual(opsOf(html), operators);
  const fresh = ruleRowHtml(fields, operators, {}, boolOps);
  assert.match(fresh, /<option value="name" selected>/);
  assert.match(fresh, /<input class="rule-value"/);
});

test("Tabelle: Ja/Nein-Regeln lesen sich als ja/nein, auch mit älteren Wörtern", () => {
  const { groupRulesText } = load();
  assert.equal(groupRulesText({ all: [{ field: "hw.secureBoot", operator: "equals", value: "an" }] }, fields), "Secure Boot an ist gleich ja");
  assert.equal(groupRulesText({ all: [{ field: "metrics.pending_reboot", operator: "equals", value: "true" }] }, fields), "Neustart ausstehend ist gleich ja");
  assert.equal(groupRulesText({ all: [{ field: "hw.secureBoot", operator: "not_equals", value: false }] }, fields), "Secure Boot an ist nicht nein");
  assert.equal(groupRulesText({ all: [{ field: "hw.tpm", operator: "equals", value: "fehlt" }] }, fields), "TPM (bereit, nicht bereit, vorhanden, fehlt) ist gleich fehlt");
});

test("Formular → Regel: die Auswahl wird true/false, „bitte wählen“ leer (der Server lehnt mit Grund ab)", () => {
  const { rulesFromForm } = load();
  const row = (field, operator, value) => ({ querySelector: (sel) => ({ ".rule-field": { value: field }, ".rule-op": { value: operator }, ".rule-value": { value } })[sel] });
  const form = { querySelectorAll: () => [row("hw.secureBoot", "equals", "true"), row("metrics.firewall_ok", "not_equals", "false"), row("hw.secureBoot", "equals", "")] };
  const rules = rulesFromForm(form);
  assert.deepEqual(rules.all, [
    { field: "hw.secureBoot", operator: "equals", value: true },
    { field: "metrics.firewall_ok", operator: "not_equals", value: false },
    { field: "hw.secureBoot", operator: "equals", value: "" },
  ]);
  assert.match(deviceGroups.validateRules({ all: [rules.all[2]] }), /weder ja noch nein/);
  assert.equal(deviceGroups.validateRules({ all: rules.all.slice(0, 2) }), null);
});

test("die Gruppen-Route schickt die Ja/Nein-Vergleiche mit, der Editor tauscht das Wertfeld beim Feldwechsel", () => {
  const routes = fs.readFileSync(path.join(__dirname, "rmm-routes.js"), "utf8");
  assert.match(routes, /booleanOperators: deviceGroups\.BOOLEAN_OPERATORS/);
  const app = fs.readFileSync(path.join(__dirname, "public", "app.js"), "utf8");
  assert.match(app, /const \[\{ items, fields, operators, booleanOperators = \[\] \}, \{ customers \}\]/);
  assert.match(app, /rules\.addEventListener\("change", \(e\) => \{\s+const sel = e\.target\.closest\("\.rule-field"\);/);
});
