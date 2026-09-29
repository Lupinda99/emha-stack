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

test("Rechnungsexport: Positionen je Zeitart mit abgerechneter Dauer, Stundensatz und Betrag, Sammelzeile je Zeitart", () => {
  const report = {
    from: FROM, to: TO, generatedAt: Date.now(),
    customer: { id: 1, name: "Zahnarztpraxis Dr. Beispiel" },
    totals: { minutes: 170, billableMinutes: 140, nonBillableMinutes: 30, billedMinutes: 180, entries: 3 },
    contracts: [{ id: 7, name: "Einzelabrechnung", hourlyRate: 120 }],
    tickets: [{
      number: 1001, title: "Röntgenrechner", minutes: 170, billableMinutes: 140,
      entries: [
        { workedOn: "2026-03-02", authorName: "Anna Schmidt", minutes: 90, billable: true, billedMinutes: 90, activityType: "AZ0", activityLabel: "AZ0 – Normale Arbeit", description: "Netzteil", contractId: 7, location: "vor_ort", subjectName: "Röntgen-PC" },
        { workedOn: "2026-03-03", authorName: "Anna Schmidt", minutes: 30, billable: false, billedMinutes: 0, activityType: "AZOB", activityLabel: "AZ ohne Berechnung", description: "Kulanz", contractId: 7 },
        // Notdienst: 50 Minuten → Takt 15 → 60 → Faktor 1,5 → 90 Minuten abgerechnet.
        { workedOn: "2026-03-04", authorName: "Anna Schmidt", minutes: 50, billable: true, billedMinutes: 90, activityType: "AZN", activityLabel: "AZ Notdienst", description: "Nachts neu gestartet", contractId: 7 },
      ],
    }],
  };
  const groups = nachweisPdf.invoicePositions(report);
  assert.deepEqual(groups.map((g) => g.code), ["AZ0", "AZOB", "AZN"]);
  // 90 abgerechnete Minuten = 1,5 Stunden * 120 EUR = 180 EUR; „ohne Berechnung" zählt 0.
  assert.equal(groups[0].positions[0].amount, 180);
  assert.equal(groups[1].positions[0].amount, 0);
  assert.equal(groups[1].billedMinutes, 0);
  assert.equal(groups[2].positions[0].billedMinutes, 90);
  assert.equal(groups[2].amount, 180);

  const csv = nachweisPdf.invoiceCsv(report);
  const lines = csv.slice(1).split("\r\n");
  assert.equal(lines[0], nachweisPdf.INVOICE_HEADER.join(";"));
  // Vorletzte Spalte „Kilometer" (leer ohne Reisezeit), letzte „Typ".
  assert.equal(lines[1], "AZ0;Einzelabrechnung;T-1001;02.03.2026;Netzteil;Röntgen-PC;Vor-Ort-Service;90;90;1,50;120,00;180,00;;taetigkeit");
  assert.ok(lines[2].startsWith("AZ0;Sammelzeile;"));
  assert.ok(lines[3].includes("Kulanz (ohne Berechnung)"));
  assert.ok(lines[3].endsWith(";30;0;0,00;;0,00;;taetigkeit"), lines[3]);
  assert.ok(lines[5].startsWith("AZN;Einzelabrechnung;T-1001;04.03.2026;Nachts neu gestartet;;;50;90;1,50;120,00;180,00"), lines[5]);
  // Gesamt: erfasst 170, abgerechnet 180 Minuten = 3 Stunden = 360 EUR. Typ bleibt leer (die Zeile
  // fasst ggf. Tätigkeiten UND Materialien zusammen, hier keine Materialien).
  assert.equal(lines[7], "Gesamt;;;;;;;170;180;3,00;;360,00;;");
});

test("Rechnungsexport: Zeiten ohne Vertrag stehen ohne Stundensatz und Betrag", () => {
  const report = {
    from: FROM, to: TO, generatedAt: Date.now(), customer: { id: 1, name: "X" },
    totals: { minutes: 60, billableMinutes: 60, nonBillableMinutes: 0, entries: 1 },
    contracts: [],
    tickets: [{ number: 1002, title: "Ohne Vertrag", minutes: 60, billableMinutes: 60, entries: [{ workedOn: "2026-04-01", minutes: 60, billable: true, description: null, contractId: null }] }],
  };
  const groups = nachweisPdf.invoicePositions(report);
  assert.equal(groups[0].code, "AZ0");
  assert.equal(groups[0].positions[0].contractName, "ohne Vertrag");
  assert.equal(groups[0].hourlyRate, null);
  assert.equal(groups[0].positions[0].description, "Ohne Vertrag"); // Fallback: der Tickettitel
  assert.equal(groups[0].positions[0].amount, null); // offen, nicht 0 — der Satz fehlt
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
  assert.equal(lines[0], nachweisPdf.INVOICE_HEADER.join(";"));
  assert.ok(r.text.includes("Netzteil getauscht"));
  assert.ok(r.text.includes("Sammelzeile"));
  assert.ok(r.text.includes("Nacharbeit (Kulanz) (ohne Berechnung)"), r.text);
  // 90 Minuten AZ0 zu 120 EUR = 180,00 EUR; die Kulanz-Zeit (AZOB) zählt nicht mit.
  assert.ok(lines.some((l) => l.startsWith("Gesamt;") && l.endsWith(";120;90;1,50;;180,00;;")), r.text);
});

test("HTTP: ticketId schränkt den Nachweis auf ein Ticket ein, fremdes Ticket ist 400", async () => {
  const other = (await call("POST", "/api/tickets", { body: { customerId, title: "Zweites Ticket" } })).data.id;
  await call("POST", `/api/tickets/${other}/time`, { body: { minutes: 15, description: "Telefonat", workedOn: "2026-03-05" } });
  const all = await call("GET", `/api/reports/leistungsnachweis?customerId=${customerId}&from=${FROM}&to=${TO}`);
  assert.equal(all.data.tickets.length, 2);
  const one = await call("GET", `/api/reports/leistungsnachweis?customerId=${customerId}&from=${FROM}&to=${TO}&ticketId=${ticketId}`);
  assert.equal(one.status, 200);
  assert.deepEqual(one.data.tickets.map((t) => t.ticketId), [ticketId]);
  assert.equal(one.data.totals.minutes, 120);
  const pdf = await call("GET", `/api/reports/leistungsnachweis?customerId=${customerId}&from=${FROM}&to=${TO}&ticketId=${ticketId}&format=pdf`, { raw: true });
  assert.match(pdf.headers.get("content-disposition"), /T-1001/);
  const otherCustomer = (await call("POST", "/api/customers", { body: { name: "Fremdkunde" } })).data.id;
  const foreign = (await call("POST", "/api/tickets", { body: { customerId: otherCustomer, title: "Fremd" } })).data.id;
  assert.equal((await call("GET", `/api/reports/leistungsnachweis?customerId=${customerId}&from=${FROM}&to=${TO}&ticketId=${foreign}`)).status, 400);
});

test("HTTP: unbekanntes Format fällt auf JSON zurück, unbekannter Kunde ist 404", async () => {
  const json = await call("GET", `/api/reports/leistungsnachweis?customerId=${customerId}&from=${FROM}&to=${TO}&format=xml`);
  assert.equal(json.status, 200);
  assert.equal(json.data.customer.name, "Zahnarztpraxis Dr. Beispiel");
  assert.equal((await call("GET", `/api/reports/leistungsnachweis?customerId=999999&from=${FROM}&to=${TO}`)).status, 404);
});
