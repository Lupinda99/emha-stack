// Vertragsablauf (Paket P17 fristen): Stufenlogik 60/30/7 Tage, Protokoll gegen Doppelversand,
// Attention-Einträge, Wort für die Vertragsansicht und die Migration 52. Alles ohne Netz: der
// Versand ist ein Platzhalter, der die Aufrufe mitschreibt.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { SYSTEM } = require("@emha/stack-core/stack-scope"); // Bausteine direkt: Kundenkreis ausdrücklich „alle“

const RM = require("../lib/contract-reminders");
const { openDb, migrate } = require("../lib/db");

// 2026-10-01 12:00 Berlin (Sommerzeit, UTC+2) — Mittag, also im Sendefenster ab 06:00.
const NOON = Date.parse("2026-10-01T10:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function freshDb() {
  const db = openDb(":memory:");
  migrate(db);
  return db;
}

function addCustomer(db, id, name, { active = 1, central = `00000000-0000-0000-0000-0000000000${id}` } = {}) {
  db.prepare("INSERT INTO customers (id, name, central_id, active, created_at) VALUES (?, ?, ?, ?, 0)").run(id, name, central, active);
}

function addContract(db, id, customerId, name, renewsAt, { active = 1 } = {}) {
  db.prepare("INSERT INTO contracts (id, customer_id, name, kind, period, period_start, renews_at, active, created_at) VALUES (?, ?, ?, 'flatrate', 'jahr', '2026-01-01', ?, ?, 0)")
    .run(id, customerId, name, renewsAt, active);
}

function recorder({ ok = true } = {}) {
  const calls = [];
  const notify = async (payload) => { calls.push(payload); return ok ? { ok: true, sent: 1 } : { ok: false, reason: "http-500" }; };
  return { calls, notify };
}

const recipients = async () => ({ users: ["a.schmidt"], groups: ["admins", "tool-tickets"] });

function job(db, rec, extra = {}) {
  return RM.createContractReminderJob({ db, notify: rec.notify, recipients, baseUrl: "https://tickets.example.test", isDemoCustomer: () => false, log: { error() {} }, ...extra });
}

// --- reine Logik --------------------------------------------------------------------------------

test("Stufen: 61 Tage vorher noch keine, danach 60/30/7 je nach Resttagen", () => {
  assert.deepEqual(RM.STAGES, [60, 30, 7]);
  assert.equal(RM.currentStage(61), null);
  assert.equal(RM.currentStage(60), 60);
  assert.equal(RM.currentStage(31), 60);
  assert.equal(RM.currentStage(30), 30);
  assert.equal(RM.currentStage(8), 30);
  assert.equal(RM.currentStage(7), 7);
  assert.equal(RM.currentStage(0), 7);
  assert.equal(RM.currentStage(-5), 7, "überfällig bleibt in der letzten Stufe");
  assert.equal(RM.currentStage(null), null);
});

test("Erreichte Stufen: alle, deren Vorlauf >= Resttage ist, absteigend", () => {
  assert.deepEqual(RM.reachedStages(90), []);
  assert.deepEqual(RM.reachedStages(45), [60]);
  assert.deepEqual(RM.reachedStages(20), [60, 30]);
  assert.deepEqual(RM.reachedStages(3), [60, 30, 7]);
  assert.deepEqual(RM.reachedStages(-2), [60, 30, 7]);
  assert.deepEqual(RM.dueStages(20, new Set([60])), [30]);
  assert.deepEqual(RM.dueStages(3, new Set([60, 30, 7])), []);
});

test("daysLeft rechnet ganze Kalendertage aus ISO-Tagen, ungültige Daten ergeben null", () => {
  assert.equal(RM.daysLeft("2026-10-21", "2026-10-01"), 20);
  assert.equal(RM.daysLeft("2026-10-01", "2026-10-01"), 0);
  assert.equal(RM.daysLeft("2026-09-28", "2026-10-01"), -3);
  assert.equal(RM.daysLeft("2027-02-30", "2026-10-01"), null);
  assert.equal(RM.daysLeft("", "2026-10-01"), null);
  assert.equal(RM.daysLeft(null, "2026-10-01"), null);
});

