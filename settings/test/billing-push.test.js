"use strict";
require("@emha/stack-core/service-auth-testkit").install("settings", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status", "tickets"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
// P2: Rechnungsentwurf nach lexoffice/sevDesk (Tiefe-Audit A3 Paket 2) — mit Attrappe statt echter
// API: Demo-Modus, feste Hosts, Kontaktsuche ohne stilles Anlegen, Sperre gegen doppelte Übertragung.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup("settings-billing-push-");
// Re-Audit R2, Paket R-S1: push/cancel nur mit dem eigenen Geheimnis (kennt allein tickets).
require("@emha/stack-core/service-auth-testkit").install("settings");
const PUSH_AUTH = require("@emha/stack-core/service-auth-testkit").headers("tickets", "settings"); // Dienst-Token (vf-w3b-auth)
const { createApp } = require("../server");
const F = require("@emha/stack-core/billing-formats");

const directory = H.fakeDirectory({ users: { "a.schmidt": { username: "a.schmidt", name: "Anna Schmidt", email: "a.schmidt@example.test", isActive: true, isSuperuser: true } } });
const calls = [];
let contacts = [{ id: "c-1" }];
// Optional: Kontakte je gesuchter Nummer (Suche Debitorennummer vor Kundennummer).
let contactsByNumber = null;
const searchedNumbers = [];
let failInvoice = false;
// Lexoffice-Attrappe: angelegte Entwürfe (für die Suche nach der Laufnummer nach einem unklaren
// Ausgang). timeoutAfterCreate: der Entwurf entsteht, die Antwort geht aber verloren.
const lexDrafts = [];
let timeoutAfterCreate = false;
let lexSeq = 0;
async function fakeFetch(url, opts) {
  calls.push({ url, method: opts.method, auth: opts.headers.Authorization, body: opts.body ? JSON.parse(opts.body) : null });
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data });
  if (url.includes("/v1/profile") || url.includes("/Contact?limit=1")) return json(200, {});
  const num = (url.match(/(?:number|customerNumber)=([^&]+)/) || [])[1];
  if (num) searchedNumbers.push(decodeURIComponent(num));
  const found = contactsByNumber ? contactsByNumber[decodeURIComponent(num || "")] || [] : contacts;
  if (url.includes("/v1/contacts?number=")) return json(200, { content: found });
  if (url.includes("/Contact?customerNumber=")) return json(200, { objects: found });
  if (url.endsWith("/v1/invoices")) {
    if (failInvoice) return json(500, { message: "kaputt" });
    const body = JSON.parse(opts.body);
    const id = lexSeq++ === 0 ? "lex-inv-1" : `lex-inv-${lexSeq}`;
    lexDrafts.push({ id, introduction: body.introduction });
    if (timeoutAfterCreate) throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    return json(200, { id });
  }
  if (url.includes("/v1/voucherlist?")) return json(200, { content: lexDrafts.map((d) => ({ id: d.id })) });
  const inv = url.match(/\/v1\/invoices\/([^/?]+)$/);
  if (inv) return json(200, lexDrafts.find((d) => d.id === decodeURIComponent(inv[1])) || {});
  if (url.endsWith("/Invoice/Factory/saveInvoice")) return json(200, { objects: { invoice: { id: 4711 } } });
  if (opts.method === "DELETE") return json(200, {});
  return json(404, {});
}
let server;
let base;
const call = H.caller(() => base);

