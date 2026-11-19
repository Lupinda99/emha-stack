// Nacharbeiten aus dem Opus-Review 2026-09-26 (Abrechnung, Geld): Pauschale nach Periodenwechsel,
// Mehrstunden-Nachberechnung, Sperren an Zeitart und Vertrag, SLA-Verletzungen heilen nicht.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-billing-review-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
require("@emha/stack-core/service-auth-testkit").off("tickets", "settings");

const { getDb } = require("../lib/db");
const B = require("../lib/billing");
const { keepBreaches } = require("../lib/sla");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
const HOUR = 3600 * 1000;
let server;
let base;

async function call(method, url, { body } = {}) {
  const res = await fetch(base + url, { method, headers: { ...AUTH, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
const db = () => getDb();

async function finalizeMonth(customerId, from, to) {
  const d = (await call("POST", "/api/billing/runs", { body: { customerId, from, to } })).data.run;
  const r = await call("POST", `/api/billing/runs/${d.id}/finalize`, { body: { sha256: d.sha256 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
});
after(() => server.close());

test("Pauschale: kein zweites Mal nach geändertem Periodenbeginn; Periodenfelder gesperrt", async () => {
  const customerId = (await call("POST", "/api/customers", { body: { name: "Pauschal GmbH" } })).data.id;
  const body = { customerId, name: "Flat", kind: "flatrate", period: "monat", periodStart: "2026-01-01", periodFeeCents: 20000 };
  const contractId = (await call("POST", "/api/contracts", { body })).data.id;
  const run = await finalizeMonth(customerId, "2026-03-01", "2026-03-31");
  assert.equal(run.items.filter((i) => i.kind === "pauschale").length, 1);
  const locked = await call("PUT", `/api/contracts/${contractId}`, { body: { ...body, periodStart: "2026-01-15" } });
  assert.equal(locked.status, 409);
  // Name ändern bleibt möglich.
  assert.equal((await call("PUT", `/api/contracts/${contractId}`, { body: { ...body, name: "Flat neu" } })).status, 200);
  // Selbst wenn der Beginn an der Sperre vorbei (Altbestand, Handeingriff) verschoben ist: das
  // Fenster 15.03.–14.04. überschneidet den abgerechneten März → keine zweite Pauschale.
  db().prepare("UPDATE contracts SET period_start = '2026-01-15' WHERE id = ?").run(contractId);
  const draft = B.computeDraft(db(), { customerId, from: "2026-03-01", to: "2026-03-31" });
  assert.equal(draft.items.filter((i) => i.kind === "pauschale").length, 0);
});

test("Mehrstunden: Nachzügler in einer schon abgerechneten Periode kommen als Nachberechnung", async () => {
  const customerId = (await call("POST", "/api/customers", { body: { name: "Paket AG" } })).data.id;
  const contractId = (await call("POST", "/api/contracts", { body: { customerId, name: "Paket 1 h", kind: "stundenpaket", hoursIncluded: 1, period: "monat", periodStart: "2026-01-01", overageRateCents: 6000 } })).data.id;
  const t = (await call("POST", "/api/tickets", { body: { customerId, contractId, title: "Viel" } })).data.id;
  await call("POST", `/api/tickets/${t}/time`, { body: { minutes: 90, description: "März", activityType: "AZ0", workedOn: "2026-03-10" } });
  const march = await finalizeMonth(customerId, "2026-03-01", "2026-03-31");
  assert.equal(march.items.find((i) => i.kind === "mehrstunden").minutes, 30);
  await call("POST", `/api/tickets/${t}/time`, { body: { minutes: 60, description: "Nachtrag März", activityType: "AZ0", workedOn: "2026-03-20" } });
  const april = B.computeDraft(db(), { customerId, from: "2026-04-01", to: "2026-04-30" });
  const nach = april.items.find((i) => i.kind === "mehrstunden");
  assert.ok(nach, "Nachberechnung fehlt");
  assert.equal(nach.minutes, 60);
  assert.equal(nach.amountCents, 6000);
  assert.match(nach.text, /Nachberechnung Mehrstunden Periode 01\.03\.2026–31\.03\.2026/);
  assert.ok(april.warnings.some((w) => w.code === "nachberechnung"));
  const o = (await call("GET", "/api/billing/overview?month=2026-04")).data;
  assert.ok(o.lateCustomers.includes("Paket AG"));
  // Nach dem Festschreiben des April-Laufs ist nichts mehr offen.
  await finalizeMonth(customerId, "2026-04-01", "2026-04-30");
  assert.equal(B.computeDraft(db(), { customerId, from: "2026-05-01", to: "2026-05-31" }).items.filter((i) => i.kind === "mehrstunden").length, 0);
  // Vertrag mit abgerechneten Positionen: nicht löschbar, archivieren geht.
  assert.equal((await call("DELETE", `/api/contracts/${contractId}`)).status, 409);
});

test("Zeitart „abrechenbar“ umschalten ändert keine festgeschriebenen Zeiten", async () => {
  const customerId = (await call("POST", "/api/customers", { body: { name: "Zeitart KG" } })).data.id;
  await call("POST", "/api/contracts", { body: { customerId, name: "EA", kind: "einzelabrechnung", period: "monat", periodStart: "2026-01-01", hourlyRateCents: 6000 } });
  const t = (await call("POST", "/api/tickets", { body: { customerId, title: "Zeitart" } })).data.id;
  assert.equal((await call("POST", "/api/activity-types", { body: { code: "REV1", label: "Review-Art", billable: true, countsQuota: true } })).status, 201);
  const locked = (await call("POST", `/api/tickets/${t}/time`, { body: { minutes: 30, description: "fest", activityType: "REV1", workedOn: "2026-06-02" } })).data.id;
  await finalizeMonth(customerId, "2026-06-01", "2026-06-30");
  const open = (await call("POST", `/api/tickets/${t}/time`, { body: { minutes: 30, description: "offen", activityType: "REV1", workedOn: "2026-07-02" } })).data.id;
  const r = await call("PATCH", "/api/activity-types/REV1", { body: { billable: false } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const billable = (id) => db().prepare("SELECT billable FROM time_entries WHERE id = ?").get(id).billable;
  assert.equal(billable(locked), 1);
  assert.equal(billable(open), 0);
});

test("SLA: Neuberechnung heilt keine eingetretene Verletzung, auch nicht über eine Pause", async () => {
  const now = Date.now();
  const row = { created_at: now - 10 * HOUR, sla_response_due_at: now - 2 * HOUR, sla_resolve_due_at: now + 5 * HOUR, first_response_at: null, resolved_at: null };
  const fresh = { slaResponseDueAt: now + 20 * HOUR, slaResolveDueAt: now + 40 * HOUR };
  assert.deepEqual(keepBreaches(row, fresh, now), { slaResponseDueAt: row.sla_response_due_at, slaResolveDueAt: fresh.slaResolveDueAt });
  // Rechtzeitig reagiert: darf neu gerechnet werden.
  assert.equal(keepBreaches({ ...row, first_response_at: now - 3 * HOUR }, fresh, now).slaResponseDueAt, fresh.slaResponseDueAt);
  // Pausiert seit vor dem Riss: eingefroren, noch nicht gerissen → neu rechnen erlaubt.
  assert.equal(keepBreaches({ ...row, sla_paused_at: now - 3 * HOUR }, fresh, now).slaResponseDueAt, fresh.slaResponseDueAt);

  const customerId = (await call("POST", "/api/customers", { body: { name: "SLA GmbH" } })).data.id;
  const t = (await call("POST", "/api/tickets", { body: { customerId, title: "Zu spät", priority: "kritisch" } })).data.id;
  const past = Date.now() - HOUR;
  db().prepare("UPDATE tickets SET sla_response_due_at = ? WHERE id = ?").run(past, t);
  await call("PATCH", `/api/tickets/${t}`, { body: { priority: "niedrig" } });
  assert.equal(db().prepare("SELECT sla_response_due_at FROM tickets WHERE id = ?").get(t).sla_response_due_at, past);
  assert.equal((await call("GET", `/api/tickets/${t}`)).data.sla.response.state, "verletzt");
});
