// SLA mit Geschäftszeiten und Feiertagen (Migration 35, lib/business-calendar.js): Migration, Verwaltung,
// Vertrag, Ticketanlage, Prioritätswechsel, Pause in Geschäftszeit, Console, Demo-Daten.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-sla-cal-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;

const { getDb, openDb, migrate, SCHEMA, MIGRATIONS } = require("../lib/db");
const BC = require("@emha/stack-core/business-calendar");
const settings = require("../lib/settings");
const { computeDueDates, ticketSla } = require("../lib/sla");
const CONSOLE = require("../lib/console");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
const HOUR = 60 * 60 * 1000;
const at = (iso) => Date.parse(iso);
let app;
let server;
let base;
let customerId;

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
const db = () => getDb();
const ticketRow = (id) => db().prepare("SELECT * FROM tickets WHERE id = ?").get(id);
const contractBody = (extra = {}) => ({ customerId, name: `V${Math.random()}`, kind: "flatrate", period: "monat", periodStart: "2026-01-01", ...extra });

before(async () => {
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  customerId = (await call("POST", "/api/customers", { body: { name: "Kalender GmbH" } })).data.id;
});
after(() => server.close());

// --- Migration -----------------------------------------------------------------------------------

test("Migration 35: bestehende Verträge werden ausdrücklich 24/7, bestehende Tickets behalten Fristen und Modus NULL", () => {
  const legacy = openDb(":memory:");
  legacy.exec(SCHEMA);
  const ins = legacy.prepare("INSERT INTO schema_version (version, applied_at) VALUES (?, 0)");
  for (const m of MIGRATIONS.filter((x) => x.version <= 34)) { m.up(legacy); ins.run(m.version); }
  legacy.prepare("INSERT INTO customers (id, name, created_at) VALUES (90, 'K', 0)").run();
  legacy.prepare("INSERT INTO contracts (id, customer_id, name, kind, period, period_start, sla_response_hours, created_at) VALUES (5, 90, 'Alt', 'flatrate', 'monat', '2026-01-01', '{\"hoch\":2}', 0)").run();
  legacy.prepare("INSERT INTO tickets (id, number, customer_id, contract_id, title, sla_response_due_at, sla_resolve_due_at, created_at, updated_at) VALUES (1, 1001, 90, 5, 'T', 111, 222, 0, 0)").run();
  migrate(legacy);
  const c = legacy.prepare("SELECT sla_calendar, sla_24x7_priorities FROM contracts WHERE id = 5").get();
  assert.equal(c.sla_calendar, "24x7");
  assert.equal(c.sla_24x7_priorities, null);
  const t = legacy.prepare("SELECT sla_calendar, sla_response_due_at, sla_resolve_due_at FROM tickets WHERE id = 1").get();
  assert.deepEqual(t, { sla_calendar: null, sla_response_due_at: 111, sla_resolve_due_at: 222 });
  // Ein Altticket ohne Modus läuft in Wanduhrzeit weiter
  const s = ticketSla({ created_at: 0, sla_response_due_at: 111, sla_resolve_due_at: 222, sla_calendar: null }, 50);
  assert.equal(s.remainingMs, 61);
  assert.equal(s.calendar, "24x7");
  assert.doesNotThrow(() => migrate(legacy));
  assert.ok(MIGRATIONS.some((m) => m.version === 35));
});

// --- Verwaltung -----------------------------------------------------------------------------------

test("Verwaltung: Vorgabe Mo–Fr 08–17 in Baden-Württemberg, Länderliste und Feiertage stehen dabei", async () => {
  const r = await call("GET", "/api/settings");
  assert.equal(r.status, 200);
  const cal = r.data.slaCalendar;
  assert.equal(cal.state, "BW");
  assert.deepEqual(cal.hours["1"], [["08:00", "17:00"]]);
  assert.deepEqual(cal.hours["6"], []);
  assert.equal(cal.defaultMode, "24x7");
  assert.equal(cal.source, "vorgabe");
  assert.equal(Object.keys(cal.states).length, 16);
  const year = String(new Date().getFullYear());
  assert.ok(cal.holidays[year].some((h) => h.name === "Fronleichnam"));
  // Die kompilierten Daten gehören nicht in die Antwort
  assert.equal(r.data.slaDefaults.calendar, undefined);
  assert.equal((await call("GET", "/api/meta")).data.defaultSla.calendar, undefined);
});