before(async () => {
  server = await H.listen(createApp({ directory, deps: { lookup: H.fakeLookup, nodemailer: H.fakeNodemailer() }, billingFetch: fakeFetch }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

// Den Beleg baut tickets mit der Konfiguration der gewählten Vorlage (lib/billing-templates.js).
function doc(runNo, config = {}) {
  const snap = F.sampleSnapshot();
  snap.runNo = runNo;
  return F.document(snap, F.normalizeConfig("lexoffice", config).value);
}
const push = (body) => call("POST", "/api/internal/billing/push", { body, headers: PUSH_AUTH });

test("Demo-Modus ohne Schlüssel: simuliert, kein Netzaufruf, doppelt gesperrt", async () => {
  const t = (await call("POST", "/api/billing", { body: { name: "lexoffice Demo", kind: "lexoffice", config: {} } })).data.template;
  const r = await push({ runNo: "AB-2026-01-0001", templateId: t.id, document: doc("AB-2026-01-0001") });
  assert.equal(r.status, 200);
  assert.equal(r.data.demo, true);
  assert.equal(r.data.externalId, "demo-AB-2026-01-0001");
  assert.equal(calls.length, 0);
  const again = await push({ runNo: "AB-2026-01-0001", templateId: t.id, document: doc("AB-2026-01-0001") });
  assert.equal(again.status, 409);
  const test = await call("POST", `/api/billing/${t.id}/test`, { body: {} });
  assert.equal(test.data.demo, true);
  const cancel = await call("POST", "/api/internal/billing/cancel", { body: { runNo: "AB-2026-01-0001" }, headers: PUSH_AUTH });
  assert.equal(cancel.data.deleted, true);
});

test("lexoffice mit Schlüssel: fester Host, Kontakt über Kundennummer, Entwurf ohne finalize", async () => {
  const t = (await call("POST", "/api/billing", { body: { name: "lexoffice", kind: "lexoffice", config: { paymentTermDays: 10 }, secret: "lex-secret-123456" } })).data.template;
  calls.length = 0;
  const r = await push({ runNo: "AB-2026-01-0002", templateId: t.id, document: doc("AB-2026-01-0002", t.config) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.externalId, "lex-inv-1");
  const inv = calls.find((c) => c.url.endsWith("/v1/invoices"));
  assert.ok(inv.url.startsWith("https://api.lexoffice.io/"));
  assert.ok(!inv.url.includes("finalize"));
  assert.equal(inv.auth, "Bearer lex-secret-123456");
  assert.equal(inv.body.address.contactId, "c-1");
  assert.equal(inv.body.lineItems.length, 4);
  assert.equal(inv.body.paymentConditions.paymentTermDuration, 10);
  assert.equal(inv.body.lineItems[0].unitPrice.netAmount, 850);
});

test("Kein eindeutiger Kontakt: Abbruch mit Hinweis, nichts angelegt; Fehler darf wiederholt werden", async () => {
  const t = (await call("GET", "/api/billing")).data.templates.find((x) => x.name === "lexoffice");
  contacts = [];
  calls.length = 0;
  const r = await push({ runNo: "AB-2026-01-0003", templateId: t.id, document: doc("AB-2026-01-0003") });
  assert.equal(r.status, 422);
  assert.match(r.data.error, /Kontakt im Buchhaltungssystem anlegen oder zuordnen/);
  assert.ok(!calls.some((c) => c.method === "POST"));
  contacts = [{ id: "c-1" }];
  failInvoice = true;
  // 5xx beim Anlegen: Ausgang unklar; die Wiederholung sucht zuerst und legt dann an.
  const unclear = await push({ runNo: "AB-2026-01-0003", templateId: t.id, document: doc("AB-2026-01-0003") });
  assert.equal(unclear.status, 504);
  assert.equal(unclear.data.error.includes("unklar"), true);
  failInvoice = false;
  assert.equal((await push({ runNo: "AB-2026-01-0003", templateId: t.id, document: doc("AB-2026-01-0003") })).status, 200);
});

test("sevDesk: Entwurf (Status 100), Storno löscht den Entwurf", async () => {
  const t = (await call("POST", "/api/billing", { body: { name: "sevDesk", kind: "sevdesk", config: {}, secret: "sev-token-12345678" } })).data.template;
  const r = await push({ runNo: "AB-2026-02-0001", templateId: t.id, document: doc("AB-2026-02-0001") });
  assert.equal(r.status, 200);
  assert.equal(r.data.externalId, "4711");
  const save = calls.find((c) => c.url.endsWith("/Invoice/Factory/saveInvoice"));
  assert.ok(save.url.startsWith("https://my.sevdesk.de/api/v1/"));
  assert.equal(save.body.invoice.status, 100);
  assert.equal(save.auth, "sev-token-12345678");
  const cancel = await call("POST", "/api/internal/billing/cancel", { body: { runNo: "AB-2026-02-0001" }, headers: PUSH_AUTH });
  assert.equal(cancel.data.deleted, true);
  assert.ok(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/Invoice/4711")));
});

test("Ungültiger Beleg wird vor jedem Netzaufruf abgelehnt; Datei-Vorlagen übertragen nicht", async () => {
  const t = (await call("GET", "/api/billing")).data.templates.find((x) => x.kind === "sevdesk");
  assert.equal((await push({ runNo: "XYZ", templateId: t.id, document: doc("XYZ") })).status, 400);
  const csv = (await call("POST", "/api/billing", { body: { name: "CSV", kind: "csv", config: {} } })).data.template;
  assert.equal((await push({ runNo: "AB-2026-03-0001", templateId: csv.id, document: doc("AB-2026-03-0001") })).status, 400);
});

test("Zeitüberschreitung nach dem Anlegen: Wiederholung findet den Entwurf über die Laufnummer, kein zweiter", async () => {
  const t = (await call("GET", "/api/billing")).data.templates.find((x) => x.name === "lexoffice");
  timeoutAfterCreate = true;
  const first = await push({ runNo: "AB-2026-05-0001", templateId: t.id, document: doc("AB-2026-05-0001") });
  timeoutAfterCreate = false;
  assert.equal(first.status, 504);
  const drafts = lexDrafts.filter((d) => d.introduction.includes("AB-2026-05-0001")).length;
  assert.equal(drafts, 1);
  calls.length = 0;
  const again = await push({ runNo: "AB-2026-05-0001", templateId: t.id, document: doc("AB-2026-05-0001") });
  assert.equal(again.status, 200);
  assert.equal(again.data.recovered, true);
  assert.equal(lexDrafts.filter((d) => d.introduction.includes("AB-2026-05-0001")).length, 1, "kein zweiter Entwurf");
  assert.ok(!calls.some((c) => c.method === "POST"));
  assert.equal((await push({ runNo: "AB-2026-05-0001", templateId: t.id, document: doc("AB-2026-05-0001") })).status, 409);
});

test("Positionen centgenau: echter Satz, wenn Menge × Satz aufgeht, sonst Menge 1 zum Positionsbetrag", () => {
  const { positionOf } = require("../lib/billing-push");
  assert.deepEqual(positionOf({ text: "Update", qtyMilli: 1500, unit: "Std", unitPriceCents: 10000, amountCents: 15000 }), { name: "Update", quantity: 1.5, unit: "Std", price: 100 });
  // 50 min × 95,50 €/h = 79,58 € (je Position gerundet); 0,833 × 95,50 = 79,55 € wäre falsch.
  const p = positionOf({ text: "Kurz", qtyMilli: 833, unit: "Std", unitPriceCents: 9550, amountCents: 7958 });
  assert.equal(p.quantity, 1);
  assert.equal(p.price, 79.58);
  assert.match(p.name, /0,833 Std à 95,50 €/);
  // Summe über das Beispiel: jede Position ergibt genau ihren Snapshotbetrag.
  const d = doc("AB-2026-06-0001");
  const sum = d.lines.reduce((s, l) => { const x = positionOf(l); return s + Math.round(x.quantity * x.price * 100); }, 0);
  assert.equal(sum, d.totals.netCents);
});

// --- Re-Audit R2 (Pakete R-S1, R-T2) ------------------------------------------------------------

test("R-S1: push/cancel nur per Token von tickets — andere Dienste, alte Geheimnisse und Tricks mit dem Pfad gehen nicht", async () => {
  const t = (await call("GET", "/api/billing")).data.templates.find((x) => x.name === "lexoffice Demo");
  const body = { runNo: "AB-2026-07-0001", templateId: t.id, document: doc("AB-2026-07-0001") };
  const OTHER = require("@emha/stack-core/service-auth-testkit").headers("doku", "settings");
  assert.equal((await call("POST", "/api/internal/billing/push", { body, headers: OTHER })).status, 403);
  assert.equal((await call("POST", "/api/internal/billing/push/", { body, headers: OTHER })).status, 403, "Schrägstrich am Ende");
  assert.equal((await call("POST", "/API/Internal/Billing/Push", { body, headers: OTHER })).status, 404, "Großschreibung endet am Pfad-Wächter");
  assert.equal((await call("POST", "/api/internal/billing/cancel", { body: { runNo: "AB-2026-01-0001" }, headers: OTHER })).status, 403);
  assert.equal((await call("POST", "/api/internal/billing/push", { body, headers: { "X-Internal-Auth": "billing-push-test" } })).status, 403, "altes BILLING_PUSH_SECRET allein");
  assert.equal((await call("POST", "/api/internal/billing/push", { body, headers: { "X-Internal-Auth": "internal-test" } })).status, 403, "altes SETTINGS_INTERNAL_SECRET allein");
  assert.equal((await call("GET", "/api/internal/billing/templates", { headers: PUSH_AUTH })).status, 200);
  assert.equal((await call("GET", "/api/internal/billing/templates", { headers: OTHER })).status, 403);
  assert.equal((await push(body)).status, 200);
});

test("R-S1: ohne Dienst-Token ist der Buchhaltungsweg zu (alte Geheimnisse öffnen nichts)", async () => {
  const other = await H.listen(createApp({ directory, deps: { lookup: H.fakeLookup, nodemailer: H.fakeNodemailer() }, billingFetch: fakeFetch, billingPushSecret: "" }));
  try {
    const url = `http://127.0.0.1:${other.address().port}/api/internal/billing/push`;
    for (const auth of ["", "internal-test", "billing-push-test"]) {
      const r = await fetch(url, { method: "POST", headers: { "X-Internal-Auth": auth, "content-type": "application/json" }, body: "{}" });
      assert.equal(r.status, 403, `mit „${auth}“`);
    }
  } finally {
    other.close();
  }
});

test("R-S1: Plausibilität — Summe muss zu den Positionen passen", async () => {
  const t = (await call("GET", "/api/billing")).data.templates.find((x) => x.name === "lexoffice Demo");
  const d = doc("AB-2026-07-0002");
  d.totals = { ...d.totals, netCents: d.totals.netCents + 1 };
  const r = await push({ runNo: "AB-2026-07-0002", templateId: t.id, document: d });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Summe/);
});

test("R-T2: Kontaktsuche zuerst über die Debitorennummer, dann über die Kundennummer", async () => {
  const t = (await call("GET", "/api/billing")).data.templates.find((x) => x.name === "lexoffice");
  const d = doc("AB-2026-07-0003");
  d.customer = { ...d.customer, number: "10001", billing: { debtorNumber: "D-77" } };
  contactsByNumber = { "D-77": [{ id: "c-debitor" }], 10001: [{ id: "c-kunde" }] };
  searchedNumbers.length = 0;
  calls.length = 0;
  const r = await push({ runNo: "AB-2026-07-0003", templateId: t.id, document: d });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(searchedNumbers, ["D-77"]);
  assert.equal(calls.find((c) => c.url.endsWith("/v1/invoices")).body.address.contactId, "c-debitor");
  // Debitorennummer drüben unbekannt: weiter mit der Kundennummer.
  contactsByNumber = { 10001: [{ id: "c-kunde" }] };
  searchedNumbers.length = 0;
  const d2 = doc("AB-2026-07-0004");
  d2.customer = { ...d2.customer, number: "10001", billing: { debtorNumber: "D-78" } };
  assert.equal((await push({ runNo: "AB-2026-07-0004", templateId: t.id, document: d2 })).status, 200);
  assert.deepEqual(searchedNumbers, ["D-78", "10001"]);
  // Mehrere Treffer: Abbruch statt raten.
  contactsByNumber = { "D-79": [{ id: "a" }, { id: "b" }] };
  const d3 = doc("AB-2026-07-0005");
  d3.customer = { ...d3.customer, billing: { debtorNumber: "D-79" } };
  const r3 = await push({ runNo: "AB-2026-07-0005", templateId: t.id, document: d3 });
  assert.equal(r3.status, 422);
  assert.match(r3.data.error, /Mehrere Kontakte/);
  contactsByNumber = null;
});

test("R-T2: Storno bei unklarer Übertragung gibt einen Hinweis und sperrt eine spätere Übertragung", async () => {
  const t = (await call("GET", "/api/billing")).data.templates.find((x) => x.name === "lexoffice");
  failInvoice = true;
  const unclear = await push({ runNo: "AB-2026-07-0006", templateId: t.id, document: doc("AB-2026-07-0006") });
  failInvoice = false;
  assert.equal(unclear.status, 504);
  const c = await call("POST", "/api/internal/billing/cancel", { body: { runNo: "AB-2026-07-0006" }, headers: PUSH_AUTH });
  assert.equal(c.status, 200);
  assert.equal(c.data.deleted, false);
  assert.equal(c.data.manual, true);
  assert.match(c.data.hint, /nach AB-2026-07-0006 suchen/);
  const again = await push({ runNo: "AB-2026-07-0006", templateId: t.id, document: doc("AB-2026-07-0006") });
  assert.equal(again.status, 409);
  assert.match(again.data.error, /storniert/);
});

test("R-C1: Steuerfall geht als Steuerart an lexoffice/sevDesk", async () => {
  const lex = (await call("GET", "/api/billing")).data.templates.find((x) => x.name === "lexoffice");
  const sev = (await call("GET", "/api/billing")).data.templates.find((x) => x.name === "sevDesk");
  contactsByNumber = null;
  const d = doc("AB-2026-08-0001");
  d.vat = { treatment: "eu_reverse_charge", note: "Reverse Charge", vatId: "ATU12345678" };
  calls.length = 0;
  assert.equal((await push({ runNo: "AB-2026-08-0001", templateId: lex.id, document: d })).status, 200);
  assert.equal(calls.find((c) => c.url.endsWith("/v1/invoices")).body.taxConditions.taxType, "externalService13b");
  const d2 = doc("AB-2026-08-0002");
  d2.vat = { treatment: "drittland" };
  calls.length = 0;
  assert.equal((await push({ runNo: "AB-2026-08-0002", templateId: sev.id, document: d2 })).status, 200);
  assert.equal(calls.find((c) => c.url.endsWith("/Invoice/Factory/saveInvoice")).body.invoice.taxType, "noteu");
  calls.length = 0;
  assert.equal((await push({ runNo: "AB-2026-08-0003", templateId: lex.id, document: doc("AB-2026-08-0003") })).status, 200);
  assert.equal(calls.find((c) => c.url.endsWith("/v1/invoices")).body.taxConditions.taxType, "net", "Inland wie bisher");
});
