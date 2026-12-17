"use strict";
// Gesundheitsscore (Paket D1, 2026-10-01): reiner Teil von public/health-score-ui.js — Karte der
// Geräteseite, Karte der Kundenakte, Karte des Lagebilds und der Mini-Verlauf. Status immer mit Zeichen
// UND Wort, Zahlen des Verlaufs als Titel, Namen maskiert.
const { test } = require("node:test");
const assert = require("node:assert/strict");
globalThis.stackIcon = require("./test/stack-icon-stub.js"); // der Zeichensatz ist im Browser global
const U = require("./public/health-score-ui.js");

const days = (n, from = "2026-09-02") => {
  const out = [];
  const d0 = new Date(`${from}T12:00:00Z`);
  for (let i = 0; i < n; i += 1) {
    const d = new Date(d0.getTime() + i * 86400000);
    out.push({ day: d.toISOString().slice(0, 10), score: null });
  }
  return out;
};
const count = (html, re) => (html.match(re) || []).length;

test("Stufe als Abzeichen: Zeichen und Wort, zentrale Klassen", () => {
  assert.equal(U.levelBadgeHtml({ level: "kritisch", word: "kritisch", sign: "✕" }), '<span class="badge badge-danger"><span aria-hidden="true">✕</span> kritisch</span>');
  assert.match(U.levelBadgeHtml({ level: "gut", word: "gut", sign: "✓" }), /badge-ok.*✓.*gut/);
  assert.match(U.levelBadgeHtml({ level: "beobachten", word: "beobachten", sign: "!" }), /badge-warn.*!.*beobachten/);
  assert.equal(U.levelBadgeHtml({ level: null }), "");
});

