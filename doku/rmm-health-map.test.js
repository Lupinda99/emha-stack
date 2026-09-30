"use strict";

// Katalog der Gerätegesundheit (public/rmm-health-map.js): Schlüssel, Gruppen und Ziele der Zahlen.
const test = require("node:test");
const assert = require("node:assert");
const M = require("./public/rmm-health-map");

test("Schlüssel eindeutig, jede Zeile in einer bekannten Gruppe, jede Art bekannt", () => {
  const keys = M.ROWS.map((r) => r.key);
  assert.equal(new Set(keys).size, keys.length);
  const groups = new Set(M.GROUPS.map((g) => g.key));
  for (const r of M.ROWS) {
    assert.ok(groups.has(r.group), r.key);
    assert.ok(["device", "alerts", "agents", "customers", "config"].includes(r.kind), r.key);
    assert.ok(r.label, r.key);
  }
  assert.deepStrictEqual(M.GROUPS.map((g) => g.title), ["Fehlerhaft", "Erfordert Aufmerksamkeit", "Routine", "Bestand"]);
});

test("Zeilen je Bereich: Konfiguration nur global, Überwachungen nur, wenn es sie gibt", () => {
  const glob = M.rowsFor("global").map((r) => r.key);
  const cust = M.rowsFor("customer").map((r) => r.key);
  assert.ok(glob.includes("checks") && glob.includes("gruppen"));
  assert.ok(!cust.includes("checks") && !cust.includes("gruppen"));
  const less = M.rowsFor("global", { backup: false, av: false, sw: false }).map((r) => r.key);
  for (const k of ["backup", "backup-warnung", "av-fehlt", "av-bedrohung", "av-veraltet", "sw-updates", "sw-fehler"]) assert.ok(!less.includes(k), k);
  assert.ok(less.includes("server-offline") && less.includes("updates"));
});

test("hrefFor: Geräteliste mit Filter, global und beim Kunden", () => {
  assert.equal(M.hrefFor("global", "av-fehlt"), "#/rmm/geraete?filter=av-fehlt");
  assert.equal(M.hrefFor("customer", "av-fehlt", { customerId: 7 }), "#/kunden/7/geraete?filter=av-fehlt");
  // Gerät × Update: die Liste dazu ist Patching (status=open ist die Zahl des Lagebilds), der Geräte-Filter bleibt gültig.
  assert.equal(M.hrefFor("global", "updates"), "#/rmm/patching?status=open");
  assert.equal(M.hrefFor("customer", "updates", { customerId: 7 }), "#/kunden/7/patching?status=open");
  assert.ok(M.isDeviceFilter("updates"));
  assert.equal(M.hrefFor("global", "neustart"), "#/rmm/geraete?filter=neustart");
  assert.equal(M.hrefFor("global", "agenten"), "#/rmm/geraete?filter=agent");
  assert.equal(M.hrefFor("customer", "online", { customerId: 7 }), "#/kunden/7/geraete?filter=online");
});

test("hrefFor: Zustandsstufen — global als ?zustand=, beim Kunden als Filter", () => {
  assert.equal(M.hrefFor("global", "kritisch"), "#/rmm/geraete?zustand=critical");
  assert.equal(M.hrefFor("global", "gesund"), "#/rmm/geraete?zustand=ok");
  assert.equal(M.hrefFor("global", "aufmerksamkeit"), "#/rmm/geraete?zustand=warning");
  assert.equal(M.hrefFor("global", "offline"), "#/rmm/geraete?zustand=offline");
  assert.equal(M.hrefFor("customer", "kritisch", { customerId: 7 }), "#/kunden/7/geraete?filter=kritisch");
});

