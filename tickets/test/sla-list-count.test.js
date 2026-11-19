// Zahl = Liste für „SLA gerissen“ (Seitenleiste, Dashboard) und den Listenfilter ?sla=: beide klassifizieren mit
// lib/sla.js (ticketSla → worst). Früher rechnete die Liste in SQL und wich bei pausierten Tickets (Bewertung zum
// Pausenbeginn) und bei verspäteter erster Antwort von der Zahl ab.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-sla-list-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.TICKETS_IMAP_HOST;

// Nachgebautes settings: der Azubi sieht nur eigene und nicht zugewiesene Tickets.
const ROLES = { "c.azubi": ["tickets.offene-pool-sehen", "tickets.anlegen"] };
const settings = http.createServer((req, res) => {
  const user = new URL(req.url, "http://x").searchParams.get("user");
  const permissions = ROLES[user];
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(permissions ? { source: "rollen", roles: ["Test"], permissions } : { source: "standard", roles: [], permissions: require("@emha/stack-core/stack-perms").STANDARD_KEYS }));
});

const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const H = 60 * 60 * 1000;
const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Groups": "admins" };
const AZUBI = { ...ADMIN, "X-Authentik-Username": "c.azubi", "X-Authentik-Groups": "tool-tickets" };
let server;
let base;
let customerId;
const ids = {};

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
const db = () => getDb();
const set = (id, cols) => {
  const keys = Object.keys(cols);
  db().prepare(`UPDATE tickets SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).run(...keys.map((k) => cols[k]), id);
};
const listIds = async (query, headers) => (await call("GET", `/api/tickets?${query}`, { headers })).data.tickets.map((t) => t.id).sort((a, b) => a - b);

before(async () => {
  settings.listen(0);
  await new Promise((r) => settings.once("listening", r));
  require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
  process.env.SETTINGS_URL = `http://127.0.0.1:${settings.address().port}`;
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  customerId = (await call("POST", "/api/customers", { body: { name: "SLA GmbH" } })).data.id;
  const pauseContract = (await call("POST", "/api/contracts", { body: { customerId, name: "Mit Pause", kind: "flatrate", period: "monat", periodStart: "2026-01-01", slaPauseWaiting: true } })).data.id;
  const mk = async (title, extra = {}) => (await call("POST", "/api/tickets", { body: { customerId, title, assignee: "a.schmidt", ...extra } })).data.id;
  const now = Date.now();
  // gerissen: offene Lösungsfrist überschritten
  ids.broken = await mk("Gerissen");
  set(ids.broken, { created_at: now - 30 * H, sla_response_due_at: null, first_response_at: now - 29 * H, sla_resolve_due_at: now - 1 * H });
  // gerissen: erste Antwort kam zu spät (Zustand bleibt „verletzt“, auch wenn die Lösungsfrist noch läuft)
  ids.lateAnswer = await mk("Späte Antwort");
  set(ids.lateAnswer, { created_at: now - 10 * H, sla_response_due_at: now - 8 * H, first_response_at: now - 5 * H, sla_resolve_due_at: now + 40 * H });
  // pausiert vor Fristablauf, Frist läuft während der Pause ab: Zustand „pausiert“, NICHT gerissen
  ids.paused = await mk("Pausiert", { contractId: pauseContract });
  await call("PATCH", `/api/tickets/${ids.paused}`, { body: { status: "wartet_kunde" } });
  set(ids.paused, { created_at: now - 30 * H, sla_response_due_at: null, first_response_at: now - 29 * H, sla_resolve_due_at: now - 1 * H, sla_paused_at: now - 3 * H });
  // pausiert NACH Fristablauf: eine vor der Pause gerissene Frist bleibt gerissen
  ids.brokenThenPaused = await mk("Erst gerissen, dann pausiert", { contractId: pauseContract });
  await call("PATCH", `/api/tickets/${ids.brokenThenPaused}`, { body: { status: "wartet_kunde" } });
  set(ids.brokenThenPaused, { created_at: now - 30 * H, sla_response_due_at: null, first_response_at: now - 29 * H, sla_resolve_due_at: now - 5 * H, sla_paused_at: now - 3 * H });
  // bald fällig: weniger als 25 % der Gesamtzeit übrig
  ids.soon = await mk("Bald fällig");
  set(ids.soon, { created_at: now - 10 * H, sla_response_due_at: null, first_response_at: now - 9 * H, sla_resolve_due_at: now + 1 * H });
  // in Ordnung, erledigt (auch mit gerissener Frist), ohne Frist
  ids.ok = await mk("In Ordnung");
  set(ids.ok, { created_at: now - 1 * H, sla_response_due_at: null, first_response_at: now - 1 * H, sla_resolve_due_at: now + 400 * H });
  ids.resolved = await mk("Erledigt, Frist gerissen");
  set(ids.resolved, { status: "geloest", created_at: now - 30 * H, resolved_at: now - 1 * H, sla_response_due_at: null, sla_resolve_due_at: now - 10 * H });
  ids.noSla = await mk("Ohne Frist");
  set(ids.noSla, { sla_response_due_at: null, sla_resolve_due_at: null });
  // dem Azubi nicht sichtbar (zugewiesen an Anna), sichtbar für ihn: ein nicht zugewiesenes gerissenes
  ids.foreignBroken = await mk("Fremd gerissen");
  set(ids.foreignBroken, { created_at: now - 30 * H, sla_response_due_at: null, first_response_at: now - 29 * H, sla_resolve_due_at: now - 1 * H });
  ids.poolBroken = await mk("Pool gerissen", { assignee: "" });
  set(ids.poolBroken, { assignee: null, created_at: now - 30 * H, sla_response_due_at: null, first_response_at: now - 29 * H, sla_resolve_due_at: now - 1 * H });
});
after(() => {
  server.close();
  settings.close();
});

