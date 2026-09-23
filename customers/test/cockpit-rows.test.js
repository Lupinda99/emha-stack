// Zeilen der Werkzeug-Kacheln und die Risikoliste im Überblick (public/kpi.js): aus den rohen
// `meta`-Objekten der Modul-Summaries wird lesbares Deutsch, nie „priority: niedrig".
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { cockpitRow, metaText, riskItems } = require("../public/kpi");

test("Ticket: Status als Etikett, SLA als Zeichen + Wort, Priorität übersetzt, keine rohen Schlüssel", () => {
  const row = cockpitRow({ kind: "ticket", label: "T-1042 · Drucker im 2. OG druckt nicht", value: "Neu", severity: "critical", meta: { priority: "niedrig", status: "neu" } });
  assert.equal(row.value, "", "Tickets haben keinen Wert in der rechten Spalte");
  assert.deepEqual(row.badges, [{ tone: "", text: "Neu" }, { tone: "danger", text: "✕ SLA verletzt" }]);
  assert.equal(row.meta, "Priorität Niedrig");
  assert.doesNotMatch(row.meta, /priority|status/);
  const warn = cockpitRow({ kind: "ticket", label: "T-1", value: "Offen", severity: "warning", meta: { priority: "hoch" } });
  assert.equal(warn.badges[1].text, "! SLA bald fällig");
  assert.equal(warn.tone, "warn");
});

test("Vertrag: Kontingent als h:mm von h:mm (Prozent mit Komma), Wert mit deutschem Dezimalkomma", () => {
  const row = cockpitRow({ kind: "contract", label: "Wartungsvertrag Gold", value: "7.3 h übrig", meta: { minutesUsed: 165, includedMinutes: 600, percent: 27.5 } });
  assert.equal(row.meta, "2:45 h von 10:00 h (27,5 %)");
  assert.equal(row.value, "7,3 h übrig");
  assert.equal(row.sign, "", "keine Deko-Zeichen wie § für normale Einträge");
  const none = metaText({ kind: "contract", meta: { minutesUsed: 90, includedMinutes: null, percent: null } });
  assert.equal(none, "1:30 h erfasst");
});

test("Alarm mit since: „seit <Datum>“; unbekannte Schlüssel bleiben weg", () => {
  const text = metaText({ kind: "alarm", meta: { since: "2026-09-23T08:15:00.000Z", statusCode: 502, warn: true } });
  assert.match(text, /^seit \d{2}\.\d{2}\.\d{2}, \d{2}:\d{2}$/);
  assert.equal(metaText({ kind: "count", meta: { foo: "bar" } }), "");
  assert.equal(metaText({ kind: "count" }), "");
});

test("kurze Werte rechts, lange darunter; Schweregrad als Zeichen", () => {
  assert.equal(cockpitRow({ kind: "count", label: "Geräte", value: 12 }).value, "12");
  const long = cockpitRow({ kind: "backup", label: "NAS-Sicherung", value: "letztes Signal 23.9.2026, 14:03:22", severity: "warning" });
  assert.equal(long.value, "");
  assert.equal(long.detail, "letztes Signal 23.9.2026, 14:03:22");
  assert.equal(long.sign, "!");
});

test("Risiken: nur kritisch/Warnung aus erreichbaren Modulen, kritisch zuerst, mit Modulname", () => {
  const risks = riskItems([
    { label: "Monitoring", ok: true, items: [{ kind: "alarm", label: "Webseite", value: "down", severity: "warning" }, { kind: "count", label: "Dienste", value: 3 }] },
    { label: "Service Desk", ok: true, items: [{ kind: "ticket", label: "T-1", value: "Neu", severity: "critical" }] },
    { label: "Doku", ok: false },
  ]);
  assert.deepEqual(risks.map((r) => [r.app, r.severity]), [["Service Desk", "critical"], ["Monitoring", "warning"]]);
});
