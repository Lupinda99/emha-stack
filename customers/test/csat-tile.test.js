// P16 csat: die Kachel „Zufriedenheit (90 Tage)“, die tickets im Summary-Fan-out mitschickt, kommt in
// der Kundenakte unverändert an und rendert lesbar -- Durchschnitt mit deutschem Komma, Zahl UND Wort,
// bei niedrigem Schnitt mit Warnzeichen (nie nur Farbe) und in der Risikoliste des Überblicks.
// Der Kundenstamm kennt dafür keine eigene Art: es ist ein `count` mit `meta.csat`.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { sanitizeSummaryItems } = require("../lib/console/fanout");
const { cockpitRow, riskItems } = require("../public/kpi");

// So liefert tickets die Kachel (lib/csat.js summaryItem).
const OK = { kind: "count", label: "Zufriedenheit (90 Tage)", value: "4,6 von 5 · 12 Bewertungen", url: "https://tickets.example.test/#/stats?customer=c-1", meta: { csat: 4.6, ratings: 12, bad: 1, responseRate: 0.75 } };
const LOW = { kind: "count", label: "Zufriedenheit (90 Tage)", value: "2,4 von 5 · 5 Bewertungen · niedrig", url: null, severity: "warning", meta: { csat: 2.4, ratings: 5, bad: 3 } };
const EMPTY = { kind: "count", label: "Zufriedenheit (90 Tage)", value: "noch keine Bewertung", url: null };

test("Fan-out: die Kachel bleibt unverändert (Art count, Zahl in meta.csat, Warnung nur bei niedrigem Schnitt)", () => {
  const out = sanitizeSummaryItems({ items: [OK, LOW, EMPTY] });
  assert.equal(out.length, 3);
  assert.equal(out[0].kind, "count");
  assert.equal(out[0].label, "Zufriedenheit (90 Tage)");
  assert.equal(out[0].value, "4,6 von 5 · 12 Bewertungen");
  assert.equal(out[0].meta.csat, 4.6);
  assert.equal(out[0].meta.ratings, 12);
  assert.equal(out[0].meta.responseRate, 0.75);
  assert.equal(out[0].severity, undefined);
  assert.equal(out[1].severity, "warning");
  assert.equal(out[2].value, "noch keine Bewertung");
});

test("Zeile: Wert unter der Bezeichnung (zu lang für die rechte Spalte), Warnzeichen und Wort bei niedrigem Schnitt", () => {
  const ok = cockpitRow(OK);
  assert.equal(ok.label, "Zufriedenheit (90 Tage)");
  assert.equal(ok.detail, "4,6 von 5 · 12 Bewertungen");
  assert.equal(ok.sign, "");
  assert.equal(ok.url, OK.url);
  const low = cockpitRow(LOW);
  assert.equal(low.sign, "!");
  assert.equal(low.tone, "warn");
  assert.match(low.detail, /niedrig/, "Wort neben dem Zeichen");
});

test("Risikoliste: ein niedriger Schnitt steht mit Modulname drin, ein guter nicht", () => {
  const risks = riskItems([{ label: "Service Desk", ok: true, items: [OK, LOW, EMPTY] }]);
  assert.deepEqual(risks.map((r) => [r.app, r.label, r.severity]), [["Service Desk", "Zufriedenheit (90 Tage)", "warning"]]);
});