// Seit Welle 2 der Vereinfachung (2026-11-18) kommen Zeiten, Bundesland und freie Tage aus
// settings › Unternehmen (GET /api/internal/company → Feld `calendar`, lib/stack-company.js). tickets
// speichert den letzten Stand in `company_snapshot` und rechnet damit.
const COMPANY_CAL = { hours: { 1: [["08:00", "12:00"], ["13:00", "17:00"]], 2: [["08:00", "17:00"]], 3: [["08:00", "17:00"]], 4: [["08:00", "17:00"]], 5: [["08:00", "15:00"]], 6: [], 7: [] }, state: "NW", days: [{ from: "2026-12-24", to: "2026-12-24", label: "Heiligabend" }] };
const setCompany = (calendar, extra = {}) => settings.setCompanySnapshot(db(), { at: Date.now(), calendar, signature: "", address: {}, ...extra });
const clearCompany = () => db().prepare("DELETE FROM settings WHERE key = ?").run(settings.KEYS.companySnapshot);

test("Geschäftszeiten aus settings: Anzeige mit Quelle, SLA rechnet mit den settings-Zeiten", async () => {
  setCompany(COMPANY_CAL);
  const got = (await call("GET", "/api/settings")).data.slaCalendar;
  assert.equal(got.source, "settings");
  assert.equal(got.state, "NW");
  assert.deepEqual(got.hours["1"], [["08:00", "12:00"], ["13:00", "17:00"]]);
  assert.deepEqual(got.hours["5"], [["08:00", "15:00"]]);
  assert.deepEqual(got.days, [{ from: "2026-12-24", to: "2026-12-24", label: "Heiligabend" }]);
  const cal = settings.slaCalendar(db());
  assert.equal(cal.state, "NW");
  // Freitag 14:00 + 2 h Geschäftszeit: settings schließt um 15:00 → Montag 09:00 (nicht Freitag 16:00)
  const fri = at("2026-05-08T14:00+02:00");
  assert.equal(BC.addBusinessMs(fri, 2 * HOUR, cal), at("2026-05-11T09:00+02:00"));
  // Mittagspause aus dem zweiten Block zählt nicht: Mo 11:00 + 2 h → 14:00
  assert.equal(BC.addBusinessMs(at("2026-05-11T11:00+02:00"), 2 * HOUR, cal), at("2026-05-11T14:00+02:00"));
  // Fronleichnam gilt in NW, Heiligabend als eigener freier Tag
  assert.equal(BC.isFreeDay(cal, 2026, 5, 4), true);
  assert.equal(BC.isFreeDay(cal, 2026, 11, 24), true);
  // Ticket im Geschäftszeiten-Vertrag bekommt die Frist aus dem settings-Kalender
  const contract = (await call("POST", "/api/contracts", { body: contractBody({ slaCalendar: "business", slaResponseHours: { hoch: 4 } }) })).data.id;
  const t = (await call("POST", "/api/tickets", { body: { customerId, contractId: contract, title: "settings-Zeiten", priority: "hoch" } })).data.id;
  const row = ticketRow(t);
  assert.equal(row.sla_response_due_at, BC.addBusinessMs(row.created_at, 4 * HOUR, cal));
  clearCompany();
});

