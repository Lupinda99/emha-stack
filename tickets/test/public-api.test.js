// Öffentliche REST-API v1 (Welle 4, Migration 44): Anmeldung, Bereiche × Rollenrechte des Besitzers
// (fail-closed), Sichtbarkeit, Besitzer deaktiviert, Widerruf/Ablauf, IP-Freigaben, einheitliche
// Fehler, Paginierung per Cursor, Idempotency-Key, Audit ohne Nutzdaten, Schreiben als Besitzer.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-papi-"));
process.env.INTERNAL_SECRET = "test";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
process.env.SETTINGS_URL = "http://127.0.0.1:3561";
process.env.API_RATE_MAX = "1000";
for (const k of ["TICKETS_SMTP_HOST", "TICKETS_IMAP_HOST", "CUSTOMERS_INTERNAL_SECRET", "STACK_PERMS_STRICT"]) delete process.env[k];

const PERMS = require("@emha/stack-core/stack-perms");
const { createApp } = require("../server");
const { getDb } = require("../lib/db");

// Rollen in der Attrappe der Einstellungen.
const ALL = PERMS.ALL_KEYS;
const ROLES = {
  "a.schmidt": ALL,
  // Techniker ohne „Tickets anlegen“, ohne „Alle Tickets sehen“ und ohne Pool: nur eigene Tickets.
  "b.keller": ALL.filter((k) => !["tickets.anlegen", "tickets.alle-sehen", "tickets.offene-pool-sehen", "einstellungen.verwalten"].includes(k)),
  "c.inaktiv": ALL,
};
const INACTIVE = new Set(["c.inaktiv"]);
const notified = [];
const fakeSettings = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    res.setHeader("Content-Type", "application/json");
    if (!require("@emha/stack-core/service-auth-testkit").accepts(req)) { res.statusCode = 403; return res.end("{}"); }
    const u = new URL(req.url, "http://x");
    const user = u.searchParams.get("user");
    if (u.pathname === "/api/internal/permissions") {
      if (!ROLES[user]) { res.statusCode = 500; return res.end("{}"); } // d.gesperrt: settings „kaputt“
      return res.end(JSON.stringify({ source: "rollen", roles: ["r"], permissions: ROLES[user] }));
    }
    if (u.pathname === "/api/internal/user-security") {
      if (user === "e.geloescht") { res.statusCode = 404; return res.end("{}"); }
      return res.end(JSON.stringify({ username: user, active: !INACTIVE.has(user) }));
    }
    if (u.pathname === "/api/internal/notify") { notified.push(JSON.parse(raw || "{}")); res.statusCode = 202; return res.end("{}"); }
    if (u.pathname === "/api/internal/mail/status") return res.end(JSON.stringify({ configured: false }));
    res.statusCode = 404;
    res.end("{}");
  });
});

const H = (user, admin = true) => ({ "X-Internal-Auth": "test", "X-Authentik-Username": user, "X-Authentik-Name": user, "X-Authentik-Groups": admin ? "admins" : "" });
const ADMIN = H("a.schmidt");
const CADDY = { "X-Internal-Auth": "test" };

let app, server, base, db;
const keys = {};
let custA, custB, t1, t2, t3;

