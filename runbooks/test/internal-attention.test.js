// GET /api/internal/attention + /api/internal/search (Ops-Console-Runde, Auftrag 2026-09-22).
// Beide Routen hängen nur an CUSTOMERS_INTERNAL_SECRET (wie /api/internal/customers/:id/summary),
// nicht am app-eigenen INTERNAL_SECRET — kein Kundenstamm-Stub nötig, central_id wird hier direkt
// in die lokale Cache-Tabelle geschrieben.
require("@emha/stack-core/service-auth-testkit").install("runbooks", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.RUNBOOKS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "runbooks-attention-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("runbooks", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "share", "sites", "speak", "status", "tickets");

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const db = getDb();

let server;
let base;

before(async () => {
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function callInternal(p, secret = "central-secret") {
  // Standard = Dienst-Token (seit vf-w3b-auth); ein anderes Geheimnis bleibt alter Header (Negativtest).
  const authOf = (v) => (v === "central-secret" ? require("@emha/stack-core/service-auth-testkit").headers("customers", "runbooks") : v ? { "X-Internal-Auth": v } : {});
  const res = await fetch(base + p, { headers: authOf(secret) });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

test("attention/search: falsches oder fehlendes Secret -> 404 (wie summary)", async () => {
  assert.equal((await callInternal("/api/internal/attention", "falsch")).status, 404);
  assert.equal((await callInternal("/api/internal/attention", "")).status, 404);
  assert.equal((await callInternal("/api/internal/search?q=ab", "falsch")).status, 404);
});

let customerId;
let customerCentralId = "central-attention-1";
let overdueRunId;
let maintenanceRunId;

test("Vorbereitung: Kunde + überfälliger Durchlauf + fälliges Wartungs-Runbook + übersprungener Pflichtschritt", async () => {
  const now = Date.now();
  customerId = db
    .prepare("INSERT INTO customers (name, created_at, central_id, active) VALUES (?, ?, ?, 1)")
    .run("Attention GmbH", now, customerCentralId).lastInsertRowid;

  const tplOnboarding = db
    .prepare("INSERT INTO templates (name, description, category, steps_json, version, archived, created_by, created_at, updated_at) VALUES (?, '', 'Onboarding', ?, 1, 0, 'x', ?, ?)")
    .run("Onboarding", JSON.stringify([{ title: "Zugang einrichten", required: true }]), now, now).lastInsertRowid;
  const tplMaintenance = db
    .prepare("INSERT INTO templates (name, description, category, steps_json, version, archived, created_by, created_at, updated_at) VALUES (?, '', 'Wartung', ?, 1, 0, 'x', ?, ?)")
    .run("Quartalswartung", JSON.stringify([{ title: "Backup prüfen", required: false }]), now, now).lastInsertRowid;

  overdueRunId = db
    .prepare("INSERT INTO runs (template_id, template_version, customer_id, title, subject, assignee, due_at, status, notes, created_by, created_at) VALUES (?, 1, ?, 'Onboarding – Test', '', 'mmustermann', ?, 'offen', '', 'x', ?)")
    .run(tplOnboarding, customerId, now - 9 * 24 * 60 * 60 * 1000, now).lastInsertRowid;
  const overdueStep = db
    .prepare("INSERT INTO run_steps (run_id, position, title, description, role, required, estimate_minutes) VALUES (?, 1, 'Zugang einrichten', '', '', 1, NULL)")
    .run(overdueRunId).lastInsertRowid;
  // Pflichtschritt übersprungen, kein proof_url -> info-Eintrag.
  db.prepare("UPDATE run_steps SET skipped = 1, skip_reason = 'nicht nötig', done_by = 'mmustermann', done_at = ? WHERE id = ?").run(now, overdueStep);

  maintenanceRunId = db
    .prepare("INSERT INTO runs (template_id, template_version, customer_id, title, subject, assignee, due_at, status, notes, created_by, created_at) VALUES (?, 1, ?, 'Quartalswartung – Test', '', '', ?, 'offen', '', 'x', ?)")
    .run(tplMaintenance, customerId, now + 2 * 24 * 60 * 60 * 1000, now).lastInsertRowid;
  db.prepare("INSERT INTO run_steps (run_id, position, title, description, role, required, estimate_minutes) VALUES (?, 1, 'Backup prüfen', '', '', 0, NULL)").run(maintenanceRunId);

  db.prepare("INSERT INTO users_seen (username, name, email, last_seen_at) VALUES ('mmustermann', 'Max Mustermann', '', ?)").run(now);
});

test("attention: überfällig (>7 Tage -> critical), fälliges Wartungs-Runbook (info), übersprungener Pflichtschritt ohne Nachweis (info)", async () => {
  const res = await callInternal("/api/internal/attention");
  assert.equal(res.status, 200);
  const byId = Object.fromEntries(res.data.items.map((i) => [i.id, i]));

  const overdue = byId[`runbooks:run-overdue-${overdueRunId}`];
  assert.ok(overdue, "überfälliger Durchlauf fehlt");
  assert.equal(overdue.severity, "critical", "9 Tage überfällig > 7 Tage -> critical");
  assert.equal(overdue.customer.id, customerCentralId);
  assert.equal(overdue.module, "runbooks");
  // Vertrag (Korrekturrunde 1): owner = Username, ownerName = Anzeigename; URL trägt ?customer=.
  assert.equal(overdue.owner, "mmustermann");
  assert.equal(overdue.ownerName, "Max Mustermann");
  assert.match(overdue.object.url, new RegExp(`\\?customer=${customerCentralId}$`));
  assert.match(overdue.action.url, new RegExp(`\\?customer=${customerCentralId}$`));

  const maintenance = byId[`runbooks:run-maintenance-${maintenanceRunId}`];
  assert.ok(maintenance, "fälliges Wartungs-Runbook fehlt");
  assert.equal(maintenance.severity, "info");
  // Vertrag 2.3 (Heute-Runde): Fälligkeit des Durchlaufs für „Heute".
  assert.equal(overdue.kind, "runbook");
  assert.equal(Date.parse(overdue.dueAt), Date.parse(overdue.since));
  assert.equal(maintenance.kind, "runbook");
  assert.ok(Date.parse(maintenance.dueAt) > Date.now());

  const skipped = res.data.items.find((i) => i.id.startsWith("runbooks:step-skipped-"));
  assert.ok(skipped, "übersprungener Pflichtschritt ohne Nachweis fehlt");
  assert.equal(skipped.severity, "info");
  assert.match(skipped.problem, /übersprungen ohne Nachweis/);
});

test("attention: Pflichtschritt MIT Nachweis-Link erscheint nicht mehr", async () => {
  const step = db.prepare("SELECT id FROM run_steps WHERE run_id = ?").get(overdueRunId);
  await fetch(`${base}/api/runs/${overdueRunId}/steps/${step.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", "X-Internal-Auth": "test" },
    body: JSON.stringify({ proofUrl: "https://doku.example.test/beleg" }),
  });
  const res = await callInternal("/api/internal/attention");
  assert.ok(!res.data.items.some((i) => i.id.startsWith("runbooks:step-skipped-")));
});

test("search: unter 2 Zeichen leer, Treffer für Vorlagen und laufende Durchläufe", async () => {
  const empty = await callInternal("/api/internal/search?q=a");
  assert.deepEqual(empty.data, { results: [] });

  const res = await callInternal("/api/internal/search?q=onboarding");
  assert.equal(res.status, 200);
  assert.ok(res.data.results.some((r) => r.type === "runbook-template" && r.label === "Onboarding"));
  // Der Onboarding-Durchlauf ist nach dem PATCH im Test davor abgeschlossen (sein einziger Schritt
  // ist erledigt) und damit zu Recht nicht mehr in der Suche — der offene Wartungs-Durchlauf schon.
  const runs = await callInternal("/api/internal/search?q=quartalswartung");
  assert.ok(runs.data.results.some((r) => r.type === "runbook-run" && r.label.includes("Quartalswartung")));
  assert.ok(runs.data.results.some((r) => r.type === "runbook-template" && r.label === "Quartalswartung"));
  const run = runs.data.results.find((r) => r.type === "runbook-run");
  assert.match(run.url, new RegExp(`\\?customer=${customerCentralId}$`), "Befund 18: Suchtreffer verliert sonst den Kundenkontext");
});

test("search: Vorlage ohne Beschreibung/Kategorie ist nicht über \"null\" auffindbar (Befund 22, Heuhaufen filtert leere Felder statt sie zu verketten)", async () => {
  // description/category sind NOT NULL DEFAULT '' (Schema) — Leerstring statt NULL, die Absicherung
  // im Server (Array.filter(Boolean) statt Template-String-Verkettung) bleibt trotzdem korrekt.
  db.prepare("INSERT INTO templates (name, description, category, steps_json, version, archived, created_by, created_at, updated_at) VALUES ('Ohne Angaben', '', '', '[]', 1, 0, 'x', ?, ?)").run(Date.now(), Date.now());
  const res = await callInternal("/api/internal/search?q=null");
  assert.ok(!res.data.results.some((r) => r.label === "Ohne Angaben"));
});

test("summary: kind:\"runbook\" auf jeder Kachel, URL mit ?customer=<centralId>", async () => {
  const res = await callInternal(`/api/internal/customers/${customerCentralId}/summary`);
  assert.equal(res.status, 200);
  assert.ok(res.data.items.every((i) => i.kind === "runbook"));
  assert.ok(res.data.items.every((i) => i.url.includes(`?customer=${customerCentralId}`)));
});
