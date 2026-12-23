// work-shell-map.js — reine Logik der Arbeitsfläche (Ninja-Rahmen Welle 1, 2026-09-30): volle Breite je
// Adresse, aktiver Eintrag der Seitenleiste, Verlauf, Stern, Einträge je Recht.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const M = require("./public/work-shell-map.js");

test("parseHash: Pfad und Abfrage, leerer Hash ist die Startansicht", () => {
  assert.deepEqual(M.parseHash("").parts, []);
  assert.deepEqual(M.parseHash("#/").parts, []);
  const h = M.parseHash("#/rmm/alarme?status=erledigt&schwere=critical");
  assert.deepEqual(h.parts, ["rmm", "alarme"]);
  assert.equal(h.query.get("status"), "erledigt");
});

test("isWorkRoute: volle Breite für RMM und alles unter einem Kunden, sonst wie bisher", () => {
  for (const h of ["#/rmm", "#/rmm/geraete", "#/rmm/alarme?status=erledigt", "#/rmm/konfiguration", "#/rmm/vorfaelle/12",
    "#/kunden/33", "#/kunden/33/geraete", "#/kunden/33/geraete/513", "#/kunden/33/it-doku?tab=netzwerk", "#/kunden/33/dokumente/4"]) {
    assert.equal(M.isWorkRoute(h), true, h);
  }
  for (const h of ["", "#/", "#/kunden", "#/fristen", "#/einstellungen/vorlagen", "#/verlauf", "#/suche", "#/kunden/abc", "#/unbekannt"]) {
    assert.equal(M.isWorkRoute(h), false, h);
  }
});

test("activeNav: Dashboard, Geräte, Alarme, Kunden, Konfiguration, Datenpflege — exakt oder darunter", () => {
  const cases = [
    ["#/rmm", "dashboard", true],
    ["#/rmm?ansicht=kunden", "dashboard", true],
    ["#/rmm?ansicht=geraete", "geraete", true],
    ["#/rmm/geraete", "geraete", true],
    ["#/rmm/kunden", "dashboard", false],
    ["#/rmm/patching", "dashboard", false],
    ["#/rmm/aktivitaeten", "dashboard", false],
    ["#/rmm/alarme", "alarme", true],
    ["#/rmm/alarme?ansicht=vorfaelle", "alarme", true],
    ["#/rmm/vorfaelle/3", "alarme", false],
    // Inventar-Abgleich (Paket P6): eigener Eintrag, nicht „Konfiguration“
    ["#/rmm/abgleich", "abgleich", true],
    ["#/rmm/abgleich?reiter=konflikte&kunde=3", "abgleich", true],
    ["#/rmm/konfiguration", "konfiguration", true],
    ["#/rmm/checks", "konfiguration", false],
    ["#/rmm/richtlinien", "konfiguration", false],
    // Dashboard-Reiter Software = #/rmm/programme; #/rmm/software bleibt der Softwarekatalog der Konfiguration
    ["#/rmm/programme", "dashboard", false],
    ["#/rmm/software", "konfiguration", false],
    ["", "kunden", true],
    ["#/", "kunden", true],
    ["#/kunden", "kunden", true],
    ["#/kunden/33", "kunden", false],
    ["#/kunden/33/geraete/513", "kunden", false],
    ["#/fristen", "fristen", true],
    ["#/verlauf", "verlauf", true],
    ["#/verlauf/7", "verlauf", false],
    ["#/einstellungen", "einstellungen", true],
    ["#/einstellungen/vorlagen", "einstellungen", false],
  ];
  for (const [hash, key, exact] of cases) assert.deepEqual(M.activeNav(hash), { key, exact }, hash);
  // Schrank und Raum gehören zu einem Kunden (seit 2026-12-23): die Leiste zeigt, wo man ist.
  assert.deepEqual(M.activeNav("#/schrank/7"), { key: "kunden", exact: false });
  assert.deepEqual(M.activeNav("#/raum/3?seite=hinten"), { key: "kunden", exact: false });
  assert.equal(M.activeNav("#/gibt-es-nicht").key, null);
});

test("historyTarget: Gerät, Kunde, Schrank oder Raum, sonst nichts", () => {
  assert.deepEqual(M.historyTarget("#/schrank/32"), { kind: "rack", ref: "32" });
  assert.deepEqual(M.historyTarget("#/schrank/32?neben=33&modus=patchen"), { kind: "rack", ref: "32" });
  assert.deepEqual(M.historyTarget("#/raum/3"), { kind: "room", ref: "3" });
  assert.deepEqual(M.historyTarget("#/kunden/33"), { kind: "customer", ref: "33" });
  assert.deepEqual(M.historyTarget("#/kunden/33/it-doku?tab=netzwerk"), { kind: "customer", ref: "33" });
  assert.deepEqual(M.historyTarget("#/kunden/33/geraete"), { kind: "customer", ref: "33" });
  assert.deepEqual(M.historyTarget("#/kunden/33/geraete/513"), { kind: "device", ref: "33:513" });
  // Schlüssel wie in der Adresse: Agent ohne Gerät = agent-<id>; die Kurzform a<id> wird vereinheitlicht
  assert.deepEqual(M.historyTarget("#/kunden/33/geraete/agent-12/details"), { kind: "device", ref: "33:agent-12" });
  assert.deepEqual(M.historyTarget("#/kunden/33/geraete/a12"), { kind: "device", ref: "33:agent-12" });
  assert.deepEqual(M.historyTarget("#/kunden/33/geraete/r7"), { kind: "device", ref: "33:r7" });
  // Bericht ist keine Geräteadresse: der Kunde zählt
  assert.deepEqual(M.historyTarget("#/kunden/33/geraete/bericht"), { kind: "customer", ref: "33" });
  for (const h of ["#/rmm", "#/kunden", "#/", "", "#/fristen", "#/verlauf/7", "#/einstellungen", "#/kunden/33/abbau", "#/kunden/0", "#/kunden/abc", "#/schrank/0", "#/schrank/abc", "#/raum"]) {
    assert.equal(M.historyTarget(h), null, h);
  }
});

