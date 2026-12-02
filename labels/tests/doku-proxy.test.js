"use strict";
require("@emha/stack-core/service-auth-testkit").install("labels"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const test = require("node:test");
const assert = require("node:assert/strict");
const { createDokuProxy } = require("../lib/doku-proxy");

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    return handler(url, opts);
  };
  fn.calls = calls;
  return fn;
}

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

test("ohne CUSTOMERS_INTERNAL_SECRET: leere Liste, available:false, kein Fetch-Aufruf", () => require("@emha/stack-core/service-auth-testkit").without("labels", async () => {
  const fetchImpl = fakeFetch(() => {
    throw new Error("darf nicht aufgerufen werden");
  });
  const proxy = createDokuProxy({ secret: "", fetchImpl, log: { warn() {} } });
  assert.deepEqual(await proxy.devices("c-1"), { devices: [], available: false });
  assert.equal(fetchImpl.calls.length, 0);
}));

test("ohne centralId: leere Liste, available:false, kein Fetch-Aufruf", async () => {
  const fetchImpl = fakeFetch(() => {
    throw new Error("darf nicht aufgerufen werden");
  });
  const proxy = createDokuProxy({ secret: "s3cr3t", fetchImpl });
  assert.deepEqual(await proxy.devices(""), { devices: [], available: false });
  assert.equal(fetchImpl.calls.length, 0);
});

test("erfolgreicher Abruf: richtige URL/Header, Felder auf feste Form gebracht", async () => {
  const fetchImpl = fakeFetch((url) => {
    assert.equal(url, "http://doku:3000/api/internal/customers/c-1/devices");
    return jsonResponse(200, {
      devices: [
        { id: 2, source: "general", name: "PC-Buero1", kind: "Client", location: "Büro", ip: "10.0.0.5", serial: "SN-42", url: "https://doku.example.test/?customer=c-1&device=2#/geraet" },
        { id: 1, source: "rack", name: "SRV-01", kind: "Switch", location: "Serverraum", url: "https://doku.example.test/?customer=c-1#/geraete" },
      ],
    });
  });
  const proxy = createDokuProxy({ baseUrl: "http://doku:3000", secret: "s3cr3t", fetchImpl });
  const result = await proxy.devices("c-1");
  assert.equal(result.available, true);
  assert.equal(result.devices.length, 2);
  assert.deepEqual(result.devices[0], {
    id: "2",
    source: "general",
    name: "PC-Buero1",
    kind: "Client",
    location: "Büro",
    ip: "10.0.0.5",
    serial: "SN-42",
    url: "https://doku.example.test/?customer=c-1&device=2#/geraet",
    scanUrl: "",
    qrUrl: "https://doku.example.test/?customer=c-1&device=2#/geraet",
  });
  assert.deepEqual(result.devices[1], {
    id: "1",
    source: "rack",
    name: "SRV-01",
    kind: "Switch",
    location: "Serverraum",
    ip: "",
    serial: "",
    url: "https://doku.example.test/?customer=c-1#/geraete",
    scanUrl: "",
    qrUrl: "https://doku.example.test/?customer=c-1#/geraete",
  });
  const [{ opts }] = fetchImpl.calls;
  assert.match(String(opts.headers["X-Service-Token"] || opts.headers["x-service-token"] || ""), /^v1\./);
});

test("centralId wird in der URL kodiert", async () => {
  const fetchImpl = fakeFetch((url) => {
    assert.equal(url, "http://doku:3000/api/internal/customers/c%2Fx/devices");
    return jsonResponse(200, { devices: [] });
  });
  const proxy = createDokuProxy({ baseUrl: "http://doku:3000", secret: "s", fetchImpl });
  await proxy.devices("c/x");
});

test("404 (unbekannter oder im Papierkorb liegender Kunde): available:true, notFound:true, leere Liste", async () => {
  const fetchImpl = fakeFetch(() => ({ ok: false, status: 404, json: async () => ({ error: "not found" }) }));
  const proxy = createDokuProxy({ secret: "s", fetchImpl, log: { warn() {} } });
  assert.deepEqual(await proxy.devices("c-weg"), { devices: [], available: true, notFound: true });
});

test("anderer HTTP-Fehler: available:false", async () => {
  const fetchImpl = fakeFetch(() => ({ ok: false, status: 500, json: async () => ({}) }));
  const proxy = createDokuProxy({ secret: "s", fetchImpl, log: { warn() {} } });
  assert.deepEqual(await proxy.devices("c-1"), { devices: [], available: false });
});

test("Netzfehler (z.B. Timeout): available:false, wirft nicht", async () => {
  const fetchImpl = fakeFetch(() => {
    throw new Error("ECONNREFUSED");
  });
  const proxy = createDokuProxy({ secret: "s", fetchImpl, log: { warn() {} } });
  assert.deepEqual(await proxy.devices("c-1"), { devices: [], available: false });
});

test("kaputtes JSON: available:false statt Wurf", async () => {
  const fetchImpl = fakeFetch(() => ({
    ok: true,
    status: 200,
    json: async () => {
      throw new Error("kaputt");
    },
  }));
  const proxy = createDokuProxy({ secret: "s", fetchImpl, log: { warn() {} } });
  assert.deepEqual(await proxy.devices("c-1"), { devices: [], available: false });
});

test("Geräte ohne id oder name werden verworfen (defensiv gegen kaputte Antworten)", async () => {
  const fetchImpl = fakeFetch(() =>
    jsonResponse(200, {
      devices: [
        { id: 1, name: "OK" },
        { id: null, name: "Ohne ID" },
        { id: 2, name: "" },
        { name: "Ohne ID-Feld" },
      ],
    })
  );
  const proxy = createDokuProxy({ secret: "s", fetchImpl });
  const result = await proxy.devices("c-1");
  assert.equal(result.devices.length, 1);
  assert.equal(result.devices[0].name, "OK");
});

test("devices ist kein Array in der Antwort: leere Liste statt Absturz", async () => {
  const fetchImpl = fakeFetch(() => jsonResponse(200, { devices: null }));
  const proxy = createDokuProxy({ secret: "s", fetchImpl });
  assert.deepEqual(await proxy.devices("c-1"), { devices: [], available: true });
});

// Audit C16 (2026-12-02): Geräte mit IP/Seriennummer nur für admins oder tool-doku.
test("mayUseDoku: nur admins oder tool-doku; server.js prüft vor dem Abruf", () => {
  const { mayUseDoku } = require("../lib/doku-proxy");
  assert.equal(mayUseDoku(["tool-labels"]), false);
  assert.equal(mayUseDoku([]), false);
  assert.equal(mayUseDoku(undefined), false);
  assert.equal(mayUseDoku(["tool-labels", "tool-doku"]), true);
  assert.equal(mayUseDoku(["admins"]), true);
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "server.js"), "utf8");
  const route = src.slice(src.indexOf('app.get("/api/doku/devices"'), src.indexOf("dokuProxy.devices(centralId)"));
  assert.match(route, /if \(!mayUseDoku\(headerUtf8\(req, "X-Authentik-Groups"\)/);
  assert.match(route, /devices: \[\], available: false, noAccess: true/);
});