test("Geschäftszeiten: Rückfall — kaputter settings-Stand → früherer tickets-Wert → Vorgabe", () => {
  // Früher in tickets gespeicherter Kalender (bleibt erhalten, gilt nur ohne settings-Stand)
  settings.writeRaw(db(), settings.KEYS.slaCalendar, JSON.stringify({ ...COMPANY_CAL, state: "BY", defaultMode: "24x7" }), "test");
  assert.equal(settings.slaCalendarInput(db()).source, "tickets-alt");
  assert.equal(settings.slaCalendar(db()).state, "BY");
  // Ein unbrauchbarer settings-Stand (kein Wochentag offen) verdrängt ihn nicht
  setCompany({ hours: { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [], 7: [] }, state: "HH", days: [] });
  assert.equal(settings.slaCalendarInput(db()).source, "tickets-alt");
  // Ein gültiger settings-Stand geht vor
  setCompany(COMPANY_CAL);
  assert.equal(settings.slaCalendarInput(db()).source, "settings");
  // Kaputtes JSON überall → Vorgabe Mo–Fr 08–17 BW
  settings.writeRaw(db(), settings.KEYS.slaCalendar, "{kaputt", "test");
  settings.writeRaw(db(), settings.KEYS.companySnapshot, "{kaputt", "test");
  const input = settings.slaCalendarInput(db());
  assert.equal(input.source, "vorgabe");
  assert.equal(settings.slaCalendar(db()).state, "BW");
  assert.deepEqual(input.hours["5"], [["08:00", "17:00"]]);
  clearCompany();
  settings.writeRaw(db(), settings.KEYS.slaCalendar, JSON.stringify({ defaultMode: "24x7" }), "test");
});

test("Verwaltung: nur der Kalender ohne Vertrag ist in tickets einstellbar, Zeiten werden abgelehnt", async () => {
  const put = await call("PUT", "/api/settings/sla-calendar", { body: { defaultMode: "business" } });
  assert.equal(put.status, 200);
  assert.equal(put.data.slaCalendar.defaultMode, "business");
  const tries = await call("PUT", "/api/settings/sla-calendar", { body: { ...COMPANY_CAL, defaultMode: "24x7" } });
  assert.equal(tries.status, 400);
  assert.match(tries.data.error, /Unternehmen/);
  assert.equal((await call("PUT", "/api/settings/sla-calendar", { body: { defaultMode: "immer" } })).status, 400);
  assert.equal(settings.slaCalendar(db()).defaultMode, "business", "ein abgelehnter Wert ändert nichts");
  // Ein früher gespeicherter Kalender bleibt beim Umschalten erhalten (keine Daten verwerfen)
  settings.writeRaw(db(), settings.KEYS.slaCalendar, JSON.stringify({ ...COMPANY_CAL, defaultMode: "business" }), "test");
  assert.equal((await call("PUT", "/api/settings/sla-calendar", { body: { defaultMode: "24x7" } })).status, 200);
  const raw = JSON.parse(settings.readRaw(db(), settings.KEYS.slaCalendar));
  assert.equal(raw.defaultMode, "24x7");
  assert.equal(raw.state, "NW");
  settings.writeRaw(db(), settings.KEYS.slaCalendar, JSON.stringify({ defaultMode: "24x7" }), "test");
});

test("Verwaltung: Kalender darf nur mit dem Recht „einstellungen.verwalten“ geändert werden", async () => {
  const noRights = { ...AUTH, "X-Authentik-Username": "n.nutzer", "X-Authentik-Groups": "tool-tickets" };
  const r = await call("PUT", "/api/settings/sla-calendar", { body: { defaultMode: "24x7" }, headers: noRights });
  assert.equal(r.status, 403);
});

// --- Vertrag --------------------------------------------------------------------------------------

test("Vertrag: ohne Angabe 24/7 (keine stille Änderung), mit Angabe Geschäftszeiten und 24/7-Prioritäten", async () => {
  const plain = (await call("POST", "/api/contracts", { body: contractBody() })).data.id;
  const c0 = (await call("GET", `/api/contracts/${plain}`)).data;
  assert.equal(c0.slaCalendar, "24x7");
  assert.deepEqual(c0.sla24x7Priorities, []);
  const biz = (await call("POST", "/api/contracts", { body: contractBody({ slaCalendar: "business", sla24x7Priorities: ["kritisch", "hoch"] }) })).data.id;
  const c1 = (await call("GET", `/api/contracts/${biz}`)).data;
  assert.equal(c1.slaCalendar, "business");
  assert.deepEqual(c1.sla24x7Priorities, ["hoch", "kritisch"]);
  // Ein PUT ohne die Felder (Assistent, alter Client) stellt nichts um
  const { usage, renewalState, customerName, slaCalendar, sla24x7Priorities, ...rest } = c1;
  assert.equal((await call("PUT", `/api/contracts/${biz}`, { body: rest })).status, 200);
  const c2 = (await call("GET", `/api/contracts/${biz}`)).data;
  assert.equal(c2.slaCalendar, "business");
  assert.deepEqual(c2.sla24x7Priorities, ["hoch", "kritisch"]);
  // Umschalten auf 24/7 leert die Prioritätenliste
  assert.equal((await call("PUT", `/api/contracts/${biz}`, { body: { ...rest, slaCalendar: "24x7", sla24x7Priorities: ["kritisch"] } })).status, 200);
  const c3 = (await call("GET", `/api/contracts/${biz}`)).data;
  assert.equal(c3.slaCalendar, "24x7");
  assert.deepEqual(c3.sla24x7Priorities, []);
  // Ungültige Werte
  assert.equal((await call("POST", "/api/contracts", { body: contractBody({ slaCalendar: "immer" }) })).status, 400);
  assert.equal((await call("POST", "/api/contracts", { body: contractBody({ slaCalendar: "business", sla24x7Priorities: ["dringend"] }) })).status, 400);
});

