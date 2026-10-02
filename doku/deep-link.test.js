// deep-link.test.js — die Deep-Link-Konvention der Ops-Console (`?customer=<zentrale uuid>`,
// Vertrag Punkt 4 / Architektur Z5), geprüft ohne Browser.
//
// Läuft ungated bei jedem `node --test` (auch im nackten node:20-alpine ohne node_modules):
// public/deep-link.js hat keine Abhängigkeit, kein DOM und keinen Zustand — genau deshalb liegt
// die Auswertung dort und nicht als Block in public/app.js.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  planDeepLink,
  looksLikeUuid,
  readCustomerParam,
  readDeviceParam,
  CUSTOMER_CONTEXT_ROUTES,
} = require("./public/deep-link");

const UUID = "0f9a1c2d-3e4b-4a5c-8d9e-0a1b2c3d4e5f";

test("looksLikeUuid: nur echte uuids, keine Zahl und kein Freitext", () => {
  assert.equal(looksLikeUuid(UUID), true);
  assert.equal(looksLikeUuid(UUID.toUpperCase()), true);
  assert.equal(looksLikeUuid("12"), false);
  assert.equal(looksLikeUuid("Musterfirma GmbH"), false);
  assert.equal(looksLikeUuid(""), false);
  assert.equal(looksLikeUuid(null), false);
});

test("readCustomerParam: echte Query gewinnt vor der Query hinter dem Hash", () => {
  assert.equal(readCustomerParam("?customer=aus-search", "customer=aus-hash"), "aus-search");
  assert.equal(readCustomerParam("", "customer=aus-hash"), "aus-hash");
  assert.equal(readCustomerParam("", ""), "");
});

test("planDeepLink: ohne customer-Parameter passiert nichts", () => {
  assert.deepEqual(planDeepLink("/kunden/5", "", ""), { kind: "none" });
});

test("planDeepLink: Kontextroute mit uuid wird aufgelöst", () => {
  const plan = planDeepLink("/geraete", `?customer=${UUID}`, "");
  assert.equal(plan.kind, "resolve");
  assert.equal(plan.centralId, UUID);
  assert.equal(plan.toHash(42), "/kunden/42/geraete");
});

test("planDeepLink: /zugangsdaten öffnet den vorhandenen Reiter der IT-Dokumentation", () => {
  const plan = planDeepLink("/zugangsdaten", `?customer=${UUID}`, "");
  assert.equal(plan.kind, "resolve");
  // Keine neue Ansicht: der Kundenchip der Console landet auf der Ansicht, die es schon gibt.
  assert.equal(plan.toHash(7), "/kunden/7/it-doku?tab=access-credentials");
});

test("planDeepLink: /ablauf behält die bestehende kunde=-Form (Z5: `kunde=` bleibt)", () => {
  // Navigations-Umbau: Abläufe liegen unter Datenpflege › Fristen (kunde= bleibt).
  assert.equal(planDeepLink("/ablauf", `?customer=${UUID}`, "").toHash(9), "/datenpflege/fristen?kunde=9");
});

test("planDeepLink: uuid an einer Route mit Kunde im Pfad merkt nur den Kontext", () => {
  const plan = planDeepLink("/kunden/5/geraete", `?customer=${UUID}`, "");
  assert.equal(plan.kind, "context");
  assert.equal(plan.centralId, UUID);
});

test("planDeepLink: eine reine Zahl ist eine LOKALE id und wird nicht zentral aufgelöst", () => {
  // Alte Links anderer Apps tragen `?customer=<lokale id>`. Sie als zentrale ID zu deuten würde
  // in doku auf einen fremden Kunden zeigen — deshalb ausdrücklich ignoriert, nicht geraten.
  const plan = planDeepLink("/geraete", "?customer=12", "");
  assert.equal(plan.kind, "none");
  assert.equal(plan.ignored, "12");
});

test("planDeepLink: uuid auch aus der Query hinter dem Hash", () => {
  const plan = planDeepLink("/dokumente", "", `customer=${UUID}`);
  assert.equal(plan.kind, "resolve");
  assert.equal(plan.toHash(3), "/kunden/3/it-doku?tab=dokumente");
});

