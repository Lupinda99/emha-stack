// Tiefe-Runde runbooks-tiefe: reine Bausteine — Formularfelder/Bedingungen (R4/R8), Upload-Prüfung
// (R4), Liste in SQL + CSV-Formelschutz (R6), Rückkanal-Texte (R3), Migration 10.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.RUNBOOKS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "runbooks-tiefe-lib-"));

const SF = require("../lib/step-fields");
const FILES = require("../lib/files");
const RQ = require("../lib/runs-query");
const TF = require("../lib/ticket-feedback");
const { validateSteps, validateBulk, validateRunPatch } = require("../lib/validate");
const { computeProgress, deriveStatus, describeStepChange } = require("../lib/progress");
const { openDb, migrate, MIGRATIONS } = require("../lib/db");

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

test("R4: Felder je Schritt — Typen, Pflicht, Auswahl braucht Optionen, Schlüssel aus der Beschriftung", () => {
  const ok = validateSteps([
    { title: "Postfach", fields: [{ label: "Hat Postfach?", type: "bool", required: true }, { label: "Größe (GB)", type: "number" }] },
    { title: "Lizenz", fields: [{ label: "Lizenz", type: "select", options: ["E3", "E5", "E3"] }] },
  ]);
  assert.ok(!ok.error, ok.error);
  assert.deepEqual(ok.value[0].fields.map((f) => f.key), ["hat_postfach", "groesse_gb"]);
  assert.equal(ok.value[0].fields[0].required, true);
  assert.deepEqual(ok.value[1].fields[0].options, ["E3", "E5"], "Doppelte Optionen fallen weg");
  assert.match(validateSteps([{ title: "x", fields: [{ label: "L", type: "select", options: [] }] }]).error, /mindestens eine Option/);
  assert.match(validateSteps([{ title: "x", fields: [{ label: "L", type: "exe" }] }]).error, /unbekannter Feldtyp/);
  assert.match(validateSteps([{ title: "x", fields: [{ label: "" }] }]).error, /Beschriftung erforderlich/);
  // Gleiche Beschriftung zweimal → eindeutige Schlüssel.
  const dup = validateSteps([{ title: "x", fields: [{ label: "Name" }, { label: "Name" }] }]);
  assert.deepEqual(dup.value[0].fields.map((f) => f.key), ["name", "name_2"]);
});

test("R4: Schritte ohne Felder normalisieren unverändert (keine Schein-Versionen)", () => {
  const v = validateSteps([{ title: "A", required: true }]);
  assert.deepEqual(Object.keys(v.value[0]).sort(), ["description", "estimate_minutes", "required", "role", "title"]);
});

test("R8: Bedingung nur auf frühere Schritte und vorhandene Felder, Ja/Nein normalisiert; Gruppe geprüft", () => {
  const base = { title: "Frage", fields: [{ label: "Postfach", type: "bool" }, { label: "Anhang", type: "file" }] };
  const ok = validateSteps([base, { title: "Postfach migrieren", condition: { step: 1, field: "postfach", equals: "Ja" }, role_group: "Technik" }]);
  assert.ok(!ok.error, ok.error);
  assert.deepEqual(ok.value[1].condition, { step: 1, field: "postfach", equals: "ja" });
  assert.equal(ok.value[1].role_group, "Technik");
  assert.match(validateSteps([base, { title: "x", condition: { step: 2, field: "postfach", equals: "ja" } }]).error, /früheren Schritt/);
  assert.match(validateSteps([base, { title: "x", condition: { step: 1, field: "fehlt", equals: "ja" } }]).error, /unbekanntes Feld/);
  assert.match(validateSteps([base, { title: "x", condition: { step: 1, field: "anhang", equals: "x" } }]).error, /Datei-Feld/);
  assert.match(validateSteps([base, { title: "x", condition: { step: 1, field: "postfach", equals: "vielleicht" } }]).error, /„ja“ oder „nein“/);
  assert.match(validateSteps([{ title: "x", role_group: "a|b" }]).error, /unzulässige Zeichen/);
});

