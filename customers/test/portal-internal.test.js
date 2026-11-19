// Kundenportal — interne Endpunkte in customers (Spec §1.2, Schritt 1). Sicherheitsorientiert:
// eigenes Geheimnis, Felder-Whitelist, Mandantengrenze über die üblichen Sperren (Papierkorb,
// inaktiv, zusammengeführt, Portal aus, Zugang "kein").
require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "settings", "share", "sites", "speak", "status", "tickets"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const crypto = require("crypto");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH } = require("./helper");

setup("customers-portal-");
require("@emha/stack-core/service-auth-testkit").on("customers", "tickets", "settings", "know", "runbooks", "emergency", "share", "status");
process.env.PORTAL_CONTEXT_SECRET = "portal-context-test-secret";
const { createApp } = require("../server");
const portalContext = require("@emha/stack-core/portal-context");

let server;
let base = "";
const call = caller(() => base);
const PORTAL = require("@emha/stack-core/service-auth-testkit").headers("portal", "customers"); // Dienst-Token (vf-w3b-auth)
const sha256 = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex");

before(async () => {
  server = await listen(createApp());
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

let customer;
let primary;
let colleague;

test("Vorbereitung: Kunde mit zwei Kontakten, Portal zunächst aus", async () => {
  const c = await call("POST", "/api/internal/customers", { body: { name: "Ostermann Bau GmbH", city: "Ulm" }, headers: AUTH });
  assert.equal(c.status, 201);
  customer = c.data.customer;
  assert.equal(customer.portalEnabled, false);

  const p = await call("POST", `/api/internal/customers/${customer.id}/contacts`, {
    body: { name: "Petra Ostermann", email: "petra@ostermann.example", isPrimary: true },
    headers: AUTH,
  });
  assert.equal(p.status, 201);
  primary = p.data.contact;
  assert.equal(primary.portalAccess, "none");

  const k = await call("POST", `/api/internal/customers/${customer.id}/contacts`, {
    body: { name: "Kolja Ostermann", email: "kolja@ostermann.example" },
    headers: AUTH,
  });
  colleague = k.data.contact;
});

test("Portal aus: keine Login-Kandidaten, kein Live-Check, obwohl Zugang gesetzt wäre", async () => {
  await call("PUT", `/api/contacts/${primary.id}`, { body: { portalAccess: "all" }, headers: AUTH });
  const cand = await call("POST", "/api/internal/portal/login-candidates", { body: { email: "petra@ostermann.example" }, headers: PORTAL });
  assert.equal(cand.status, 200);
  assert.deepEqual(cand.data.candidates, []);
  const live = await call("GET", `/api/internal/portal/contacts/${primary.id}`, { headers: PORTAL });
  assert.equal(live.status, 404);
});

test("Kundenportal einschalten setzt den Hauptansprechpartner automatisch auf 'alle Tickets'", async () => {
  const r = await call("PUT", `/api/customers/${customer.id}`, { body: { portalEnabled: true }, headers: AUTH });
  assert.equal(r.status, 200);
  assert.equal(r.data.customer.portalEnabled, true);
  const contacts = await call("GET", `/api/internal/customers/${customer.id}/contacts`, { headers: AUTH });
  const p = contacts.data.contacts.find((x) => x.id === primary.id);
  const k = contacts.data.contacts.find((x) => x.id === colleague.id);
  assert.equal(p.portalAccess, "all");
  assert.equal(k.portalAccess, "none", "Kollege bleibt bei der Vorgabe 'kein Zugang'");
});

test("login-candidates: nur berechtigte Kontakte, Whitelist exakt", async () => {
  const r = await call("POST", "/api/internal/portal/login-candidates", { body: { email: "petra@ostermann.example" }, headers: PORTAL });
  assert.equal(r.status, 200);
  assert.equal(r.data.candidates.length, 1);
  const cand = r.data.candidates[0];
  assert.deepEqual(Object.keys(cand).sort(), ["contactId", "customerId", "customerName"].sort());
  assert.equal(cand.contactId, primary.id);
  assert.equal(cand.customerId, customer.id);

  const none = await call("POST", "/api/internal/portal/login-candidates", { body: { email: "kolja@ostermann.example" }, headers: PORTAL });
  assert.deepEqual(none.data.candidates, [], "Zugang 'kein' ergibt keinen Kandidaten");

  const unknown = await call("POST", "/api/internal/portal/login-candidates", { body: { email: "unbekannt@example.com" }, headers: PORTAL });
  assert.equal(unknown.status, 200);
  assert.deepEqual(unknown.data.candidates, [], "unbekannte Adresse: 200 mit leerer Liste, nie 404");
});

test("GET /contacts/:id: Whitelist exakt, emailHash korrekt, access/customer-Felder", async () => {
  const r = await call("GET", `/api/internal/portal/contacts/${primary.id}`, { headers: PORTAL });
  assert.equal(r.status, 200);
  // P9 portal-eins: `sections` (freigeschaltete Portal-Abschnitte, nur Kurznamen) für die Navigation.
  assert.deepEqual(Object.keys(r.data).sort(), ["contactId", "customerId", "name", "emailHash", "access", "profile", "sections", "context", "customer"].sort());
  assert.deepEqual(r.data.sections, [], "Vorgabe: kein Abschnitt freigeschaltet");
  assert.equal(r.data.emailHash, sha256("petra@ostermann.example"));
  assert.equal(r.data.access, "all");
  assert.deepEqual(
    Object.keys(r.data.customer).sort(),
    ["id", "name", "number", "portalEnabled", "portalEnabledAt", "status", "deleted", "mergedInto"].sort()
  );
  assert.equal(r.data.customer.portalEnabled, true);
  assert.equal(r.data.customer.deleted, false);
  assert.ok(Number.isFinite(r.data.customer.portalEnabledAt), "Stichtag ist gesetzt, seit das Portal eingeschaltet wurde");
});

// Review 2026-09-24, Befund 2: der signierte Kontext trägt die richtigen zentralen Kennungen, den
// Zugriffsumfang und den Stichtag -- und verifiziert nur mit dem RICHTIGEN Geheimnis.
test("GET /contacts/:id: der signierte Kontext lässt sich mit PORTAL_CONTEXT_SECRET verifizieren", async () => {
  const r = await call("GET", `/api/internal/portal/contacts/${primary.id}`, { headers: PORTAL });
  assert.equal(r.status, 200);
  assert.equal(typeof r.data.context, "string");
  assert.ok(r.data.context.length > 0);
  const payload = portalContext.verify(r.data.context, process.env.PORTAL_CONTEXT_SECRET);
  assert.ok(payload, "gültiger Kontext lässt sich mit dem richtigen Geheimnis verifizieren");
  assert.equal(payload.contactCentralId, primary.id);
  assert.equal(payload.customerCentralId, customer.id);
  assert.equal(payload.scope, "all");
  assert.equal(payload.portalEnabledAt, r.data.customer.portalEnabledAt);
  // Bugfix 2026-09-24, Befund 4: tickets braucht die Kontaktadresse fuer Melder-E-Mail eines im
  // Portal angelegten Tickets, nie aus dem Rumpf -- sie reist NUR hier, in der signierten
  // Nutzlast, mit.
  assert.equal(payload.email, "petra@ostermann.example");

  // Falsches Geheimnis (z. B. ein anderer Dienst ohne PORTAL_CONTEXT_SECRET, oder ein Angreifer, der
  // das Portal kompromittiert hat -- das Portal selbst kennt dieses Geheimnis nie): kein Kontext.
  assert.equal(portalContext.verify(r.data.context, "falsches-geheimnis"), null);
});

// Review 2026-09-24, Befund 1 ("Stichtag"): erneutes Aus-/Einschalten darf den ursprünglichen
// Zeitpunkt NICHT verschieben.
test("Stichtag bleibt beim erneuten Aus-/Einschalten unverändert", async () => {
  const before = await call("GET", `/api/internal/customers/${customer.id}`, { headers: AUTH });
  const firstStichtag = before.data.customer.portalEnabledAt;
  assert.ok(Number.isFinite(firstStichtag));

  await call("PUT", `/api/customers/${customer.id}`, { body: { portalEnabled: false }, headers: AUTH });
  await new Promise((r) => setTimeout(r, 5));
  await call("PUT", `/api/customers/${customer.id}`, { body: { portalEnabled: true }, headers: AUTH });

  const after = await call("GET", `/api/internal/customers/${customer.id}`, { headers: AUTH });
  assert.equal(after.data.customer.portalEnabledAt, firstStichtag, "der ERSTE Einschaltzeitpunkt bleibt maßgeblich");
});

test("GET /contacts/:id: 404 bei Zugang 'kein'", async () => {
  const r = await call("GET", `/api/internal/portal/contacts/${colleague.id}`, { headers: PORTAL });
  assert.equal(r.status, 404);
});

test("Live-Check sperrt sofort: Kunde in den Papierkorb, dann inaktiv, dann Portal aus", async () => {
  await call("DELETE", `/api/internal/customers/${customer.id}`, { headers: AUTH });
  assert.equal((await call("GET", `/api/internal/portal/contacts/${primary.id}`, { headers: PORTAL })).status, 404);

  await call("POST", `/api/internal/customers/${customer.id}/restore`, { headers: AUTH });
  assert.equal((await call("GET", `/api/internal/portal/contacts/${primary.id}`, { headers: PORTAL })).status, 200);

  await call("PUT", `/api/internal/customers/${customer.id}`, { body: { status: "inaktiv" }, headers: AUTH });
  assert.equal((await call("GET", `/api/internal/portal/contacts/${primary.id}`, { headers: PORTAL })).status, 404);
  await call("PUT", `/api/internal/customers/${customer.id}`, { body: { status: "aktiv" }, headers: AUTH });

  await call("PUT", `/api/customers/${customer.id}`, { body: { portalEnabled: false }, headers: AUTH });
  assert.equal((await call("GET", `/api/internal/portal/contacts/${primary.id}`, { headers: PORTAL })).status, 404);
  await call("PUT", `/api/customers/${customer.id}`, { body: { portalEnabled: true }, headers: AUTH });
});

test("Live-Check sperrt sofort: Kontakt gelöscht", async () => {
  await call("DELETE", `/api/internal/contacts/${colleague.id}`, { headers: AUTH });
  const r = await call("GET", `/api/internal/portal/contacts/${colleague.id}`, { headers: PORTAL });
  assert.equal(r.status, 404);
});

test("Geheimnisse sind strikt getrennt: CUSTOMERS_INTERNAL_SECRET öffnet Portal-Endpunkte nicht, PORTAL_API_SECRET öffnet die übrige interne API nicht", async () => {
  const withCustomersSecret = await call("GET", `/api/internal/portal/contacts/${primary.id}`, { headers: AUTH });
  assert.equal(withCustomersSecret.status, 404);
  const withPortalSecret = await call("GET", `/api/internal/customers/${customer.id}`, { headers: PORTAL });
  assert.equal(withPortalSecret.status, 401);
  const noAuth = await call("GET", `/api/internal/portal/contacts/${primary.id}`, { headers: {} });
  assert.equal(noAuth.status, 404);
  const wrongAuth = await call("GET", `/api/internal/portal/contacts/${primary.id}`, { headers: { "X-Internal-Auth": "falsch" } });
  assert.equal(wrongAuth.status, 404);
});

test("Kundenlogo: 404 solange kein Logo hinterlegt und solange Portal aus ist", async () => {
  const enabled = await call("GET", `/api/internal/portal/customers/${customer.id}/logo`, { headers: PORTAL, raw: true });
  assert.equal(enabled.status, 404);
  await call("PUT", `/api/customers/${customer.id}`, { body: { portalEnabled: false }, headers: AUTH });
  const disabled = await call("GET", `/api/internal/portal/customers/${customer.id}/logo`, { headers: PORTAL, raw: true });
  assert.equal(disabled.status, 404);
});
