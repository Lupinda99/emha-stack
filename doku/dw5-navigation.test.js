"use strict";
// Design-Welle 5, doku: Navigation des RMM-Lagebilds (DK-01, TX-08) und der Kundenseite (DK-08, DK-09).
// Läuft rein im vm-Kontext, ohne Browser und ohne Datenbank.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { withPageHead } = require("./test/head-env");
const nav = require("./public/nav-map.js");
const M = require("./public/work-shell-map.js");

const escapeHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function fleet() {
  const ctx = { escapeHtml, can: () => true, window: { location: { hash: "#/rmm" } }, stackIcon: require("./test/stack-icon-stub.js"), view: {} };
  withPageHead(ctx);
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "public", "rmm-fleet-ui.js"), "utf8"), ctx, { filename: "rmm-fleet-ui.js" });
  return ctx;
}

test("DK-01: die Reiterzeile des RMM-Lagebilds hat keine Reiter Kunden, Geräte und Alarme mehr (die stehen in der Seitenleiste)", () => {
  const f = fleet();
  const html = f.rmmTabsHtml("lagebild");
  const keys = [...html.matchAll(/data-rmm-tab="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(keys, ["lagebild", "patching", "programme", "aktivitaeten", "berichte"]);
  assert.doesNotMatch(html, /tab-count/, "keine Zahlen an den Reitern (die Alarmzahl steht in der Seitenleiste)");
  const sidebar = M.navModel({ can: () => true, hash: "#/rmm", alerts: 3 }).main.map((i) => i.href);
  for (const must of ["#/rmm/geraete", "#/rmm/alarme"]) assert.ok(sidebar.includes(must), `${must} bleibt in der Seitenleiste`);
});

test("DK-01: Kunden, Geräte und Alarme behalten ihre Adresse und bekommen einen Kopf ohne „Dashboard“", () => {
  const f = fleet();
  for (const [key, label, href] of [["kunden", "Kunden mit Agent", "#/rmm/kunden"], ["geraete", "Geräte", "#/rmm/geraete"], ["alarme", "Alarme", "#/rmm/alarme"]]) {
    const html = f.rmmDashHead(key, {});
    assert.match(html, new RegExp(`<h1[^>]*>${label}</h1>`), key);
    assert.doesNotMatch(html, /Dashboard/, key);
    assert.ok(!f.rmmTabsHtml(key).includes(`data-rmm-tab="${key}"`));
    assert.equal(nav.rmmLockTitle(["rmm", href.split("/")[2]]), label === "Geräte" ? "Geräte" : label);
  }
  // Unterseite (Vorfall) hängt unter Alarme, nicht unter einem Reiter, der es nicht mehr gibt
  const vorfall = f.rmmDashHead("alarme", { title: "Vorfälle", tail: ["Vorfälle"] });
  assert.match(vorfall, /<a href="#\/rmm">RMM<\/a>[^]*<a href="#\/rmm\/alarme">Alarme<\/a>[^]*aria-current="page">Vorfälle/);
});

test("DK-01: der Überblick heißt RMM-Lagebild, die Seitenleiste führt ihn unter demselben Namen; die Kundentabelle bleibt über den Überblick erreichbar", () => {
  const f = fleet();
  assert.match(f.rmmDashHead("lagebild", {}), /<h1[^>]*>RMM-Lagebild<\/h1>/);
  const side = M.navModel({ can: () => true, hash: "#/rmm", alerts: 0 });
  assert.equal(side.main.find((i) => i.key === "dashboard").label, "RMM-Lagebild");
  // aktive Markierung: die Seite „Kunden mit Agent“ gehört zum Lagebild
  assert.equal(M.activeNav("#/rmm/kunden").key, "dashboard");
  const src = fs.readFileSync(path.join(__dirname, "public", "rmm-dashboard-ui.js"), "utf8");
  assert.match(src, /class="card-foot[^"]*"><a href="#\/rmm\/kunden">Alle Zahlen je Kunde nebeneinander<\/a>/, "als Link erkennbar, nicht als Zeilenname");
});

test("TX-08/DK-08: zwei verschiedene Ziele heißen verschieden – „RMM für diesen Kunden“ (je Kunde) und „RMM-Einstellungen (alle Kunden)“ (Seitenleiste)", () => {
  const side = M.navModel({ can: () => true, hash: "#/rmm", alerts: 0 });
  assert.equal(side.main.find((i) => i.key === "konfiguration").label, "RMM-Einstellungen (alle Kunden)");
  assert.equal(nav.CUSTOMER_PAGES.find((p) => p.key === "rmm").label, "RMM für diesen Kunden");
  assert.equal(nav.rmmLockTitle(["kunden", "33", "rmm"]), "RMM für diesen Kunden");
  const tabs = fs.readFileSync(path.join(__dirname, "public", "customer-tabs-ui.js"), "utf8");
  assert.match(tabs, /label: "RMM für diesen Kunden", href: `#\/kunden\/\$\{id\}\/rmm`/);
  assert.doesNotMatch(tabs, /label: "RMM-Einstellungen"/);
  const admin = fs.readFileSync(path.join(__dirname, "public", "rmm-admin-ui.js"), "utf8");
  assert.match(admin, /customerSlotHtml\(\{ title: "RMM für diesen Kunden"/);
});

test("DK-09: Zugänge sind ein eigener Kundenreiter nach Geräte; jede alte Adresse führt dorthin (nichts geht verloren)", () => {
  assert.deepEqual(nav.CUSTOMER_TABS.map((t) => t.key).slice(0, 3), ["ueberblick", "geraete", "zugaenge"]);
  assert.equal(nav.customerTabHref(7, "zugaenge"), "#/kunden/7/zugaenge");
  assert.ok(!nav.IT_DOKU_SECTIONS.includes("zugaenge"), "kein IT-Doku-Unterreiter mehr");
  const r = nav.legacyRedirect;
  assert.equal(r("/kunden/7/it-doku?tab=access-credentials"), "/kunden/7/zugaenge");
  assert.equal(r("/kunden/7/it-doku?tab=zugaenge"), "/kunden/7/zugaenge");
  assert.equal(r("/kunden/7/it-doku?tab=providers"), "/kunden/7/zugaenge");
  assert.equal(r("/kunden/7/it-doku?tab=access-credentials&open=12"), "/kunden/7/zugaenge?open=12", "Deep-Link auf einen Zugang bleibt erhalten");
  assert.equal(r("/kunden/7/zugangsdaten"), "/kunden/7/zugaenge");
  assert.equal(r("/kunden/7/zugaenge"), null, "keine Schleife");
  // andere IT-Doku-Reiter bleiben unberührt
  assert.equal(r("/kunden/7/it-doku?tab=users"), null);
  assert.equal(r("/kunden/7/it-doku"), null);
  // Weiterhin: das Vorbild general-devices
  assert.equal(r("/kunden/7/it-doku?tab=general-devices&open=4"), "/kunden/7/geraete/4");
});

test("DK-09: IT-Doku zeigt keinen Zugänge-Unterreiter mehr, die Route und die Verbindung von Reifegrad und Server zeigen auf die neue Adresse", () => {
  const tabs = fs.readFileSync(path.join(__dirname, "public", "app-itdoku-tabs.js"), "utf8");
  assert.doesNotMatch(tabs, /key: "access-credentials", label: "Zugänge"/);
  const it = fs.readFileSync(path.join(__dirname, "public", "app-itdoku.js"), "utf8");
  assert.doesNotMatch(it, /itdoku-tabs/, "keine zweite Reiterreihe mehr");
  assert.match(it, /async function renderCustomerAccess\(customerId, openId\)/);
  const app = require("./test/app-source").appSource();
  assert.match(app, /parts\[2\] === "zugaenge"\)\s*return dispatchRoute\(withCustomerTabs\(parts\[1\], "zugaenge", renderCustomerAccess/);
  const overview = fs.readFileSync(path.join(__dirname, "public", "customer-overview-ui.js"), "utf8");
  assert.match(overview, /c\.tab === "access-credentials" \? `#\/kunden\/\$\{encodeURIComponent\(customerId\)\}\/zugaenge`/);
  const assets = require("./assets");
  assert.equal(assets.relationHref("credential", 5, 2), "#/kunden/2/zugaenge");
});
