// Tests für lib/completeness.js — reine Bewertungsfunktion, läuft ohne TEST_DB (siehe Kommentar am
// Kopf der Implementierung). Deckt die drei im Task-Brief verlangten Fälle ab (leer → 0, vollständig
// → 100, eine 89-%-Quote → Prüfung nicht ok) sowie die Sonderfälle, die die Spec ausdrücklich nennt:
// „alle Standorte" statt Durchschnitt, `n=0` bei Quoten, nie werfen bei fehlenden Feldern.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { assess } = require("./completeness");

// Ein Standort, der jede Prüfung erfüllt — Ausgangspunkt für den "vollständiger Kunde"-Fall unten.
function completeLocation(overrides) {
  return Object.assign(
    {
      id: 1,
      name: "Hauptsitz",
      has_ip_range: true,
      has_gateway: true,
      has_dns: true,
      has_domain: true,
      has_domain_admin: true,
      has_backup: true,
    },
    overrides
  );
}

function completeFacts(overrides) {
  return Object.assign(
    {
      locations: [completeLocation()],
      providers: 1,
      devices: 10,
      devices_with_location: 10,
      devices_with_ip: 10,
      users: 3,
      licenses: 5,
      licenses_with_expiry: 5,
      documents: 2,
      racks: 1,
      has_contacts: true,
      overdue: 0,
    },
    overrides
  );
}

test("leerer Kunde (keine Fakten) → Score 0, jede Prüfung nicht ok", () => {
  const result = assess({});
  assert.equal(result.score, 0);
  assert.ok(result.checks.length > 0);
  for (const check of result.checks) {
    assert.equal(check.ok, false, `Prüfung "${check.key}" sollte bei leerem Kunden nicht ok sein`);
  }
});

test("assess(undefined) wirft nicht und liefert denselben Score-0-Zustand wie ein leeres Objekt", () => {
  const result = assess(undefined);
  assert.equal(result.score, 0);
});

test("vollständiger Kunde → Score 100, jede Prüfung ok", () => {
  const result = assess(completeFacts());
  assert.equal(result.score, 100);
  for (const check of result.checks) {
    assert.equal(check.ok, true, `Prüfung "${check.key}" sollte bei vollständigem Kunden ok sein`);
  }
  // Die Gewichte müssen sich zu 100 aufsummieren, sonst wäre "100 %" kein erreichbarer Wert.
  const totalWeight = result.checks.reduce((sum, c) => sum + c.weight, 0);
  assert.equal(totalWeight, 100);
});

test("Quote 89 % (Standort-Zuordnung, Schwelle 90 %) → Prüfung nicht ok", () => {
  const facts = completeFacts({ devices: 100, devices_with_location: 89, devices_with_ip: 90 });
  const result = assess(facts);
  const check = result.checks.find((c) => c.key === "devices-location");
  assert.ok(check, "Prüfung 'devices-location' fehlt");
  assert.equal(check.ok, false);
  // Score sinkt entsprechend um das Gewicht dieser einen Prüfung.
  assert.equal(result.score, 100 - check.weight);
});

test("Quote genau auf der Schwelle (90 %) → Prüfung ok", () => {
  const facts = completeFacts({ devices: 100, devices_with_location: 90 });
  const result = assess(facts);
  const check = result.checks.find((c) => c.key === "devices-location");
  assert.equal(check.ok, true);
});

test("Standort-Prüfung: ein unvollständiger Standort unter mehreren reißt die Prüfung, wird nicht verrechnet", () => {
  const facts = completeFacts({
    locations: [completeLocation({ id: 1 }), completeLocation({ id: 2, has_dns: false })],
  });
  const result = assess(facts);
  const check = result.checks.find((c) => c.key === "network-basics");
  assert.equal(check.ok, false);
});

test("Quoten-Prüfung bei n=0 (keine Geräte) → nicht ok, mit Hinweis 'noch keine Geräte'", () => {
  const facts = completeFacts({ devices: 0, devices_with_location: 0, devices_with_ip: 0 });
  const result = assess(facts);
  const locationCheck = result.checks.find((c) => c.key === "devices-location");
  const ipCheck = result.checks.find((c) => c.key === "devices-ip");
  assert.equal(locationCheck.ok, false);
  assert.equal(locationCheck.hint, "noch keine Geräte");
  assert.equal(ipCheck.ok, false);
  assert.equal(ipCheck.hint, "noch keine Geräte");
});

test("Lizenz-Quote bei n=0 (keine Lizenzen) → nicht ok, eigener Hinweis", () => {
  const facts = completeFacts({ licenses: 0, licenses_with_expiry: 0 });
  const result = assess(facts);
  const check = result.checks.find((c) => c.key === "licenses-expiry");
  assert.equal(check.ok, false);
  assert.equal(check.hint, "noch keine Lizenzen");
});