async function call(method, url, { body, headers = ADMIN, raw } = {}) {
  const h = { ...headers, ...(body !== undefined || raw !== undefined ? { "content-type": "application/json" } : {}) };
  const res = await fetch(base + url, { method, headers: h, body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, headers: res.headers };
}
const api = (method, url, key, body, extra = {}) => call(method, `/api/public/v1${url}`, { body, headers: { ...CADDY, ...(key ? { Authorization: `Bearer ${key}` } : {}), ...extra } });

async function newKey(user, scopes, extra = {}) {
  const r = await call("POST", "/api/settings/api-keys", { headers: H(user), body: { name: `Schlüssel ${user} ${Object.keys(keys).length}`, scopes, ...extra } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.match(r.data.apiKey, /^sdk_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/);
  return r.data;
}
const ALL_SCOPES = ["tickets:read", "tickets:write", "comments:write", "time:write", "customers:read", "devices:read", "devices:details"];

before(async () => {
  await new Promise((r) => fakeSettings.listen(3561, "127.0.0.1", r));
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  for (const [u, n] of [["a.schmidt", "Anna Schmidt"], ["b.keller", "Ben Keller"]]) {
    db.prepare("INSERT OR IGNORE INTO users_seen (username, name, email, last_seen_at) VALUES (?, ?, ?, 1)").run(u, n, `${u}@example.test`);
  }
  custA = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  custB = (await call("POST", "/api/customers", { body: { name: "Praxis Beispiel" } })).data.id;
  t1 = (await call("POST", "/api/tickets", { body: { customerId: custA, title: "Drucker streikt", assignee: "a.schmidt" } })).data.id;
  t2 = (await call("POST", "/api/tickets", { body: { customerId: custA, title: "VPN für Keller", assignee: "b.keller", reporterEmail: "melder@kunde.example" } })).data.id;
  t3 = (await call("POST", "/api/tickets", { body: { customerId: custB, title: "Backup prüfen" } })).data.id;
  keys.full = await newKey("a.schmidt", ALL_SCOPES);
  keys.readOnly = await newKey("a.schmidt", ["tickets:read"]);
  keys.keller = await newKey("b.keller", ALL_SCOPES);
  keys.inactive = await newKey("c.inaktiv", ALL_SCOPES);
  keys.locked = await newKey("d.gesperrt", ALL_SCOPES);
  keys.deleted = await newKey("e.geloescht", ["tickets:read"]);
});

after(() => {
  server.close();
  fakeSettings.close();
  app.publicApi.dispatcher.close();
});

test("OpenAPI-Beschreibung ohne Schlüssel, mit Server-Adresse aus der Umgebung", async () => {
  const r = await api("GET", "/openapi.json");
  assert.equal(r.status, 200);
  assert.equal(r.data.openapi, "3.1.0");
  assert.equal(r.data.servers[0].url, "https://tickets.example.test/api/public/v1");
  assert.ok(r.data.paths["/tickets"].post);
});

test("Ohne, mit falschem oder mit Schlüssel in der Query: 401 im einheitlichen Format", async () => {
  const none = await api("GET", "/tickets");
  assert.equal(none.status, 401);
  assert.equal(none.data.error.code, "unauthorized");
  assert.match(none.headers.get("www-authenticate"), /Bearer/);
  const wrong = await api("GET", "/tickets", `${keys.full.apiKey.slice(0, -2)}xx`);
  assert.equal(wrong.status, 401);
  const q = await call("GET", `/api/public/v1/tickets?api_key=${encodeURIComponent(keys.full.apiKey)}`, { headers: CADDY });
  assert.equal(q.status, 401);
  // Die Antwort verrät den Schlüssel nie.
  assert.ok(!JSON.stringify(wrong.data).includes("sdk_"));
});

test("/me nennt Schlüssel, Bereiche und Besitzer", async () => {
  const r = await api("GET", "/me", keys.full.apiKey);
  assert.equal(r.status, 200);
  assert.equal(r.data.data.owner.username, "a.schmidt");
  assert.deepEqual(r.data.data.key.scopes.sort(), [...ALL_SCOPES].sort());
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.ok(r.headers.get("x-ratelimit-limit"));
});

test("Bereich fehlt → 403 insufficient_scope (je Schreibweg)", async () => {
  for (const [m, url, body] of [
    ["POST", "/tickets", { customerId: custA, title: "x" }],
    ["POST", `/tickets/${t1}/status`, { status: "offen" }],
    ["POST", `/tickets/${t1}/comments`, { body: "x" }],
    ["POST", `/tickets/${t1}/time`, { minutes: 5, description: "x" }],
    ["GET", "/customers"],
    ["GET", `/customers/${custA}/devices`],
  ]) {
    const r = await api(m, url, keys.readOnly.apiKey, body);
    assert.equal(r.status, 403, `${m} ${url}`);
    assert.equal(r.data.error.code, "insufficient_scope");
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE title = 'x'").get().n, 0);
});

test("Recht des Besitzers fehlt → 403 forbidden mit Recht; nichts angelegt", async () => {
  const r = await api("POST", "/tickets", keys.keller.apiKey, { customerId: custA, title: "Von Keller" });
  assert.equal(r.status, 403);
  assert.equal(r.data.error.code, "forbidden");
  assert.equal(r.data.error.permission, "tickets.anlegen");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE title = 'Von Keller'").get().n, 0);
});

test("Sichtbarkeit wie in der Oberfläche: Keller sieht nur sein Ticket, fremde sind 404", async () => {
  const list = await api("GET", "/tickets", keys.keller.apiKey);
  assert.equal(list.status, 200);
  assert.deepEqual(list.data.data.map((t) => t.id), [t2]);
  assert.equal((await api("GET", `/tickets/${t1}`, keys.keller.apiKey)).status, 404);
  assert.equal((await api("GET", `/tickets/${t1}/comments`, keys.keller.apiKey)).status, 404);
  assert.equal((await api("POST", `/tickets/${t1}/comments`, keys.keller.apiKey, { body: "fremd" })).status, 404);
  assert.equal((await api("POST", `/tickets/${t3}/status`, keys.keller.apiKey, { status: "offen" })).status, 404);
  // Eigenes Ticket darf er kommentieren (Recht vorhanden).
  const ok = await api("POST", `/tickets/${t2}/comments`, keys.keller.apiKey, { body: "Keller war da" });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.data.author, "b.keller");
  // Offene Tickets je Kunde zählen nur Sichtbares.
  const c = await api("GET", `/customers/${custB}`, keys.keller.apiKey);
  assert.equal(c.data.data.openTickets, 0);
});

test("Besitzer deaktiviert oder gelöscht → 403 owner_inactive", async () => {
  for (const k of [keys.inactive, keys.deleted]) {
    const r = await api("GET", "/tickets", k.apiKey);
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, "owner_inactive");
  }
});

test("Rechte nicht abrufbar (settings kaputt) → fail-closed: Schreiben 503, Lesen nur Eigenes", async () => {
  const w = await api("POST", "/tickets", keys.locked.apiKey, { customerId: custA, title: "gesperrt" });
  assert.equal(w.status, 503);
  assert.equal(w.data.error.code, "permissions_unavailable");
  const r = await api("GET", "/tickets", keys.locked.apiKey);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.data, []);
});

test("Widerrufen und abgelaufen → 401; Audit hält den Fall fest", async () => {
  const k = await newKey("a.schmidt", ["tickets:read"]);
  assert.equal((await api("GET", "/me", k.apiKey)).status, 200);
  assert.equal((await call("POST", `/api/settings/api-keys/${k.id}/revoke`)).status, 200);
  const r = await api("GET", "/me", k.apiKey);
  assert.equal(r.status, 401);
  const e = await newKey("a.schmidt", ["tickets:read"]);
  db.prepare("UPDATE api_keys SET expires_at = ? WHERE id = ?").run(Date.now() - 1000, e.id);
  assert.equal((await api("GET", "/me", e.apiKey)).status, 401);
  const audit = (await call("GET", `/api/settings/api-keys/${k.id}/audit`)).data.audit;
  assert.equal(audit[0].status, 401);
  assert.equal(audit[1].status, 200);
});

test("IP-Freigaben: fremde IP → 403 ip_not_allowed, freigegebene IP geht", async () => {
  const bad = await newKey("a.schmidt", ["tickets:read"], { ipAllowlist: "198.51.100.0/24\n2001:db8::/32" });
  const r = await api("GET", "/me", bad.apiKey);
  assert.equal(r.status, 403);
  assert.equal(r.data.error.code, "ip_not_allowed");
  const good = await newKey("a.schmidt", ["tickets:read"], { ipAllowlist: "127.0.0.0/8" });
  assert.equal((await api("GET", "/me", good.apiKey)).status, 200);
});

test("Ticket anlegen als Besitzer: 201, Location, Verlauf und Rechte wie in der Oberfläche", async () => {
  const r = await api("POST", "/tickets", keys.full.apiKey, { customerId: custB, title: "Per API angelegt", priority: "hoch", reporterEmail: "melder@kunde.example", dueAt: "2026-12-01T10:00:00Z" });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const t = r.data.data;
  assert.equal(t.title, "Per API angelegt");
  assert.equal(t.priority, "hoch");
  assert.equal(t.customer.name, "Praxis Beispiel");
  assert.equal(t.dueAt, "2026-12-01T10:00:00.000Z");
  assert.equal(r.headers.get("location"), `https://tickets.example.test/api/public/v1/tickets/${t.id}`);
  const row = db.prepare("SELECT * FROM tickets WHERE id = ?").get(t.id);
  assert.equal(row.created_by, "a.schmidt");
  assert.equal(row.source, "intern");
  // Keine Preise, keine internen Felder in der öffentlichen Form.
  for (const k of ["hourlyRate", "contractId", "portalVisible", "deviceRef"]) assert.ok(!(k in t), k);
  const bad = await api("POST", "/tickets", keys.full.apiKey, { customerId: custB, title: "" });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error.code, "validation_error");
  const unknown = await api("POST", "/tickets", keys.full.apiKey, { customerId: 99999, title: "x" });
  assert.equal(unknown.status, 400);
});

