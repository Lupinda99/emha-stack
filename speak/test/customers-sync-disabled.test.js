// Ohne Dienst-Schlüssel (früher: ohne CUSTOMERS_INTERNAL_SECRET) bleibt der Kundenstamm-Abgleich aus: die Kundenrouten verhalten
// sich wie vor der Anbindung (lokale Anlage, keine Netzabhängigkeit) — die bestehende App braucht
// also keinen erreichbaren Kundenstamm, um zu funktionieren.
//
// SPEAK_LIBRARY_DIR/INTERNAL_SECRET müssen VOR dem require("../server") gesetzt sein (server.js
// öffnet die DB und liest die Secrets beim Laden).
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.SPEAK_LIBRARY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "speak-nosecret-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").off("speak", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "status", "tickets");
delete process.env.CUSTOMERS_URL;

const { app, SERVICE_READY } = require("../server");

let server;
let base;

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function call(method, p, body) {
  const res = await fetch(base + p, {
    method,
    headers: { "content-type": "application/json", "X-Internal-Auth": "test" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

test("ohne Dienst-Schlüssel ist der Abgleich in dieser Umgebung tatsächlich aus", () => {
  assert.equal(SERVICE_READY, false);
});

test("Sync aus ohne Secret: Kunde anlegen bleibt lokal, ohne Netzzugriff auf den Kundenstamm", async () => {
  const r = await call("POST", "/api/customers", { name: "Ohne Kundenstamm GmbH" });
  assert.equal(r.status, 201);
  assert.equal(r.data.item.name, "Ohne Kundenstamm GmbH");

  const list = await call("GET", "/api/customers");
  assert.equal(list.status, 200);
  const found = list.data.items.find((c) => c.name === "Ohne Kundenstamm GmbH");
  assert.ok(found, "neu angelegter Kunde muss in der Liste stehen");
  assert.equal(found.active, 1);
  assert.equal(found.centralId, null);
});

test("GET /api/internal/customers/:id/summary ohne CUSTOMERS_INTERNAL_SECRET -> 404, nie 403", async () => {
  // Nutzt absichtlich das App-eigene INTERNAL_SECRET als X-Internal-Auth-Wert — genau das darf
  // NICHT ausreichen, sonst würde die Cockpit-Route mit dem falschen Geheimnis öffnen.
  const res = await fetch(base + "/api/internal/customers/irgendwas/summary", {
    headers: { "X-Internal-Auth": "test" },
  });
  assert.equal(res.status, 404);
});

test("PUT /api/customers/:id (Umbenennen) ohne Secret -> 503, kein lokaler Fallback", async () => {
  const created = await call("POST", "/api/customers", { name: "Umbenennen GmbH" });
  const r = await call("PUT", `/api/customers/${created.data.item.id}`, { name: "Neuer Name GmbH" });
  assert.equal(r.status, 503);
});
