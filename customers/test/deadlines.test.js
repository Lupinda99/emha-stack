// Fristen-Zentrale der Kundenakte (Paket P17 fristen): Zusammenführung der vier Module
// (doku, status, tickets, emergency) mit Rechtefilter, misstrauischem Lesen und degradierter Anzeige,
// die Routen /api/customers/:id/deadlines und /api/console/deadlines und die Darstellung der Tabelle
// (Wörter statt nur Zahlen/Farbe). Alles ohne Netz: das Fan-out bekommt ein gemocktes fetch.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH } = require("./helper");

setup("customers-deadlines-");
process.env.DOMAIN = "beispiel.test";
process.env.CONSOLE_PROXY_SECRET = "console-geheim";
const { createApp } = require("../server");
const { createCache } = require("../lib/console/cache");
const D = require("../lib/console/deadlines");
const F = require("../public/fristen");

const CENTRAL = "0f9a1c2d-3e4b-4a5c-8d9e-0a1b2c3d4e5f";
const DAY = 86400000;
const NOW = Date.parse("2026-10-01T10:00:00Z"); // Donnerstag, 12:00 Berlin
const dayIn = (n) => new Date(Date.UTC(2026, 9, 1 + n)).toISOString().slice(0, 10);

// Antworten der Module in der Normalform.
function item(kind, title, due, extra = {}) {
  const daysLeft = Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse("2026-10-01T00:00:00Z")) / DAY);
  return { kind, title, due, daysLeft, url: `https://modul.beispiel.test/x?customer=${CENTRAL}`, severity: daysLeft <= 7 ? "critical" : daysLeft <= 30 ? "warning" : "info", customer: { id: CENTRAL, name: "Musterbau GmbH" }, ...extra };
}
const BODY = {
  doku: { items: [item("license", "Microsoft 365 Business", dayIn(10)), item("warranty", "Notebook Vertrieb 3", dayIn(15)), item("credential", "Firewall-Admin", dayIn(30))] },
  tickets: { items: [item("contract", "Rundum-sorglos Flatrate", dayIn(20))] },
  status: { items: [item("domain", "musterbau.example", dayIn(40)), item("certificate", "Shop-Zertifikat", dayIn(-3))] },
  emergency: { items: [item("review", "Notfallkarte: jährliche Prüfung", dayIn(25))] },
};

function fakeFetch(asked, overrides = {}) {
  return async (url, opts) => {
    const u = String(url);
    asked.push({ url: u, headers: opts && opts.headers });
    const slug = Object.keys(BODY).find((s) => u.includes(`//${s}:`));
    if (!u.includes("/api/internal/deadlines") || !slug) return new Response(JSON.stringify({ items: [], results: [] }), { headers: { "content-type": "application/json" } });
    if (overrides[slug]) return overrides[slug](u, opts);
    return new Response(JSON.stringify(BODY[slug]), { headers: { "content-type": "application/json" } });
  };
}

const mods = (slugs = ["doku", "tickets", "status", "emergency"]) => slugs.map((slug) => ({ slug, label: { doku: "Dokumentation", tickets: "Service Desk", status: "Monitoring", emergency: "Notfallhandbuch" }[slug] }));

// --- Zusammenführung ----------------------------------------------------------------------------

test("deadlines(): vier Module in einer Liste, nach Fälligkeit sortiert, mit Modul und Art", async () => {
  const asked = [];
  const r = await D.deadlines({ mods: mods(), customer: CENTRAL, days: 90, secret: "s", fetchImpl: fakeFetch(asked), now: NOW });
  assert.deepEqual(r.items.map((i) => i.title), [
    "Shop-Zertifikat", "Microsoft 365 Business", "Notebook Vertrieb 3", "Rundum-sorglos Flatrate", "Notfallkarte: jährliche Prüfung", "Firewall-Admin", "musterbau.example",
  ]);
  assert.deepEqual(r.items.map((i) => i.module), ["status", "doku", "doku", "tickets", "emergency", "doku", "status"]);
  assert.deepEqual(r.degraded, []);
  assert.equal(r.total, 7);
  assert.equal(r.due30, 6, "fällig <= 30 Tage inklusive überfällig");
  assert.equal(asked.length, 4);
  for (const a of asked) {
    assert.match(a.url, /\/api\/internal\/deadlines\?customer=0f9a1c2d-3e4b-4a5c-8d9e-0a1b2c3d4e5f&days=90$/);
    assert.match(String(a.headers["X-Service-Token"] || a.headers["x-service-token"] || ""), /^v1\./);
  }
});