test("Idempotency-Key: Wiederholung liefert dieselbe Antwort ohne Dublette, andere Anfrage 422", async () => {
  const body = { customerId: custA, title: "Idempotent angelegt" };
  const a = await api("POST", "/tickets", keys.full.apiKey, body, { "Idempotency-Key": "import-4711" });
  const b = await api("POST", "/tickets", keys.full.apiKey, body, { "Idempotency-Key": "import-4711" });
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.equal(b.headers.get("idempotent-replayed"), "true");
  assert.equal(a.data.data.id, b.data.data.id);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE title = 'Idempotent angelegt'").get().n, 1);
  const c = await api("POST", "/tickets", keys.full.apiKey, { ...body, title: "anders" }, { "Idempotency-Key": "import-4711" });
  assert.equal(c.status, 422);
  assert.equal(c.data.error.code, "idempotency_mismatch");
  // Ein anderer Schlüssel hat seinen eigenen Raum.
  const other = await newKey("a.schmidt", ["tickets:write"]);
  const d = await api("POST", "/tickets", other.apiKey, body, { "Idempotency-Key": "import-4711" });
  assert.equal(d.status, 201);
  assert.notEqual(d.data.data.id, a.data.data.id);
  const inval = await api("POST", "/tickets", keys.full.apiKey, body, { "Idempotency-Key": "mit leerzeichen" });
  assert.equal(inval.status, 400);
  assert.equal(inval.data.error.code, "invalid_idempotency_key");
});

