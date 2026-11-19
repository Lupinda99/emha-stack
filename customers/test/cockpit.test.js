require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen } = require("./helper");

setup("customers-cockpit-");
const { createApp } = require("../server");
const { sanitizeItems, cockpit } = require("../lib/cockpit");
const { summaryUrl, COCKPIT_APPS } = require("../lib/apps");

test("Die Summary-URL zeigt auf den Dienstnamen im Docker-Netz", () => {
  assert.equal(summaryUrl("tickets", "abc-123"), "http://tickets:3000/api/internal/customers/abc-123/summary");
  assert.deepEqual(COCKPIT_APPS.map((a) => a.slug), ["tickets", "doku", "status", "runbooks", "emergency", "know", "go", "speak", "share", "lookup"]);
});

test("Fremde Antworten werden misstrauisch gelesen", () => {
  assert.deepEqual(sanitizeItems({ items: [{ label: "Offene Tickets", value: 3, url: "https://tickets.example/#/x" }] }), [{ label: "Offene Tickets", value: 3, url: "https://tickets.example/#/x" }]);
  assert.deepEqual(sanitizeItems({ items: [{ label: "Bös", value: 1, url: "javascript:alert(1)" }] }), [{ label: "Bös", value: 1, url: null }]);
  assert.deepEqual(sanitizeItems({}), []);
  assert.deepEqual(sanitizeItems(null), []);
  assert.deepEqual(sanitizeItems({ items: [{ value: 1 }, null, "x"] }), []);
  assert.equal(sanitizeItems({ items: Array.from({ length: 30 }, () => ({ label: "x", value: 1 })) }).length, 9, "neun Kacheln je Modul (doku mit Grundschutz)");
  assert.equal(sanitizeItems({ items: [{ label: "L", value: null }] })[0].value, "—");
});

test("Eine langsame App wird nach dem Timeout als nicht erreichbar gemeldet", async () => {
  const slow = async (url, opts) => new Promise((resolve, reject) => {
    opts.signal.addEventListener("abort", () => reject(new Error("aborted")));
  });
  const r = await cockpit("kunde-1", { apps: [{ slug: "tickets", label: "Service Desk" }], secret: "s", timeoutMs: 30, fetchImpl: slow });
  assert.equal(r.apps[0].ok, false);
  assert.equal(r.apps[0].error, "nicht erreichbar");
});

let server;
let base = "";
const call = caller(() => base);
const calls = [];

