// emergency-tiefe über HTTP: Einstufung/Meldepflichten, Alarmierung, BIA, Übungen (mit
// runbooks-Attrappe), Vorfall-Schnittstelle für doku (Fristen-Uhr, Meldeprotokoll), Attention mit
// dueAt, Freigabe-Snapshot, Portal (Gültigkeit abgelaufen, Alarmierungsstufen), PDF.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("emergency", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.EMERGENCY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "emergency-tiefe-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").install("emergency");
process.env.PORTAL_CONTEXT_SECRET = "portal-context-secret";

// runbooks-Attrappe: Vorlagen, Durchlauf anlegen, Stand abfragen.
const runbooksCalls = [];
const fakeRunbooks = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    runbooksCalls.push({ method: req.method, url: req.url, auth: req.headers["x-service-token"], body: body ? JSON.parse(body) : null });
    res.setHeader("content-type", "application/json");
    if (!require("@emha/stack-core/service-auth-testkit").accepts(req)) return res.writeHead(404).end("{}");
    if (req.url === "/api/internal/exercise-templates") return res.end(JSON.stringify({ templates: [{ id: 7, name: "Notfallübung Ransomware" }] }));
    if (req.url === "/api/internal/exercise-runs") return res.writeHead(201).end(JSON.stringify({ runId: 55, url: "https://runbooks.example/#/runs/55", status: "offen", progress: 0 }));
    if (req.url === "/api/internal/runs/55/summary?customer=" + encodeURIComponent(CENTRAL_A)) return res.end(JSON.stringify({ id: 55, status: "erledigt", progress: 100, url: "https://runbooks.example/#/runs/55" }));
    res.writeHead(404).end("{}");
  });
});

let server;
let base;
let db;
let idA;
let idB;
const CENTRAL_A = "aaaaaaaa-0000-0000-0000-000000000001";
const CENTRAL_B = "bbbbbbbb-0000-0000-0000-000000000002";
const STAFF = {
  "X-Internal-Auth": "test",
  "X-Authentik-Username": "tester",
  "X-Authentik-Name": "Tina Tester",
  "X-Authentik-Groups": "admins|tool-emergency",
};
const CONSOLE = require("@emha/stack-core/service-auth-testkit").headers("customers", "emergency"); // Dienst-Token (vf-w3b-auth)
// Review: eigenes Geheimnis nur doku ↔ emergency; wer handelt, steht im Kopf X-Doku-Actor.
const DOKU = require("@emha/stack-core/service-auth-testkit").headers("doku", "emergency", { "X-Doku-Actor": encodeURIComponent("Max Technik") }); // Dienst-Token (vf-w3b-auth)

async function call(method, urlPath, { body, headers = STAFF } = {}) {
  const res = await fetch(base + urlPath, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const buf = Buffer.from(await res.arrayBuffer());
  let data = null;
  try { data = JSON.parse(buf.toString("utf8")); } catch { data = null; }
  return { status: res.status, data, buf };
}

before(async () => {
  fakeRunbooks.listen(0);
  await new Promise((r) => fakeRunbooks.once("listening", r));
  process.env.RUNBOOKS_URL = `http://127.0.0.1:${fakeRunbooks.address().port}`;
  // server.js liest RUNBOOKS_URL beim Laden — deshalb erst jetzt.
  const { createApp } = require("../server");
  db = require("../lib/db").getDb();
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  const ins = db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, ?, 1, ?)");
  idA = Number(ins.run("Alpha GmbH", CENTRAL_A, "K-1", Date.now()).lastInsertRowid);
  idB = Number(ins.run("Beta GmbH", CENTRAL_B, "K-2", Date.now()).lastInsertRowid);
  for (const id of [idA, idB]) db.prepare("INSERT INTO handbook_meta (customer_id) VALUES (?)").run(id);
});
after(() => {
  server.close();
  fakeRunbooks.close();
});

