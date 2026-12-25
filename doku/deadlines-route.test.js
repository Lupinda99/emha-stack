// deadlines-route.test.js — GET /api/internal/deadlines (Paket P17 fristen): Normalform
// {kind, title, due, daysLeft, url, severity}, Kundenfilter, Zeitraum, keine Zugangsdaten-Inhalte,
// Garantie in der Attention Queue. Gemockter Pool und ein Attrappen-Request ohne express, damit die
// Datei in jedem `node --test`-Lauf läuft (auch im nackten Container ohne node_modules).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildDeadlines, buildAttention, internalConsoleRouter, deadlineSeverity } = require("./central-customers");

const CENTRAL_A = "0f9a1c2d-3e4b-4a5c-8d9e-0a1b2c3d4e5f";
const CENTRAL_B = "11111111-2222-4333-8444-555555555555";
// Donnerstag, 01.10.2026, 12:00 Berlin
const NOW = Date.UTC(2026, 9, 1, 10, 0);

function fakePool(rowsByPattern = []) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      for (const [pattern, rows] of rowsByPattern) if (pattern.test(sql)) return { rows };
      throw new Error(`Kein Fixture für Abfrage: ${sql}`);
    },
  };
}

const customers = [
  [/SELECT id, name, central_id FROM customers/, [
    { id: 7, name: "Musterbau GmbH", central_id: CENTRAL_A },
    { id: 8, name: "Kanzlei Muster", central_id: CENTRAL_B },
    { id: 9, name: "Nur lokal", central_id: null },
  ]],
];

// Zeilen in der Form von assets-routes.js' collectAblaufItems.
function rows() {
  return [
    { kind: "license", id: 1, fieldKey: "ablaufdatum", typeId: null, customerId: 7, customer: "Musterbau GmbH", typeName: "Lizenz", title: "Microsoft 365 Business", field: "Ablaufdatum", date: "2026-10-11", daysLeft: 10, url: "/kunden/7/it-doku?tab=licenses" },
    { kind: "credential", id: 2, fieldKey: "rotation", typeId: null, customerId: 7, customer: "Musterbau GmbH", typeName: "Zugangsdaten", title: "Firewall-Admin", field: "Erneuerung fällig", date: "2026-10-31", daysLeft: 30, url: "x" },
    { kind: "asset", id: 3, fieldKey: "gueltig_bis", typeId: 4, customerId: 7, customer: "Musterbau GmbH", typeName: "SSL-Zertifikat", title: "shop.example.de", field: "Gültig bis", date: "2026-11-15", daysLeft: 45, url: "x" },
    { kind: "warranty", id: 5, fieldKey: "warranty_until", typeId: null, customerId: 7, customer: "Musterbau GmbH", typeName: "Garantie", title: "Notebook Vertrieb 3", field: "Garantie bis", date: "2026-10-16", daysLeft: 15, url: "x" },
    { kind: "license", id: 6, fieldKey: "ablaufdatum", typeId: null, customerId: 8, customer: "Kanzlei Muster", typeName: "Lizenz", title: "Veeam", field: "Ablaufdatum", date: "2026-09-29", daysLeft: -2, url: "x" },
    { kind: "license", id: 7, fieldKey: "ablaufdatum", typeId: null, customerId: 9, customer: "Nur lokal", typeName: "Lizenz", title: "Lokal", field: "Ablaufdatum", date: "2026-10-05", daysLeft: 4, url: "x" },
    { kind: "m365", id: 8, fieldKey: "verlaengerung", typeId: null, customerId: 7, customer: "Musterbau GmbH", typeName: "Microsoft 365", title: "Business Premium", field: "Verlängerung (5 Lizenzen)", date: "2026-12-01", daysLeft: 61, url: "x" },
  ];
}

// Das Double filtert wie collectAblaufItems: `days` und der lokale Kunde.
function collectFrom(all, seen = []) {
  return async (opts) => {
    seen.push(opts);
    return all.filter((i) => (!opts.customerId || i.customerId === opts.customerId) && i.daysLeft <= opts.days);
  };
}

test("deadlineSeverity: <= 7 Tage und überfällig kritisch, <= 30 Warnung, sonst Hinweis", () => {
  assert.equal(deadlineSeverity(-4), "critical");
  assert.equal(deadlineSeverity(7), "critical");
  assert.equal(deadlineSeverity(8), "warning");
  assert.equal(deadlineSeverity(30), "warning");
  assert.equal(deadlineSeverity(31), "info");
  assert.equal(deadlineSeverity(null), "info");
});

