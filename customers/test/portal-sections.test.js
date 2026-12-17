// P9 portal-eins: Abschnittsschalter je Kunde (customers.portal_sections_json, Migration 17).
// Vorgabe AUS: ein Abschnitt (Status, Dateien) erscheint im Kundenportal erst, wenn ihn jemand mit
// dem Recht „Kundenportal freischalten“ in der Kundenakte einschaltet. Der Live-Check liefert die
// freigeschalteten Abschnitte im signierten Kontext UND im Klartext (nur für die Navigation).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "settings", "share", "sites", "speak", "status", "tickets"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const fs = require("fs");
const path = require("path");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH, USER } = require("./helper");

setup("customers-portal-sections-");
process.env.PORTAL_CONTEXT_SECRET = "portal-context-test-secret";
const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const portalContext = require("@emha/stack-core/portal-context");
const S = require("../lib/portal-sections");

let server;
let base = "";
const call = caller(() => base);
const PORTAL = require("@emha/stack-core/service-auth-testkit").headers("portal", "customers"); // Dienst-Token (vf-w3b-auth)

before(async () => {
  server = await listen(createApp());
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

// --- Bibliothek ----------------------------------------------------------------------------------

test("parse: fehlende Schlüssel und kaputtes JSON gelten als aus", () => {
  assert.deepEqual(S.parse(null), { status: false, files: false, devices: false });
  assert.deepEqual(S.parse("{kaputt"), { status: false, files: false, devices: false });
  assert.deepEqual(S.parse('{"status":true}'), { status: true, files: false, devices: false });
  assert.deepEqual(S.parse('{"status":"ja","files":1,"devices":"an","fremd":true}'), { status: false, files: false, devices: false }, "nur echte Wahrheitswerte zählen");
  assert.deepEqual(S.parse("[]"), { status: false, files: false, devices: false });
});

test("validate: nur bekannte Schlüssel, nur Wahrheitswerte -- sonst Ablehnung", () => {
  assert.deepEqual(S.validate({ status: true }), { value: { status: true } });
  assert.deepEqual(S.validate({ status: false, files: true }), { value: { status: false, files: true } });
  assert.ok(S.validate({ status: "true" }).error);
  assert.ok(S.validate({ tickets: true }).error, "unbekannter Abschnitt");
  assert.ok(S.validate({}).error, "leerer Rumpf");
  assert.ok(S.validate(null).error);
  assert.ok(S.validate([true]).error);
});

test("enabledKeys: nur eingeschaltete Abschnitte in fester Reihenfolge", () => {
  assert.deepEqual(S.enabledKeys({ devices: true, files: true, status: true }), ["status", "files", "devices"]);
  assert.deepEqual(S.enabledKeys({ status: false, files: false }), []);
});

// --- Migration -----------------------------------------------------------------------------------

test("Migration 17: Spalte mit Vorgabe „alles aus“, Version eingetragen", () => {
  const db = getDb();
  assert.ok(db.prepare("SELECT 1 FROM schema_version WHERE version = 17").get());
  const col = db.prepare("PRAGMA table_info(customers)").all().find((c) => c.name === "portal_sections_json");
  assert.ok(col, "Spalte vorhanden");
  assert.equal(col.notnull, 1);
  assert.deepEqual(JSON.parse(col.dflt_value.replace(/^'|'$/g, "")), { status: false, files: false });
});

// --- Route + Live-Check --------------------------------------------------------------------------

let customer;
let contact;

test("Vorbereitung: Kunde mit Portal an und einem Ansprechpartner mit Zugang", async () => {
  const c = await call("POST", "/api/customers", { body: { name: "Musterbau Abschnitte GmbH" } });
  customer = c.data.customer;
  assert.deepEqual(customer.portalSections, { status: false, files: false, devices: false }, "Vorgabe: alles aus");
  const k = await call("POST", `/api/customers/${customer.id}/contacts`, { body: { name: "Petra Bau", email: "petra@bau.example", isPrimary: true } });
  contact = k.data.contact;
  assert.equal((await call("PUT", `/api/customers/${customer.id}`, { body: { portalEnabled: 1 } })).status, 200);
});

test("ohne Recht „Kundenportal freischalten“: 403, nichts gespeichert", async () => {
  const r = await call("PUT", `/api/customers/${customer.id}/portal-sections`, { body: { status: true }, headers: USER });
  assert.equal(r.status, 403);
  const check = await call("GET", `/api/customers/${customer.id}`);
  assert.deepEqual(check.data.customer.portalSections, { status: false, files: false, devices: false });
});

test("ungültiger Rumpf: 400, nichts gespeichert", async () => {
  assert.equal((await call("PUT", `/api/customers/${customer.id}/portal-sections`, { body: { status: "ja" } })).status, 400);
  assert.equal((await call("PUT", `/api/customers/${customer.id}/portal-sections`, { body: { geheim: true } })).status, 400);
  const check = await call("GET", `/api/customers/${customer.id}`);
  assert.deepEqual(check.data.customer.portalSections, { status: false, files: false, devices: false });
});

test("Live-Check bei Vorgabe: keine Abschnitte im Kontext und in der Antwort", async () => {
  const live = await call("GET", `/api/internal/portal/contacts/${contact.id}`, { headers: PORTAL });
  assert.equal(live.status, 200);
  assert.deepEqual(live.data.sections, []);
  const ctx = portalContext.verify(live.data.context, process.env.PORTAL_CONTEXT_SECRET);
  assert.deepEqual(ctx.sections, []);
});

test("Admin schaltet Status ein: Teilaktualisierung, Protokoll, Kontext trägt den Abschnitt", async () => {
  const r = await call("PUT", `/api/customers/${customer.id}/portal-sections`, { body: { status: true } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.customer.portalSections, { status: true, files: false, devices: false });
  const r2 = await call("PUT", `/api/customers/${customer.id}/portal-sections`, { body: { files: true } });
  assert.deepEqual(r2.data.customer.portalSections, { status: true, files: true, devices: false }, "der andere Schalter bleibt stehen");

  const detail = await call("GET", `/api/customers/${customer.id}`);
  const entries = detail.data.changes.filter((ch) => ch.kind === "portal" && /Abschnitt/.test(ch.summary));
  assert.equal(entries.length, 2, "jede Änderung steht im Protokoll der Kundenakte");
  assert.match(entries.map((e) => e.summary).join(" | "), /Status: an/);

  const live = await call("GET", `/api/internal/portal/contacts/${contact.id}`, { headers: PORTAL });
  assert.deepEqual(live.data.sections, ["status", "files"]);
  const ctx = portalContext.verify(live.data.context, process.env.PORTAL_CONTEXT_SECRET);
  assert.deepEqual(ctx.sections, ["status", "files"]);
});

test("Wiederholen ohne Änderung schreibt keinen neuen Protokolleintrag", async () => {
  const before = (await call("GET", `/api/customers/${customer.id}`)).data.changes.length;
  assert.equal((await call("PUT", `/api/customers/${customer.id}/portal-sections`, { body: { status: true } })).status, 200);
  const afterCount = (await call("GET", `/api/customers/${customer.id}`)).data.changes.length;
  assert.equal(afterCount, before);
});

test("ausgeschaltet: Abschnitt verschwindet sofort aus dem nächsten Kontext", async () => {
  await call("PUT", `/api/customers/${customer.id}/portal-sections`, { body: { files: false } });
  const live = await call("GET", `/api/internal/portal/contacts/${contact.id}`, { headers: PORTAL });
  assert.deepEqual(live.data.sections, ["status"]);
});

test("Geräte: Vorgabe aus, eigener Schalter, im signierten Kontext, wieder aus", async () => {
  assert.deepEqual(S.validate({ devices: true }), { value: { devices: true } });
  assert.ok(S.validate({ devices: "ja" }).error, "nur echte Wahrheitswerte");
  assert.equal(S.labelOf("devices"), "Geräte");
  const off = await call("GET", `/api/internal/portal/contacts/${contact.id}`, { headers: PORTAL });
  assert.ok(!off.data.sections.includes("devices"), "Vorgabe aus");
  const on = await call("PUT", `/api/customers/${customer.id}/portal-sections`, { body: { devices: true } });
  assert.equal(on.status, 200);
  assert.equal(on.data.customer.portalSections.devices, true);
  const live = await call("GET", `/api/internal/portal/contacts/${contact.id}`, { headers: PORTAL });
  assert.ok(live.data.sections.includes("devices"));
  assert.ok(portalContext.verify(live.data.context, process.env.PORTAL_CONTEXT_SECRET).sections.includes("devices"), "doku prüft den Abschnitt im signierten Kontext");
  await call("PUT", `/api/customers/${customer.id}/portal-sections`, { body: { devices: false } });
  const after = await call("GET", `/api/internal/portal/contacts/${contact.id}`, { headers: PORTAL });
  assert.ok(!after.data.sections.includes("devices"));
});

test("unbekannter oder gelöschter Kunde: 404", async () => {
  assert.equal((await call("PUT", "/api/customers/gibt-es-nicht/portal-sections", { body: { status: true } })).status, 404);
});

// --- Oberfläche ----------------------------------------------------------------------------------

test("Kundenakte: je Abschnitt ein zentraler Schalter, nur mit Recht, Status mit Wort", () => {
  const js = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  assert.match(js, /PORTAL_SECTION_LABELS/);
  assert.match(js, /<label class="switch-line"><input type="checkbox" role="switch" class="portal-section-toggle" data-section="\$\{/);
  assert.match(js, /\/portal-sections`, \{ method: "PUT"/);
  // Ohne Recht nur die Anzeige (Wort, nicht nur Farbe).
  assert.match(js, /portalSections\[[^\]]+\] \? okText\("an"\) : offText\("aus"\)/);
  const field = js.slice(js.indexOf("function portalSectionsFieldHtml"), js.indexOf("function portalCardHtml"));
  assert.match(field, /can\("customers\.portal"\)[\s\S]{0,400}portal-section-toggle/);
  // Live-Befund Welle B: auch neben dem Schalter steht das Zustandswort (wie die Karte Automatik).
  assert.match(field, /portal-section-toggle[^`]*<\/label>\$\{state\(key\)\}/);
  const card = js.slice(js.indexOf("function portalCardHtml"), js.indexOf("async function renderCustomerDetail"));
  assert.match(card, /c\.portalEnabled \? portalSectionsFieldHtml\(c\)/, "nur bei eingeschaltetem Portal");
});