test("deadlines(): Ausfall eines Moduls degradiert genau dieses (timeout/error/unavailable), die übrigen bleiben", async () => {
  const asked = [];
  const slow = (u, opts) => new Promise((_, reject) => opts.signal.addEventListener("abort", () => reject(new Error("aborted"))));
  const fetchImpl = fakeFetch(asked, {
    status: slow,
    emergency: async () => new Response("{}", { status: 404 }),
    tickets: async () => new Response("{}", { status: 500 }),
  });
  const r = await D.deadlines({ mods: mods(), customer: CENTRAL, days: 90, secret: "s", fetchImpl, timeoutMs: 40, now: NOW });
  assert.deepEqual(r.items.map((i) => i.module).sort(), ["doku", "doku", "doku"]);
  assert.deepEqual(r.degraded.map((d) => [d.module, d.reason]).sort(), [["emergency", "unavailable"], ["status", "timeout"], ["tickets", "error"]]);
  assert.equal(r.degraded.find((d) => d.module === "status").label, "Monitoring");
});

test("deadlines(): nur die übergebenen (berechtigten) Module werden gefragt — ein nicht berechtigtes taucht nirgends auf", async () => {
  const asked = [];
  const r = await D.deadlines({ mods: mods(["tickets", "status"]), customer: CENTRAL, days: 30, secret: "s", fetchImpl: fakeFetch(asked), now: NOW });
  assert.equal(asked.length, 2);
  assert.ok(!asked.some((a) => a.url.includes("//doku:")));
  assert.ok(!r.items.some((i) => i.module === "doku") && !r.degraded.some((d) => d.module === "doku"));
});

test("deadlines(): Aufrufer reist als X-Console-Actor/-Groups mit; Cache trennt nach Gruppen", async () => {
  const asked = [];
  const cache = createCache();
  const fetchImpl = fakeFetch(asked);
  const base = { mods: mods(["doku"]), customer: CENTRAL, days: 90, secret: "s", fetchImpl, cache, now: NOW };
  await D.deadlines({ ...base, actor: "a.schmidt", groups: ["tool-doku"] });
  await D.deadlines({ ...base, actor: "a.schmidt", groups: ["tool-doku"] });
  assert.equal(asked.length, 1, "zweiter gleicher Aufruf kommt aus dem Cache");
  await D.deadlines({ ...base, actor: "b.keller", groups: ["tool-doku", "doku-no-secrets"] });
  assert.equal(asked.length, 2, "andere Gruppen, anderer Eintrag");
  assert.equal(asked[0].headers["X-Console-Actor"], "a.schmidt");
  assert.equal(asked[1].headers["X-Console-Groups"], "tool-doku|doku-no-secrets");
});

test("deadlines() ohne Kunde: alle Kunden, kein customer-Parameter im Aufruf", async () => {
  const asked = [];
  await D.deadlines({ mods: mods(["tickets"]), customer: null, days: 30, secret: "s", fetchImpl: fakeFetch(asked), now: NOW });
  assert.match(asked[0].url, /\/api\/internal\/deadlines\?days=30$/);
});

// --- misstrauisches Lesen ------------------------------------------------------------------------

