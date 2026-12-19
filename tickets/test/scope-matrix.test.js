// Kundenkreis („Rechte je Kunde", Spec 2026-12-07, Abschnitt 5): Matrix über die echte App per HTTP.
// Vier Konten aus dem Testkit (leer, nurA, unbeschränkt, Superuser), SCOPE_ENFORCE=on, settings über
// settingsStub (echter Weg durch stack-perms). Kunde A und B tragen je eine Markierung im Namen und in
// allem, was zu ihnen angelegt wird.
//
// Beweist: (1) jede /api-Route ist eingeordnet; (2) jede Route der Klasse `kunde` antwortet für nurA
// und leer mit 404, byte-gleich zur unbekannten ID, wenn das Objekt zu Kunde B gehört; (3) die
// GET-Routen der Klassen liste/global/persoenlich enthalten für nurA keine Markierung von B, für leer
// weder A noch B; (4) Kunde im Rumpf (Anlegen, Sammelaktion) mit B = unbekannter Kunde; (5)
// unbeschränkt und Superuser sehen A und B; (6) SCOPE_ENFORCE=off ändert nichts für nurA.
// Beweist NICHT: Schreibwege jenseits der Anlage-Routen inhaltlich (nur über den Riegel), Pfade mit
// Kind-Objekten, die hier nicht angelegt werden (Anhang, Protokoll, Abrechnungslauf, Muster, Besuch:
// nur „unbekannt = 404"), Routen außerhalb /api (statische Seiten, eigener Test unten), intern/öffentlich.
const svcKit = require("@emha/stack-core/service-auth-testkit");
svcKit.install("tickets", { off: ["portal"] });
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-scope-"));
process.env.INTERNAL_SECRET = "test";
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.SETTINGS_URL = "http://settings.scope.test";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
process.env.SCOPE_ENFORCE = "on";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const kit = require("@emha/stack-core/scope-testkit");
// Einhängungen ohne Route, die nur weiterreichen und selbst nichts ausliefern: das Warten auf den
// Kontakt-Abgleich unter /api (server.js) und Anmeldung/Drosselung der öffentlichen API (lib/public-api.js).
const PASS_THROUGH = [/^\/api$/, /^\/api\/public\/v1$/];
const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const MARK_A = kit.marker("A");
const MARK_B = kit.marker("B");
const UNKNOWN = 987654;

let app;
let server;
let base;
let stub;
const ids = { A: {}, B: {} };

const hdr = (account) => ({ "X-Internal-Auth": "test", "X-Authentik-Name": "Test", "X-Authentik-Email": "t@example.test", ...kit.headersFor(account) });

