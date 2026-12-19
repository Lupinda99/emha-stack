// Papierkorb für Tickets (Design-Welle 5): Löschen nur mit „Tickets löschen“ (Admins), ablehnende Prüfung
// vor dem Löschen, ein gelöschtes Ticket verschwindet aus Liste, Zählern, Suche, Übersicht, Statuslink,
// Diensten für andere Apps und jedem Pfad darunter; Wiederherstellen bringt es zurück, endgültig Löschen
// räumt Zeile, Kinddaten und Anhangdateien ab; jeder Schritt steht im Protokoll (ticket_trash_log).
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] });
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-ticket-trash-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "know");
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const { createApp } = require("../server");
const { getDb, attachmentsDir } = require("../lib/db");
const { auditSources } = require("../lib/audit-source");

const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example.test", "X-Authentik-Groups": "admins" };
const TECH = { "X-Internal-Auth": "test", "X-Authentik-Username": "t.berg", "X-Authentik-Name": "Tom Berg", "X-Authentik-Email": "t@example.test", "X-Authentik-Groups": "tool-tickets" };
const PUBLIC = { "X-Internal-Auth": "test" };
const SERVICE = (from) => require("@emha/stack-core/service-auth-testkit").headers(from, "tickets");
const CENTRAL = "kunde-papierkorb";

let server;
let base;
let db;
let customerId;
let gone; // wird gelöscht
let kept; // bleibt
let busy; // hat eine Zeitbuchung, lässt sich nicht löschen

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
async function upload(ticketId) {
  const form = new FormData();
  form.append("files", new Blob(["%PDF-1.4\n% Papierkorb\n"], { type: "application/pdf" }), "beleg.pdf");
  const res = await fetch(`${base}/api/tickets/${ticketId}/attachments`, { method: "POST", headers: ADMIN, body: form });
  return { status: res.status, data: await res.json() };
}
const ids = (list) => list.map((t) => t.id);

before(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me");
  // Kunde direkt in die lokale Tabelle (genau das täte der Pull aus dem Kundenstamm).
  customerId = Number(db.prepare("INSERT INTO customers (name, contact_email, central_id, number, active, created_at) VALUES (?, ?, ?, ?, 1, ?)")
    .run("Papierkorb GmbH", "it@papierkorb.example.test", CENTRAL, "K-9001", Date.now()).lastInsertRowid);
  gone = (await call("POST", "/api/tickets", { body: { customerId, title: "Spam-Meldung Drucker", reporterEmail: "melder@example.test" } })).data;
  kept = (await call("POST", "/api/tickets", { body: { customerId, title: "Echter Drucker-Ausfall" } })).data;
  busy = (await call("POST", "/api/tickets", { body: { customerId, title: "Mit Arbeitszeit" } })).data;
  await call("POST", `/api/tickets/${busy.id}/time`, { body: { minutes: 15, description: "Arbeit", workedOn: new Date().toISOString().slice(0, 10) } });
  await call("POST", `/api/tickets/${gone.id}/comments`, { body: { body: "Bitte ignorieren" } });
  await call("POST", `/api/tickets/${gone.id}/links`, { body: { otherId: kept.id, kind: "bezug" } });
});
after(() => server.close());

test("Migration: deleted_at/deleted_by nullable, Protokolltabelle ohne Fremdschlüssel", () => {
  const cols = db.prepare("PRAGMA table_info(tickets)").all();
  for (const name of ["deleted_at", "deleted_by"]) {
    const c = cols.find((x) => x.name === name);
    assert.ok(c, `Spalte ${name} fehlt`);
    assert.equal(c.notnull, 0);
  }
  assert.deepEqual(db.prepare("PRAGMA foreign_key_list(ticket_trash_log)").all(), []);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE deleted_at IS NOT NULL").get().n, 0);
});

test("Löschen: ohne Recht 403, mit Zeitbuchung 409 mit Grund, unbekannt 404 — nichts geändert", async () => {
  const denied = await call("DELETE", `/api/tickets/${gone.id}`, { headers: TECH });
  assert.equal(denied.status, 403);
  assert.match(denied.data.error, /Recht/);
  const blocked = await call("DELETE", `/api/tickets/${busy.id}`);
  assert.equal(blocked.status, 409);
  assert.match(blocked.data.error, /1 erfasste Tätigkeit/);
  assert.equal((await call("DELETE", "/api/tickets/987654")).status, 404);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE deleted_at IS NOT NULL").get().n, 0);
  assert.equal((await call("GET", "/api/ticket-trash", { headers: TECH })).status, 403);
});

