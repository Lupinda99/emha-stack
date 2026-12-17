"use strict";
// Nachbesserung Welle G (Review-Rest): „Zugänge verwalten“ mit dem Formular „Zugang mit eigener Gültigkeit ausstellen“ erscheint
// für jeden mit dem Recht rmm.enrollment.manage — nicht nur für Admins. Der Server verlangt genau dieses Recht (lib/enrollment-
// routes.js POST), die Oberfläche richtet sich jetzt danach. Wer es nicht hat, sieht den Abschnitt nicht (kein Knopf ins Leere).
// agentCardHtml läuft echt (Funktionen aus public/app.js herausgelöst), die Umgebung ist eine Attrappe.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const app = require("./test/app-source").appSource();
const from = app.indexOf("function agentDownloadButtons(");
const to = app.indexOf("// Ablehnende Prüfung im Browser, bevor etwas abgeschickt wird");
assert.ok(from > 0 && to > from, "Quelltext der Agent-Karte nicht gefunden");

function load({ perms = [], isAdmin = false } = {}) {
  const ctx = vm.createContext({
    meState: { isAdmin },
    can: (name) => perms.includes(name),
    escapeHtml: (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]),
    window: { stackFormat: { dateTime: (v) => String(v) } },
    agentDownloadWarnungHtml: () => "",
    enrollTokenListHtml: (tokens) => `<ul id="tokens">${tokens.length}</ul>`,
  });
  vm.runInContext(`${app.slice(from, to)}\nthis.agentCardHtml = agentCardHtml;`, ctx);
  return ctx.agentCardHtml;
}
const INFO = { available: true, version: "2.8.0", files: { msi: { size: 5 * 1048576, built: "2026-10-02T08:00:00Z" } } };
const LOCATIONS = [{ id: 3, name: "Büro" }];

test("mit rmm.enrollment.manage: Abschnitt „Zugänge verwalten“ samt Formular und Liste — auch ohne Admin-Gruppe", () => {
  const html = load({ perms: ["rmm.view", "rmm.enrollment.manage"], isAdmin: false })(7, INFO, [{ id: 1 }, { id: 2 }], LOCATIONS);
  assert.match(html, /<details class="fold is-plain agent-advanced">\s*<summary>Zugänge verwalten<\/summary>/);
  assert.match(html, /<form class="mt-4 stack" id="enroll-form" novalidate>/);
  assert.match(html, /<button type="submit" class="btn btn-secondary btn-sm">Zugang ausstellen<\/button>/);
  assert.match(html, /<ul id="tokens">2<\/ul>/);
  assert.match(html, /<option value="3">Büro<\/option>/);
  assert.doesNotMatch(html, /Frag dafür einen Administrator/, "kein Hinweis, dass das Recht fehlt");
});

test("ohne rmm.enrollment.manage: kein Abschnitt, kein Formular, dafür der Hinweis mit dem Recht — auch nicht für einen Nutzer mit rmm.view", () => {
  const html = load({ perms: ["rmm.view", "doku.write"], isAdmin: false })(7, INFO, [{ id: 1 }], LOCATIONS);
  assert.doesNotMatch(html, /agent-advanced|<summary>Zugänge verwalten|enroll-form|>Zugang ausstellen</);
  assert.match(html, /Recht „Enrollment verwalten“/);
});

test("Administratoren mit allen Rechten sehen den Abschnitt wie bisher; die Gruppe allein ist nicht maßgeblich, das Recht ist es", () => {
  const withRight = load({ perms: ["rmm.enrollment.manage"], isAdmin: true })(7, INFO, [], LOCATIONS);
  assert.match(withRight, /id="enroll-form"/);
  const adminWithoutRight = load({ perms: [], isAdmin: true })(7, INFO, [], LOCATIONS);
  assert.doesNotMatch(adminWithoutRight, /id="enroll-form"/, "/api/me meldet Admins alle Rechte; ohne das Recht gäbe es nur einen Knopf, der 403 liefert");
});

test("Quelltext: keine Admin-Prüfung mehr im Abschnitt (die Seite folgt dem Recht des Servers)", () => {
  const card = app.slice(app.indexOf("function agentCardHtml("), app.indexOf("// Gültigkeit eines Enrollment-Tokens (Paket H1)"));
  assert.doesNotMatch(card, /meState\.isAdmin/);
  assert.match(card, /\$\{[^`]{0,500}?mayDownload\s*\?\s*`<details class="fold is-plain agent-advanced">/);
});
