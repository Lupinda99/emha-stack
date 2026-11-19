// RMM-Monatsbericht: Zeitfenster und Versandschleife von createMonthlyReportJob — ohne Datenbank
// (listCustomers/buildReport/buildPdf sind Attrappen, wie collectDeps in deadline-digest.test.js).
// Seit rmm-bericht2: EINE Sammelmail mit allen Kunden-PDFs statt einer Mail je Kunde.
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const RR = require("./rmm/rmm-monthly-report-routes");

// 1. Oktober 2026, 06:30 Berlin (MESZ = UTC+2) → 04:30 UTC.
const OCT1_0630 = Date.UTC(2026, 9, 1, 4, 30);
const OCT1_0900 = Date.UTC(2026, 9, 1, 7, 0);
const OCT2_0630 = Date.UTC(2026, 9, 2, 4, 30);

function report(customer, total = 2) {
  return {
    customer, month: "2026-09", monthLabel: "September 2026",
    devices: { total, online: total, offline: 0 },
    patching: { installedTotal: 1, openTotal: 0, criticalTotal: 0, failedTotal: 0 },
    alerts: { monthTotal: 0, byMonthSeverity: {}, openNow: 0 },
    disk: { count: 0 },
  };
}

let secret;
beforeEach(() => {
  secret = (require("@emha/stack-core/service-auth").isReady() ? "1" : undefined);
  require("@emha/stack-core/service-auth-testkit").install("doku");
});
afterEach(() => {
  if (secret === undefined) require("@emha/stack-core/service-auth-testkit").uninstall("doku");
  else require("@emha/stack-core/service-auth-testkit").install("doku");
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

test("runOnce: eine Sammelmail mit beiden PDFs im Anhang, Vormonat, keine Kundenadressen", async () => {
  const notified = [];
  const job = RR.createMonthlyReportJob({
    listCustomers: async () => [{ id: 1, name: "Beispiel GmbH" }, { id: 2, name: "Zweite AG" }],
    buildReport: async (id) => report({ id, name: id === 1 ? "Beispiel GmbH" : "Zweite AG" }),
    buildPdf: async () => Buffer.from("%PDF-1.4 fake"),
    notify: async (p) => { notified.push(p); return { ok: true, sent: 3 }; },
    baseUrl: "https://doku.example",
    log: { error: () => {} },
  });
  const r = await job.runOnce({ now: OCT1_0630 });
  assert.equal(r.sent, true);
  assert.equal(r.customers, 2);
  assert.equal(r.mails, 3);
  assert.equal(r.parts, 1);
  assert.equal(notified.length, 1); // EINE Mail, nicht eine je Kunde
  const p = notified[0];
  assert.equal(p.event, "doku.rmm_report_monthly");
  assert.deepEqual(p.recipients, { groups: ["tool-doku"] });
  assert.equal(p.recipients.users, undefined);
  assert.equal(p.attachments.length, 2); // beide Kunden-PDFs in derselben Mail
  for (const a of p.attachments) {
    assert.equal(a.contentType, "application/pdf");
    assert.match(a.contentBase64, /^[A-Za-z0-9+/=]+$/);
  }
  assert.equal(p.dedupeKey, "doku.rmm_report_monthly:2026-09"); // ohne Teilnummer bei einem Teil
  assert.match(p.subject, /September 2026/);
  assert.doesNotMatch(p.subject, /Teil/);
  assert.match(p.text, /Beispiel GmbH/);
  assert.match(p.text, /Zweite AG/);
});

test("runOnce: sprengt die Anzahl der PDFs die Anhang-Grenze, wird in Teile mit eigenem dedupeKey aufgeteilt", async () => {
  const customers = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, name: `Kunde ${String(i + 1).padStart(2, "0")}` }));
  const notified = [];
  const job = RR.createMonthlyReportJob({
    listCustomers: async () => customers,
    buildReport: async (id) => report(customers.find((c) => c.id === id)),
    buildPdf: async () => Buffer.from("pdf"),
    notify: async (p) => { notified.push(p); return { ok: true, sent: 1 }; },
    baseUrl: "https://doku.example",
    log: { error: () => {} },
  });
  const r = await job.runOnce({ now: OCT1_0630 });
  assert.equal(r.sent, true);
  assert.equal(r.customers, 25); // kein Kunde geht verloren
  assert.equal(r.parts, 2); // 20 + 5 (settings erlaubt höchstens 20 Anhänge je Mail)
  assert.equal(notified.length, 2);
  const totalAttachments = notified.reduce((s, p) => s + p.attachments.length, 0);
  assert.equal(totalAttachments, 25);
  assert.deepEqual(notified.map((p) => p.dedupeKey).sort(), [
    "doku.rmm_report_monthly:2026-09:1",
    "doku.rmm_report_monthly:2026-09:2",
  ]);
  assert.match(notified[0].subject, /Teil 1\/2/);
  assert.match(notified[1].subject, /Teil 2\/2/);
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

test("runOnce: scheitert der Versand eines Teils, bleibt der Monatsmerker aus (nächster Takt versucht erneut)", async () => {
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
  require("@emha/stack-core/service-auth-testkit").uninstall("doku");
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

// Re-Audit R1 (N11): interne Sonderalarme (Vorfall, Gesundheits-Tor, Standort) nicht im Kunden-PDF.
test("alertStats: alle drei Abfragen schließen interne Alarmarten aus", async () => {
  const seen = [];
  const db = { query: async (sql, params) => { seen.push({ sql, params }); return { rows: [] }; } };
  await RR.alertStats(db, 7, { start: new Date("2026-09-01"), end: new Date("2026-10-01") });
  assert.equal(seen.length, 3);
  for (const { sql, params } of seen) {
    assert.match(sql, /NOT \(kind = ANY\(\$\d::text\[\]\)\)/, sql);
    assert.deepEqual(params[params.length - 1].slice().sort(), ["incident", "patch-gate", "site"]);
  }
});

// Abschnitt „Virenschutz“ (Welle 4): Zeile in der Übersicht und eigener Abschnitt mit Geräten und
// den Erkennungen im Monat. PDF-Hilfen als Attrappe, die Überschriften, Texte und Tabellen mitschreibt.
function pdfStub() {
  const seen = { headings: [], texts: [], tables: [] };
  const doc = { page: { width: 600 }, y: 0 };
  for (const m of ["font", "fontSize", "fillColor", "moveDown"]) doc[m] = () => doc;
  doc.text = (t) => { seen.texts.push(String(t)); return doc; };
  doc.end = () => {};
  return {
    seen,
    pdf: {
      newDoc: () => doc, headerBand: () => {}, footer: () => {}, toBuffer: async () => Buffer.from("pdf"), margin: 40,
      colors: { text: "#000", muted: "#666" },
      table: (_d, t) => { seen.tables.push(t); }, sectionHeading: (_d, h) => { seen.headings.push(h); },
    },
  };
}
function fullReport(antivirus) {
  return {
    ...report({ id: 1, name: "Musterbau GmbH" }), devices: { total: 1, online: 1, offline: 0, unknown: 0, list: [] },
    alerts: { monthTotal: 0, byMonthSeverity: {}, openNow: 0, list: [] }, disk: { count: 0, rows: [] }, backups: null, antivirus,
  };
}

test("Monatsbericht Virenschutz: Übersichtszeile und Abschnitt mit Geräten und Erkennungen im Monat", async () => {
  const antivirus = {
    counts: { devices: 3, protected: 1, noEffective: 1, outdated: 1, unknown: 0 },
    devices: [
      { hostname: "PC-WEBER", product: "Microsoft Defender", status: "Geschützt", signatures: "aktuell (heute aktualisiert)", threatsMonth: 0 },
      { hostname: "NB-HOFFMANN", product: "–", status: "Kein Virenschutz", signatures: "nicht prüfbar", threatsMonth: 0 },
      { hostname: "PC-EMPFANG", product: "Microsoft Defender", status: "Signaturen veraltet", signatures: "veraltet (9 Tage alt)", threatsMonth: 1 },
    ],
    threats: [{ hostname: "PC-EMPFANG", name: "Trojan:Win32/Demo.B!ml", status: "in Quarantäne", open: false, detectedAt: "2026-09-28T10:00:00Z" }],
  };
  assert.equal(RR.avKpiLine(antivirus),
    "Virenschutz: 1 von 3 Geräten wirksam geschützt, 1 ohne wirksamen Schutz, 1 mit veralteten Signaturen; Bedrohungen im Monat: 1 (alle beseitigt)");
  const { pdf, seen } = pdfStub();
  await RR.buildReportPdf(pdf, fullReport(antivirus));
  assert.ok(seen.headings.includes("Virenschutz"));
  assert.ok(seen.headings.indexOf("Virenschutz") > seen.headings.indexOf("Datensicherung"));
  assert.equal(seen.texts.filter((t) => t.startsWith("Virenschutz: 1 von 3")).length, 2, "Übersicht und Abschnitt");
  const devices = seen.tables.find((t) => t.columns[4] && t.columns[4].label === "Bedrohungen im Monat");
  assert.deepEqual(devices.rows[1].cells, ["NB-HOFFMANN", "–", "Kein Virenschutz", "nicht prüfbar", 0]);
  const threats = seen.tables.find((t) => t.columns[0].label === "Erkannt");
  assert.deepEqual(threats.rows[0].cells.slice(1), ["PC-EMPFANG", "Trojan:Win32/Demo.B!ml", "in Quarantäne"]);

  // Ohne Überwachung: Hinweis statt Tabelle, keine Übersichtszeile.
  const empty = pdfStub();
  await RR.buildReportPdf(empty.pdf, fullReport(null));
  assert.ok(empty.seen.texts.includes("Noch kein Gerät mit Virenschutz-Überwachung bei diesem Kunden."));
  assert.ok(!empty.seen.texts.some((t) => t.startsWith("Virenschutz:")));
});

// Abschnitt „Sicherheits-Grundschutz“ (Paket G2): Übersichtszeile, Tabelle je Vorgabe mit Gerätezahlen
// und der Hinweis auf „unbekannt“; ohne Vorgaben ein Satz statt Tabelle.
test("Monatsbericht Grundschutz: Übersichtszeile, Vorgaben mit Gerätezahlen, Hinweis; ohne Vorgaben ein Satz", async () => {
  const grundschutz = {
    checkedAt: "2026-10-02T03:45:00.000Z", checkedDay: "2026-10-02", percent: 87, ok: 40, deviation: 6, unknown: 12, high: 2, devices: 4, unknownAgent28: 9,
    rules: [{ kind: "forbidden_software", label: "Verbotene Software", ok: 3, deviation: 1, unknown: 0, severity: "high" }, { kind: "smb1_disabled", label: "SMBv1 aus", ok: 0, deviation: 0, unknown: 4, severity: "high" }],
  };
  assert.equal(RR.grundschutzKpiLine(grundschutz), "Sicherheits-Grundschutz: 87 % der geprüften Vorgaben erfüllt (40 erfüllt, 6 abweichend, 12 unbekannt), davon 2 Abweichungen hoch; Stand 02.10.2026");
  const { pdf, seen } = pdfStub();
  await RR.buildReportPdf(pdf, { ...fullReport(null), grundschutz });
  assert.ok(seen.headings.indexOf("Sicherheits-Grundschutz") > seen.headings.indexOf("Sicherheit"));
  assert.equal(seen.texts.filter((t) => t.startsWith("Sicherheits-Grundschutz: 87 %")).length, 2, "Übersicht und Abschnitt");
  const table = seen.tables.find((t) => t.columns[0].label === "Vorgabe");
  assert.deepEqual(table.rows.map((r) => r.cells), [["Verbotene Software", 3, 1, 0], ["SMBv1 aus", 0, 0, 4]]);
  assert.ok(seen.texts.some((t) => /zählt nicht in den Prozentwert/.test(t)));
  const empty = pdfStub();
  await RR.buildReportPdf(empty.pdf, { ...fullReport(null), grundschutz: null });
  assert.ok(empty.seen.texts.includes("Für die Geräte dieses Kunden gilt keine Soll-Vorgabe (Grundschutz)."));
});

test("Monatsbericht Virenschutz: Einzahl/Mehrzahl und dieselbe Gerätezählung wie die Ansicht (F11)", () => {
  const line = (devices, protectedN) => RR.avKpiLine({ counts: { devices, protected: protectedN, noEffective: 0, outdated: 0, unknown: 0 }, threats: [] });
  assert.match(line(1, 1), /^Virenschutz: 1 von 1 Gerät wirksam geschützt,/);
  assert.match(line(14, 10), /^Virenschutz: 10 von 14 Geräten wirksam geschützt,/);
  // avStats zählt wie GET /api/rmm/av: alle aktiven Geräte, auch ohne Ergebnis und ohne „aus“-Filter.
  const src = require("fs").readFileSync(require("path").join(__dirname, "rmm", "rmm-monthly-report-routes.js"), "utf8");
  const stats = src.slice(src.indexOf("async function avStats"), src.indexOf("async function buildMonthlyReport"));
  assert.doesNotMatch(stats, /EXISTS \(SELECT 1 FROM rmm_av_agents/);
  assert.doesNotMatch(stats, /status !== "off"/);
});
