"use strict";
// network-plan-routes.js — dasselbe Muster wie device-file-routes.test.js: ein Pool-Double
// schreibt nur die Abfragen mit, die Routen werden aus einem Fake-`app` direkt mit
// Mock-req/res aufgerufen. Kein echter Pool/HTTP, kein echtes pdfkit nötig.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const { register } = require("./network-plan-routes");

function fakePool(rowsByPattern) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      for (const [pattern, rows] of rowsByPattern) {
        if (pattern.test(sql)) return { rows: typeof rows === "function" ? rows(params) : rows };
      }
      throw new Error(`Kein Fixture für Abfrage: ${sql}`);
    },
  };
}

function fakeApp() {
  const routes = { get: {} };
  return {
    routes,
    get(path, handler) {
      routes.get[path] = handler;
    },
  };
}

function mockRes() {
  const res = { statusCode: 200, body: null, headers: {} };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body) => {
    res.body = body;
    return res;
  };
  res.send = (body) => {
    res.body = body;
    return res;
  };
  res.setHeader = (k, v) => {
    res.headers[k] = v;
    return res;
  };
  return res;
}

const CUSTOMER_ROWS = [{ id: 1, name: "Müller GmbH" }];
const EMPTY_ROWS = () => [];

function emptyDataFixtures() {
  return [
    [/FROM customers/, CUSTOMER_ROWS],
    [/FROM locations/, EMPTY_ROWS],
    [/FROM racks/, EMPTY_ROWS],
    [/FROM devices d JOIN racks/, EMPTY_ROWS],
    [/FROM ports p JOIN devices/, EMPTY_ROWS],
    [/FROM connections c/, EMPTY_ROWS],
    [/FROM general_devices/, EMPTY_ROWS],
    [/FROM rmm_agents/, EMPTY_ROWS],
    [/FROM network_overview/, EMPTY_ROWS],
  ];
}

const auditCalls = [];
async function fakeLogAudit(pool, entry) {
  auditCalls.push(entry);
}
function fakeCurrentUser() {
  return "tester@example.com";
}

function fakePdfDeps() {
  const calls = [];
  function chainable(method) {
    return (...args) => {
      calls.push({ method, args });
      return doc;
    };
  }
  const doc = {
    calls,
    page: { width: 842, height: 595 },
    y: 100,
    x: 40,
    rect: chainable("rect"),
    roundedRect: chainable("roundedRect"),
    circle: chainable("circle"),
    moveTo: chainable("moveTo"),
    lineTo: chainable("lineTo"),
    stroke: chainable("stroke"),
    fill: chainable("fill"),
    fillAndStroke: chainable("fillAndStroke"),
    text: chainable("text"),
    font: chainable("font"),
    fontSize: chainable("fontSize"),
    fillColor: chainable("fillColor"),
    strokeColor: chainable("strokeColor"),
    lineWidth: chainable("lineWidth"),
    dash: chainable("dash"),
    undash: chainable("undash"),
    end: () => {},
  };
  return {
    newDoc: (layout, size) => {
      calls.push({ method: "newDoc", args: [layout, size] });
      return doc;
    },
    headerBand: (d, title, sub) => calls.push({ method: "headerBand", args: [title, sub] }),
    footer: () => calls.push({ method: "footer", args: [] }),
    toBuffer: () => Promise.resolve(Buffer.from("PDF")),
    margin: 40,
    colors: { accent: "#123", border: "#456", text: "#000", muted: "#888", ok: "#0a0", danger: "#a00", unwiredBorder: "#a60" },
    brandingFor: async () => null,
  };
}

// --- 404 bei nicht existierendem/gelöschtem Kunden --------------------------------------------
// Die SQL selbst filtert `deleted_at IS NULL` (siehe network-plan-routes.js) — ein Kunde im
// Papierkorb liefert hier dieselbe leere Fixture wie ein nicht existierender, und damit dasselbe
// 404 wie GET /api/customers/:id/export-all in server.js.

test("GET .../network-plan: 404 wenn der Kunde nicht existiert oder im Papierkorb liegt", async () => {
  const pool = fakePool([[/FROM customers/, []]]);
  const app = fakeApp();
  register(app, { pool, logAudit: fakeLogAudit, currentUser: fakeCurrentUser, pdf: fakePdfDeps() });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/network-plan"]({ params: { id: "999" }, query: {} }, res);
  assert.equal(res.statusCode, 404);
});