test("parseFav: customer:<id>, device:<kunde>:<schlüssel>, rack:<id> und room:<id>", () => {
  assert.deepEqual(M.parseFav("rack:32"), { kind: "rack", ref: "32", key: "rack:32" });
  assert.deepEqual(M.parseFav("room:3"), { kind: "room", ref: "3", key: "room:3" });
  for (const bad of ["rack:0", "rack:", "rack:1:2", "raum:3"]) assert.equal(M.parseFav(bad), null, bad);
  assert.deepEqual(M.parseFav("customer:33"), { kind: "customer", ref: "33", key: "customer:33" });
  assert.deepEqual(M.parseFav("device:33:513"), { kind: "device", ref: "33:513", key: "device:33:513" });
  assert.deepEqual(M.parseFav("device:33:a12"), { kind: "device", ref: "33:agent-12", key: "device:33:agent-12" });
  assert.deepEqual(M.parseFav("device:33:agent-12"), { kind: "device", ref: "33:agent-12", key: "device:33:agent-12" });
  assert.deepEqual(M.parseFav("device:33:r7"), { kind: "device", ref: "33:r7", key: "device:33:r7" });
  for (const bad of ["", "customer:", "customer:abc", "customer:0", "device:513", "device:33:", "device:33:x9", "device:33:513:1", "kunde:33", null, undefined, "customer:33 ", "customer:1234567890"]) {
    // Leerraum außen wird toleriert, alles andere abgelehnt
    if (bad === "customer:33 ") assert.notEqual(M.parseFav(bad), null);
    else assert.equal(M.parseFav(bad), null, String(bad));
  }
  assert.equal(M.favKey({ kind: "device", ref: "33:513" }), "device:33:513");
});

test("navModel: mit RMM-Recht alle Einträge, ohne nur Kunden und Fristen", () => {
  const full = M.navModel({ can: (p) => p === "rmm.view", hash: "#/rmm/alarme", alerts: 11 });
  assert.deepEqual(full.main.map((i) => i.key), ["dashboard", "geraete", "alarme", "abgleich", "kunden", "fristen", "konfiguration"]);
  assert.deepEqual(full.bottom.map((i) => i.key), ["verlauf", "einstellungen"]);
  assert.deepEqual(full.main.find((i) => i.key === "alarme"), { key: "alarme", label: "Alarme", href: "#/rmm/alarme", icon: "alert", current: "page", count: 11 });
  assert.equal(full.main.filter((i) => i.current).length, 1);
  // Neue Adressen (Vertrag): Links zeigen auf die neuen Pfade
  assert.equal(full.main.find((i) => i.key === "geraete").href, "#/rmm/geraete");
  const none = M.navModel({ can: () => false, hash: "#/kunden/5", alerts: 4 });
  assert.deepEqual(none.main.map((i) => i.key), ["kunden", "fristen"]);
  assert.equal(none.main.find((i) => i.key === "kunden").current, "true");
  assert.deepEqual(none.bottom.map((i) => i.key), ["verlauf", "einstellungen"]);
  // keine Zahl ohne Wert oder bei null
  assert.equal(M.navModel({ can: () => true, hash: "#/rmm", alerts: null }).main.find((i) => i.key === "alarme").count, 0);
  assert.equal(M.navModel({ can: () => true, hash: "#/rmm", alerts: 0 }).main.find((i) => i.key === "alarme").count, 0);
  assert.equal(M.navModel({ can: undefined, hash: "#/rmm" }).main.length, 2);
});

test("countLabel: bis 99 wörtlich, darüber 99+", () => {
  assert.equal(M.countLabel(7), "7");
  assert.equal(M.countLabel(99), "99");
  assert.equal(M.countLabel(100), "99+");
});

test("isWorkRoute: Raum und Schrank nutzen die ganze Breite, allein wie nebeneinander", () => {
  for (const h of ["#/raum/1", "#/schrank/10", "#/schrank/10?seite=hinten", "#/schrank/10?neben=11", "#/schrank/10?neben=11,12&modus=patchen"]) {
    assert.equal(M.isWorkRoute(h), true, h);
  }
});
