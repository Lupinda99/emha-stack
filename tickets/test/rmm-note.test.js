// Paket rmm-im-ticket (D4), Rückkanal doku → Ticket: POST /api/internal/tickets/:id/rmm-note.
// Wer in doku aus einer Ticket-Übergabe heraus handelt (Neustart anfragen, Skript, Fernzugriff),
// lässt doku eine interne Notiz ins Ticket schreiben („Neustart angefragt von …“). Geprüft:
// Absender nur doku (nur Dienst-Token), Validierung als eigener
// ablehnender Schritt, Bindung an Gerät und Kunde des Tickets, Wortlaut baut tickets selbst, keine
// Wirkung auf Status, Reaktionszeit oder Benachrichtigungen, Obergrenze je Ticket.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

function pair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return {
    priv: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    pub: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}
const APPS = ["tickets", "doku", "status", "runbooks", "customers"];
const KEYS = Object.fromEntries(APPS.map((a) => [a, pair()]));

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-rmm-note-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
process.env.SERVICE_KEY_TICKETS = KEYS.tickets.priv;
process.env.SERVICE_PUBKEYS = APPS.map((a) => `${a}:${KEYS[a].pub}`).join(",");
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const sa = require("@emha/stack-core/service-auth");
const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const CENTRAL = "11111111-2222-3333-4444-555555555555";
const OTHER = "99999999-2222-3333-4444-555555555555";
const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "anna@example.test", "X-Authentik-Groups": "tool-tickets|admins" };
const T = (iss) => ({ "X-Service-Token": sa.signServiceToken({ iss, aud: "tickets", env: { [`SERVICE_KEY_${iss.toUpperCase()}`]: KEYS[iss].priv } }) });

let app;
let server;
let base;
let db;
before(async () => {
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me", { headers: AUTH });
});
after(() => server.close());