test("Berliner Kalendertag: kurz nach Mitternacht Sommerzeit ist UTC noch am Vortag", () => {
  assert.equal(RM.berlinToday(Date.parse("2026-10-01T22:30:00Z")), "2026-10-02");
  assert.equal(RM.berlinToday(Date.parse("2026-10-01T10:00:00Z")), "2026-10-01");
  assert.equal(RM.berlinToday(Date.parse("2026-12-31T23:30:00Z")), "2027-01-01");
});

test("Wort: Stufe als Satz, nie nur eine Zahl oder Farbe", () => {
  assert.equal(RM.contractWord(20), "läuft in 20 Tagen ab");
  assert.equal(RM.contractWord(1), "läuft morgen ab");
  assert.equal(RM.contractWord(0), "läuft heute ab");
  assert.equal(RM.contractWord(-1), "seit 1 Tag abgelaufen");
  assert.equal(RM.contractWord(-9), "seit 9 Tagen abgelaufen");
  assert.equal(RM.stageWord(60), "Stufe 60 Tage");
  assert.equal(RM.stageWord(null), null);
});

test("Schwere nach Stufe: 60 Tage Hinweis, 30 Warnung, 7 und überfällig kritisch", () => {
  assert.equal(RM.severityFor(60), "info");
  assert.equal(RM.severityFor(31), "info");
  assert.equal(RM.severityFor(30), "warning");
  assert.equal(RM.severityFor(8), "warning");
  assert.equal(RM.severityFor(7), "critical");
  assert.equal(RM.severityFor(-1), "critical");
});

test("renewalInfo: Stufe, Wort und Schwere für die Vertragsansicht; ohne Datum oder weit voraus null", () => {
  const info = RM.renewalInfo({ renews_at: "2026-10-21" }, "2026-10-01");
  assert.equal(info.stage, 30);
  assert.equal(info.daysLeft, 20);
  assert.equal(info.word, "läuft in 20 Tagen ab");
  assert.equal(info.stageWord, "Stufe 30 Tage");
  assert.equal(info.severity, "warning");
  assert.equal(RM.renewalInfo({ renews_at: "2027-06-01" }, "2026-10-01"), null);
  assert.equal(RM.renewalInfo({ renews_at: null }, "2026-10-01"), null);
});

// --- Migration 52 -------------------------------------------------------------------------------

test("Migration 52 legt contract_reminder_log mit Eindeutigkeit je Vertrag, Stufe und Ablaufdatum an", () => {
  const db = freshDb();
  addCustomer(db, 90, "Musterbau GmbH");
  addContract(db, 7, 90, "Flatrate", "2026-10-21");
  const ins = db.prepare("INSERT INTO contract_reminder_log (contract_id, stage, renews_at, sent_at) VALUES (?, ?, ?, ?)");
  ins.run(7, 30, "2026-10-21", 1);
  assert.throws(() => ins.run(7, 30, "2026-10-21", 2), /UNIQUE/);
  ins.run(7, 30, "2027-10-21", 3); // nächstes Jahr, neues Ablaufdatum: neue Runde
  assert.ok(db.prepare("SELECT version FROM schema_version WHERE version = 52").get());
  db.prepare("DELETE FROM contracts WHERE id = 7").run();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM contract_reminder_log").get().n, 0, "Protokoll folgt dem Vertrag");
});

// --- Job: Stufen und Protokoll ------------------------------------------------------------------

