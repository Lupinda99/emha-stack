// Jede App hält BYTE-IDENTISCHE Kopien der Client-Bibliotheken aus customers/client/ unter
// <app>/lib/. Driftet eine Kopie, bricht dieser Test — und damit die CI.
//
// Im Image liegt nur das Verzeichnis customers/, nicht der ganze Klon: fehlt das Repo daneben,
// wird der Test übersprungen statt zu scheitern.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const { COCKPIT_APPS } = require("../lib/apps");

// speak führt ebenfalls eine eigene Kundenliste; seit 2026-09-22 auch mit Cockpit-Kachel.
const SYNC_APPS = [...new Set([...COCKPIT_APPS.map((a) => a.slug), "speak"])].filter((s) => s !== "customers");
// Erzeuger von Ereignissen (Katalog `producer` in client/stack-events.js) — jeder hält eine Kopie.
// customers selbst schreibt direkt (lib/console/events.js) und braucht keine.
const EVENT_APPS = ["tickets", "status", "doku", "know", "share", "pass", "settings", "portal", "runbooks"];

const CLIENT_DIR = path.join(__dirname, "..", "client");
const REPO = path.join(__dirname, "..", "..");

function repoAvailable() {
  return fs.existsSync(path.join(REPO, "shared")) && fs.existsSync(path.join(REPO, "docs"));
}

// Vergleicht die Kopien einer kanonischen Datei. `required` sind die Apps, deren Kopie vorhanden
// sein MUSS; alle anderen werden nur geprüft, wenn sie schon angebunden sind.
function checkCopies(t, file, apps, required) {
  const canonical = path.join(CLIENT_DIR, file);
  assert.ok(fs.existsSync(canonical), `customers/client/${file} fehlt`);
  if (!repoAvailable()) {
    t.skip("Repo liegt nicht daneben (Image-Kontext) — Kopien können nicht verglichen werden");
    return;
  }
  const bytes = fs.readFileSync(canonical);
  for (const app of apps) {
    const copy = path.join(REPO, app, "lib", file);
    if (!fs.existsSync(copy)) {
      assert.ok(!required.includes(app), `${app}/lib/${file} fehlt — Datei aus customers/client/ kopieren`);
      continue; // App noch nicht angebunden
    }
    assert.ok(
      bytes.equals(fs.readFileSync(copy)),
      `${app}/lib/${file} weicht von customers/client/${file} ab — Datei aus customers/client/ erneut kopieren`
    );
  }
}

test("client/customers-sync.js ist vorhanden und exportiert die vereinbarten Namen", () => {
  const mod = require(path.join(CLIENT_DIR, "customers-sync.js"));
  for (const name of ["createCustomerSync", "sqliteAdapter", "pgAdapter", "CustomersUnavailableError"]) {
    assert.ok(mod[name], `Export ${name} fehlt`);
  }
});

test("client/stack-events.js ist vorhanden und exportiert die vereinbarten Namen", () => {
  const mod = require(path.join(CLIENT_DIR, "stack-events.js"));
  for (const name of ["createEventEmitter", "sqliteOutbox", "pgOutbox", "validateEvent", "EVENT_TYPES"]) {
    assert.ok(mod[name], `Export ${name} fehlt`);
  }
  assert.equal(mod.SCHEMA, "stack.event/1");
});

test("Die customers-sync-Kopien der Apps sind byteweise identisch", (t) => {
  checkCopies(t, "customers-sync.js", SYNC_APPS, []);
});

test("Die stack-events-Kopien der Apps sind byteweise identisch", (t) => {
  checkCopies(t, "stack-events.js", EVENT_APPS, EVENT_APPS);
});

// Paket P7 auto-vorgaenge: Kundenschalter „Automatische Vorgänge" (doku, status, tickets fragen sie ab).
const AUTOMATION_APPS = ["doku", "status", "tickets"];

test("client/customer-automation.js ist vorhanden und exportiert die vereinbarten Namen", () => {
  const mod = require(path.join(CLIENT_DIR, "customer-automation.js"));
  for (const name of ["createCustomerAutomation", "decide", "normalizeTicketMode", "ticketModeFromLegacy", "TICKET_MODES"]) {
    assert.ok(mod[name], `Export ${name} fehlt`);
  }
});

test("Die customer-automation-Kopien der Apps sind byteweise identisch", (t) => {
  checkCopies(t, "customer-automation.js", AUTOMATION_APPS, AUTOMATION_APPS);
});

test("Jeder Erzeuger des Katalogs hält eine Kopie der Bibliothek", () => {
  const { PRODUCERS } = require(path.join(CLIENT_DIR, "stack-events.js"));
  assert.deepEqual([...PRODUCERS].filter((p) => p !== "customers").sort(), [...EVENT_APPS].sort());
});