test("Zahl = Liste: „SLA gerissen“ zählt und listet dieselben Tickets — pausierte nach Pausenbeginn-Bewertung, späte erste Antwort eingeschlossen", async () => {
  const dash = (await call("GET", "/api/dashboard?counts=1")).data;
  const broken = await listIds("sla=verletzt");
  const expected = [ids.broken, ids.lateAnswer, ids.brokenThenPaused, ids.foreignBroken, ids.poolBroken].sort((a, b) => a - b);
  assert.deepEqual(broken, expected);
  assert.equal(dash.slaViolatedCount, broken.length, "Zahl an der Leiste = Zeilen der Liste");
  assert.ok(!broken.includes(ids.paused), "pausiert vor Fristablauf: nicht gerissen, weder gezählt noch gelistet");
  assert.ok(broken.includes(ids.brokenThenPaused), "vor der Pause gerissen bleibt gerissen");
  assert.ok(!broken.includes(ids.resolved), "erledigte Tickets zählen nicht");
  // Das pausierte Ticket zeigt in der Liste den Zustand „pausiert“
  const row = (await call("GET", "/api/tickets?status=wartet_kunde")).data.tickets.find((t) => t.id === ids.paused);
  assert.equal(row.sla.worst, "pausiert");
  // die Listen des Dashboards (ohne counts=1) sind dieselbe Menge
  const full = (await call("GET", "/api/dashboard")).data;
  assert.deepEqual(full.slaViolated.map((t) => t.id).sort((a, b) => a - b), broken);
});

test("Zahl = Liste: bald fällig und „SLA in Gefahr“ (gerissen oder bald)", async () => {
  const dash = (await call("GET", "/api/dashboard?counts=1")).data;
  const soon = await listIds("sla=bald_faellig");
  assert.deepEqual(soon, [ids.soon]);
  assert.equal(dash.slaSoonCount, soon.length);
  const danger = await listIds("sla=gefahr");
  assert.deepEqual(danger, [...(await listIds("sla=verletzt")), ...soon].sort((a, b) => a - b));
  assert.ok(!danger.includes(ids.paused) && !danger.includes(ids.ok) && !danger.includes(ids.noSla));
});

test("Der Filter wirkt wie jeder andere: Seitenzähler der Status-Leiste, Zusammenspiel mit Zuständigkeit und Kunde, leere Treffermenge", async () => {
  const r = (await call("GET", "/api/tickets?sla=verletzt&facets=1&assignee=a.schmidt")).data;
  assert.equal(r.total, 4, "nur die zugewiesenen gerissenen (ohne das Pool-Ticket)");
  assert.equal(r.facets.statusAll, r.total, "Statuszähler rechnen mit demselben Filter");
  assert.equal((await call("GET", `/api/tickets?sla=verletzt&customerId=${customerId + 99}`)).data.total, 0, "anderer Kunde");
  assert.equal((await call("GET", "/api/tickets?sla=verletzt&unassigned=1")).data.total, 1, "nur das Pool-Ticket");
  assert.equal((await call("GET", "/api/tickets?sla=unsinn")).data.total, (await call("GET", "/api/tickets")).data.total, "unbekannter Wert filtert nicht");
});

test("Sichtbarkeit: der Azubi zählt und sieht nur, was er öffnen darf — Zahl = Liste auch dort", async () => {
  const dash = (await call("GET", "/api/dashboard?counts=1", { headers: AZUBI })).data;
  const list = await listIds("sla=verletzt", AZUBI);
  assert.deepEqual(list, [ids.poolBroken]);
  assert.equal(dash.slaViolatedCount, 1);
});

test("Kunde im Papierkorb: seine gerissenen Tickets fehlen in Zahl und Liste", async () => {
  const c2 = (await call("POST", "/api/customers", { body: { name: "Papierkorb SLA AG" } })).data.id;
  const t = (await call("POST", "/api/tickets", { body: { customerId: c2, title: "Gerissen im Papierkorb", assignee: "a.schmidt" } })).data.id;
  set(t, { created_at: Date.now() - 30 * H, sla_response_due_at: null, first_response_at: Date.now() - 29 * H, sla_resolve_due_at: Date.now() - H });
  const before = (await call("GET", "/api/dashboard?counts=1")).data.slaViolatedCount;
  assert.ok((await listIds("sla=verletzt")).includes(t));
  db().prepare("UPDATE customers SET active = 0 WHERE id = ?").run(c2);
  assert.ok(!(await listIds("sla=verletzt")).includes(t));
  assert.equal((await call("GET", "/api/dashboard?counts=1")).data.slaViolatedCount, before - 1);
});
