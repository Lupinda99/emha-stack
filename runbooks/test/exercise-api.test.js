// Notfallübungen aus emergency als Durchlauf (emergency-tiefe E6): nur Übungsvorlagen, nur aktive
// Kunden, 404 ohne CUSTOMERS_INTERNAL_SECRET, Rückverweis auf die Übung, Stand abfragen.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("runbooks", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.RUNBOOKS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "runbooks-exercise-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("runbooks", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "share", "sites", "speak", "status", "tickets");

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const db = getDb();

let server;
let base;
let exerciseTpl;
let otherTpl;

const STAFF = { "content-type": "application/json", "X-Internal-Auth": "test", "X-Authentik-Username": "max", "X-Authentik-Name": "Max", "X-Authentik-Groups": "admins|tool-runbooks" };
async function call(method, p, body, headers) {
  const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
// Standard = Dienst-Token von emergency (seit vf-w3b-auth); ein anderes Geheimnis bleibt alter Header (Negativtest).
const internal = (method, p, body, secret = "central-secret") => call(method, p, body, secret === "central-secret" ? require("@emha/stack-core/service-auth-testkit").headers("emergency", "runbooks", { "content-type": "application/json" }) : { "content-type": "application/json", ...(secret ? { "X-Internal-Auth": secret } : {}) });

before(async () => {
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  exerciseTpl = (await call("POST", "/api/templates", { name: "Notfallübung Ransomware", steps: [{ title: "Alarmierung testen", required: true }, { title: "Rückspielen" }] }, STAFF)).data.id;
  otherTpl = (await call("POST", "/api/templates", { name: "Serverwartung", steps: [{ title: "x" }] }, STAFF)).data.id;
  const now = Date.now();
  db.prepare("INSERT INTO customers (name, created_at, central_id, active) VALUES (?, ?, ?, 1)").run("Übung GmbH", now, "central-ex");
  db.prepare("INSERT INTO customers (name, created_at, central_id, active) VALUES (?, ?, ?, 0)").run("Papierkorb GmbH", now, "central-trash");
});
after(() => server.close());

test("Vorlagen: nur nicht archivierte mit „Übung“ im Namen; ohne Secret 404", async () => {
  assert.equal((await internal("GET", "/api/internal/exercise-templates", undefined, "")).status, 404);
  assert.equal((await internal("GET", "/api/internal/exercise-templates", undefined, "test")).status, 404, "App-Geheimnis reicht nicht");
  const r = await internal("GET", "/api/internal/exercise-templates");
  assert.deepEqual(r.data.templates.map((t) => t.name), ["Notfallübung Ransomware"]);
});

test("Durchlauf anlegen: Übungsvorlage, aktiver Kunde, Quelle emergency, Link zurück zur Übung", async () => {
  assert.equal((await internal("POST", "/api/internal/exercise-runs", { templateId: exerciseTpl, customerCentralId: "central-ex" }, "")).status, 404);
  assert.equal((await internal("POST", "/api/internal/exercise-runs", { customerCentralId: "central-ex" })).status, 400);
  assert.equal((await internal("POST", "/api/internal/exercise-runs", { templateId: otherTpl, customerCentralId: "central-ex" })).status, 404, "keine Übungsvorlage");
  assert.equal((await internal("POST", "/api/internal/exercise-runs", { templateId: exerciseTpl, customerCentralId: "central-trash" })).status, 404, "Kunde im Papierkorb");
  const r = await internal("POST", "/api/internal/exercise-runs", {
    templateId: exerciseTpl, customerCentralId: "central-ex", title: "Planspiel: Ransomware", exerciseUrl: "https://emergency.example/#/kunden?customer=central-ex", requestedBy: "Tina", dueOn: "2099-01-15",
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.status, "offen");
  assert.match(r.data.url, /#\/runs\/\d+\?customer=central-ex$/);
  const row = db.prepare("SELECT * FROM runs WHERE id = ?").get(r.data.runId);
  assert.equal(row.source, "emergency");
  assert.equal(row.ticket_ref, "https://emergency.example/#/kunden?customer=central-ex");
  assert.equal(row.title, "Planspiel: Ransomware");
  assert.equal(row.created_by, "Tina");
  assert.equal(new Date(row.due_at).toISOString().slice(0, 10), "2099-01-15");

  assert.equal((await internal("GET", `/api/internal/runs/${r.data.runId}/summary`)).status, 404, "ohne Kundenkennung");
  assert.equal((await internal("GET", `/api/internal/runs/${r.data.runId}/summary?customer=central-trash`)).status, 404, "fremder Kunde");
  const s = await internal("GET", `/api/internal/runs/${r.data.runId}/summary?customer=central-ex`);
  assert.equal(s.status, 200);
  assert.deepEqual([s.data.status, s.data.progress], ["offen", 0]);
  assert.equal((await internal("GET", `/api/internal/runs/${r.data.runId}/summary?customer=central-ex`, undefined, "")).status, 404);
  assert.equal((await internal("GET", "/api/internal/runs/999999/summary")).status, 404);
});
