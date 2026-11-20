const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

// Eigene SQLite-Datei je Testlauf — RUNBOOKS_DATA_DIR wird von lib/db.js beim ersten require
// gelesen, muss also vor dem require unten gesetzt sein.
process.env.RUNBOOKS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "runbooks-api-"));
process.env.INTERNAL_SECRET = "test";

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const db = getDb();

let server;
let base;

// Authentik-Header wie Caddy sie setzen würde (UTF-8 → latin1, damit headerUtf8 etwas zu tun hat).
function userHeaders({ username = "mmustermann", name = "Max Mustermann", email = "max@example.com", groups = "admins|tool-runbooks" } = {}) {
  const enc = (v) => Buffer.from(v, "utf8").toString("latin1");
  return {
    "X-Authentik-Username": enc(username),
    "X-Authentik-Name": enc(name),
    "X-Authentik-Email": enc(email),
    "X-Authentik-Groups": enc(groups),
  };
}

async function call(method, p, body, { auth = true, user } = {}) {
  const headers = { "content-type": "application/json", ...(auth ? { "X-Internal-Auth": "test" } : {}), ...userHeaders(user) };
  const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

before(async () => {
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const STEPS = [
  { title: "Stammdaten einholen", role: "Service Desk", required: true, estimate_minutes: 15 },
  { title: "AD-Konto anlegen", role: "Systemadministration", required: true, estimate_minutes: 10 },
  { title: "Telefon einrichten", role: "Telefonie", required: false, estimate_minutes: 20 },
];

test("403 ohne Internal-Auth, /healthz ohne Secret erreichbar", async () => {
  const r = await call("GET", "/api/templates", undefined, { auth: false });
  assert.equal(r.status, 403);
  assert.equal(r.data, "Forbidden");
  const h = await fetch(base + "/healthz");
  assert.equal(h.status, 200);
  assert.equal(await h.text(), "ok");
});

test("/api/me dekodiert UTF-8 und merkt sich den Benutzer für die Zuständigen-Liste", async () => {
  const r = await call("GET", "/api/me", undefined, { user: { username: "jmueller", name: "Jörg Müller", email: "j@example.com", groups: "tool-runbooks" } });
  assert.equal(r.status, 200);
  assert.equal(r.data.name, "Jörg Müller");
  assert.equal(r.data.isAdmin, false);
  const users = await call("GET", "/api/users");
  assert.ok(users.data.users.some((u) => u.username === "jmueller" && u.name === "Jörg Müller"));
});

let templateId;
test("Vorlage anlegen: 400 bei fehlendem Titel, 201 mit Version 1 und Versionseintrag", async () => {
  const bad = await call("POST", "/api/templates", { name: "Kaputt", steps: [{ title: "" }] });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Titel erforderlich/);

  const r = await call("POST", "/api/templates", { name: "Onboarding", category: "Personal", description: "Test", steps: STEPS });
  assert.equal(r.status, 201);
  assert.equal(r.data.version, 1);
  assert.equal(r.data.stepCount, 3);
  assert.equal(r.data.createdBy, "Max Mustermann");
  templateId = r.data.id;

  const v = await call("GET", `/api/templates/${templateId}/versions`);
  assert.equal(v.data.versions.length, 1);
  assert.equal(v.data.versions[0].version, 1);
});

test("Vorlage ändern: Schrittänderung erhöht Version, Namensänderung nicht", async () => {
  const rename = await call("PUT", `/api/templates/${templateId}`, { name: "Onboarding neu", steps: STEPS });
  assert.equal(rename.status, 200);
  assert.equal(rename.data.version, 1, "nur Name geändert → Version bleibt");

  const changed = await call("PUT", `/api/templates/${templateId}`, { name: "Onboarding neu", steps: [...STEPS, { title: "Doku abschließen", required: true }] });
  assert.equal(changed.status, 200);
  assert.equal(changed.data.version, 2);
  assert.equal(changed.data.stepCount, 4);

  const v = await call("GET", `/api/templates/${templateId}/versions`);
  assert.deepEqual(v.data.versions.map((x) => x.version), [2, 1]);
  assert.equal(v.data.versions[1].stepCount, 3);

  // Gleiche Schritte in anderer Schreibweise (required "1"/true, Minuten als Text, Leerraum,
  // Schlüsselreihenfolge) sind keine Änderung — die Version bleibt.
  const sameSteps = changed.data.steps.map((s) => ({ estimate_minutes: s.estimate_minutes == null ? "" : String(s.estimate_minutes), required: s.required ? "1" : false, role: ` ${s.role} `, title: s.title, description: s.description }));
  const same = await call("PUT", `/api/templates/${templateId}`, { name: "Onboarding neu", steps: sameSteps });
  assert.equal(same.status, 200);
  assert.equal(same.data.version, 2, "normalisiert gleiche Schritte → keine neue Version");
  assert.equal((await call("GET", `/api/templates/${templateId}/versions`)).data.versions.length, 2);
});

test("Vorlage: mehr als 100 Schritte oder überlanger Titel → 400, auch per PUT", async () => {
  const many = Array.from({ length: 101 }, (_, i) => ({ title: `Schritt ${i + 1}` }));
  assert.equal((await call("POST", "/api/templates", { name: "Zu viel", steps: many })).status, 400);
  assert.equal((await call("PUT", `/api/templates/${templateId}`, { name: "Zu viel", steps: many })).status, 400);
  const long = await call("PUT", `/api/templates/${templateId}`, { name: "x", steps: [{ title: "y".repeat(201) }] });
  assert.equal(long.status, 400);
  assert.match(long.data.error, /Schritt 1: Titel darf höchstens 200/);
  assert.equal((await call("GET", `/api/templates/${templateId}`)).data.version, 2, "abgelehnte Änderung lässt die Version unberührt");
});

test("Vorlage duplizieren und archivieren", async () => {
  const dup = await call("POST", `/api/templates/${templateId}/duplicate`);
  assert.equal(dup.status, 201);
  assert.equal(dup.data.name, "Onboarding neu (Kopie)");
  assert.equal(dup.data.version, 1);
  assert.equal(dup.data.stepCount, 4);

  const arch = await call("PATCH", `/api/templates/${dup.data.id}/archive`, { archived: true });
  assert.equal(arch.data.archived, true);
  const list = await call("GET", "/api/templates?archived=false");
  assert.ok(!list.data.templates.some((t) => t.id === dup.data.id));
  const startArchived = await call("POST", "/api/runs", { templateId: dup.data.id });
  assert.equal(startArchived.status, 400);
  const edit = await call("PUT", `/api/templates/${dup.data.id}`, { name: "x", steps: STEPS });
  assert.equal(edit.status, 400);
});

// Diese Datei setzt bewusst keinen Dienst-Schlüssel für den Kundenstamm — "Tests brauchen keinen Kundenstamm"
// (customers.md). Kunden-Schreibrouten laufen deshalb über sync = null und antworten 503; ein
// Kunde für die restlichen Tests (Durchläufe, Filter, Dashboard) wird direkt in der DB angelegt.
// Das eigentliche Zusammenspiel mit dem Kundenstamm (Adoption, central_id/number, 409, 503 bei
// nicht erreichbarem Dienst) prüft test/customers-sync.test.js mit einem HTTP-Stub.
let customerId;
test("Kunden-Schreibrouten ohne CUSTOMERS_INTERNAL_SECRET (Sync aus) → 503, Lesen bleibt möglich", async () => {
  const create = await call("POST", "/api/customers", { name: "Musterbau GmbH" });
  assert.equal(create.status, 503);
  assert.match(create.data.error, /Kundenstamm nicht erreichbar/);

  customerId = db.prepare("INSERT INTO customers (name, created_at) VALUES (?, ?)").run("Musterbau GmbH", Date.now()).lastInsertRowid;

  const rename = await call("PUT", `/api/customers/${customerId}`, { name: "Musterbau GmbH & Co." });
  assert.equal(rename.status, 503);

  const list = await call("GET", "/api/customers");
  assert.equal(list.status, 200);
  const row = list.data.customers.find((c) => c.id === customerId);
  assert.equal(row.name, "Musterbau GmbH");
  assert.equal(row.centralId, null);
  assert.equal(row.number, null);
  assert.equal(row.active, true);
});

let runId;
test("Durchlauf aus Vorlage kopiert die Schritte der aktuellen Version", async () => {
  const r = await call("POST", "/api/runs", { templateId, customerId, subject: "Lena Hoffmann", assignee: "mmustermann", dueAt: Date.now() + 86400000 });
  assert.equal(r.status, 201);
  runId = r.data.id;
  assert.equal(r.data.title, "Onboarding neu – Lena Hoffmann");
  assert.equal(r.data.templateVersion, 2);
  assert.equal(r.data.status, "offen");
  assert.equal(r.data.steps.length, 4);
  assert.equal(r.data.steps[0].position, 1);
  assert.equal(r.data.steps[0].required, true);
  assert.equal(r.data.steps[2].required, false);
  assert.deepEqual(r.data.progress, { total: 4, done: 0, skipped: 0, finished: 0, percent: 0, label: "0 von 4" });

  // Spätere Änderung der Vorlage ändert den laufenden Durchlauf nicht.
  await call("PUT", `/api/templates/${templateId}`, { name: "Onboarding neu", steps: STEPS.slice(0, 1) });
  const again = await call("GET", `/api/runs/${runId}`);
  assert.equal(again.data.steps.length, 4);
  assert.equal(again.data.templateVersion, 2);
});

test("Pflichtschritt überspringen ohne Grund → 400; mit Grund → übersprungen", async () => {
  const run = (await call("GET", `/api/runs/${runId}`)).data;
  const required = run.steps.find((s) => s.required);
  const bad = await call("PATCH", `/api/runs/${runId}/steps/${required.id}`, { skipped: true, skipReason: "n/a" });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Begründung/);

  const ok = await call("PATCH", `/api/runs/${runId}/steps/${required.id}`, { skipped: true, skipReason: "Kunde liefert Stammdaten selbst nach" });
  assert.equal(ok.status, 200);
  const s = ok.data.steps.find((x) => x.id === required.id);
  assert.equal(s.skipped, true);
  assert.equal(s.doneBy, "Max Mustermann");
  assert.ok(s.doneAt > 0);
  assert.equal(ok.data.status, "in_arbeit");
  assert.ok(ok.data.startedAt > 0);
});

test("Alle Schritte erledigt → Durchlauf erledigt mit completed_at; Wiederöffnen → in_arbeit", async () => {
  let run = (await call("GET", `/api/runs/${runId}`)).data;
  for (const s of run.steps.filter((x) => !x.done && !x.skipped)) {
    const r = await call("PATCH", `/api/runs/${runId}/steps/${s.id}`, { done: true, note: `Erledigt ${s.position}` }, { user: { username: "skeller", name: "Sabine Keller" } });
    assert.equal(r.status, 200);
    run = r.data;
  }
  assert.equal(run.status, "erledigt");
  assert.ok(run.completedAt > 0);
  assert.equal(run.progress.percent, 100);
  assert.equal(run.progress.label, "4 von 4");
  assert.equal(run.steps[1].doneBy, "Sabine Keller");
  assert.equal(run.steps[1].note, "Erledigt 2");

  const cancelDone = await call("PATCH", `/api/runs/${runId}`, { status: "abgebrochen" });
  assert.equal(cancelDone.status, 400, "erledigt lässt sich nicht abbrechen");
  assert.match(cancelDone.data.error, /Erledigter Durchlauf/);

  const noReason = await call("PATCH", `/api/runs/${runId}/steps/${run.steps[1].id}`, { done: false });
  assert.equal(noReason.status, 400, "abgehakten Schritt ohne Begründung zurücksetzen → 400");
  assert.match(noReason.data.error, /Begründung/);
  const reopened = await call("PATCH", `/api/runs/${runId}/steps/${run.steps[1].id}`, { done: false, reason: "Doch nicht erledigt" });
  assert.equal(reopened.data.status, "in_arbeit");
  assert.equal(reopened.data.completedAt, null);
  assert.equal(reopened.data.steps[1].doneBy, null);
  assert.equal(reopened.data.progress.label, "3 von 4");
});

test("PATCH run: erledigt von Hand → 400, Abbrechen sperrt Schritte, Wiederaufnahme", async () => {
  const bad = await call("PATCH", `/api/runs/${runId}`, { status: "erledigt" });
  assert.equal(bad.status, 400);
  const cancel = await call("PATCH", `/api/runs/${runId}`, { status: "abgebrochen", notes: "Kunde hat abgesagt" });
  assert.equal(cancel.data.status, "abgebrochen");
  assert.equal(cancel.data.notes, "Kunde hat abgesagt");
  const run = cancel.data;
  const locked = await call("PATCH", `/api/runs/${runId}/steps/${run.steps[1].id}`, { done: true });
  assert.equal(locked.status, 400);
  // Auch Kopfdaten sind gesperrt, solange kein Statuswechsel im selben Aufruf steckt.
  const lockedHead = await call("PATCH", `/api/runs/${runId}`, { assignee: "jemand", notes: "heimlich" });
  assert.equal(lockedHead.status, 400);
  assert.match(lockedHead.data.error, /abgebrochen/);
  assert.equal((await call("GET", `/api/runs/${runId}`)).data.notes, "Kunde hat abgesagt");
  const resume = await call("PATCH", `/api/runs/${runId}`, { status: "offen", assignee: "skeller", dueAt: null });
  assert.equal(resume.data.status, "in_arbeit", "drei von vier Schritten sind abgeschlossen → in Arbeit");
  assert.equal(resume.data.assignee, "skeller");
  assert.equal(resume.data.dueAt, null);
});

test("Liste mit Filtern, Überfällig, Dashboard", async () => {
  const overdue = await call("POST", "/api/runs", { templateId, customerId, subject: "Überfällig", assignee: "mmustermann", dueAt: Date.now() - 1000 });
  assert.equal(overdue.status, 201);
  assert.equal(overdue.data.overdue, true);

  const all = (await call("GET", "/api/runs")).data.runs;
  assert.equal(all.length, 2);
  assert.equal((await call("GET", "/api/runs?status=offen")).data.runs.length, 1);
  assert.equal((await call("GET", "/api/runs?assignee=skeller")).data.runs.length, 1);
  assert.equal((await call("GET", `/api/runs?customerId=${customerId}`)).data.runs.length, 2);
  assert.equal((await call("GET", `/api/runs?templateId=${templateId}`)).data.runs.length, 2);
  assert.equal((await call("GET", "/api/runs?q=lena")).data.runs.length, 1);
  assert.equal((await call("GET", "/api/runs?overdue=true")).data.runs.length, 1);

  const dash = (await call("GET", "/api/dashboard")).data;
  assert.equal(dash.counts.offen, 1);
  assert.equal(dash.counts.inArbeit, 1);
  assert.equal(dash.counts.ueberfaellig, 1);
  assert.equal(dash.overdue.length, 1);
  assert.equal(dash.mine.length, 1, "der überfällige Durchlauf gehört mmustermann");
  const me = dash.byAssignee.find((a) => a.assignee === "mmustermann");
  assert.equal(me.ueberfaellig, 1);
  assert.equal(me.assigneeName, "Max Mustermann");
});

test("Report liefert Druckdaten mit Status je Schritt", async () => {
  const r = await call("GET", `/api/runs/${runId}/report`);
  assert.equal(r.status, 200);
  // R2: Nachweis-Link je Schritt, Quelle, Protokoll und die Änderungen nach dem ersten Abschluss.
  assert.ok(r.data.steps.every((s) => "proofUrl" in s));
  assert.equal(r.data.source, "manual");
  assert.ok(r.data.completionHash && /^[0-9a-f]{64}$/.test(r.data.completionHash), "Abschlussstand festgeschrieben");
  assert.ok(r.data.changesAfterCompletion >= 1, "Zurücksetzen nach Abschluss zählt als Änderung");
  const reopenEvent = r.data.events.find((e) => e.action === "step_reopened");
  assert.equal(reopenEvent.reason, "Doch nicht erledigt");
  assert.equal(reopenEvent.before.done, 1);
  assert.ok(r.data.events.some((e) => e.action === "run_cancelled"));
  assert.ok(r.data.events.some((e) => e.action === "run_changed" && e.after.assignee === "skeller"));
  assert.equal(r.data.run.id, runId);
  assert.equal(r.data.generatedBy, "Max Mustermann");
  assert.equal(r.data.steps.length, 4);
  const skipped = r.data.steps.find((s) => s.status === "übersprungen");
  assert.match(skipped.note, /Grund: Kunde liefert/);
  assert.ok(r.data.steps.some((s) => s.status === "erledigt"));
  assert.ok(r.data.steps.some((s) => s.status === "offen"));
});

test("Kunde löschen ohne Kundenstamm → 503 (kein stilles lokales Löschen mehr), 404 für Unbekanntes, ungültiges JSON → 400", async () => {
  const del = await call("DELETE", `/api/customers/${customerId}`);
  assert.equal(del.status, 503, "Löschen ist jetzt ein Soft-Delete über den Kundenstamm, ohne Secret nicht möglich");
  const run = (await call("GET", `/api/runs/${runId}`)).data;
  assert.equal(run.customerId, customerId, "Kunde bleibt zugeordnet, da nicht gelöscht");
  assert.equal((await call("GET", "/api/runs/999999")).status, 404);
  assert.equal((await call("GET", "/api/runs/abc/report")).status, 404);
  assert.equal((await call("GET", "/api/templates/999999")).status, 404);
  assert.equal((await call("GET", "/api/templates/1.5")).status, 404);
  const res = await fetch(base + "/api/customers", { method: "POST", headers: { "content-type": "application/json", "X-Internal-Auth": "test" }, body: "{nope" });
  assert.equal(res.status, 400);
});

test("Durchlauf löschen nur für Administratoren", async () => {
  const denied = await call("DELETE", `/api/runs/${runId}`, undefined, { user: { groups: "tool-runbooks" } });
  assert.equal(denied.status, 403);
  const ok = await call("DELETE", `/api/runs/${runId}`);
  assert.equal(ok.status, 200);
  assert.equal((await call("GET", `/api/runs/${runId}`)).status, 404);
});

// --- Kunde im Papierkorb (active = 0): seine Durchläufe gelten überall als nicht vorhanden -------
// Eigener Kunde und eigene Vorlage, damit die Kennzahl-Deltas (Dashboard, Vorlagen-Durchlaufzahl)
// nicht von anderen Tests in dieser Datei verfälscht werden. Der Soft-Delete selbst läuft hier
// direkt über die DB (wie es der Kundenstamm-Abgleich täte) — das eigentliche Zusammenspiel mit dem
// Kundenstamm inkl. endgültigem Löschen über den Pull prüft test/customers-sync.test.js.
let trashCustomerId, trashTemplateId, trashRunId, trashStepId;

test("Kunde im Papierkorb: Durchlauf verschwindet aus Liste, Dashboard-Kennzahlen und Vorlagen-Kennzahl", async () => {
  trashCustomerId = db.prepare("INSERT INTO customers (name, created_at) VALUES (?, ?)").run("Papierkorb-Test GmbH", Date.now()).lastInsertRowid;
  const tpl = await call("POST", "/api/templates", { name: "Papierkorb-Vorlage", steps: [{ title: "Schritt 1" }] });
  trashTemplateId = tpl.data.id;
  const run = await call("POST", "/api/runs", { templateId: trashTemplateId, customerId: trashCustomerId, subject: "Vor dem Löschen" });
  assert.equal(run.status, 201);
  trashRunId = run.data.id;
  trashStepId = run.data.steps[0].id;

  const before = await call("GET", "/api/runs");
  assert.ok(before.data.runs.some((r) => r.id === trashRunId), "Durchlauf ist zunächst sichtbar");
  const dashBefore = (await call("GET", "/api/dashboard")).data;
  const tplListBefore = (await call("GET", "/api/templates")).data.templates.find((t) => t.id === trashTemplateId);
  assert.equal(tplListBefore.runCount, 1);

  db.prepare("UPDATE customers SET active = 0 WHERE id = ?").run(trashCustomerId);

  const after = await call("GET", "/api/runs");
  assert.ok(!after.data.runs.some((r) => r.id === trashRunId), "Durchlauf verschwindet aus der Liste");
  const dashAfter = (await call("GET", "/api/dashboard")).data;
  assert.equal(dashAfter.counts.offen, dashBefore.counts.offen - 1, "Dashboard-Kennzahl sinkt um den ausgeblendeten Durchlauf");
  const tplListAfter = (await call("GET", "/api/templates")).data.templates.find((t) => t.id === trashTemplateId);
  assert.equal(tplListAfter.runCount, 0, "Vorlagen-Kennzahl zählt den Durchlauf nicht mehr");
});

test("Kunde im Papierkorb: neuer Durchlauf für ihn lässt sich nicht mehr anlegen", async () => {
  const r = await call("POST", "/api/runs", { templateId: trashTemplateId, customerId: trashCustomerId, subject: "Sollte scheitern" });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Kunde nicht gefunden/);
});