test("Einstufung: speichern, Aufsicht aus dem Bundesland, Validierung lehnt ab, Protokoll mit Alt/Neu", async () => {
  const bad = await call("PUT", `/api/customers/${idA}/profile`, { body: { nis2_class: "sehr_wichtig" } });
  assert.equal(bad.status, 400);
  const badPhone = await call("PUT", `/api/customers/${idA}/profile`, { body: { insurance_hotline: "abc" } });
  assert.equal(badPhone.status, 400);
  const ok = await call("PUT", `/api/customers/${idA}/profile`, {
    body: { nis2_class: "wichtig", kritis: false, dpa_state: "BW", insurer: "Muster Cyber AG", insurance_policy: "MC-1", insurance_hotline: "0800 5550100", insurance_deadline_hours: 48 },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.summary.nis2Label, "wichtige Einrichtung");
  assert.match(ok.data.summary.dpaName, /Baden-Württemberg/);
  assert.equal(ok.data.customMatrix, false, "ohne eigene Matrix gilt der Standard");
  assert.ok(ok.data.matrix.find((d) => d.key === "nis2_early").applies);
  const rev = (await call("GET", `/api/customers/${idA}/revisions`)).data.revisions[0];
  assert.equal(rev.entity, "profile");
  assert.equal(rev.after.nis2_class, "wichtig");
});

test("Meldepflichten: Standard übernehmen ist idempotent, eigene Pflicht, Deaktivieren", async () => {
  const first = await call("POST", `/api/customers/${idA}/duties/from-standard`, { body: {} });
  assert.equal(first.status, 201);
  assert.equal(first.data.created, 8);
  assert.equal(first.data.customMatrix, true);
  const again = await call("POST", `/api/customers/${idA}/duties/from-standard`, { body: {} });
  assert.equal(again.status, 200);
  assert.equal(again.data.created, 0);
  const own = await call("POST", `/api/customers/${idA}/duties`, { body: { label: "Kammer informieren", trigger: "personal_data", deadline_hours: 96 } });
  assert.equal(own.status, 201);
  const ownRow = own.data.duties.find((d) => d.label === "Kammer informieren");
  assert.match(ownRow.key, /^eigene-/);
  const bank = own.data.duties.find((d) => d.key === "bank");
  const off = await call("PUT", `/api/customers/${idA}/duties/${bank.id}`, { body: { ...bank, trigger: bank.trigger_kind, active: false } });
  assert.equal(off.status, 200);
  assert.equal(off.data.matrix.some((d) => d.key === "bank"), false, "deaktivierte Pflicht fehlt in der Matrix");
  assert.equal((await call("PUT", `/api/customers/${idB}/duties/${bank.id}`, { body: { label: "x" } })).status, 404, "fremder Kunde → 404");
});

test("Alarmierung: Vorlage idempotent, Kette nur aus eigenen Kontakten, Erreichbarkeit", async () => {
  const kA = (await call("POST", `/api/customers/${idA}/contacts`, { body: { role: "Systemhaus Bereitschaft", name: "Hotline", phone: "0800 1111111", availability: "24/7" } })).data.id;
  const kA2 = (await call("POST", `/api/customers/${idA}/contacts`, { body: { role: "Geschäftsführung", name: "Frau Chefin", phone: "0731 222" } })).data.id;
  const kB = (await call("POST", `/api/customers/${idB}/contacts`, { body: { role: "GF", name: "Fremd", phone: "0731 999" } })).data.id;
  const t = await call("POST", `/api/customers/${idA}/alarm/from-template`, { body: {} });
  assert.equal(t.status, 201);
  assert.equal(t.data.created, 3);
  assert.equal((await call("POST", `/api/customers/${idA}/alarm/from-template`, { body: {} })).data.created, 0);
  const foreign = await call("PUT", `/api/customers/${idA}/alarm/notfall`, { body: { criteria: "x", chain: [{ contactId: kB }] } });
  assert.equal(foreign.status, 400);
  assert.equal((await call("PUT", `/api/customers/${idA}/alarm/katastrophe`, { body: {} })).status, 404);
  const ok = await call("PUT", `/api/customers/${idA}/alarm/notfall`, {
    body: { criteria: "Kernprozess steht", decided_by: "Geschäftsführung", actions: "Karte abarbeiten", chain: [{ contactId: kA, reachMinutes: 15 }, { contactId: kA2, note: "auch nachts" }] },
  });
  assert.equal(ok.status, 200);
  const notfall = ok.data.levels.find((l) => l.level === "notfall");
  assert.deepEqual(notfall.chain.map((c) => [c.name, c.reachMinutes, c.availability]), [["Hotline", 15, "24/7"], ["Frau Chefin", null, ""]]);
  // Kontakt löschen nimmt ihn aus der Kette.
  await call("DELETE", `/api/customers/${idA}/contacts/${kA2}`);
  const after = (await call("GET", `/api/customers/${idA}/alarm`)).data.levels.find((l) => l.level === "notfall");
  assert.equal(after.chain.length, 1);
});

test("Geschäftsprozesse: nur eigene Systeme, BIA-Warnung, Vorschlag, Vollständigkeit", async () => {
  const sFw = (await call("POST", `/api/customers/${idA}/systems`, { body: { name: "Firewall", criticality: "hoch", rto_hours: 4, recovery_steps: "a" } })).data.id;
  const sFs = (await call("POST", `/api/customers/${idA}/systems`, { body: { name: "Fileserver", criticality: "hoch", rto_hours: 24, rpo_hours: 24, backup_interval_hours: 48 } })).data.id;
  const sB = (await call("POST", `/api/customers/${idB}/systems`, { body: { name: "Fremd" } })).data.id;
  assert.equal((await call("POST", `/api/customers/${idA}/systems`, { body: { name: "X", backup_interval_hours: -1 } })).status, 400);
  assert.equal((await call("POST", `/api/customers/${idA}/processes`, { body: { name: "P", systemIds: [sB] } })).status, 400, "fremdes System");
  assert.equal((await call("POST", `/api/customers/${idA}/processes`, { body: { name: "P", impact_finance: 5 } })).status, 400, "Schadensstufe 1–4");
  const p = await call("POST", `/api/customers/${idA}/processes`, { body: { name: "Auftragsannahme", criticality: "hoch", mtpd_hours: 8, rpo_target_hours: 12, systemIds: [sFs, sFw], impact_finance: 3 } });
  assert.equal(p.status, 201);
  const codes = p.data.findings.map((f) => f.code).sort();
  assert.deepEqual(codes, ["backup_over_rpo", "rto_over_mtpd"]);
  assert.equal(p.data.processes[0].systemIds.length, 2);
  assert.deepEqual(p.data.suggestion.ids.slice(0, 2).sort(), [sFs, sFw].sort());
  const comp = (await call("GET", `/api/customers/${idA}/completeness`)).data;
  assert.equal(comp.items.find((i) => i.key === "bia_process").ok, true);
  assert.equal(comp.items.find((i) => i.key === "bia_consistent").ok, false);
  // Systeme-Reiter bekommt die Befunde je System über /processes; Beheben → keine Warnung mehr.
  await call("PUT", `/api/customers/${idA}/systems/${sFs}`, { body: { name: "Fileserver", criticality: "hoch", rto_hours: 6, rpo_hours: 24, backup_interval_hours: 12 } });
  const fixed = (await call("GET", `/api/customers/${idA}/processes`)).data;
  assert.equal(fixed.findings.filter((f) => f.severity === "warn").length, 0);
  // System löschen löst die Verknüpfung.
  await call("DELETE", `/api/customers/${idA}/systems/${sFw}`);
  assert.deepEqual((await call("GET", `/api/customers/${idA}/processes`)).data.processes[0].systemIds, [sFs]);
});

test("Übungen: planen, durchführen, runbooks-Durchlauf starten und Stand nachziehen", async () => {
  const bad = await call("POST", `/api/customers/${idA}/exercises`, { body: { title: "x", kind: "tabletop" } });
  assert.equal(bad.status, 400, "ohne Datum");
  const noResult = await call("POST", `/api/customers/${idA}/exercises`, { body: { title: "x", planned_on: "2026-12-01", result: "erfolgreich" } });
  assert.equal(noResult.status, 400, "Ergebnis nur mit Durchführung");
  const created = await call("POST", `/api/customers/${idA}/exercises`, { body: { title: "Ransomware-Planspiel", kind: "tabletop", planned_on: "2026-12-01" } });
  assert.equal(created.status, 201);
  assert.equal(created.data.status.state, "never");
  assert.equal(created.data.runbooksAvailable, true);
  const ex = created.data.exercises[0];
  const tpl = await call("GET", "/api/exercise-templates");
  assert.deepEqual(tpl.data.templates.map((t) => t.name), ["Notfallübung Ransomware"]);
  const started = await call("POST", `/api/customers/${idA}/exercises/${ex.id}/run`, { body: { templateId: 7 } });
  assert.equal(started.status, 201);
  const sent = runbooksCalls.find((c) => c.url === "/api/internal/exercise-runs");
  assert.match(String(sent.auth), /^v1\./);
  assert.equal(sent.body.customerCentralId, CENTRAL_A);
  assert.match(sent.body.exerciseUrl, /customer=aaaaaaaa/);
  // Stand wurde beim Anlegen mitgeliefert (offen) und wird beim nächsten Laden nachgezogen.
  db.prepare("UPDATE exercises SET run_checked_at = 0 WHERE id = ?").run(ex.id);
  const list = await call("GET", `/api/customers/${idA}/exercises`);
  const row = list.data.exercises.find((e) => e.id === ex.id);
  assert.equal(row.run_id, 55);
  assert.equal(row.run_status, "erledigt");
  assert.equal((await call("POST", `/api/customers/${idA}/exercises/${ex.id}/run`, { body: { templateId: 7 } })).status, 409, "nur ein Durchlauf je Übung");
  const today = new Date().toISOString().slice(0, 10);
  const done = await call("PUT", `/api/customers/${idA}/exercises/${ex.id}`, { body: { ...row, performed_on: today, result: "maengel", participants: "GF, IT", measures: "Offline-Backup prüfen", measures_due: "2026-12-31" } });
  assert.equal(done.status, 200);
  assert.equal(done.data.status.state, "ok");
  assert.equal(done.data.status.openMeasures.length, 1);
  const comp = (await call("GET", `/api/customers/${idA}/completeness`)).data;
  assert.equal(comp.items.find((i) => i.key === "exercise_recent").ok, true);
});

test("doku-Schnittstelle: Vorfall anmelden, Fristen-Uhr, Kenntnisnahme ändern, Meldeprotokoll", async () => {
  const pathA = `/api/internal/customers/${CENTRAL_A}/incidents/doku/41`;
  assert.equal((await call("POST", pathA, { headers: { "X-Internal-Auth": "falsch" }, body: { openedAt: Date.now() } })).status, 404);
  assert.equal((await call("GET", pathA, { headers: STAFF })).status, 404, "App-Geheimnis öffnet den Weg nicht");
  assert.equal((await call("POST", pathA, { headers: CONSOLE, body: { openedAt: Date.now() } })).status, 404, "CUSTOMERS_INTERNAL_SECRET öffnet den Weg nicht mehr");
  assert.equal((await call("POST", `/api/internal/customers/unbekannt/incidents/doku/41`, { headers: DOKU, body: { openedAt: Date.now() } })).status, 404);
  assert.equal((await call("POST", `/api/internal/customers/${CENTRAL_A}/incidents/fremd/41`, { headers: DOKU, body: { openedAt: Date.now() } })).status, 404);
  assert.equal((await call("GET", pathA, { headers: DOKU })).status, 404, "noch nicht angemeldet");
  const opened = Date.now() - 2 * 3600 * 1000;
  const reg = await call("POST", pathA, { headers: DOKU, body: { title: "Vorfall #41: PC-07", url: "https://doku.example/#/rmm/vorfaelle/41", openedAt: opened, actor: "Max Technik" } });
  assert.equal(reg.status, 201);
  assert.equal(reg.data.incident.awareAt, opened);
  assert.match(reg.data.disclaimer, /keine Rechtsberatung/);
  const keys = reg.data.clock.rows.map((r) => r.key);
  assert.ok(keys.includes("nis2_early"), "Alpha ist NIS2-Einrichtung");
  assert.ok(keys.includes("insurance"), "Versicherung hinterlegt");
  assert.ok(!keys.includes("bank"), "Bank ist deaktiviert");
  assert.equal(reg.data.clock.rows.find((r) => r.key === "insurance").dueAt, opened + 48 * 3600 * 1000);
  // Zweites Anmelden ist idempotent.
  assert.equal((await call("POST", pathA, { headers: DOKU, body: { openedAt: Date.now() } })).status, 200);
  // Andere Kundenkennung sieht den Vorfall nicht.
  assert.equal((await call("GET", `/api/internal/customers/${CENTRAL_B}/incidents/doku/41`, { headers: DOKU })).status, 404);
  assert.equal((await call("POST", `/api/internal/customers/${CENTRAL_B}/incidents/doku/41`, { headers: DOKU, body: { openedAt: Date.now() } })).status, 409);

  const future = await call("PUT", pathA, { headers: DOKU, body: { awareAt: Date.now() + 3 * 86400000 } });
  assert.equal(future.status, 400, "Kenntnisnahme nicht in der Zukunft");
  const aware = opened - 20 * 3600 * 1000;
  const upd = await call("PUT", pathA, { headers: DOKU, body: { awareAt: new Date(aware).toISOString(), personalData: "ja", significant: "ja", actor: "Gefälscht" } });
  assert.equal(upd.status, 200);
  assert.equal(upd.data.incident.awareAt, aware);
  assert.equal(upd.data.incident.awareSetBy, "über Dokumentation: Max Technik", "Name nur aus dem geprüften Kopf, gekennzeichnet");
  const early = upd.data.clock.rows.find((r) => r.key === "nis2_early");
  assert.equal(early.state, "offen");
  assert.ok(early.remainingMs < 3 * 3600 * 1000);

  const noRecipient = await call("POST", `${pathA}/notifications`, { headers: DOKU, body: { dutyKey: "nis2_early", reportedAt: Date.now() } });
  assert.equal(noRecipient.status, 400);
  const noReason = await call("POST", `${pathA}/notifications`, { headers: DOKU, body: { dutyKey: "dsgvo34", outcome: "nicht_erforderlich", reportedAt: Date.now() } });
  assert.equal(noReason.status, 400, "„nicht erforderlich“ nur mit Begründung");
  assert.equal((await call("POST", `${pathA}/notifications`, { headers: DOKU, body: { dutyKey: "gibtsnicht", recipient: "x", reportedAt: Date.now() } })).status, 400);
  const logged = await call("POST", `${pathA}/notifications`, {
    headers: DOKU,
    body: { dutyKey: "nis2_early", recipient: "BSI", channel: "BSI-Meldeportal", reference: "BSI-2026-0815", reportedAt: Date.now(), actor: "Max Technik" },
  });
  assert.equal(logged.status, 201);
  assert.equal(logged.data.clock.rows.find((r) => r.key === "nis2_early").state, "gemeldet");
  assert.equal(logged.data.log[0].reference, "BSI-2026-0815");
  assert.equal(logged.data.log[0].createdBy, "über Dokumentation: Max Technik");
  assert.equal(logged.data.log[0].reportedBy, "Max Technik");
  assert.equal(logged.data.log[0].dutyLabel, "Frühe Erstmeldung an das BSI");
  const rev = (await call("GET", `/api/customers/${idA}/revisions`)).data.revisions[0];
  assert.equal(rev.actor, "über Dokumentation: Max Technik");
  assert.match(rev.summary, /gemeldet an BSI .*Az\. BSI-2026-0815/);
});

test("Attention: Meldefristen (kind frist, dueAt) und Übung (kind pruefung); erledigte Fristen verschwinden", async () => {
  const r = await call("GET", "/api/internal/attention", { headers: CONSOLE });
  assert.equal(r.status, 200);
  const frist = r.data.items.filter((i) => i.kind === "frist");
  assert.ok(frist.length >= 3);
  assert.ok(frist.every((i) => i.customer.id === CENTRAL_A && i.dueAt && i.actions.length === 2));
  assert.equal(frist.some((i) => i.id.endsWith("-nis2_early")), false, "gemeldet → kein Eintrag mehr");
  const dsgvo = frist.find((i) => i.id.endsWith("-dsgvo33"));
  assert.equal(dsgvo.object.url, "https://doku.example/#/rmm/vorfaelle/41");
  const dsgvo34 = frist.find((i) => i.id.endsWith("-dsgvo34"));
  assert.equal(dsgvo34, undefined, "Art. 34 bei „ja“ (Risiko offen) ist eine Prüffrage ohne Frist, kein Eintrag");
  // Review: kein festes 45-Tage-Fenster — ein alter Vorfall mit offener Frist bleibt in „Heute“.
  const old = Date.now() - 90 * 86400000;
  const oldId = Number(db.prepare("INSERT INTO incidents (customer_id, source, source_ref, title, url, opened_at, aware_at, personal_data, significant, created_at) VALUES (?, 'manuell', 'alt-1', 'Alter Vorfall', '', ?, ?, 'ja', 'nein', ?)").run(idA, old, old, old).lastInsertRowid);
  const withOld = (await call("GET", "/api/internal/attention", { headers: CONSOLE })).data.items;
  assert.equal(withOld.find((i) => i.id === `emergency:meldefrist-${oldId}-dsgvo33`).severity, "critical");
  db.prepare("INSERT INTO incident_notifications (incident_id, duty_key, outcome, recipient, reported_at, created_at) VALUES (?, 'dsgvo33', 'gemeldet', 'LfDI', ?, ?)").run(oldId, old + 3600000, Date.now());
  const afterLog = (await call("GET", "/api/internal/attention", { headers: CONSOLE })).data.items;
  assert.equal(afterLog.some((i) => i.id === `emergency:meldefrist-${oldId}-dsgvo33`), false, "gemeldet → weg");
  // Beta hat Szenarien → Übungseintrag ohne Frist (nie geübt, nichts geplant).
  await call("POST", `/api/customers/${idB}/scenarios/from-template`, { body: {} });
  const r2 = await call("GET", "/api/internal/attention", { headers: CONSOLE });
  const exB = r2.data.items.find((i) => i.id === `emergency:exercise-${idB}`);
  assert.equal(exB.kind, "pruefung");
  assert.equal(exB.dueAt, null);
  assert.equal(r2.data.items.some((i) => i.id === `emergency:exercise-${idA}`), false, "Alpha hat gerade geübt (und keine Szenarien)");
});

test("Freigabe schreibt Alarmierung/Prozesse/Übungen fest; PDF mit neuen Kapiteln; Portal zeigt Stufen und „abgelaufen“", async () => {
  db.prepare("UPDATE handbook_meta SET portal_visible = 1, valid_until = '2020-01-01' WHERE customer_id = ?").run(idA);
  const rel = await call("POST", `/api/customers/${idA}/releases`, { body: { approvedBy: "Frau Chefin" } });
  assert.equal(rel.status, 201);
  const full = await call("GET", `/api/customers/${idA}/releases/${rel.data.id}`);
  assert.ok(Array.isArray(full.data.snapshot.alarm));
  assert.equal(full.data.snapshot.processes.length, 1);
  assert.equal(full.data.snapshot.exercises.length, 1);
  assert.equal(full.data.snapshot.profile.nis2_class, "wichtig");
  const status = (await call("GET", `/api/customers/${idA}/releases`)).data.status;
  assert.equal(status.current, true, "Freigabe entspricht dem Stand (gleiche Prüfsumme wie loadAll)");

  const pdf = await call("GET", `/api/customers/${idA}/handbook.pdf`);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.buf.subarray(0, 4).toString(), "%PDF");
  const relPdf = await call("GET", `/api/customers/${idA}/releases/${rel.data.id}/handbook.pdf`);
  assert.equal(relPdf.status, 200);

  const portalContext = require("@emha/stack-core/portal-context");
  const headers = require("@emha/stack-core/service-auth-testkit").headers("portal", "emergency", { "X-Portal-Context": portalContext.sign({ contactCentralId: "k1", customerCentralId: CENTRAL_A, scope: "all" }, "portal-context-secret") });
  const p = await call("GET", "/api/internal/portal/notfall", { headers });
  assert.equal(p.status, 200);
  assert.equal(p.data.validity, "expired");
  const nf = p.data.alarmLevels.find((l) => l.level === "notfall");
  assert.equal(nf.label, "Notfall");
  assert.deepEqual(Object.keys(nf.chain[0]).sort(), ["availability", "name", "phone", "reachMinutes", "role"], "nie E-Mail/Notizen");

  const hb = (await call("GET", `/api/customers/${idA}/handbook`)).data;
  assert.ok(hb.dutyMatrix.length > 0);
  assert.equal(hb.processes[0].systemNames[0], "Fileserver");
});

test("Vorfälle in der eigenen Oberfläche: manuell erfassen, Liste mit Zusammenfassung", async () => {
  const bad = await call("POST", `/api/customers/${idB}/incidents`, { body: { title: "" , awareAt: Date.now() } });
  assert.equal(bad.status, 400);
  const created = await call("POST", `/api/customers/${idB}/incidents`, { body: { title: "Phishing-Mail geöffnet", awareAt: Date.now() - 3600000 } });
  assert.equal(created.status, 201);
  assert.equal(created.data.incident.source, "manuell");
  const list = await call("GET", `/api/customers/${idB}/incidents`);
  assert.equal(list.data.incidents.length, 1);
  assert.ok(list.data.incidents[0].summary.open >= 1);
  assert.equal((await call("GET", `/api/customers/${idA}/incidents/${created.data.incident.id}`)).status, 404, "fremder Kunde");
  const upd = await call("PUT", `/api/customers/${idB}/incidents/${created.data.incident.id}`, { body: { personalData: "nein" } });
  assert.equal(upd.data.clock.rows.find((r) => r.key === "dsgvo33").state, "entfaellt");
});