test("hrefFor: Alarme mit Schwere, Freigaben, Kundenliste, Konfiguration", () => {
  assert.equal(M.hrefFor("global", "alarme-kritisch"), "#/rmm/alarme?schwere=critical,error");
  assert.equal(M.hrefFor("customer", "alarme-warnung", { customerId: 7 }), "#/kunden/7/alarme?schwere=warning");
  assert.equal(M.hrefFor("global", "alarme-hinweis"), "#/rmm/alarme?schwere=info");
  assert.equal(M.hrefFor("global", "freigabe"), "#/rmm/agenten");
  assert.equal(M.hrefFor("customer", "quarantaene", { customerId: 7 }), "#/kunden/7/geraete?filter=quarantaene");
  // In Quarantäne (Abnahme N2): die Agentenliste des RMM kennt keine Quarantäne-Liste, also wie „Agent ohne Gerät":
  // mehrere Kunden → Kundenliste mit Filter, einer → dessen Geräteliste mit dem Quarantäne-Filter.
  assert.equal(M.hrefFor("global", "quarantaene", { customerCount: 2 }), "#/rmm/kunden?filter=quarantaene");
  assert.equal(M.hrefFor("global", "quarantaene", { customerCount: 1, firstCustomerId: 4 }), "#/kunden/4/geraete?filter=quarantaene");
  // Kein Gerät in der globalen Liste: mehrere Kunden → Kundenliste mit Filter, einer → dessen Seite.
  assert.equal(M.hrefFor("global", "ohne-geraet", { customerCount: 3 }), "#/rmm/kunden?filter=ohne-geraet");
  assert.equal(M.hrefFor("global", "ohne-geraet", { customerCount: 1, firstCustomerId: 4 }), "#/kunden/4/geraete?filter=ohne-geraet");
  assert.equal(M.hrefFor("global", "inventar", { customerCount: 1, firstCustomerId: 4 }), "#/kunden/4/geraete");
  // Beim Kunden führt Inventar in Kunde › Geräte (Hinweisleiste), nie auf die eigene Seite (Review M3).
  assert.equal(M.hrefFor("customer", "inventar", { customerId: 7 }), "#/kunden/7/geraete");
  assert.equal(M.hrefFor("customer", "ohne-geraet", { customerId: 7 }), "#/kunden/7/geraete?filter=ohne-geraet");
  assert.equal(M.hrefFor("global", "checks", { can: () => true }), "#/rmm/checks");
  assert.equal(M.hrefFor("global", "checks", { can: () => false }), "#/rmm/konfiguration");
  assert.equal(M.hrefFor("global", "gruppen", { can: () => true }), "#/rmm/gruppen");
});