test("Status ändern, kommentieren (Vorgabe intern), Zeit erfassen — immer als Besitzer", async () => {
  const s = await api("POST", `/tickets/${t1}/status`, keys.full.apiKey, { status: "geloest" });
  assert.equal(s.status, 200);
  assert.equal(s.data.data.status, "geloest");
  assert.ok(s.data.data.resolvedAt);
  const ev = db.prepare("SELECT actor, payload FROM ticket_events WHERE ticket_id = ? AND kind = 'status' ORDER BY id DESC LIMIT 1").get(t1);
  assert.equal(ev.actor, "a.schmidt");
  assert.equal((await api("POST", `/tickets/${t1}/status`, keys.full.apiKey, { status: "kaputt" })).status, 400);

  const c = await api("POST", `/tickets/${t1}/comments`, keys.full.apiKey, { body: "Intern notiert" });
  assert.equal(c.status, 201);
  assert.equal(c.data.data.internal, true);
  const p = await api("POST", `/tickets/${t1}/comments`, keys.full.apiKey, { body: "Öffentlich", internal: false });
  assert.equal(p.data.data.internal, false);
  const bad = await api("POST", `/tickets/${t1}/comments`, keys.full.apiKey, { body: "x", internal: true, notifyReporter: true });
  assert.equal(bad.status, 400);
  const empty = await api("POST", `/tickets/${t1}/comments`, keys.full.apiKey, { body: "" });
  assert.equal(empty.status, 400);

  const tm = await api("POST", `/tickets/${t1}/time`, keys.full.apiKey, { minutes: 30, description: "Drucker neu eingerichtet", author: "b.keller" });
  assert.equal(tm.status, 201, JSON.stringify(tm.data));
  assert.equal(tm.data.data.author, "a.schmidt");
  assert.equal(tm.data.data.minutes, 30);
  const noDesc = await api("POST", `/tickets/${t1}/time`, keys.full.apiKey, { minutes: 5 });
  assert.equal(noDesc.status, 400);
  const comments = await api("GET", `/tickets/${t1}/comments`, keys.full.apiKey);
  assert.ok(comments.data.data.some((x) => x.body === "Intern notiert" && x.internal));
});