test("Vertrag in 20 Tagen: eine Sammelmail mit der Stufe 30, beide erreichten Stufen im Protokoll", async () => {
  const db = freshDb();
  addCustomer(db, 90, "Musterbau GmbH");
  addContract(db, 7, 90, "Rundum-sorglos Flatrate", "2026-10-21");
  const rec = recorder();
  const out = await job(db, rec).runOnce({ now: NOON });
  assert.equal(out.sent, true);
  assert.equal(rec.calls.length, 1);
  const p = rec.calls[0];
  assert.equal(p.app, "tickets");
  assert.equal(p.event, "tickets.contract_renewal_due");
  assert.deepEqual(p.recipients, { users: ["a.schmidt"], groups: ["admins", "tool-tickets"] });
  assert.match(p.subject, /Vertrag/);
  assert.match(p.text, /Rundum-sorglos Flatrate/);
  assert.match(p.text, /Musterbau GmbH/);
  assert.match(p.text, /läuft in 20 Tagen ab/);
  assert.match(p.text, /Stufe 30 Tage/);
  assert.match(p.text, /21\.10\.2026/);
  assert.ok(p.dedupeKey && /2026-10-01/.test(p.dedupeKey), "dedupeKey trägt den Tag");
  assert.deepEqual(db.prepare("SELECT stage FROM contract_reminder_log ORDER BY stage").all().map((r) => r.stage), [30, 60]);
});

test("Kein Doppelversand: zweiter Lauf am selben Tag und Wiederholung nach Neustart senden nichts", async () => {
  const db = freshDb();
  addCustomer(db, 90, "Musterbau GmbH");
  addContract(db, 7, 90, "Flatrate", "2026-10-21");
  const rec = recorder();
  await job(db, rec).runOnce({ now: NOON });
  assert.equal(rec.calls.length, 1);
  // Gleicher Prozess, gleicher Tag: Tagesmerker.
  const same = job(db, rec);
  await same.runOnce({ now: NOON });
  const again = await same.runOnce({ now: NOON + 60 * 60 * 1000, force: true });
  assert.equal(rec.calls.length, 1, "auch mit force: das Protokoll hält die Stufe fest");
  assert.equal(again.skipped, "keine-faelligen-stufen");
  // Neuer Prozess (Neustart) am nächsten Tag, Stufe 7 noch nicht erreicht: weiterhin nichts.
  await job(db, rec).runOnce({ now: NOON + DAY });
  assert.equal(rec.calls.length, 1);
});

test("Nächste Stufe kommt am Tag, an dem sie erreicht wird, und nur diese", async () => {
  const db = freshDb();
  addCustomer(db, 90, "Musterbau GmbH");
  addContract(db, 7, 90, "Flatrate", "2026-10-08");
  const rec = recorder();
  // 7 Tage vorher: erste Begegnung, alle drei Stufen erreicht — eine Mail, Stufe 7 genannt.
  await job(db, rec).runOnce({ now: NOON });
  assert.equal(rec.calls.length, 1);
  assert.match(rec.calls[0].text, /Stufe 7 Tage/);
  assert.deepEqual(db.prepare("SELECT stage FROM contract_reminder_log ORDER BY stage").all().map((r) => r.stage), [7, 30, 60]);
  await job(db, rec).runOnce({ now: NOON + DAY });
  assert.equal(rec.calls.length, 1, "alle Stufen sind schon im Protokoll");
});

test("Mehrstufiger Verlauf über Wochen: 60, dann 30, dann 7 je genau eine Mail", async () => {
  const db = freshDb();
  addCustomer(db, 90, "Musterbau GmbH");
  addContract(db, 7, 90, "Flatrate", "2026-12-01"); // vom 1.10. aus 61 Tage
  const rec = recorder();
  const run = (offsetDays) => job(db, rec).runOnce({ now: NOON + offsetDays * DAY });
  await run(0);      // 61 Tage: keine Stufe
  assert.equal(rec.calls.length, 0);
  await run(1);      // 60 Tage: Stufe 60
  assert.equal(rec.calls.length, 1);
  assert.match(rec.calls[0].text, /Stufe 60 Tage/);
  await run(15);     // 46 Tage: nichts Neues
  assert.equal(rec.calls.length, 1);
  await run(31);     // 30 Tage: Stufe 30
  assert.equal(rec.calls.length, 2);
  assert.match(rec.calls[1].text, /Stufe 30 Tage/);
  await run(55);     // 6 Tage: Stufe 7
  assert.equal(rec.calls.length, 3);
  assert.match(rec.calls[2].text, /Stufe 7 Tage/);
  await run(56);
  assert.equal(rec.calls.length, 3);
});

