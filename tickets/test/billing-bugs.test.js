// Tiefe-Audit A3, Abrechnungs-Bugs: Doppelabrechnung im Rechnungsexport, rückwirkender Vertrags-/
// Kundenwechsel, abgelaufene Verträge, fehlender Verlauf bei PUT /api/tickets/:id.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-billing-bugs-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;

const nachweisPdf = require("../lib/nachweis-pdf");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
let server;
let base;
let customerId;
let otherCustomerId;

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, text };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  customerId = (await call("POST", "/api/customers", { body: { name: "Wechsel GmbH" } })).data.id;
  otherCustomerId = (await call("POST", "/api/customers", { body: { name: "Neu AG" } })).data.id;
});
after(() => server.close());

function reportWith(kind) {
  return {
    from: "2026-03-01", to: "2026-03-31", generatedAt: Date.now(), customer: { id: 1, name: "X" },
    totals: { minutes: 60, billableMinutes: 60, nonBillableMinutes: 0, billedMinutes: 60, entries: 1 },
    contracts: [{ id: 3, name: "Vertrag", kind, hourlyRate: 100 }],
    tickets: [{ number: 1001, title: "T", minutes: 60, billableMinutes: 60, entries: [{ workedOn: "2026-03-02", minutes: 60, billable: true, billedMinutes: 60, activityType: "AZ0", description: "Arbeit", contractId: 3 }] }],
  };
}

test("Rechnungsexport: Stundenpaket und Flatrate bepreisen Zeit nicht doppelt, Einzelabrechnung schon", () => {
  for (const kind of ["stundenpaket", "flatrate"]) {
    const groups = nachweisPdf.invoicePositions(reportWith(kind));
    const p = groups[0].positions[0];
    assert.equal(p.amount, 0, kind);
    assert.equal(p.hourlyRate, null, kind);
    assert.equal(p.included, true, kind);
    const csv = nachweisPdf.invoiceCsv(reportWith(kind));
    assert.ok(csv.includes("Arbeit (im Vertrag enthalten)"), kind);
    assert.ok(csv.split("\r\n").some((l) => l.startsWith("Gesamt;") && l.includes(";0,00;")), csv);
  }
  const single = nachweisPdf.invoicePositions(reportWith("einzelabrechnung"))[0].positions[0];
  assert.equal(single.amount, 100);
  assert.equal(single.included, false);
});

test("Neues Ticket: abgelaufener Vertrag wird nicht automatisch zugeordnet, gültiger schon", async () => {
  const c = (await call("POST", "/api/customers", { body: { name: "Ablauf KG" } })).data.id;
  const expired = (await call("POST", "/api/contracts", { body: { customerId: c, name: "Alt", kind: "flatrate", period: "monat", periodStart: "2020-01-01", renewsAt: "2021-01-01" } })).data.id;
  let t = (await call("POST", "/api/tickets", { body: { customerId: c, title: "Ohne gültigen Vertrag" } })).data.id;
  assert.equal((await call("GET", `/api/tickets/${t}`)).data.contractId, null);
  const valid = (await call("POST", "/api/contracts", { body: { customerId: c, name: "Neu", kind: "flatrate", period: "monat", periodStart: "2026-01-01", renewsAt: "2999-01-01" } })).data.id;
  t = (await call("POST", "/api/tickets", { body: { customerId: c, title: "Mit gültigem Vertrag" } })).data.id;
  assert.equal((await call("GET", `/api/tickets/${t}`)).data.contractId, valid);
  // Ausdrücklich gewählt bleibt möglich.
  t = (await call("POST", "/api/tickets", { body: { customerId: c, contractId: expired, title: "Bewusst alt" } })).data.id;
  assert.equal((await call("GET", `/api/tickets/${t}`)).data.contractId, expired);
});

