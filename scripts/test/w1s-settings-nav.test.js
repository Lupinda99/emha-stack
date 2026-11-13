// W1-S: Datenquelle shared/settings-index.js gegen die Oberfläche in settings/public. Liegt im Repo-Test, weil
// App-Tests keine Dateien außerhalb ihrer App lesen dürfen.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const idx = require("../../shared/settings-index.js");
const appJs = read("settings/public/app.js");

test("jeder Bereich der Datenquelle hat eine Zeichenfunktion in settings/public/app.js (und umgekehrt)", () => {
  const block = /const RENDERERS = \{([\s\S]*?)\n  \};/.exec(appJs);
  assert.ok(block, "RENDERERS vorhanden");
  const keys = [...block[1].matchAll(/(?:^|[\s,])"?([a-z0-9/]+)"?: render\w+/g)].map((m) => m[1]);
  assert.deepEqual([...keys].sort(), idx.SECTIONS.map((s) => s.id).sort());
});

test("Gruppen laut Auftrag: Firma · Kommunikation · Zugänge · Integrationen · Apps · System", () => {
  assert.deepEqual(idx.GROUPS, ["Firma", "Kommunikation", "Zugänge", "Integrationen", "Apps", "System"]);
  const group = (id) => idx.SECTIONS.find((s) => s.id === id).group;
  assert.equal(group("benachrichtigungen"), "Kommunikation");
  assert.equal(group("ereignisse"), "System");
  assert.equal(group("benutzer/rollen"), "Zugänge");
  assert.equal(group("m365"), "Integrationen");
});

test("Chat und System: nur für Administratoren; „Jetzt umschlüsseln“ auch ohne Rotationsprotokoll erreichbar", () => {
  const chat = idx.SECTIONS.find((s) => s.id === "chat");
  assert.ok(chat.admin && chat.title === "Chat-Kanäle");
  // Die Verschlüsselungskarte (früher unter E-Mail, immer sichtbar) liegt jetzt im Bereich System. Hinge der
  // ganze Bereich am Rotationsprotokoll, wäre das Umschlüsseln ohne Protokoll unerreichbar: nur der
  // Rotationsteil hängt daran.
  const sys = idx.SECTIONS.find((s) => s.id === "system");
  assert.ok(sys.admin);
  assert.equal(sys.needs, undefined);
  const fn = /async function renderSystem\(\) \{[\s\S]*?\n  \}\n/.exec(appJs)[0];
  assert.match(fn, /btn-rekey/);
  assert.match(fn, /if \(!me\.secretRotation\)/);
});

test("Begriffe: „Benutzer“ statt „Benutzer & Rechte“, Rollen als Unterbereich von Benutzer", () => {
  assert.equal(idx.SECTIONS.find((s) => s.id === "benutzer").title, "Benutzer");
  const rollen = idx.SECTIONS.find((s) => s.id === "benutzer/rollen");
  assert.ok(rollen.sub);
  assert.match(rollen.intro, /App-Zugang/);
  assert.doesNotMatch(JSON.stringify(idx.SECTIONS), /Benutzer & Rechte/);
});

test("Inventar alt → neu liegt als Plan-Datei vor und nennt jeden alten Reiter", () => {
  const doc = read("docs/plans/2026-11-13-settings-navigation.md");
  for (const alt of ["Mein Konto", "Unternehmen", "E-Mail", "Chat-Kanäle", "Benutzer & Rechte", "Rollen", "Werkzeuge", "Abrechnung", "Microsoft 365", "System", "Protokoll"]) {
    assert.ok(doc.includes(alt), `Inventar nennt „${alt}“`);
  }
});

test("Palette und Verzeichnis lesen dieselbe Quelle (kein zweiter Katalog von Hand)", () => {
  assert.match(read("shared/app-shell.js"), /stackSettingsIndex/);
  assert.match(appJs, /IDX\.appDirectory\(\)/);
});
