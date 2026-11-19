// Export eines festgeschriebenen Laufs über die Vorlagen aus settings (Tiefe-Audit A3 Paket 2):
// Vorlagenwahl, Zwischenspeicher bei Ausfall, eingebautes CSV, DATEV nur mit Vorlage.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-billing-export-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
require("@emha/stack-core/service-auth-testkit").off("tickets", "settings");

const { getDb } = require("../lib/db");
const { createTemplateClient } = require("../lib/billing-templates");
const F = require("@emha/stack-core/billing-formats");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
let app;
let server;
let base;
let runId;
const DATEV_TPL = { id: 7, name: "DATEV", kind: "datev_csv", isDefault: true, config: { consultantNo: "1234567", clientNo: "1", accountLength: 4, revenueAccounts: { 1900: "8400" } } };

async function call(method, url, { body, raw = false } = {}) {
  const res = await fetch(base + url, { method, headers: { ...AUTH, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (raw) return res;
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, text };
}

before(async () => {
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  const customerId = (await call("POST", "/api/customers", { body: { name: "Export KG" } })).data.id;
  getDb().prepare("UPDATE customers SET number = '10001' WHERE id = ?").run(customerId);
  const contractId = (await call("POST", "/api/contracts", { body: { customerId, name: "EA", kind: "einzelabrechnung", period: "monat", periodStart: "2026-01-01", hourlyRateCents: 12000 } })).data.id;
  const t = (await call("POST", "/api/tickets", { body: { customerId, contractId, title: "Netz" } })).data.id;
  await call("POST", `/api/tickets/${t}/time`, { body: { minutes: 60, description: "Switch getauscht", activityType: "AZ0", workedOn: "2026-04-02" } });
  const d = (await call("POST", "/api/billing/runs", { body: { customerId, from: "2026-04-01", to: "2026-04-30" } })).data.run;
  runId = d.id;
  assert.equal((await call("POST", `/api/billing/runs/${runId}/finalize`, { body: { sha256: d.sha256 } })).status, 200);
});
after(() => server.close());

test("Ohne settings: eingebautes CSV geht, DATEV braucht eine Vorlage", async () => {
  const csv = await call("GET", `/api/billing/runs/${runId}/export?format=csv`);
  assert.equal(csv.status, 200);
  assert.ok(csv.text.includes("AB-2026-04-0001"));
  assert.ok(csv.text.includes("120,00"));
  const datev = await call("GET", `/api/billing/runs/${runId}/export?format=datev`);
  assert.equal(datev.status, 400);
  assert.match(datev.data.error, /DATEV-Vorlage/);
  assert.equal((await call("GET", `/api/billing/runs/${runId}/export?format=xml`)).status, 400);
  const run = (await call("GET", `/api/billing/runs/${runId}`)).data;
  assert.ok(run.exportedAt, "Export wird vermerkt");
});

test("Vorlagen-Client: Liste aus settings, Zwischenspeicher bei Ausfall, Wahl nach Art", async () => {
  // Bibliothekstest (früher mit Geheimnis-Parameter): die Anbindung tickets → settings ist hier an.
  const kit = require("@emha/stack-core/service-auth-testkit");
  kit.on("tickets", "settings");
  try {
  let up = true;
  const fetchImpl = async () => (up
    ? { ok: true, status: 200, json: async () => ({ templates: [DATEV_TPL, { id: 8, name: "Fibu-CSV", kind: "csv", isDefault: false, config: { columns: ["laufnummer", "betrag"] } }] }) }
    : Promise.reject(new Error("ECONNREFUSED")));
  const client = createTemplateClient({ db: getDb(), secret: "x", fetchImpl, log: null });
  assert.equal((await client.list()).templates.length, 2);
  up = false;
  const stale = await client.list();
  assert.equal(stale.stale, true);
  assert.equal(stale.templates.length, 2, "zuletzt bekannte Liste");
  assert.equal((await client.pick("csv", { templateId: 7 })).status, 400, "falsche Art");
  const snap = JSON.parse(getDb().prepare("SELECT snapshot_json FROM billing_runs WHERE id = ?").get(runId).snapshot_json);
  const datev = await client.render(snap, { format: "datev" });
  assert.ok(datev.body.toString("latin1").split("\r\n")[2].startsWith('142,80;"S";"EUR";;;"";10001;8400;'));
  // Deterministisch: zweimal exportiert = dieselben Bytes (Zeitstempel = Festschreiben).
  assert.ok(datev.body.equals((await client.render(snap, { format: "datev" })).body));
  const csv = await client.render(snap, { format: "csv", templateId: 8 });
  assert.equal(csv.body.toString("utf8"), "﻿Laufnummer;Betrag netto\r\nAB-2026-04-0001;120,00\r\n");
  const storno = await client.render(snap, { format: "csv", templateId: 8, storno: true });
  assert.ok(storno.body.toString("utf8").includes("-120,00"));
  assert.equal(F.KINDS.datev_csv.file, "datev");
  } finally {
    kit.off("tickets", "settings");
  }
});

test("Übertragen (P2): nur festgeschriebene Läufe, danach „übertragen“, kein zweites Mal; Storno meldet den Rest", async () => {
  const pushed = [];
  app.billingTemplates.push = async (snap, { templateId }) => { pushed.push({ runNo: snap.runNo, templateId }); return { externalId: `demo-${snap.runNo}`, demo: true }; };
  app.billingTemplates.cancelPush = async () => ({ deleted: false, manual: true });
  assert.equal((await call("POST", `/api/billing/runs/${runId}/push`, { body: {} })).status, 400);
  const r = await call("POST", `/api/billing/runs/${runId}/push`, { body: { templateId: 3 } });
  assert.equal(r.status, 200);
  assert.equal(r.data.status, "uebertragen");
  assert.equal(r.data.externalId, "demo-AB-2026-04-0001");
  assert.equal(r.data.demo, true);
  assert.deepEqual(pushed, [{ runNo: "AB-2026-04-0001", templateId: 3 }]);
  assert.equal((await call("POST", `/api/billing/runs/${runId}/push`, { body: { templateId: 3 } })).status, 409);
  const c = await call("POST", `/api/billing/runs/${runId}/cancel`, { body: { reason: "Doppelt erfasst" } });
  assert.equal(c.status, 200);
  assert.match(c.data.hint, /im Buchhaltungssystem stornieren/);
});
