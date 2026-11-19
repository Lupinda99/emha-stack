"use strict";
// Fristen-Zentrale (Paket P17 fristen), App-übergreifend: die vier Module liefern die Route, customers
// kennt die Fähigkeit, die Kundenakte lädt die Darstellung, die Dashboard-Kachel zieht nur Zahlen aus der
// Console-API, und die Katalogeinträge der Erinnerungen stehen in settings. Liegt hier (nicht in den
// App-Tests), weil es mehrere Apps liest.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), "utf8");

test("doku, status, tickets und emergency stehen mit der Fähigkeit deadlines in der Modultabelle von customers", () => {
  const { MODULES } = require(path.join(ROOT, "customers", "lib", "console", "modules.js"));
  const withCap = MODULES.filter((m) => m.capabilities.includes("deadlines")).map((m) => m.slug).sort();
  assert.deepEqual(withCap, ["doku", "emergency", "status", "tickets"]);
});

test("jedes der vier Module hat eine Route GET /api/internal/deadlines (doku in der Console-Weiche)", () => {
  assert.match(read("tickets", "server.js"), /app\.get\("\/api\/internal\/deadlines"/);
  assert.match(read("status", "server.js"), /app\.get\("\/api\/internal\/deadlines"/);
  assert.match(read("emergency", "server.js"), /app\.get\("\/api\/internal\/deadlines"/);
  assert.match(read("doku", "central-customers.js"), /path !== "\/deadlines"/);
  assert.match(read("doku", "routes", "internal.js"), /collectAblauf: \(opts\) => assetsRoutes\.collectAblaufItems/);
});

test("Alle vier Routen liefern dieselbe Normalform: kind, title, due, daysLeft, url, severity", () => {
  const sources = {
    tickets: read("tickets", "lib", "contract-reminders.js"),
    status: read("status", "lib", "deadlines.js"),
    emergency: read("emergency", "lib", "deadlines.js"),
    doku: read("doku", "central-customers.js"),
  };
  for (const [app, src] of Object.entries(sources)) {
    for (const key of ["kind", "title", "due", "daysLeft", "url", "severity"]) {
      assert.match(src, new RegExp(`\\b${key}\\b`), `${app}: Feld ${key}`);
    }
  }
  // customers liest genau diese Felder (und erzwingt Modul, Datum, Link-Schema).
  const reader = read("customers", "lib", "console", "deadlines.js");
  for (const key of ["kind", "title", "due", "daysLeft", "url", "severity"]) assert.match(reader, new RegExp(`\\b${key}\\b`));
});

test("Die Kundenakte lädt fristen.js vor app.js, bumpt die Skriptversion und rendert die Karte 'Fristen'", () => {
  const html = read("customers", "public", "index.html");
  assert.ok(html.indexOf("/fristen.js") !== -1 && html.indexOf("/fristen.js") < html.indexOf("/app.js"), "fristen.js vor app.js");
  assert.doesNotMatch(html, /app\.js\?v=20261001-wB/, "app.js hat sich geändert: ?v= neu");
  const js = read("customers", "public", "app.js");
  assert.match(js, /id="deadlines-heading">Fristen</);
  assert.match(js, /\/api\/customers\/\$\{encodeURIComponent\(id\)\}\/deadlines\?days=365/);
  assert.match(js, /setFristenKpi\(FRISTEN\.kpiTile\(/);
});

test("Dashboard: Kachel 'Fristen ≤ 30 Tage' zieht nur Zahlen (count=1) aus /api/console/deadlines und zeigt Wort statt nur Zahl", () => {
  const html = read("dashboard", "index.html");
  assert.match(html, /<li data-fristen><a class="kpi" id="kpi-fristen"[^>]*>.*Fristen ≤ 30 Tage/);
  const js = read("dashboard", "app.js");
  assert.match(js, /\/api\/console\/deadlines\?/);
  assert.match(js, /count: "1"/);
  assert.match(js, /"Nichts in Sicht"/);
  assert.match(js, /überfällig/);
  assert.match(js, /nicht vollständig/, "ein Ausfall wird genannt, keine stille Null");
  assert.doesNotMatch(html, /app\.js\?v=20260929-d4/, "app.js hat sich geändert: ?v= neu");
});

test("Der Katalog nennt das Ereignis des Vertragsablaufs, und tickets sendet genau dieses", () => {
  const catalog = read("settings", "lib", "events.js");
  assert.match(catalog, /event: "tickets\.contract_renewal_due"/);
  const sender = read("tickets", "lib", "contract-reminders.js");
  assert.match(sender, /const EVENT = "tickets\.contract_renewal_due"/);
});

test("Handbuch und CHANGELOG nennen die Fristen-Zentrale", () => {
  const changelog = read("CHANGELOG.md");
  assert.match(changelog, /Fristen-Zentrale/);
  const dir = path.join(ROOT, "know", "handbuch");
  const text = fs.readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n");
  assert.match(text, /Fristen/);
  assert.match(text, /Garantie/);
});