test("sanitizeDeadlineItems: unbekannte Art, kaputtes Datum, fremde Links und Zeichenmüll werden abgefangen", () => {
  const raw = {
    items: [
      { kind: "license", title: "  Gut  ", due: "2026-10-11", daysLeft: 999, url: "javascript:alert(1)", severity: "kaputt", customer: { id: CENTRAL, name: "K" } },
      { kind: "unbekannt", title: "x", due: "2026-10-11" },
      { kind: "license", title: "Datum falsch", due: "2026-02-30" },
      { kind: "license", title: "", due: "2026-10-11" },
      { kind: "license", title: "A".repeat(500), due: "2026-10-12", url: "https://modul.beispiel.test/ok" },
      null,
      "text",
    ],
  };
  const out = D.sanitizeDeadlineItems(raw, "doku", NOW);
  assert.equal(out.length, 2);
  assert.equal(out[0].title, "Gut");
  assert.equal(out[0].daysLeft, 10, "Tage werden aus dem Datum neu gerechnet, nie vom Modul übernommen");
  assert.equal(out[0].url, null, "javascript: wird verworfen");
  assert.equal(out[0].severity, "warning", "Schwere aus den Resttagen, wenn das Modul Unsinn liefert");
  assert.equal(out[1].title.length, 200);
  assert.equal(out[1].url, "https://modul.beispiel.test/ok");
  assert.equal(out[0].module, "doku", "Modul wird erzwungen");
  assert.deepEqual(D.sanitizeDeadlineItems(null, "doku", NOW), []);
  assert.deepEqual(D.sanitizeDeadlineItems({ items: "kaputt" }, "doku", NOW), []);
});

test("sanitizeDeadlineItems: die Schrankprüfung vor Ort (rackcheck) ist eine bekannte Art, überfällig bleibt überfällig und kritisch", () => {
  const out = D.sanitizeDeadlineItems({ items: [{ kind: "rackcheck", title: "Verteiler EG", due: "2026-09-20", url: "https://doku.beispiel.test/#/schrank/4", customer: { id: CENTRAL, name: "K" } }] }, "doku", NOW);
  assert.equal(out.length, 1);
  assert.deepEqual([out[0].kind, out[0].title, out[0].url], ["rackcheck", "Verteiler EG", "https://doku.beispiel.test/#/schrank/4"]);
  assert.ok(out[0].daysLeft < 0);
  assert.equal(out[0].severity, "critical");
});

test("sanitizeDeadlineItems: höchstens 300 Zeilen je Modul", () => {
  const items = Array.from({ length: 400 }, (_, i) => ({ kind: "asset", title: `A${i}`, due: dayIn(i % 60) }));
  assert.equal(D.sanitizeDeadlineItems({ items }, "doku", NOW).length, 300);
});

// --- Routen ---------------------------------------------------------------------------------------

let server;
let base = "";
const call = caller(() => base);
const asked = [];
let customerId = "";
const CONSOLE = { ...AUTH, "X-Console-Auth": "console-geheim" };
// Nutzer ohne tool-doku: sieht tickets (offen), status (offen), emergency (offen), aber nicht doku.
const LESEND = { "X-Internal-Auth": "test", "X-Authentik-Username": "l.lehrling", "X-Authentik-Name": "Lena Lehrling", "X-Authentik-Email": "l@example", "X-Authentik-Groups": "tool-customers" };
const slowStatus = (u, opts) => new Promise((_, reject) => opts.signal.addEventListener("abort", () => reject(new Error("aborted"))));

before(async () => {
  const app = createApp({ fetch: fakeFetch(asked, { status: slowStatus }), consoleTimeoutMs: 60, cockpitTimeoutMs: 60 });
  server = await listen(app);
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await call("POST", "/api/customers", { body: { name: "Musterbau GmbH", city: "Ulm" } });
  customerId = r.data.customer.id;
});
after(() => server && server.close());

test("GET /api/customers/:id/deadlines: Admin sieht alle vier Module, Ausfall von status steht als degradiert da", async () => {
  asked.length = 0;
  const r = await call("GET", `/api/customers/${customerId}/deadlines?days=90`);
  assert.equal(r.status, 200);
  assert.deepEqual([...new Set(r.data.items.map((i) => i.module))].sort(), ["doku", "emergency", "tickets"]);
  assert.deepEqual(r.data.degraded.map((d) => d.module), ["status"]);
  assert.equal(r.data.days, 90);
  assert.ok(asked.every((a) => a.url.includes(`customer=${customerId}`) && a.url.endsWith("&days=90")));
});

