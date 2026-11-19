// Abrechnungsläufe (Tiefe-Audit A3, Paket 1): Entwurf → Festschreiben (Prüfsumme, Sperre) →
// Export → Storno mit Grund; Nachzügler; GoBD-Snapshot überlebt das endgültige Löschen.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-billing-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
require("@emha/stack-core/service-auth-testkit").off("tickets", "settings");

const { getDb } = require("../lib/db");
const B = require("../lib/billing");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
const USER = { ...AUTH, "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Ben Keller", "X-Authentik-Groups": "tool-tickets" };
let app;
let server;
let base;
let customerId;
let contractId;
let ticketId;
let timeA;
let matOpen;

async function call(method, url, { body, headers = AUTH, raw = false } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (raw) return res;
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
const db = () => getDb();

before(async () => {
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  await call("GET", "/api/me", { headers: USER });
  customerId = (await call("POST", "/api/customers", { body: { name: "Abrechnung GmbH" } })).data.id;
  contractId = (await call("POST", "/api/contracts", { body: { customerId, name: "Nach Aufwand", kind: "einzelabrechnung", period: "monat", periodStart: "2026-01-01", hourlyRateCents: 10000, periodFeeCents: 5000 } })).data.id;
  ticketId = (await call("POST", "/api/tickets", { body: { customerId, contractId, title: "Server" } })).data.id;
  timeA = (await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 90, description: "Update", activityType: "AZ0", workedOn: "2026-03-10" } })).data.id;
  await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 30, description: "Kulanz", workedOn: "2026-03-11", activityType: "AZOB" } });
  // Vor dem ersten Lauf: bleibt draußen (keine Vergangenheit im ersten Lauf).
  await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 45, description: "Alt", activityType: "AZ0", workedOn: "2026-01-05" } });
  await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "SSD", quantity: 2, unitPriceCents: 8990, usedOn: "2026-03-10" } });
  matOpen = (await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "Kleinteile", quantity: 1, usedOn: "2026-03-12" } })).data.id;
  await call("PATCH", `/api/tickets/${ticketId}`, { body: { status: "geloest" } });
});
after(() => server.close());

let runId;

test("Rechte: ohne „Abrechnungsläufe“ kein Zugriff", async () => {
  assert.equal((await call("GET", "/api/billing/overview?month=2026-03", { headers: USER })).status, 403);
});

test("Entwurf: Positionen, Pauschale, blockierender Hinweis bei offenem Preis, nichts markiert", async () => {
  const r = await call("POST", "/api/billing/runs", { body: { customerId, from: "2026-03-01", to: "2026-03-31" } });
  assert.equal(r.status, 201);
  const run = r.data.run;
  runId = run.id;
  assert.equal(run.status, "entwurf");
  assert.equal(run.runNo, null);
  const kinds = run.items.map((i) => i.kind);
  assert.deepEqual(kinds, ["pauschale", "zeit", "material", "material"]);
  const zeit = run.items.find((i) => i.kind === "zeit");
  assert.equal(zeit.amountCents, 15000); // 90 min × 100 €/h
  assert.equal(zeit.qtyMilli, 1500);
  assert.ok(!run.items.some((i) => i.text.includes("Alt")), "Zeit vor dem ersten Lauf bleibt draußen");
  assert.ok(!run.items.some((i) => i.text.includes("Kulanz")), "ohne Berechnung bleibt draußen");
  assert.ok(run.warnings.some((w) => w.blocking && w.code === "preis_offen"));
  assert.equal(db().prepare("SELECT billing_run_id FROM time_entries WHERE id = ?").get(timeA).billing_run_id, null);
  const fin = await call("POST", `/api/billing/runs/${runId}/finalize`, { body: { sha256: run.sha256 } });
  assert.equal(fin.status, 409);
  assert.ok(fin.data.warnings.length);
});

