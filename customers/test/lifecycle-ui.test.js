// Oberfläche „Einrichtung" / „Abbau und Export" (public/lifecycle.js, Paket P13): Deep-Links
// entstehen erst im Browser aus window.stack.url (kein Hostname vom Server), Zustand steht als
// Zeichen + Wort, Knöpfe passen zum Schritt. Lädt die Datei in einer VM mit den Helfern aus app.js.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function load({ canEdit = true } = {}) {
  const ctx = {
    URLSearchParams,
    escapeHtml: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    appUrl: (slug) => (slug === "nirgends" ? null : `https://${slug}.example.test/`),
    can: () => canEdit,
    fmtDate: () => "01.10.2026, 12:00",
    fmtDay: () => "01.10.2026",
    location: { hash: "#/kunden/x" },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "public", "lifecycle.js"), "utf8"), ctx);
  return ctx;
}

const STEP = (over) => ({ key: "wissen", label: "Wissensbereich", required: false, mode: "open", skippable: true, state: "open", stateWord: "offen", sign: "–", hint: "", link: { app: "know", path: "/", params: { from: "emha:customers:customer:abc", customer: "abc" } }, ...over });

test("lifecycleHref: App-Adresse + Pfad + Abfrage, ohne App kein Link", () => {
  const ui = load();
  assert.equal(ui.lifecycleHref({ app: "know", path: "/", params: { customer: "abc", from: "emha:x" } }), "https://know.example.test/?customer=abc&from=emha%3Ax");
  assert.equal(ui.lifecycleHref({ app: "tickets", path: "/#/contracts", params: { customer: "abc" } }), "https://tickets.example.test/#/contracts?customer=abc");
  assert.equal(ui.lifecycleHref({ app: "nirgends", path: "/" }), null);
  assert.equal(ui.lifecycleHref({ local: "edit" }), null);
});

test("Schrittzeile: Zustand als Zeichen + Wort, passende Knöpfe, kein style=", () => {
  const ui = load();
  const html = ui.onboardingTableHtml({ steps: [
    STEP(),
    STEP({ key: "portal", mode: "run", label: "Portal", link: { local: "portal" } }),
    STEP({ key: "doku", mode: "check", required: true, skippable: false, state: "done", stateWord: "erledigt", sign: "✓", detail: "In doku vorhanden" }),
  ] }, true);
  assert.match(html, /class="data-table/);
  assert.match(html, /– offen/);
  assert.match(html, /✓ erledigt/);
  assert.match(html, /href="https:\/\/know\.example\.test\/\?from=/);
  assert.match(html, /data-onb-mark="wissen" data-state="done">Abhaken/);
  assert.match(html, /data-onb-mark="wissen" data-state="skipped">Überspringen/);
  assert.match(html, /data-onb-run="portal">Ausführen/);
  assert.ok(!/data-onb-mark="doku"/.test(html), "Prüfschritte werden nicht abgehakt");
  assert.ok(!/style=/.test(html));
});

test("ohne Recht keine Knöpfe", () => {
  const ui = load({ canEdit: false });
  const html = ui.onboardingTableHtml({ steps: [STEP()] }, false);
  assert.ok(!/<button/.test(html) && !/Öffnen/.test(html));
});

test("Export-Inhalt: je App Zeichen + Name", () => {
  const ui = load();
  const html = ui.exportAppsHtml([{ app: "tickets", status: "ok", zustand: "✓ enthalten" }, { app: "know", status: "fehler", reason: "Zeitüberschreitung" }, { app: "share", status: "leer" }]);
  assert.match(html, /✓ tickets/);
  assert.match(html, /✕ know/);
  assert.match(html, /– share/);
  assert.match(html, /Zeitüberschreitung/);
});