test("Rechtefilter: ohne tool-doku wird doku nicht gefragt und fehlt auch in degraded", async () => {
  asked.length = 0;
  const r = await call("GET", `/api/customers/${customerId}/deadlines?days=365`, { headers: LESEND });
  assert.equal(r.status, 200);
  assert.ok(!asked.some((a) => a.url.includes("//doku:")), "doku wurde nicht angefragt");
  assert.ok(!r.data.items.some((i) => i.module === "doku"));
  assert.ok(!r.data.degraded.some((d) => d.module === "doku"));
  assert.ok(r.data.items.some((i) => i.module === "tickets"));
});

test("Parameter: days nur 1–365 (Vorgabe 90), unbekannter Kunde 404", async () => {
  assert.equal((await call("GET", `/api/customers/${customerId}/deadlines?days=abc`)).status, 400);
  assert.equal((await call("GET", `/api/customers/${customerId}/deadlines?days=0`)).status, 400);
  assert.equal((await call("GET", `/api/customers/${customerId}/deadlines?days=366`)).status, 400);
  assert.equal((await call("GET", `/api/customers/${customerId}/deadlines`)).data.days, 90);
  assert.equal((await call("GET", "/api/customers/gibt-es-nicht/deadlines")).status, 404);
});

test("Console: /api/console/deadlines braucht das Console-Geheimnis; count=1 liefert nur Zahlen", async () => {
  assert.equal((await call("GET", "/api/console/deadlines?days=30", { headers: AUTH })).status, 401);
  const full = await call("GET", `/api/console/deadlines?customer=${customerId}&days=90`, { headers: CONSOLE });
  assert.equal(full.status, 200);
  assert.ok(Array.isArray(full.data.items));
  const count = await call("GET", "/api/console/deadlines?days=30&count=1", { headers: CONSOLE });
  assert.equal(count.status, 200);
  assert.equal(count.data.items, undefined, "nur Zahlen, keine Zeilen");
  assert.ok(Number.isInteger(count.data.due30));
  assert.ok(Array.isArray(count.data.degraded));
  assert.equal((await call("GET", "/api/console/deadlines?days=x", { headers: CONSOLE })).status, 400);
});

test("Console: Nutzer ohne tool-doku bekommt die Zahl ohne doku", async () => {
  asked.length = 0;
  const azubi = { ...CONSOLE, "X-Authentik-Username": "l.lehrling", "X-Authentik-Groups": "tool-lookup" };
  const r = await call("GET", "/api/console/deadlines?days=30&count=1", { headers: azubi });
  assert.equal(r.status, 200);
  assert.ok(!asked.some((a) => a.url.includes("//doku:")));
});

// --- Darstellung (Wörter statt nur Zahlen oder Farbe) ---------------------------------------------

test("Resttage als Wort: heute, morgen, in n Tagen, überfällig seit n Tagen", () => {
  assert.equal(F.dueWord(12), "in 12 Tagen");
  assert.equal(F.dueWord(2), "in 2 Tagen");
  assert.equal(F.dueWord(1), "morgen");
  assert.equal(F.dueWord(0), "heute");
  assert.equal(F.dueWord(-1), "überfällig seit 1 Tag");
  assert.equal(F.dueWord(-9), "überfällig seit 9 Tagen");
});

test("Art als Wort für jede bekannte Art, unbekannte fällt auf einen neutralen Text", () => {
  for (const kind of ["contract", "license", "credential", "asset", "m365", "warranty", "rackcheck", "domain", "certificate", "review", "validity", "exercise"]) {
    assert.ok(F.kindLabel(kind).length > 2, kind);
  }
  assert.equal(F.kindLabel("contract"), "Vertrag");
  assert.equal(F.kindLabel("warranty"), "Garantie");
  assert.equal(F.kindLabel("rackcheck"), "Schrankprüfung");
  assert.equal(F.kindLabel("irgendwas"), "Frist");
});