test("Geänderte Daten zwischen Entwurf und Festschreiben: 409, nach Neu rechnen geht es", async () => {
  await call("PATCH", `/api/materials/${matOpen}`, { body: { unitPriceCents: 1250 } });
  const stale = (await call("GET", `/api/billing/runs/${runId}`)).data;
  const fin = await call("POST", `/api/billing/runs/${runId}/finalize`, { body: { sha256: stale.sha256 } });
  assert.equal(fin.status, 409);
  assert.equal(fin.data.code, "geaendert");
  const fresh = (await call("POST", `/api/billing/runs/${runId}/refresh`, { body: {} })).data;
  assert.ok(!fresh.warnings.some((w) => w.blocking));
  // 50 € Pauschale + 150 € Zeit + 179,80 € SSD + 12,50 € = 392,30 €
  assert.equal(fresh.netCents, 39230);
  const ok = await call("POST", `/api/billing/runs/${runId}/finalize`, { body: { sha256: fresh.sha256 } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.status, "festgeschrieben");
  assert.equal(ok.data.runNo, "AB-2026-03-0001");
  assert.equal(ok.data.intact, true);
  assert.equal(ok.data.taxes[0].rateBp, 1900);
  assert.equal(ok.data.taxCents, Math.round(39230 * 0.19));
});

test("Sperre: abgerechnete Zeit und Material lassen sich nicht ändern oder löschen, Verlauf nennt den Lauf", async () => {
  const r = await call("PATCH", `/api/time-entries/${timeA}`, { body: { minutes: 10 } });
  assert.equal(r.status, 409);
  assert.equal(r.data.runNo, "AB-2026-03-0001");
  assert.equal((await call("DELETE", `/api/time-entries/${timeA}`)).status, 409);
  assert.equal((await call("DELETE", `/api/materials/${matOpen}`)).status, 409);
  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.ok(t.events.some((e) => e.kind === "abgerechnet" && e.payload.lauf === "AB-2026-03-0001"));
  assert.ok(t.timeEntries.find((e) => e.id === timeA).billingRunId);
  // Kundenwechsel mit Mitnahme nimmt Abgerechnetes nicht mit.
  const other = (await call("POST", "/api/customers", { body: { name: "Anderer" } })).data.id;
  const moved = await call("PUT", `/api/tickets/${ticketId}`, { body: { customerId: other, title: "Server", moveEntries: true } });
  assert.equal(moved.data.moved.times, 2, "nur die offenen (Kulanz, Altzeit), nicht die abgerechnete");
  assert.equal(moved.data.moved.materials, 0);
  assert.equal(db().prepare("SELECT customer_id FROM time_entries WHERE id = ?").get(timeA).customer_id, customerId);
  await call("PUT", `/api/tickets/${ticketId}`, { body: { customerId, contractId, title: "Server", moveEntries: true } });
});

test("„Gelöst, nicht abgerechnet“ zählt abgerechnete Zeit nicht mehr", async () => {
  const list = (await call("GET", "/api/tickets?unbilled=1")).data.tickets.map((t) => t.id);
  // Die Altzeit (Januar) ist noch offen — das Ticket bleibt deshalb in der Liste.
  assert.ok(list.includes(ticketId));
  db().prepare("UPDATE time_entries SET billing_run_id = -1 WHERE ticket_id = ? AND billing_run_id IS NULL AND billable = 1").run(ticketId);
  const after1 = (await call("GET", "/api/tickets?unbilled=1")).data.tickets.map((t) => t.id);
  assert.ok(!after1.includes(ticketId));
  db().prepare("UPDATE time_entries SET billing_run_id = NULL WHERE billing_run_id = -1").run();
});

test("Zweiter Lauf im selben Monat: nichts doppelt, Pauschale nur einmal", async () => {
  const draft = B.computeDraft(db(), { customerId, from: "2026-03-01", to: "2026-03-31" });
  assert.deepEqual(draft.items, []);
});

test("Nachzügler: später erfasste Zeit mit Datum im abgerechneten Monat kommt in den nächsten Lauf", async () => {
  const late = await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 15, description: "Nachtrag", activityType: "AZ0", workedOn: "2026-03-20" } });
  assert.equal(late.status, 201, JSON.stringify(late.data));
  const draft = B.computeDraft(db(), { customerId, from: "2026-04-01", to: "2026-04-30" });
  assert.ok(draft.items.some((i) => i.kind === "zeit" && i.text.includes("Nachtrag")));
  assert.ok(!draft.items.some((i) => i.text.includes("Alt")), "Zeit vor dem ersten Lauf bleibt weiter draußen");
  assert.ok(draft.warnings.some((w) => w.code === "nachzuegler"));
  assert.ok(draft.items.some((i) => i.kind === "pauschale"), "Aprilpauschale");
});

