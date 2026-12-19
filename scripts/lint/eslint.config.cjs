// ESLint minimal (Architektur-Review M5, 2026-11-18): fängt Tippfehler in Bezeichnern (no-undef),
// tote Variablen (no-unused-vars, nur Warnung) und require()-Pfade ins Leere (n/no-missing-require,
// das Node-Gegenstück zu import/no-unresolved) — bevor ein Browser-Check oder MODULE_NOT_FOUND im
// Container es zeigt. Bewusst kein Stilregelwerk.
//
// Aufruf (scripts/ci.sh): im Image stack-lint (scripts/lint/Dockerfile) mit dem Repo unter /repo:
//   eslint -c scripts/lint/eslint.config.cjs .
// CommonJS, damit `require` die Pakete über NODE_PATH=/lint/node_modules findet (ESM-Importe
// kennen NODE_PATH nicht).
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const globals = require("globals");
const nodePlugin = require("eslint-plugin-n");

const ROOT = path.join(__dirname, "..", "..");

// Fremdpakete je App: im CI-Container gibt es keine node_modules der Apps — n/no-missing-require
// soll dort nur Pfade (./x, ../lib/y) prüfen, Paketnamen aus package.json gelten als vorhanden.
function appsWithPackage() {
  return fs
    .readdirSync(ROOT, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(ROOT, e.name, "package.json")))
    .map((e) => e.name)
    .filter((app) => app !== "scripts");
}
function depsOf(dir) {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, dir, "package.json"), "utf8"));
  return Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies });
}

// @emha/stack-core (packages/stack-core) liegt im Image unter node_modules; ob jeder Verweis darauf
// eine vorhandene Datei trifft, prüft packages/stack-core/test/core.test.js.
const CORE_PKG = "@emha/stack-core";

const BROWSER = ["*/public/**/*.js", "shared/*.js", "dashboard/*.js", "authbrand/*.js"];
const BROWSER_TESTS = ["*/public/**/*.test.js", "shared/*.test.js"];
const BASE_RULES = {
  "no-undef": "error",
  "no-unused-vars": ["warn", { args: "none", caughtErrors: "none", ignoreRestSiblings: true }],
};

module.exports = [
  { linterOptions: { reportUnusedDisableDirectives: "off" } },
  {
    ignores: [
      // Caddy-Vorlage mit {{ }} (templates-Direktive in shared/Caddyfile), kein gültiges JS
      "shared/brand.js",
      "**/node_modules/**",
      "**/*.min.js",
      "agent/**",
      "docs/**",
      "authentik/**",
      "caddy/**",
      "remote/**",
      // Fremdcode, unverändert eingebunden
      "authbrand/qrcode.js",
      "pass/public/lib/**",
      "*/public/vendor/**", // gebündeltes three.js (doku/public/vendor/three), nicht unser Code
      "shared/fonts/**",
      // Erzeugte Kunden-Websites und Vorlagen
      "sites/sites/**",
      "sites/templates/**",
    ],
  },
  {
    files: ["**/*.js", "**/*.cjs"],
    // Browser-Dateien nicht, ihre Tests (laufen unter Node) aber schon.
    ignores: [...BROWSER, ...BROWSER_TESTS.map((p) => `!${p}`)],
    languageOptions: { ecmaVersion: 2024, sourceType: "commonjs", globals: { ...globals.node } },
    plugins: { n: nodePlugin },
    rules: { ...BASE_RULES, "n/no-missing-require": ["error", { allowModules: [CORE_PKG] }] },
  },
  {
    files: ["**/*.mjs"],
    languageOptions: { ecmaVersion: 2024, sourceType: "module", globals: { ...globals.node } },
    rules: BASE_RULES,
  },
  // Tests: node:test-Globale gibt es nicht, aber Hilfsmuster wie `t` werden oft nicht benutzt.
  {
    files: ["**/*.test.js"],
    rules: { "no-unused-vars": "off" },
  },
  // Je App die eigenen Pakete als bekannt melden.
  ...appsWithPackage().map((app) => ({
    files: [`${app}/**/*.js`],
    ignores: [...BROWSER, ...BROWSER_TESTS.map((p) => `!${p}`)],
    rules: { "n/no-missing-require": ["error", { allowModules: [...depsOf(app), CORE_PKG] }] },
  })),
  {
    files: ["scripts/lint/**/*.cjs"],
    rules: { "n/no-missing-require": ["error", { allowModules: depsOf("scripts/lint") }] },
  },
  // Browser: klassische Skripte teilen sich den globalen Namensraum (app.js ruft Funktionen aus
  // device-table-ui.js usw.). no-undef sieht nur eine Datei und meldet dort Fremdglobale — deshalb
  // im Browser zunächst nur als Warnung (scripts/ci.sh zählt sie, blockiert aber nicht).
  {
    files: BROWSER,
    ignores: BROWSER_TESTS,
    languageOptions: { ecmaVersion: 2024, sourceType: "script", globals: { ...globals.browser } },
    rules: { ...BASE_RULES, "no-undef": "warn" },
  },
  // ES-Module im Browser (dynamischer import() beim Öffnen der 3D-Ansicht): sourceType module statt script.
  {
    files: ["doku/public/racks-3d.js"],
    languageOptions: { ecmaVersion: 2024, sourceType: "module", globals: { ...globals.browser } },
    rules: { ...BASE_RULES, "no-undef": "warn" },
  },
  // Universelle Module (Node per module.exports, Browser per window.*): object-ref.js liegt als
  // byte-gleiche Kopie in mehreren lib/-Ordnern (scripts/test/object-ref-copies.test.js).
  {
    files: ["**/object-ref.js"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
];
