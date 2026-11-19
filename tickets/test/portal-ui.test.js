// Ticketakte, Kundenportal (Ausbau, Review 2026-09-24 "Zusätzlich"): Schalter "Im Kundenportal
// sichtbar" nur wenn der Kunde das Portal hat (lib/customer-portal-status.js, Live-Abfrage, fail
// soft), plus der Merker selbst (tickets.portal_visible, Migration 15).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-portal-ui-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
delete process.env.TICKETS_SMTP_HOST;

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example", "X-Authentik-Groups": "admins|tool-tickets" };

let fakeCustomers;
let server;
let base;
let customerPortalEnabled = true;
// Bugfix 2026-09-24, Befund 5: fuer die vier portalVisibility-Zustaende braucht es zusaetzlich
// zum reinen Ja/Nein den Stichtag -- steuerbar je Test, Vorgabe null (kein Stichtag gesetzt).
let customerPortalEnabledAt = null;

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

before(async () => {
  // Kleiner Ersatz für customers -- tickets' customers-sync.js legt einen neuen Kunden IMMER
  // zuerst zentral an (POST /api/internal/customers), sobald CUSTOMERS_INTERNAL_SECRET gesetzt ist
  // (Bedingung für den eigentlich zu testenden Live-Check GET /api/internal/customers/:id, siehe
  // lib/customer-portal-status.js) -- diese Route muss also ein plausibles {customer:{...}}
  // liefern, sonst scheitert schon die Testvorbereitung (POST /api/tickets braucht einen Kunden).
  let nextId = 1;
  fakeCustomers = http.createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (!require("@emha/stack-core/service-auth-testkit").accepts(req)) {
      res.statusCode = 403;
      res.end();
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, "http://x");
    if (req.method === "POST" && url.pathname === "/api/internal/customers") {
      const parsed = JSON.parse(body || "{}");
      const id = `central-${nextId}`;
      nextId += 1;
      res.statusCode = 201;
      res.end(JSON.stringify({ customer: { id, name: parsed.name, number: `K-TEST-${nextId}`, version: 1 } }));
      return;
    }
    if (req.method === "GET" && /^\/api\/internal\/customers\//.test(url.pathname)) {
      res.end(JSON.stringify({ customer: { portalEnabled: customerPortalEnabled, portalEnabledAt: customerPortalEnabledAt } }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "unbekannt (Fake-customers kennt nur create und GET :id)" }));
  });
  await new Promise((r) => fakeCustomers.listen(0, "127.0.0.1", r));
  process.env.CUSTOMERS_URL = `http://127.0.0.1:${fakeCustomers.address().port}`;

  const { createApp } = require("../server");
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  await new Promise((r) => fakeCustomers.close(r));
});

test("Ticket: customerPortalEnabled=true, wenn customers es meldet; portalVisible Vorgabe 0", async () => {
  customerPortalEnabled = true;
  const c = await call("POST", "/api/customers", { body: { name: "Portal-Sichtbar GmbH" } });
  const customerId = c.data.id;
  const t = await call("POST", "/api/tickets", { body: { customerId, title: "Testticket" } });
  const detail = await call("GET", `/api/tickets/${t.data.id}`);
  assert.equal(detail.data.customerPortalEnabled, true);
  assert.equal(detail.data.portalVisible, false);
});

test("Ticket: customerPortalEnabled=false, wenn customers es meldet oder nicht erreichbar ist (fail soft, kein Absturz)", async () => {
  customerPortalEnabled = false;
  const c = await call("POST", "/api/customers", { body: { name: "Portal-Aus GmbH" } });
  const customerId = c.data.id;
  const t = await call("POST", "/api/tickets", { body: { customerId, title: "Testticket 2" } });
  const detail = await call("GET", `/api/tickets/${t.data.id}`);
  assert.equal(detail.data.customerPortalEnabled, false);

  // customers nicht erreichbar: die Ticketakte muss trotzdem laden, nur ohne den Schalter.
  const savedUrl = process.env.CUSTOMERS_URL;
  process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
  try {
    const detail2 = await call("GET", `/api/tickets/${t.data.id}`);
    assert.equal(detail2.status, 200, "ein nicht erreichbares customers darf die Ticketakte nicht scheitern lassen");
    assert.equal(detail2.data.customerPortalEnabled, false);
  } finally {
    process.env.CUSTOMERS_URL = savedUrl;
  }
});