// --- Ticketanlage und Fristen -----------------------------------------------------------------------

test("Ticket im Geschäftszeiten-Vertrag: Fristen in Geschäftszeit, Modus am Ticket, Anzeige mit Kalender", async () => {
  const cal = BC.defaultCalendar();
  const contract = (await call("POST", "/api/contracts", { body: contractBody({ slaCalendar: "business", slaResponseHours: { hoch: 4 }, slaResolveHours: { hoch: 24 } }) })).data.id;
  const t = (await call("POST", "/api/tickets", { body: { customerId, contractId: contract, title: "Geschäftszeit", priority: "hoch" } })).data.id;
  const row = ticketRow(t);
  assert.equal(row.sla_calendar, "business");
  assert.equal(row.sla_response_due_at, BC.addBusinessMs(row.created_at, 4 * HOUR, cal));
  assert.equal(row.sla_resolve_due_at, BC.addBusinessMs(row.created_at, 24 * HOUR, cal));
  // Die Frist liegt nie in einer Zeit ohne Uhr: Ende der Reaktionsfrist ist innerhalb der Geschäftszeit
  assert.ok(BC.businessMsBetween(row.created_at, row.sla_response_due_at, cal) === 4 * HOUR);
  const detail = (await call("GET", `/api/tickets/${t}`)).data;
  assert.equal(detail.sla.calendar, "business");
  assert.ok(detail.sla.remainingMs <= 4 * HOUR + 1000 && detail.sla.remainingMs > 3 * HOUR, "Restzeit zählt Geschäftszeit");
  assert.equal(detail.sla.worst, "ok");
  // Liste liefert dieselbe Rechnung wie das Ticket
  const list = (await call("GET", `/api/tickets?customerId=${customerId}&umfang=alle`)).data;
  const inList = (list.tickets || list.items || []).find((x) => x.id === t);
  assert.equal(inList.sla.calendar, "business");
  assert.ok(Math.abs(inList.sla.remainingMs - detail.sla.remainingMs) < 5000);
});

test("Ticket ohne Vertrag und im 24/7-Vertrag: Wanduhr wie bisher; Kalender ohne Vertrag ist einstellbar", async () => {
  const c24 = (await call("POST", "/api/contracts", { body: contractBody({ slaCalendar: "24x7" }) })).data.id;
  const t1 = (await call("POST", "/api/tickets", { body: { customerId, contractId: c24, title: "24/7", priority: "hoch" } })).data.id;
  const r1 = ticketRow(t1);
  assert.equal(r1.sla_calendar, "24x7");
  assert.equal(r1.sla_response_due_at, r1.created_at + 4 * HOUR);
  // Kunde ohne Vertrag (sonst wählt die Anlage automatisch den ersten aktiven Vertrag)
  const bare = (await call("POST", "/api/customers", { body: { name: "Ohne Vertrag GmbH" } })).data.id;
  const t2 = (await call("POST", "/api/tickets", { body: { customerId: bare, title: "Ohne Vertrag", priority: "hoch" } })).data.id;
  assert.equal(ticketRow(t2).sla_response_due_at, ticketRow(t2).created_at + 4 * HOUR);
  // Vorgabe ohne Vertrag auf Geschäftszeiten stellen
  assert.equal((await call("PUT", "/api/settings/sla-calendar", { body: { defaultMode: "business" } })).status, 200);
  const t3 = (await call("POST", "/api/tickets", { body: { customerId: bare, title: "Ohne Vertrag Geschäftszeit", priority: "hoch" } })).data.id;
  const r3 = ticketRow(t3);
  assert.equal(r3.sla_calendar, "business");
  assert.equal(r3.sla_response_due_at, BC.addBusinessMs(r3.created_at, 4 * HOUR, BC.defaultCalendar()));
  assert.equal((await call("PUT", "/api/settings/sla-calendar", { body: { defaultMode: "24x7" } })).status, 200);
});