test("Paginierung per Cursor: lückenlos, ohne Dubletten; kaputter Cursor 400", async () => {
  for (let i = 0; i < 5; i++) await call("POST", "/api/tickets", { body: { customerId: custA, title: `Blättern ${i}` } });
  const seen = [];
  let cursor = null;
  let pages = 0;
  do {
    const r = await api("GET", `/tickets?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, keys.full.apiKey);
    assert.equal(r.status, 200);
    seen.push(...r.data.data.map((t) => t.id));
    cursor = r.data.nextCursor;
    pages++;
  } while (cursor && pages < 50);
  const all = db.prepare("SELECT id FROM tickets ORDER BY id DESC").all().map((r) => r.id);
  assert.deepEqual(seen, all);
  assert.equal(new Set(seen).size, seen.length);

  const upd = [];
  cursor = null;
  do {
    const r = await api("GET", `/tickets?order=updated&limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, keys.full.apiKey);
    upd.push(...r.data.data.map((t) => t.id));
    cursor = r.data.nextCursor;
  } while (cursor);
  assert.equal(upd.length, all.length);
  const first = await api("GET", "/tickets?limit=1", keys.full.apiKey);
  const wrongOrder = await api("GET", `/tickets?order=updated&cursor=${encodeURIComponent(first.data.nextCursor)}`, keys.full.apiKey);
  assert.equal(wrongOrder.status, 400);
  assert.equal(wrongOrder.data.error.code, "invalid_cursor");
  assert.equal((await api("GET", "/tickets?cursor=%%%", keys.full.apiKey)).status, 400);
  assert.equal((await api("GET", "/tickets?limit=500", keys.full.apiKey)).status, 400);
  assert.equal((await api("GET", "/tickets?status=unsinn", keys.full.apiKey)).status, 400);
  assert.equal((await api("GET", "/tickets?updatedSince=gestern", keys.full.apiKey)).status, 400);
  const filtered = await api("GET", `/tickets?status=geloest&customerId=${custA}`, keys.full.apiKey);
  assert.deepEqual(filtered.data.data.map((t) => t.id), [t1]);
});

