// Wächter für die Verdrahtung in server.js (Paket G2, 2026-10-02). Anlass: beim Merge der Welle C gingen
// `app.use(` und die schließende Klammer der Route /api/internal/report verloren — übrig blieb ein
// gültiger, aber wirkungsloser Komma-Ausdruck (`"/api/internal/report", require(…)…`), die Route war nie
// eingehängt und der Kundenbericht im Service Desk bekam aus doku nie Zahlen. Kein Test bemerkte das.
// Hier: jede Zeile, die nur aus einem Pfad-Literal `"/api/…",` besteht, muss direkt hinter `app.use(`,
// `app.get(` usw. stehen. Dazu: die Routen des Grundschutzes sind eingehängt.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Seit Welle 3 (M7) verteilt sich die Verdrahtung auf server.js und die Module in routes/ und rmm/
// (test/server-source.js): die Pfad-Prüfung läuft je Datei, die Verdrahtungs-Prüfung über alles.
// In den Modulen lauten die Pfade "../lib/…" statt "./lib/…".
const serverSource = require("./test/server-source");
const src = serverSource.serverSource();

test("server.js, routes/, rmm/: kein Pfad-Literal ohne app.use/app.get davor (verlorene Verdrahtung nach einem Merge)", () => {
  const orphans = [];
  for (const file of serverSource.serverFiles()) {
    const lines = serverSource.read(file).split("\n");
    lines.forEach((line, i) => {
      if (!/^\s+"\/api\/[^"]+",\s*$/.test(line)) return;
      let j = i - 1;
      while (j >= 0 && /^\s*(\/\/.*)?$/.test(lines[j])) j -= 1;
      if (!/\bapp\.(use|get|post|put|patch|delete)\(\s*$/.test(lines[j] || "")) orphans.push(`${file}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(orphans, [], `Pfad ohne Registrierung: ${orphans.join(" | ")}`);
});

test("server.js/routes/rmm: Kundenbericht-Route, Grundschutz-Routen, Tagesjob und Abgleich nach Inventar sind verdrahtet", () => {
  assert.match(src, /app\.use\(\s*\n\s*"\/api\/internal\/report",\s*\n\s*require\("\.\.?\/lib\/customer-report"\)\.monthlyReportRouter\(/);
  assert.match(src, /require\("\.\.?\/lib\/compliance-routes"\)\.register\(app, \{[^}]*pdf: RMM_MONTHLY_REPORT_PDF/);
  assert.match(src, /onInventory: \(agent\) => grundschutzQueue\.push\(agent\.id\)/);
  assert.match(src, /onRulesChanged: \(\{ scope, customerId \}\) => grundschutzRecheck\.request/);
  assert.match(src, /setInterval\(runGrundschutz, 10 \* 60 \* 1000\)/);
  assert.match(src, /grundschutz: \(customerId, url\) => require\("\.\.?\/lib\/compliance-store"\)\.summaryTile/);
  assert.match(src, /grundschutzAttention: \(opts\) => require\("\.\.?\/lib\/compliance-store"\)\.attentionItems/);
});