test("PATCH portalVisible: setzt und liest den Merker, unabhängig vom Stichtag", async () => {
  const c = await call("POST", "/api/customers", { body: { name: "Freigabe GmbH" } });
  const customerId = c.data.id;
  const t = await call("POST", "/api/tickets", { body: { customerId, title: "Altes Ticket" } });
  const on = await call("PATCH", `/api/tickets/${t.data.id}`, { body: { portalVisible: true } });
  assert.equal(on.status, 200);
  const detail = await call("GET", `/api/tickets/${t.data.id}`);
  assert.equal(detail.data.portalVisible, true);
  const off = await call("PATCH", `/api/tickets/${t.data.id}`, { body: { portalVisible: false } });
  assert.equal(off.status, 200);
  const detail2 = await call("GET", `/api/tickets/${t.data.id}`);
  assert.equal(detail2.data.portalVisible, false);
});

// Bugfix 2026-09-24, Befund 5: der Fehler aus dem Live-Test -- ein Ticket, das NACH dem
// Stichtag entsteht, ist automatisch sichtbar (VISIBLE_SQL), die Akte zeigte den Schalter aber
// anhand des rohen (dann noch 0) Merkers faelschlich als "nicht sichtbar".
test("portalVisibility: kein_portal, wenn der Kunde das Portal nicht hat", async () => {
  customerPortalEnabled = false;
  customerPortalEnabledAt = null;
  const c = await call("POST", "/api/customers", { body: { name: "Ohne Portal GmbH" } });
  const t = await call("POST", "/api/tickets", { body: { customerId: c.data.id, title: "x" } });
  const detail = await call("GET", `/api/tickets/${t.data.id}`);
  assert.equal(detail.data.portalVisibility, "kein_portal");
});

test("portalVisibility: stichtag, wenn das Ticket NACH dem Stichtag entstand -- unabhängig vom Merker", async () => {
  customerPortalEnabled = true;
  customerPortalEnabledAt = 1; // weit in der Vergangenheit -- jedes neue Ticket liegt danach
  const c = await call("POST", "/api/customers", { body: { name: "Neu seit Freischaltung GmbH" } });
  const t = await call("POST", "/api/tickets", { body: { customerId: c.data.id, title: "Neues Ticket" } });
  const detail = await call("GET", `/api/tickets/${t.data.id}`);
  assert.equal(detail.data.portalVisible, false, "der rohe Merker bleibt unangetastet");
  assert.equal(detail.data.portalVisibility, "stichtag", "trotzdem automatisch sichtbar, weil nach dem Stichtag entstanden");
});

test("portalVisibility: nicht_sichtbar VOR dem Stichtag, freigegeben nach dem Umschalten", async () => {
  customerPortalEnabled = true;
  customerPortalEnabledAt = Date.now() + 10_000_000; // weit in der Zukunft -- Ticket entsteht davor
  const c = await call("POST", "/api/customers", { body: { name: "Vor Freischaltung GmbH" } });
  const t = await call("POST", "/api/tickets", { body: { customerId: c.data.id, title: "Altes Ticket" } });
  const before = await call("GET", `/api/tickets/${t.data.id}`);
  assert.equal(before.data.portalVisibility, "nicht_sichtbar");
  await call("PATCH", `/api/tickets/${t.data.id}`, { body: { portalVisible: true } });
  const after = await call("GET", `/api/tickets/${t.data.id}`);
  assert.equal(after.data.portalVisibility, "freigegeben");
});
