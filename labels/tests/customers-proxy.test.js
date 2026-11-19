"use strict";
require("@emha/stack-core/service-auth-testkit").install("labels"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createCustomersProxy } = require("../lib/customers-proxy");
const { createTemplateStore } = require("../lib/templates");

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
  const proxy = createCustomersProxy({ app: "labels", secret: "", fetchImpl, log: { warn() {} } });
  const result = await proxy.list();
  assert.deepEqual(result, { customers: [], available: false });
  assert.equal(fetchImpl.calls.length, 0);
}));

test("erfolgreicher Abruf: nur aktive Kunden (kein deletedAt/mergedInto), nach Name sortiert, richtige Header", async () => {
  const fetchImpl = fakeFetch((url) => {
    assert.equal(url, "http://customers:3000/api/internal/customers?since=0");
    return jsonResponse(200, {
      version: 5,
      customers: [
        { id: "c-2", number: "K-1002", name: "Zahnarztpraxis Dr. Beispiel" },
        { id: "c-1", number: "K-1001", name: "Musterbau GmbH" },
        { id: "c-9", number: "K-1009", name: "Gelöscht GmbH", deletedAt: 123 },
        { id: "c-8", number: "K-1008", name: "Verschmolzen GmbH", mergedInto: "c-1" },
      ],
    });
  });
  const proxy = createCustomersProxy({ app: "labels", baseUrl: "http://customers:3000", secret: "s3cr3t", fetchImpl });
  const result = await proxy.list();
  assert.deepEqual(result, {
    customers: [
      { id: "c-1", number: "K-1001", name: "Musterbau GmbH", active: true },
      { id: "c-2", number: "K-1002", name: "Zahnarztpraxis Dr. Beispiel", active: true },
    ],
    available: true,
  });
  const [{ opts }] = fetchImpl.calls;
  assert.match(String(opts.headers["X-Service-Token"] || opts.headers["x-service-token"] || ""), /^v1\./);
  assert.equal(opts.headers["X-Origin-App"], undefined);
});

test("Ergebnis wird 60s gecacht: zweiter Aufruf innerhalb des Fensters ruft den Kundenstamm nicht erneut auf", async () => {
  let now = 1000;
  const fetchImpl = fakeFetch(() => jsonResponse(200, { customers: [{ id: "c-1", name: "Musterbau GmbH" }] }));
  const proxy = createCustomersProxy({ app: "labels", secret: "s", fetchImpl, now: () => now });
  await proxy.list();
  now += 59000;
  await proxy.list();
  assert.equal(fetchImpl.calls.length, 1, "innerhalb 60s kein zweiter Abruf");
  now += 2000; // jetzt 61s seit dem ersten Abruf
  await proxy.list();
  assert.equal(fetchImpl.calls.length, 2, "nach 60s wird erneut abgerufen");
});

test("Netzfehler: available:false, wird NICHT gecacht (nächster Aufruf versucht es erneut)", async () => {
  let now = 0;
  const fetchImpl = fakeFetch(() => {
    throw new Error("ECONNREFUSED");
  });
  const proxy = createCustomersProxy({ app: "labels", secret: "s", fetchImpl, now: () => now, log: { warn() {} } });
  const first = await proxy.list();
  assert.deepEqual(first, { customers: [], available: false });
  now += 1; // weit innerhalb der 60s
  const second = await proxy.list();
  assert.deepEqual(second, { customers: [], available: false });
  assert.equal(fetchImpl.calls.length, 2, "ein Fehlschlag hält keinen 60s-Cache-Eintrag");
});

test("HTTP-Fehlerstatus (z. B. 500) liefert ebenfalls available:false statt zu werfen", async () => {
  const fetchImpl = fakeFetch(() => jsonResponse(500, { error: "kaputt" }));
  const proxy = createCustomersProxy({ app: "labels", secret: "s", fetchImpl, log: { warn() {} } });
  const result = await proxy.list();
  assert.deepEqual(result, { customers: [], available: false });
});

// "Spalte": eine Vorlage trägt zusätzlich zum Namen jetzt Kunde (Freitext, additiv) und
// central_id, wenn die Combobox einen Treffer im Kundenstamm hatte.
function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "labels-customer-templates-"));
  return createTemplateStore(path.join(dir, "templates.json"));
}

test("save() speichert customerName additiv und ohne Treffer ist customerCentralId null", () => {
  const store = tempStore();
  const record = store.save({ name: "Musterbau GmbH — Asset-Labels", type: "asset", formatId: "avery-l7160", customerName: "Musterbau GmbH" });
  assert.equal(record.customerName, "Musterbau GmbH");
  assert.equal(record.customerCentralId, null);
});

test("save() speichert customerCentralId, wenn die Combobox einen Treffer im Kundenstamm hatte", () => {
  const store = tempStore();
  const record = store.save({ name: "Musterbau GmbH — Asset-Labels", type: "asset", formatId: "avery-l7160", customerName: "Musterbau GmbH", customerCentralId: "c-1" });
  assert.equal(record.customerCentralId, "c-1");
  const listed = store.list().find((t) => t.id === record.id);
  assert.equal(listed.customerName, "Musterbau GmbH", "auch in list() sichtbar (kein Logo-Feld, das ausgeblendet wird)");
});

test("save() ohne Kundenangabe funktioniert unverändert (customerName leer, customerCentralId null)", () => {
  const store = tempStore();
  const record = store.save({ name: "Ohne Kundenbezug", type: "text", formatId: "x" });
  assert.equal(record.customerName, "");
  assert.equal(record.customerCentralId, null);
});

// Wie server-wiring.test.js in lookup: server.js startet beim require() sofort einen Listener,
// ein echter HTTP-Test bräuchte einen eigenen Prozess — deshalb Quelltext-Prüfung der Verdrahtung.
test("Vorlagen-Route und Frontend sind an den Kundenstamm-Proxy angebunden", () => {
  const serverSrc = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.match(serverSrc, /app\.get\("\/api\/customers", async \(req, res\) => \{\s*\n\s*res\.json\(await customersProxy\.list\(\)\);/);
  assert.match(serverSrc, /customerName: req\.body\.customerName,/);
  assert.match(serverSrc, /customerCentralId: req\.body\.customerCentralId,/);

  const appSrc = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  assert.match(appSrc, /fetch\("\/api\/customers"\)/);
  assert.match(appSrc, /function centralIdForCustomerName/);
  assert.match(appSrc, /fd\.append\("customerCentralId", centralIdForCustomerName\(customerName\) \|\| ""\)/);

  const indexSrc = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  assert.match(indexSrc, /list="template-customer-options"/);
});