test("Verlängertes Ablaufdatum startet die Stufen neu (Protokoll gilt je Vertrag, Stufe und Datum)", async () => {
  const db = freshDb();
  addCustomer(db, 90, "Musterbau GmbH");
  addContract(db, 7, 90, "Flatrate", "2026-10-08");
  const rec = recorder();
  await job(db, rec).runOnce({ now: NOON });
  assert.equal(rec.calls.length, 1);
  db.prepare("UPDATE contracts SET renews_at = '2027-10-08' WHERE id = 7").run();
  await job(db, rec).runOnce({ now: NOON + DAY });
  assert.equal(rec.calls.length, 1, "weit voraus: keine Stufe");
  // ein Jahr später, 29 Tage vor dem neuen Ablauf
  await job(db, rec).runOnce({ now: Date.parse("2027-09-09T10:00:00Z") });
  assert.equal(rec.calls.length, 2);
  assert.match(rec.calls[1].text, /Stufe 30 Tage/);
});

test("Scheitert der Versand, bleibt das Protokoll leer und der nächste Lauf versucht es erneut", async () => {
  const db = freshDb();
  addCustomer(db, 90, "Musterbau GmbH");
  addContract(db, 7, 90, "Flatrate", "2026-10-21");
  const bad = recorder({ ok: false });
  const first = await job(db, bad).runOnce({ now: NOON });
  assert.equal(first.error, true);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM contract_reminder_log").get().n, 0);
  const good = recorder();
  const j = job(db, good);
  assert.equal((await j.runOnce({ now: NOON + 60 * 60 * 1000 })).sent, true);
  assert.equal(good.calls.length, 1);
});

test("Nicht gemeldet: inaktiver Vertrag, Kunde im Papierkorb, Demo-Kunde, ohne Datum, weit voraus, lange abgelaufen", async () => {
  const db = freshDb();
  addCustomer(db, 90, "Aktiv GmbH");
  addCustomer(db, 91, "Papierkorb GmbH", { active: 0 });
  addCustomer(db, 92, "Demo GmbH");
  addContract(db, 1, 90, "Inaktiv", "2026-10-21", { active: 0 });
  addContract(db, 2, 91, "Papierkorb", "2026-10-21");
  addContract(db, 3, 92, "Demo", "2026-10-21");
  addContract(db, 4, 90, "Ohne Datum", null);
  addContract(db, 5, 90, "Weit voraus", "2027-03-01");
  addContract(db, 6, 90, "Ewig abgelaufen", "2025-01-01");
  const rec = recorder();
  const out = await job(db, rec, { isDemoCustomer: (_db, id) => id === 92 }).runOnce({ now: NOON });
  assert.equal(rec.calls.length, 0);
  assert.equal(out.skipped, "keine-faelligen-stufen");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM contract_reminder_log").get().n, 0);
});

test("Mehrere Verträge eines Laufs gehen in EINER Sammelmail raus, nach Ablauf sortiert", async () => {
  const db = freshDb();
  addCustomer(db, 90, "Musterbau GmbH");
  addCustomer(db, 91, "Kanzlei Muster");
  addContract(db, 1, 90, "Später", "2026-11-15");
  addContract(db, 2, 91, "Früher", "2026-10-05");
  const rec = recorder();
  await job(db, rec).runOnce({ now: NOON });
  assert.equal(rec.calls.length, 1);
  const text = rec.calls[0].text;
  assert.ok(text.indexOf("Früher") < text.indexOf("Später"), "dringendster Vertrag zuerst");
  assert.match(rec.calls[0].subject, /2 Verträge/);
});

test("Sendefenster: vor 06:00 Berlin nichts, mit force doch", async () => {
  const db = freshDb();
  addCustomer(db, 90, "Musterbau GmbH");
  addContract(db, 7, 90, "Flatrate", "2026-10-21");
  const rec = recorder();
  const early = Date.parse("2026-10-01T02:00:00Z"); // 04:00 Berlin
  const out = await job(db, rec).runOnce({ now: early });
  assert.equal(out.skipped, "ausserhalb-fenster");
  assert.equal(rec.calls.length, 0);
  const forced = await job(db, rec).runOnce({ now: early, force: true });
  assert.equal(forced.sent, true);
});

