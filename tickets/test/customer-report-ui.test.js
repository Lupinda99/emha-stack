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
    grundschutz: {
      percent: 87, ok: 40, deviation: 6, unknown: 12, high: 2, devices: 4, checkedDay: "2026-10-02",
      rules: [{ kind: "forbidden_software", label: "Verbotene <b>Software</b>", ok: 3, deviation: 1, unknown: 0 }, { kind: "smb1_disabled", label: "SMBv1 aus", ok: 0, deviation: 0, unknown: 4 }],
    },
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

// Nachbesserung Welle G (Befund 2): der Block „Sicherheits-Grundschutz“ stand nur im PDF, nicht auf dem Bildschirm.
test("Bildschirm: Sicherheits-Grundschutz im Abschnitt Geräte und Sicherheit — Prozentwert, Zahlen je Vorgabe, Hinweis, wie im PDF", () => {
  const html = ui.monthlyExtraHtml(FULL);
  const sec = html.slice(html.indexOf('id="mb-security"'), html.indexOf('id="mb-deadlines"'));
  assert.match(sec, /<h4 class="kv-heading" id="mb-grundschutz">Sicherheits-Grundschutz<\/h4>/);
  assert.match(sec, /87 % der geprüften Vorgaben erfüllt \(40 erfüllt, 6 abweichend, 12 unbekannt\), davon 2 Abweichungen mit Schwere hoch; Stand 02\.10\.2026/);
  assert.match(sec, /<th scope="col">Vorgabe<\/th><th scope="col" class="num">Erfüllt<\/th><th scope="col" class="num">Abweichend<\/th><th scope="col" class="num">Unbekannt<\/th>/);
  assert.match(sec, /<td>SMBv1 aus<\/td><td class="num">0<\/td><td class="num">0<\/td><td class="num">4<\/td>/);
  assert.match(sec, /Zahlen je Vorgabe: Geräte\. „Unbekannt“ heißt: der Agent liefert das Feld noch nicht \(ab Agent-Version 2\.8\)/);
  assert.ok(sec.indexOf("Offene Alarme am Monatsende") < sec.indexOf("Sicherheits-Grundschutz"), "unter den Kennzahlen des Abschnitts");
  assert.ok(!sec.includes("<b>Software</b>") && sec.includes("Verbotene &lt;b&gt;Software&lt;/b&gt;"), "Vorgabenamen maskiert");
});

test("Bildschirm: Grundschutz — kein Block ohne Vorgaben, Wortlaut wie im PDF bei fehlendem Befund und genau einer hohen Abweichung, Zeichen ohne Zahl nie als NaN", () => {
  const without = ui.monthlyExtraHtml({ security: { ...FULL.security, grundschutz: undefined } });
  assert.ok(without.includes('id="mb-security"') && !without.includes("Sicherheits-Grundschutz"), "Abschnitt bleibt, der Block fehlt");
  const noFinding = ui.monthlyExtraHtml({ security: { ...FULL.security, grundschutz: { percent: null, ok: 0, deviation: 0, unknown: 9, high: 0, checkedDay: null, rules: [] } } });
  assert.match(noFinding, /Noch kein Befund \(9 Prüfungen unbekannt\)<\/p>/);
  assert.doesNotMatch(noFinding, /<table class="data-table"><caption class="sr-only">Sicherheits-Grundschutz/, "ohne Vorgabenzeilen keine Tabelle");
  const one = ui.monthlyExtraHtml({ security: { ...FULL.security, grundschutz: { ...FULL.security.grundschutz, high: 1 } } });
  assert.match(one, /davon 1 Abweichung mit Schwere hoch/);
  const odd = ui.monthlyExtraHtml({ security: { ...FULL.security, grundschutz: { percent: 50, ok: "x", deviation: undefined, unknown: null, high: 0, rules: [{ label: "A", ok: "?", deviation: null, unknown: undefined }] } } });
  assert.doesNotMatch(odd, /NaN|undefined|null/);
});

test("Bildschirm: fällt die Quelle Geräte und Sicherheit aus, steht „Keine Daten verfügbar“ — kein Grundschutz-Block aus alten Daten", () => {
  const html = ui.monthlyExtraHtml({ security: { available: false, reason: "http-500", grundschutz: FULL.security.grundschutz } });
  assert.match(html, /– Keine Daten verfügbar/);
  assert.ok(!html.includes("Sicherheits-Grundschutz"));
});

test("Bildschirm und PDF nennen dieselben Zahlen: Satz und Hinweis sind wortgleich", () => {
  const pdfSource = fs.readFileSync(path.join(__dirname, "..", "lib", "monthly-report-pdf.js"), "utf8");
  const phrases = ["der geprüften Vorgaben erfüllt", "abweichend,", "mit Schwere hoch", "Noch kein Befund (", "Zahlen je Vorgabe: Geräte.", "unbekannt zählt nicht in den Prozentwert."];
  for (const p of phrases) {
    assert.ok(pdfSource.includes(p), `PDF: ${p}`);
    assert.ok(SRC.includes(p), `Bildschirm: ${p}`);
  }
});

test("Seite Monatsbericht: Knopf Monatsübersicht (CSV) neben „Alle als ZIP“, Adresse folgt dem Monat", () => {
  assert.match(SRC, /id="mb-csv" href="\/api\/reports\/monatsuebersicht\.csv\?month=\$\{monatsberichtState\.month\}"/);
  assert.match(SRC, /getElementById\("mb-csv"\)\.href = `\/api\/reports\/monatsuebersicht\.csv\?month=\$\{e\.target\.value\}`/);
  assert.match(SRC, /\$\{monthlyExtraHtml\(r\)\}/, "die Abschnitte stehen in der Ansicht");
});