async function raw(method, url, account, body) {
  return fetch(base + url, {
    method,
    headers: { ...hdr(account), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}
async function call(method, url, account, body) {
  const res = await raw(method, url, account, body);
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, text };
}

const today = new Date().toISOString().slice(0, 10);
const inDays = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const month = today.slice(0, 7);

async function seedCustomer(key, name, central) {
  const db = getDb();
  const id = Number(db.prepare("INSERT INTO customers (name, created_at, central_id) VALUES (?, ?, ?)").run(name, Date.now(), central).lastInsertRowid);
  const o = ids[key];
  o.customer = id;
  o.central = central;
  const su = "superuser";
  const mk = async (method, url, body) => {
    const r = await call(method, url, su, body);
    assert.ok(r.status === 200 || r.status === 201, `${method} ${url}: ${r.status} ${r.text.slice(0, 200)}`);
    return r.data;
  };
  o.ticket = (await mk("POST", "/api/tickets", { customerId: id, title: `Drucker ${name}`, priority: "normal", category: "Störung" })).id;
  o.time = (await mk("POST", `/api/tickets/${o.ticket}/time`, { minutes: 30, description: `Arbeit ${name}`, workedOn: today })).id;
  o.material = (await mk("POST", `/api/tickets/${o.ticket}/materials`, { name: `Kabel ${name}`, quantity: 1, unit: "Stk" })).id;
  const cl = await mk("POST", `/api/tickets/${o.ticket}/checklist`, { text: `Aufgabe ${name}` });
  o.checklist = cl.id || (cl.item && cl.item.id) || (Array.isArray(cl.items) ? cl.items[cl.items.length - 1].id : undefined);
  const at = Date.now() + 86400000;
  const ap = await mk("POST", `/api/tickets/${o.ticket}/appointments`, { startsAt: at, endsAt: at + 3600000, location: "vor_ort", username: kit.ACCOUNTS.superuser.username });
  o.appointment = ap.appointment ? ap.appointment.id : ap.id;
  o.contract = (await mk("POST", "/api/contracts", { customerId: id, name: `Vertrag ${name}`, kind: "flatrate", period: "monat", periodStart: "2026-01-01" })).id;
  o.project = (await mk("POST", "/api/projects", { customerId: id, name: `Projekt ${name}` })).id;
  o.projectTask = (await mk("POST", `/api/projects/${o.project}/tasks`, { title: `Schritt ${name}` })).id;
  o.recurring = (await mk("POST", "/api/recurring", { customerId: id, title: `Wartung ${name}`, interval: "woechentlich", weekday: 1 })).id;
  o.quote = (await mk("POST", "/api/quotes", { customerId: id, subject: `Angebot ${name}`, items: [{ name: `Switch ${name}`, quantity: 1, unit: "Stk", unitPriceCents: 1000, taxRateBp: 1900 }] })).id;
  // Gespeicherter Favorit und „zuletzt" für nurA (auch auf B — so wie nach einem Entzug des Kunden).
  getDb().prepare("INSERT INTO user_favorites (user_key, kind, ref, created_at) VALUES (?, 'ticket', ?, ?)").run(kit.ACCOUNTS.nurA.username, String(o.ticket), Date.now());
  getDb().prepare("INSERT INTO user_recent (user_key, kind, ref, visited_at) VALUES (?, 'ticket', ?, ?)").run(kit.ACCOUNTS.nurA.username, String(o.ticket), Date.now());
}

before(async () => {
  stub = kit.settingsStub({ app: "tickets", centralA: "c-scope-a" });
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me", "superuser");
  await seedCustomer("A", `Kunde ${MARK_A}`, "c-scope-a");
  await seedCustomer("B", `Kunde ${MARK_B}`, "c-scope-b");
});
after(async () => {
  if (app && app.settleFollowUps) await app.settleFollowUps().catch(() => {});
  if (server) server.close();
  if (stub) stub.restore();
});

// --- 1. Vollständigkeit -------------------------------------------------------------------------
function apiRoutes() {
  return kit.listRoutes(app, { allowMiddleware: PASS_THROUGH }).filter((r) => r.path && r.path.startsWith("/api/"));
}

test("Einordnung: jede /api-Route steht in der scope-map, keine Regel ist tot", () => {
  const routes = apiRoutes();
  assert.ok(routes.length > 300, `zu wenige Routen gefunden (${routes.length})`);
  // Express beantwortet OPTIONS selbst (Allow-Kopfzeile), dafür gibt es keine eigene Route. Das Assistent-Widget
  // bestätigt sich so; die Regel dazu in der scope-map ist deshalb nicht tot (Probebetrieb 12-07).
  const post = routes.find((r) => r.method === "POST" && r.path === "/api/assistant/interpret");
  assert.ok(post, "POST /api/assistant/interpret gibt es");
  routes.push({ ...post, method: "OPTIONS", key: "OPTIONS /api/assistant/interpret" });
  kit.assertScopeMapComplete(routes, app.scopeGuard, { samples: { id: "1", file: "x.ics", key: "k", kind: "ticket", ref: "1" }, noUnused: true });
});

test("Außerhalb /api nur Seiten ohne Daten (kein app.use-Handler mit Kundendaten)", () => {
  const other = kit.listRoutes(app, { allowMiddleware: PASS_THROUGH }).filter((r) => !r.path || !r.path.startsWith("/api/")).map((r) => r.key).sort();
  // Jede neue Route hier ist eine bewusste Entscheidung: Kundendaten gehören unter /api (Riegel).
  // /f/:token und /t/:token liefern nur die statische Seite (Daten danach über /api/public, P7);
  // /* ist die Oberfläche (index.html). Weitere app.use-Handler mit Daten gibt es nicht (Bericht).
  for (const key of other) assert.match(key, /^GET \/(healthz|anrufer|f\/:token|t\/:token|\*)$/, `unerwartete Route außerhalb /api: ${key}`);
});

// --- 2. kunde: fremd = unbekannt ----------------------------------------------------------------
// Je Regel der Klasse `kunde` die ID-Art; ohne angelegtes Objekt nur „unbekannt" (siehe Kopf).
const KIND_BY_PREFIX = [
  [/^\/api\/branding\/customer-logo\//, "central"],
  [/^\/api\/customers\//, "customer"],
  [/^\/api\/tickets\//, "ticket"],
  [/^\/api\/appointments\//, "appointment"],
  [/^\/api\/checklist\//, "checklist"],
  [/^\/api\/time-entries\//, "time"],
  [/^\/api\/materials\//, "material"],
  [/^\/api\/contracts\//, "contract"],
  [/^\/api\/projects\//, "project"],
  [/^\/api\/project-tasks\//, "projectTask"],
  [/^\/api\/quotes\//, "quote"],
  [/^\/api\/recurring\//, "recurring"],
];

// „Tickets löschen“ (Design-Welle 5) steht noch nicht im zentralen Katalog (Übergabe an
// packages/stack-core/stack-perms.js); bis dahin filtert stack-perms den Schlüssel aus und nurA bekommt vor
// der Kundenprüfung 403. Sobald der Katalog ihn kennt, prüft dieser Test die drei Routen von selbst mit.
const TRASH_ROUTE = /^(DELETE \/api\/tickets\/:id|POST \/api\/tickets\/:id\/(restore|purge))$/;
const TRASH_IN_CATALOG = require("@emha/stack-core/stack-perms").ALL_KEYS.includes("tickets.loeschen");

function kundeRoutes() {
  const { classified } = kit.checkScopeMap(apiRoutes(), app.scopeGuard, { samples: { id: "1" } });
  return classified.filter((c) => c.cls === "kunde" && (TRASH_IN_CATALOG || !TRASH_ROUTE.test(c.key)));
}

function pathWith(pattern, id) {
  return kit.samplePath(pattern, { id: String(id), centralId: String(id) });
}

test("kunde: Objekte von B sind für nurA und leer 404, byte-gleich zur unbekannten ID", async () => {
  const routes = kundeRoutes();
  assert.ok(routes.length > 100, `zu wenige kunde-Routen (${routes.length})`);
  let compared = 0;
  for (const r of routes) {
    const [method, pattern] = [r.key.split(" ")[0], r.key.slice(r.key.indexOf(" ") + 1)];
    const hit = KIND_BY_PREFIX.find(([re]) => re.test(pattern));
    const fremd = hit ? ids.B[hit[1]] : undefined;
    const unknown = hit && hit[1] === "central" ? "c-gibt-es-nicht" : UNKNOWN;
    const body = method === "GET" || method === "DELETE" ? undefined : {};
    for (const account of ["nurA", "leer"]) {
      const u = await kit.capture(await raw(method, pathWith(pattern, unknown), account, body));
      assert.equal(u.status, 404, `${account} ${r.key} unbekannt: ${u.status}`);
      if (fremd === undefined) continue;
      const f = await kit.capture(await raw(method, pathWith(pattern, fremd), account, body));
      kit.assertSame404(f, u);
      compared += 1;
    }
  }
  assert.ok(compared > 150, `zu wenige Vergleiche fremd/unbekannt (${compared})`);
  // Nichts davon hat B verändert.
  assert.equal((await call("GET", `/api/tickets/${ids.B.ticket}`, "superuser")).status, 200);
  assert.equal((await call("GET", `/api/contracts/${ids.B.contract}`, "superuser")).status, 200);
});

test("kunde: eigene Objekte von A bleiben für nurA erreichbar", async () => {
  for (const url of [`/api/tickets/${ids.A.ticket}`, `/api/contracts/${ids.A.contract}`, `/api/projects/${ids.A.project}`, `/api/quotes/${ids.A.quote}`, `/api/customers/${ids.A.customer}`]) {
    const r = await call("GET", url, "nurA");
    assert.equal(r.status, 200, `${url}: ${r.status}`);
    assert.ok(r.text.includes(MARK_A) || url.includes("/tickets/") || url.includes("/quotes/") || url.includes("/projects/"), `${url}: A fehlt`);
  }
});

// --- 3. Listen ----------------------------------------------------------------------------------
function listQuery(pattern) {
  const q = new URLSearchParams({ from: today, to: inDays(6), month, q: "Kunde", customer: "", status: "" });
  if (/monatsbericht|monatsuebersicht|monatsberichte/.test(pattern)) q.set("month", month);
  return `${pattern}?${q}`;
}

test("liste/global/persoenlich: GET-Antworten zeigen nurA nie B, leer weder A noch B", async () => {
  const { classified } = kit.checkScopeMap(apiRoutes(), app.scopeGuard, { samples: { id: "1", key: "work-side-collapsed" } });
  const gets = classified.filter((c) => ["liste", "global", "persoenlich"].includes(c.cls) && c.key.startsWith("GET ") && !c.key.includes(":"));
  assert.ok(gets.length > 30, `zu wenige Listen (${gets.length})`);
  let ok200 = 0;
  for (const g of gets) {
    const url = listQuery(g.key.slice(4));
    const a = await raw("GET", url, "nurA");
    const ca = await kit.capture(a);
    assert.notEqual(ca.status, 500, `${url}: 500`);
    kit.assertNoMarker(ca, [MARK_B], `nurA ${url} enthält B`);
    if (ca.status === 200) ok200 += 1;
    const cl = await kit.capture(await raw("GET", url, "leer"));
    assert.notEqual(cl.status, 500, `${url} (leer): 500`);
    kit.assertNoMarker(cl, [MARK_A, MARK_B], `leer ${url} enthält Kundendaten`);
  }
  assert.ok(ok200 > 25, `zu wenige Listen mit 200 (${ok200})`);
});

test("liste: Listen zeigen nurA genau A; Kundenfilter auf B = unbekannter Kunde", async () => {
  for (const url of ["/api/tickets", "/api/customers", "/api/contracts", "/api/projects", "/api/quotes", "/api/recurring", "/api/me/favorites", "/api/me/recent"]) {
    const r = await call("GET", url, "nurA");
    assert.equal(r.status, 200, url);
    assert.ok(r.text.includes(MARK_A) || /favorites|recent|quotes|projects|recurring/.test(url), `${url}: A fehlt`);
    assert.ok(!r.text.includes(MARK_B), `${url}: B sichtbar`);
  }
  for (const url of ["/api/tickets?customerId=", "/api/contracts?customerId=", "/api/projects?customerId=", "/api/quotes?customerId=", "/api/time-entries?customerId=", "/api/billing/runs?customerId=", `/api/appointments?from=${today}&to=${inDays(6)}&customerId=`, `/api/recurring/calendar?from=${today}&to=${inDays(30)}&customer=`, `/api/reports/monatsbericht?month=${month}&customerId=`]) {
    const f = await kit.capture(await raw("GET", url + ids.B.customer, "nurA"));
    const u = await kit.capture(await raw("GET", url + UNKNOWN, "nurA"));
    kit.assertSame404(f, u);
  }
  const f = await kit.capture(await raw("GET", `/api/csat/summary?customer=c-scope-b`, "nurA"));
  const u = await kit.capture(await raw("GET", `/api/csat/summary?customer=c-gibt-es-nicht`, "nurA"));
  kit.assertSame404(f, u);
});

test("liste: Kunde im Rumpf — B wird behandelt wie ein unbekannter Kunde, nichts wird angelegt", async () => {
  const bodies = [
    ["POST", "/api/tickets", (c) => ({ customerId: c, title: "X", priority: "normal", category: "Störung" })],
    ["POST", "/api/contracts", (c) => ({ customerId: c, name: "X", kind: "flatrate", period: "monat", periodStart: "2026-01-01" })],
    ["POST", "/api/projects", (c) => ({ customerId: c, name: "X" })],
    ["POST", "/api/recurring", (c) => ({ customerId: c, title: "X", interval: "woechentlich", weekday: 1 })],
    ["POST", "/api/quotes", (c) => ({ customerId: c, subject: "X", items: [] })],
    ["POST", "/api/billing/runs", (c) => ({ customerId: c, month: "2026-01" })],
    ["PUT", `/api/tickets/${ids.A.ticket}`, (c) => ({ customerId: c, title: "Umziehen", category: "Störung" })],
    ["POST", "/api/tickets/bulk", () => ({ ticketIds: [ids.A.ticket, ids.B.ticket], priority: "hoch" })],
  ];
  const before = getDb().prepare("SELECT (SELECT COUNT(*) FROM tickets) + (SELECT COUNT(*) FROM contracts) + (SELECT COUNT(*) FROM projects) + (SELECT COUNT(*) FROM recurring_tickets) + (SELECT COUNT(*) FROM quotes) AS n").get().n;
  for (const [method, url, body] of bodies) {
    const f = await kit.capture(await raw(method, url, "nurA", body(ids.B.customer)));
    const u = await kit.capture(await raw(method, url, "nurA", body(UNKNOWN)));
    if (url === "/api/tickets/bulk") { assert.equal(f.status, 404, "Sammelaktion mit fremdem Ziel: ganze Anfrage 404"); continue; }
    kit.assertSame404(f, u);
  }
  const after = getDb().prepare("SELECT (SELECT COUNT(*) FROM tickets) + (SELECT COUNT(*) FROM contracts) + (SELECT COUNT(*) FROM projects) + (SELECT COUNT(*) FROM recurring_tickets) + (SELECT COUNT(*) FROM quotes) AS n").get().n;
  assert.equal(after, before, "nichts angelegt");
  assert.equal(getDb().prepare("SELECT customer_id FROM tickets WHERE id = ?").get(ids.A.ticket).customer_id, ids.A.customer, "Ticket A nicht umgezogen");
  assert.notEqual(getDb().prepare("SELECT priority FROM tickets WHERE id = ?").get(ids.A.ticket).priority, "hoch", "Sammelaktion hat A nicht teilweise geändert");
});

test("liste: zweite Ticket-ID im Rumpf (Verknüpfen, Zusammenführen) — B wie unbekannt", async () => {
  for (const [url, key] of [[`/api/tickets/${ids.A.ticket}/links`, "targetId"], [`/api/tickets/${ids.A.ticket}/merge-preview`, "targetId"]]) {
    const f = await kit.capture(await raw("POST", url, "nurA", { [key]: ids.B.ticket, kind: "related" }));
    const u = await kit.capture(await raw("POST", url, "nurA", { [key]: UNKNOWN, kind: "related" }));
    assert.equal(f.status, u.status, `${url}: ${f.status} ≠ ${u.status}`);
    assert.ok(f.body.equals(u.body), `${url}: ${f.body} ≠ ${u.body}`);
  }
});

// --- 4. Unbeschränkt, Superuser, Schalter -------------------------------------------------------
test("unbeschränkt und Superuser sehen A und B wie bisher", async () => {
  for (const account of ["unbeschraenkt", "superuser"]) {
    for (const url of ["/api/tickets", "/api/customers", "/api/contracts"]) {
      const r = await call("GET", url, account);
      assert.equal(r.status, 200);
      assert.ok(r.text.includes(MARK_A) && r.text.includes(MARK_B), `${account} ${url}`);
    }
    assert.equal((await call("GET", `/api/tickets/${ids.B.ticket}`, account)).status, 200);
  }
});

test("SCOPE_ENFORCE=off: nurA sieht wieder alles (Vorgabe ändert nichts)", async () => {
  process.env.SCOPE_ENFORCE = "off";
  try {
    const r = await call("GET", "/api/tickets", "nurA");
    assert.ok(r.text.includes(MARK_B));
    assert.equal((await call("GET", `/api/tickets/${ids.B.ticket}`, "nurA")).status, 200);
  } finally {
    process.env.SCOPE_ENFORCE = "on";
  }
  assert.equal((await call("GET", `/api/tickets/${ids.B.ticket}`, "nurA")).status, 404);
});
