"use strict";
// Verkabelung aus doku (lib/doku-proxy.js cabling): feste Form, Obergrenzen, Fehlerfälle. Erfundene Daten.
require("@emha/stack-core/service-auth-testkit").install("labels");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createDokuProxy, CABLING_LIMITS } = require("../lib/doku-proxy");

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    return handler(url, opts);
  };
  fn.calls = calls;
  return fn;
}
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const EMPTY = { racks: [], cables: [], outlets: [], panels: [] };

// Form genau wie im Dienstpfad von doku (doku/lib/cabling-labels.test.js)
const SAMPLE = {
  racks: [{ id: 1, name: "Verteiler 2" }],
  cables: [{ id: 1, no: "107", from: "PF1/7", to: "SW1/7", fromRack: "Verteiler 2", toRack: "Verteiler 2", rackIds: [1], type: "Cat6a", length: "50 cm", color: "Blau", purpose: "Daten", planned: false }],
  outlets: [{ id: 5, label: "1.04", room: "Büro", panel: "PF1/7", rack: "Verteiler 2", rackId: 1 }],
  panels: [{ id: 11, name: "PF1", rack: "Verteiler 2", rackId: 1, ports: [{ nr: "1", text: "1.04" }, { nr: "2", text: "Kamera" }] }],
};

test("Verkabelung: richtige Adresse, Dienst-Token, Antwort in fester Form, kein Schlüssel im Ergebnis", async () => {
  const fetchImpl = fakeFetch((url) => {
    assert.equal(url, "http://doku:3000/api/internal/customers/c-1/cabling");
    return json(200, SAMPLE);
  });
  const r = await createDokuProxy({ baseUrl: "http://doku:3000", fetchImpl }).cabling("c-1");
  assert.deepEqual(r, { truncated: false, ...SAMPLE, available: true });
  const [{ opts }] = fetchImpl.calls;
  assert.match(String(opts.headers["X-Service-Token"] || opts.headers["x-service-token"] || ""), /^v1\./);
  assert.doesNotMatch(JSON.stringify(r), /v1\.|secret|token/i);
});

test("Verkabelung: ohne Kunden-ID kein Abruf; ohne Dienst-Schlüssel nicht erreichbar", async () => {
  const fetchImpl = fakeFetch(() => {
    throw new Error("darf nicht aufgerufen werden");
  });
  assert.deepEqual(await createDokuProxy({ fetchImpl }).cabling(""), { ...EMPTY, available: false });
  await require("@emha/stack-core/service-auth-testkit").without("labels", async () => {
    assert.deepEqual(await createDokuProxy({ fetchImpl }).cabling("c-1"), { ...EMPTY, available: false });
  });
  assert.equal(fetchImpl.calls.length, 0);
});

test("Verkabelung: 404 heißt Kunde unbekannt (erreichbar), andere Fehler und kaputtes JSON heißen nicht erreichbar", async () => {
  const quiet = { warn() {} };
  assert.deepEqual(await createDokuProxy({ fetchImpl: fakeFetch(() => json(404, {})), log: quiet }).cabling("x"), { ...EMPTY, available: true, notFound: true });
  assert.deepEqual(await createDokuProxy({ fetchImpl: fakeFetch(() => json(500, {})), log: quiet }).cabling("x"), { ...EMPTY, available: false });
  assert.deepEqual(await createDokuProxy({ fetchImpl: fakeFetch(() => { throw new Error("weg"); }), log: quiet }).cabling("x"), { ...EMPTY, available: false });
  const brokenJson = { ok: true, status: 200, json: async () => { throw new Error("kaputt"); } };
  assert.deepEqual(await createDokuProxy({ fetchImpl: fakeFetch(() => brokenJson), log: quiet }).cabling("x"), { ...EMPTY, available: false });
  assert.deepEqual(await createDokuProxy({ fetchImpl: fakeFetch(() => json(200, null)), log: quiet }).cabling("x"), { ...EMPTY, available: false });
});

