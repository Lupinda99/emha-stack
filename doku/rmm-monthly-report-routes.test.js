// RMM-Monatsbericht: Zeitfenster und Versandschleife von createMonthlyReportJob — ohne Datenbank
// (listCustomers/buildReport/buildPdf sind Attrappen, wie collectDeps in deadline-digest.test.js).
const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const RR = require("./rmm-monthly-report-routes");

// 1. Oktober 2026, 06:30 Berlin (MESZ = UTC+2) → 04:30 UTC.
const OCT1_0630 = Date.UTC(2026, 9, 1, 4, 30);
const OCT1_0900 = Date.UTC(2026, 9, 1, 7, 0);
const OCT2_0630 = Date.UTC(2026, 9, 2, 4, 30);

function report(customer, total = 2) {
  return {
    customer, month: "2026-09", monthLabel: "September 2026",
    devices: { total, online: total, offline: 0 },
    patching: { installedTotal: 1 },
    alerts: { monthTotal: 0, byMonthSeverity: {}, openNow: 0 },
    disk: { count: 0 },
  };
}

let secret;
beforeEach(() => {
  secret = process.env.SETTINGS_INTERNAL_SECRET;
  process.env.SETTINGS_INTERNAL_SECRET = "x";
});
afterEach(() => {
  if (secret === undefined) delete process.env.SETTINGS_INTERNAL_SECRET;
  else process.env.SETTINGS_INTERNAL_SECRET = secret;
});

test("inSendWindow: nur der 1. eines Monats, 06:00–07:59 Berlin", () => {
  assert.equal(RR.inSendWindow(OCT1_0630), true);
  assert.equal(RR.inSendWindow(OCT1_0900), false);
  assert.equal(RR.inSendWindow(OCT2_0630), false);
});

test("runOnce: außerhalb des Fensters wird nichts gebaut oder verschickt", async () => {
  const calls = [];
  const job = RR.createMonthlyReportJob({
    listCustomers: async () => { calls.push("list"); return []; },
    buildReport: async () => { throw new Error("sollte nicht aufgerufen werden"); },
    buildPdf: async () => Buffer.from(""),
    notify: async () => ({ ok: true, sent: 1 }),
    baseUrl: "https://doku.example",
    log: { error: () => {} },
  });
  const r = await job.runOnce({ now: OCT1_0900 });
  assert.equal(r.skipped, "ausserhalb-fenster");
  assert.equal(calls.length, 0);
});

test("runOnce: Kunden ohne Geräte in diesem Monat bekommen keine Mail", async () => {
  const notified = [];
  const job = RR.createMonthlyReportJob({
    listCustomers: async () => [{ id: 1, name: "Leer GmbH" }],
    buildReport: async (id) => report({ id, name: "Leer GmbH" }, 0),
    buildPdf: async () => Buffer.from("pdf"),
    notify: async (p) => { notified.push(p); return { ok: true, sent: 1 }; },
    baseUrl: "https://doku.example",
    log: { error: () => {} },
  });
  const r = await job.runOnce({ now: OCT1_0630 });
  assert.equal(r.sent, true);
  assert.equal(r.customers, 0);
  assert.equal(notified.length, 0);
});

test("runOnce: Mail je Kunde mit PDF-Anhang, Vormonat, keine Kundenadressen", async () => {
  const notified = [];
  const job = RR.createMonthlyReportJob({
    listCustomers: async () => [{ id: 1, name: "Beispiel GmbH" }, { id: 2, name: "Zweite AG" }],
    buildReport: async (id, month) => report({ id, name: id === 1 ? "Beispiel GmbH" : "Zweite AG" }),
    buildPdf: async () => Buffer.from("%PDF-1.4 fake"),
    notify: async (p) => { notified.push(p); return { ok: true, sent: 3 }; },
    baseUrl: "https://doku.example",
    log: { error: () => {} },
  });
  const r = await job.runOnce({ now: OCT1_0630 });
  assert.equal(r.sent, true);
  assert.equal(r.customers, 2);
  assert.equal(r.mails, 6);
  assert.equal(notified.length, 2);
  for (const p of notified) {
    assert.equal(p.event, "doku.rmm_report_monthly");
    assert.deepEqual(p.recipients, { groups: ["tool-doku"] });
    assert.equal(p.recipients.users, undefined);
    assert.equal(p.attachments.length, 1);
    assert.equal(p.attachments[0].contentType, "application/pdf");
    assert.match(p.attachments[0].contentBase64, /^[A-Za-z0-9+/=]+$/);
    assert.match(p.dedupeKey, /^doku\.rmm_report_monthly:2026-09:\d+$/);
    assert.match(p.subject, /September 2026/);
  }
});

test("runOnce: nur einmal je Monat (Merker), force umgeht Fenster und Merker", async () => {
  let calls = 0;
  const job = RR.createMonthlyReportJob({
    listCustomers: async () => { calls++; return []; },
    buildReport: async () => null,
    buildPdf: async () => Buffer.from(""),
    notify: async () => ({ ok: true, sent: 0 }),
    log: { error: () => {} },
  });
  await job.runOnce({ now: OCT1_0630 });
  const again = await job.runOnce({ now: OCT1_0630 + 5 * 60000 });
  assert.equal(again.skipped, "schon-gesendet");
  assert.equal(calls, 1);
  const forced = await job.runOnce({ now: OCT1_0630 + 5 * 60000, force: true });
  assert.equal(forced.sent, true);
  assert.equal(calls, 2);
});

test("runOnce: scheitert der Versand für einen Kunden, bleibt der Monatsmerker aus (nächster Takt versucht erneut)", async () => {
  let attempt = 0;
  const job = RR.createMonthlyReportJob({
    listCustomers: async () => [{ id: 1, name: "Wackel GmbH" }],
    buildReport: async (id) => report({ id, name: "Wackel GmbH" }),
    buildPdf: async () => Buffer.from("pdf"),
    notify: async () => { attempt++; return attempt === 1 ? { ok: false, reason: "nicht-erreichbar" } : { ok: true, sent: 1 }; },
    log: { error: () => {} },
  });
  const first = await job.runOnce({ now: OCT1_0630 });
  assert.equal(first.sent, false);
  const second = await job.runOnce({ now: OCT1_0630 + 10 * 60000 });
  assert.equal(second.skipped, undefined);
  assert.equal(second.sent, true);
  assert.equal(attempt, 2);
});

test("runOnce: ohne SETTINGS_INTERNAL_SECRET läuft nichts an", async () => {
  delete process.env.SETTINGS_INTERNAL_SECRET;
  const job = RR.createMonthlyReportJob({
    listCustomers: async () => { throw new Error("sollte nicht aufgerufen werden"); },
    buildReport: async () => null,
    buildPdf: async () => Buffer.from(""),
    notify: async () => ({ ok: true }),
    log: { error: () => {} },
  });
  const r = await job.runOnce({ now: OCT1_0630, force: true });
  assert.equal(r.skipped, "kein-secret");
  assert.equal(job.start(), null);
});