test("jede Zeile hat ein Ziel, in beiden Bereichen", () => {
  for (const scope of ["global", "customer"]) {
    for (const r of M.rowsFor(scope)) {
      const href = M.hrefFor(scope, r.key, { customerId: 3, customerCount: 2, can: () => true });
      assert.match(href, /^#\//, `${scope}:${r.key}`);
    }
  }
  for (const s of M.STATES) assert.match(M.hrefFor("global", s.key), /^#\/rmm\/geraete\?zustand=/);
});

test("Geräte-Filter: Schlüssel und Beschriftung", () => {
  for (const k of ["gesund", "kritisch", "offline", "server-offline", "backup", "av-fehlt", "updates", "sw-updates", "neustart", "wartung", "online", "freigabe", "quarantaene", "ohne-geraet"]) {
    assert.ok(M.isDeviceFilter(k), k);
    assert.ok(M.filterLabel(k), k);
  }
  for (const k of ["alarme-kritisch", "checks", "inventar", "", "agent", "irgendwas"]) assert.ok(!M.isDeviceFilter(k), k);
  assert.equal(M.filterLabel("kritisch"), "Kritisch");
  assert.equal(M.filterLabel("offline"), "Offline länger als 30 Minuten", "die Zeile der Liste nennt die Schwelle");
  assert.equal(M.filterLabel("av-fehlt"), "Ohne wirksamen Virenschutz");
  assert.deepStrictEqual(M.CUSTOMER_FILTERS, ["quarantaene", "ohne-geraet", "inventar"]);
});

test("noteFor: Einheit dort, wo die Zahl nicht die Zeilen der Liste zählt (Abnahme N3)", () => {
  // Gerät × Update: 17 Updates auf 6 Geräten — die Liste zeigt die 6 Geräte.
  assert.equal(M.noteFor("global", "sw-updates", { n: 17, devices: 6 }), "auf 6 Geräten");
  assert.equal(M.noteFor("customer", "updates", { n: 1, devices: 1 }), "auf 1 Gerät");
  assert.equal(M.noteFor("global", "sw-updates", { n: 0, devices: 0 }), "");
  // Agenten gesamt 26, die Geräteliste 25: einer hat kein Gerät.
  assert.equal(M.noteFor("global", "agenten", { agents: { service: 26, unlinked: 1 } }), "26 als Dienst, 1 ohne Gerät (nicht in der Geräteliste)");
  assert.equal(M.noteFor("customer", "agenten", { agents: { service: 15, unlinked: 1 } }), "15 als Dienst, 1 ohne Gerät", "beim Kunden ist er eine Zeile der Liste");
  assert.equal(M.noteFor("customer", "agenten", { agents: { service: 0, unlinked: 0 } }), "");
  // Zeilen, die auf eine Kundenliste führen: bei wie vielen Kunden; Inventar beim Kunden verweist auf die Hinweisleiste.
  assert.equal(M.noteFor("global", "inventar", { n: 1, customerCount: 1 }), "bei 1 Kunde");
  assert.equal(M.noteFor("global", "quarantaene", { n: 3, customerCount: 2 }), "bei 2 Kunden");
  assert.equal(M.noteFor("customer", "inventar", { n: 1 }), "Hinweisleiste über der Geräteliste");
  assert.equal(M.noteFor("customer", "quarantaene", { n: 1 }), "");
  assert.equal(M.noteFor("global", "offline", { n: 5 }), "");
  assert.equal(M.noteFor("global", "gibt-es-nicht", { n: 5 }), "");
});

test("Konfigurationszeilen: das Dashboard liefert für jede einen Wert (Abnahme M1: `groups` statt `gruppen`)", () => {
  // extra[r.key] ist die Zahl einer Zeile ohne Gerätezahl; ein falscher Schlüssel ließ „Gerätegruppen" lautlos entfallen.
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "public", "rmm-dashboard-ui.js"), "utf8");
  const extra = /const extra = [^\n]*\{([^\n]*)\} : \{\};/.exec(src);
  assert.ok(extra, "Zeile const extra = … im Dashboard");
  for (const r of M.ROWS.filter((x) => x.kind === "config")) {
    assert.match(extra[1], new RegExp(`\\b${r.key}:`), `extra.${r.key}`);
  }
});

test("Tabelle „Kunden“ (Abnahme M3): jede Zahl führt in eine Liste des Kunden, mit Schlüsseln des Katalogs", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "public", "rmm-dashboard-ui.js"), "utf8");
  const used = [...src.matchAll(/hrefOf\(c, "([a-z-]+)"\)/g)].map((m) => m[1]);
  assert.ok(used.length >= 10, `Schlüssel in der Tabelle: ${used}`);
  const known = new Set(M.ROWS.map((r) => r.key));
  for (const key of new Set(used)) {
    assert.ok(known.has(key), `Schlüssel ${key} steht im Katalog`);
    // Nie die Einstellungsseite des Kunden (#/kunden/7/rmm?abschnitt=…), sondern Geräteliste, Patching oder Alarme.
    assert.match(M.hrefFor("customer", key, { customerId: 7 }), /^#\/kunden\/7\/(geraete|patching|alarme)(\?|$)/, key);
  }
  // Die Zellen mit Zahlen lesen die Werte des Dashboards (values), nicht die Zähler der Übersicht.
  for (const k of ["offline", "alarme-kritisch", "updates", "sw-updates", "backup", "av-fehlt", "ohne-geraet"]) assert.ok(used.includes(k), `Spalte für ${k}`);
});
