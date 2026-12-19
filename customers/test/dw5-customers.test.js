// Design-Welle 5 (customers): Einrichtungs-Checkliste (TX-06), Begriffe (TX-09), Kennungen (ID-R2), Gerüst (TK-11).
// Prüft den Quelltext der Oberfläche und die Schritt-Definition; keine Datenbank nötig.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");
const ONB = require("../lib/onboarding");

test("TX-06: der Agent-Schritt heißt „Agent installieren“, nirgends mehr „Agent-Registrierung“", () => {
  const step = ONB.STEPS.find((s) => s.key === "enrollment");
  assert.equal(step.label, "Agent installieren");
  const link = ONB.linkFor("enrollment", { id: "c1", name: "X" });
  assert.match(link.label, /^Agent installieren/);
  const src = fs.readFileSync(path.join(__dirname, "..", "lib", "onboarding.js"), "utf8");
  assert.doesNotMatch(src, /Agent-Registrierung/);
});

test("TX-06: Einstieg der Kundenliste heißt wie in doku „Neuen Kunden einrichten“; die Karte nennt sich die eine Checkliste", () => {
  assert.match(read("app.js"), /data-shortcut="new">\$\{PLUS_ICON\} Neuen Kunden einrichten<\/a>/);
  assert.match(read("lifecycle.js"), /die eine Checkliste für „Kunde fertig eingerichtet“/);
  assert.match(read("lifecycle.js"), /Reifegrad in der Dokumentation misst nur/);
});

test("TX-09: sichtbare Texte sagen Zugang (Objekt) und Passwort (Feld), nicht Zugangsdaten", () => {
  const api = fs.readFileSync(path.join(__dirname, "..", "console-api.js"), "utf8");
  assert.match(api, /add\("credentials", "doku", "Zugänge",/);
  assert.match(read("fristen.js"), /credential: "Zugang",/);
  assert.match(read("app.js"), /nie Zugänge, Passwörter, Notizen/);
  const pack = fs.readFileSync(path.join(__dirname, "..", "lib", "export-package.js"), "utf8");
  assert.match(pack, /Passwörter im Klartext sind aus Tickets/);
  for (const f of ["app.js", "akte.js", "lifecycle.js", "groups.js", "fristen.js", "kpi.js"]) {
    assert.doesNotMatch(read(f), /Zugangsdaten|Kennwort/, `${f}: altes Wort in einem sichtbaren Text`);
  }
});

test("ID-R2: Kennungen (Kundennummer, USt-ID, Debitorennummer, Ticketnummer) stehen als .ident, nicht als .mono", () => {
  const app = read("app.js");
  const akte = read("akte.js");
  assert.match(app, /function identHtml\(value\) \{\s*return window\.stackFormat\.ident\(value\);/);
  assert.match(app, /<td class="num-cell" data-card="\$\{c\.number \? "meta" : "hide"\}">\$\{identHtml\(c\.number\)\}<\/td>/);
  assert.match(app, /\["Kundennummer", identHtml\(c\.number\)\]/);
  assert.match(app, /crumbHtml: c\.number \? identHtml\(c\.number\)/);
  assert.match(app, /identHtml\(m\.ticket\)/);
  assert.doesNotMatch(app, /class="mono[^"]*">\$\{escapeHtml\((c|m|p\.target)\.number/);
  for (const key of ["debtorNumber", "datevAccount", "vatId", "lexofficeId", "sevdeskId"]) {
    assert.match(akte, new RegExp(`b\\.${key} \\? window\\.stackFormat\\.ident\\(b\\.${key}\\)`), key);
  }
  assert.doesNotMatch(akte + app, /<span class="mono">\$\{escapeHtml\((b\.|c\.vatId|c\.number)/);
  // Telefonnummern und Adressen bleiben Mono (keine Kennungen).
  assert.match(akte, /class="mono nowrap" href="\$\{escapeHtml\(telHref\(k\.phone\)\)\}"/);
  // Das Skript wird vor app.js geladen.
  const html = read("index.html");
  assert.ok(html.indexOf("/shared/format.js") > 0 && html.indexOf("/shared/format.js") < html.indexOf("/app.js"));
  assert.doesNotMatch(read("styles.css"), /\.num-cell \{[^}]*font-size/);
});

test("TK-11: customers bleibt im eigenen Gerüst, nutzt aber Titelleiter und Aktionen-Slot der anderen Apps", () => {
  const css = read("styles.css");
  const app = read("app.js");
  assert.match(app, /<div class="view-header-actions no-print">/);
  assert.doesNotMatch(app + css, /head-actions/, "eigene Kopie des Aktionen-Slots");
  assert.doesNotMatch(css, /h1[^{]*\{[^}]*font-size/, "keine eigene Titelgröße");
  assert.match(read("index.html"), /<main class="page-wide" id="main">/);
  assert.doesNotMatch(read("index.html"), /work-shell|page-work/);
});
