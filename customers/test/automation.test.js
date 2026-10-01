// Kundenschalter „Automatische Vorgänge" (Paket P7 auto-vorgaenge): Migration 16, interne Route
// GET /api/internal/customers/:id/automation (Allowlist doku, status, tickets), Schreibweg der
// Kundenakte PUT /api/customers/:id/automation (Recht „Kunden bearbeiten", Änderungsprotokoll) und
// die Karte „Automatik" in der Kundenakte.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { setup, caller, listen, AUTH } = require("./helper");

setup("customers-automation-");
const { createApp } = require("../server");
const { openDb, migrate } = require("../lib/db");
const { matchRoute } = require("../lib/caller-auth");
const P = require("../lib/permissions");

const APP_SECRETS = new Map([["doku", "d-sec"], ["status", "s-sec"], ["tickets", "t-sec"], ["go", "g-sec"], ["settings", "set-sec"]]);
const as = (app) => ({ "X-Internal-Auth": APP_SECRETS.get(app), "X-Stack-Caller": app });

let server;
let base = "";
const call = caller(() => base);

before(async () => {
  server = await listen(createApp({ appSecrets: APP_SECRETS, log: { warn: () => {} } }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

// --- Migration 16 -----------------------------------------------------------------------------------
test("Migration 16: beide Schalter mit Vorgabe an, auch für Kunden von vorher; Versionsliste aufsteigend", () => {
  const { MIGRATIONS } = require("../lib/db");
  const db = openDb(":memory:");
  migrate(db);
  const cols = db.prepare("PRAGMA table_info(customers)").all();
  const at = cols.find((c) => c.name === "auto_tickets");
  const ar = cols.find((c) => c.name === "auto_tickets_resolve");
  assert.ok(at && ar, "Spalten auto_tickets und auto_tickets_resolve fehlen");
  assert.equal(String(at.dflt_value), "1");
  assert.equal(String(ar.dflt_value), "1");
  assert.ok(db.prepare("SELECT 1 FROM schema_version WHERE version = 16").get());
  const versions = db.prepare("SELECT version FROM schema_version ORDER BY version").all().map((r) => r.version);
  assert.ok(versions.includes(14) && versions.includes(16));
  const list = MIGRATIONS.map((m) => m.version);
  assert.deepEqual(list, [...list].sort((a, b) => a - b), "MIGRATIONS aufsteigend");
  assert.equal(new Set(list).size, list.length, "keine Nummer doppelt");
  // Bestandskunde aus der Zeit vor 16: Migration 16 noch einmal auf einer Datenbank ohne die Spalten.
  const legacy = openDb(":memory:");
  migrate(legacy);
  legacy.exec("ALTER TABLE customers DROP COLUMN auto_tickets; ALTER TABLE customers DROP COLUMN auto_tickets_resolve; DELETE FROM schema_version WHERE version = 16;");
  legacy.prepare("INSERT INTO customers (id, name, name_norm, created_at, updated_at, version) VALUES ('alt', 'Alt GmbH', 'alt gmbh', 1, 1, 1)").run();
  migrate(legacy);
  const row = legacy.prepare("SELECT auto_tickets, auto_tickets_resolve FROM customers WHERE id = 'alt'").get();
  assert.deepEqual({ ...row }, { auto_tickets: 1, auto_tickets_resolve: 1 }, "Bestandskunden: an/an");
});

// --- Allowlist + interne Route ----------------------------------------------------------------------
test("Allowlist: Automatik-Schalter lesen nur doku, status, tickets", () => {
  assert.deepEqual(matchRoute("GET", "/customers/abc/automation").apps, ["doku", "status", "tickets"]);
  assert.equal(matchRoute("PUT", "/customers/abc/automation"), null, "intern gibt es keinen Schreibweg");
});

test("interne Route: Vorgabe an/an; doku, status, tickets 200, andere Dienste 403, unbekannt 404", async () => {
  const c = (await call("POST", "/api/customers", { body: { name: "Automatik GmbH" }, headers: AUTH })).data.customer;
  assert.deepEqual(c.automation, { autoTickets: true, autoResolve: true });
  for (const app of ["doku", "status", "tickets"]) {
    const r = await call("GET", `/api/internal/customers/${c.id}/automation`, { headers: as(app) });
    assert.equal(r.status, 200, app);
    assert.deepEqual(r.data, { customerId: c.id, autoTickets: true, autoResolve: true });
  }
  assert.equal((await call("GET", `/api/internal/customers/${c.id}/automation`, { headers: as("go") })).status, 403);
  assert.equal((await call("GET", `/api/internal/customers/${c.id}/automation`, { headers: as("settings") })).status, 403);
  assert.equal((await call("GET", `/api/internal/customers/${c.id}/automation`, { headers: {} })).status, 401);
  assert.equal((await call("GET", "/api/internal/customers/gibt-es-nicht/automation", { headers: as("tickets") })).status, 404);
});

// --- Schreibweg der Kundenakte ----------------------------------------------------------------------
test("PUT /api/customers/:id/automation: ablehnende Prüfung, Speichern, Protokoll, Version, interne Route", async () => {
  const c = (await call("POST", "/api/customers", { body: { name: "Zahnarztpraxis Test" }, headers: AUTH })).data.customer;
  assert.equal((await call("PUT", `/api/customers/${c.id}/automation`, { body: { autoTickets: "nein" }, headers: AUTH })).status, 400);
  assert.equal((await call("PUT", `/api/customers/${c.id}/automation`, { body: {}, headers: AUTH })).status, 400);
  assert.equal((await call("PUT", `/api/customers/${c.id}/automation`, { body: { autoResolve: 0 }, headers: AUTH })).status, 400);
  const unchanged = (await call("GET", `/api/customers/${c.id}`, { headers: AUTH })).data.customer;
  assert.equal(unchanged.version, c.version, "abgelehnte Anfragen speichern nichts");

  const r = await call("PUT", `/api/customers/${c.id}/automation`, { body: { autoResolve: false }, headers: AUTH });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.customer.automation, { autoTickets: true, autoResolve: false });
  assert.ok(r.data.customer.version > c.version, "Änderung zählt die Version hoch");
  const internal = await call("GET", `/api/internal/customers/${c.id}/automation`, { headers: as("tickets") });
  assert.deepEqual(internal.data, { customerId: c.id, autoTickets: true, autoResolve: false });

  const log = await call("GET", `/api/customers/${c.id}/changes?kind=automatik`, { headers: AUTH });
  assert.equal(log.status, 200);
  assert.equal(log.data.changes.length, 1);
  assert.match(log.data.changes[0].summary, /Automatik geändert: Automatisch schließen bei Entwarnung/);
  assert.deepEqual(log.data.changes[0].diff.map((d) => [d.from, d.to]), [["an", "aus"]]);
  assert.equal(log.data.kinds.automatik, "Automatik");

  // Ohne Änderung kein neuer Protokolleintrag.
  await call("PUT", `/api/customers/${c.id}/automation`, { body: { autoResolve: false }, headers: AUTH });
  assert.equal((await call("GET", `/api/customers/${c.id}/changes?kind=automatik`, { headers: AUTH })).data.changes.length, 1);
  assert.equal((await call("PUT", "/api/customers/gibt-es-nicht/automation", { body: { autoTickets: false }, headers: AUTH })).status, 404);
});

test("zusammengeführter Kunde: die interne Route liefert die Schalter des Ziels", async () => {
  const target = (await call("POST", "/api/customers", { body: { name: "Ziel Kanzlei" }, headers: AUTH })).data.customer;
  const source = (await call("POST", "/api/customers", { body: { name: "Quelle Kanzlei" }, headers: AUTH })).data.customer;
  await call("PUT", `/api/customers/${target.id}/automation`, { body: { autoTickets: false, autoResolve: false }, headers: AUTH });
  const merged = await call("POST", `/api/customers/${source.id}/merge`, { body: { targetId: target.id }, headers: AUTH });
  assert.equal(merged.status, 200, JSON.stringify(merged.data));
  const r = await call("GET", `/api/internal/customers/${source.id}/automation`, { headers: as("doku") });
  assert.deepEqual(r.data, { customerId: target.id, autoTickets: false, autoResolve: false });
});

test("Recht: der Schreibweg verlangt „Kunden bearbeiten“", () => {
  assert.equal(P.ruleFor("PUT", "/api/customers/abc/automation"), "customers.bearbeiten");
  assert.equal(P.ruleFor("PUT", "/api/customers/abc/automation/"), "customers.bearbeiten");
});

// --- Karte „Automatik" in der Kundenakte (DOM-Test über das echte Skript) ---------------------------
function akteSandbox({ editable }) {
  const src = fs.readFileSync(path.join(__dirname, "..", "public", "akte.js"), "utf8");
  const escapeHtml = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  const ctx = { escapeHtml, me: { isAdmin: false, abilities: {} }, meta: {}, can: (k) => editable && k === "customers.bearbeiten", console };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return ctx;
}

test("Karte „Automatik“: zwei Schalter (switch-line) mit Zustand als Wort, Erklärtext; ohne Recht nur Anzeige", () => {
  const edit = akteSandbox({ editable: true });
  const html = edit.automationCardHtml({ id: "k1", automation: { autoTickets: true, autoResolve: false } });
  assert.match(html, /<section class="card" data-fold="automation"/);
  assert.match(html, /<h2>Automatik<\/h2>/);
  const switches = html.match(/<label class="switch-line"><input type="checkbox" role="switch" id="auto-(tickets|resolve)"[^>]*>/g) || [];
  assert.equal(switches.length, 2);
  assert.match(html, /id="auto-tickets"[^>]*checked/);
  assert.doesNotMatch(html, /id="auto-resolve"[^>]*checked/);
  assert.match(html, /Automatische Vorgänge aus Störungen und Alarmen/);
  assert.match(html, /Automatisch schließen bei Entwarnung/);
  assert.match(html, /✓ an/);
  assert.match(html, /– aus/);
  assert.match(html, /Kundenvorgabe/, "Erklärtext nennt die Dreistufe an Check und Monitor");

  const view = akteSandbox({ editable: false }).automationCardHtml({ id: "k1", automation: { autoTickets: false, autoResolve: false } });
  assert.doesNotMatch(view, /role="switch"/);
  assert.equal((view.match(/– aus/g) || []).length, 2);
  assert.match(view, /Kunden bearbeiten/, "Hinweis, wer ändern darf");

  // Fehlt die Angabe (alter Stand), gilt die Vorgabe an/an.
  const legacy = edit.automationCardHtml({ id: "k1" });
  assert.match(legacy, /id="auto-tickets"[^>]*checked/);
  assert.match(legacy, /id="auto-resolve"[^>]*checked/);
});

test("Kundenakte bindet die Karte ein und speichert über PUT …/automation", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  assert.match(app, /c\.purgedAt \? "" : automationCardHtml\(c\)/);
  assert.match(app, /wireAutomationCard\(c\)/);
  const akte = fs.readFileSync(path.join(__dirname, "..", "public", "akte.js"), "utf8");
  assert.match(akte, /\/api\/customers\/\$\{encodeURIComponent\(c\.id\)\}\/automation`, \{ method: "PUT"/);
});