test("R4: Werte prüfen und zusammenführen, Pflichtfelder inkl. Datei", () => {
  const fields = [
    { key: "sn", label: "Seriennummer", type: "text", required: true },
    { key: "anzahl", label: "Anzahl", type: "number" },
    { key: "ok", label: "Backup geprüft", type: "bool", required: true },
    { key: "lic", label: "Lizenz", type: "select", options: ["E3", "E5"] },
    { key: "tag", label: "Datum", type: "date" },
    { key: "foto", label: "Foto", type: "file", required: true },
  ];
  const m = SF.mergeValues(fields, {}, { sn: " ABC ", anzahl: "3,5", ok: "ja", lic: "E5", tag: "2026-09-30" });
  assert.deepEqual(m.value, { sn: "ABC", anzahl: 3.5, ok: true, lic: "E5", tag: "2026-09-30" });
  assert.match(SF.mergeValues(fields, {}, { lic: "E7" }).error, /unbekannte Option/);
  assert.match(SF.mergeValues(fields, {}, { tag: "2026-02-30" }).error, /Datum/);
  assert.match(SF.mergeValues(fields, {}, { anzahl: "viel" }).error, /keine gültige Zahl/);
  assert.match(SF.mergeValues(fields, {}, { foto: "x" }).error, /hochgeladen/);
  assert.match(SF.mergeValues(fields, {}, { unbekannt: 1 }).error, /Unbekanntes Feld/);
  assert.deepEqual(SF.mergeValues(fields, { sn: "A" }, { sn: "" }).value, {}, "leer = Wert entfernen");
  assert.deepEqual(SF.missingRequired(fields, m.value, new Map()), ["Foto"]);
  assert.deepEqual(SF.missingRequired(fields, m.value, new Map([["foto", 1]])), []);
  assert.deepEqual(SF.missingRequired(fields, { ok: false }, new Map([["foto", 1]])), ["Seriennummer"], "Nein ist ein Wert");
  assert.equal(SF.displayValue(fields[2], false), "Nein");
  assert.equal(SF.displayValue(fields[4], "2026-09-30"), "30.09.2026");
  assert.equal(SF.displayValue(fields[1], 3.5), "3,5");
});

test("R8: annotateSteps blendet Schritte aus, deren Bedingung nicht erfüllt ist — auch verkettet; Fortschritt zählt sie nicht", () => {
  const rows = [
    { id: 1, position: 1, done: 1, skipped: 0, fields_json: JSON.stringify([{ key: "pf", label: "Postfach", type: "bool" }]), values_json: JSON.stringify({ pf: false }) },
    { id: 2, position: 2, done: 0, skipped: 0, fields_json: JSON.stringify([{ key: "x", label: "X", type: "text" }]), condition_json: JSON.stringify({ step: 1, field: "pf", equals: "ja" }) },
    { id: 3, position: 3, done: 0, skipped: 0, condition_json: JSON.stringify({ step: 2, field: "x", equals: "a" }) },
    { id: 4, position: 4, done: 1, skipped: 0 },
  ];
  const steps = SF.annotateSteps(rows);
  assert.deepEqual(steps.map((s) => s.hidden), [false, true, true, false]);
  const p = computeProgress(steps);
  assert.equal(p.total, 2);
  assert.equal(p.finished, 2);
  assert.equal(deriveStatus("in_arbeit", steps), "erledigt", "ausgeblendete Schritte blockieren den Abschluss nicht");
  const shown = SF.annotateSteps([{ ...rows[0], values_json: JSON.stringify({ pf: true }) }, rows[1]]);
  assert.equal(shown[1].hidden, false);
  assert.equal(SF.describeCondition({ step: 1, field: "pf", equals: "ja" }, steps), "nur wenn Schritt 1 „Postfach“ = ja");
});

test("R4: Wertänderung ist ein eigener Protokolleintrag (step_values)", () => {
  const c = describeStepChange({ values_json: "{}" }, { values_json: '{"a":1}' });
  assert.equal(c.action, "step_values");
  assert.equal(c.changed, true);
});