test("fehlende/teilweise Fakten werfen nie, unbekannte Felder werden wie 0/false behandelt", () => {
  assert.doesNotThrow(() => assess({ locations: null }));
  assert.doesNotThrow(() => assess({ devices: "keine-zahl" }));
  assert.doesNotThrow(() => assess({ locations: [{}] }));
  const result = assess({ locations: [{}], devices: undefined, has_contacts: undefined });
  assert.equal(typeof result.score, "number");
  assert.ok(!Number.isNaN(result.score));
});

test("überfällige Fristen bei sonst vollständigem Kunden → Prüfung nicht ok", () => {
  const facts = completeFacts({ overdue: 2 });
  const result = assess(facts);
  const check = result.checks.find((c) => c.key === "overdue");
  assert.equal(check.ok, false);
});

test("keine überfälligen Fristen bei einem komplett leeren Kunden zählt nicht als 'erledigt'", () => {
  // Ohne diese Ausnahme würde ein brandneuer, unbearbeiteter Kunde allein durch Abwesenheit von
  // Fristen Punkte geschenkt bekommen — geprüft hier isoliert, der "leere Kunde"-Test oben deckt es
  // nur indirekt über den Gesamt-Score ab.
  const result = assess({ overdue: 0 });
  const check = result.checks.find((c) => c.key === "overdue");
  assert.equal(check.ok, false);
});

test("jede Prüfung hat key, label, ok, weight, hint, tab", () => {
  const result = assess(completeFacts());
  for (const check of result.checks) {
    assert.equal(typeof check.key, "string");
    assert.equal(typeof check.label, "string");
    assert.equal(typeof check.ok, "boolean");
    assert.equal(typeof check.weight, "number");
    assert.equal(typeof check.hint, "string");
    assert.equal(typeof check.tab, "string");
  }
});

// Die sechs it-doku-Reiter, auf die eine Prüfung verlinken darf (Fix round 1, Review-Vorgabe) —
// jeder abweichende Wert wäre ein toter Link auf dem Kunden-Dashboard.
const VALID_TABS = ["network-overview", "general-devices", "users", "access-credentials", "licenses", "documents"];

test("jede Prüfung verlinkt auf einen der sechs bekannten it-doku-Reiter", () => {
  const result = assess(completeFacts());
  for (const check of result.checks) {
    assert.ok(VALID_TABS.includes(check.tab), `Prüfung "${check.key}" hat unbekanntes tab "${check.tab}"`);
  }
});

test("Score ist immer eine ganze Zahl zwischen 0 und 100", () => {
  const facts = completeFacts({ devices: 7, devices_with_location: 5, devices_with_ip: 3 });
  const result = assess(facts);
  assert.ok(Number.isInteger(result.score));
  assert.ok(result.score >= 0 && result.score <= 100);
});

test("TX-05: Schrankgeräte ohne Doku-Datensatz zählen als Geräte; die Quoten sagen ehrlich, was fehlt", () => {
  const ohne = assess(completeFacts({ devices: 0, devices_with_location: 0, devices_with_ip: 0, rack_only_devices: 0 }));
  assert.equal(ohne.checks.find((c) => c.key === "devices").ok, false);
  assert.equal(ohne.checks.find((c) => c.key === "devices-location").hint, "noch keine Geräte");
  const mit = assess(completeFacts({ devices: 0, devices_with_location: 0, devices_with_ip: 0, rack_only_devices: 2 }));
  assert.equal(mit.checks.find((c) => c.key === "devices").ok, true, "zwei Schrankgeräte sind Geräte");
  assert.ok(mit.score > ohne.score);
  for (const key of ["devices-location", "devices-ip"]) {
    const c = mit.checks.find((x) => x.key === key);
    assert.equal(c.ok, false);
    assert.match(c.hint, /^2 Schrankgeräte sind vorhanden, aber noch nicht als Gerät übernommen$/);
    assert.doesNotMatch(c.hint, /noch keine Geräte/);
  }
  assert.match(assess(completeFacts({ devices: 0, rack_only_devices: 1 })).checks.find((c) => c.key === "devices-ip").hint, /^1 Schrankgerät ist vorhanden/);
  // ein leerer Kunde mit nur einem Schrankgerät hat „etwas erfasst“: die Frist-Prüfung bleibt nicht geschenkt
  const nurRack = assess({ rack_only_devices: 1 });
  assert.equal(nurRack.checks.find((c) => c.key === "overdue").ok, true);
});