// --- Attention ----------------------------------------------------------------------------------

test("Attention: Eintrag je erreichter Stufe mit Wort, Schwere nach Stufe, dedupeKey mit Stufe und Datum", () => {
  const db = freshDb();
  addCustomer(db, 90, "Musterbau GmbH");
  addContract(db, 1, 90, "Basis", "2026-11-20");   // 50 Tage: Stufe 60, Hinweis
  addContract(db, 2, 90, "Flatrate", "2026-10-21"); // 20 Tage: Stufe 30, Warnung
  addContract(db, 3, 90, "Dringend", "2026-10-05"); // 4 Tage: Stufe 7, kritisch
  addContract(db, 4, 90, "Überfällig", "2026-09-28"); // seit 3 Tagen abgelaufen
  addContract(db, 5, 90, "Weit voraus", "2027-05-01");
  addContract(db, 6, 90, "Inaktiv", "2026-10-05", { active: 0 });
  addContract(db, 7, 90, "Alt", "2026-01-01");
  const items = RM.attentionItems(db, { scope: SYSTEM, now: NOON, baseUrl: "https://tickets.example.test" });
  const byName = Object.fromEntries(items.map((i) => [i.object.label, i]));
  assert.deepEqual(Object.keys(byName).sort(), ["Basis", "Dringend", "Flatrate", "Überfällig"].sort());
  assert.equal(byName.Basis.severity, "info");
  assert.equal(byName.Flatrate.severity, "warning");
  assert.equal(byName.Dringend.severity, "critical");
  assert.equal(byName["Überfällig"].severity, "critical");
  assert.equal(byName.Flatrate.problem, "Vertrag Flatrate läuft in 20 Tagen ab");
  assert.equal(byName["Überfällig"].problem, "Vertrag Überfällig seit 3 Tagen abgelaufen");
  for (const it of items) {
    assert.equal(it.module, "tickets");
    assert.equal(it.kind, "frist");
    assert.ok(Number.isFinite(Date.parse(it.dueAt)));
    assert.equal(it.customer.name, "Musterbau GmbH");
    assert.match(it.action.url, /^https:\/\/tickets\.example\.test\/#\/contracts/);
  }
  assert.equal(byName.Flatrate.id, "tickets:contract:2:30:2026-10-21");
  assert.equal(byName.Flatrate.dedupeKey, byName.Flatrate.id);
  assert.equal(byName.Flatrate.dueAt, "2026-10-21T00:00:00.000Z");
});

test("Attention: Kunde im Papierkorb erscheint nicht, Schlüssel ändert sich mit der Stufe", () => {
  const db = freshDb();
  addCustomer(db, 90, "Musterbau GmbH");
  addCustomer(db, 91, "Papierkorb GmbH", { active: 0 });
  addContract(db, 1, 90, "Flatrate", "2026-10-21");
  addContract(db, 2, 91, "Weg", "2026-10-21");
  const a = RM.attentionItems(db, { scope: SYSTEM, now: NOON, baseUrl: "https://t.test" });
  assert.equal(a.length, 1);
  const later = RM.attentionItems(db, { scope: SYSTEM, now: NOON + 14 * DAY, baseUrl: "https://t.test" }); // 6 Tage: Stufe 7
  assert.notEqual(a[0].id, later[0].id);
  assert.match(later[0].id, /:7:/);
});

// --- Oberfläche -----------------------------------------------------------------------------------

test("Vertragsliste zeigt die Erinnerungsstufe als Wort (nicht nur Farbe) und die Skriptversion ist erhöht", () => {
  const fs = require("fs");
  const path = require("path");
  const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  const fn = /function renewalStageHtml\(c\) \{[\s\S]*?\n\}/.exec(app);
  assert.ok(fn, "renewalStageHtml fehlt");
  assert.match(fn[0], /st\.word/);
  assert.match(fn[0], /st\.stageWord/);
  assert.match(app, /\$\{renewalStageHtml\(c\)\}/, "die Vertragszeile ruft sie auf");
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  assert.doesNotMatch(html, /app\.js\?v=20261001-wB/, "app.js hat sich geändert: ?v= muss neu sein");
});