test("Löschen legt in den Papierkorb: Protokoll, Verlauf, Papierkorb-Liste; zweites Löschen 409", async () => {
  const r = await call("DELETE", `/api/tickets/${gone.id}`);
  assert.equal(r.status, 200);
  const row = db.prepare("SELECT deleted_at, deleted_by FROM tickets WHERE id = ?").get(gone.id);
  assert.ok(row.deleted_at > 0);
  assert.equal(row.deleted_by, "a.schmidt");
  const log = db.prepare("SELECT * FROM ticket_trash_log WHERE ticket_id = ?").all(gone.id);
  assert.deepEqual(log.map((l) => [l.action, l.actor, l.ticket_number, l.customer_central_id]), [["geloescht", "a.schmidt", gone.number, CENTRAL]]);
  assert.equal(db.prepare("SELECT kind FROM ticket_events WHERE ticket_id = ? ORDER BY id DESC LIMIT 1").get(gone.id).kind, "geloescht");
  const trash = await call("GET", "/api/ticket-trash");
  assert.equal(trash.status, 200);
  assert.deepEqual(ids(trash.data.items), [gone.id]);
  assert.equal(trash.data.items[0].customerName, "Papierkorb GmbH");
  assert.equal(trash.data.items[0].deletedBy, "Anna Schmidt");
  assert.equal((await call("DELETE", `/api/tickets/${gone.id}`)).status, 409);
});

test("Gelöschtes Ticket: weg aus Liste, Zählern, Suche, Übersicht, Akte und jedem Pfad darunter", async () => {
  const list = await call("GET", "/api/tickets?facets=1");
  assert.ok(!ids(list.data.tickets).includes(gone.id));
  assert.ok(ids(list.data.tickets).includes(kept.id));
  const search = await call("GET", "/api/tickets?q=Drucker");
  assert.deepEqual(ids(search.data.tickets), [kept.id]);
  const byNumber = await call("GET", `/api/tickets?q=${gone.number}`);
  assert.ok(!ids(byNumber.data.tickets).includes(gone.id));
  const dash = await call("GET", "/api/dashboard");
  assert.equal(dash.status, 200);
  assert.ok(!JSON.stringify(dash.data).includes("Spam-Meldung"), "Übersicht nennt das gelöschte Ticket nicht");
  const customers = await call("GET", "/api/customers");
  assert.equal(customers.data.customers.find((c) => c.id === customerId).openTickets, 2);

  const detail = await call("GET", `/api/tickets/${gone.id}`);
  assert.equal(detail.status, 404);
  assert.equal(detail.data.error, "Ticket im Papierkorb");
  for (const [method, url, body] of [
    ["POST", `/api/tickets/${gone.id}/comments`, { body: "noch einer" }],
    ["PATCH", `/api/tickets/${gone.id}`, { status: "geschlossen" }],
    ["GET", `/api/tickets/${gone.id}/links`],
    ["POST", `/api/tickets/${gone.id}/time`, { minutes: 5, description: "x", workedOn: "2026-12-01" }],
  ]) {
    const r = await call(method, url, { body });
    assert.equal(r.status, 404, `${method} ${url}`);
  }
  // Verknüpfung von der anderen Seite: das gelöschte Ticket steht nicht mehr da.
  const keptLinks = await call("GET", `/api/tickets/${kept.id}/links`);
  assert.ok(!JSON.stringify(keptLinks.data).includes(String(gone.number)));
  // Massenaktion mit einem gelöschten Ticket: ganz abgelehnt.
  const bulk = await call("POST", "/api/tickets/bulk", { body: { ticketIds: [gone.id, kept.id], status: "offen" } });
  assert.equal(bulk.status, 404);
});

test("Gelöschtes Ticket: Statuslink, Dienste für andere Apps und Protokoll-Export", async () => {
  const token = db.prepare("SELECT public_token FROM tickets WHERE id = ?").get(gone.id).public_token;
  assert.equal((await call("GET", `/api/public/ticket/${token}`, { headers: PUBLIC })).status, 404);
  const search = await call("GET", "/api/internal/search?q=Spam-Meldung", { headers: SERVICE("customers") });
  assert.equal(search.status, 200);
  assert.ok(!JSON.stringify(search.data).includes("Spam-Meldung"));
  const summary = await call("GET", `/api/internal/customers/${CENTRAL}/summary`, { headers: SERVICE("customers") });
  assert.ok(!JSON.stringify(summary.data).includes("Spam-Meldung"));
  // Zentrales Protokoll: der Papierkorb-Schritt kommt als eigene Quelle.
  const src = auditSources(db).find((s) => s.table === "ticket_trash_log");
  const rows = src.fetch(0, 10).map(src.map);
  assert.deepEqual(rows.map((r) => [r.action, r.entityId, r.customerCentralId]), [["ticket.geloescht", String(gone.number), CENTRAL]]);
});