test("R4: Upload-Prüfung — Whitelist, Größe, Magic Bytes, Namensbereinigung", () => {
  const ok = FILES.checkUpload({ filename: "C:\\Users\\x\\Foto.PNG", mime: "image/png", buffer: PNG });
  assert.ok(!ok.error, ok.error);
  assert.equal(ok.value.filename, "Foto.PNG");
  assert.equal(ok.value.mime, "image/png");
  assert.match(ok.value.sha256, /^[0-9a-f]{64}$/);
  assert.match(FILES.checkUpload({ filename: "boese.png", mime: "image/png", buffer: Buffer.from("MZ\x90\x00") }).error, /keine echte \.png/);
  assert.match(FILES.checkUpload({ filename: "x.exe", buffer: Buffer.from("MZ") }).error, /nicht erlaubt/);
  assert.match(FILES.checkUpload({ filename: "x.svg", buffer: Buffer.from("<svg/>") }).error, /nicht erlaubt/);
  assert.match(FILES.checkUpload({ filename: "x.pdf", mime: "text/html", buffer: Buffer.from("%PDF-1.7") }).error, /passt nicht/);
  assert.match(FILES.checkUpload({ filename: "x.txt", buffer: Buffer.alloc(0) }).error, /leer/);
  assert.match(FILES.checkUpload({ filename: "x.txt", buffer: Buffer.alloc(FILES.MAX_FILE_BYTES + 1, 0x41) }).error, /10 MB/);
  assert.equal(FILES.absolutePath("/data/files", "../../etc/passwd"), null);
  assert.match(FILES.contentDisposition("Prüfung \"1\".pdf", false), /^attachment; filename="Pr_fung _1_.pdf"; filename\*=UTF-8''Pr%C3%BCfung%20%221%22.pdf$/);
});

test("R6: Liste in SQL — Filter, Suche mit LIKE-Escape, Sortierung, Seitengrenzen", () => {
  const now = 1_800_000_000_000;
  const b = RQ.buildRunsQuery({ status: "offen", assignee: "group:Technik", overdue: "true", q: "50%_x", sort: "due", dir: "desc", limit: "9999", offset: "20" }, now);
  assert.match(b.where, /r\.status = \?/);
  assert.match(b.where, /r\.assignee = '' AND r\.assignee_group = \?/);
  assert.match(b.where, /r\.due_at < \?/);
  assert.ok(b.params.includes("%50\\%\\_x%"), "Platzhalter in der Suche werden maskiert");
  assert.equal(b.limit, RQ.PAGE_MAX);
  assert.equal(b.offset, 20);
  assert.match(b.orderBy, /r\.due_at DESC/);
  const d = RQ.buildRunsQuery({ status: "aktiv", limit: "-1" }, now);
  assert.match(d.where, /IN \('offen','in_arbeit'\)/);
  for (const bad of ["unbekannt", "constructor", "__proto__", "toString"]) assert.equal(RQ.buildRunsQuery({ sort: bad }).error, "Unbekannte Sortierung", bad);
  assert.equal(d.sort, "status");
  assert.equal(d.limit, RQ.PAGE_DEFAULT);
  assert.match(RQ.buildRunsQuery({ assignee: "none" }).where, /r\.assignee = '' AND r\.assignee_group = ''/);
});

test("R6: CSV-Formelschutz und Quoting", () => {
  assert.equal(RQ.csvCell("=HYPERLINK(\"x\")"), "\"'=HYPERLINK(\"\"x\"\")\"");
  assert.equal(RQ.csvCell("+49 123"), "'+49 123");
  assert.equal(RQ.csvCell("-5"), "'-5");
  assert.equal(RQ.csvCell("@SUM(A1)"), "'@SUM(A1)");
  assert.equal(RQ.csvCell("a;b"), "\"a;b\"");
  assert.equal(RQ.csvCell(null), "");
  assert.equal(RQ.csvLine([1, "x", "=1"]), "1;x;'=1");
});

test("R6: Massenaktion prüfen — Auswahl, Aktion, Begründung beim Abbrechen", () => {
  assert.match(validateBulk({ ids: [], action: "assign" }).error, /Keine Durchläufe/);
  assert.match(validateBulk({ ids: [1], action: "loeschen" }).error, /Unbekannte/);
  assert.match(validateBulk({ ids: [1], action: "cancel", reason: "kurz" }).error, /Begründung/);
  assert.deepEqual(validateBulk({ ids: [3, "3", 4], action: "due", dueAt: null }).value, { ids: [3, 4], action: "due", dueAt: null });
  assert.match(validateBulk({ ids: Array.from({ length: 201 }, (_, i) => i + 1), action: "assign" }).error, /Höchstens/);
  assert.equal(validateRunPatch({ ticketStatusOnComplete: "geloest" }).value.ticketStatusOnComplete, "geloest");
  assert.match(validateRunPatch({ ticketStatusOnComplete: "neu" }).error, /Ticket-Status/);
});

