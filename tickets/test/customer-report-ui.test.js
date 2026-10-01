// Bildschirmansicht des Kundenberichts (P10 monatsbericht): die Abschnitte aus status, doku und CSAT
// in public/app.js. Die Hilfsfunktionen werden aus dem Quelltext geschnitten und mit Attrappen für
// escapeHtml/fmtDay ausgeführt (kein Browser nötig) — geprüft werden Wörter statt Farben, ausgefallene
// Quellen, die fehlende CSAT-Auswertung und die Maskierung.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const SRC = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
const START = "// --- Kundenbericht: Abschnitte aus status, doku und CSAT (P10 monatsbericht)";
const END = "async function loadMonatsbericht() {";
const block = SRC.slice(SRC.indexOf(START), SRC.indexOf(END));

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtDay = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
const ui = new Function("escapeHtml", "fmtDay", `${block}\nreturn { monthlyExtraHtml };`)(escapeHtml, fmtDay);

const FULL = {
  availability: {
    available: true, from: "2026-08-31T22:00:00.000Z", to: "2026-09-30T22:00:00.000Z",
    monitors: [{ id: 1, name: "<b>Website</b>", kind: "http", availabilityPercent: 99.5, incidents: 1, downMinutes: 30, longestMinutes: 30 }],
    total: { monitors: 1, availabilityPercent: 99.5, incidents: 1, downMinutes: 30 },
  },
  security: {
    available: true,
    devices: { total: 5, withAgent: 4, exempt: 0, orphaned: 1, agents: 4, online: 3, offline: 1, unknown: 0 },
    patching: { devicesTotal: 4, devicesCompliant: 3, complianceRate: 75, installedMonth: 14, open: 2, critical: 1, failed: 1 },
    backups: { jobs: 2, runs: 60, ok: 55, warning: 3, failed: 2, rate: 97, problems: 1 },
    antivirus: { devices: 4, protected: 3, noEffective: 1, outdated: 0, unknown: 0, threatsMonth: 2, threatsOpen: 1 },
    alerts: { openAtMonthEnd: 2, openedInMonth: 4, bySeverityOpen: { critical: 1, warning: 1 } },
  },
  deadlines: {
    available: true, days: 90,
    items: [
      { kind: "warranty", title: "Garantie SRV-FILE01", due: "2026-10-01", daysLeft: -4, url: "https://doku.example/#/x", severity: "critical" },
      { kind: "contract", title: "Stundenpaket", due: "2026-10-25", daysLeft: 20, url: null, severity: "warning" },
      { kind: "license", title: "Microsoft 365", due: "2026-12-30", daysLeft: 86, url: null, severity: "info" },
    ],
    sources: { tickets: { available: true }, doku: { available: true } },
  },
  csat: { available: true, average: 4.6, answered: 5, requested: 8, responseRate: 62.5, distribution: { 5: 3, 4: 1, 3: 1 } },
  notes: ["Fristen: die nächsten 90 Tage."],
};

test("alle Abschnitte: Zahlen mit Einheit, Fristen mit Zeichen und Wort, Verlinkung nur mit Adresse", () => {
  const html = ui.monthlyExtraHtml(FULL);
  for (const id of ["mb-availability", "mb-security", "mb-deadlines", "mb-csat", "mb-notes"]) assert.ok(html.includes(`id="${id}"`), id);
  assert.ok(html.indexOf("mb-availability") < html.indexOf("mb-security") && html.indexOf("mb-security") < html.indexOf("mb-deadlines") && html.indexOf("mb-deadlines") < html.indexOf("mb-csat"), "Reihenfolge wie im PDF");
  assert.match(html, /99,5 %/);
  assert.match(html, /75 % der Geräte ohne ausstehende Updates/);
  assert.match(html, /55 erfolgreich, 3 mit Warnung, 2 fehlgeschlagen/);
  assert.match(html, /✕ überfällig seit 4 Tagen/);
  assert.match(html, /! in 20 Tagen/);
  assert.match(html, /✓ in 86 Tagen/);
  assert.match(html, /01\.10\.2026/);
  assert.match(html, /<a href="https:\/\/doku\.example\/#\/x">Garantie SRV-FILE01<\/a>/);
  assert.doesNotMatch(html, /<a href="[^"]*">Stundenpaket/, "ohne Adresse kein Link");
  assert.match(html, /4,6/);
  assert.match(html, /5 Punkte: 3/);
});

test("Quellen ausgefallen: „Keine Daten verfügbar“ mit Zeichen und Grund, nie eine erfundene Zahl", () => {
  const html = ui.monthlyExtraHtml({
    availability: { available: false, reason: "nicht-erreichbar" },
    security: { available: false, reason: "keine-central-id" },
    deadlines: { available: false, days: 90, items: [], sources: { tickets: { available: true }, doku: { available: false, reason: "nicht-gefunden" } } },
    csat: { available: false, reason: "http-500" },
    notes: [],
  });
  assert.equal(html.split("– Keine Daten verfügbar").length - 1, 4);
  assert.match(html, /nicht mit dem Kundenstamm verknüpft/);
  assert.match(html, /nicht erreichbar/);
  assert.doesNotMatch(html, /\d+(,\d+)? %/, "keine Prozentzahl ohne Daten");
});

test("ohne CSAT-Auswertung (null) fehlt der Abschnitt Zufriedenheit; ohne Verfügbarkeitsfelder (alter Bericht) bleibt alles leer", () => {
  assert.ok(!ui.monthlyExtraHtml({ ...FULL, csat: null }).includes("mb-csat"));
  assert.equal(ui.monthlyExtraHtml({}), "");
});

test("Fristen: nur die doku-Quelle fehlt, die Vertragsfristen stehen trotzdem da", () => {
  const html = ui.monthlyExtraHtml({ deadlines: { ...FULL.deadlines, sources: { tickets: { available: true }, doku: { available: false, reason: "nicht-gefunden" } } } });
  assert.match(html, /Stundenpaket/);
  assert.match(html, /Keine Daten verfügbar<\/span> für die Fristen aus der Dokumentation/);
});

test("Maskierung: Namen aus den Quellen können kein Markup einschleusen", () => {
  const html = ui.monthlyExtraHtml(FULL);
  assert.ok(!html.includes("<b>Website</b>"));
  assert.ok(html.includes("&lt;b&gt;Website&lt;/b&gt;"));
  const evil = ui.monthlyExtraHtml({ deadlines: { available: true, days: 90, items: [{ kind: "x", title: "\"><script>x</script>", due: "2026-10-05", daysLeft: 0, url: "https://a.example/\"onmouseover=\"x", severity: "info" }], sources: { doku: { available: true } } } });
  assert.ok(!evil.includes("<script>"));
  assert.ok(!evil.includes('"onmouseover="x'));
});

test("Seite Monatsbericht: Knopf Monatsübersicht (CSV) neben „Alle als ZIP“, Adresse folgt dem Monat", () => {
  assert.match(SRC, /id="mb-csv" href="\/api\/reports\/monatsuebersicht\.csv\?month=\$\{monatsberichtState\.month\}"/);
  assert.match(SRC, /getElementById\("mb-csv"\)\.href = `\/api\/reports\/monatsuebersicht\.csv\?month=\$\{e\.target\.value\}`/);
  assert.match(SRC, /\$\{monthlyExtraHtml\(r\)\}/, "die Abschnitte stehen in der Ansicht");
});
