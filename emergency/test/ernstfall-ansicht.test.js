"use strict";
// WB-01 (Design-Welle 5): „Ernstfall starten“ ist der Hauptknopf im Kundenkopf und öffnet die vorhandene
// Notfallkarte als Bildschirmansicht (Anrufliste mit tel:-Links, Fristen sichtbar). Die Druckfassung bleibt.
// public/app.js ist ohne DOM nicht ladbar – Funktionen werden aus dem Quelltext herausgelöst.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
const CSS = fs.readFileSync(path.join(__dirname, "..", "public", "styles.css"), "utf8");

function loadErnstfall() {
  const m = SOURCE.match(/function ernstfallHtml\([^)]*\) \{[\s\S]*?\n\}/);
  assert.ok(m, "ernstfallHtml fehlt");
  const escapeHtml = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const fmtDateTime = (ts) => `T${ts}`;
  return new Function("escapeHtml", "fmtDateTime", "ICON_PLUS", `${m[0]}\nreturn ernstfallHtml;`)(escapeHtml, fmtDateTime, "+");
}

test("Kundenkopf: Hauptknopf „Ernstfall starten“ führt zur Notfallkarte, kein „Notfallkarte drucken“ mehr", () => {
  assert.match(SOURCE, /<a class="btn btn-primary"[^>]*href="#\/kunden\/\$\{id\}\/karte">\$\{ICON_PHONE_BTN\} Ernstfall starten<\/a>/);
  assert.ok(!SOURCE.includes("Notfallkarte drucken</a>"));
  // genau ein Hauptknopf im Kundenkopf (Kopf der Kundenansicht bis zur Reiterleiste)
  const from = SOURCE.indexOf("Ernstfall starten</a>");
  const head = SOURCE.slice(SOURCE.lastIndexOf('<div class="view-header">', from), SOURCE.indexOf('<div class="tabs" role="tablist"', from));
  assert.equal((head.match(/btn-primary/g) || []).length, 1);
});

test("Ernstfall-Ansicht: Fristen der geltenden Pflichten, offene Vorfälle, Start der Uhr; nicht im Druck", () => {
  const html = loadErnstfall()(
    { dutyMatrix: [
      { label: "DSGVO Art. 33", recipient: "Aufsicht", channel: "Portal", deadlineText: "72 Stunden", applies: true },
      { label: "NIS2 Erstmeldung", recipient: "BSI", channel: "", deadlineText: "24 Stunden", applies: true, check: true },
      { label: "Entfällt", deadlineText: "x", applies: false },
    ] },
    [{ id: 3, title: "Ransomware", awareAt: 111, closedAt: null, summary: { overdue: 1, open: 2, next: { label: "DSGVO", dueAt: 222 } } },
     { id: 4, title: "Alt", awareAt: 1, closedAt: 5, continueDuties: false, summary: { overdue: 0, open: 0, next: null } }]
  );
  assert.match(html, /class="card ernstfall no-print"/);
  assert.match(html, /id="incident-start"/);
  assert.match(html, /72 Stunden/);
  assert.match(html, /24 Stunden/);
  assert.match(html, /\? prüfen/);
  assert.ok(!html.includes("Entfällt"));
  assert.match(html, /data-incident="3"/);
  assert.ok(!html.includes('data-incident="4"'));
  assert.match(html, /✕ 1 überfällig/);
  assert.match(html, /! 2 offen/);
  assert.match(html, /nächste: DSGVO bis T222/);
});

test("Ernstfall-Ansicht ohne Vorfall und ohne Pflichten bleibt verständlich", () => {
  const html = loadErnstfall()({ dutyMatrix: [] }, []);
  assert.match(html, /Kein Vorfall offen/);
  assert.match(html, /Keine Meldepflicht/);
});

test("Notfallkarte: Aufbewahrungsort ist mehrzeilig (Textfeld, Zeilenumbruch bleibt sichtbar)", () => {
  assert.match(SOURCE, /<textarea id="mf-storage" rows="2" maxlength="500"/);
  assert.match(SOURCE, /dl-hide prewrap">Handbuch:/);
  assert.match(SOURCE, /<dt>Aufbewahrung<\/dt><dd class="\$\{m\.storage_note \? "prewrap"/);
  assert.match(CSS, /\.emergency-card \.prewrap \{ white-space: pre-line; \}/);
});