test("Verkabelung: Texte werden einzeilig und gekürzt, Zeilen ohne Kennung und Fremdfelder fallen weg", async () => {
  const r = await createDokuProxy({
    fetchImpl: fakeFetch(() =>
      json(200, {
        racks: [{ id: "2", name: "A\nB\u0000C", extra: "x" }, { id: 0, name: "ohne" }, { name: "keine id" }],
        cables: [
          { id: 1, no: "9".repeat(50), from: "x".repeat(200), to: { evil: 1 }, rackIds: [1, "2", -3, "abc", 4, 5, 6, 7, 8, 9, 10, 11, 12], planned: "ja", geheim: "Passwort" },
          { id: null, no: "1" },
          null,
        ],
        outlets: [{ id: 1, label: "" }, { id: 2, label: "ok", room: "R\r\nS", rackId: "7" }],
        panels: [{ id: 3, name: "PF", ports: [{ nr: "1", text: "t".repeat(60) }, { nr: "", text: "ohne Nr" }, null] }, { id: 4, name: "leer", ports: [] }],
      })
    ),
  }).cabling("c-1");
  assert.deepEqual(r.racks, [{ id: 2, name: "A B C" }]);
  assert.equal(r.cables.length, 1);
  const c = r.cables[0];
  assert.equal(c.no.length, 20);
  assert.equal(c.from.length, 60);
  assert.equal(c.to, "", "ein Objekt wird nie zu Text");
  assert.equal(c.planned, false, "nur ein echtes true zählt");
  assert.deepEqual(c.rackIds, [1, 2, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal("geheim" in c, false);
  assert.deepEqual(r.outlets, [{ id: 2, label: "ok", room: "R S", panel: "", rack: "", rackId: 7 }]);
  assert.equal(r.panels.length, 1, "Patchfeld ohne Anschlüsse fällt weg");
  assert.deepEqual(r.panels[0].ports, [{ nr: "1", text: "t".repeat(20) }]);
});

test("Verkabelung: Obergrenzen 5000 Kabel, 5000 Dosen, 500 Patchfelder à 96 — gekürzt wird gemeldet", async () => {
  assert.deepEqual(CABLING_LIMITS, { racks: 500, cables: 5000, outlets: 5000, panels: 500, portsPerPanel: 96 });
  const many = (n, f) => Array.from({ length: n }, (_, i) => f(i + 1));
  const r = await createDokuProxy({
    fetchImpl: fakeFetch(() =>
      json(200, {
        racks: many(600, (id) => ({ id, name: `R${id}` })),
        cables: many(5100, (id) => ({ id, no: String(id) })),
        outlets: many(5100, (id) => ({ id, label: `D${id}` })),
        panels: many(550, (id) => ({ id, name: `P${id}`, ports: many(120, (n) => ({ nr: String(n), text: String(n) })) })),
      })
    ),
  }).cabling("c-1");
  assert.deepEqual([r.racks.length, r.cables.length, r.outlets.length, r.panels.length], [500, 5000, 5000, 500]);
  assert.equal(r.panels[0].ports.length, 96);
  assert.equal(r.truncated, true);
  const exact = await createDokuProxy({ fetchImpl: fakeFetch(() => json(200, { cables: many(5000, (id) => ({ id })) })) }).cabling("c-1");
  assert.equal(exact.truncated, false, "genau die Obergrenze ist nicht gekürzt");
});

// Route: gleiche Rechteprüfung wie bei den Geräten (Quelltext, wie beim Geräte-Test oben)
test("Route /api/doku/cabling: customerId Pflicht, nur admins oder tool-doku, sonst noAccess", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const route = src.slice(src.indexOf('app.get("/api/doku/cabling"'), src.indexOf("dokuProxy.cabling(centralId)"));
  assert.match(route, /customerId fehlt/);
  assert.match(route, /if \(!mayUseDoku\(headerUtf8\(req, "X-Authentik-Groups"\)/);
  assert.match(route, /available: false, noAccess: true/);
  assert.ok(route.indexOf("mayUseDoku") < route.length, "Prüfung steht vor dem Abruf");
  // Lesende Route: kein Eintrag nötig, aber auch keiner, der sie versehentlich zum Schreibrecht macht
  const { RULES } = require("../lib/permissions");
  assert.equal(RULES.some(([m, re]) => m.test("GET") && re.test("/api/doku/cabling")), false);
});