test("Priorität kritisch darf 24/7 laufen; Prioritätswechsel schaltet den Modus am Ticket um", async () => {
  const cal = BC.defaultCalendar();
  const contract = (await call("POST", "/api/contracts", { body: contractBody({ slaCalendar: "business", sla24x7Priorities: ["kritisch"] }) })).data.id;
  const t = (await call("POST", "/api/tickets", { body: { customerId, contractId: contract, title: "Kritisch 24/7", priority: "kritisch" } })).data.id;
  let row = ticketRow(t);
  assert.equal(row.sla_calendar, "24x7");
  assert.equal(row.sla_response_due_at, row.created_at + 1 * HOUR);
  await call("PATCH", `/api/tickets/${t}`, { body: { priority: "normal" } });
  row = ticketRow(t);
  assert.equal(row.sla_calendar, "business");
  assert.equal(row.sla_response_due_at, BC.addBusinessMs(row.created_at, 8 * HOUR, cal));
  await call("PATCH", `/api/tickets/${t}`, { body: { priority: "kritisch" } });
  assert.equal(ticketRow(t).sla_calendar, "24x7");
});

test("Vertragswechsel am Ticket rechnet in den Kalender des neuen Vertrags um", async () => {
  const cal = BC.defaultCalendar();
  const c24 = (await call("POST", "/api/contracts", { body: contractBody({ slaCalendar: "24x7" }) })).data.id;
  const cBiz = (await call("POST", "/api/contracts", { body: contractBody({ slaCalendar: "business" }) })).data.id;
  const t = (await call("POST", "/api/tickets", { body: { customerId, contractId: c24, title: "Wechsel", priority: "normal" } })).data.id;
  const before = ticketRow(t);
  assert.equal(before.sla_calendar, "24x7");
  const put = await call("PUT", `/api/tickets/${t}`, { body: { customerId, contractId: cBiz, title: "Wechsel", description: "", category: "", reporterName: "", reporterEmail: "" } });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  const after1 = ticketRow(t);
  assert.equal(after1.sla_calendar, "business");
  assert.equal(after1.sla_response_due_at, BC.addBusinessMs(after1.created_at, 8 * HOUR, cal));
});

// --- Pause in Geschäftszeit ------------------------------------------------------------------------

