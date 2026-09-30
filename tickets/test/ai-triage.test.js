// KI-Einordnung neuer Tickets: Parser/Schema, Maskierung, Bremse, Kandidaten, Asynchronität und der
// ganze Weg über HTTP mit einem Fake-Modell (es geht nie ein Aufruf ins Netz).
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-ai-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const AI = require("../lib/ai-triage");
const dbLib = require("../lib/db");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
let app;
let server;
let base;
let db;
let customerId;

async function call(method, url, { body } = {}) {
  const res = await fetch(base + url, { method, headers: { ...AUTH, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
const settings = (patch = {}) => call("PUT", "/api/settings/ai-triage", { body: { enabled: true, autoCategory: false, autoTeam: false, maxPerHour: 30, ...patch } });
const good = (o = {}) => JSON.stringify({ summary: "Der Drucker im Büro druckt nicht mehr.", category: "Störung", priority: "hoch", team: "Werkstatt", customerId: null, deviceKey: null, ...o });
let reply = good();
let lastRequest = null;
const logs = [];

before(async () => {
  app = createApp();
  app.setKiModel(async (request) => {
    lastRequest = request;
    return typeof reply === "function" ? reply(request) : reply;
  });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  db = dbLib.getDb();
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
});
after(() => server.close());

async function newTicket(title = "Drucker druckt nicht", description = "Seit heute früh kommt nichts mehr aus dem Drucker im Büro.") {
  const r = await call("POST", "/api/tickets", { body: { customerId, title, description } });
  assert.equal(r.status, 201);
  await app.settleKiTriage();
  return r.data.id;
}
const detail = async (id) => (await call("GET", `/api/tickets/${id}`)).data;
const usage = () => AI.usageSummary(db).total;

// --- Reine Bausteine -------------------------------------------------------------------------------
test("Maskierung: E-Mail, Telefon und IBAN verschwinden, IP-Adressen, Datum und kurze Zahlen bleiben", () => {
  const out = AI.maskPersonalData("Mail an petra.muster@firma-x.de, Tel +49 731 1234567 oder 0731/123456-0. IBAN DE89 3704 0044 0532 0130 00. Server 192.168.10.5 Fehler 0x80070005 seit 12.05.2026, T-1042.");
  assert.doesNotMatch(out, /petra|firma-x|1234567|123456-0|DE89|0532/);
  assert.match(out, /\[E-Mail\]/);
  assert.match(out, /\[Telefon\]/);
  assert.match(out, /\[IBAN\]/);
  assert.match(out, /192\.168\.10\.5/);
  assert.match(out, /0x80070005/);
  assert.match(out, /12\.05\.2026/);
  assert.match(out, /T-1042/);
});

test("Text fürs Modell: gekürzt auf etwa 4000 Zeichen, nur Titel und Beschreibung", () => {
  const t = AI.buildTicketText({ title: "T".repeat(500), description: "x".repeat(20000), reporter_email: "geheim@example.test", reporter_name: "Geheim" });
  assert.ok(t.title.length <= 300);
  assert.ok(t.title.length + t.description.length <= AI.MAX_TEXT + 5);
  assert.deepEqual(Object.keys(t).sort(), ["description", "title"]);
});

test("Parser: kaputte, abgeschnittene und fremde Ausgaben ergeben null, nie eine Ausnahme", () => {
  assert.deepEqual(AI.parseModelJson('```json\n{"summary":"a"}\n```'), { summary: "a" });
  assert.deepEqual(AI.parseModelJson('Klar! {"summary":"b"} Gruß'), { summary: "b" });
  for (const bad of ['{"summary":', "kein json", "", null, undefined, "[1,2]", "{", "}{", "```", '{"a": undefined}']) assert.equal(AI.parseModelJson(bad), null, String(bad));
});

const CTX = { categories: ["Störung", "Anfrage"], teams: [{ id: 7, name: "Werkstatt" }], customers: [{ id: 5, name: "Ostermann Bau GmbH" }], devices: [{ key: "g3", name: "SRV-01", ref: { app: "doku", deviceId: "3", key: "g3", name: "SRV-01", customerCentralId: "c1" } }] };

test("Schema: nur Werte aus den Whitelists, Fremdes fällt einzeln weg", () => {
  const v = AI.validateSuggestion({ summary: " Ein  Satz. ", category: "störung", priority: "HOCH", team: "Werkstatt", customerId: 5, deviceKey: "g3" }, CTX);
  assert.equal(v.summary, "Ein Satz.");
  assert.equal(v.category, "Störung");
  assert.equal(v.priority, "hoch");
  assert.equal(v.teamId, 7);
  assert.deepEqual(v.customer, { id: 5, name: "Ostermann Bau GmbH" });
  assert.equal(v.device.key, "g3");
  const w = AI.validateSuggestion({ summary: "x", category: "Erfunden", priority: "extrem", team: "Nachtschicht", customerId: 999, deviceKey: "g99" }, CTX);
  assert.equal(w.category, null);
  assert.equal(w.priority, null);
  assert.equal(w.teamId, null);
  assert.equal(w.customer, null);
  assert.equal(w.device, null);
});

test("Schema: falsche Typen und fehlende Kurzfassung verwerfen die ganze Antwort", () => {
  const bads = [null, [], "text", {}, { summary: "" }, { summary: 5 }, { summary: "x", category: 3 }, { summary: "x", priority: {} }, { summary: "x", team: ["Werkstatt"] }, { summary: "x", customerId: {} }, { summary: "x", deviceKey: 3 }, { summary: "   " }];
  for (const b of bads) assert.equal(AI.validateSuggestion(b, CTX), null, JSON.stringify(b));
});

test("Kunden-Kandidaten: nur per Name im Text oder Absenderdomain, höchstens fünf", () => {
  const d = dbLib.openDb(":memory:");
  dbLib.migrate(d);
  const ins = d.prepare("INSERT INTO customers (name, active, created_at) VALUES (?, 1, ?)");
  for (const n of ["Ostermann Bau GmbH", "Zahnarztpraxis Dr. Beispiel", "Kanzlei Muster & Partner", "Kanzlei Ganz Anders"]) ins.run(n, Date.now());
  const un = dbLib.unassignedCustomerId(d);
  const byText = AI.customerCandidates(d, { text: "Hallo, hier ist die Ostermann Bau, unser Drucker streikt", reporterEmail: "x@gmail.com", unassignedId: un });
  assert.deepEqual(byText.map((c) => c.name), ["Ostermann Bau GmbH"]);
  const byDomain = AI.customerCandidates(d, { text: "Drucker kaputt", reporterEmail: "chef@ostermann-bau.de", unassignedId: un });
  assert.deepEqual(byDomain.map((c) => c.name), ["Ostermann Bau GmbH"]);
  assert.deepEqual(AI.customerCandidates(d, { text: "Drucker kaputt", reporterEmail: "chef@gmail.com", unassignedId: un }), []);
  assert.ok(!AI.customerCandidates(d, { text: "Kanzlei Kanzlei Kanzlei", reporterEmail: "", unassignedId: un }).some((c) => c.name === "Unzugeordnet"));
});

test("Geräte-Kandidaten: nur Geräte, deren Name im Text steht", () => {
  const devs = [{ key: "g1", name: "SRV-01" }, { key: "g2", name: "PC-Empfang" }, { key: "g3", name: "AB" }];
  assert.deepEqual(AI.deviceCandidates(devs, "Auf srv 01 startet der Dienst nicht, auch AB geht nicht").map((d) => d.key), ["g1"]);
  assert.deepEqual(AI.deviceCandidates(devs, "Nichts Passendes"), []);
});

test("Ähnliche Tickets: offene desselben Kunden mit mindestens zwei gemeinsamen Stichwörtern", () => {
  const d = dbLib.openDb(":memory:");
  dbLib.migrate(d);
  const cust = d.prepare("INSERT INTO customers (name, active, created_at) VALUES ('K', 1, 1)").run().lastInsertRowid;
  const other = d.prepare("INSERT INTO customers (name, active, created_at) VALUES ('L', 1, 1)").run().lastInsertRowid;
  const t = d.prepare("INSERT INTO tickets (number, customer_id, title, description, status, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'intern', 1, 1)");
  const a = t.run(1001, cust, "Drucker Empfang druckt nicht", "", "offen").lastInsertRowid;
  t.run(1002, cust, "Drucker Empfang Toner leer", "", "offen");
  t.run(1003, cust, "Drucker Empfang alter Fall", "", "geloest");
  t.run(1004, other, "Drucker Empfang beim anderen Kunden", "", "offen");
  t.run(1005, cust, "Monitor flackert", "", "offen");
  const row = d.prepare("SELECT * FROM tickets WHERE id = ?").get(a);
  const hits = AI.similarOpenTickets(d, row, { unassignedId: -1 });
  assert.deepEqual(hits.map((h) => h.number), [1002]);
});

test("Bremse: nach n Aufrufen in der Stunde keine weiteren, der Zähler nennt die Gebremsten", () => {
  const d = dbLib.openDb(":memory:");
  dbLib.migrate(d);
  const now = Date.UTC(2026, 8, 30, 10, 15);
  assert.equal(AI.reserveCall(d, now, 2), true);
  assert.equal(AI.reserveCall(d, now + 1000, 2), true);
  assert.equal(AI.reserveCall(d, now + 2000, 2), false);
  assert.equal(AI.reserveCall(d, now + 3000, 2), false);
  assert.equal(AI.reserveCall(d, now + 3600 * 1000, 2), true, "neue Stunde, neues Kontingent");
  const u = AI.usageSummary(d, now + 3600 * 1000);
  assert.equal(u.total.calls, 3);
  assert.equal(u.total.throttled, 2);
});

test("Einstellungen: kaputte Werte fallen auf die Vorgabe (aus, 30), Eingaben werden abgelehnt", () => {
  const d = dbLib.openDb(":memory:");
  dbLib.migrate(d);
  assert.deepEqual(AI.readSettings(d), { enabled: false, autoCategory: false, autoTeam: false, maxPerHour: 30 });
  d.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('ai_triage_max_per_hour', 'abc', 1)").run();
  assert.equal(AI.readSettings(d).maxPerHour, 30);
  assert.ok(AI.validateSettings({ enabled: "ja", autoCategory: false, autoTeam: false, maxPerHour: 5 }).error);
  assert.ok(AI.validateSettings({ enabled: true, autoCategory: false, autoTeam: false, maxPerHour: 0 }).error);
  assert.ok(AI.validateSettings({ enabled: true, autoCategory: false, autoTeam: false, maxPerHour: 1001 }).error);
  assert.ok(AI.validateSettings({ enabled: true, autoCategory: false, autoTeam: false, maxPerHour: 2.5 }).error);
  assert.ok(AI.validateSettings({ enabled: true, autoCategory: false, autoTeam: true, maxPerHour: 10 }).value);
});

test("Modell: Vorgabe Haiku, per Umgebungsvariable überschreibbar", () => {
  assert.equal(AI.modelName({}), "claude-haiku-4-5-20251001");
  assert.equal(AI.modelName({ TICKETS_AI_MODEL: "claude-sonnet-4-5" }), "claude-sonnet-4-5");
  assert.equal(AI.modelName({ TICKETS_AI_MODEL: "böse; rm -rf" }), "claude-haiku-4-5-20251001");
});

// --- Über HTTP mit Fake-Modell ------------------------------------------------------------------------
test("Vorgabe AUS: ohne Schalter kein Modellaufruf, das ticket entsteht ganz normal", async () => {
  lastRequest = null;
  const id = await newTicket();
  assert.equal(lastRequest, null);
  assert.equal((await detail(id)).aiSuggestion, null);
  const cfg = (await call("GET", "/api/settings")).data.aiTriage;
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.maxPerHour, 30);
  assert.equal(cfg.model, "claude-haiku-4-5-20251001");
});

test("Einstellung speichern und Ungültiges ablehnen", async () => {
  assert.equal((await call("PUT", "/api/settings/ai-triage", { body: { enabled: true } })).status, 400);
  assert.equal((await settings({ maxPerHour: 0 })).status, 400);
  const r = await settings({ maxPerHour: 50 });
  assert.equal(r.status, 200);
  assert.equal(r.data.aiTriage.enabled, true);
  assert.equal(r.data.aiTriage.maxPerHour, 50);
  await settings();
});

test("Vorschlag: Karte in der Ticketakte, Anfrage enthält nur Titel und Beschreibung ohne Mailadressen", async () => {
  reply = good();
  const id = await newTicket("Drucker druckt nicht", "Kontakt petra@musterbau.example, Tel 0731 5551234. Seit heute nichts mehr.");
  const d = await detail(id);
  assert.ok(d.aiSuggestion, "Vorschlag fehlt");
  assert.match(d.aiSuggestion.summary, /Drucker/);
  const keys = d.aiSuggestion.fields.map((f) => f.key).sort();
  assert.deepEqual(keys, ["category", "priority", "team"], "manuell angelegt: noch keine Kategorie, Priorität und Gruppe");
  const sent = JSON.stringify(lastRequest);
  assert.doesNotMatch(sent, /petra@|5551234/);
  assert.match(sent, /\[E-Mail\]/);
  assert.equal(lastRequest.model, "claude-haiku-4-5-20251001");
  // Vorschlag ändert nichts.
  assert.equal(d.priority, "normal");
  assert.equal(d.teamId, null);
  assert.ok(d.events.some((e) => e.kind === "ai_suggested"));
});

test("Übernehmen einzeln: nur dieses Feld ändert sich, Verlauf nennt den Übernehmenden", async () => {
  reply = good();
  const id = await newTicket("Netzwerk langsam", "Das Netzwerk ist seit Stunden sehr langsam.");
  const r = await call("POST", `/api/tickets/${id}/ai-suggestion/apply`, { body: { fields: ["priority"] } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.applied, ["priority"]);
  const d = await detail(id);
  assert.equal(d.priority, "hoch");
  assert.equal(d.teamId, null);
  assert.deepEqual(d.aiSuggestion.fields.map((f) => f.key), ["category", "team"], "Rest bleibt offen");
  const ev = d.events.find((e) => e.kind === "ai_applied");
  assert.equal(ev.actor, "a.schmidt");
  assert.equal(ev.payload.felder[0].nach, "Hoch");
  assert.ok(d.events.some((e) => e.kind === "priority"), "auch der normale Prioritätseintrag steht im Verlauf");
});

test("Alle übernehmen: Gruppe gesetzt, Vorschlag danach abgeschlossen", async () => {
  reply = good({ category: "Anfrage" });
  const id = await newTicket("Neues Notebook", "Wir brauchen ein Notebook für die neue Kollegin.");
  const r = await call("POST", `/api/tickets/${id}/ai-suggestion/apply`, { body: { fields: "all" } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.applied.sort(), ["category", "priority", "team"]);
  const d = await detail(id);
  assert.equal(d.category, "Anfrage");
  assert.equal(d.teamName, "Werkstatt");
  assert.equal(d.aiSuggestion, null);
  assert.equal((await call("POST", `/api/tickets/${id}/ai-suggestion/apply`, { body: { fields: "all" } })).status, 404);
});

test("Übernehmen lehnt nicht vorgeschlagene und ungültige Felder ab", async () => {
  reply = good();
  const id = await newTicket("Scanner defekt", "Der Scanner am Empfang zieht kein Papier ein.");
  assert.equal((await call("POST", `/api/tickets/${id}/ai-suggestion/apply`, { body: { fields: ["customer"] } })).status, 400);
  assert.equal((await call("POST", `/api/tickets/${id}/ai-suggestion/apply`, { body: { fields: [] } })).status, 400);
  assert.equal((await call("POST", `/api/tickets/${id}/ai-suggestion/apply`, { body: {} })).status, 400);
  assert.equal((await call("POST", `/api/tickets/999999/ai-suggestion/apply`, { body: { fields: "all" } })).status, 404);
});

test("Verwerfen: Karte weg, nichts geändert, Verlauf mit Namen", async () => {
  reply = good();
  const id = await newTicket("Maus hakt", "Die Maus am Arbeitsplatz 3 hakt.");
  assert.equal((await call("POST", `/api/tickets/${id}/ai-suggestion/discard`)).status, 200);
  const d = await detail(id);
  assert.equal(d.aiSuggestion, null);
  assert.equal(d.priority, "normal");
  assert.ok(d.events.some((e) => e.kind === "ai_discarded" && e.actor === "a.schmidt"));
  assert.equal((await call("POST", `/api/tickets/${id}/ai-suggestion/discard`)).status, 404);
});

test("Priorität wird nie automatisch gesetzt; Kategorie/Gruppe nur mit Schalter und nur wo niemand gewählt hat", async () => {
  await settings({ autoCategory: true, autoTeam: true });
  reply = good({ category: "Anfrage", priority: "kritisch", team: "Werkstatt" });
  // Von Hand angelegt: die Kategorie bleibt (Wahl des Anlegers, hier leer), Gruppe war leer (wird gesetzt).
  const manual = await newTicket("Auto-Test manuell", "Beschreibung zum Auto-Test.");
  const dm = await detail(manual);
  assert.equal(dm.category, null);
  assert.equal(dm.priority, "normal");
  assert.equal(dm.teamName, "Werkstatt");
  const auto = dm.events.find((e) => e.kind === "ai_applied");
  assert.equal(auto.actor, null);
  assert.equal(auto.payload.auto, true);
  assert.ok(dm.aiSuggestion.fields.some((f) => f.key === "priority"), "Priorität bleibt Vorschlag");
  // Per Mail: auch die Kategorie wird übernommen.
  const un = dbLib.unassignedCustomerId(db);
  const mail = await app.mailHooks.createTicketFromMail({ customerId: un, title: "Auto-Test Mail", description: "Bitte um ein Angebot für zwei Monitore.", reporterName: "X", reporterEmail: "x@example.test", lookupSource: "keiner", mxAuthenticated: false });
  await app.settleKiTriage();
  const dmail = await detail(mail.id);
  assert.equal(dmail.category, "Anfrage");
  assert.equal(dmail.priority, "normal");
  await settings();
});

test("Kunde: nur Kandidaten des Servers, nur beim Sammelkunden, Übernehmen hängt das Ticket um", async () => {
  const ost = (await call("POST", "/api/customers", { body: { name: "Ostermann Bau GmbH" } })).data.id;
  const un = dbLib.unassignedCustomerId(db);
  // Das Modell nennt einen Kunden, der KEIN Kandidat ist → wird verworfen.
  reply = good({ customerId: customerId });
  const t1 = await app.mailHooks.createTicketFromMail({ customerId: un, title: "Frage", description: "Drucker der Firma Ostermann Bau streikt", reporterName: "P", reporterEmail: "p@gmail.com", lookupSource: "keiner", mxAuthenticated: false });
  await app.settleKiTriage();
  assert.ok(!(await detail(t1.id)).aiSuggestion.fields.some((f) => f.key === "customer"));
  // Kandidat gewählt → Vorschlag; Übernehmen ändert den Kunden mit Verlauf.
  reply = good({ customerId: ost });
  const t2 = await app.mailHooks.createTicketFromMail({ customerId: un, title: "Frage 2", description: "Drucker der Firma Ostermann Bau streikt wieder", reporterName: "P", reporterEmail: "p@gmail.com", lookupSource: "keiner", mxAuthenticated: false });
  await app.settleKiTriage();
  assert.match(JSON.stringify(lastRequest), /Ostermann Bau GmbH/);
  const d = await detail(t2.id);
  assert.ok(d.aiSuggestion.fields.some((f) => f.key === "customer" && f.suggested === "Ostermann Bau GmbH"));
  const r = await call("POST", `/api/tickets/${t2.id}/ai-suggestion/apply`, { body: { fields: ["customer"] } });
  assert.deepEqual(r.data.applied, ["customer"]);
  const after = await detail(t2.id);
  assert.equal(after.customerId, ost);
  assert.ok(after.events.some((e) => e.kind === "ticket_changed" && e.payload.felder && e.payload.felder.kunde));
  // Ticket eines echten Kunden: kein Kundenvorschlag, Kandidatenliste leer.
  reply = good({ customerId: ost });
  const t3 = await newTicket("Anderer Fall", "Text zum anderen Fall bei Musterbau.");
  assert.ok(!(await detail(t3)).aiSuggestion.fields.some((f) => f.key === "customer"));
});

test("Fehler des Modells: Ticket entsteht trotzdem, kein Vorschlag, Zähler zählt den Fehler", async () => {
  const before = usage();
  reply = () => { throw new Error("API down (sk-ant-geheim)"); };
  const id = await newTicket("Fehlerfall", "Das Modell wirft.");
  assert.equal((await detail(id)).aiSuggestion, null);
  assert.equal(usage().failed, before.failed + 1);
  reply = good();
});

test("Kaputte oder fremde Antworten: kein Vorschlag, gezählt als abgelehnt", async () => {
  const before = usage();
  for (const bad of ["Ich kann das nicht.", '{"summary":', '{"summary":42}', "[]", '{"category":"Störung"}']) {
    reply = bad;
    const id = await newTicket(`Kaputt ${bad.slice(0, 8)}`, "Text");
    assert.equal((await detail(id)).aiSuggestion, null, bad);
  }
  assert.equal(usage().rejected, before.rejected + 5);
  reply = good();
});

test("Asynchron: ein hängendes Modell hält die Anlage nicht auf", async () => {
  let release;
  reply = () => new Promise((resolve) => { release = () => resolve(good()); });
  const t0 = Date.now();
  const r = await call("POST", "/api/tickets", { body: { customerId, title: "Hängt", description: "Modell antwortet spät" } });
  assert.equal(r.status, 201);
  assert.ok(Date.now() - t0 < 1500);
  assert.equal((await detail(r.data.id)).aiSuggestion, null, "noch kein Vorschlag");
  await new Promise((res) => setTimeout(res, 50));
  release();
  await app.settleKiTriage();
  assert.ok((await detail(r.data.id)).aiSuggestion, "Vorschlag kommt nach");
  reply = good();
});

test("Zeitüberschreitung: das Modell antwortet nie, der Lauf endet mit Fehler", async () => {
  const triage = AI.createTriage({
    db,
    addEvent: () => {},
    callModel: () => new Promise(() => {}),
    isConfigured: () => true,
    unassignedId: () => dbLib.unassignedCustomerId(db),
    fetchDevices: async () => ({ available: false, devices: [] }),
    timeoutMs: 30,
    log: (m) => logs.push(m),
  });
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Timeout", description: "x" } })).data.id;
  await app.settleKiTriage();
  db.prepare("DELETE FROM ticket_ai_suggestions WHERE ticket_id = ?").run(id);
  const before = usage().failed;
  const res = await triage.run(id, { force: true });
  assert.equal(res.status, "fehler");
  assert.equal(usage().failed, before + 1);
  assert.ok(logs.some((m) => /Zeitüberschreitung/.test(m)));
});

test("Bremse über HTTP: über der Grenze gibt es keinen Vorschlag mehr", async () => {
  db.prepare("DELETE FROM ai_usage").run();
  await settings({ maxPerHour: 2 });
  reply = good();
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push(await newTicket(`Bremse ${i}`, "Text zur Bremse."));
  const got = [];
  for (const id of ids) got.push(!!(await detail(id)).aiSuggestion);
  assert.deepEqual(got, [true, true, false]);
  assert.equal(usage().throttled, 1);
  await settings();
});

test("Ohne Schlüssel und ohne Fake-Modell (Produktionspfad) entsteht kein Aufruf", async () => {
  const triage = AI.createTriage({ db, addEvent: () => {}, callModel: async () => { throw new Error("darf nicht laufen"); }, isConfigured: () => false, unassignedId: () => 1, fetchDevices: async () => ({}) });
  assert.equal((await triage.run(1, { force: true })).status, "nicht-konfiguriert");
});

test("Folgevorgänge, Alarme und Wartungspläne werden nicht eingeordnet (Quelle)", async () => {
  const triage = AI.createTriage({ db, addEvent: () => {}, callModel: async () => good(), isConfigured: () => true, unassignedId: () => 0, fetchDevices: async () => ({}) });
  const id = (await call("POST", "/api/tickets", { body: { customerId, title: "Quelle", description: "x" } })).data.id;
  await app.settleKiTriage();
  db.prepare("DELETE FROM ticket_ai_suggestions WHERE ticket_id = ?").run(id);
  db.prepare("UPDATE tickets SET source = 'monitoring' WHERE id = ?").run(id);
  assert.equal((await triage.run(id, { force: true })).status, "quelle");
});

test("Verwaltung zeigt Nutzung und Kosten", async () => {
  const cfg = (await call("GET", "/api/settings")).data.aiTriage;
  assert.ok(cfg.usage.total.calls > 0);
  assert.equal(typeof cfg.usage.total.costUsd, "number");
  assert.match(cfg.note, /keine Anhänge/);
});

test("Rechte: Übernehmen und Verwerfen brauchen das Recht Tickets bearbeiten, Einstellungen das Recht Einstellungen", () => {
  const perms = require("../lib/permissions");
  assert.deepEqual(perms.ruleFor("POST", "/api/tickets/5/ai-suggestion/apply"), ["tickets.bearbeiten"]);
  assert.deepEqual(perms.ruleFor("POST", "/api/tickets/5/ai-suggestion/discard"), ["tickets.bearbeiten"]);
  assert.deepEqual(perms.ruleFor("PUT", "/api/settings/ai-triage"), ["einstellungen.verwalten"]);
});

test("Demo-Daten: zwei Musterbau-Tickets mit Beispiel-Vorschlag, idempotent, ohne API-Aufruf", async () => {
  lastRequest = null;
  const { run } = require("../seed-demo");
  const first = run();
  assert.equal(first.aiSuggestionsCreated, 2);
  assert.equal(run().aiSuggestionsCreated, 0);
  assert.equal(lastRequest, null);
  const rows = db.prepare("SELECT ticket_id, demo, model FROM ticket_ai_suggestions WHERE demo = 1").all();
  assert.equal(rows.length, 2);
  const d = await detail(rows[0].ticket_id);
  assert.ok(d.aiSuggestion && d.aiSuggestion.demo);
  assert.ok(d.aiSuggestion.fields.length >= 1);
  assert.equal(d.customerName, "Musterbau GmbH");
});

test("Kopfzeile: nach der Übernahme eines Feldes meldet der Server, was schon übernommen ist", async () => {
  reply = good();
  const id = await newTicket("Router blinkt rot", "Der Router im Lager blinkt seit dem Morgen rot.");
  assert.deepEqual((await detail(id)).aiSuggestion.applied, [], "vorher nichts übernommen");
  assert.equal((await call("POST", `/api/tickets/${id}/ai-suggestion/apply`, { body: { fields: ["priority"] } })).status, 200);
  const d = await detail(id);
  assert.deepEqual(d.aiSuggestion.applied, ["priority"]);
  assert.ok(d.aiSuggestion.fields.length >= 1, "Rest bleibt offen");
  // Die Oberfläche zeigt daraus die Kopfzeile „teilweise übernommen“.
  const ui = fs.readFileSync(path.join(__dirname, "..", "public", "ai-triage-ui.js"), "utf8");
  assert.match(ui, /s\.applied && s\.applied\.length \? "Vorschlag · teilweise übernommen"/);
});

test("Ist-Wert der Gruppe kommt live aus dem Ticket, nicht aus dem gespeicherten Vorschlag", async () => {
  reply = good({ team: "Werkstatt" });
  const id = await newTicket("Lüfter laut", "Der Lüfter im Serverschrank ist sehr laut.");
  const adhoc = db.prepare("SELECT id FROM teams WHERE name = 'Ad-hoc'").get();
  assert.ok(adhoc);
  db.prepare("UPDATE tickets SET team_id = ? WHERE id = ?").run(adhoc.id, id);
  const f = (await detail(id)).aiSuggestion.fields.find((x) => x.key === "team");
  assert.equal(f.suggested, "Werkstatt");
  assert.equal(f.current, "Ad-hoc");
});

test("Demo-Vorschlag enthält eine Zeile Kategorie und wird bei älterem Stand nachgezogen", async () => {
  const { run } = require("../seed-demo");
  run();
  const row = db.prepare("SELECT s.ticket_id FROM ticket_ai_suggestions s JOIN tickets t ON t.id = s.ticket_id WHERE s.demo = 1 AND t.title LIKE 'VPN-Zugang%'").get();
  assert.ok(row, "VPN-Demo-Ticket mit Vorschlag");
  const before = await detail(row.ticket_id);
  const cat = before.aiSuggestion.fields.find((f) => f.key === "category");
  assert.ok(cat, "Kategorie wird vorgeschlagen");
  assert.notEqual(cat.current, cat.suggested);
  // Älterer Stand (Kategorie = Ticket-Kategorie) wird beim nächsten Lauf nachgezogen.
  const old = JSON.parse(db.prepare("SELECT suggestion_json FROM ticket_ai_suggestions WHERE ticket_id = ?").get(row.ticket_id).suggestion_json);
  db.prepare("UPDATE ticket_ai_suggestions SET suggestion_json = ? WHERE ticket_id = ?").run(JSON.stringify({ ...old, category: "Anfrage" }), row.ticket_id);
  const again = run();
  assert.equal(again.aiSuggestionsUpdated, 1);
  assert.equal(run().aiSuggestionsUpdated || 0, 0, "idempotent");
  assert.equal(JSON.parse(db.prepare("SELECT suggestion_json FROM ticket_ai_suggestions WHERE ticket_id = ?").get(row.ticket_id).suggestion_json).category, "Änderung");
});