test("PDF-Export aus dem Snapshot, Entwurf wird nicht exportiert", async () => {
  const res = await call("GET", `/api/billing/runs/${runId}/export?format=pdf`, { raw: true });
  assert.equal(res.status, 200);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(buf.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.match(res.headers.get("content-disposition"), /AB-2026-03-0001\.pdf/);
  const draft = (await call("POST", "/api/billing/runs", { body: { customerId, from: "2026-04-01", to: "2026-04-30" } })).data.run;
  assert.equal((await call("GET", `/api/billing/runs/${draft.id}/export?format=pdf`)).status, 409);
  assert.equal((await call("DELETE", `/api/billing/runs/${draft.id}`)).status, 200);
});

test("Manipulierter Snapshot fällt über die Prüfsumme auf", () => {
  const run = db().prepare("SELECT * FROM billing_runs WHERE id = ?").get(runId);
  assert.equal(B.intact(run), true);
  assert.equal(B.intact({ ...run, snapshot_json: run.snapshot_json.replace("15000", "15001") }), false);
});

test("Storno: nur mit Grund, Quellen frei, Lauf bleibt sichtbar; festgeschriebene werden nie gelöscht", async () => {
  assert.equal((await call("DELETE", `/api/billing/runs/${runId}`)).status, 409);
  assert.equal((await call("POST", `/api/billing/runs/${runId}/cancel`, { body: { reason: "x" } })).status, 400);
  const r = await call("POST", `/api/billing/runs/${runId}/cancel`, { body: { reason: "Falscher Stundensatz" } });
  assert.equal(r.status, 200);
  assert.equal(r.data.status, "storniert");
  assert.equal(r.data.cancelReason, "Falscher Stundensatz");
  assert.equal(db().prepare("SELECT billing_run_id FROM time_entries WHERE id = ?").get(timeA).billing_run_id, null);
  assert.equal((await call("PATCH", `/api/time-entries/${timeA}`, { body: { minutes: 95 } })).status, 200);
  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.ok(t.events.some((e) => e.kind === "abrechnung_storniert" && e.payload.grund === "Falscher Stundensatz"));
  assert.equal((await call("POST", `/api/billing/runs/${runId}/cancel`, { body: { reason: "noch einmal" } })).status, 409);
  // Nach dem Storno ist die Märzpauschale wieder offen.
  const draft = B.computeDraft(db(), { customerId, from: "2026-03-01", to: "2026-03-31" });
  assert.ok(draft.items.some((i) => i.kind === "pauschale"));
});

test("Laufnummern fortlaufend je Monat", () => {
  assert.equal(B.nextRunNo(db(), "2026-03-31"), "AB-2026-03-0002");
  assert.equal(B.nextRunNo(db(), "2026-05-31"), "AB-2026-05-0001");
});

test("Endgültiges Löschen des Kunden: festgeschriebener Lauf bleibt als Snapshot, Entwurf geht", async () => {
  const c = (await call("POST", "/api/customers", { body: { name: "Weg AG" } })).data.id;
  const k = (await call("POST", "/api/contracts", { body: { customerId: c, name: "EA", kind: "einzelabrechnung", period: "monat", periodStart: "2026-01-01", hourlyRateCents: 6000 } })).data.id;
  const t = (await call("POST", "/api/tickets", { body: { customerId: c, contractId: k, title: "Letzter Auftrag" } })).data.id;
  await call("POST", `/api/tickets/${t}/time`, { body: { minutes: 60, description: "Abbau", activityType: "AZ0", workedOn: "2026-02-03" } });
  const d = (await call("POST", "/api/billing/runs", { body: { customerId: c, from: "2026-02-01", to: "2026-02-28" } })).data.run;
  const fin = await call("POST", `/api/billing/runs/${d.id}/finalize`, { body: { sha256: d.sha256 } });
  assert.equal(fin.status, 200, JSON.stringify(fin.data));
  await call("POST", `/api/tickets/${t}/time`, { body: { minutes: 30, description: "Nachlauf", activityType: "AZ0", workedOn: "2026-03-03" } });
  const draft = (await call("POST", "/api/billing/runs", { body: { customerId: c, from: "2026-03-01", to: "2026-03-31" } })).data.run;
  app.customerAdapter.purge(c);
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM time_entries WHERE customer_id = ?").get(c).n, 0);
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM billing_runs WHERE id = ?").get(draft.id).n, 0, "Entwurf ist weg");
  const kept = (await call("GET", `/api/billing/runs/${d.id}`)).data;
  assert.equal(kept.status, "festgeschrieben");
  assert.equal(kept.customer.name, "Weg AG");
  assert.equal(kept.customerState, "geloescht");
  assert.equal(kept.intact, true);
  assert.equal(kept.items[0].amountCents, 6000);
  const pdf = await call("GET", `/api/billing/runs/${d.id}/export?format=pdf`, { raw: true });
  assert.equal(pdf.status, 200);
});

test("Übersicht je Monat: Kunden mit offenen Positionen und Läufe", async () => {
  const o = (await call("GET", "/api/billing/overview?month=2026-03")).data;
  const mine = o.customers.find((c) => c.customerId === customerId);
  assert.ok(mine);
  assert.ok(mine.open.netCents > 0);
  assert.ok(o.runs.some((r) => r.id === runId && r.status === "storniert"));
  assert.equal((await call("GET", "/api/billing/overview?month=2026-13")).status, 400);
});