test("R3: Rückkanal — welcher Übergang meldet was, Text, Wartezeiten", () => {
  assert.equal(TF.kindForTransition("offen", "in_arbeit"), "started");
  assert.equal(TF.kindForTransition("in_arbeit", "erledigt"), "completed");
  assert.equal(TF.kindForTransition("erledigt", "in_arbeit"), "reopened");
  assert.equal(TF.kindForTransition("abgebrochen", "offen"), "resumed");
  assert.equal(TF.kindForTransition("offen", "abgebrochen"), "cancelled");
  assert.equal(TF.kindForTransition("in_arbeit", "in_arbeit"), null);
  const text = TF.buildNote({ kind: "completed", title: "Onboarding", progressLabel: "3 von 3", url: "https://r/#/runs/1", actor: "Max", setStatus: "geloest" });
  assert.match(text, /Durchlauf abgeschlossen — „Onboarding“/);
  assert.match(text, /3 von 3/);
  assert.match(text, /„gelöst“/);
  assert.match(text, /Nachweis: https:\/\/r\/#\/runs\/1/);
  assert.equal(TF.backoffMs(1), 60 * 1000);
  assert.equal(TF.backoffMs(3), 4 * 60 * 1000);
  assert.equal(TF.backoffMs(30), 6 * 60 * 60 * 1000);
});

test("Migration 10: additiv auf einem Bestand von Version 9 — Spalten mit Vorgabe, neue Tabellen, Kaskade", () => {
  const db = openDb(":memory:");
  const v9 = MIGRATIONS.filter((m) => m.version <= 9);
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
  for (const m of v9) m.up(db);
  db.prepare("INSERT INTO schema_version (version) VALUES (9)").run();
  db.prepare("INSERT INTO templates (name, steps_json, created_at, updated_at) VALUES ('t', '[{\"title\":\"a\"}]', 1, 1)").run();
  const runId = db.prepare("INSERT INTO runs (template_id, template_version, title, created_at) VALUES (1, 1, 'alt', 1)").run().lastInsertRowid;
  const stepId = db.prepare("INSERT INTO run_steps (run_id, position, title) VALUES (?, 1, 'a')").run(runId).lastInsertRowid;
  assert.equal(migrate(db), MIGRATIONS[MIGRATIONS.length - 1].version);
  const run = db.prepare("SELECT ticket_status_on_complete FROM runs WHERE id = ?").get(runId);
  assert.equal(run.ticket_status_on_complete, "");
  const step = db.prepare("SELECT fields_json, values_json, condition_json, role_group FROM run_steps WHERE id = ?").get(stepId);
  assert.deepEqual(step, { fields_json: "[]", values_json: "{}", condition_json: null, role_group: "" });
  db.prepare("INSERT INTO run_files (run_id, step_id, field_key, filename, mime, size, sha256, path, uploaded_at) VALUES (?, ?, 'f', 'a.png', 'image/png', 1, 'x', '1/u', 1)").run(runId, stepId);
  db.prepare("INSERT INTO ticket_outbox (run_id, ticket_id, kind, payload_json, dedupe_key, created_at, next_attempt_at) VALUES (?, 5, 'started', '{}', 'k', 1, 1)").run(runId);
  db.prepare("INSERT INTO run_reminders (run_id, kind, due_at, sent_at) VALUES (?, 'overdue', 1, 1)").run(runId);
  db.prepare("DELETE FROM runs WHERE id = ?").run(runId);
  for (const t of ["run_files", "ticket_outbox", "run_reminders"]) assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n, 0, `${t} folgt dem Durchlauf`);
  const idx = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_runs_status_due'").get();
  assert.ok(idx);
});

test("R11: Quellenfilter kennt Übungsdurchläufe aus emergency, Unbekanntes wird ignoriert", () => {
  assert.deepEqual(RQ.SOURCES, ["manual", "schedule", "ticket", "emergency", "new_customer"]);
  const e = RQ.buildRunsQuery({ source: "emergency" });
  assert.match(e.where, /r\.source = \?/);
  assert.ok(e.params.includes("emergency"));
  const x = RQ.buildRunsQuery({ source: "'; DROP TABLE runs; --" });
  assert.doesNotMatch(x.where || "", /r\.source/);
});