test("SLA-Pause in Geschäftszeit: pausierte Geschäftszeit wird gespeichert, Fristen wandern um genau sie", async () => {
  const cal = BC.defaultCalendar();
  const contract = (await call("POST", "/api/contracts", { body: contractBody({ slaCalendar: "business", slaPauseWaiting: true }) })).data.id;
  const t = (await call("POST", "/api/tickets", { body: { customerId, contractId: contract, title: "Pause Geschäftszeit", priority: "normal" } })).data.id;
  await call("PATCH", `/api/tickets/${t}`, { body: { status: "wartet_kunde" } });
  assert.ok(ticketRow(t).sla_paused_at, "Pause läuft");
  // Pause auf letzten Freitag 16:00 (Berlin) zurückdatieren: über ein Wochenende hinweg
  const pausedAt = Date.now() - 9 * 24 * HOUR;
  // Lösungsfrist weit nach vorn: mit pausedAt + 30 h landete die verschobene Frist je nach Wochentag
  // genau auf „jetzt“, galt beim Prioritätswechsel als verletzt (keepBreaches) und blieb stehen.
  db().prepare("UPDATE tickets SET sla_paused_at = ?, sla_response_due_at = ?, sla_resolve_due_at = ? WHERE id = ?").run(pausedAt, pausedAt + 3 * HOUR, pausedAt + 30 * 24 * HOUR, t);
  const before = ticketRow(t);
  await call("PATCH", `/api/tickets/${t}`, { body: { status: "offen" } });
  const after1 = ticketRow(t);
  assert.equal(after1.sla_paused_at, null);
  const expectedDelta = BC.businessMsBetween(pausedAt, Date.now(), cal);
  assert.ok(Math.abs(after1.sla_paused_ms - expectedDelta) < 10000, `pausierte Geschäftszeit ${after1.sla_paused_ms} ≈ ${expectedDelta}`);
  assert.ok(after1.sla_paused_ms < 9 * 24 * HOUR, "weniger als die Wanduhrzeit (Wochenende zählt nicht)");
  assert.equal(after1.sla_response_due_at, BC.addBusinessMs(before.sla_response_due_at, after1.sla_paused_ms, cal));
  assert.equal(after1.sla_resolve_due_at, BC.addBusinessMs(before.sla_resolve_due_at, after1.sla_paused_ms, cal));
  const detail = (await call("GET", `/api/tickets/${t}`)).data;
  const resume = detail.events.find((e) => e.kind === "sla_resume");
  assert.equal(resume.payload.dauerMinuten, Math.round((Date.now() - pausedAt) / 60000));
  assert.equal(resume.payload.geschaeftszeitMinuten, Math.round(after1.sla_paused_ms / 60000));
  // Prioritätswechsel danach: Neuberechnung mit der gespeicherten Geschäftszeit-Pause kommt auf dieselbe Rechnung
  await call("PATCH", `/api/tickets/${t}`, { body: { priority: "hoch" } });
  const after2 = ticketRow(t);
  const contractRow = db().prepare("SELECT * FROM contracts WHERE id = ?").get(contract);
  const expected = computeDueDates({ createdAt: after2.created_at, priority: "hoch", contract: contractRow, defaults: settings.slaDefaults(db()), pausedMs: after1.sla_paused_ms });
  assert.equal(after2.sla_resolve_due_at, expected.slaResolveDueAt);
});

test("SLA-Pause im 24/7-Ticket bleibt Wanduhr (Altverhalten)", async () => {
  const contract = (await call("POST", "/api/contracts", { body: contractBody({ slaCalendar: "24x7", slaPauseWaiting: true }) })).data.id;
  const t = (await call("POST", "/api/tickets", { body: { customerId, contractId: contract, title: "Pause 24/7", priority: "normal" } })).data.id;
  await call("PATCH", `/api/tickets/${t}`, { body: { status: "wartet_kunde" } });
  db().prepare("UPDATE tickets SET sla_paused_at = ? WHERE id = ?").run(Date.now() - 5 * 24 * HOUR, t);
  const before = ticketRow(t);
  await call("PATCH", `/api/tickets/${t}`, { body: { status: "offen" } });
  const after1 = ticketRow(t);
  assert.ok(Math.abs(after1.sla_paused_ms - 5 * 24 * HOUR) < 10000);
  assert.equal(after1.sla_resolve_due_at - before.sla_resolve_due_at, after1.sla_paused_ms);
  const resume = (await call("GET", `/api/tickets/${t}`)).data.events.find((e) => e.kind === "sla_resume");
  assert.equal(resume.payload.geschaeftszeitMinuten, undefined);
});

// --- Console, Wache, Berichte --------------------------------------------------------------------

test("Console: „SLA bald“ nennt die Frist selbst (nicht jetzt + Geschäftszeit-Restzeit) und rechnet in Geschäftszeit", () => {
  const cal = BC.defaultCalendar();
  const created = at("2026-05-08T16:30+02:00");
  const due = BC.addBusinessMs(created, 4 * HOUR, cal); // Mo 11:30
  const row = { id: 1, number: 1001, created_at: created, sla_response_due_at: due, sla_resolve_due_at: due + 20 * HOUR, sla_calendar: "business", status: "offen", assignee: "a.schmidt" };
  const now = at("2026-05-11T10:00+02:00"); // Montag, 1,5 h Geschäftszeit übrig
  const hit = CONSOLE.classify(row, now, { ...CONSOLE.dayBounds(now), calendar: cal });
  assert.equal(hit.key, "sla_bald");
  assert.match(hit.problem, /90 Minuten/);
  assert.equal(CONSOLE.dueFor("sla_bald", row, now, cal).dueAt, new Date(due).toISOString());
  // Freitag Abend (Wanduhr: 65 h vor der Frist) ist noch nicht „bald“ — Geschäftszeit: 3,5 h
  const friEvening = at("2026-05-08T17:30+02:00");
  assert.equal(CONSOLE.classify(row, friEvening, { ...CONSOLE.dayBounds(friEvening), calendar: cal }), null);
});

