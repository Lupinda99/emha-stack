// Ereignisse aus runbooks (Ereignis-Rückgrat, 2026-10-01): Durchlauf in Arbeit → runbook.started,
// abgeschlossen → runbook.finished (erledigt), abgebrochen → runbook.finished (abgebrochen); dazu die
// Outbox-Routen hinter dem Kundenstamm-Geheimnis. Der Kundenstamm ist hier nicht erreichbar —
// geprüft wird die Outbox.
require("@emha/stack-core/service-auth-testkit").install("runbooks", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.RUNBOOKS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "runbooks-events-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("runbooks", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "share", "sites", "speak", "status", "tickets");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const db = getDb();

let server;
let base;
const H = { "content-type": "application/json", "X-Internal-Auth": "test", "X-Authentik-Username": "skeller", "X-Authentik-Name": "Sabine Keller", "X-Authentik-Groups": "admins|tool-runbooks" };
async function call(method, p, body, headers = H) {
  const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}
const outbox = () => db.prepare("SELECT payload_json FROM event_outbox ORDER BY created_at, rowid").all().map((r) => JSON.parse(r.payload_json));

before(async () => {
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("Durchlauf: gestartet, erledigt — und ein zweiter abgebrochen", async () => {
  const tpl = await call("POST", "/api/templates", { name: "Ereignis-Vorlage", category: "Test", steps: [{ title: "Eins", required: true }, { title: "Zwei", required: true }] });
  assert.equal(tpl.status, 201, JSON.stringify(tpl.data));
  const run = await call("POST", "/api/runs", { templateId: tpl.data.id, title: "Onboarding Erika" });
  assert.equal(run.status, 201, JSON.stringify(run.data));
  const detail = (await call("GET", `/api/runs/${run.data.id}`)).data;
  for (const s of detail.steps) {
    const r = await call("PATCH", `/api/runs/${run.data.id}/steps/${s.id}`, { done: true });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  const mine = outbox().filter((e) => e.subject.id === String(run.data.id));
  assert.deepEqual(mine.map((e) => e.type), ["runbook.started", "runbook.finished"]);
  const [started, finished] = mine;
  assert.equal(started.subject.ref, `emha:runbooks:run:${run.data.id}`);
  assert.match(started.subject.url, new RegExp(`/#/runs/${run.data.id}`));
  assert.deepEqual(started.actor, { kind: "user", name: "Sabine Keller" }); // runbooks führt den Anzeigenamen als Akteur
  assert.equal(finished.data.outcome, "erledigt");
  assert.equal(finished.data.template, "Ereignis-Vorlage");

  const run2 = await call("POST", "/api/runs", { templateId: tpl.data.id, title: "Wird abgebrochen" });
  const r = await call("PATCH", `/api/runs/${run2.data.id}`, { status: "abgebrochen", reason: "Kunde hat abgesagt" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const cancelled = outbox().filter((e) => e.subject.id === String(run2.data.id));
  assert.deepEqual(cancelled.map((e) => [e.type, e.data.outcome]), [["runbook.finished", "abgebrochen"]]);
});

test("Outbox-Routen: nur mit Kundenstamm-Geheimnis", async () => {
  const no = await call("GET", "/api/internal/events/outbox-status", undefined, { "X-Internal-Auth": "falsch" });
  assert.equal(no.status, 404);
  const s = await call("GET", "/api/internal/events/outbox-status", undefined, { ...require("@emha/stack-core/service-auth-testkit").headers("customers", "runbooks") });
  assert.equal(s.status, 200);
  assert.equal(s.data.app, "runbooks");
  assert.ok(s.data.pending >= 2);
  const r = await call("POST", "/api/internal/events/outbox-retry", undefined, { ...require("@emha/stack-core/service-auth-testkit").headers("customers", "runbooks") });
  assert.equal(r.status, 200);
});