test("Verlauf: je Tag ein Titel mit Datum und Zahl, Lücken unterbrechen die Linie, Schwellen 60 und 85", () => {
  const h = days(30);
  h[0].score = 90; h[1].score = 88; h[3].score = 70; h[4].score = 50; h[29].score = 40;
  const svg = U.historySvgHtml(h);
  assert.match(svg, /^<svg class="spark health-spark"/);
  assert.match(svg, /role="img"/);
  assert.match(svg, /aria-label="Verlauf der letzten 30 Tage: von 90 am 02\.09\.2026 auf 40 am 01\.10\.2026"/);
  assert.equal(count(svg, /<title>/g), 30, "jeder Tag hat einen Titel");
  assert.match(svg, /<title>02\.09\.2026: 90<\/title>/);
  assert.match(svg, /<title>04\.09\.2026: kein Wert<\/title>/);
  assert.equal(count(svg, /<polyline class="spark-line"/g), 3, "drei Abschnitte: Tage 1–2, 4–5, 30");
  assert.equal(count(svg, /class="health-threshold/g), 2);
  assert.equal(U.historySvgHtml(days(30)), "", "ohne Werte keine Linie");
});

test("Geräteseite: Zahl, Wort, Zeichen, Gründe mit Abzug, Hinweis, Verlauf", () => {
  const history = days(30);
  history[29].score = 40;
  history[28].score = 80;
  const html = U.deviceCardHtml({
    score: 40, level: "kritisch", word: "kritisch", sign: "✕",
    reasons: [{ key: "avThreat", points: 25, text: "1 Fund des Virenschutzes offen" }, { key: "patchesOld", points: 20, text: "1 Patch offen > 30 Tage (kritisch/wichtig)" }],
    hints: [{ key: "warranty", text: "Garantie abgelaufen (kein Abzug)" }], history, stored: 45,
  });
  assert.match(html, /<h2>Gesundheit<\/h2>/);
  assert.match(html, /<b>40<\/b>/);
  assert.match(html, /✕<\/span> kritisch/);
  assert.match(html, /<dt>1 Fund des Virenschutzes offen<\/dt><dd class="num">−25<\/dd>/);
  assert.match(html, /<dt>1 Patch offen &gt; 30 Tage \(kritisch\/wichtig\)<\/dt><dd class="num">−20<\/dd>/);
  assert.match(html, /Garantie abgelaufen/);
  assert.match(html, /<svg class="spark health-spark"/);
  assert.match(html, /Tageswert heute früh: 45/);
});

test("Geräteseite: ohne Abzüge ✓ und Satz; ohne Wert der Hinweis des Servers", () => {
  const ok = U.deviceCardHtml({ score: 100, level: "gut", word: "gut", sign: "✓", reasons: [], hints: [], history: days(30) });
  assert.match(ok, /✓<\/span> Keine Abzüge/);
  const none = U.deviceCardHtml({ score: null, note: "Der Agent wartet auf Freigabe <b>" });
  assert.match(none, /Der Agent wartet auf Freigabe &lt;b&gt;/);
  assert.doesNotMatch(none, /<svg/);
});

test("Kundenakte: Kundenwert, Wort, Trend als Zeichen mit Wort, Stufen-Zähler, schlechteste Geräte mit Link", () => {
  const html = U.customerCardHtml({
    available: true, score: 62, level: "beobachten", word: "beobachten", sign: "!", devices: 4, day: "2026-10-01", live: false,
    counts: { gut: 2, beobachten: 1, kritisch: 1 },
    trend: { dir: "down", sign: "▼", word: "schlechter", delta: -13, since: "2026-09-24" },
    worst: [{ agentId: 3, deviceId: 41, customerId: 7, name: "PC-<KRANK>", score: 25, level: "kritisch", word: "kritisch", sign: "✕", reason: "−25 1 Fund des Virenschutzes offen" }],
    history: days(30),
  }, { customerId: 7 });
  assert.match(html, /<h2>Gesundheitsscore<\/h2>/);
  assert.match(html, /<b>62<\/b>/);
  assert.match(html, /!<\/span> beobachten/);
  assert.match(html, /<span aria-hidden="true">▼<\/span> schlechter/);
  assert.match(html, /−13 seit 24\.09\.2026/);
  assert.match(html, /✓<\/span> gut <b>2<\/b>/);
  assert.match(html, /✕<\/span> kritisch <b>1<\/b>/);
  assert.match(html, /href="#\/kunden\/7\/geraete\/41"/);
  assert.match(html, /PC-&lt;KRANK&gt;/);
  assert.match(html, /−25 1 Fund des Virenschutzes offen/);
  assert.match(html, /href="#\/kunden\/7\/geraete"/);
  const rising = U.customerCardHtml({ available: true, score: 80, level: "beobachten", word: "beobachten", sign: "!", counts: {}, trend: { dir: "up", sign: "▲", word: "besser", delta: 4, since: "2026-09-24" }, worst: [], history: [] }, { customerId: 7 });
  assert.match(rising, /▲<\/span> besser/);
});

test("Kundenakte: ohne Wert ein Leerzustand statt Nullen; Agent ohne Gerät verlinkt agent-<id>", () => {
  const none = U.customerCardHtml({ available: false }, { customerId: 7 });
  assert.match(none, /empty-state|Noch kein Wert/);
  const html = U.customerCardHtml({ available: true, score: 50, level: "kritisch", word: "kritisch", sign: "✕", counts: { kritisch: 1 }, trend: null,
    worst: [{ agentId: 9, deviceId: null, customerId: 7, name: "nb-neu", score: 50, level: "kritisch", word: "kritisch", sign: "✕", reason: "" }], history: [] }, { customerId: 7 });
  assert.match(html, /href="#\/kunden\/7\/geraete\/agent-9"/);
  assert.match(html, /noch kein Vergleichswert/);
});

test("Lagebild: Verteilung als Balken mit Textalternative, Legende mit Zeichen, Kunden, schlechteste 10", () => {
  const html = U.overviewCardHtml({
    day: "2026-10-01", live: false,
    devices: { total: 10, gut: 6, beobachten: 3, kritisch: 1 },
    customers: { total: 3, gut: 1, beobachten: 1, kritisch: 1 },
    worst: [{ agentId: 3, deviceId: 41, customerId: 7, customerName: "Alpha & Co", name: "PC-KRANK", score: 25, level: "kritisch", word: "kritisch", sign: "✕", reason: "−25 1 Fund des Virenschutzes offen" }],
  });
  assert.match(html, /<h2>Gesundheitsscore<\/h2>/);
  assert.match(html, /class="health-bar" role="img" aria-label="Gut 6, beobachten 3, kritisch 1"/);
  assert.match(html, /<span class="st-ok" data-w="6"><\/span>/);
  assert.match(html, /✓<\/span> gut <b>6<\/b> \(60&nbsp;%\)/);
  assert.match(html, /Kunden: <span aria-hidden="true">✓<\/span> 1 gut · <span aria-hidden="true">!<\/span> 1 beobachten · <span aria-hidden="true">✕<\/span> 1 kritisch/);
  assert.match(html, /<h3 class="kv-heading">Schlechteste Geräte<\/h3>/);
  assert.match(html, /stripe-row st-crit/);
  assert.match(html, /class="row-link stripe-row-name" href="#\/kunden\/7\/geraete\/41"/);
  assert.match(html, /Alpha &amp; Co · −25 1 Fund/);
  assert.match(html, /✕<\/span> 25<span class="sr-only"> kritisch<\/span>/);
  const ten = Array.from({ length: 12 }, (_, i) => ({ agentId: i, deviceId: i + 1, customerId: 7, customerName: "K", name: `PC-${i}`, score: 50 + i, level: "kritisch", word: "kritisch", sign: "✕", reason: "" }));
  const many = U.overviewCardHtml({ day: "2026-10-01", devices: { total: 12, kritisch: 12 }, customers: { total: 1, kritisch: 1 }, worst: ten });
  assert.match(many, /Schlechteste 10 Geräte/);
  assert.equal((many.match(/class="row-link stripe-row-name"/g) || []).length, 10);
  const empty = U.overviewCardHtml({ devices: { total: 0 }, customers: { total: 0 }, worst: [] });
  assert.match(empty, /Noch kein Gerät mit Agent/);
});

// --- Verlauf mit wenigen Tageswerten (Live-Check 2026-10-01) ---------------------------------------------
// Mit weniger als sieben Tageswerten wirkt der Mini-Verlauf leer (ein Punkt oder ein kurzer Strich in einem
// 30-Tage-Feld). Die Linie wird trotzdem gezeichnet, aber ein Satz sagt, warum sie noch dünn ist.
const withValues = (n) => {
  const h = days(30);
  for (let i = 0; i < n; i += 1) h[29 - i].score = 80 - i;
  return h;
};

test("Verlauf: unter 7 Tageswerten steht ein Hinweis als Wort, die Linie wird trotzdem gezeichnet", () => {
  for (const [n, word] of [[1, "bisher 1 Tageswert"], [3, "bisher 3 Tageswerte"], [6, "bisher 6 Tageswerte"]]) {
    const dev = U.deviceCardHtml({ score: 80, level: "gut", word: "gut", sign: "✓", reasons: [], hints: [], history: withValues(n) });
    assert.match(dev, /<svg class="spark health-spark"/, `${n}: Linie gezeichnet`);
    assert.match(dev, /<p class="mt-2 mb-0 text-xs muted" data-history-hint><span aria-hidden="true">–<\/span> Verlauf entsteht ab 7 Tagen/, `${n}: Hinweis`);
    assert.ok(dev.includes(word), `${n}: ${word}`);
    const cust = U.customerCardHtml({ available: true, score: 80, level: "gut", word: "gut", sign: "✓", counts: { gut: 1 }, trend: null, worst: [], history: withValues(n) }, { customerId: 7 });
    assert.match(cust, /<svg class="spark health-spark"/);
    assert.match(cust, /Verlauf entsteht ab 7 Tagen/);
  }
});

test("Verlauf: ab 7 Tageswerten kein Hinweis; ganz ohne Wert Überschrift und Hinweis statt einer leeren Stelle", () => {
  const seven = U.deviceCardHtml({ score: 80, level: "gut", word: "gut", sign: "✓", reasons: [], hints: [], history: withValues(7) });
  assert.match(seven, /<svg class="spark health-spark"/);
  assert.doesNotMatch(seven, /Verlauf entsteht ab 7 Tagen/);
  const none = U.deviceCardHtml({ score: 80, level: "gut", word: "gut", sign: "✓", reasons: [], hints: [], history: days(30) });
  assert.doesNotMatch(none, /<svg class="spark/);
  assert.match(none, /Verlauf 30 Tage/);
  assert.match(none, /Verlauf entsteht ab 7 Tagen — noch kein Tageswert/);
  assert.equal(U.historyHintHtml(withValues(7)), "");
  assert.equal(U.valuedDays(withValues(4)), 4);
  assert.equal(U.valuedDays(null), 0);
});