async function call(method, url, { body, headers = {} } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  await app.settleFollowUps();
  return { status: res.status, data };
}
function customer(name, centralId) {
  const known = centralId ? db.prepare("SELECT id FROM customers WHERE central_id = ?").get(centralId) : null;
  if (known) return known.id;
  return db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, ?, 1, ?)").run(name, centralId || null, centralId ? "K-" + centralId.slice(0, 4) : null, Date.now()).lastInsertRowid;
}
async function ticket({ device = true, centralId = CENTRAL } = {}) {
  const r = await call("POST", "/api/tickets", { headers: AUTH, body: { customerId: customer("Musterbau GmbH", centralId), title: "Firewall meldet Fehler", description: "Der Tunnel zum Bauhof bricht ab und baut sich nicht wieder auf." } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  if (device) db.prepare("UPDATE tickets SET device_ref_json = ? WHERE id = ?").run(JSON.stringify({ app: "doku", customerCentralId: CENTRAL, deviceId: "12", key: "g12", name: "FW-01", source: "general" }), r.data.id);
  return r.data.id;
}
const note = (over = {}) => ({ kind: "reboot", outcome: "done", deviceKey: "g12", customer: CENTRAL, actor: "a.schmidt", ...over });
const post = (id, body, headers = T("doku")) => call("POST", `/api/internal/tickets/${id}/rmm-note`, { headers, body });
const comments = (id) => db.prepare("SELECT author, body, internal FROM ticket_comments WHERE ticket_id = ? ORDER BY id").all(id);

test("Absender: nur doku (Token); status, runbooks und customers werden abgewiesen, ohne Ausweis 404, altes Geheimnis nicht mehr", async () => {
  const id = await ticket();
  assert.equal((await post(id, note())).status, 200);
  for (const iss of ["status", "runbooks", "customers"]) assert.equal((await post(id, note(), T(iss))).status, 404, iss);
  assert.equal((await post(id, note(), {})).status, 404);
  assert.equal((await post(id, note(), { "X-Internal-Auth": "test" })).status, 404, "die App-Sperre (INTERNAL_SECRET) ist kein Ausweis für diese Route");
  assert.equal((await post(id, note(), { "X-Internal-Auth": "console-secret", "X-Stack-Caller": "doku" })).status, 404, "strikt ist Standard");
  assert.equal(comments(id).length, 1, "nur der angenommene Aufruf hat geschrieben");
});

test("Neustart angefragt: interne Notiz von „doku“ mit Anzeigename des Nutzers und Gerätename", async () => {
  const id = await ticket();
  const r = await post(id, note());
  assert.deepEqual(r.data, { ok: true });
  assert.deepEqual(comments(id), [{ author: "doku", body: "Neustart angefragt von Anna Schmidt (Gerät FW-01)", internal: 1 }]);
});

test("Wortlaut je Art und Ausgang: Neustart / Bedenkzeit, Skript mit Name, Fernzugriff mit Modus", async () => {
  const id = await ticket();
  await post(id, note({ outcome: "held" }));
  await post(id, note({ kind: "script", detail: "Bereinigung Temp-Dateien" }));
  await post(id, note({ kind: "script" }));
  await post(id, note({ kind: "remote", detail: "Desktop" }));
  await post(id, note({ kind: "remote" }));
  assert.deepEqual(comments(id).map((c) => c.body), [
    "Neustart von Anna Schmidt vorgemerkt, die Bedenkzeit läuft (Gerät FW-01)",
    "Skript „Bereinigung Temp-Dateien“ gestartet von Anna Schmidt (Gerät FW-01)",
    "Skript gestartet von Anna Schmidt (Gerät FW-01)",
    "Fernzugriff (Desktop) gestartet von Anna Schmidt (Gerät FW-01)",
    "Fernzugriff gestartet von Anna Schmidt (Gerät FW-01)",
  ]);
});

test("Ein unbekannter Nutzername erscheint, wie er ist", async () => {
  const id = await ticket();
  await post(id, note({ actor: "x.fremd" }));
  assert.equal(comments(id)[0].body, "Neustart angefragt von x.fremd (Gerät FW-01)");
});

test("Validierung als eigener Schritt: Art, Ausgang, Gerät, Kunde, Nutzer — alles Ungültige 400, nichts geschrieben", async () => {
  const id = await ticket();
  const bad = [
    note({ kind: "format-c" }), note({ kind: "" }), note({ kind: undefined }), note({ kind: "__proto__" }),
    note({ outcome: "maybe" }),
    note({ deviceKey: "12" }), note({ deviceKey: "g0" }), note({ deviceKey: undefined }),
    note({ customer: "" }), note({ customer: "a b" }), note({ customer: undefined }),
    note({ actor: "" }), note({ actor: undefined }), note({ actor: "x".repeat(151) }), note({ actor: "a\nb" }),
    note({ kind: "script", detail: "x".repeat(121) }), note({ kind: "script", detail: "a\nb" }), note({ kind: "script", detail: 5 }),
  ];
  for (const b of bad) assert.equal((await post(id, b)).status, 400, JSON.stringify(b));
  assert.equal((await post(id, "kein-objekt")).status, 400);
  assert.equal(comments(id).length, 0);
});

test("Bindung: nur für das Gerät und den Kunden dieses Tickets (409), unbekanntes Ticket 410, Ticket ohne Gerät 409", async () => {
  const id = await ticket();
  assert.equal((await post(id, note({ deviceKey: "g13" }))).status, 409, "anderes Gerät");
  assert.equal((await post(id, note({ customer: OTHER }))).status, 409, "anderer Kunde");
  assert.equal((await post(await ticket({ device: false }), note())).status, 409, "Ticket ohne Gerät");
  assert.equal((await post(999999, note())).status, 410);
  assert.equal((await post("abc", note())).status, 404, "keine Ticketnummer");
  assert.equal(comments(id).length, 0);
  // Ältere Verweise ohne key gelten als g<deviceId>.
  const alt = await ticket({ device: false });
  db.prepare("UPDATE tickets SET device_ref_json = ? WHERE id = ?").run(JSON.stringify({ app: "doku", customerCentralId: CENTRAL, deviceId: "12", name: "FW-01" }), alt);
  assert.equal((await post(alt, note())).status, 200);
});

test("Wirkung: Notiz ist intern (zählt nicht als Reaktion), ändert weder Status noch Zuständigkeit, hebt updated_at an", async () => {
  const id = await ticket();
  const before = db.prepare("SELECT status, assignee, first_response_at, updated_at FROM tickets WHERE id = ?").get(id);
  const notified = () => db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE ticket_id = ?").get(id).n;
  const notifiedBefore = notified();
  await new Promise((r) => setTimeout(r, 5));
  await post(id, note());
  const after = db.prepare("SELECT status, assignee, first_response_at, updated_at FROM tickets WHERE id = ?").get(id);
  assert.equal(after.status, before.status);
  assert.equal(after.assignee, before.assignee);
  assert.equal(after.first_response_at, before.first_response_at);
  assert.ok(after.updated_at > before.updated_at);
  assert.equal(notified(), notifiedBefore, "keine Benachrichtigung über die eigene Handlung");
});

test("Obergrenze: höchstens 40 Notizen je Ticket und Stunde, danach 429", async () => {
  const id = await ticket();
  for (let i = 0; i < 40; i += 1) assert.equal((await post(id, note())).status, 200, `Aufruf ${i + 1}`);
  const r = await post(id, note());
  assert.equal(r.status, 429);
  assert.equal(comments(id).length, 40);
  // Ein anderes Ticket ist davon nicht betroffen.
  assert.equal((await post(await ticket(), note())).status, 200);
});
