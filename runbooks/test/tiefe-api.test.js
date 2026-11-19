// Tiefe-Runde runbooks-tiefe über die HTTP-Schnittstelle: Formularfelder + Uploads (R4),
// Bedingungen + Gruppe je Schritt (R8), Liste in SQL + Massenaktionen + CSV (R6), Rückkanal ins
// Ticket über die Outbox (R3, Attrappe von tickets), Erinnerungen + „Heute“ (R7).
require("@emha/stack-core/service-auth-testkit").install("runbooks", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.RUNBOOKS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "runbooks-tiefe-api-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").install("runbooks");

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const db = getDb();

// --- Attrappe tickets ------------------------------------------------------------------------------
const ticketCalls = [];
let ticketReply = () => ({ status: 200, body: { ok: true } });
const fakeTickets = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = { raw }; }
    ticketCalls.push({ method: req.method, path: req.url, headers: req.headers, body });
    const r = ticketReply(req);
    res.statusCode = r.status;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(r.body));
  });
});

let app;
let server;
let base;

function userHeaders({ username = "mmustermann", name = "Max Mustermann", groups = "admins|tool-runbooks" } = {}) {
  const enc = (v) => Buffer.from(v, "utf8").toString("latin1");
  return { "X-Authentik-Username": enc(username), "X-Authentik-Name": enc(name), "X-Authentik-Email": enc("max@example.com"), "X-Authentik-Groups": enc(groups) };
}
async function call(method, p, body, { user, raw, headers = {} } = {}) {
  const h = { ...(raw ? {} : { "content-type": "application/json" }), "X-Internal-Auth": "test", ...userHeaders(user), ...headers };
  const res = await fetch(base + p, { method, headers: h, body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body) });
  const buf = Buffer.from(await res.arrayBuffer());
  let data = buf.toString("utf8");
  try { data = JSON.parse(data); } catch { /* Text bleibt */ }
  return { status: res.status, data, headers: res.headers, buf };
}
async function callInternal(method, p, body) {
  // Dienst-Token des Absenders, den runbooks für diesen Pfad zulässt (seit vf-w3b-auth).
  const iss = /exercise|\/runs\/[^/?]+\/summary/.test(p) ? "emergency" : /\/rules|\/api\/internal\/runs(\?|$)|\/tickets\//.test(p) ? "tickets" : /offboarding|devices\/runs/.test(p) ? "doku" : "customers";
  const res = await fetch(base + p, { method, headers: require("@emha/stack-core/service-auth-testkit").headers(iss, "runbooks", { "content-type": "application/json" }), body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* Text */ }
  return { status: res.status, data };
}

before(async () => {
  await new Promise((r) => fakeTickets.listen(0, "127.0.0.1", r));
  process.env.TICKETS_URL = `http://127.0.0.1:${fakeTickets.address().port}`;
  app = createApp();
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
});
after(() => {
  server.close();
  fakeTickets.close();
});

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
let customerId;
let formTemplateId;
const CENTRAL = "central-tiefe-1";

test("Vorbereitung: Kunde mit zentraler Kennung, Vorlage mit Feldern, Bedingung und Gruppe", async () => {
  customerId = Number(db.prepare("INSERT INTO customers (name, created_at, central_id, active) VALUES ('Tiefe GmbH', ?, ?, 1)").run(Date.now(), CENTRAL).lastInsertRowid);
  const r = await call("POST", "/api/templates", {
    name: "M365-Onboarding",
    category: "Personal",
    steps: [
      { title: "Postfach klären", required: true, fields: [{ label: "Postfach nötig", type: "bool", required: true }, { label: "Lizenz", type: "select", options: ["E3", "E5"] }] },
      { title: "Postfach anlegen", required: true, condition: { step: 1, field: "postfach_noetig", equals: "ja" }, fields: [{ label: "Adresse", type: "text", required: true }] },
      { title: "Gerät übergeben", required: true, fields: [{ label: "Übergabeprotokoll", type: "file", required: true }, { label: "Übergabe am", type: "date" }] },
      { title: "Buchhaltung informieren", required: false, role_group: "Buchhaltung" },
    ],
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  formTemplateId = r.data.id;
  assert.equal(r.data.steps[1].condition.step, 1);
  assert.equal(r.data.steps[3].role_group, "Buchhaltung");
  const bad = await call("PUT", `/api/templates/${formTemplateId}`, { name: "x", steps: [{ title: "a", condition: { step: 1, field: "x", equals: "y" } }] });
  assert.equal(bad.status, 400);
});

let runId;
test("R4/R8: Durchlauf kopiert Felder; Bedingung blendet aus; Pflichtfelder blockieren „Erledigt“; Werte im Protokoll", async () => {
  const r = await call("POST", "/api/runs", { templateId: formTemplateId, customerId, subject: "Lena Neu" });
  assert.equal(r.status, 201);
  runId = r.data.id;
  const [s1, s2, s3, s4] = r.data.steps;
  assert.equal(s1.fields.length, 2);
  assert.equal(s2.hidden, true, "ohne Antwort in Schritt 1 entfällt Schritt 2");
  assert.equal(s2.conditionText, "nur wenn Schritt 1 „Postfach nötig“ = ja");
  assert.equal(r.data.progress.total, 3);

  const blocked = await call("PATCH", `/api/runs/${runId}/steps/${s1.id}`, { done: true });
  assert.equal(blocked.status, 400);
  assert.match(blocked.data.error, /Pflichtfelder fehlen: Postfach nötig/);
  const hiddenDone = await call("PATCH", `/api/runs/${runId}/steps/${s2.id}`, { done: true });
  assert.equal(hiddenDone.status, 400);
  assert.match(hiddenDone.data.error, /entfällt/);

  const badVal = await call("PATCH", `/api/runs/${runId}/steps/${s1.id}`, { values: { lizenz: "E7" } });
  assert.equal(badVal.status, 400);
  const withVal = await call("PATCH", `/api/runs/${runId}/steps/${s1.id}`, { values: { postfach_noetig: true, lizenz: "E5" } });
  assert.equal(withVal.status, 200, JSON.stringify(withVal.data));
  assert.equal(withVal.data.steps[1].hidden, false, "Ja blendet Schritt 2 ein");
  assert.equal(withVal.data.progress.total, 4);
  const done = await call("PATCH", `/api/runs/${runId}/steps/${s1.id}`, { done: true });
  assert.equal(done.status, 200, JSON.stringify(done.data));

  const events = (await call("GET", `/api/runs/${runId}/events`)).data.events;
  const ev = events.find((e) => e.action === "step_values");
  assert.ok(ev, "Werte-Änderung steht im Verlauf");
  assert.equal(ev.label, "Formularwerte geändert");
  assert.ok(s3 && s4);
});

test("R8: Gruppe je Schritt — nur Mitglieder (und Administratoren)", async () => {
  const run = (await call("GET", `/api/runs/${runId}`)).data;
  const s4 = run.steps[3];
  assert.equal(s4.roleGroup, "Buchhaltung");
  const other = await call("PATCH", `/api/runs/${runId}/steps/${s4.id}`, { done: true }, { user: { username: "tech", name: "Tech", groups: "tool-runbooks" } });
  // Ohne settings-Anbindung verweigert die Rechte-Schicht Nicht-Admins schon vorher (503) — beides
  // ist eine Ablehnung; entscheidend ist, dass nichts geschrieben wurde.
  assert.ok([403, 503].includes(other.status), String(other.status));
  assert.equal((await call("GET", `/api/runs/${runId}`)).data.steps[3].done, false);
  const admin = await call("PATCH", `/api/runs/${runId}/steps/${s4.id}`, { done: true });
  assert.equal(admin.status, 200);
});

test("R4: Datei-Upload mit Magic-Bytes-Prüfung, Download, Pflicht-Datei, Entfernen, Nachweis", async () => {
  const run = (await call("GET", `/api/runs/${runId}`)).data;
  const s3 = run.steps[2];
  const url = `/api/runs/${runId}/steps/${s3.id}/files?field=uebergabeprotokoll`;
  const fake = await call("POST", url, undefined, { raw: Buffer.from("MZ nicht wirklich ein Bild"), headers: { "content-type": "image/png", "X-Filename": encodeURIComponent("protokoll.png") } });
  assert.equal(fake.status, 400);
  assert.match(fake.data.error, /keine echte \.png/);
  const wrongField = await call("POST", `/api/runs/${runId}/steps/${s3.id}/files?field=uebergabe_am`, undefined, { raw: PNG, headers: { "content-type": "image/png", "X-Filename": "a.png" } });
  assert.equal(wrongField.status, 400);

  const up = await call("POST", url, undefined, { raw: PNG, headers: { "content-type": "image/png", "X-Filename": encodeURIComponent("Übergabe.png") } });
  assert.equal(up.status, 201, JSON.stringify(up.data));
  const file = up.data.steps[2].files[0];
  assert.equal(file.filename, "Übergabe.png");
  assert.match(file.sha256, /^[0-9a-f]{64}$/);

  const dl = await call("GET", `/api/runs/${runId}/files/${file.id}`);
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get("content-type"), "image/png");
  assert.equal(dl.headers.get("x-content-type-options"), "nosniff");
  assert.ok(dl.buf.equals(PNG));

  const done = await call("PATCH", `/api/runs/${runId}/steps/${s3.id}`, { done: true, values: { uebergabe_am: "2026-10-01" } });
  assert.equal(done.status, 200, JSON.stringify(done.data));
  const removeDone = await call("DELETE", `/api/runs/${runId}/files/${file.id}`);
  assert.equal(removeDone.status, 400, "abgehakter Schritt behält seinen Nachweis");

  const report = (await call("GET", `/api/runs/${runId}/report`)).data;
  const rs3 = report.steps[2];
  assert.deepEqual(rs3.values, [{ label: "Übergabe am", value: "01.10.2026" }]);
  assert.equal(rs3.files[0].filename, "Übergabe.png");
  assert.equal(report.steps[1].status, "offen");

  // Zweite Datei hochladen und wieder entfernen, solange der Schritt offen ist.
  await call("PATCH", `/api/runs/${runId}/steps/${s3.id}`, { done: false, reason: "Protokoll fehlt Seite 2" });
  const up2 = await call("POST", url, undefined, { raw: Buffer.from("%PDF-1.7 test"), headers: { "content-type": "application/pdf", "X-Filename": "seite2.pdf" } });
  assert.equal(up2.status, 201);
  const f2 = up2.data.steps[2].files.find((f) => f.filename === "seite2.pdf");
  const del = await call("DELETE", `/api/runs/${runId}/files/${f2.id}`);
  assert.equal(del.status, 200);
  const stored = db.prepare("SELECT path FROM run_files WHERE id = ?").get(f2.id);
  assert.equal(stored, undefined);
  const evs = (await call("GET", `/api/runs/${runId}/events`)).data.events.map((e) => e.action);
  assert.ok(evs.includes("step_file_added") && evs.includes("step_file_removed"));
});

test("R4: Abschluss schreibt Werte und Dateien (mit Prüfsumme) in den festgeschriebenen Stand", async () => {
  const run = (await call("GET", `/api/runs/${runId}`)).data;
  await call("PATCH", `/api/runs/${runId}/steps/${run.steps[1].id}`, { values: { adresse: "lena@tiefe.example" } });
  await call("PATCH", `/api/runs/${runId}/steps/${run.steps[1].id}`, { done: true });
  const fin = await call("PATCH", `/api/runs/${runId}/steps/${run.steps[2].id}`, { done: true });
  assert.equal(fin.data.status, "erledigt", JSON.stringify(fin.data.progress));
  const row = db.prepare("SELECT after_json FROM audit_log WHERE run_id = ? AND action = 'run_completed' ORDER BY id DESC LIMIT 1").get(runId);
  const snap = JSON.parse(row.after_json).snapshot;
  assert.deepEqual(snap.steps[0].values, [{ label: "Postfach nötig", value: "Ja" }, { label: "Lizenz", value: "E5" }]);
  assert.match(snap.steps[2].values[0].value, /Übergabe\.png \(SHA-256 [0-9a-f]{64}\)/);
});

test("R6: Liste seitenweise in SQL (total/hasMore), Sortierung, Status „aktiv“", async () => {
  const tpl = (await call("POST", "/api/templates", { name: "Liste", steps: [{ title: "a" }] })).data;
  for (let i = 0; i < 7; i++) {
    await call("POST", "/api/runs", { templateId: tpl.id, customerId, subject: `Seite ${i}`, dueAt: Date.now() + (i + 1) * 86400000 });
  }
  const p1 = (await call("GET", `/api/runs?templateId=${tpl.id}&limit=3&sort=due`)).data;
  assert.equal(p1.total, 7);
  assert.equal(p1.runs.length, 3);
  assert.equal(p1.hasMore, true);
  assert.deepEqual(p1.runs.map((r) => r.subject), ["Seite 0", "Seite 1", "Seite 2"]);
  const p3 = (await call("GET", `/api/runs?templateId=${tpl.id}&limit=3&offset=6&sort=due`)).data;
  assert.equal(p3.runs.length, 1);
  assert.equal(p3.hasMore, false);
  const desc = (await call("GET", `/api/runs?templateId=${tpl.id}&limit=1&sort=due&dir=desc`)).data;
  assert.equal(desc.runs[0].subject, "Seite 6");
  const aktiv = (await call("GET", "/api/runs?status=aktiv&limit=200")).data;
  assert.ok(aktiv.runs.every((r) => r.status === "offen" || r.status === "in_arbeit"));
  assert.equal((await call("GET", "/api/runs?q=100%25")).data.total, 0, "% ist kein Platzhalter");
});

test("R6: CSV-Export mit Filtern, BOM, Semikolon und Formelschutz", async () => {
  const tpl = (await call("POST", "/api/templates", { name: "=Formel", steps: [{ title: "a", estimate_minutes: 30 }] })).data;
  await call("POST", "/api/runs", { templateId: tpl.id, customerId, subject: "+49 Telefon" });
  const r = await call("GET", `/api/runs/export.csv?templateId=${tpl.id}`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /text\/csv/);
  assert.match(r.headers.get("content-disposition"), /attachment; filename="durchlaeufe-\d{4}-\d{2}-\d{2}\.csv"/);
  assert.equal(r.buf[0], 0xef, "UTF-8-BOM für Excel");
  const lines = r.buf.toString("utf8").replace(/^﻿/, "").trim().split("\r\n");
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^ID;Titel;Kunde;/);
  assert.match(lines[1], /;'=Formel – \+49 Telefon;/, "Titel beginnt mit = → Hochkomma davor");
  assert.match(lines[1], /;'=Formel;1;offen;nein;/);
  assert.match(lines[1], /;0 von 1;30;von Hand;/);
});

test("R6: Massenaktionen — zuweisen, Frist, abbrechen mit Grund; Protokoll je Durchlauf", async () => {
  const tpl = (await call("POST", "/api/templates", { name: "Masse", steps: [{ title: "a" }] })).data;
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await call("POST", "/api/runs", { templateId: tpl.id, customerId, subject: `M${i}` })).data.id);
  const assign = await call("POST", "/api/runs/bulk", { ids, action: "assign", assignee: "skeller" });
  assert.equal(assign.status, 200);
  assert.equal(assign.data.changed, 3);
  const due = Date.UTC(2026, 11, 24, 12);
  const setDue = await call("POST", "/api/runs/bulk", { ids: ids.slice(0, 2), action: "due", dueAt: due });
  assert.equal(setDue.data.changed, 2);
  assert.equal((await call("GET", `/api/runs/${ids[0]}`)).data.dueAt, due);
  const noReason = await call("POST", "/api/runs/bulk", { ids, action: "cancel", reason: "" });
  assert.equal(noReason.status, 400);
  const cancel = await call("POST", "/api/runs/bulk", { ids: [...ids, 999999], action: "cancel", reason: "Kunde hat abgesagt" });
  assert.equal(cancel.data.changed, 3);
  assert.deepEqual(cancel.data.results.find((r) => r.id === 999999), { id: 999999, ok: false, error: "Nicht gefunden" });
  const ev = (await call("GET", `/api/runs/${ids[1]}/events`)).data.events.find((e) => e.action === "run_cancelled");
  assert.equal(ev.reason, "Kunde hat abgesagt");
  const again = await call("POST", "/api/runs/bulk", { ids: [ids[0]], action: "cancel", reason: "nochmal abbrechen" });
  assert.equal(again.data.changed, 0, "schon abgebrochen = unverändert");
});

test("R6: Übersicht rechnet in SQL und begrenzt die Listen; ohne Anmeldenamen gehören keine offenen Durchläufe „mir“", async () => {
  const dash = (await call("GET", "/api/dashboard")).data;
  assert.equal(typeof dash.overdueTotal, "number");
  assert.equal(typeof dash.mineTotal, "number");
  assert.ok(dash.byAssignee.some((a) => a.assignee === "" && a.assigneeName === "Nicht zugewiesen"));
  const anon = (await call("GET", "/api/dashboard", undefined, { user: { username: "", name: "", groups: "admins" } })).data;
  assert.equal(anon.mine.length, 0);
});

let ticketRunId;
test("R3: Start aus dem Ticket übernimmt Zuständigen, Frist, Gerät und die Abschluss-Option", async () => {
  const tpl = (await call("POST", "/api/templates", { name: "Offboarding", steps: [{ title: "Konto sperren" }, { title: "Gerät zurück" }] })).data;
  const dueAt = Date.UTC(2026, 10, 3, 16);
  const r = await callInternal("POST", "/api/internal/runs", {
    templateId: tpl.id, customerCentralId: CENTRAL, requestedBy: "a.schmidt", ticketStatusOnComplete: "geloest",
    ticket: { id: 77, number: "T-0077", title: "Offboarding Meier", url: "https://tickets.example/#/tickets/77", assignee: "skeller", dueAt, device: { key: "g12", name: "NB-Meier" } },
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  ticketRunId = r.data.runId;
  const run = (await call("GET", `/api/runs/${ticketRunId}`)).data;
  assert.equal(run.assignee, "skeller");
  assert.equal(run.dueAt, dueAt);
  assert.equal(run.deviceKey, "g12");
  assert.equal(run.deviceName, "NB-Meier");
  assert.equal(run.ticketStatusOnComplete, "geloest");
  assert.equal(run.ticketId, 77);
  const bad = await callInternal("POST", "/api/internal/runs", {
    templateId: tpl.id, customerCentralId: CENTRAL, ticketStatusOnComplete: "loeschen",
    ticket: { id: 78, url: "https://tickets.example/#/tickets/78", dueAt: "kein Datum", device: { key: "../x", name: "x" } },
  });
  assert.equal(bad.status, 201, "Ungültiges fällt still weg, blockiert den Start nicht");
  const badRun = (await call("GET", `/api/runs/${bad.data.runId}`)).data;
  assert.equal(badRun.dueAt, null);
  assert.equal(badRun.deviceKey, "");
  assert.equal(badRun.ticketStatusOnComplete, "");
});

test("R3: Beginn und Abschluss melden sich als Kommentar im Ticket (Outbox, Secret, Status-Option)", async () => {
  ticketCalls.length = 0;
  const run = (await call("GET", `/api/runs/${ticketRunId}`)).data;
  await call("PATCH", `/api/runs/${ticketRunId}/steps/${run.steps[0].id}`, { done: true });
  await call("PATCH", `/api/runs/${ticketRunId}/steps/${run.steps[1].id}`, { done: true });
  await app.flushTicketOutbox(Date.now() + 1000);
  const notes = ticketCalls.filter((c) => c.path === "/api/internal/tickets/77/runbook-note");
  assert.deepEqual(notes.map((c) => c.body.kind), ["started", "completed"]);
  assert.match(String(notes[0].headers["X-Service-Token"] || notes[0].headers["x-service-token"] || ""), /^v1\./);
  assert.equal(notes[1].body.setStatus, "geloest");
  assert.match(notes[1].body.text, /Durchlauf abgeschlossen/);
  assert.match(notes[1].body.text, /2 von 2/);
  assert.match(notes[1].body.url, /\/#\/runs\/\d+\?customer=central-tiefe-1$/);
  assert.ok(notes[0].body.key && notes[0].body.key !== notes[1].body.key);
  const report = (await call("GET", `/api/runs/${ticketRunId}/report`)).data;
  assert.deepEqual(report.ticketFeedback.map((f) => f.state), ["zugestellt", "zugestellt"]);
  // Nochmal flushen schickt nichts doppelt.
  await app.flushTicketOutbox(Date.now() + 1000);
  assert.equal(ticketCalls.filter((c) => c.path === "/api/internal/tickets/77/runbook-note").length, 2);
});

test("R3: Abbruch meldet mit Begründung; Fehler werden wiederholt, 410 beendet endgültig", async () => {
  const tpl = (await call("POST", "/api/templates", { name: "Abbruch", steps: [{ title: "a" }] })).data;
  const r = await callInternal("POST", "/api/internal/runs", { templateId: tpl.id, customerCentralId: CENTRAL, ticket: { id: 88, url: "https://tickets.example/#/tickets/88" } });
  ticketCalls.length = 0;
  ticketReply = () => ({ status: 500, body: { error: "kaputt" } });
  const c = await call("PATCH", `/api/runs/${r.data.runId}`, { status: "abgebrochen", reason: "Mitarbeiter bleibt doch" });
  assert.equal(c.status, 200);
  const now = Date.now() + 1000;
  await app.flushTicketOutbox(now);
  let row = db.prepare("SELECT * FROM ticket_outbox WHERE run_id = ?").get(r.data.runId);
  assert.equal(row.delivered_at, null);
  assert.equal(row.attempts, 1);
  assert.ok(row.next_attempt_at > now, "nächster Versuch später");
  const cancelNote = ticketCalls.find((x) => x.path === "/api/internal/tickets/88/runbook-note");
  assert.equal(cancelNote.body.kind, "cancelled");
  assert.match(cancelNote.body.text, /Begründung: Mitarbeiter bleibt doch/);
  ticketReply = () => ({ status: 410, body: { error: "Ticket nicht gefunden" } });
  await app.flushTicketOutbox(row.next_attempt_at + 1);
  row = db.prepare("SELECT * FROM ticket_outbox WHERE run_id = ?").get(r.data.runId);
  assert.ok(row.failed_at, "410 = endgültig fehlgeschlagen");
  const report = (await call("GET", `/api/runs/${r.data.runId}/report`)).data;
  assert.equal(report.ticketFeedback[0].state, "fehlgeschlagen");
  ticketReply = () => ({ status: 200, body: { ok: true } });
});

test("R3: verknüpfte Durchläufe fürs Ticket mit Status, Frist und Zuständigem", async () => {
  const r = await callInternal("GET", "/api/internal/tickets/77/runs");
  assert.equal(r.status, 200);
  assert.equal(r.data.runs.length, 1);
  assert.equal(r.data.runs[0].status, "erledigt");
  assert.equal(r.data.runs[0].assigneeName, "skeller");
  assert.equal(r.data.runs[0].ticketStatusOnComplete, "geloest");
});

test("R7: Erinnerungen je Frist einmal (morgen fällig/überfällig), neue Frist = neue Erinnerung; „Heute“ bekommt dueAt", async () => {
  const tpl = (await call("POST", "/api/templates", { name: "Erinnern", steps: [{ title: "a" }] })).data;
  const now = Date.now();
  const soon = (await call("POST", "/api/runs", { templateId: tpl.id, customerId, subject: "bald", assignee: "skeller", dueAt: now + 3 * 3600000 })).data;
  const late = (await call("POST", "/api/runs", { templateId: tpl.id, subject: "spät", dueAt: now - 3600000 })).data;
  const sent = [];
  const reminders = require("../lib/reminders");
  const runUrl = (id) => `https://runbooks.example/#/runs/${id}`;
  await reminders.sendReminders(db, { now, notify: async (p) => sent.push(p), runUrl });
  const mine = sent.filter((p) => [soon.id, late.id].some((id) => p.url.endsWith(`/${id}`)));
  assert.equal(mine.length, 2);
  const soonMail = mine.find((p) => p.url.endsWith(`/${soon.id}`));
  assert.equal(soonMail.event, "runbooks.run_due");
  assert.deepEqual(soonMail.recipients, { users: ["skeller"] });
  assert.match(soonMail.subject, /fällig am/);
  const lateMail = mine.find((p) => p.url.endsWith(`/${late.id}`));
  assert.deepEqual(lateMail.recipients, { groups: ["tool-runbooks"] });
  assert.match(lateMail.subject, /überfällig/);
  sent.length = 0;
  await reminders.sendReminders(db, { now: now + 60000, notify: async (p) => sent.push(p), runUrl });
  assert.equal(sent.filter((p) => p.url.endsWith(`/${soon.id}`)).length, 0, "nicht doppelt");
  await call("PATCH", `/api/runs/${soon.id}`, { dueAt: now + 5 * 3600000 });
  await reminders.sendReminders(db, { now: now + 120000, notify: async (p) => sent.push(p), runUrl });
  assert.equal(sent.filter((p) => p.url.endsWith(`/${soon.id}`)).length, 1, "verschobene Frist erinnert neu");
  // Ohne settings-Anbindung schickt der Job nichts (und wirft nicht).
  assert.deepEqual(await app.sendReminders(now), { sent: 0 });

  const att = (await callInternal("GET", "/api/internal/attention")).data.items;
  const item = att.find((i) => i.id === `runbooks:run-due-${soon.id}`);
  assert.ok(item, "fällig in < 24 h erscheint in „Heute“");
  assert.equal(item.severity, "info");
  assert.equal(item.dueAt, new Date(now + 5 * 3600000).toISOString());
});

test("Review: Pflichtwert eines erledigten Schritts lässt sich nicht leeren; unbekannte Sortierung 400; PDF inline ohne Sandbox-CSP", async () => {
  const tpl = (await call("POST", "/api/templates", { name: "Review", steps: [{ title: "a", fields: [{ label: "SN", type: "text", required: true }, { label: "Beleg", type: "file" }] }, { title: "b" }] })).data;
  const run = (await call("POST", "/api/runs", { templateId: tpl.id, customerId })).data;
  const s = run.steps[0];
  await call("PATCH", `/api/runs/${run.id}/steps/${s.id}`, { values: { sn: "X1" } });
  assert.equal((await call("PATCH", `/api/runs/${run.id}/steps/${s.id}`, { done: true })).status, 200);
  const clear = await call("PATCH", `/api/runs/${run.id}/steps/${s.id}`, { values: { sn: "" } });
  assert.equal(clear.status, 400);
  assert.match(clear.data.error, /Pflichtfelder fehlen: SN/);
  assert.equal((await call("PATCH", `/api/runs/${run.id}/steps/${s.id}`, { values: { sn: "X2" } })).status, 200, "Ändern bleibt erlaubt");

  for (const sort of ["constructor", "__proto__"]) {
    assert.equal((await call("GET", `/api/runs?sort=${sort}`)).status, 400, sort);
    assert.equal((await call("GET", `/api/runs/export.csv?sort=${sort}`)).status, 400, sort);
  }

  await call("PATCH", `/api/runs/${run.id}/steps/${s.id}`, { done: false, reason: "Beleg fehlt noch" });
  const up = await call("POST", `/api/runs/${run.id}/steps/${s.id}/files?field=beleg`, undefined, { raw: Buffer.from("%PDF-1.7 beleg"), headers: { "content-type": "application/pdf", "X-Filename": "beleg.pdf" } });
  assert.equal(up.status, 201);
  const f = up.data.steps[0].files[0];
  const dl = await call("GET", `/api/runs/${run.id}/files/${f.id}`);
  assert.equal(dl.headers.get("content-security-policy"), null, "Chrome zeigt PDF unter sandbox nicht");
  assert.equal(dl.headers.get("x-content-type-options"), "nosniff");
  assert.match(dl.headers.get("content-disposition"), /^inline;/);
});

test("Rechte: neue Routen stehen in der Regeltabelle", () => {
  const { RULES } = require("../lib/permissions");
  const rule = (m, p) => RULES.filter(([mm, pp]) => mm.test(m) && pp.test(p)).map((r) => r[2]);
  assert.deepEqual(rule("POST", "/api/runs/bulk"), ["runbooks.ausfuehren"]);
  assert.deepEqual(rule("POST", "/api/runs/4/steps/9/files"), ["runbooks.ausfuehren"]);
  assert.deepEqual(rule("DELETE", "/api/runs/4/files/2"), ["runbooks.ausfuehren"]);
  assert.deepEqual(rule("GET", "/api/runs/export.csv"), []);
});
