// Leistungsnachweis als PDF (echte Bytes) und Rechnungsexport als CSV (Positionen, Sammelzeilen).
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-nachweis-"));
process.env.INTERNAL_SECRET = "test";
process.env.BRAND_NAME = "Beispiel IT";
delete process.env.TICKETS_SMTP_HOST;

const nachweisPdf = require("../lib/nachweis-pdf");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
let server;
let base;
let customerId;
let contractId;
let ticketId;
const FROM = "2026-01-01";
const TO = "2026-12-31";

async function call(method, url, { body, headers = AUTH, raw = false } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (raw) return res;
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
  customerId = (await call("POST", "/api/customers", { body: { name: "Zahnarztpraxis Dr. Beispiel", contactName: "Dr. Beispiel" } })).data.id;
  contractId = (await call("POST", "/api/contracts", { body: { customerId, name: "Einzelabrechnung", kind: "einzelabrechnung", period: "monat", periodStart: "2026-01-01", hourlyRate: 120 } })).data.id;
  ticketId = (await call("POST", "/api/tickets", { body: { customerId, contractId, title: "Röntgenrechner startet nicht" } })).data.id;
  await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 90, description: "Vor Ort, Netzteil getauscht", workedOn: "2026-03-02" } });
  await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 30, billable: false, description: "Nacharbeit (Kulanz)", workedOn: "2026-03-03" } });
});
after(() => server.close());

test("winAnsi: Typografiezeichen werden ersetzt statt zu Fragezeichen zu werden", () => {
  assert.equal(nachweisPdf.winAnsi("Ein „Test“ – mit Strich …"), 'Ein "Test" - mit Strich ...');
  // Umlaute und das Euro-Zeichen bleiben (WinAnsi kennt sie).
  assert.equal(nachweisPdf.winAnsi("Prüfprotokoll 120 €"), "Prüfprotokoll 120 €");
});

test("Rechnungsexport: Positionen je Vertrag mit Stundensatz und Betrag, Sammelzeile je Vertrag", () => {
  const report = {
    from: FROM, to: TO, generatedAt: Date.now(),
    customer: { id: 1, name: "Zahnarztpraxis Dr. Beispiel" },
    totals: { minutes: 120, billableMinutes: 90, nonBillableMinutes: 30, entries: 2 },
    contracts: [{ id: 7, name: "Einzelabrechnung", hourlyRate: 120 }],
    tickets: [{
      number: 1001, title: "Röntgenrechner", minutes: 120, billableMinutes: 90,
      entries: [
        { workedOn: "2026-03-02", authorName: "Anna Schmidt", minutes: 90, billable: true, description: "Netzteil", contractId: 7 },
        { workedOn: "2026-03-03", authorName: "Anna Schmidt", minutes: 30, billable: false, description: "Kulanz", contractId: 7 },
      ],
    }],
  };
  const groups = nachweisPdf.invoicePositions(report);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].positions.length, 2);
  // 90 Minuten = 1,5 Stunden * 120 EUR = 180 EUR; die nicht abrechenbare Position zählt 0.
  assert.equal(groups[0].positions[0].amount, 180);
  assert.equal(groups[0].positions[1].amount, 0);
  assert.equal(groups[0].amount, 180);

  const csv = nachweisPdf.invoiceCsv(report);
  const lines = csv.slice(1).split("\r\n");
  assert.equal(lines[0], "Vertrag;Ticket;Datum;Beschreibung;Minuten;Stunden;Stundensatz;Betrag");
  assert.ok(lines[1].startsWith("Einzelabrechnung;T-1001;02.03.2026;Netzteil;90;1,50;120,00;180,00"));
  assert.ok(lines[2].includes("nicht abrechenbar"));
  assert.ok(lines[3].startsWith("Einzelabrechnung;Sammelzeile"));
  assert.ok(lines[4].startsWith("Gesamt;;;;120;2,00;;180,00"));
});

test("Rechnungsexport: Zeiten ohne Vertrag stehen in einer eigenen Gruppe ohne Stundensatz", () => {
  const report = {
    from: FROM, to: TO, generatedAt: Date.now(), customer: { id: 1, name: "X" },
    totals: { minutes: 60, billableMinutes: 60, nonBillableMinutes: 0, entries: 1 },
    contracts: [],
    tickets: [{ number: 1002, title: "Ohne Vertrag", minutes: 60, billableMinutes: 60, entries: [{ workedOn: "2026-04-01", minutes: 60, billable: true, description: null, contractId: null }] }],
  };
  const groups = nachweisPdf.invoicePositions(report);
  assert.equal(groups[0].contractName, "ohne Vertrag");
  assert.equal(groups[0].hourlyRate, null);
  assert.equal(groups[0].positions[0].description, "Ohne Vertrag"); // Fallback: der Tickettitel
  assert.equal(groups[0].amount, 0);
});

test("HTTP: format=pdf liefert echte PDF-Bytes mit Dateiname", async () => {
  const res = await call("GET", `/api/reports/leistungsnachweis?customerId=${customerId}&from=${FROM}&to=${TO}&format=pdf`, { raw: true });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/pdf");
  assert.match(res.headers.get("content-disposition"), /attachment; filename="leistungsnachweis_/);
  const buffer = Buffer.from(await res.arrayBuffer());
  assert.ok(buffer.length > 1000, `PDF ist zu klein (${buffer.length} Bytes)`);
  assert.equal(buffer.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.equal(buffer.subarray(-6).toString("latin1").trim(), "%%EOF");
});

test("HTTP: format=invoice-csv liefert die Rechnungspositionen des Kunden", async () => {
  const r = await call("GET", `/api/reports/leistungsnachweis?customerId=${customerId}&from=${FROM}&to=${TO}&format=invoice-csv`);
  assert.equal(r.status, 200);
  // fetch entfernt das BOM beim Dekodieren schon selbst — hier also nicht noch einmal abschneiden.
  const lines = r.text.replace(/^﻿/, "").split("\r\n");
  assert.equal(lines[0], "Vertrag;Ticket;Datum;Beschreibung;Minuten;Stunden;Stundensatz;Betrag");
  assert.ok(r.text.includes("Netzteil getauscht"));
  assert.ok(r.text.includes("Sammelzeile"));
  // 90 abrechenbare Minuten zu 120 EUR = 180,00 EUR
  assert.ok(r.text.includes("180,00"), r.text);
});

test("HTTP: unbekanntes Format fällt auf JSON zurück, unbekannter Kunde ist 404", async () => {
  const json = await call("GET", `/api/reports/leistungsnachweis?customerId=${customerId}&from=${FROM}&to=${TO}&format=xml`);
  assert.equal(json.status, 200);
  assert.equal(json.data.customer.name, "Zahnarztpraxis Dr. Beispiel");
  assert.equal((await call("GET", `/api/reports/leistungsnachweis?customerId=999999&from=${FROM}&to=${TO}`)).status, 404);
});