test("SLA-Wache: „wird knapp“ misst Geschäftszeit (Altticket in Wanduhr bleibt unverändert)", async () => {
  const contract = (await call("POST", "/api/contracts", { body: contractBody({ slaCalendar: "business" }) })).data.id;
  const mk = async (title, mode) => {
    const t = (await call("POST", "/api/tickets", { body: { customerId, contractId: contract, title, priority: "hoch" } })).data.id;
    // Montag 16:30 Berlin; Frist Dienstag 08:30 — Geschäftszeit übrig: 30 min + 30 min = 1 h (Wanduhr: 16 h)
    const due = at("2026-05-12T08:30+02:00");
    db().prepare("UPDATE tickets SET created_at = ?, sla_response_due_at = ?, sla_resolve_due_at = ?, sla_calendar = ? WHERE id = ?").run(at("2026-05-11T08:00+02:00"), due, due + 24 * HOUR, mode, t);
    return t;
  };
  const business = await mk("Wache Geschäftszeit", "business");
  const legacy = await mk("Wache Wanduhr", null);
  const out = await app.runMinuteJob(at("2026-05-11T16:30+02:00"));
  assert.ok(out.slaAtRisk.includes(business), "Geschäftszeit-Ticket wird gemeldet");
  assert.ok(!out.slaAtRisk.includes(legacy), "Wanduhr-Ticket noch nicht (16 h bis zur Frist)");
  const ev = db().prepare("SELECT payload FROM ticket_events WHERE ticket_id = ? AND kind = 'sla_at_risk'").get(business);
  assert.equal(JSON.parse(ev.payload).restMinuten, 60);
});

// --- Demo-Daten ------------------------------------------------------------------------------------

test("Demo: Musterbau-Vertrag steht auf Geschäftszeiten, bestehender Demo-Vertrag wird nachgezogen (idempotent)", () => {
  const { run } = require("../seed-demo");
  const first = run();
  assert.equal(first.contractsCreated, 3);
  const musterbau = db().prepare("SELECT c.sla_calendar FROM contracts c JOIN customers k ON k.id = c.customer_id WHERE k.name = 'Musterbau GmbH'").get();
  assert.equal(musterbau.sla_calendar, "business");
  const others = db().prepare("SELECT c.sla_calendar FROM contracts c JOIN customers k ON k.id = c.customer_id WHERE k.name <> 'Musterbau GmbH' AND k.name IN ('Zahnarztpraxis Dr. Beispiel', 'Kanzlei Muster & Partner')").all();
  assert.ok(others.every((c) => c.sla_calendar === "24x7"));
  // Tickets des Musterbau-Vertrags rechnen in Geschäftszeit
  const tickets = db().prepare("SELECT t.sla_calendar FROM tickets t JOIN customers k ON k.id = t.customer_id WHERE k.name = 'Musterbau GmbH'").all();
  assert.ok(tickets.length >= 4 && tickets.every((t) => t.sla_calendar === "business"));
  // Bestand vor dem Kalender: Vertrag steht (Migration) auf 24/7 -> der zweite Lauf zieht ihn nach
  db().prepare("UPDATE contracts SET sla_calendar = '24x7' WHERE name = 'Wartung Basis 10 h'").run();
  const second = run();
  assert.equal(second.contractsCreated, 0);
  assert.equal(second.contractsUpdated, 1);
  assert.equal(db().prepare("SELECT sla_calendar FROM contracts WHERE name = 'Wartung Basis 10 h'").get().sla_calendar, "business");
  assert.equal(run().contractsUpdated, 0);
});
