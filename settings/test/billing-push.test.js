"use strict";
// P2: Rechnungsentwurf nach lexoffice/sevDesk (Tiefe-Audit A3 Paket 2) — mit Attrappe statt echter
// API: Demo-Modus, feste Hosts, Kontaktsuche ohne stilles Anlegen, Sperre gegen doppelte Übertragung.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup("settings-billing-push-");
const { createApp } = require("../server");
const F = require("../client/billing-formats");

const directory = H.fakeDirectory({ users: { "a.schmidt": { username: "a.schmidt", name: "Anna Schmidt", email: "a.schmidt@example.test", isActive: true, isSuperuser: true } } });
const calls = [];
let contacts = [{ id: "c-1" }];
let failInvoice = false;
async function fakeFetch(url, opts) {
  calls.push({ url, method: opts.method, auth: opts.headers.Authorization, body: opts.body ? JSON.parse(opts.body) : null });
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data });
  if (url.includes("/v1/profile") || url.includes("/Contact?limit=1")) return json(200, {});
  if (url.includes("/v1/contacts?number=")) return json(200, { content: contacts });
  if (url.includes("/Contact?customerNumber=")) return json(200, { objects: contacts });
  if (url.endsWith("/v1/invoices")) return failInvoice ? json(500, { message: "kaputt" }) : json(200, { id: "lex-inv-1" });
  if (url.endsWith("/Invoice/Factory/saveInvoice")) return json(200, { objects: { invoice: { id: 4711 } } });
  if (opts.method === "DELETE") return json(200, {});
  return json(404, {});
}
let server;
let base;
const call = H.caller(() => base);

before(async () => {
  server = await H.listen(createApp({ directory, deps: { nodemailer: H.fakeNodemailer() }, billingFetch: fakeFetch }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

// Den Beleg baut tickets mit der Konfiguration der gewählten Vorlage (lib/billing-templates.js).
function doc(runNo, config = {}) {
  const snap = F.sampleSnapshot();
  snap.runNo = runNo;
  return F.document(snap, F.normalizeConfig("lexoffice", config).value);
}
const push = (body) => call("POST", "/api/internal/billing/push", { body, headers: H.INTERNAL });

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
  const cancel = await call("POST", "/api/internal/billing/cancel", { body: { runNo: "AB-2026-01-0001" }, headers: H.INTERNAL });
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
  assert.equal((await push({ runNo: "AB-2026-01-0003", templateId: t.id, document: doc("AB-2026-01-0003") })).status, 502);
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
  const cancel = await call("POST", "/api/internal/billing/cancel", { body: { runNo: "AB-2026-02-0001" }, headers: H.INTERNAL });
  assert.equal(cancel.data.deleted, true);
  assert.ok(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/Invoice/4711")));
});

test("Ungültiger Beleg wird vor jedem Netzaufruf abgelehnt; Datei-Vorlagen übertragen nicht", async () => {
  const t = (await call("GET", "/api/billing")).data.templates.find((x) => x.kind === "sevdesk");
  assert.equal((await push({ runNo: "XYZ", templateId: t.id, document: doc("XYZ") })).status, 400);
  const csv = (await call("POST", "/api/billing", { body: { name: "CSV", kind: "csv", config: {} } })).data.template;
  assert.equal((await push({ runNo: "AB-2026-03-0001", templateId: csv.id, document: doc("AB-2026-03-0001") })).status, 400);
});