test("buildDeadlines: Normalform, sortiert nach Fälligkeit, Kundenfilter über die zentrale Kennung", async () => {
  const seen = [];
  const r = await buildDeadlines(fakePool(customers), { customerCentralId: CENTRAL_A, days: 90, domain: "example.test", collectAblauf: collectFrom(rows(), seen), now: NOW });
  assert.equal(seen[0].customerId, 7, "der Filter wird in der Abfrage gesetzt, nicht erst hinterher");
  assert.deepEqual(r.items.map((i) => i.title), [
    "Microsoft 365 Business", "Notebook Vertrieb 3", "Firewall-Admin", "shop.example.de (Gültig bis)", "Business Premium (Verlängerung)",
  ]);
  assert.deepEqual(r.items.map((i) => i.kind), ["license", "warranty", "credential", "asset", "m365"]);
  for (const it of r.items) {
    assert.deepEqual(Object.keys(it).sort(), ["customer", "daysLeft", "due", "kind", "severity", "title", "url"]);
    assert.match(it.due, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(Number.isInteger(it.daysLeft));
    assert.match(it.url, /^https:\/\/doku\.example\.test\/\?customer=0f9a1c2d-/);
    assert.deepEqual(it.customer, { id: CENTRAL_A, name: "Musterbau GmbH" });
  }
  const dues = r.items.map((i) => i.due);
  assert.deepEqual(dues, [...dues].sort(), "nach Fälligkeit sortiert");
});

test("buildDeadlines: Tage werden aus dem Datum neu gerechnet (Berliner Kalendertag), Wort-Schwere stimmt", async () => {
  const r = await buildDeadlines(fakePool(customers), { customerCentralId: CENTRAL_A, days: 90, domain: "example.test", collectAblauf: collectFrom(rows()), now: NOW });
  const lic = r.items.find((i) => i.kind === "license");
  assert.equal(lic.daysLeft, 10);
  assert.equal(lic.severity, "warning");
  const warranty = r.items.find((i) => i.kind === "warranty");
  assert.equal(warranty.daysLeft, 15);
  assert.equal(warranty.title, "Notebook Vertrieb 3");
  assert.equal(warranty.url, `https://doku.example.test/?customer=${CENTRAL_A}&device=g5#/geraet`, "Garantie führt auf die Geräteseite");
  const cred = r.items.find((i) => i.kind === "credential");
  assert.equal(cred.url, `https://doku.example.test/?customer=${CENTRAL_A}#/zugangsdaten`);
  const asset = r.items.find((i) => i.kind === "asset");
  assert.equal(asset.title, "shop.example.de (Gültig bis)");
  assert.equal(asset.url, `https://doku.example.test/?customer=${CENTRAL_A}#/ablauf`);
});

test("buildDeadlines zählt an der Tagesgrenze wie die Ablauf-Ansicht (22:30 und 03:00 UTC, Berliner Kalendertag)", async () => {
  const assets = require("./assets");
  // 22:30 UTC am 01.10. ist in Berlin schon der 02.10.; 03:00 UTC am 02.10. ebenso. Garantie am 17.10.
  for (const now of [Date.parse("2026-10-01T22:30:00Z"), Date.parse("2026-10-02T03:00:00Z")]) {
    const raw = [{ ...rows()[3], date: "2026-10-17" }];
    // So rechnet collectAblaufItems (assets.daysUntil) für die Ablauf-Ansicht.
    const view = raw.map((i) => ({ ...i, daysLeft: assets.daysUntil(i.date, now) }));
    const r = await buildDeadlines(fakePool(customers), { customerCentralId: CENTRAL_A, days: 90, domain: "example.test", collectAblauf: collectFrom(view), now });
    assert.equal(view[0].daysLeft, 15, new Date(now).toISOString());
    assert.equal(r.items[0].daysLeft, 15, new Date(now).toISOString());
  }
});

test("buildDeadlines: Zeitraum begrenzt, überfällige bleiben, unbekannter Kunde ergibt eine leere Liste", async () => {
  const short = await buildDeadlines(fakePool(customers), { customerCentralId: CENTRAL_A, days: 20, domain: "example.test", collectAblauf: collectFrom(rows()), now: NOW });
  assert.deepEqual(short.items.map((i) => i.kind), ["license", "warranty"]);
  const overdue = await buildDeadlines(fakePool(customers), { customerCentralId: CENTRAL_B, days: 90, domain: "example.test", collectAblauf: collectFrom(rows()), now: NOW });
  assert.equal(overdue.items.length, 1);
  assert.equal(overdue.items[0].daysLeft, -2);
  assert.equal(overdue.items[0].severity, "critical");
  const unknown = await buildDeadlines(fakePool(customers), { customerCentralId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", days: 90, domain: "example.test", collectAblauf: collectFrom(rows()), now: NOW });
  assert.deepEqual(unknown.items, []);
});

test("buildDeadlines ohne Kunde: alle Kunden, Zeilen ohne zentrale Kennung ohne Kundenbezug", async () => {
  const r = await buildDeadlines(fakePool(customers), { days: 90, domain: "example.test", collectAblauf: collectFrom(rows()), now: NOW });
  assert.ok(r.items.some((i) => i.customer && i.customer.id === CENTRAL_B));
  const local = r.items.find((i) => i.title === "Lokal");
  assert.equal(local.customer, null);
  assert.match(local.url, /^https:\/\/doku\.example\.test\/#\/ablauf/, "ohne zentrale Kennung nur der Pfad, kein erfundener Kundenkontext");
});

test("Zugangsdaten: Name der Anwendung ja, nie Benutzername oder Passwort; doku-no-secrets sieht sie gar nicht", async () => {
  const withSecrets = rows().map((r) => (r.kind === "credential" ? { ...r, benutzername: "admin", passwort: "GEHEIM", username: "root" } : r));
  const r = await buildDeadlines(fakePool(customers), { customerCentralId: CENTRAL_A, days: 90, domain: "example.test", collectAblauf: collectFrom(withSecrets), now: NOW });
  const dump = JSON.stringify(r);
  assert.ok(r.items.some((i) => i.kind === "credential" && i.title === "Firewall-Admin"));
  for (const geheim of ["GEHEIM", "root", "benutzername", "passwort"]) assert.ok(!dump.includes(geheim), geheim);
  const hidden = await buildDeadlines(fakePool(customers), { customerCentralId: CENTRAL_A, days: 90, domain: "example.test", collectAblauf: collectFrom(withSecrets), hideCredentials: true, now: NOW });
  assert.ok(!hidden.items.some((i) => i.kind === "credential"));
  assert.ok(!JSON.stringify(hidden).includes("Firewall-Admin"));
});

// --- Middleware ---------------------------------------------------------------------------------

function call(mw, { path = "/deadlines", query = {}, headers = {}, method = "GET" } = {}) {
  return new Promise((resolve) => {
    const req = { method, path, query, header: (n) => headers[n] || headers[n.toLowerCase()] || "" };
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(body) { resolve({ status: this.statusCode, body }); },
      end() { resolve({ status: this.statusCode, body: null }); },
    };
    mw(req, res, (err) => resolve({ next: true, err }));
  });
}

function router(extra = {}) {
  return internalConsoleRouter({
    getPool: () => fakePool(customers), secret: "geheim", domain: "example.test", search: async () => [],
    collectAblauf: collectFrom(rows()), ...extra,
  });
}

test("Route: ohne oder mit falschem Secret 404, nie 403; leeres Secret lehnt alles ab", () => require("@emha/stack-core/service-auth-testkit").without("doku", async () => {
  const mw = router();
  assert.equal((await call(mw, { query: { customer: CENTRAL_A } })).status, 404);
  assert.equal((await call(mw, { headers: { "X-Internal-Auth": "falsch" } })).status, 404);
  const closed = router({ secret: "" });
  assert.equal((await call(closed, { headers: { "X-Internal-Auth": "" } })).status, 404);
}));

test("Route: Parameter werden geprüft (customer, days), gültig kommt die Normalform zurück", async () => {
  const mw = router();
  const auth = require("@emha/stack-core/service-auth-testkit").headers("customers", "doku");
  assert.equal((await call(mw, { headers: auth, query: { customer: "<script>" } })).status, 400);
  assert.equal((await call(mw, { headers: auth, query: { customer: CENTRAL_A, days: "abc" } })).status, 400);
  assert.equal((await call(mw, { headers: auth, query: { customer: CENTRAL_A, days: "0" } })).status, 400);
  assert.equal((await call(mw, { headers: auth, query: { customer: CENTRAL_A, days: "999" } })).status, 400);
  const ok = await call(mw, { headers: auth, query: { customer: CENTRAL_A, days: "90" } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.days, 90);
  assert.ok(Array.isArray(ok.body.items) && ok.body.items.length > 0);
  const dflt = await call(mw, { headers: auth, query: { customer: CENTRAL_A } });
  assert.equal(dflt.body.days, 90, "ohne days gilt 90");
});

test("Route: die Prüfung eines Schranks sieht der Kundenstamm, nicht der Monatsbericht an den Kunden (tickets)", async () => {
  const kit = require("@emha/stack-core/service-auth-testkit");
  const check = { kind: "rackcheck", id: 4, fieldKey: "rack_check", typeId: null, customerId: 7, customer: "Musterbau GmbH", typeName: "Schrankprüfung", title: "Verteiler EG", field: "Prüfung vor Ort", date: "2026-10-03", daysLeft: 2, url: "/schrank/4" };
  const mw = router({ collectAblauf: collectFrom([...rows(), check]) });
  const kinds = async (app) => (await call(mw, { headers: kit.headers(app, "doku"), query: { customer: CENTRAL_A } })).body.items.map((i) => i.kind);
  assert.ok((await kinds("customers")).includes("rackcheck"));
  const report = await kinds("tickets");
  assert.ok(!report.includes("rackcheck") && report.includes("license"));
});

test("Route: X-Console-Groups mit doku-no-secrets blendet Zugangsdaten aus, ohne Header bleiben sie (Systemaufruf)", async () => {
  const mw = router();
  const auth = require("@emha/stack-core/service-auth-testkit").headers("customers", "doku");
  const normal = await call(mw, { headers: { ...auth, "X-Console-Groups": "tool-doku" }, query: { customer: CENTRAL_A } });
  assert.ok(normal.body.items.some((i) => i.kind === "credential"));
  const limited = await call(mw, { headers: { ...auth, "X-Console-Groups": "tool-doku|doku-no-secrets" }, query: { customer: CENTRAL_A } });
  assert.ok(!limited.body.items.some((i) => i.kind === "credential"));
  const system = await call(mw, { headers: auth, query: { customer: CENTRAL_A } });
  assert.ok(system.body.items.some((i) => i.kind === "credential"));
});

test("Route: andere Pfade und Methoden gehen unverändert an die nächste Middleware", async () => {
  const mw = router();
  assert.equal((await call(mw, { path: "/etwas-anderes", headers: require("@emha/stack-core/service-auth-testkit").headers("customers", "doku") })).next, true);
  assert.equal((await call(mw, { method: "POST", headers: require("@emha/stack-core/service-auth-testkit").headers("customers", "doku") })).next, true);
});

// --- Attention: Garantie -------------------------------------------------------------------------

function attentionPool() {
  return fakePool([
    [/SELECT id, name, central_id FROM customers/, [{ id: 7, name: "Musterbau GmbH", central_id: CENTRAL_A }]],
    [/FROM rmm_agents a JOIN customers/, []],
    [/FROM rmm_alerts al/, []],
    [/FROM rmm_sync_suggestions s/, []],
    [/FROM rmm_enrollment_profiles p/, []],
  ]);
}

test("Attention: Garantie ab 30 Tagen vor Ablauf als Frist-Eintrag, danach nicht mehr, Gerätename ohne Seriennummer", async () => {
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const expiringWarranties = async (days) => {
    assert.equal(days, 30);
    return [
      { id: 5, name: "Notebook Vertrieb 3", serial: "SN-GEHEIM", customer_id: 7, warranty_until: day(12) },
      { id: 6, name: "Server alt", customer_id: 7, warranty_until: day(-10) },
      { id: 7, name: "Drucker", customer_id: 7, warranty_until: day(3) },
    ];
  };
  const { items } = await buildAttention(attentionPool(), { domain: "example.test", expiringWarranties });
  const hit = items.find((i) => i.id === "doku:warranty:5");
  assert.ok(hit, "Garantie in 12 Tagen steht in der Queue");
  assert.equal(hit.kind, "frist");
  assert.equal(hit.severity, "warning");
  assert.equal(hit.object.type, "Garantie");
  assert.equal(hit.object.label, "Notebook Vertrieb 3");
  // TT.MM.JJJJ wie überall in der Oberfläche (Schlussreview W3), nicht ISO.
  const iso = String(day(12)).slice(0, 10);
  assert.equal(hit.problem, `Garantie läuft ab am ${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`);
  assert.equal(hit.customer.id, CENTRAL_A);
  assert.ok(Number.isFinite(Date.parse(hit.dueAt)));
  assert.equal(items.find((i) => i.id === "doku:warranty:7").severity, "critical");
  assert.ok(!items.some((i) => i.id === "doku:warranty:6"), "seit 10 Tagen abgelaufen: kein Termin mehr");
  assert.ok(!JSON.stringify(items).includes("SN-GEHEIM"));
});

test("Attention ohne Garantie-Quelle: unverändert, kein Fehler", async () => {
  const { items } = await buildAttention(attentionPool(), { domain: "example.test" });
  assert.ok(!items.some((i) => i.id.startsWith("doku:warranty:")));
});