before(async () => {
  // Gemocktes fetch: eine App antwortet, eine mit Fehler, eine kennt den Kunden nicht,
  // eine verweigert den Dienst.
  const fakeFetch = async (url, opts) => {
    calls.push({ url, auth: opts.headers["X-Service-Token"] });
    if (url.includes("//tickets:")) return new Response(JSON.stringify({ items: [{ label: "Offene Tickets", value: 3, url: "https://tickets.example/#/tickets" }] }), { headers: { "content-type": "application/json" } });
    if (url.includes("//doku:")) return new Response("{}", { status: 404 });
    if (url.includes("//status:")) return new Response("kaputt", { status: 500 });
    throw new Error("ECONNREFUSED");
  };
  server = await listen(createApp({
    fetch: fakeFetch,
    cockpitApps: [
      { slug: "tickets", label: "Service Desk" },
      { slug: "doku", label: "Dokumentation" },
      { slug: "status", label: "Monitoring" },
      { slug: "know", label: "Wissen" },
    ],
    cockpitTimeoutMs: 200,
  }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("Cockpit einer Kundenakte: jede App eine Kachel, Fehler nur in der Kachel", async () => {
  const customer = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.customer;
  const r = await call("GET", `/api/customers/${customer.id}/cockpit`);
  assert.equal(r.status, 200);
  assert.equal(r.data.apps.length, 4);

  const byApp = Object.fromEntries(r.data.apps.map((a) => [a.slug, a]));
  assert.equal(byApp.tickets.ok, true);
  assert.deepEqual(byApp.tickets.items, [{ label: "Offene Tickets", value: 3, url: "https://tickets.example/#/tickets" }]);
  assert.equal(byApp.doku.ok, true);
  assert.equal(byApp.doku.known, false);
  assert.equal(byApp.status.ok, false);
  assert.equal(byApp.status.error, "nicht erreichbar");
  assert.equal(byApp.know.ok, false);
  assert.equal(byApp.know.error, "nicht erreichbar");

  assert.ok(calls.every((c) => /^v1\./.test(String(c.auth))), "jede App bekommt dasselbe Geheimnis");
  assert.ok(calls.some((c) => c.url.startsWith(`http://tickets:3000/api/internal/customers/${customer.id}/summary`)));
});

test("Cockpit eines unbekannten Kunden ergibt 404", async () => {
  assert.equal((await call("GET", "/api/customers/gibtsnicht/cockpit")).status, 404);
});

test("Kundenakte reicht den Aufrufer (Benutzer und Gruppen) an die Module durch; der Cache trennt Aufrufer (B3)", async () => {
  const seen = [];
  const fetchImpl = async (url, opts) => {
    seen.push({ actor: opts.headers["X-Console-Actor"], groups: opts.headers["X-Console-Groups"] });
    return new Response(JSON.stringify({ items: [{ label: "Pauschalen", value: "2 Server", url: null }] }), { headers: { "content-type": "application/json" } });
  };
  const { createCache } = require("../lib/console/cache");
  const cache = createCache();
  const apps = [{ slug: "tickets", label: "Service Desk" }];
  await cockpit("k-1", { apps, secret: "s", fetchImpl, cache, actor: "e2e-admin", groups: ["admins", "tool-tickets"] });
  await cockpit("k-1", { apps, secret: "s", fetchImpl, cache, actor: "e2e-lesend", groups: ["tool-tickets"] });
  assert.equal(seen.length, 2, "anderer Aufrufer = eigener Cache-Eintrag, keine fremde Antwort");
  assert.deepEqual(seen[0], { actor: "e2e-admin", groups: "admins|tool-tickets" });
  assert.deepEqual(seen[1], { actor: "e2e-lesend", groups: "tool-tickets" });
  await cockpit("k-1", { apps, secret: "s", fetchImpl, cache, actor: "e2e-admin", groups: ["tool-tickets", "admins"] });
  assert.equal(seen.length, 2, "gleicher Aufrufer trifft den Cache");
});

// Q1 (Plan Welle D1, „prüfen"): die Kachelzeilen je Modul (seit dem Grundschutz, G2, neun) dürfen die einzelnen
// Offline-Agenten von doku (kind "device", bis zu fünf) nicht verdrängen — seit RMM-Abdeckung und Gesundheitsscore
// als Kacheln dazukamen, fiel die Zeile „welcher Rechner ist still" bei jedem Kunden mit allen Kacheln weg. Wie die
// Tätigkeiten (kind "activity") haben sie eine eigene Obergrenze.
test("Offline-Agenten (kind device) zählen nicht gegen die neun Kachelzeilen, eigene Obergrenze fünf", () => {
  const tiles = Array.from({ length: 9 }, (_, i) => ({ kind: "count", label: `Kachel ${i + 1}`, value: i }));
  const devices = Array.from({ length: 6 }, (_, i) => ({ kind: "device", label: `PC-${i + 1}`, value: "nicht erreichbar", severity: "warning" }));
  const out = sanitizeItems({ items: [...tiles, ...devices] });
  assert.deepEqual(out.map((i) => i.label), [...tiles.map((t) => t.label), ...devices.slice(0, 5).map((d) => d.label)]);
  assert.equal(out.filter((i) => i.kind === "device").length, 5, "sechster Rechner fällt weg");
  assert.equal(out.filter((i) => i.kind !== "device").length, 9, "alle neun Kachelzeilen bleiben");
});

test("Kacheln, Offline-Agenten und Tätigkeiten haben je eine eigene Obergrenze und behalten ihre Reihenfolge", () => {
  const tiles = Array.from({ length: 10 }, (_, i) => ({ kind: "count", label: `K${i + 1}`, value: 1 }));
  const devices = Array.from({ length: 5 }, (_, i) => ({ kind: "device", label: `D${i + 1}`, value: "x" }));
  const acts = Array.from({ length: 7 }, (_, i) => ({ kind: "activity", label: `A${i + 1}`, value: "x" }));
  // Das Modul schickt höchstens 9 + 5 + 5 = 19 Zeilen; mehr wird vor dem Aufteilen nach Art abgeschnitten.
  const out = sanitizeItems({ items: [...tiles, ...devices, ...acts] });
  assert.deepEqual(out.map((i) => i.label), ["K1", "K2", "K3", "K4", "K5", "K6", "K7", "K8", "K9", "D1", "D2", "D3", "D4", "D5", "A1", "A2", "A3", "A4"]);
  // Ohne Offline-Agenten bleibt es wie bisher: neun Zeilen plus Tätigkeiten.
  const plain = sanitizeItems({ items: [...tiles.slice(0, 9), ...acts.slice(0, 5)] });
  assert.equal(plain.length, 14);
  assert.equal(plain.filter((i) => i.kind === "activity").length, 5);
});
