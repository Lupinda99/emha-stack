"use strict";
// RMM-Einstellungen (Audit B, 2026-11-13): Gliederung in sechs Gruppen, „Erweitert", Monatsberichte als Dashboard-Reiter,
// Funktionsschalter als Tabelle ohne technische Schlüssel, Prüfung unbekannter Kunden-Adressen. Der reine Teil ohne DOM.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), "utf8");
const ALL = ["rmm.view", "rmm.checks.edit", "rmm.notifications.edit", "rmm.software.read", "rmm.patch.approve", "rmm.script.run",
  "rmm.scripts.edit", "rmm.jobs.edit", "rmm.flags.edit", "rmm.versions.edit"];

function groups(allowed) {
  const ctx = vm.createContext({ window: {}, console, can: (p) => allowed.includes(p), escapeHtml: (s) => String(s), document: {} });
  vm.runInContext(read("public", "rmm-admin-ui.js"), ctx, { filename: "rmm-admin-ui.js" });
  return JSON.parse(vm.runInContext("JSON.stringify(RMM_ADMIN_GROUPS())", ctx));
}

test("Gruppen: Überblick · Regeln · Software · Automatisierung · Geräte · Erweitert, in dieser Reihenfolge", () => {
  assert.deepEqual(groups(ALL).map((g) => g.title), ["Überblick", "Regeln", "Software", "Automatisierung", "Geräte", "Erweitert"]);
});

test("Erweitert enthält Funktionsschalter, Agent-Versionen, Signierschlüssel und Agent-Lebenszyklus, sonst nichts davon woanders", () => {
  const g = groups(ALL);
  assert.deepEqual(g.find((x) => x.key === "erweitert").items.map((i) => i.key), ["flags", "agent-versionen", "signierschluessel", "lebenszyklus"]);
  for (const key of ["flags", "agent-versionen", "signierschluessel", "lebenszyklus"]) {
    assert.equal(g.filter((x) => x.items.some((i) => i.key === key)).length, 1, key + " genau einmal");
  }
});

test("Monatsberichte sind keine Einstellung mehr: nicht in der Gliederung, dafür Reiter „Berichte“ im RMM-Lagebild (gleiche Adresse)", () => {
  const keys = groups(ALL).flatMap((g) => g.items).map((i) => i.key);
  assert.ok(!keys.includes("monatsberichte"));
  assert.match(read("public", "rmm-fleet-ui.js"), /\{ key: "berichte", label: "Berichte", href: "#\/rmm\/monatsberichte", tab: true \}/);
  assert.match(require("./test/app-source").appSource(), /parts\[1\] === "monatsberichte"\) return dispatchRoute\(withRmmTabs\("berichte"/);
});

test("Jeder Eintrag hat eine eigene Adresse, einen Einleitungssatz und keinen Namen mit „Konfiguration“ oder „Globale“", () => {
  const items = groups(ALL).flatMap((g) => g.items);
  assert.equal(new Set(items.map((i) => i.href)).size, items.length);
  for (const i of items) {
    assert.ok(i.intro && i.intro.endsWith("."), i.key + ": ein Satz");
    assert.doesNotMatch(i.label, /Konfiguration|Globale/);
    assert.doesNotMatch(i.intro, /\blinks\b/, i.key + ": keine Richtungsangabe zur Navigation");
  }
});

test("Rechte: ohne Flags-/Versions-/Signierrecht fehlen diese Einträge, Erweitert zeigt dann nur den Lebenszyklus", () => {
  const g = groups(["rmm.view"]);
  assert.deepEqual(g.find((x) => x.key === "erweitert").items.map((i) => i.key), ["lebenszyklus"]);
});

test("Leiste = Seitenüberschrift: Reiterzeilen, keine zweite Seitenleiste", () => {
  const src = read("public", "rmm-admin-ui.js");
  assert.doesNotMatch(src, /side-nav-layout|class="side-nav"/);
  assert.match(src, /class="tabs is-pills mb-4"/);
});

test("Funktionsschalter: Ein-Satz-Bedeutung ohne Schlüssel, Kapitel- oder Umgebungsnamen", () => {
  const F = require("./public/rmm-flags-ui.js");
  const { FLAGS } = require("./feature-flags.js");
  for (const [key, def] of Object.entries(FLAGS)) {
    const s = F.flagSummary(key, def);
    assert.ok(s.length > 10, key);
    assert.doesNotMatch(s, /[A-Z]{3,}_[A-Z_]+|Kap\.|_command|\bmigration\b/i, `${key}: ${s}`);
  }
  // Fallback für einen neuen Schalter ohne eigenen Satz: erster Satz, Klammern entfernt
  assert.equal(F.flagSummary("neu", { description: "Tut etwas (Kap. 12). Zweiter Satz." }), "Tut etwas.");
});

test("Funktionsschalter: Notaus-Stufen und übrige Schalter getrennt, geplante bleiben sichtbar", () => {
  const F = require("./public/rmm-flags-ui.js");
  const g = F.flagGroups({ a: { killSwitch: true }, b: {}, c: { planned: true } });
  assert.deepEqual(g.stops.map(([k]) => k), ["a"]);
  assert.deepEqual(g.features.map(([k]) => k), ["b", "c"]);
  const src = read("public", "rmm-flags-ui.js");
  assert.match(src, /class="switch-line"/);
  assert.doesNotMatch(src, /<code/);
});

test("Unbekannte Kunden-Adresse: einmal geprüft, bevor die Teilansichten laden", () => {
  const src = require("./test/app-source").appSource();
  assert.match(src, /const knownCustomerIds = new Set\(\);/);
  assert.match(src, /!knownCustomerIds\.has\(parts\[1\]\)/);
});

test("Dokumentations-Einstellungen: jede Seite baut ihren Kopf über dokuSettingsHead, nichts wird nach dem Rendern umgeschrieben (DK-06)", () => {
  const src = read("public", "doku-settings-ui.js");
  assert.match(src, /function dokuSettingsHead\(key,/);
  assert.doesNotMatch(src, /h1\.parentElement|insertAdjacentHTML\("beforebegin"/, "kein DOM-Umschreiben des Kopfs mehr");
  const app = require("./test/app-source").appSource();
  assert.match(app, /dokuSettingsHead\("vorlagen", \{/);
  assert.match(read("public", "assets-ui.js"), /dokuSettingsHead\("asset-typen", \{/);
  assert.match(src, /dokuSettingsHead\("fristen", \{/);
});

test("Geräte-Vorlagen: Zeilenmenü ⋯ statt rotem Löschen-Knopf (Audit B, P3)", () => {
  const app = require("./test/app-source").appSource();
  assert.match(app, /stackRowMenu\.define\("doku-template"/);
  assert.doesNotMatch(app, /<button class="btn btn-danger" data-id="\$\{t\.id\}">Löschen<\/button>/);
});

test("Begriffe: kein sichtbares „Globale RMM-Einstellungen“ oder „RMM / Konfiguration“ mehr in der Oberfläche", () => {
  for (const f of fs.readdirSync(path.join(__dirname, "public")).filter((n) => n.endsWith(".js") && n !== "rmm-admin-ui.js")) {
    const code = read("public", f).split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    assert.doesNotMatch(code, /Globale RMM-Einstellungen|Globalen RMM-Einstellungen|>Konfiguration<\/a>/, f);
  }
});