test("Kundenwechsel ohne Wahl: bestehende Zeiten und Material bleiben beim bisherigen Kunden, neue folgen dem Ticket", async () => {
  const t = (await call("POST", "/api/tickets", { body: { customerId, title: "Falscher Kunde" } })).data.id;
  await call("POST", `/api/tickets/${t}/time`, { body: { minutes: 45, description: "Vorher erfasst", workedOn: "2026-02-10" } });
  await call("POST", `/api/tickets/${t}/materials`, { body: { name: "Kabel", quantity: 1, unitPriceCents: 500 } });
  const r = await call("PUT", `/api/tickets/${t}`, { body: { customerId: otherCustomerId, title: "Falscher Kunde" } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.moved, { times: 0, materials: 0, left: { times: 1, materials: 1 } });
  let entries = (await call("GET", `/api/time-entries?ticketId=${t}`)).data.entries;
  assert.equal(entries[0].customerId, customerId, "alte Zeit bleibt beim alten Kunden");
  await call("POST", `/api/tickets/${t}/time`, { body: { minutes: 15, description: "Danach erfasst", workedOn: "2026-02-11" } });
  entries = (await call("GET", `/api/time-entries?ticketId=${t}`)).data.entries;
  assert.equal(entries.find((e) => e.description === "Danach erfasst").customerId, otherCustomerId);
  const detail = (await call("GET", `/api/tickets/${t}`)).data;
  const ev = detail.events.find((e) => e.kind === "ticket_changed");
  assert.ok(ev, "Verlaufseintrag fehlt");
  assert.deepEqual(ev.payload.felder.kunde, { from: "Wechsel GmbH", to: "Neu AG" });
  assert.equal(ev.payload.zeitenGeblieben, 1);
  assert.equal(ev.payload.materialGeblieben, 1);
  assert.equal(ev.payload.zeitenMitgenommen, 0);
});

test("Autosave: schnelle Änderungen hintereinander ergeben einen Verlaufseintrag", async () => {
  const t = (await call("POST", "/api/tickets", { body: { customerId, title: "Start" } })).data.id;
  for (const title of ["S", "St", "Sta", "Stand neu"]) await call("PUT", `/api/tickets/${t}`, { body: { customerId, title } });
  const events = (await call("GET", `/api/tickets/${t}`)).data.events.filter((e) => e.kind === "ticket_changed");
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].payload.felder.titel, { from: "Start", to: "Stand neu" });
  const te = (await call("POST", `/api/tickets/${t}/time`, { body: { minutes: 30, description: "Arbeit" } })).data;
  const id = te.id || (await call("GET", `/api/time-entries?ticketId=${t}`)).data.entries[0].id;
  for (const minutes of [40, 50, 60]) await call("PATCH", `/api/tickets/${t}/time/${id}`, { body: { minutes, description: "Arbeit" } });
  const changed = (await call("GET", `/api/tickets/${t}`)).data.events.filter((e) => e.kind === "time_changed");
  assert.equal(changed.length, 1);
  assert.deepEqual(changed[0].payload.minutes, { from: 30, to: 60 });
});

test("Bulk-Kundenwechsel ohne Wahl lässt bestehende Zeiten stehen und protokolliert das", async () => {
  const t = (await call("POST", "/api/tickets", { body: { customerId, title: "Bulk ohne Mitnahme" } })).data.id;
  await call("POST", `/api/tickets/${t}/time`, { body: { minutes: 30, description: "Alt" } });
  assert.equal((await call("POST", "/api/tickets/bulk", { body: { ticketIds: [t], customerId: otherCustomerId } })).status, 200);
  const entries = (await call("GET", `/api/time-entries?ticketId=${t}`)).data.entries;
  assert.equal(entries[0].customerId, customerId);
  const ev = (await call("GET", `/api/tickets/${t}`)).data.events.find((e) => e.kind === "customer");
  assert.equal(ev.payload.zeitenGeblieben, 1);
});

test("PUT /api/tickets/:id schreibt einen Verlaufseintrag mit den geänderten Feldern", async () => {
  const t = (await call("POST", "/api/tickets", { body: { customerId, title: "Alter Titel", description: "alt" } })).data.id;
  await call("PUT", `/api/tickets/${t}`, { body: { customerId, title: "Neuer Titel", description: "neu", reporterName: "Frau Muster" } });
  const events = (await call("GET", `/api/tickets/${t}`)).data.events.filter((e) => e.kind === "ticket_changed");
  assert.equal(events.length, 1);
  const f = events[0].payload.felder;
  assert.deepEqual(f.titel, { from: "Alter Titel", to: "Neuer Titel" });
  assert.equal(f.beschreibung, true);
  assert.deepEqual(f.melder, { from: null, to: "Frau Muster" });
  assert.equal(f.kunde, undefined);
  assert.equal(events[0].actor, "a.schmidt");
  // Unveränderter PUT: kein weiterer Eintrag.
  await call("PUT", `/api/tickets/${t}`, { body: { customerId, title: "Neuer Titel", description: "neu", reporterName: "Frau Muster" } });
  assert.equal((await call("GET", `/api/tickets/${t}`)).data.events.filter((e) => e.kind === "ticket_changed").length, 1);
});