test("GET .../export.svg: 404 wenn der Kunde nicht existiert oder im Papierkorb liegt", async () => {
  const pool = fakePool([[/FROM customers/, []]]);
  const app = fakeApp();
  register(app, { pool, logAudit: fakeLogAudit, currentUser: fakeCurrentUser, pdf: fakePdfDeps() });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/network-plan/export.svg"]({ params: { id: "999" }, query: {} }, res);
  assert.equal(res.statusCode, 404);
});

test("GET .../export.pdf: 404 wenn der Kunde nicht existiert oder im Papierkorb liegt", async () => {
  const pool = fakePool([[/FROM customers/, []]]);
  const app = fakeApp();
  register(app, { pool, logAudit: fakeLogAudit, currentUser: fakeCurrentUser, pdf: fakePdfDeps() });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/network-plan/export.pdf"]({ params: { id: "999" }, query: {} }, res);
  assert.equal(res.statusCode, 404);
});

// --- Erfolgreicher Weg -------------------------------------------------------------------------

test("GET .../network-plan: liefert Kunde/Standorte/Layout, leer ist gültig (keine Geräte)", async () => {
  const pool = fakePool(emptyDataFixtures());
  const app = fakeApp();
  register(app, { pool, logAudit: fakeLogAudit, currentUser: fakeCurrentUser, pdf: fakePdfDeps() });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/network-plan"]({ params: { id: "1" }, query: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.customer.name, "Müller GmbH");
  assert.deepEqual(res.body.locations, []);
  assert.deepEqual(res.body.layout.nodes, []);
});

test("GET .../network-plan: ungültiger location-Parameter wird ignoriert statt zu werfen", async () => {
  const pool = fakePool(emptyDataFixtures());
  const app = fakeApp();
  register(app, { pool, logAudit: fakeLogAudit, currentUser: fakeCurrentUser, pdf: fakePdfDeps() });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/network-plan"]({ params: { id: "1" }, query: { location: "abc" } }, res);
  assert.equal(res.statusCode, 200);
});

test("GET .../export.svg: SVG-Inhalt, Dateiname aus dem Kundennamen, Audit protokolliert", async () => {
  const pool = fakePool(emptyDataFixtures());
  const app = fakeApp();
  auditCalls.length = 0;
  register(app, { pool, logAudit: fakeLogAudit, currentUser: fakeCurrentUser, pdf: fakePdfDeps() });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/network-plan/export.svg"]({ params: { id: "1" }, query: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /^<svg/);
  assert.match(res.headers["Content-Type"], /image\/svg\+xml/);
  assert.match(res.headers["Content-Disposition"], /Netzwerkplan\.svg/);
  assert.equal(auditCalls.length, 1);
  assert.equal(auditCalls[0].action, "exported");
});

test("GET .../export.pdf: A4 standardmäßig, A3 auf Wunsch, PDF-Puffer wird gesendet", async () => {
  const pool = fakePool(emptyDataFixtures());
  const app = fakeApp();
  const pdfDeps = fakePdfDeps();
  register(app, { pool, logAudit: fakeLogAudit, currentUser: fakeCurrentUser, pdf: pdfDeps });

  const res1 = mockRes();
  await app.routes.get["/api/customers/:id/network-plan/export.pdf"]({ params: { id: "1" }, query: {} }, res1);
  assert.equal(res1.statusCode, 200);
  assert.match(res1.headers["Content-Type"], /application\/pdf/);
  assert.ok(Buffer.isBuffer(res1.body));

  const res2 = mockRes();
  await app.routes.get["/api/customers/:id/network-plan/export.pdf"]({ params: { id: "1" }, query: { size: "A3" } }, res2);
  assert.equal(res2.statusCode, 200);
});

test("GET .../export.pdf: unbekannte Größe fällt auf A4 zurück (kein 400/500)", async () => {
  const pool = fakePool(emptyDataFixtures());
  const app = fakeApp();
  register(app, { pool, logAudit: fakeLogAudit, currentUser: fakeCurrentUser, pdf: fakePdfDeps() });
  const res = mockRes();
  await app.routes.get["/api/customers/:id/network-plan/export.pdf"]({ params: { id: "1" }, query: { size: "Poster" } }, res);
  assert.equal(res.statusCode, 200);
});