test("Wiederherstellen bringt das Ticket mit allem zurück", async () => {
  assert.equal((await call("POST", `/api/tickets/${gone.id}/restore`, { headers: TECH })).status, 403);
  const r = await call("POST", `/api/tickets/${gone.id}/restore`);
  assert.equal(r.status, 200);
  const detail = await call("GET", `/api/tickets/${gone.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.comments.length, 1);
  assert.ok(ids((await call("GET", "/api/tickets")).data.tickets).includes(gone.id));
  assert.equal((await call("POST", `/api/tickets/${gone.id}/restore`)).status, 409);
  assert.equal((await call("POST", `/api/tickets/${gone.id}/purge`)).status, 409, "endgültig nur aus dem Papierkorb");
  assert.deepEqual(db.prepare("SELECT action FROM ticket_trash_log WHERE ticket_id = ? ORDER BY id").all(gone.id).map((l) => l.action), ["geloescht", "wiederhergestellt"]);
});

test("Endgültig löschen: Zeile, Kinddaten und Anhangdatei weg, Protokoll bleibt", async () => {
  const up = await upload(gone.id);
  assert.equal(up.status, 201, JSON.stringify(up.data));
  const att = db.prepare("SELECT path FROM attachments WHERE ticket_id = ?").get(gone.id);
  const file = path.join(attachmentsDir(), att.path);
  assert.ok(fs.existsSync(file));
  const attId = db.prepare("SELECT id FROM attachments WHERE ticket_id = ?").get(gone.id).id;
  assert.equal((await call("DELETE", `/api/tickets/${gone.id}`)).status, 200);
  // Anhang über die eigene Kennung: auch weg, solange das Ticket im Papierkorb liegt.
  assert.equal((await call("GET", `/api/attachments/${attId}/download`)).status, 404);
  assert.equal((await call("POST", `/api/tickets/${gone.id}/purge`, { headers: TECH })).status, 403);
  const r = await call("POST", `/api/tickets/${gone.id}/purge`);
  assert.equal(r.status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE id = ?").get(gone.id).n, 0);
  for (const tbl of ["ticket_comments", "ticket_events", "attachments"]) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${tbl} WHERE ticket_id = ?`).get(gone.id).n, 0, tbl);
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_links WHERE a_id = ? OR b_id = ?").get(gone.id, gone.id).n, 0);
  assert.ok(!fs.existsSync(file), "Anhangdatei ist entfernt");
  assert.deepEqual(db.prepare("SELECT action FROM ticket_trash_log WHERE ticket_id = ? ORDER BY id").all(gone.id).map((l) => l.action), ["geloescht", "wiederhergestellt", "geloescht", "endgueltig_geloescht"]);
  assert.deepEqual((await call("GET", "/api/ticket-trash")).data.items, []);
  // Die Nummer wird nie wieder vergeben.
  const next = (await call("POST", "/api/tickets", { body: { customerId, title: "Danach" } })).data;
  assert.ok(next.number > busy.number);
});

test("Ohne „Alle Tickets sehen“: Papierkorb-Liste und -Schritte nur für sichtbare Tickets", async () => {
  const TRASH = require("../lib/ticket-trash");
  const { SYSTEM } = require("../lib/visibility");
  const PERMISSIONS = require("../lib/permissions");
  const own = (await call("POST", "/api/tickets", { body: { customerId, title: "Eigenes Ticket", assignee: "t.berg" } })).data;
  const foreign = (await call("POST", "/api/tickets", { body: { customerId, title: "Fremdes Ticket", assignee: "x.fremd" } })).data;
  for (const t of [own, foreign]) assert.equal((await call("DELETE", `/api/tickets/${t.id}`)).status, 200);
  const req = { perms: new Set(["tickets.loeschen"]) }; // Recht zum Löschen, aber ohne „Alle Tickets sehen“
  const listed = TRASH.listTrash(db, SYSTEM, { visible: (r) => PERMISSIONS.ticketVisible(req, r, "t.berg") }).map((r) => r.id);
  assert.ok(listed.includes(own.id));
  assert.ok(!listed.includes(foreign.id), "fremder Titel bleibt verborgen");
  assert.deepEqual(TRASH.listTrash(db, SYSTEM).map((r) => r.id).sort(), [own.id, foreign.id].sort(), "Vorgabe ohne Filter: alle");
  // Sicht-Riegel in server.js liest auch gelöschte Tickets (sonst wären Wiederherstellen/Endgültig fremder Tickets offen).
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.match(src, /SELECT assignee, created_by FROM tickets \/\* mit Papierkorb: Sichtprüfung auch für Papierkorb-Schritte \*\/ WHERE id = \?"\)\.get\(ticketId\);\n\s+if \(row && !PERMISSIONS\.ticketVisible/);
  assert.match(src, /TRASH\.listTrash\(db, req\.scope, \{ visible: \(r\) => PERMISSIONS\.ticketVisible\(req, r, me\) \}\)/);
  for (const t of [own, foreign]) assert.equal((await call("POST", `/api/tickets/${t.id}/restore`)).status, 200);
});

test("Nummer des endgültig gelöschten HÖCHSTEN Tickets wird nicht wieder vergeben", async () => {
  const top = (await call("POST", "/api/tickets", { body: { customerId, title: "Höchste Nummer" } })).data;
  assert.equal(top.number, db.prepare("SELECT MAX(number) AS n FROM tickets").get().n, "Vorbedingung: höchste Nummer");
  assert.equal((await call("DELETE", `/api/tickets/${top.id}`)).status, 200);
  assert.equal((await call("POST", `/api/tickets/${top.id}/purge`)).status, 200);
  const after = (await call("POST", "/api/tickets", { body: { customerId, title: "Nach dem Höchsten" } })).data;
  assert.ok(after.number > top.number, `neue Nummer ${after.number} muss über ${top.number} liegen`);
});
