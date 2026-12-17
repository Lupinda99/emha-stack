// Live-Test 2026-09-30, F2/F4: Schreibknöpfe der Oberfläche nur mit dem passenden Recht (die Rechte
// kommen aus /api/me); Portal-Zeile bricht um statt die Seite zu verbreitern. Rechte je Route:
// lib/permissions.js — die Tabelle unten hält beides zusammen.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const P = require("../lib/permissions");

const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
const akte = fs.readFileSync(path.join(__dirname, "..", "public", "akte.js"), "utf8");
const css = fs.readFileSync(path.join(__dirname, "..", "public", "styles.css"), "utf8");

test("Knöpfe: Kunde anlegen, Bearbeiten, Tags, Zusatzfelder, Logo, Ansprechpartner sind an ein Recht gebunden", () => {
  assert.match(app, /primary: can\("customers\.anlegen"\) \?/);
  assert.match(app, /secondary: c\.purgedAt \|\| !can\("customers\.bearbeiten"\) \? ""/);
  assert.match(app, /id="tags-btn"/);
  assert.match(app, /!can\("customers\.bearbeiten"\) \? "" : `<button[^`]*id="tags-btn"/);
  assert.match(app, /!can\("customers\.bearbeiten"\) \? "" : `<button[^`]*id="customfields-btn"/);
  assert.match(app, /!can\("customers\.bearbeiten"\) \? "" : `<label[^`]*for="logo-file"/);
  assert.match(app, /!can\("customers\.kontakte"\) \? "" : `<button[^`]*id="new-contact-btn"/);
  assert.match(app, /can\("customers\.anlegen"\) \|\| can\("customers\.import"\)/, "Leerzustand ohne Knopf ins Leere");
  assert.match(akte, /function contactRowMenuHtml/);
  assert.match(akte, /if \(!actions\) return "";/, "Zeilenmenü ohne Einträge gibt es nicht");
});

test("Die gebundenen Rechte sind genau die, die der Server verlangt", () => {
  assert.equal(P.ruleFor("POST", "/api/customers"), "customers.anlegen");
  assert.equal(P.ruleFor("PUT", "/api/customers/abc"), "customers.bearbeiten");
  assert.equal(P.ruleFor("PUT", "/api/customers/abc/logo"), "customers.bearbeiten");
  assert.equal(P.ruleFor("PUT", "/api/customers/abc/custom-fields"), "customers.bearbeiten");
  assert.equal(P.ruleFor("POST", "/api/customers/abc/contacts"), "customers.kontakte");
  assert.equal(P.ruleFor("DELETE", "/api/contacts/abc"), "customers.kontakte");
});

test("F2: Portal-Kontaktzeile bricht um, die Knopfgruppe darf schrumpfen", () => {
  assert.match(app, /<li class="list-row portal-contact-row" data-row-menu="">/);
  assert.match(css, /\.portal-contact-row \{ flex-wrap: wrap; \}/);
  assert.match(css, /\.portal-contact-row > \.cluster \{ min-width: 0; \}/);
});
