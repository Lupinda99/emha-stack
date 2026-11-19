// Paket rmm-im-ticket (D4): Gerät im Ticket zuordnen und wechseln. Die Auswahl läuft über ein
// <select data-search> (shared/select-search.js) aus der Geräteliste des Ticket-Kunden; der Server
// prüft, dass das Gerät zum Kunden des Tickets gehört, und schreibt bei Zuordnen, Wechseln und
// Entfernen einen Verlaufseintrag (kind „device“) — bei „Wechseln“ mit dem vorherigen Namen.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-device-pick-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;

const C = require("../public/device-card.js");
const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const CENTRAL = "11111111-2222-3333-4444-555555555555";
const OTHER = "99999999-2222-3333-4444-555555555555";
const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "anna@example.test", "X-Authentik-Groups": "tool-tickets|admins" };
const ref = (over = {}) => ({ deviceId: "12", customerCentralId: CENTRAL, name: "FW-01", key: "g12", source: "general", ...over });

// --- Auswahlliste (rein) ----------------------------------------------------------------------------
const DEVICES = [
  { deviceId: "12", key: "g12", source: "general", customerCentralId: CENTRAL, name: "FW-01", type: "Firewall", location: "Zentrale Ulm", url: "x" },
  { deviceId: "7", key: "r7", source: "rack", customerCentralId: CENTRAL, name: "Patchfeld <A>", type: null, location: null },
  { deviceId: "13", key: "g13", source: "general", customerCentralId: CENTRAL, name: "PC-LAGER", type: "PC", location: "Bauhof" },
];
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

test("pickerOptionsHtml: Name · Typ · Standort, das aktuelle Gerät vorgewählt und benannt, nichts unescaped", () => {
  const h = C.pickerOptionsHtml(DEVICES, "g12", esc);
  assert.match(h, /^<option value="">— Gerät wählen —<\/option>/);
  assert.match(h, /<option value="0" selected>FW-01 · Firewall · Zentrale Ulm \(zugeordnet\)<\/option>/);
  assert.match(h, /<option value="1">Patchfeld &lt;A&gt;<\/option>/);
  assert.match(h, /<option value="2">PC-LAGER · PC · Bauhof<\/option>/);
  assert.doesNotMatch(h, /<A>/);
  assert.doesNotMatch(C.pickerOptionsHtml(DEVICES, null, esc), /selected/);
});

test("pickerState: gültige Wahl liefert den Verweis mit genau den fünf Feldern; „geändert“ nur bei anderem Gerät", () => {
  const s = C.pickerState(DEVICES, "2", "g12");
  assert.deepEqual(s, { ref: { deviceId: "13", customerCentralId: CENTRAL, name: "PC-LAGER", key: "g13", source: "general" }, changed: true });
  assert.equal(C.pickerState(DEVICES, "0", "g12").changed, false, "dasselbe Gerät noch einmal wählen ändert nichts");
  assert.equal(C.pickerState(DEVICES, "0", null).changed, true);
  for (const bad of ["", "9", "-1", "x", "1.5", null, undefined, "0 "]) assert.deepEqual(C.pickerState(DEVICES, bad, "g12"), { ref: null, changed: false }, String(bad));
});