test("readDeviceParam: wie readCustomerParam, aber für `device`", () => {
  assert.equal(readDeviceParam("?device=7", "device=9"), "7");
  assert.equal(readDeviceParam("", "device=9"), "9");
  assert.equal(readDeviceParam("", ""), "");
});

test("planDeepLink: /geraet öffnet die Geräteakte (Paket T 2026-09-24, labels' 'Aus doku übernehmen')", () => {
  const plan = planDeepLink("/geraet", `?customer=${UUID}&device=g123`, "");
  assert.equal(plan.kind, "resolve");
  assert.equal(plan.deviceId, "g123");
  assert.equal(plan.toHash(9, plan.deviceId), "/kunden/9/geraete/123");
});

test("planDeepLink: /geraet mit einer nackten Zahl bleibt rückwärtskompatibel als g<id>", () => {
  const plan = planDeepLink("/geraet", `?customer=${UUID}&device=123`, "");
  assert.equal(plan.deviceId, "123");
  assert.equal(plan.toHash(9, plan.deviceId), "/kunden/9/geraete/123");
});

test("planDeepLink: /geraet mit r<id> (Schrankgerät) bleibt r<id>", () => {
  const plan = planDeepLink("/geraet", `?customer=${UUID}&device=r5`, "");
  assert.equal(plan.toHash(9, plan.deviceId), "/kunden/9/geraete/r5");
});

test("planDeepLink: /geraet ohne device-Parameter öffnet die Geräteliste des Kunden", () => {
  const plan = planDeepLink("/geraet", `?customer=${UUID}`, "");
  assert.equal(plan.deviceId, "");
  assert.equal(plan.toHash(9, plan.deviceId), "/kunden/9/geraete");
});

test("Jede Kontextroute liefert einen Hash, der mit / beginnt", () => {
  for (const [name, fn] of Object.entries(CUSTOMER_CONTEXT_ROUTES)) {
    assert.ok(name.startsWith("/"), `Routenname ${name} beginnt nicht mit /`);
    assert.ok(fn(1).startsWith("/"), `Ziel von ${name} beginnt nicht mit /`);
  }
});

test("planDeepLink: leerer Hash (Reiter „Dokumentation“ der Kundenleiste) öffnet den Kunden", () => {
  const plan = planDeepLink("/", `?customer=${UUID}`, "");
  assert.equal(plan.kind, "resolve");
  assert.equal(plan.toHash(9, plan.deviceId), "/kunden/9");
});

test("planDeepLink: /agent-installieren führt zur Karte Installation (Einrichtung in der Kundenakte, P13)", () => {
  const plan = planDeepLink("/agent-installieren", `?customer=${UUID}`, "");
  assert.equal(plan.kind, "resolve");
  assert.equal(plan.toHash(7), "/kunden/7/rmm?abschnitt=installation");
});

test("planDeepLink: /fernsteuerung führt auf die Geräteliste mit genau den betroffenen Geräten (Attention, Nachbesserung Welle G)", () => {
  const plan = planDeepLink("/fernsteuerung", `?customer=${UUID}`, "");
  assert.equal(plan.kind, "resolve");
  assert.equal(plan.toHash(7), "/kunden/7/geraete?filter=fernsteuerung");
});

test("planDeepLink: /ohne-geraet führt auf die Agenten ohne Geräteeintrag (dieselbe Attention, wenn nur solche betroffen sind; Welle J)", () => {
  const plan = planDeepLink("/ohne-geraet", `?customer=${UUID}`, "");
  assert.equal(plan.kind, "resolve");
  assert.equal(plan.toHash(7), "/kunden/7/geraete?filter=ohne-geraet");
});

test("planDeepLink: /grundschutz führt zum Abschnitt Grundschutz der RMM-Einstellungen (Kachel, Attention, Paket G2)", () => {
  const plan = planDeepLink("/grundschutz", `?customer=${UUID}`, "");
  assert.equal(plan.kind, "resolve");
  assert.equal(plan.toHash(7), "/kunden/7/rmm?abschnitt=grundschutz");
});
