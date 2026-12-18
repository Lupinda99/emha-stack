// Design-Welle 4, Paket zentral: Prüfungen über mehrere Orte hinweg (shared/, packages/stack-core, Katalog, Playbook).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

// --- Titelschema: Browser und Server folgen derselben Regel ------------------------------------------------------
function browserPageTitle(name) {
  const doc = { title: "", readyState: "complete", documentElement: { hasAttribute: () => false, dataset: {} }, querySelectorAll: () => [], addEventListener() {} };
  const sandbox = { document: doc, location: { hostname: "x.example.test" }, console };
  sandbox.window = sandbox;
  sandbox.stackBrand = { domain: "example.test", name, wordmark: "m", tagline: "" };
  vm.createContext(sandbox);
  vm.runInContext(read("shared/links.js"), sandbox, { filename: "links.js" });
  return sandbox.stack.pageTitle;
}

test("Titelschema: stack.pageTitle (links.js) und pageTitle() (stack-core/http) liefern dasselbe", () => {
  const { pageTitle } = require("../../packages/stack-core/http");
  const browser = browserPageTitle("Muster IT");
  for (const t of ["Freigabe", "", "Muster IT", "Freigabe · Muster IT", "  a   b ", "Status von Musterbau GmbH"]) {
    assert.equal(browser(t), pageTitle(t, "Muster IT"), JSON.stringify(t));
  }
});

test("Katalog: Abschnitt „Endkunden-Seiten“ zeigt Ausweg, „gibt es nicht“ und das Titelschema; Inhaltsverzeichnis verweist darauf", () => {
  const html = read("shared/design.html");
  assert.match(html, /<section id="endkunden">/);
  assert.match(html, /<a href="#endkunden">Endkunden-Seiten<\/a>/);
  for (const needle of ["exit-help-lead", "createCustomerExit", "sendNotFoundPage", "pageTitle"]) assert.ok(html.includes(needle), needle);
  const css = read("shared/tokens.css");
  for (const cls of ["exit-help", "exit-help-lead", "exit-help-contact", "exit-help-title", "exit-help-list", "exit-help-key", "exit-help-portal"]) {
    assert.match(css, new RegExp(`\\.${cls}(?![\\w-])`), `.${cls} fehlt in tokens.css`);
  }
});

test("customer-exit: Klassen des erzeugten Blocks gibt es in tokens.css, kein Inline-Style, kein Skript", () => {
  const { renderExit } = require("../../packages/stack-core/customer-exit");
  const html = renderExit({ company: { name: "Muster IT", phone: "0731 1234", email: "a@b.example" }, portalUrl: "https://portal.example.test" });
  const css = read("shared/tokens.css");
  for (const m of html.matchAll(/class="([^"]+)"/g)) for (const cls of m[1].split(/\s+/)) assert.match(css, new RegExp(`\\.${cls}(?![\\w-])`), `.${cls}`);
  assert.doesNotMatch(html, /\sstyle=|<script|<style|\son[a-z]+=/);
});

test("Freigabe settings: portal-public nur für portal, share und pass; die ganze Firma bleibt eng", () => {
  const { ROUTES } = require("../../settings/lib/internal-callers");
  const route = ROUTES.find((r) => r.re.test("/company/portal-public"));
  assert.deepEqual([...route.apps].sort(), ["pass", "portal", "share"]);
  const other = ROUTES.filter((r) => r !== route && r.re.test("/company/portal-public"));
  assert.deepEqual(other, [], "genau eine Regel für den Pfad");
  const pass = ROUTES.find((r) => r.re.test("/company") && !r.re.test("/company/portal-public"));
  assert.ok(!pass.apps.includes("pass"), "pass liest nie die ganze Firma");
});

test("WZ-02: Ergebnis-Bausteine in tokens.css und Katalog; Eingabeknopf gibt die Betonung ab, solange ein Herunterladen-Primärknopf da ist", () => {
  const css = read("shared/tokens.css");
  const html = read("shared/design.html");
  for (const cls of ["tool-result-title", "tool-result-sub", "tool-player", "tool-files", "tool-file", "tool-file-name", "tool-file-meta", "tool-file-actions"]) {
    assert.match(css, new RegExp(`\\.${cls}(?![\\w-])`), `.${cls} fehlt in tokens.css`);
    assert.match(html, new RegExp(`class="[^"]*\\b${cls}\\b`), `.${cls} fehlt im Katalog`);
  }
  // Die Abgabe der Betonung ist eine Zustandsregel, kein Skript: Geschwister-Ergebnis mit Primärknopf in den Aktionen.
  assert.match(css, /\.tool-input:has\(~ \.tool-result:not\(\[hidden\], \.hidden\) \.tool-result-actions > \.btn-primary:not\(\[hidden\], \.hidden\)\) > \.btn-primary \{\s*background: var\(--card\);/);
  // Der Katalog zeigt genau einen Primärknopf je Beispiel mit Ergebnis (Eingabe + Herunterladen = einer sichtbar betont).
  assert.match(html, /<a class="btn btn-primary" href="#werkzeug-muster" download>Herunterladen<\/a>/);
});

// --- Meta-Punkt: Apps mit eigener Ausnahme ziehen die neue ::after-Regel aus tokens.css nach ------------------------
// tokens.css setzt den Trennpunkt der Handy-Karten seit Welle 4 als ::after hinter den Wert. Eine App, die bisher
// den ::before-Punkt mit eigenen Regeln abgeschaltet hat, bekäme sonst einen Punkt am Zeilenende (emergency: Nummer
// und Inhaltszeile stehen je auf einer eigenen Zeile).
test("Meta-Punkt: keine App schaltet noch den alten ::before-Punkt ab, emergency nimmt Nummer und Inhaltszeile aus", () => {
  const apps = fs.readdirSync(ROOT, { withFileTypes: true }).filter((d) => d.isDirectory() && fs.existsSync(path.join(ROOT, d.name, "public")));
  for (const d of apps) {
    for (const f of fs.readdirSync(path.join(ROOT, d.name, "public")).filter((n) => n.endsWith(".css"))) {
      const css = read(`${d.name}/public/${f}`);
      assert.doesNotMatch(css, /\[data-card="meta"\] ~ \[data-card="meta"\]::before/, `${d.name}/public/${f}: alte ::before-Regel`);
    }
  }
  assert.match(read("emergency/public/styles.css"), /\.data-table\.customer-table\.is-cards tbody tr:has\(> \[data-card\]\) > \[data-card="meta"\]:is\(\.cell-counts, :nth-child\(2\)\):not\(:empty\)::after \{ content: none; \}/);
});
