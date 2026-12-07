// Browser-Netz (scripts/e2e): Teile ohne Browser — Konfiguration, TOTP, App-Liste, Einbindung in promote.sh.
// Die Abläufe selbst laufen nur gegen eine echte Installation (docs/betrieb/browser-netz.md).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const E2E = path.join(__dirname, "..", "e2e");
const load = (rel) => import(pathToFileURL(path.join(E2E, rel)).href);

test("loadConfig: ohne Zugangsdaten übersprungen, nie ein Standardwert", async () => {
  const { loadConfig } = await load("lib/config.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-cfg-"));
  const env = { E2E_ENV_FILE: path.join(dir, "gibt-es-nicht.env") };
  const res = loadConfig(env);
  assert.ok(res.skip && /E2E_BASE_DOMAIN/.test(res.skip), res.skip);
  assert.equal(res.config, undefined);
});

test("loadConfig: Datei und Umgebung, Umgebung gewinnt", async () => {
  const { loadConfig } = await load("lib/config.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-cfg-"));
  const file = path.join(dir, "e2e.env");
  fs.writeFileSync(file, '# Kommentar\nE2E_BASE_DOMAIN=example.org\nE2E_USER="tester"\nE2E_PASSWORD=\'pw wert\'\nE2E_CUSTOMER=Test GmbH\nE2E_READONLY_USER=nur\nE2E_READONLY_PASSWORD=lesen\n');
  const { config, skip } = loadConfig({ E2E_ENV_FILE: file, E2E_USER: "aus-umgebung", E2E_ONLY: "1, 3" });
  assert.equal(skip, undefined);
  assert.equal(config.domain, "example.org");
  assert.equal(config.admin.user, "aus-umgebung");
  assert.equal(config.admin.password, "pw wert");
  assert.equal(config.customer, "Test GmbH");
  assert.deepEqual(config.readonly, { user: "nur", password: "lesen", totp: "" });
  assert.deepEqual([...config.only], [1, 3]);
});

test("loadConfig: Basisdomain muss eine Domain sein", async () => {
  const { loadConfig } = await load("lib/config.mjs");
  const res = loadConfig({ E2E_ENV_FILE: "/gibt/es/nicht", E2E_BASE_DOMAIN: "x/../y", E2E_USER: "u", E2E_PASSWORD: "p" });
  assert.match(res.skip, /Domain/);
});

test("totp: Testvektor aus RFC 6238 (Zeit 59 s, sechs Stellen)", async () => {
  const { totp, totpCounter } = await load("lib/totp.mjs");
  assert.equal(totpCounter(59000), 1);
  assert.equal(totp("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 1), "287082");
});

test("appSlugs: aus shared/links.js abgeleitet", async () => {
  const { appSlugs } = await load("lib/helpers.mjs");
  const slugs = appSlugs();
  for (const slug of ["dashboard", "doku", "tickets", "settings", "portal"]) assert.ok(slugs.includes(slug), slug);
  const links = fs.readFileSync(path.join(__dirname, "..", "..", "shared", "links.js"), "utf8");
  for (const slug of slugs) assert.ok(links.includes(` ${slug}: `), `${slug} steht nicht in links.js`);
});

test("Suite: Playwright einzige Abhängigkeit, Lockdatei da, Zugangsdaten nicht im Code", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(E2E, "package.json"), "utf8"));
  assert.deepEqual(Object.keys(pkg.dependencies), ["playwright"]);
  assert.ok(fs.existsSync(path.join(E2E, "package-lock.json")));
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === "node_modules" || e.name === "out" ? [] : e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  for (const file of walk(E2E).filter((f) => f.endsWith(".mjs"))) {
    const text = fs.readFileSync(file, "utf8");
    assert.ok(!/emha\.app|emha01|moritz|haeberle/i.test(text), `${path.relative(E2E, file)}: Hostname/Name im Code`);
    assert.ok(!/https?:\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(text.replace(/https:\/\/\$\{[^}]+\}/g, "")), `${path.relative(E2E, file)}: fester Hostname im Code`);
  }
});

test("promote.sh: Browser-Netz zuletzt und ohne Einfluss auf den Exitcode", () => {
  const sh = fs.readFileSync(path.join(__dirname, "..", "promote.sh"), "utf8");
  const at = sh.indexOf("scripts/e2e/node_modules/playwright");
  assert.ok(at > sh.indexOf('echo "Produktiv auf'), "Browser-Netz muss nach dem Umschalten laufen");
  assert.match(sh.slice(at), /\|\| echo "Browser-Netz: ROT/, "Fehler der Suite darf promote nicht abbrechen (set -e)");
  assert.match(sh.slice(at), /stack-e2e\.env/);
});
