// Welle 0, Punkt 6: Alarm-Tickets im Kundenportal. Wird ein Alarm- oder RMM-Regel-Ticket freigegeben,
// liest der Kunde einen verständlichen Text in Sie-Form statt des rohen Alarmtexts (Quelle, Schwere,
// Prüfschlüssel). Hat ein Techniker Titel oder Beschreibung selbst geändert, gilt sein Text.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "settings", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-w0-portal-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").install("tickets");
process.env.PORTAL_CONTEXT_SECRET = "portal-context-test-secret";
process.env.BRAND_NAME = "Beispiel IT";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
process.env.DOMAIN = "example.test";
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const portalContext = require("@emha/stack-core/portal-context");

const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Groups": "admins" };
// Dienst-Token des Dienstes, zu dem die Quelle gehört (Quelle ist an den Absender gebunden, Audit A6).
const ALERT_ISS = { status: "status", "doku-rmm": "doku", lookup: "lookup" };
const ALERT_AUTH = (body) => require("@emha/stack-core/service-auth-testkit").headers(ALERT_ISS[body && body.source] || "status", "tickets");
// Der Portal-Kontext läuft nach 30 s ab -- unter einer festen Uhr (mock.timers) neu ausstellen.
const portalHeaders = () => (require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets", { "X-Portal-Context": portalContext.sign({ contactCentralId: "contact-petra", customerCentralId: "cent-portal", scope: "all", portalEnabledAt: 1, name: "Petra Musterfrau", email: null }, process.env.PORTAL_CONTEXT_SECRET) }));
const PORTAL = portalHeaders();

let server;
let base;
let db;

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, text };
}
const alert = (body) => call("POST", "/api/internal/alerts", { body, headers: ALERT_AUTH(body) });
const share = (id) => call("PATCH", `/api/tickets/${id}`, { body: { portalMode: "freigegeben" } });

// Alle Texte einer Portal-Antwort, rekursiv, nur Strings. Zahlen (Zeitstempel in Millisekunden) und die
// opake Kennung `ref` (UUID) bleiben draußen: sie enthalten zufällig jede Ziffernfolge -- „503“ etwa in
// 1790909450312 (2026-10-02 02:50:50 UTC) -- und sind kein Alarmtext. Ein JSON.stringify(...).includes("503")
// über die ganze Antwort war deshalb zeitabhängig rot.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function portalTexts(value, key = "") {
  if (typeof value === "string") {
    if (key !== "ref") return [value];
    assert.match(value, UUID_RE, "ref ist eine opake UUID");
    return [];
  }
  if (Array.isArray(value)) return value.flatMap((v) => portalTexts(v));
  if (value && typeof value === "object") return Object.entries(value).flatMap(([k, v]) => portalTexts(v, k));
  return [];
}
function assertNoRawText(value, fragments) {
  for (const text of portalTexts(value)) {
    for (const raw of fragments) assert.ok(!text.includes(raw), `roher Alarmtext im Portal: ${raw} in „${text}“`);
  }
}

before(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  const cid = (await call("POST", "/api/customers", { body: { name: "Portal Alarm GmbH" } })).data.id;
  db.prepare("UPDATE customers SET central_id = ? WHERE id = ?").run("cent-portal", cid);
});
after(() => server.close());

test("Freigegebenes Alarm-Ticket: Kunde sieht Titel und Text in Sie-Form, nie den Alarmtext", async () => {
  const t = (await alert({
    source: "doku-rmm", externalId: "check:1:device:512", customerCentralId: "cent-portal", severity: "error",
    title: "C: unter 10 % frei — SRV-FILE01", text: "Laufwerk C: hat 8 % frei (Schwelle 10 %), Check 1 / Gerät 512",
    deviceRef: { deviceId: "512", customerCentralId: "cent-portal", name: "SRV-FILE01", key: "g512", source: "general" },
  })).data.ticket.id;
  assert.equal((await share(t)).status, 200);
  const list = (await call("GET", "/api/internal/portal/tickets?state=offen", { headers: PORTAL })).data.tickets;
  const item = list.find((x) => x.label.endsWith(String(db.prepare("SELECT number FROM tickets WHERE id = ?").get(t).number)));
  assert.ok(item, "das Ticket ist im Portal sichtbar");
  assert.equal(item.title, "Hinweis unserer IT-Überwachung: SRV-FILE01");
  assert.equal(item.reporterName, "IT-Überwachung");
  assert.equal(item.category, "Überwachung");
  const detail = (await call("GET", `/api/internal/portal/tickets/${item.ref}`, { headers: PORTAL })).data;
  assert.match(detail.description, /^Unsere Überwachung hat eine Auffälligkeit an „SRV-FILE01“ festgestellt\. Wir prüfen sie und melden uns bei Ihnen/);
  assert.match(detail.description, /Sie müssen nichts unternehmen\.$/);
  const everything = JSON.stringify({ list, detail });
  for (const raw of ["unter 10 %", "Schwelle", "check:1", "RMM", "doku-rmm", "Fehler", "monitoring"]) assert.ok(!everything.includes(raw), `roher Alarmtext im Portal: ${raw}`);
});

