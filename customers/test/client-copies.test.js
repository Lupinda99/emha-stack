// Jede App hält eine BYTE-IDENTISCHE Kopie von client/customers-sync.js unter
// <app>/lib/customers-sync.js. Driftet eine Kopie, bricht dieser Test — und damit die CI.
//
// Im Image liegt nur das Verzeichnis customers/, nicht der ganze Klon: fehlt das Repo daneben,
// wird der Test übersprungen statt zu scheitern.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const { COCKPIT_APPS } = require("../lib/apps");

// speak führt ebenfalls eine eigene Kundenliste, hat aber keine Cockpit-Kachel.
const APPS = [...COCKPIT_APPS.map((a) => a.slug), "speak"];

const CANONICAL = path.join(__dirname, "..", "client", "customers-sync.js");
const REPO = path.join(__dirname, "..", "..");

test("client/customers-sync.js ist vorhanden und exportiert die vereinbarten Namen", () => {
  assert.ok(fs.existsSync(CANONICAL));
  const mod = require(CANONICAL);
  for (const name of ["createCustomerSync", "sqliteAdapter", "pgAdapter", "CustomersUnavailableError"]) {
    assert.ok(mod[name], `Export ${name} fehlt`);
  }
});

test("Die Kopien der Apps sind byteweise identisch", (t) => {
  if (!fs.existsSync(path.join(REPO, "shared")) || !fs.existsSync(path.join(REPO, "docs"))) {
    t.skip("Repo liegt nicht daneben (Image-Kontext) — Kopien können nicht verglichen werden");
    return;
  }
  const canonical = fs.readFileSync(CANONICAL);
  const checked = [];
  for (const app of APPS) {
    const copy = path.join(REPO, app, "lib", "customers-sync.js");
    if (!fs.existsSync(copy)) continue; // App noch nicht angebunden
    checked.push(app);
    const bytes = fs.readFileSync(copy);
    assert.ok(
      canonical.equals(bytes),
      `${app}/lib/customers-sync.js weicht von customers/client/customers-sync.js ab — Datei aus customers/client/ erneut kopieren`
    );
  }
  assert.ok(Array.isArray(checked));
});
