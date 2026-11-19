// GET /api/internal/export?customer=<central> (Paket P13 on-offboarding): Tickets, Kommentare,
// Zeiten, Verträge, Angebote (JSON + CSV) und Einsatzprotokolle (PDF) GENAU EINES Kunden für das
// Export-Paket der Kundenakte. Zwei Kunden: vom anderen darf nichts im Umschlag stehen.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-export-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const KIT = require("@emha/stack-core/customer-export-kit");

const A = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const B = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
let server;
let base;

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  const db = getDb();
  const now = Date.now();
  const cust = db.prepare("INSERT INTO customers (name, central_id, created_at) VALUES (?, ?, ?)");
  const ca = cust.run("Export A GmbH", A, now).lastInsertRowid;
  const cb = cust.run("Export B AG", B, now).lastInsertRowid;
  const contract = db.prepare("INSERT INTO contracts (customer_id, name, kind, hours_included, period, period_start, active, created_at) VALUES (?, ?, 'kontingent', 10, 'monat', '2026-01-01', 1, ?)");
  const ka = contract.run(ca, "Wartung A", now).lastInsertRowid;
  contract.run(cb, "Wartung B", now);
  const ticket = db.prepare("INSERT INTO tickets (number, customer_id, contract_id, title, description, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'neu', ?, ?)");
  const ta = ticket.run(91001, ca, ka, "Router tauschen", "Zugang: Passwort: Sommer2024! bitte ändern", now, now).lastInsertRowid;
  const tb = ticket.run(91002, cb, null, "Geheimes Projekt B", "nur B", now, now).lastInsertRowid;
  const comment = db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, ?, ?, ?, ?)");
  comment.run(ta, "t.lang", "Kunde informiert", 0, now);
  comment.run(ta, "t.lang", "Interne Notiz: Kunde zahlt spät", 1, now);
  comment.run(tb, "t.lang", "Kommentar B", 0, now);
  const time = db.prepare("INSERT INTO time_entries (ticket_id, customer_id, contract_id, author, minutes, billable, description, worked_on, created_at) VALUES (?, ?, ?, 't.lang', ?, 1, ?, '2026-09-30', ?)");
  time.run(ta, ca, ka, 45, "Router getauscht", now);
  time.run(tb, cb, null, 99, "Arbeit B", now);
  db.prepare("INSERT INTO ticket_protocols (ticket_id, number, work_date, technician, content_json, created_by, created_at) VALUES (?, 1, '2026-09-30', 't.lang', '{}', 't.lang', ?)").run(ta, now);
  db.prepare("INSERT INTO ticket_protocols (ticket_id, number, work_date, technician, content_json, created_by, created_at) VALUES (?, 1, '2026-09-30', 't.lang', '{}', 't.lang', ?)").run(tb, now);
  const quote = db.prepare("INSERT INTO quotes (number, portal_ref, customer_ref, status, created_at, updated_at, decided_ip) VALUES (?, ?, ?, 'versendet', ?, ?, '203.0.113.9')");
  const qa = quote.run("AN-2026-0001", "ref-a", ca, now, now).lastInsertRowid;
  const qb = quote.run("AN-2026-0002", "ref-b", cb, now, now).lastInsertRowid;
  const qv = db.prepare("INSERT INTO quote_versions (quote_id, version, subject, items_json, created_at, updated_at) VALUES (?, 1, ?, ?, ?, ?)");
  qv.run(qa, "Neuer Router", JSON.stringify([{ name: "Router", qty: 1 }]), now, now);
  qv.run(qb, "Angebot B", "[]", now, now);
});
after(() => server && server.close());

async function get(p, { secret = "console-secret", caller = "customers" } = {}) {
  // Standard = Dienst-Token (seit vf-w3b-auth); ein anderes Geheimnis bleibt alter Header (Negativtest).
  const authOf = (v) => (v === "console-secret" ? require("@emha/stack-core/service-auth-testkit").headers(caller, "tickets") : v ? { "X-Internal-Auth": v } : {});
  const headers = {};
  Object.assign(headers, authOf(secret));
  const res = await fetch(base + p, { headers });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

function filesOf(envelope) {
  const parsed = KIT.parseEnvelope(envelope, { app: "tickets", customer: envelope.customer });
  assert.equal(parsed.error, undefined, parsed.error);
  return new Map(parsed.value.files.map((f) => [f.path, f]));
}

test("Export A: nur Daten von Kunde A, interne Notizen und Angebots-IP fehlen, Kennwort entfernt", async () => {
  const r = await get(`/api/internal/export?customer=${A}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.found, true);
  const files = filesOf(r.data);
  for (const p of ["tickets.json", "tickets.csv", "zeiten.json", "zeiten.csv", "vertraege.json", "vertraege.csv", "angebote.json", "angebote.csv"]) {
    assert.ok(files.has(p), `${p} fehlt`);
  }
  const all = [...files.values()].filter((f) => !f.type.includes("pdf")).map((f) => f.buffer.toString("utf8")).join("\n");
  assert.ok(all.includes("Router tauschen"));
  assert.ok(!all.includes("Geheimes Projekt B"), "Ticket von B im Export");
  assert.ok(!all.includes("Kommentar B") && !all.includes("Arbeit B") && !all.includes("Wartung B") && !all.includes("Angebot B"), "Daten von B im Export");
  assert.ok(!all.includes("Interne Notiz"), "interne Kommentare gehören nicht ins Kundenpaket");
  assert.ok(!all.includes("Sommer2024!"), "Kennwort im Klartext");
  assert.ok(!all.includes("203.0.113.9"), "IP der Angebotsentscheidung");
  const tickets = JSON.parse(files.get("tickets.json").buffer.toString());
  assert.equal(tickets.length, 1);
  assert.deepEqual(tickets[0].comments.map((c) => c.body), ["Kunde informiert"]);
  const times = JSON.parse(files.get("zeiten.json").buffer.toString());
  assert.deepEqual(times.map((t) => t.minutes), [45]);
  const pdfs = [...files.keys()].filter((p) => p.startsWith("protokolle/"));
  assert.equal(pdfs.length, 1, "genau ein Protokoll von A");
  assert.ok(files.get(pdfs[0]).buffer.subarray(0, 5).toString() === "%PDF-");
  assert.ok(r.data.notes.some((n) => /intern/i.test(n)));
});

test("unbekannter Kunde: found=false, keine Dateien", async () => {
  const r = await get("/api/internal/export?customer=cccccccc-3333-4333-8333-cccccccccccc");
  assert.equal(r.status, 200);
  assert.equal(r.data.found, false);
  assert.equal(r.data.files.length, 0);
});

test("Schutz: falsches Geheimnis 404, fremder Aufrufer 403, ungültige Kennung 400, viertes Mal 429", async () => {
  await require("@emha/stack-core/service-auth-testkit").without("tickets", async () => { assert.equal((await get(`/api/internal/export?customer=${B}`, { secret: "" })).status, 404); });
  assert.equal((await get(`/api/internal/export?customer=${B}`, { secret: "test" })).status, 404);
  assert.equal((await get(`/api/internal/export?customer=${B}`, { caller: "doku" })).status, 404, "fremder Absender: wie ein unbekannter Pfad");
  assert.equal((await get("/api/internal/export?customer=x")).status, 400);
  for (let i = 0; i < 3; i++) assert.equal((await get(`/api/internal/export?customer=${B}`)).status, 200);
  assert.equal((await get(`/api/internal/export?customer=${B}`)).status, 429);
});
