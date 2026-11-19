// Re-Audit R2, Paket R-T2: Übertragen × Storno (Sperre, externe Kennung, Storno drüben),
// Kunden-Zusammenführung × Abrechnungsläufe/Nachzügler, Exportrecht und Exporthinweise.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-billing-r2-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: require("@emha/stack-core/service-auth-testkit").APPS.filter((a) => a !== "tickets") }); // früher: weder SETTINGS_INTERNAL_SECRET noch BILLING_PUSH_SECRET noch der Kundenstamm

const { getDb } = require("../lib/db");
const B = require("../lib/billing");
const P = require("../lib/permissions");
const { createTemplateClient } = require("../lib/billing-templates");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
let app;
let server;
let base;
let seq = 0;

async function call(method, url, { body } = {}) {
  const res = await fetch(base + url, { method, headers: { ...AUTH, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

before(async () => {
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
});
after(() => server.close());

const db = () => getDb();
const runRow = (id) => db().prepare("SELECT * FROM billing_runs WHERE id = ?").get(id);

// Kunde mit Einzelabrechnung und einer Stunde im Monat `month`, Lauf festgeschrieben.
async function finalizedRun(month = "2026-04", { name = null } = {}) {
  seq += 1;
  const customerId = (await call("POST", "/api/customers", { body: { name: name || `Push ${seq} GmbH` } })).data.id;
  const contractId = (await call("POST", "/api/contracts", { body: { customerId, name: "EA", kind: "einzelabrechnung", period: "monat", periodStart: "2026-01-01", hourlyRateCents: 10000 } })).data.id;
  const t = (await call("POST", "/api/tickets", { body: { customerId, contractId, title: "Arbeit" } })).data.id;
  await call("POST", `/api/tickets/${t}/time`, { body: { minutes: 60, description: "Arbeit", activityType: "AZ0", workedOn: `${month}-10` } });
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const d = (await call("POST", "/api/billing/runs", { body: { customerId, from: `${month}-01`, to: last } })).data.run;
  const f = await call("POST", `/api/billing/runs/${d.id}/finalize`, { body: { sha256: d.sha256 } });
  assert.equal(f.status, 200, JSON.stringify(f.data));
  return { customerId, contractId, ticketId: t, runId: d.id, runNo: f.data.runNo };
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

test("Storno während einer laufenden Übertragung: 409; danach „übertragen“ mit Kennung", async () => {
  const { runId } = await finalizedRun("2026-04");
  const gate = deferred();
  let called = null;
  const pushed = new Promise((r) => { called = r; });
  app.billingTemplates.push = async (snap) => { called(); await gate.promise; return { externalId: `lex-${snap.runNo}`, externalUrl: null }; };
  app.billingTemplates.cancelPush = async () => ({ deleted: false, manual: true });
  const pushReq = call("POST", `/api/billing/runs/${runId}/push`, { body: { templateId: 3 } });
  await pushed;
  assert.ok(runRow(runId).push_started_at, "Sperre gesetzt, bevor settings gefragt wird");
  const detail = (await call("GET", `/api/billing/runs/${runId}`)).data;
  assert.ok(detail.pushPending, "Oberfläche sieht die laufende Übertragung");
  const c = await call("POST", `/api/billing/runs/${runId}/cancel`, { body: { reason: "Falscher Monat" } });
  assert.equal(c.status, 409);
  assert.equal(c.data.code, "wird_uebertragen");
  const second = await call("POST", `/api/billing/runs/${runId}/push`, { body: { templateId: 3 } });
  assert.equal(second.status, 409, "kein zweites Übertragen während der Sperre");
  gate.resolve();
  const r = await pushReq;
  assert.equal(r.status, 200);
  assert.equal(r.data.status, "uebertragen");
  const row = runRow(runId);
  assert.equal(row.external_id, `lex-${row.run_no}`);
  assert.equal(row.push_started_at, null, "Sperre gelöst");
  // Jetzt geht das Storno und meldet den Beleg drüben.
  const c2 = await call("POST", `/api/billing/runs/${runId}/cancel`, { body: { reason: "Falscher Monat" } });
  assert.equal(c2.status, 200);
  assert.match(c2.data.hint, /im Buchhaltungssystem stornieren/);
});

test("Eindeutiger Fehler löst die Sperre sofort; unklarer Ausgang hält sie bis zum Ablauf", async () => {
  const { runId, runNo } = await finalizedRun("2026-05");
  app.billingTemplates.push = async () => ({ status: 422, error: "Kein Kontakt" });
  assert.equal((await call("POST", `/api/billing/runs/${runId}/push`, { body: { templateId: 3 } })).status, 422);
  assert.equal(runRow(runId).push_started_at, null);
  app.billingTemplates.push = async () => ({ status: 504, error: "unklar", unclear: true });
  const r = await call("POST", `/api/billing/runs/${runId}/push`, { body: { templateId: 3 } });
  assert.equal(r.status, 504);
  assert.equal(r.data.code, "unklar");
  assert.ok(runRow(runId).push_started_at, "Sperre bleibt bei unklarem Ausgang");
  assert.equal((await call("POST", `/api/billing/runs/${runId}/cancel`, { body: { reason: "Doch nicht" } })).status, 409);
  // Sperre abgelaufen: Storno geht, settings wird trotzdem gefragt (pushAttempted).
  db().prepare("UPDATE billing_runs SET push_started_at = ? WHERE id = ?").run(Date.now() - B.PUSH_LOCK_MS - 1000, runId);
  const asked = [];
  app.billingTemplates.cancelPush = async (no) => { asked.push(no); return { deleted: false, manual: true, hint: `Bitte nach ${no} suchen.` }; };
  const c = await call("POST", `/api/billing/runs/${runId}/cancel`, { body: { reason: "Doch nicht" } });
  assert.equal(c.status, 200);
  assert.deepEqual(asked, [runNo]);
  assert.equal(c.data.hint, `Bitte nach ${runNo} suchen.`);
});

test("Storno nach abgelaufener Sperre, Übertragung kommt danach an: Kennung gespeichert, Entwurf drüben zurückgenommen", async () => {
  const { runId } = await finalizedRun("2026-06");
  const gate = deferred();
  let called = null;
  const pushed = new Promise((r) => { called = r; });
  app.billingTemplates.push = async (snap) => { called(); await gate.promise; return { externalId: `sev-${snap.runNo}` }; };
  const cancelled = [];
  app.billingTemplates.cancelPush = async (no) => { cancelled.push(no); return { deleted: true }; };
  const pushReq = call("POST", `/api/billing/runs/${runId}/push`, { body: { templateId: 4 } });
  await pushed;
  db().prepare("UPDATE billing_runs SET push_started_at = ? WHERE id = ?").run(Date.now() - B.PUSH_LOCK_MS - 1000, runId);
  const c = await call("POST", `/api/billing/runs/${runId}/cancel`, { body: { reason: "Kunde hat gekündigt" } });
  assert.equal(c.status, 200);
  gate.resolve();
  const r = await pushReq;
  assert.equal(r.status, 409);
  assert.equal(r.data.code, "storniert_waehrend_uebertragung");
  assert.match(r.data.hint, /wieder gelöscht/);
  const row = runRow(runId);
  assert.equal(row.status, "storniert");
  assert.equal(row.external_id, `sev-${row.run_no}`, "externe Kennung festgehalten");
  assert.equal(cancelled.length, 2, "Storno fragte settings (unklar), danach der Rückruf für den neuen Entwurf");
});

test("settings kennt den Lauf schon als übertragen: Kennung wird übernommen", async () => {
  const { runId } = await finalizedRun("2026-07");
  app.billingTemplates.push = async (snap) => ({ status: 409, error: `Lauf ${snap.runNo} wurde bereits übertragen`, externalId: "lex-alt" });
  const r = await call("POST", `/api/billing/runs/${runId}/push`, { body: { templateId: 3 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.status, "uebertragen");
  assert.equal(r.data.externalId, "lex-alt");
  assert.equal(r.data.recovered, true);
});

test("Vorlagen-Client: ohne Anbindung an settings kein Übertragen; Zeitüberschreitung heißt „unklar“", async () => {
  const tpl = { id: 3, name: "lex", kind: "lexoffice", capabilities: { push: true }, config: {} };
  const seen = [];
  const fetchImpl = async (url, opts) => {
    seen.push({ url, auth: opts.headers["X-Service-Token"], old: opts.headers["X-Internal-Auth"] });
    if (url.includes("/templates/")) return { ok: true, status: 200, json: async () => ({ template: tpl }) };
    throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
  };
  const snap = B.snapshotOf(runRow((await finalizedRun("2026-08")).runId));
  const without = createTemplateClient({ db: db(), fetchImpl, log: null });
  const r0 = await without.push(snap, { templateId: 3, actor: "x" });
  assert.equal(r0.status, 503);
  assert.match(r0.error, /nicht eingerichtet/);
  assert.equal(await without.cancelPush("AB-2026-08-0001"), null);
  assert.equal(seen.length, 0);
  require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
  try {
    const withKeys = createTemplateClient({ db: db(), fetchImpl, log: null });
    const r1 = await withKeys.push(snap, { templateId: 3, actor: "x" });
    assert.equal(r1.unclear, true);
    assert.match(String(seen[0].auth), /^v1./, "Vorlage lesen: Dienst-Token");
    assert.match(String(seen[1].auth), /^v1./, "Übertragen: Dienst-Token");
    assert.ok(seen.every((x) => x.old === undefined), "kein altes Geheimnis");
    assert.ok(seen[1].url.endsWith("/api/internal/billing/push"));
  } finally {
    require("@emha/stack-core/service-auth-testkit").off("tickets", "settings");
  }
});

test("Kunden-Zusammenführung: Läufe ziehen zum Ziel, Entwürfe der Quelle gehen, Nachzügler bleiben nicht liegen", async () => {
  const src = await finalizedRun("2026-04", { name: "Quelle Merge GmbH" });
  // Nachzügler der Quelle im schon abgerechneten April.
  await call("POST", `/api/tickets/${src.ticketId}/time`, { body: { minutes: 30, description: "Nachtrag", activityType: "AZ0", workedOn: "2026-04-20" } });
  const srcDraft = (await call("POST", "/api/billing/runs", { body: { customerId: src.customerId, from: "2026-05-01", to: "2026-05-31" } })).data.run;
  const target = (await call("POST", "/api/customers", { body: { name: "Ziel Merge AG" } })).data.id;
  app.customerAdapter.remapRefs(src.customerId, target);
  const runs = (await call("GET", `/api/billing/runs?customerId=${target}`)).data.runs;
  assert.ok(runs.some((r) => r.id === src.runId), "festgeschriebener Lauf der Quelle steht beim Ziel");
  assert.equal(runRow(srcDraft.id), undefined, "Entwurf der Quelle ist weg");
  assert.equal(B.billingStart(db(), target), "2026-04-01", "Abrechnungsbeginn des Ziels kennt die Läufe der Quelle");
  const draft = B.computeDraft(db(), { customerId: target, from: "2026-05-01", to: "2026-05-31" });
  assert.ok(draft.items.some((i) => i.kind === "zeit" && i.day === "2026-04-20"), "Nachzügler der Quelle kommt in den Entwurf des Ziels");
  // Der Snapshot bleibt unverändert (GoBD): er nennt weiter den Quellkunden.
  assert.equal(B.snapshotOf(runRow(src.runId)).customer.name, "Quelle Merge GmbH");
});

test("Export: eigenes Recht, Hinweise auf fehlenden Abrechnungsstamm und letztes Format", async () => {
  assert.deepEqual(P.ruleFor("GET", "/api/billing/runs/5/export"), ["abrechnung.laeufe", "abrechnung.export", "preise.sehen"]);
  assert.deepEqual(P.ruleFor("GET", "/api/billing/runs/5"), ["abrechnung.laeufe", "preise.sehen"]);
  const { runId } = await finalizedRun("2026-09");
  let run = (await call("GET", `/api/billing/runs/${runId}`)).data;
  assert.equal(run.billingMissing, true, "ohne Kundenstamm-Anbindung kein Stamm im Snapshot");
  assert.equal(run.lastExportFormat, null);
  await call("GET", `/api/billing/runs/${runId}/export?format=csv`);
  run = (await call("GET", `/api/billing/runs/${runId}`)).data;
  assert.equal(run.lastExportFormat, "csv");
  assert.ok(run.exportedAt);
  assert.ok(run.accountingExportedAt, "CSV zählt als Buchhaltungsexport");
});

test("Nahtstellen R3, Bug 1: CSV → PDF zum Nachsehen → die Warnung vor dem zweiten Import bleibt", async () => {
  const { runId } = await finalizedRun("2026-08");
  const pdfOnly = (await finalizedRun("2026-07")).runId;
  assert.equal((await call("GET", `/api/billing/runs/${runId}/export?format=csv`)).status, 200);
  const first = (await call("GET", `/api/billing/runs/${runId}`)).data.accountingExportedAt;
  assert.ok(first);
  assert.equal((await call("GET", `/api/billing/runs/${runId}/export?format=pdf`)).status, 200);
  const run = (await call("GET", `/api/billing/runs/${runId}`)).data;
  assert.equal(run.lastExportFormat, "pdf", "letztes Format ist das PDF");
  assert.equal(run.accountingExportedAt, first, "der Buchhaltungsexport bleibt stehen");
  assert.equal(run.accountingExportedBy, "a.schmidt");
  // Nur ein PDF: kein Buchhaltungsexport.
  await call("GET", `/api/billing/runs/${pdfOnly}/export?format=pdf`);
  assert.equal((await call("GET", `/api/billing/runs/${pdfOnly}`)).data.accountingExportedAt, null);
});