test("Tabelle: Spalten Art/Titel/Fällig/Resttage, Link je Zeile, Zeichen und Wort für Kritisch und Warnung, HTML maskiert", () => {
  const items = [
    { kind: "certificate", title: "Shop <b>Zertifikat</b>", due: "2026-09-28", daysLeft: -3, url: "https://status.beispiel.test/#/monitors?monitor=4", severity: "critical", module: "status", moduleLabel: "Monitoring" },
    { kind: "license", title: "Microsoft 365", due: "2026-10-11", daysLeft: 10, url: "https://doku.beispiel.test/?customer=x#/ablauf", severity: "warning", module: "doku", moduleLabel: "Dokumentation" },
    { kind: "domain", title: "musterbau.example", due: "2026-11-10", daysLeft: 40, url: null, severity: "info", module: "status", moduleLabel: "Monitoring" },
    { kind: "contract", title: "Flatrate", due: "2026-10-02", daysLeft: 1, url: "https://tickets.beispiel.test/#/contracts", severity: "critical", module: "tickets", moduleLabel: "Service Desk" },
  ];
  const html = F.tableHtml(items);
  assert.match(html, /<table class="data-table[^"]*"/);
  for (const head of ["Art", "Titel", "Fällig", "Resttage"]) assert.match(html, new RegExp(`<th[^>]*>${head}</th>`));
  assert.equal((html.match(/<tr\b/g) || []).length, 5, "Kopfzeile + vier Zeilen");
  assert.match(html, /überfällig seit 3 Tagen/);
  assert.match(html, /in 10 Tagen/);
  assert.match(html, /in 40 Tagen/);
  assert.match(html, /morgen/);
  assert.match(html, /28\.09\.2026/);
  assert.match(html, /<td[^>]*>Zertifikat<\/td>|>Zertifikat</, "Art als Wort");
  // Zeichen UND Wort, nicht nur Farbe
  assert.match(html, /<span class="st-text st-crit"><span aria-hidden="true">✕<\/span> überfällig seit 3 Tagen<\/span>/);
  assert.match(html, /<span class="st-text st-warn"><span aria-hidden="true">!<\/span> in 10 Tagen<\/span>/);
  // Link je Zeile als .row-link, ohne Link als Text
  assert.match(html, /<a class="row-link" href="https:\/\/status\.beispiel\.test\/#\/monitors\?monitor=4">/);
  assert.ok(!/<a class="row-link"[^>]*>musterbau\.example/.test(html), "ohne URL kein toter Link");
  // Maskierung
  assert.ok(!html.includes("<b>Zertifikat</b>"));
  assert.match(html, /Shop &lt;b&gt;Zertifikat&lt;\/b&gt;/);
});

test("Filter: Art und Zeitraum wirken auf die Liste, Zählung 'fällig <= 30 Tage' schließt Überfälliges ein", () => {
  const items = [
    { kind: "contract", daysLeft: 20 }, { kind: "contract", daysLeft: 200 }, { kind: "license", daysLeft: -2 }, { kind: "warranty", daysLeft: 45 },
  ];
  assert.equal(F.filterItems(items, { kind: "", days: 365 }).length, 4);
  assert.equal(F.filterItems(items, { kind: "", days: 90 }).length, 3);
  assert.equal(F.filterItems(items, { kind: "contract", days: 365 }).length, 2);
  assert.equal(F.filterItems(items, { kind: "contract", days: 30 }).length, 1);
  assert.equal(F.countDue(items, 30), 2);
  assert.deepEqual(F.kindsOf(items), ["contract", "license", "warranty"]);
});

test("Leerer Zustand und Kennzahl: Wort statt Zahl allein, Ausfall nennt 'nicht vollständig'", () => {
  assert.match(F.emptyHtml({ days: 90, degraded: [] }), /Keine Fristen in den nächsten 90 Tagen/);
  assert.match(F.emptyHtml({ days: 90, degraded: [{ module: "status", label: "Monitoring" }] }), /Monitoring/);
  const tile = F.kpiTile({ due30: 3, degraded: [], total: 8 });
  assert.equal(tile.value, "3");
  assert.equal(tile.label, "Fristen ≤ 30 Tage");
  assert.equal(tile.state, "warn");
  assert.match(tile.sub, /fällig|in den nächsten 30 Tagen/);
  assert.equal(F.kpiTile({ due30: 0, degraded: [], total: 8 }).state, "ok");
  const partial = F.kpiTile({ due30: 0, degraded: [{ module: "status", label: "Monitoring" }], total: 2 });
  assert.notEqual(partial.state, "ok", "mit Ausfall keine falsche Entwarnung");
  assert.match(partial.sub, /nicht vollständig|Monitoring/);
});