test("Kunde im Papierkorb: Filter ?customerId= liefert keine Treffer, solange der Kunde im Papierkorb ist", async () => {
  const filtered = await call("GET", `/api/runs?customerId=${trashCustomerId}`);
  assert.equal(filtered.data.runs.length, 0);
});

test("Kunde im Papierkorb: Direktaufruf eines Durchlaufs per ID → 404 'Kunde im Papierkorb'", async () => {
  const get = await call("GET", `/api/runs/${trashRunId}`);
  assert.equal(get.status, 404);
  assert.equal(get.data.error, "Kunde im Papierkorb");

  const patch = await call("PATCH", `/api/runs/${trashRunId}`, { notes: "sollte nicht ankommen" });
  assert.equal(patch.status, 404);
  assert.equal(patch.data.error, "Kunde im Papierkorb");

  const step = await call("PATCH", `/api/runs/${trashRunId}/steps/${trashStepId}`, { done: true });
  assert.equal(step.status, 404);
  assert.equal(step.data.error, "Kunde im Papierkorb");

  const report = await call("GET", `/api/runs/${trashRunId}/report`);
  assert.equal(report.status, 404);
  assert.equal(report.data.error, "Kunde im Papierkorb");

  // Admin-Löschen läuft ebenfalls über den Sichtbarkeits-Helfer — der Durchlauf bleibt erhalten.
  const del = await call("DELETE", `/api/runs/${trashRunId}`);
  assert.equal(del.status, 404);
  assert.equal(del.data.error, "Kunde im Papierkorb");
  assert.ok(db.prepare("SELECT 1 AS x FROM runs WHERE id = ?").get(trashRunId), "Durchlauf wurde nicht gelöscht");
});

test("Restore (active = 1) macht Durchlauf in Liste, Dashboard und Vorlagen-Kennzahl wieder sichtbar", async () => {
  db.prepare("UPDATE customers SET active = 1 WHERE id = ?").run(trashCustomerId);

  const get = await call("GET", `/api/runs/${trashRunId}`);
  assert.equal(get.status, 200);
  assert.equal(get.data.id, trashRunId);

  const list = await call("GET", "/api/runs");
  assert.ok(list.data.runs.some((r) => r.id === trashRunId));

  const tplList = (await call("GET", "/api/templates")).data.templates.find((t) => t.id === trashTemplateId);
  assert.equal(tplList.runCount, 1);
});