test("Kunden: Liste, einzelner Kunde; Kunde im Papierkorb ist 404 und nicht in der Liste", async () => {
  const list = await api("GET", "/customers", keys.full.apiKey);
  assert.equal(list.status, 200);
  assert.ok(list.data.data.some((c) => c.id === custA && c.name === "Musterbau GmbH"));
  const trash = (await call("POST", "/api/customers", { body: { name: "Weg GmbH" } })).data.id;
  db.prepare("UPDATE customers SET active = 0 WHERE id = ?").run(trash);
  assert.equal((await api("GET", `/customers/${trash}`, keys.full.apiKey)).status, 404);
  assert.ok(!(await api("GET", "/customers?limit=100", keys.full.apiKey)).data.data.some((c) => c.id === trash));
  // Geräte: ohne Kundenstamm-Anbindung leer, aber kein Fehler.
  const dev = await api("GET", `/customers/${custA}/devices`, keys.full.apiKey);
  assert.equal(dev.status, 200);
  assert.equal(dev.data.available, false);
});

test("Unbekannter Endpunkt und kaputtes JSON: einheitliche Fehler", async () => {
  const r = await api("GET", "/gibtsnicht", keys.full.apiKey);
  assert.equal(r.status, 404);
  assert.equal(r.data.error.code, "not_found");
  const j = await call("POST", "/api/public/v1/tickets", { headers: { ...CADDY, Authorization: `Bearer ${keys.full.apiKey}` }, raw: "{kaputt" });
  assert.equal(j.status, 400);
  assert.equal(j.data.error.code, "invalid_json");
});

test("Audit-Log: je Aufruf eine Zeile mit Routenmuster, ohne Query, Nutzdaten oder Schlüssel", async () => {
  await api("GET", `/tickets/${t1}?geheim=1`, keys.full.apiKey);
  const rows = db.prepare("SELECT * FROM api_audit").all();
  assert.ok(rows.length > 20);
  const flat = JSON.stringify(rows);
  assert.ok(!flat.includes("sdk_"));
  assert.ok(!flat.includes("geheim"));
  assert.ok(!flat.includes("Per API angelegt"));
  assert.ok(rows.some((r) => r.route === "/tickets/:id" && r.method === "GET" && r.status === 200));
  // Die Verwaltung zeigt die letzten Aufrufe.
  const page = await call("GET", "/api/settings/api-keys");
  assert.ok(page.data.audit.length > 0);
  assert.ok(page.data.keys.every((k) => !("key_hash" in k) && !("apiKey" in k)));
});

test("Verwaltung: nur mit „einstellungen.verwalten“; Besitzer ist immer, wer anlegt", async () => {
  const denied = await call("GET", "/api/settings/api-keys", { headers: H("b.keller", false) });
  assert.equal(denied.status, 403);
  const r = await call("POST", "/api/settings/api-keys", { headers: H("a.schmidt"), body: { name: "Fremdbesitz", scopes: ["tickets:read"], owner: "b.keller" } });
  assert.equal(r.status, 201);
  assert.equal(r.data.keys.find((k) => k.id === r.data.id).owner, "a.schmidt");
  const inval = await call("POST", "/api/settings/api-keys", { body: { name: "x", scopes: ["alles:lesen"] } });
  assert.equal(inval.status, 400);
  // Der Klartext steht nirgends in der Datenbank.
  assert.ok(!JSON.stringify(db.prepare("SELECT * FROM api_keys").all()).includes(r.data.apiKey));
});

// Bewusst am Ende: die Fehlversuchsbremse gilt je IP und Minute und sperrt danach auch die übrigen
// Fehlversuche dieses Laufs.
test("Anonyme Fehlversuche über der Bremse schreiben keine Audit-Zeile mehr (Audit F10)", async () => {
  const count = () => db.prepare("SELECT COUNT(*) AS n FROM api_audit WHERE key_id IS NULL").get().n;
  const before = count();
  const statuses = [];
  for (let i = 0; i < 30; i++) statuses.push((await api("GET", "/tickets")).status);
  assert.ok(statuses.includes(429), "die Bremse greift");
  assert.ok(count() - before <= 20, `höchstens so viele Zeilen wie Fehlversuche erlaubt (${count() - before})`);
});
