// Nahtstellen R3 (S2-Audit Bug 2): ein Reverse-Charge-Lauf lässt sich mit einer alten DATEV-Vorlage
// ohne Erlöskonto für den Steuerfall nicht mehr festschreiben — vorher ging das, der Export
// scheiterte aber für immer, weil die Vorlage im unveränderlichen Snapshot hängt.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-datev-sonderkonto-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
require("@emha/stack-core/service-auth-testkit").off("tickets", "settings");

const F = require("@emha/stack-core/billing-formats");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
let server;
let customersMock;
let base;
let billing = null;

async function call(method, url, { body } = {}) {
  const res = await fetch(base + url, { method, headers: { ...AUTH, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

test("datevAccountProblem: nur Reverse Charge/Drittland ohne eigenes Erlöskonto ist ein Problem", () => {
  const old = F.normalizeConfig("datev_csv", { consultantNo: "1234567", clientNo: "1", accountLength: 4, revenueAccounts: { 1900: "8400", 0: "8120" } }).value;
  const full = F.normalizeConfig("datev_csv", { consultantNo: "1234567", clientNo: "1", accountLength: 4, revenueAccounts: { 1900: "8400", 0: "8120", eu_reverse_charge: "8336", drittland: "8338" } }).value;
  assert.equal(F.datevAccountProblem(old, "inland"), null);
  assert.match(F.datevAccountProblem(old, "eu_reverse_charge"), /kein Erlöskonto für EU-Reverse-Charge.*SKR03 8336/);
  assert.match(F.datevAccountProblem(old, "drittland"), /Drittland.*SKR04 4338/);
  assert.equal(F.datevAccountProblem(full, "eu_reverse_charge"), null);
  assert.equal(F.datevAccountProblem(full, "drittland"), null);
});

describeRoute();

function describeRoute() {
  const { getDb } = require("../lib/db");
  let runId;
  let sha256;
  let customerId;

  before(async () => {
    customersMock = http.createServer((req, res) => {
      if (/\/api\/internal\/customers\/[^/]+\/billing$/.test(req.url)) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ billing }));
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
    });
    await new Promise((r) => customersMock.listen(0, "127.0.0.1", r));
    process.env.CUSTOMERS_URL = `http://127.0.0.1:${customersMock.address().port}`;
    require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
    const { createApp } = require("../server");
    const app = createApp();
    const templates = {
      9: { id: 9, name: "DATEV alt", kind: "datev_csv", config: { consultantNo: "1234567", clientNo: "1", accountLength: 4, revenueAccounts: { 1900: "8400", 0: "8120" } } },
      10: { id: 10, name: "DATEV neu", kind: "datev_csv", config: { consultantNo: "1234567", clientNo: "1", accountLength: 4, revenueAccounts: { 1900: "8400", 0: "8120", eu_reverse_charge: "8336", drittland: "8338" } } },
    };
    app.billingTemplates.get = async (id) => templates[id] || null;
    server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${server.address().port}`;
    await call("GET", "/api/me");
    // Direkt angelegt: mit gesetztem CUSTOMERS_INTERNAL_SECRET ginge die Anlage über den (hier
    // gemockten) Kundenstamm.
    customerId = Number(getDb().prepare("INSERT INTO customers (name, contact_name, contact_email, notes, form_enabled, created_at) VALUES ('Graz Handel GmbH', NULL, NULL, NULL, 0, ?)").run(Date.now()).lastInsertRowid);
    getDb().prepare("UPDATE customers SET number = '10088', central_id = 'cust-graz' WHERE id = ?").run(customerId);
    const contractId = (await call("POST", "/api/contracts", { body: { customerId, name: "EA", kind: "einzelabrechnung", period: "monat", periodStart: "2026-01-01", hourlyRateCents: 10000 } })).data.id;
    const t = (await call("POST", "/api/tickets", { body: { customerId, contractId, title: "Beratung" } })).data.id;
    await call("POST", `/api/tickets/${t}/time`, { body: { minutes: 60, description: "Beratung", activityType: "AZ0", workedOn: "2026-05-05" } });
  });
  after(() => {
    server.close();
    customersMock.close();
  });

  test("Festschreiben: Reverse Charge + alte DATEV-Vorlage → 409 mit Hinweis; mit ergänzter Vorlage geht es", async () => {
    billing = { vatTreatment: "eu_reverse_charge", vatId: "ATU12345678", datevAccount: "10088" };
    const d = await call("POST", "/api/billing/runs", { body: { customerId, from: "2026-05-01", to: "2026-05-31" } });
    assert.equal(d.status, 201, JSON.stringify(d.data));
    runId = d.data.run.id;
    sha256 = d.data.run.sha256;
    const refused = await call("POST", `/api/billing/runs/${runId}/finalize`, { body: { sha256, templateId: 9 } });
    assert.equal(refused.status, 409, JSON.stringify(refused.data));
    assert.match(refused.data.error, /kein Erlöskonto für EU-Reverse-Charge/);
    assert.equal(getDb().prepare("SELECT status FROM billing_runs WHERE id = ?").get(runId).status, "entwurf", "nichts festgeschrieben");
    const ok = await call("POST", `/api/billing/runs/${runId}/finalize`, { body: { sha256, templateId: 10 } });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
  });
}