// --- Server -----------------------------------------------------------------------------------------
let app;
let server;
let base;
let db;
before(async () => {
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me");
});
after(() => server.close());

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  await app.settleFollowUps();
  return { status: res.status, data };
}
function customer(name, centralId, active = 1) {
  const known = centralId ? db.prepare("SELECT id FROM customers WHERE central_id = ?").get(centralId) : null;
  if (known) return known.id;
  return db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, ?, ?, ?)").run(name, centralId || null, centralId ? "K-" + centralId.slice(0, 4) : null, active, Date.now()).lastInsertRowid;
}
async function ticket(customerId) {
  const r = await call("POST", "/api/tickets", { body: { customerId, title: "Firewall meldet Fehler", description: "Der Tunnel zum Bauhof bricht ab und baut sich nicht wieder auf." } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.id;
}
const deviceEvents = (id) => db.prepare("SELECT payload FROM ticket_events WHERE ticket_id = ? AND kind = 'device' ORDER BY id").all(id).map((e) => JSON.parse(e.payload));
const stored = (id) => JSON.parse(db.prepare("SELECT device_ref_json FROM tickets WHERE id = ?").get(id).device_ref_json || "null");

test("Zuordnen: Verweis gespeichert, Verlaufseintrag mit Name und Schlüssel", async () => {
  const id = await ticket(customer("Musterbau GmbH", CENTRAL));
  const r = await call("PUT", `/api/tickets/${id}/device`, { body: { deviceRef: ref() } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.deviceRef.key, "g12");
  assert.equal(stored(id).name, "FW-01");
  assert.deepEqual(deviceEvents(id), [{ name: "FW-01", key: "g12", from: null }]);
});

test("Wechseln: neues Gerät gespeichert, der Verlaufseintrag nennt das vorherige", async () => {
  const id = await ticket(customer("Musterbau GmbH", CENTRAL));
  await call("PUT", `/api/tickets/${id}/device`, { body: { deviceRef: ref() } });
  const r = await call("PUT", `/api/tickets/${id}/device`, { body: { deviceRef: ref({ deviceId: "13", name: "PC-LAGER", key: "g13" }) } });
  assert.equal(r.status, 200);
  assert.equal(stored(id).key, "g13");
  assert.deepEqual(deviceEvents(id), [{ name: "FW-01", key: "g12", from: null }, { name: "PC-LAGER", key: "g13", from: "FW-01" }]);
});

test("Dasselbe Gerät noch einmal zuordnen: kein neuer Verlaufseintrag", async () => {
  const id = await ticket(customer("Musterbau GmbH", CENTRAL));
  await call("PUT", `/api/tickets/${id}/device`, { body: { deviceRef: ref() } });
  const r = await call("PUT", `/api/tickets/${id}/device`, { body: { deviceRef: ref() } });
  assert.equal(r.status, 200);
  assert.equal(deviceEvents(id).length, 1);
});

test("Entfernen: Verweis weg, Verlaufseintrag mit dem früheren Namen; zweites Entfernen schreibt nichts", async () => {
  const id = await ticket(customer("Musterbau GmbH", CENTRAL));
  await call("PUT", `/api/tickets/${id}/device`, { body: { deviceRef: ref() } });
  const r = await call("PUT", `/api/tickets/${id}/device`, { body: { deviceRef: null } });
  assert.equal(r.status, 200);
  assert.equal(r.data.deviceRef, null);
  assert.equal(stored(id), null);
  assert.deepEqual(deviceEvents(id).at(-1), { name: null, from: "FW-01", removed: true });
  const again = await call("PUT", `/api/tickets/${id}/device`, { body: { deviceRef: null } });
  assert.equal(again.status, 200);
  assert.equal(deviceEvents(id).length, 2);
});

test("Ein Gerät eines anderen Kunden wird abgelehnt (400) — Verweis und Verlauf bleiben unverändert", async () => {
  const id = await ticket(customer("Musterbau GmbH", CENTRAL));
  await call("PUT", `/api/tickets/${id}/device`, { body: { deviceRef: ref() } });
  const r = await call("PUT", `/api/tickets/${id}/device`, { body: { deviceRef: ref({ customerCentralId: OTHER, deviceId: "99", key: "g99", name: "FREMD" }) } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /anderen Kunden/);
  assert.equal(stored(id).key, "g12");
  assert.equal(deviceEvents(id).length, 1);
});

test("Kunde ohne zentrale Kennung: kein Gerät zuordenbar (die Oberfläche bietet es dort auch nicht an)", async () => {
  const id = await ticket(customer("Lokal GmbH", null));
  const r = await call("PUT", `/api/tickets/${id}/device`, { body: { deviceRef: ref() } });
  assert.equal(r.status, 400);
});

test("Ungültige Verweise (Form) 400, unbekanntes Ticket 404, Kunde im Papierkorb 404", async () => {
  const cid = customer("Musterbau GmbH", CENTRAL);
  const id = await ticket(cid);
  assert.equal((await call("PUT", `/api/tickets/${id}/device`, { body: { deviceRef: "x" } })).status, 400);
  assert.equal((await call("PUT", `/api/tickets/${id}/device`, { body: { deviceRef: { name: "x" } } })).status, 400);
  assert.equal((await call("PUT", "/api/tickets/999999/device", { body: { deviceRef: ref() } })).status, 404);
  const trashed = customer("Gelöscht GmbH", OTHER, 0);
  db.prepare("UPDATE tickets SET customer_id = ? WHERE id = ?").run(trashed, id);
  assert.equal((await call("PUT", `/api/tickets/${id}/device`, { body: { deviceRef: ref({ customerCentralId: OTHER }) } })).status, 404);
});

test("pickerState: auch mehrstellige Indizes (lange Geräteliste)", () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ deviceId: String(i + 1), key: `g${i + 1}`, source: "general", customerCentralId: CENTRAL, name: `PC-${i + 1}` }));
  assert.equal(C.pickerState(many, "17", null).ref.name, "PC-18");
  assert.equal(C.pickerState(many, "29", null).ref.name, "PC-30");
  assert.deepEqual(C.pickerState(many, "30", null), { ref: null, changed: false }, "hinter dem Ende");
});