test("Nach dem Lösen: Vergangenheitsform, weiterhin ohne Rohtext", async (tc) => {
  // Feste Uhr in dem Fenster, in dem der alte Gesamt-JSON-Vergleich zufällig traf (Zeitstempel enthalten „503“).
  tc.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 9, 2, 2, 50, 50, 312) });
  const t = (await alert({ source: "status", externalId: "monitor:7", customerCentralId: "cent-portal", severity: "critical", title: "HTTP 503 auf https://intern.example" })).data.ticket.id;
  await share(t);
  await call("PATCH", `/api/tickets/${t}`, { body: { status: "geloest" } });
  const portal = portalHeaders();
  const list = (await call("GET", "/api/internal/portal/tickets?state=erledigt", { headers: portal })).data.tickets;
  const item = list.find((x) => x.title === "Hinweis unserer IT-Überwachung");
  assert.ok(item, JSON.stringify(list.map((x) => x.title)));
  const detail = (await call("GET", `/api/internal/portal/tickets/${item.ref}`, { headers: portal })).data;
  assert.equal(detail.description, "Unsere Überwachung hatte eine Auffälligkeit gemeldet. Wir haben sie bearbeitet.");
  assert.ok(String(detail.createdAt).includes("503"), "die feste Uhr trifft das Fenster wirklich");
  assertNoRawText({ item, detail }, ["503", "HTTP", "intern.example", "monitor:7"]);
});

test("Vom Techniker selbst geänderter Titel und Text gilt unverändert", async () => {
  const t = (await alert({ source: "lookup", externalId: "watch:3", customerCentralId: "cent-portal", severity: "warning", title: "Zertifikat läuft ab" })).data.ticket.id;
  await share(t);
  const put = await call("PUT", `/api/tickets/${t}`, { body: { customerId: db.prepare("SELECT customer_id FROM tickets WHERE id = ?").get(t).customer_id, title: "Ihr Zertifikat wird erneuert", description: "Wir erneuern das Zertifikat am Freitag." } });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  const list = (await call("GET", "/api/internal/portal/tickets?state=offen", { headers: PORTAL })).data.tickets;
  const item = list.find((x) => x.title === "Ihr Zertifikat wird erneuert");
  assert.ok(item, JSON.stringify(list.map((x) => x.title)));
  const detail = (await call("GET", `/api/internal/portal/tickets/${item.ref}`, { headers: PORTAL })).data;
  assert.equal(detail.description, "Wir erneuern das Zertifikat am Freitag.");
});

test("Normale Tickets bleiben unverändert (nur die Quelle monitoring wird umformuliert)", async () => {
  const cid = db.prepare("SELECT id FROM customers WHERE central_id = 'cent-portal'").get().id;
  const t = (await call("POST", "/api/tickets", { body: { customerId: cid, title: "Drucker druckt nicht", description: "Seit heute früh", reporterName: "Petra" } })).data.id;
  await share(t);
  const list = (await call("GET", "/api/internal/portal/tickets?state=offen", { headers: PORTAL })).data.tickets;
  const item = list.find((x) => x.title === "Drucker druckt nicht");
  assert.ok(item);
  assert.equal(item.reporterName, "Petra");
  const detail = (await call("GET", `/api/internal/portal/tickets/${item.ref}`, { headers: PORTAL })).data;
  assert.equal(detail.description, "Seit heute früh");
});

test("Portalsuche findet Alarm-Tickets nur über den angezeigten Titel, nicht über den rohen Alarmtext", async () => {
  const t = (await alert({
    source: "doku-rmm", externalId: "check:9:device:77", customerCentralId: "cent-portal", severity: "error",
    title: "Geheimer Prüfname Xylophon", deviceRef: { deviceId: "77", customerCentralId: "cent-portal", name: "SRV-ARCHIV", key: "g77", source: "general" },
  })).data.ticket.id;
  await share(t);
  const search = async (q) => (await call("GET", `/api/internal/portal/tickets?state=offen&q=${encodeURIComponent(q)}`, { headers: PORTAL })).data.tickets;
  assert.equal((await search("Xylophon")).length, 0, "roher Alarmtitel ist nicht suchbar");
  assert.equal((await search("SRV-ARCHIV")).length, 1, "angezeigter Titel enthält den Gerätenamen");
  assert.equal((await search("IT-Überwachung")).filter((x) => x.title.includes("SRV-ARCHIV")).length, 1);
  // Vom Techniker geänderter Titel wird gefunden, der alte Alarmtext nicht.
  const cid = db.prepare("SELECT customer_id FROM tickets WHERE id = ?").get(t).customer_id;
  await call("PUT", `/api/tickets/${t}`, { body: { customerId: cid, title: "Archivserver wird gewartet" } });
  assert.equal((await search("Archivserver")).length, 1);
  assert.equal((await search("Xylophon")).length, 0);
});
