// Kundenportal — interne, NUR LESENDE Endpunkte in tickets (Spec §1.2, Schritt 1+2). Eigenes
// Geheimnis, Felder-Whitelist, Mandantengrenze, opake Kennungen statt fortlaufender Nummern.
//
// Review 2026-09-24, Befund 2: die Identität kommt als EIN signierter Kontext (X-Portal-Context,
// lib/portal-context.js), nicht mehr als Klartext-Header — dieser Test signiert ihn hier direkt
// mit demselben Geheimnis wie der Server (PORTAL_CONTEXT_SECRET), so wie es sonst customers täte.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "settings", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-portal-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "settings", "know", "runbooks", "emergency", "share", "status");
process.env.PORTAL_CONTEXT_SECRET = "portal-context-test-secret";
process.env.BRAND_NAME = "Beispiel IT";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const portalContext = require("@emha/stack-core/portal-context");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };

// Weit in der Vergangenheit: die bestehenden Tests unten sollen von der Stichtag-Regel (Befund 1)
// unberührt bleiben, ihre Tickets entstehen alle NACH diesem Zeitpunkt.
const EARLY_STICHTAG = 1;

function ctxHeader({ customerCentralId = "cust-central-1", contactCentralId = "contact-petra", scope = "all", portalEnabledAt = EARLY_STICHTAG, name = null, email = null, secret = process.env.PORTAL_CONTEXT_SECRET, ...opts } = {}) {
  return portalContext.sign({ contactCentralId, customerCentralId, scope, portalEnabledAt, name, email }, secret, opts);
}
function withContext(ctxOpts) {
  return require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets", { "X-Portal-Context": ctxHeader(ctxOpts) });
}

const PORTAL_ALL = withContext({ scope: "all" });
const PORTAL_OWN = withContext({ scope: "own" });

let server;
let base;
let db;
let customerId;
let ticketA, ticketB;

async function call(method, url, { body, headers = AUTH, raw = false } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (raw) return res;
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, text };
}

before(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();

  customerId = (await call("POST", "/api/customers", { body: { name: "Ostermann Bau GmbH" } })).data.id;
  db.prepare("UPDATE customers SET central_id = ? WHERE id = ?").run("cust-central-1", customerId);

  const other = (await call("POST", "/api/customers", { body: { name: "Fremdfirma GmbH" } })).data.id;
  db.prepare("UPDATE customers SET central_id = ? WHERE id = ?").run("cust-central-2", other);

  // Ticket A: Ansprechpartner ist die anfragende Kontaktperson (contact-petra) — "mine".
  ticketA = (await call("POST", "/api/tickets", {
    body: { customerId, title: "Drucker druckt nicht", description: "Seit heute früh", reporterName: "Petra Ostermann", reporterEmail: "petra@ostermann.example" },
  })).data.id;
  db.prepare("UPDATE tickets SET contact_central_id = ? WHERE id = ?").run("contact-petra", ticketA);

  // Ticket B: derselbe Kunde, aber ein anderer Ansprechpartner (Kollege) — sichtbar bei scope=all,
  // nicht bei scope=own.
  ticketB = (await call("POST", "/api/tickets", {
    body: { customerId, title: "VPN geht nicht", description: "Seit gestern", reporterName: "Kolja Ostermann", reporterEmail: "kolja@ostermann.example" },
  })).data.id;
  db.prepare("UPDATE tickets SET contact_central_id = ? WHERE id = ?").run("contact-kolja", ticketB);

  // Ticket bei der Fremdfirma — darf niemals im Portal des ersten Kunden auftauchen (IDOR-Kanarienvogel).
  await call("POST", "/api/tickets", { body: { customerId: other, title: "Fremdes Ticket" } });

  await call("POST", `/api/tickets/${ticketA}/comments`, { body: { body: "Interne Notiz, geht niemanden an", internal: true } });
  await call("POST", `/api/tickets/${ticketA}/comments`, { body: { body: "Wir schauen uns das an." } });
});
after(() => server.close());

test("403/404 ohne gültiges Geheimnis; TICKETS-/CUSTOMERS_INTERNAL_SECRET öffnet die Portal-Route nicht", async () => {
  assert.equal((await call("GET", "/api/internal/portal/tickets", { headers: { ...require("@emha/stack-core/service-auth-testkit").strip(PORTAL_ALL), "X-Internal-Auth": "" } })).status, 404);
  assert.equal((await call("GET", "/api/internal/portal/tickets", { headers: { ...require("@emha/stack-core/service-auth-testkit").strip(PORTAL_ALL), "X-Internal-Auth": "falsch" } })).status, 404);
  assert.equal((await call("GET", "/api/internal/portal/tickets", { headers: { ...require("@emha/stack-core/service-auth-testkit").strip(PORTAL_ALL), "X-Internal-Auth": "test" } })).status, 404, "TICKETS_INTERNAL_SECRET (App-Gate) öffnet die Portal-Route nicht");
  // Umgekehrt: das Portal-Geheimnis öffnet nicht die allgemeine interne API.
  const attention = await call("GET", "/api/internal/attention", { headers: require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets") });
  assert.equal(attention.status, 404);
});

// Review 2026-09-24, Befund 2: kein Klartext-Kontext mehr — ohne gültigen, unmanipulierten,
// nicht abgelaufenen Kontext gibt es immer 404, nie ein anderes Fehlerbild.
test("ohne gültigen Portal-Kontext → 404 (fehlend, falsches Geheimnis, abgelaufen, manipuliert, falscher Kunde)", async () => {
  assert.equal((await call("GET", "/api/internal/portal/tickets", { headers: require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets") })).status, 404, "kein Kontext-Header");
  assert.equal(
    (await call("GET", "/api/internal/portal/tickets", { headers: require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets", { "X-Portal-Context": ctxHeader({ secret: "falsches-geheimnis" }) }) })).status,
    404,
    "mit falschem Geheimnis signiert (z. B. ein kompromittiertes Portal, das das Geheimnis nie kennt)"
  );
  assert.equal(
    (await call("GET", "/api/internal/portal/tickets", { headers: require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets", { "X-Portal-Context": ctxHeader({ now: Date.now() - 1000, ttlMs: 500 }) }) })).status,
    404,
    "abgelaufener Kontext"
  );
  // Manipuliert: Nutzlast nachträglich verändert, Signatur passt nicht mehr zur neuen Nutzlast.
  const valid = ctxHeader();
  const [payloadB64, sig] = valid.split(".");
  const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  payload.scope = "all";
  payload.customerCentralId = "cust-central-2"; // versucht, sich einen anderen Kunden zuzuschreiben
  const tampered = `${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.${sig}`;
  assert.equal((await call("GET", "/api/internal/portal/tickets", { headers: require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets", { "X-Portal-Context": tampered }) })).status, 404, "manipulierte Nutzlast");
  assert.equal(
    (await call("GET", "/api/internal/portal/tickets", { headers: require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets", { "X-Portal-Context": ctxHeader({ scope: "irgendwas" }) }) })).status,
    404,
    "ungültiger scope"
  );
  assert.equal(
    (await call("GET", "/api/internal/portal/tickets", { headers: require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets", { "X-Portal-Context": ctxHeader({ customerCentralId: "unbekannt" }) }) })).status,
    404,
    "signierter, aber unbekannter Kunde"
  );
});

test("GET /tickets: Whitelist exakt, scope=all sieht beide Tickets, mine korrekt gesetzt", async () => {
  const r = await call("GET", "/api/internal/portal/tickets", { headers: PORTAL_ALL });
  assert.equal(r.status, 200);
  assert.equal(r.data.tickets.length, 2);
  for (const t of r.data.tickets) {
    assert.deepEqual(Object.keys(t).sort(), ["ref", "label", "title", "status", "statusWord", "priorityWord", "category", "createdAt", "updatedAt", "reporterName", "mine"].sort());
  }
  const a = r.data.tickets.find((t) => t.label === "T-1001");
  const b = r.data.tickets.find((t) => t.label === "T-1002");
  assert.equal(a.mine, true);
  assert.equal(b.mine, false);
  assert.match(a.ref, /^[0-9a-f-]{36}$/, "ref ist eine opake UUID, keine fortlaufende Nummer");
});

test("GET /tickets: scope=own sieht nur eigene Tickets", async () => {
  const r = await call("GET", "/api/internal/portal/tickets", { headers: PORTAL_OWN });
  assert.equal(r.status, 200);
  assert.equal(r.data.tickets.length, 1);
  assert.equal(r.data.tickets[0].label, "T-1001");
});

test("GET /tickets: fremder Kunde taucht nie auf (Mandantengrenze)", async () => {
  const r = await call("GET", "/api/internal/portal/tickets", { headers: PORTAL_ALL });
  const body = JSON.stringify(r.data);
  assert.ok(!body.includes("Fremdes Ticket"));
});

test("GET /tickets/:ref: Detail mit Whitelist, öffentliche Nachricht, keine interne Notiz", async () => {
  const list = await call("GET", "/api/internal/portal/tickets", { headers: PORTAL_ALL });
  const ref = list.data.tickets.find((t) => t.label === "T-1001").ref;
  const r = await call("GET", `/api/internal/portal/tickets/${ref}`, { headers: PORTAL_ALL });
  assert.equal(r.status, 200);
  // Review 2026-09-24, Befund 4: die Detailantwort bekam ein eigenes "attachments"-Feld für
  // Anhänge direkt am Ticket (comment_id IS NULL) -- vorher fehlten diese komplett.
  const expectedKeys = ["ref", "label", "title", "status", "statusWord", "priorityWord", "category", "createdAt", "updatedAt", "reporterName", "mine", "description", "messages", "closed", "attachments", "canConfirm", "canClose", "canRate", "rating"];
  assert.deepEqual(Object.keys(r.data).sort(), expectedKeys.sort());
  assert.equal(r.data.messages.length, 1);
  assert.equal(r.data.messages[0].body, "Wir schauen uns das an.");
  assert.equal(r.data.messages[0].von, "Beispiel IT");
  const body = JSON.stringify(r.data);
  assert.ok(!body.includes("Interne Notiz"));
  assert.ok(!body.includes("a.schmidt"));
  assert.ok(!body.includes("Anna Schmidt"));
  assert.ok(!body.includes("petra@ostermann.example"), "reporter_email darf nie ausgeliefert werden");
  assert.ok(!body.includes("kolja@ostermann.example"));
});

test("GET /tickets/:ref: opake Kennung eines fremden Kunden → 404 (IDOR)", async () => {
  const foreign = db.prepare("SELECT portal_ref FROM tickets WHERE title = 'Fremdes Ticket'").get();
  const r = await call("GET", `/api/internal/portal/tickets/${foreign.portal_ref}`, { headers: PORTAL_ALL });
  assert.equal(r.status, 404);
});

test("GET /tickets/:ref: scope=own darf ein fremdes Ticket desselben Kunden nicht lesen", async () => {
  const list = await call("GET", "/api/internal/portal/tickets", { headers: PORTAL_ALL });
  const refB = list.data.tickets.find((t) => t.label === "T-1002").ref;
  const r = await call("GET", `/api/internal/portal/tickets/${refB}`, { headers: PORTAL_OWN });
  assert.equal(r.status, 404);
});

// Review 2026-09-24, Befund 1 ("Stichtag"): Tickets vor dem Stichtag sind nur sichtbar, wenn sie
// einzeln freigegeben wurden (tickets.portal_visible).
test("Stichtag: ein Ticket vor dem Stichtag ist unsichtbar, außer es wurde einzeln freigegeben", async () => {
  const oldTicket = (await call("POST", "/api/tickets", { body: { customerId, title: "Altes Ticket vor dem Stichtag" } })).data.id;
  db.prepare("UPDATE tickets SET contact_central_id = 'contact-petra', created_at = 100 WHERE id = ?").run(oldTicket);
  const oldRef = db.prepare("SELECT portal_ref FROM tickets WHERE id = ?").get(oldTicket).portal_ref;

  // Stichtag deutlich nach der Ticket-Anlage (100).
  const ctxAfterStichtag = withContext({ portalEnabledAt: 1_000_000 });

  const list = await call("GET", "/api/internal/portal/tickets", { headers: ctxAfterStichtag });
  assert.ok(!JSON.stringify(list.data).includes("Altes Ticket vor dem Stichtag"), "vor dem Stichtag entstanden, nicht freigegeben -> unsichtbar in der Liste");
  const detail = await call("GET", `/api/internal/portal/tickets/${oldRef}`, { headers: ctxAfterStichtag });
  assert.equal(detail.status, 404, "vor dem Stichtag entstanden, nicht freigegeben -> auch im Detail unsichtbar");

  // Einzeln freigeben (Ticketakte, Schalter "Im Kundenportal sichtbar").
  db.prepare("UPDATE tickets SET portal_visible = 1 WHERE id = ?").run(oldTicket);
  const listAfter = await call("GET", "/api/internal/portal/tickets", { headers: ctxAfterStichtag });
  assert.ok(JSON.stringify(listAfter.data).includes("Altes Ticket vor dem Stichtag"), "nach Freigabe sichtbar, obwohl vor dem Stichtag entstanden");
  const detailAfter = await call("GET", `/api/internal/portal/tickets/${oldRef}`, { headers: ctxAfterStichtag });
  assert.equal(detailAfter.status, 200);

  db.prepare("UPDATE tickets SET portal_visible = 0 WHERE id = ?").run(oldTicket); // aufräumen
});

test("Stichtag: ein Ticket ohne Stichtag im Kontext (portalEnabledAt fehlt) bleibt unsichtbar, außer freigegeben (fail closed)", async () => {
  const token = portalContext.sign({ contactCentralId: "contact-petra", customerCentralId: "cust-central-1", scope: "all", portalEnabledAt: null }, process.env.PORTAL_CONTEXT_SECRET);
  const r = await call("GET", "/api/internal/portal/tickets", { headers: require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets", { "X-Portal-Context": token }) });
  assert.equal(r.status, 200);
  // Ticket A/B sind nicht einzeln freigegeben -> bei fehlendem Stichtag unsichtbar, nicht etwa alle.
  assert.equal(r.data.tickets.length, 0);
});

test("Anhänge: nur public=1 wird ausgeliefert, Mandantengrenze gilt auch beim Download", async () => {
  const list = await call("GET", "/api/internal/portal/tickets", { headers: PORTAL_ALL });
  const refA = list.data.tickets.find((t) => t.label === "T-1001").ref;

  db.prepare("INSERT INTO attachments (ticket_id, comment_id, filename, mime, size, path, portal_ref, created_at) VALUES (?, NULL, 'geheim.pdf', 'application/pdf', 100, 'x/y', 'att-private', ?)").run(ticketA, Date.now());
  const dataDir = process.env.TICKETS_DATA_DIR;
  fs.mkdirSync(path.join(dataDir, "attachments", "pub"), { recursive: true });
  fs.writeFileSync(path.join(dataDir, "attachments", "pub", "datei.txt"), "Inhalt");
  db.prepare("INSERT INTO attachments (ticket_id, comment_id, filename, mime, size, path, public, portal_ref, created_at) VALUES (?, NULL, 'freigegeben.txt', 'text/plain', 6, 'pub/datei.txt', 1, 'att-public', ?)").run(ticketA, Date.now());

  const detail = await call("GET", `/api/internal/portal/tickets/${refA}`, { headers: PORTAL_ALL });
  assert.ok(!JSON.stringify(detail.data).includes("geheim.pdf"), "interner Anhang taucht nie auf, auch nicht am Ticket");
  // Review 2026-09-24, Befund 4: ein öffentlicher Anhang DIREKT am Ticket (comment_id IS NULL,
  // public=1) muss in der Detailantwort auftauchen -- vorher lieferte sie nur Anhänge an
  // Kommentaren, ein beim Anlegen im Portal hochgeladener Anhang war für den Kontakt unsichtbar.
  assert.ok(Array.isArray(detail.data.attachments), "die Detailantwort braucht ein eigenes attachments-Feld für Ticket-Anhänge");
  const ticketLevel = detail.data.attachments.find((a) => a.filename === "freigegeben.txt");
  assert.ok(ticketLevel, "der öffentliche Ticket-Anhang muss in attachments auftauchen");
  assert.equal(ticketLevel.ref, "att-public");
  assert.equal(ticketLevel.size, 6);

  const forbidden = await call("GET", "/api/internal/portal/attachments/att-private", { headers: PORTAL_ALL, raw: true });
  assert.equal(forbidden.status, 404);

  const ok = await call("GET", "/api/internal/portal/attachments/att-public", { headers: PORTAL_ALL, raw: true });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
  assert.match(ok.headers.get("content-disposition") || "", /attachment/);
  assert.equal(await ok.text(), "Inhalt");

  const wrongCustomer = await call("GET", "/api/internal/portal/attachments/att-public", {
    headers: require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets", { "X-Portal-Context": ctxHeader({ customerCentralId: "cust-central-2", contactCentralId: "irgendwer" }) }),
    raw: true,
  });
  assert.equal(wrongCustomer.status, 404);
});

// Review 2026-09-24, Befund 1 ("Stichtag"): ein öffentlicher Anhang eines Tickets, das VOR dem
// Stichtag entstand und nicht einzeln freigegeben ist, darf über eine erratene/geleakte portal_ref
// nicht trotzdem herunterladbar sein.
test("Anhänge: ein Anhang eines Tickets vor dem Stichtag ist gesperrt, bis das Ticket freigegeben wird", async () => {
  const oldTicket = (await call("POST", "/api/tickets", { body: { customerId, title: "Altes Ticket mit Anhang" } })).data.id;
  db.prepare("UPDATE tickets SET contact_central_id = 'contact-petra', created_at = 100 WHERE id = ?").run(oldTicket);
  const dataDir = process.env.TICKETS_DATA_DIR;
  fs.mkdirSync(path.join(dataDir, "attachments", "pub"), { recursive: true });
  fs.writeFileSync(path.join(dataDir, "attachments", "pub", "altes-dokument.txt"), "Inhalt");
  db.prepare(
    "INSERT INTO attachments (ticket_id, comment_id, filename, mime, size, path, public, portal_ref, created_at) VALUES (?, NULL, 'altes-dokument.txt', 'text/plain', 6, 'pub/altes-dokument.txt', 1, 'att-vor-stichtag', ?)"
  ).run(oldTicket, Date.now());

  const ctxAfterStichtag = withContext({ portalEnabledAt: 1_000_000 });
  const before = await call("GET", "/api/internal/portal/attachments/att-vor-stichtag", { headers: ctxAfterStichtag });
  assert.equal(before.status, 404, "Anhang eines nicht sichtbaren Tickets bleibt gesperrt");

  db.prepare("UPDATE tickets SET portal_visible = 1 WHERE id = ?").run(oldTicket);
  const after = await call("GET", "/api/internal/portal/attachments/att-vor-stichtag", { headers: ctxAfterStichtag });
  assert.equal(after.status, 200, "nach Freigabe des Tickets ist der Anhang herunterladbar");

  db.prepare("UPDATE tickets SET portal_visible = 0 WHERE id = ?").run(oldTicket); // aufräumen
});

// Review 2026-09-24, Befund 5: ein Anhang an einem INTERNEN Kommentar bleibt auch dann gesperrt,
// wenn er selbst public=1 wäre — die Detailansicht filtert interne Kommentare zwar schon vorher
// heraus, der Download-Pfad selbst prüfte das vor dem Fix NIE (nur a.public=1).
test("Anhänge: ein Anhang an einem internen Kommentar bleibt gesperrt, selbst wenn er public=1 ist", async () => {
  const commentRow = db.prepare("SELECT id FROM ticket_comments WHERE ticket_id = ? AND internal = 1").get(ticketA);
  db.prepare(
    "INSERT INTO attachments (ticket_id, comment_id, filename, mime, size, path, public, portal_ref, created_at) VALUES (?, ?, 'interner-anhang.txt', 'text/plain', 6, 'pub/datei.txt', 1, 'att-internal-public', ?)"
  ).run(ticketA, commentRow.id, Date.now());

  const r = await call("GET", "/api/internal/portal/attachments/att-internal-public", { headers: PORTAL_ALL, raw: true });
  assert.equal(r.status, 404, "public=1 an einem internen Kommentar darf den Download trotzdem nicht erlauben");
});

// Review 2026-09-24, Befund 9: der ASCII-Rückfall in Content-Disposition darf kein Byte außerhalb
// von \x20-\x7e enthalten (ein Umlaut landete vorher unverändert im Header-Wert); filename*= trägt
// weiterhin die vollständige UTF-8-Fassung.
test("Anhänge: Content-Disposition-Rückfall ist reines ASCII, filename*= bleibt vollständiges UTF-8", async () => {
  const dataDir = process.env.TICKETS_DATA_DIR;
  fs.writeFileSync(path.join(dataDir, "attachments", "pub", "umlaut.txt"), "Inhalt");
  db.prepare(
    "INSERT INTO attachments (ticket_id, comment_id, filename, mime, size, path, public, portal_ref, created_at) VALUES (?, NULL, 'Rechnung_Städteübersicht_Ä.pdf', 'text/plain', 6, 'pub/umlaut.txt', 1, 'att-umlaut', ?)"
  ).run(ticketA, Date.now());

  const r = await call("GET", "/api/internal/portal/attachments/att-umlaut", { headers: PORTAL_ALL, raw: true });
  assert.equal(r.status, 200);
  const cd = r.headers.get("content-disposition") || "";
  const asciiPart = cd.match(/filename="([^"]*)"/)[1];
  assert.ok(/^[\x20-\x7e]*$/.test(asciiPart), `ASCII-Rückfall enthält ein Byte außerhalb von \\x20-\\x7e: ${JSON.stringify(asciiPart)}`);
  assert.match(cd, /filename\*=UTF-8''Rechnung_St%C3%A4dte%C3%BCbersicht_%C3%84\.pdf/);
});

// ====================================================================================================
// Kundenportal Schritt 3 -- Schreiben: neues Ticket, Antworten, Anhaenge (Spec Schritt 3).
// ====================================================================================================

function multipartBody(fields, files) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields || {})) if (v != null) form.append(k, String(v));
  for (const f of files || []) form.append("files", new Blob([f.content], { type: f.mime }), f.name);
  return form;
}
async function callMultipart(method, url, { fields, files, headers = {} } = {}) {
  const res = await fetch(base + url, { method, headers, body: multipartBody(fields, files) });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, headers: res.headers };
}

test("Vorbereitung Schritt 3: eine Kategorie ist im Portal freigegeben (categories.portal_visible)", async () => {
  db.prepare("UPDATE categories SET portal_visible = 1 WHERE name = 'Stoerung' OR name = 'Störung'").run();
  const meta = await call("GET", "/api/internal/portal/meta", { headers: PORTAL_ALL });
  assert.equal(meta.status, 200);
  assert.deepEqual(meta.data.priorities, ["normal", "hoch"]);
  assert.ok(meta.data.categories.length >= 1);
});

test("GET /meta: ohne gueltigen Kontext -> 404, mit falschem Geheimnis -> 404", async () => {
  assert.equal((await call("GET", "/api/internal/portal/meta", { headers: require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets") })).status, 404);
  assert.equal((await call("GET", "/api/internal/portal/meta", { headers: { ...require("@emha/stack-core/service-auth-testkit").strip(PORTAL_ALL), "X-Internal-Auth": "falsch" } })).status, 404);
});

test("POST /tickets: legt ein Ticket an, Kunde kommt aus dem Kontext, source=portal, contact_central_id gesetzt", async () => {
  const r = await callMultipart("POST", "/api/internal/portal/tickets", {
    fields: { title: "Neues Ticket aus dem Portal", description: "Beschreibung des Anliegens", category: "Störung", priority: "hoch", customerId: "999999" },
    headers: PORTAL_ALL,
  });
  assert.equal(r.status, 201);
  assert.match(r.data.ref, /^[0-9a-f-]{36}$/);
  assert.match(r.data.label, /^T-\d+$/);
  const row = db.prepare("SELECT * FROM tickets WHERE portal_ref = ?").get(r.data.ref);
  assert.equal(row.customer_id, customerId, "der Kunde kommt aus dem signierten Kontext, ein customerId im Rumpf wird ignoriert");
  assert.equal(row.source, "portal");
  assert.equal(row.contact_central_id, "contact-petra");
  assert.equal(row.priority, "hoch");
  assert.equal(row.status, "neu");
});

// Bugfix 2026-09-24, Befund 4: Melder = Kontaktname, Melder-E-Mail = Kontaktadresse -- beide
// kommen NUR aus dem signierten Kontext, ein Rumpf-Feld wird nie uebernommen. Dasselbe Ereignis
// bekommt einen lesbaren Verlauf-Eintrag statt des rohen Namens "portal_created".
test("POST /tickets: Melder/E-Mail aus dem signierten Kontext, nie aus dem Rumpf; Verlauf-Ereignis portal_created", async () => {
  const ctx = withContext({ name: "Petra Ostermann", email: "petra@ostermann.example" });
  const r = await callMultipart("POST", "/api/internal/portal/tickets", {
    fields: {
      title: "Mit Kontaktdaten", description: "y", category: "Störung", priority: "normal",
      reporterName: "Eingeschleust", reporterEmail: "boese@example.com",
    },
    headers: ctx,
  });
  assert.equal(r.status, 201);
  const row = db.prepare("SELECT * FROM tickets WHERE portal_ref = ?").get(r.data.ref);
  assert.equal(row.reporter_name, "Petra Ostermann", "Melder kommt aus dem signierten Kontext, nicht aus dem Rumpf");
  assert.equal(row.reporter_email, "petra@ostermann.example", "Melder-E-Mail kommt aus dem signierten Kontext, nicht aus dem Rumpf");
  const event = db.prepare("SELECT payload FROM ticket_events WHERE ticket_id = ? AND kind = 'portal_created'").get(row.id);
  assert.ok(event, "Verlauf bekommt ein portal_created-Ereignis");
  assert.equal(JSON.parse(event.payload).contactName, "Petra Ostermann");
});

test("POST /tickets: ohne Kontaktname/-adresse im Kontext bleiben Melder/E-Mail leer, kein Absturz", async () => {
  const r = await callMultipart("POST", "/api/internal/portal/tickets", {
    fields: { title: "Ohne Kontaktdaten", description: "y", category: "Störung", priority: "normal" },
    headers: PORTAL_ALL,
  });
  assert.equal(r.status, 201);
  const row = db.prepare("SELECT * FROM tickets WHERE portal_ref = ?").get(r.data.ref);
  assert.equal(row.reporter_name, null);
  assert.equal(row.reporter_email, null);
});

test("POST /tickets: ohne/mit falschem/abgelaufenem Kontext -> 404", async () => {
  const fields = { title: "x", description: "y", category: "Störung", priority: "normal" };
  assert.equal((await callMultipart("POST", "/api/internal/portal/tickets", { fields, headers: require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets") })).status, 404);
  assert.equal((await callMultipart("POST", "/api/internal/portal/tickets", { fields, headers: require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets", { "X-Portal-Context": ctxHeader({ secret: "falsch" }) }) })).status, 404);
  assert.equal(
    (await callMultipart("POST", "/api/internal/portal/tickets", { fields, headers: require("@emha/stack-core/service-auth-testkit").headers("portal", "tickets", { "X-Portal-Context": ctxHeader({ now: Date.now() - 1000, ttlMs: 500 }) }) })).status,
    404
  );
});

test("POST /tickets: unbekannte Kategorie oder Prioritaet 'kritisch' -> 400", async () => {
  const badCategory = await callMultipart("POST", "/api/internal/portal/tickets", {
    fields: { title: "x", description: "y", category: "Sabotage", priority: "normal" }, headers: PORTAL_ALL,
  });
  assert.equal(badCategory.status, 400);
  const badPriority = await callMultipart("POST", "/api/internal/portal/tickets", {
    fields: { title: "x", description: "y", category: "Störung", priority: "kritisch" }, headers: PORTAL_ALL,
  });
  assert.equal(badPriority.status, 400);
  const missingTitle = await callMultipart("POST", "/api/internal/portal/tickets", {
    fields: { title: "", description: "y", category: "Störung", priority: "normal" }, headers: PORTAL_ALL,
  });
  assert.equal(missingTitle.status, 400);
});

test("POST /tickets: falscher Dateityp (SVG) -> 400, kein Ticket entsteht", async () => {
  const before = db.prepare("SELECT COUNT(*) AS n FROM tickets").get().n;
  const r = await callMultipart("POST", "/api/internal/portal/tickets", {
    fields: { title: "Mit boesem Anhang", description: "y", category: "Störung", priority: "normal" },
    files: [{ name: "bild.svg", mime: "image/svg+xml", content: "<svg onload=alert(1)></svg>" }],
    headers: PORTAL_ALL,
  });
  assert.equal(r.status, 400);
  const after = db.prepare("SELECT COUNT(*) AS n FROM tickets").get().n;
  assert.equal(after, before, "eine abgelehnte Datei darf kein Ticket anlegen");
});

test("POST /tickets: erlaubter Anhang wird gespeichert und public=1 (Kunden-Upload)", async () => {
  // Review 2026-09-24, Befund 10: seit der Magic-Bytes-Prüfung braucht eine .png-Datei auch eine
  // echte PNG-Signatur -- reiner Text mit .png-Endung wird jetzt korrekt abgelehnt.
  const r = await callMultipart("POST", "/api/internal/portal/tickets", {
    fields: { title: "Mit Anhang", description: "y", category: "Störung", priority: "normal" },
    files: [{ name: "screenshot.png", mime: "image/png", content: Buffer.from("89504e470d0a1a0a0000000d49484452", "hex") }],
    headers: PORTAL_ALL,
  });
  assert.equal(r.status, 201);
  const row = db.prepare("SELECT * FROM tickets WHERE portal_ref = ?").get(r.data.ref);
  const att = db.prepare("SELECT * FROM attachments WHERE ticket_id = ?").get(row.id);
  assert.equal(att.filename, "screenshot.png");
  assert.equal(att.public, 1, "ein vom Kunden hochgeladener Anhang ist sofort oeffentlich");
});

// Review 2026-09-24, Befund 10: Endung + MIME-Typ allein genügen nicht -- eine Datei, die mit
// korrekter Endung/MIME, aber FALSCHEM Inhalt ankommt (keine echte PDF-Signatur), muss die GANZE
// Anfrage ablehnen -- vor diesem Befund landete sie einfach als Anhang in der Ablage.
test("POST /tickets: Datei mit .pdf-Endung/MIME, aber ohne PDF-Signatur -> 400, kein Ticket entsteht", async () => {
  const before = db.prepare("SELECT COUNT(*) AS n FROM tickets").get().n;
  const r = await callMultipart("POST", "/api/internal/portal/tickets", {
    fields: { title: "Getarnte Datei", description: "y", category: "Störung", priority: "normal" },
    files: [{ name: "rechnung.pdf", mime: "application/pdf", content: "Das ist gar kein PDF, nur Text." }],
    headers: PORTAL_ALL,
  });
  assert.equal(r.status, 400);
  const after = db.prepare("SELECT COUNT(*) AS n FROM tickets").get().n;
  assert.equal(after, before, "eine inhaltlich falsche Datei darf kein Ticket anlegen");
});

test("POST /tickets: eine echte PDF-Datei (korrekte Signatur) wird angenommen", async () => {
  const r = await callMultipart("POST", "/api/internal/portal/tickets", {
    fields: { title: "Echtes PDF", description: "y", category: "Störung", priority: "normal" },
    files: [{ name: "rechnung.pdf", mime: "application/pdf", content: "%PDF-1.4\n...\n%%EOF" }],
    headers: PORTAL_ALL,
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
});

// Review 2026-09-24, Befund 10: die Ticketakte (Mitarbeiter-Ansicht) markiert einen vom Kunden
// hochgeladenen Anhang riskanter Formate mit einem Warnhinweis, unabhängig von der Farbe.
test("Mitarbeiter-Ansicht: ein vom Kunden hochgeladenes .zip bekommt warnBeforeOpen=true, ein .png nicht", async () => {
  const zipContent = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]);
  const upload = await callMultipart("POST", "/api/internal/portal/tickets", {
    fields: { title: "Mit Zip-Anhang", description: "y", category: "Störung", priority: "normal" },
    files: [{ name: "archiv.zip", mime: "application/zip", content: zipContent }, { name: "bild.png", mime: "image/png", content: Buffer.from("89504e470d0a1a0a0000000d49484452", "hex") }],
    headers: PORTAL_ALL,
  });
  assert.equal(upload.status, 201, JSON.stringify(upload.data));
  const row = db.prepare("SELECT * FROM tickets WHERE portal_ref = ?").get(upload.data.ref);
  const staffView = await call("GET", `/api/tickets/${row.id}`);
  const zipAtt = staffView.data.attachments.find((a) => a.filename === "archiv.zip");
  const pngAtt = staffView.data.attachments.find((a) => a.filename === "bild.png");
  assert.equal(zipAtt.customerUploaded, true);
  assert.equal(zipAtt.warnBeforeOpen, true, "ein vom Kunden hochgeladenes .zip muss den Warnhinweis bekommen");
  assert.equal(pngAtt.warnBeforeOpen, false, "ein .png ist nicht in der Warnliste");
});

// Review 2026-09-24, Befund 5: `defParamCharset: "utf8"` an multer -- ohne diese Option dekodiert
// busboy Datei-/Feldnamen als Latin-1, ein per UTF-8 gesendeter Name wie "Übersicht ä.txt" käme
// verstümmelt an.
test("POST /tickets: Dateiname mit Umlauten kommt unverändert (korrektes UTF-8) an", async () => {
  const r = await callMultipart("POST", "/api/internal/portal/tickets", {
    fields: { title: "Mit Umlaut-Datei", description: "y", category: "Störung", priority: "normal" },
    files: [{ name: "Übersicht ä.txt", mime: "text/plain", content: "Inhalt" }],
    headers: PORTAL_ALL,
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const row = db.prepare("SELECT * FROM tickets WHERE portal_ref = ?").get(r.data.ref);
  const att = db.prepare("SELECT * FROM attachments WHERE ticket_id = ?").get(row.id);
  assert.equal(att.filename, "Übersicht ä.txt");
});

let replyableTicket, replyableRef;
test("Vorbereitung: ein Ticket, das die Kontaktperson selbst sieht (own/all)", async () => {
  const r = await callMultipart("POST", "/api/internal/portal/tickets", {
    fields: { title: "Fuer Antworttests", description: "y", category: "Störung", priority: "normal" }, headers: PORTAL_ALL,
  });
  replyableRef = r.data.ref;
  replyableTicket = db.prepare("SELECT * FROM tickets WHERE portal_ref = ?").get(replyableRef).id;
});

test("POST /tickets/:ref/replies: legt einen oeffentlichen, nicht-internen Kommentar an, Autor = Kontaktname", async () => {
  const r = await callMultipart("POST", `/api/internal/portal/tickets/${replyableRef}/replies`, {
    fields: { body: "Es ist immer noch kaputt.", internal: "true" }, headers: withContext({ name: "Petra Ostermann" }),
  });
  assert.equal(r.status, 201);
  const comment = db.prepare("SELECT * FROM ticket_comments WHERE ticket_id = ? ORDER BY id DESC LIMIT 1").get(replyableTicket);
  assert.equal(comment.internal, 0, "internal aus dem Rumpf ist nie setzbar -- eine Portal-Antwort ist immer oeffentlich");
  assert.equal(comment.origin, "portal");
  assert.equal(comment.author, "Petra Ostermann", "Autor = Kontaktname");
  // Bugfix 2026-09-24, Befund 2: das Verlauf-Ereignis traegt Quelle UND Kontaktname, damit die
  // Ticketakte "Antwort über das Kundenportal (<Kontakt>)" statt des Statuslink-Texts zeigt.
  const event = db.prepare("SELECT payload FROM ticket_events WHERE ticket_id = ? AND kind = 'public_reply' ORDER BY id DESC LIMIT 1").get(replyableTicket);
  const payload = JSON.parse(event.payload);
  assert.equal(payload.quelle, "portal");
  assert.equal(payload.author, "Petra Ostermann");
});

test("POST /tickets/:ref/replies: fremdes Ticket -> 404 (own-Kontext eines anderen Kontakts)", async () => {
  const foreignCtx = withContext({ contactCentralId: "contact-irgendwer", scope: "own" });
  const r = await callMultipart("POST", `/api/internal/portal/tickets/${replyableRef}/replies`, { fields: { body: "Hallo" }, headers: foreignCtx });
  assert.equal(r.status, 404);
});

test("POST /tickets/:ref/replies: leerer Text -> 400", async () => {
  const r = await callMultipart("POST", `/api/internal/portal/tickets/${replyableRef}/replies`, { fields: { body: "" }, headers: PORTAL_ALL });
  assert.equal(r.status, 400);
});

// Tiefe-Audit A3 Paket 4: Kundenantwort an EINER Stelle -- dieselben Regeln wie Mail/Statuslink.
test("POST /tickets/:ref/replies: 'wartet auf Kunde' und 'gelöst' gehen auf 'offen', gelöst mit neuer Lösungsfrist", async () => {
  db.prepare("UPDATE tickets SET status = 'wartet_kunde' WHERE id = ?").run(replyableTicket);
  const waiting = await callMultipart("POST", `/api/internal/portal/tickets/${replyableRef}/replies`, { fields: { body: "Hier die Info." }, headers: PORTAL_ALL });
  assert.equal(waiting.status, 201);
  assert.equal(db.prepare("SELECT status FROM tickets WHERE id = ?").get(replyableTicket).status, "offen", "wartet auf Kunde -> offen");

  const resolvedAt = Date.now() - 60 * 1000;
  db.prepare("UPDATE tickets SET status = 'geloest', resolved_at = ?, first_response_at = NULL, sla_resolve_due_at = ? WHERE id = ?").run(resolvedAt, resolvedAt - 1000, replyableTicket);
  const reopen = await callMultipart("POST", `/api/internal/portal/tickets/${replyableRef}/replies`, { fields: { body: "Doch nicht gelöst." }, headers: PORTAL_ALL });
  assert.equal(reopen.status, 201);
  const row = db.prepare("SELECT * FROM tickets WHERE id = ?").get(replyableTicket);
  assert.equal(row.status, "offen");
  assert.ok(row.sla_resolve_due_at > Date.now(), "Lösungsfrist läuft ab der Wiedereröffnung neu");
  assert.equal(row.first_response_at, resolvedAt, "die Lösung gilt weiter als erste Reaktion");
  const status = db.prepare("SELECT payload FROM ticket_events WHERE ticket_id = ? AND kind = 'status' ORDER BY id DESC LIMIT 1").get(replyableTicket);
  assert.match(JSON.parse(status.payload).grund, /Kundenportal/);
  assert.ok(db.prepare("SELECT 1 FROM ticket_events WHERE ticket_id = ? AND kind = 'sla_reset'").get(replyableTicket));
});

test("POST /tickets/:ref/replies: kürzlich geschlossen -> wieder offen; lange geschlossen -> Folgevorgang mit Bezug", async () => {
  db.prepare("UPDATE tickets SET status = 'geschlossen', closed_at = ?, resolved_at = ? WHERE id = ?").run(Date.now() - 60 * 1000, Date.now() - 60 * 1000, replyableTicket);
  const recent = await callMultipart("POST", `/api/internal/portal/tickets/${replyableRef}/replies`, { fields: { body: "Nochmal?" }, headers: PORTAL_ALL });
  assert.equal(recent.status, 201);
  assert.equal(recent.data.followUp, undefined);
  assert.equal(db.prepare("SELECT status FROM tickets WHERE id = ?").get(replyableTicket).status, "offen");

  const longAgo = Date.now() - 30 * 24 * 3600 * 1000;
  db.prepare("UPDATE tickets SET status = 'geschlossen', closed_at = ?, resolved_at = ? WHERE id = ?").run(longAgo, longAgo, replyableTicket);
  const before = db.prepare("SELECT COUNT(*) AS n FROM ticket_comments WHERE ticket_id = ?").get(replyableTicket).n;
  const late = await callMultipart("POST", `/api/internal/portal/tickets/${replyableRef}/replies`, {
    fields: { body: "Das Problem ist wieder da." }, headers: withContext({ name: "Petra Ostermann" }),
  });
  assert.equal(late.status, 201, JSON.stringify(late.data));
  assert.equal(late.data.followUp, true);
  assert.ok(late.data.ref && late.data.ref !== replyableRef, "das Portal bekommt die Kennung des neuen Vorgangs");
  const original = db.prepare("SELECT * FROM tickets WHERE id = ?").get(replyableTicket);
  assert.equal(original.status, "geschlossen", "das alte Ticket bleibt geschlossen");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_comments WHERE ticket_id = ?").get(replyableTicket).n, before);
  const followUp = db.prepare("SELECT * FROM tickets WHERE portal_ref = ?").get(late.data.ref);
  assert.match(followUp.title, /^Folgevorgang zu T-/);
  assert.equal(followUp.customer_id, original.customer_id);
  assert.equal(followUp.source, "portal");
  assert.equal(followUp.contact_central_id, "contact-petra");
  const comment = db.prepare("SELECT * FROM ticket_comments WHERE ticket_id = ?").get(followUp.id);
  assert.equal(comment.body, "Das Problem ist wieder da.");
  assert.equal(comment.origin, "portal");
  assert.ok(db.prepare("SELECT 1 FROM ticket_links WHERE a_id = ? AND b_id = ? AND kind = 'bezug'").get(followUp.id, replyableTicket));
  // Der Folgevorgang ist für den Kontakt im Portal sichtbar (entstand nach dem Stichtag).
  assert.equal((await call("GET", `/api/internal/portal/tickets/${late.data.ref}`, { headers: PORTAL_ALL })).status, 200);
  db.prepare("UPDATE tickets SET status = 'offen', closed_at = NULL WHERE id = ?").run(replyableTicket); // aufräumen
});

test("Wiedereröffnungsfrist ist einstellbar (0 = immer Folgevorgang) und wird geprüft", async () => {
  assert.equal((await call("PUT", "/api/settings/reopen-window", { body: { days: -1 } })).status, 400);
  assert.equal((await call("PUT", "/api/settings/reopen-window", { body: { days: "7" } })).status, 400);
  const r = await call("PUT", "/api/settings/reopen-window", { body: { days: 0 } });
  assert.equal(r.status, 200);
  assert.equal((await call("GET", "/api/settings")).data.reopenWindowDays, 0);
  db.prepare("UPDATE tickets SET status = 'geschlossen', closed_at = ? WHERE id = ?").run(Date.now() - 1000, replyableTicket);
  const res = await callMultipart("POST", `/api/internal/portal/tickets/${replyableRef}/replies`, { fields: { body: "Sofort Folgevorgang" }, headers: PORTAL_ALL });
  assert.equal(res.data.followUp, true);
  await call("PUT", "/api/settings/reopen-window", { body: { days: 14 } });
  db.prepare("UPDATE tickets SET status = 'offen', closed_at = NULL WHERE id = ?").run(replyableTicket);
});

test("Ansprechpartner: PATCH contactCentralId lehnt einen Kontakt ab, der nicht zum Kunden gehoert", async () => {
  // Ohne Kundenstamm-Anbindung (kein CUSTOMERS_INTERNAL_SECRET in diesem Testlauf) ist die
  // Kontaktliste des Sync-Caches leer -- jede Kennung gilt also als fremd, auch eine erfundene.
  const r = await call("PATCH", `/api/tickets/${ticketA}`, { body: { contactCentralId: "contact-erfunden" } });
  assert.equal(r.status, 400);
});

test("PATCH /api/attachments/:id: Schalter 'fuer Kunden sichtbar' laesst sich umschalten", async () => {
  const upload = await callMultipart("POST", "/api/internal/portal/tickets", {
    fields: { title: "Fuer Anhang-Toggle", description: "y", category: "Störung", priority: "normal" },
    files: [{ name: "anhang.txt", mime: "text/plain", content: "hallo" }],
    headers: PORTAL_ALL,
  });
  const row = db.prepare("SELECT * FROM tickets WHERE portal_ref = ?").get(upload.data.ref);
  const att = db.prepare("SELECT * FROM attachments WHERE ticket_id = ?").get(row.id);
  assert.equal(att.public, 1);
  const off = await call("PATCH", `/api/attachments/${att.id}`, { body: { public: false } });
  assert.equal(off.status, 200);
  assert.equal(off.data.public, false);
  // Review 2026-09-24, Befund 12: dieselbe Rechteprüfung wie beim Löschen -- ein Mitarbeiter, der
  // den Anhang weder hochgeladen hat noch Administrator ist, darf die Sichtbarkeit nicht ändern.
  // Vorher gab es hier GAR keine Prüfung: jeder angemeldete Mitarbeiter konnte jeden internen
  // Anhang jedes Tickets für den Kunden sichtbar machen.
  const NON_ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "t.other", "X-Authentik-Name": "Theo Other", "X-Authentik-Email": "t.other@example.test", "X-Authentik-Groups": "tool-tickets" };
  const forbidden = await call("PATCH", `/api/attachments/${att.id}`, { body: { public: true }, headers: NON_ADMIN });
  assert.equal(forbidden.status, 403);
  assert.equal(db.prepare("SELECT public FROM attachments WHERE id = ?").get(att.id).public, 0, "die abgelehnte Anfrage darf nichts geändert haben");
  // Der Verlauf erhält einen Eintrag für die erfolgreiche Änderung oben.
  const events = db.prepare("SELECT * FROM ticket_events WHERE ticket_id = ? AND kind = 'attachment_visibility'").all(row.id);
  assert.ok(events.length >= 1, "die Sichtbarkeitsänderung muss im Verlauf stehen");
  assert.equal(db.prepare("SELECT public FROM attachments WHERE id = ?").get(att.id).public, 0);
});

// ====================================================================================================
// Tiefe-Audit A4 (portal): Verbergen schlägt Stichtag, Absender korrekt, Paginierung, Mandantengrenze
// ====================================================================================================

test("Verbergen schlägt Stichtag und Freigabe: Liste, Detail, Anhang und Antwort sehen das Ticket nicht", async () => {
  const created = await callMultipart("POST", "/api/internal/portal/tickets", {
    fields: { title: "Personalsache", description: "vertraulich", category: "Störung", priority: "normal" },
    files: [{ name: "vertrag.txt", mime: "text/plain", content: "geheim" }],
    headers: PORTAL_ALL,
  });
  assert.equal(created.status, 201);
  const ref = created.data.ref;
  const row = db.prepare("SELECT * FROM tickets WHERE portal_ref = ?").get(ref);
  const att = db.prepare("SELECT portal_ref FROM attachments WHERE ticket_id = ?").get(row.id);

  const hide = await call("PATCH", `/api/tickets/${row.id}`, { body: { portalMode: "verborgen" } });
  assert.equal(hide.status, 200, JSON.stringify(hide.data));
  // Auch zusätzlich einzeln freigegeben: verborgen gewinnt.
  db.prepare("UPDATE tickets SET portal_visible = 1 WHERE id = ?").run(row.id);
  const list = await call("GET", "/api/internal/portal/tickets", { headers: PORTAL_ALL });
  assert.ok(!list.data.tickets.some((t) => t.ref === ref), "nicht in der Liste");
  assert.equal((await call("GET", `/api/internal/portal/tickets/${ref}`, { headers: PORTAL_ALL })).status, 404);
  assert.equal((await call("GET", `/api/internal/portal/attachments/${att.portal_ref}`, { headers: PORTAL_ALL, raw: true })).status, 404);
  assert.equal((await callMultipart("POST", `/api/internal/portal/tickets/${ref}/replies`, { fields: { body: "hallo" }, headers: PORTAL_ALL })).status, 404);

  const detail = await call("GET", `/api/tickets/${row.id}`);
  assert.equal(detail.data.portalMode, "verborgen");

  const auto = await call("PATCH", `/api/tickets/${row.id}`, { body: { portalMode: "automatisch" } });
  assert.equal(auto.status, 200);
  assert.equal((await call("GET", `/api/internal/portal/tickets/${ref}`, { headers: PORTAL_ALL })).status, 200, "automatisch: nach dem Stichtag wieder sichtbar");
  assert.equal((await call("PATCH", `/api/tickets/${row.id}`, { body: { portalMode: "irgendwas" } })).status, 400);
  const events = db.prepare("SELECT payload FROM ticket_events WHERE ticket_id = ? AND kind = 'portal_mode'").all(row.id).map((e) => JSON.parse(e.payload).to);
  assert.deepEqual(events, ["verborgen", "automatisch"]);
});

test("Absender: 'Sie' nur für den lesenden Kontakt, Kollegen mit Namen, fremde Mailadresse als 'Weitere Person'", async () => {
  const created = await callMultipart("POST", "/api/internal/portal/tickets", {
    fields: { title: "Absendertest", description: "x", category: "Störung", priority: "normal" },
    headers: withContext({ name: "Petra Ostermann", email: "petra@ostermann.example" }),
  });
  const ref = created.data.ref;
  const id = db.prepare("SELECT id FROM tickets WHERE portal_ref = ?").get(ref).id;
  const kolja = withContext({ contactCentralId: "contact-kolja", name: "Kolja Ostermann", email: "kolja@ostermann.example" });
  assert.equal((await callMultipart("POST", `/api/internal/portal/tickets/${ref}/replies`, { fields: { body: "Kolja schreibt" }, headers: kolja })).status, 201);
  const now = Date.now();
  db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, 'petra@ostermann.example', 'Mail von Petra', 0, ?)").run(id, now + 1);
  db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, 'lieferant@extern.example', 'Mail vom Lieferanten', 0, ?)").run(id, now + 2);

  const asPetra = await call("GET", `/api/internal/portal/tickets/${ref}`, { headers: withContext({ name: "Petra Ostermann", email: "petra@ostermann.example" }) });
  const byBody = (d) => Object.fromEntries(d.messages.map((m) => [m.body, m.von]));
  const p = byBody(asPetra.data);
  assert.equal(p["Kolja schreibt"], "Kolja Ostermann");
  assert.equal(p["Mail von Petra"], "Sie");
  assert.equal(p["Mail vom Lieferanten"], "Weitere Person");

  const asKolja = byBody((await call("GET", `/api/internal/portal/tickets/${ref}`, { headers: kolja })).data);
  assert.equal(asKolja["Kolja schreibt"], "Sie");
  assert.equal(asKolja["Mail von Petra"], "Petra Ostermann");
  for (const von of Object.values(asKolja)) assert.ok(!String(von).includes("@"), "nie eine Mailadresse");
});

test("Paginierung: 50 je Seite, hasMore und Seite 2 liefern den Rest", async () => {
  const pagCustomer = (await call("POST", "/api/customers", { body: { name: "Viele Tickets GmbH" } })).data.id;
  db.prepare("UPDATE customers SET central_id = ? WHERE id = ?").run("cust-central-pag", pagCustomer);
  for (let i = 0; i < 53; i++) await call("POST", "/api/tickets", { body: { customerId: pagCustomer, title: `Ticket ${i}` } });
  const ctx = withContext({ customerCentralId: "cust-central-pag", contactCentralId: "contact-pag" });
  const p1 = await call("GET", "/api/internal/portal/tickets", { headers: ctx });
  assert.equal(p1.data.tickets.length, 50);
  assert.equal(p1.data.hasMore, true);
  assert.equal(p1.data.page, 1);
  const p2 = await call("GET", "/api/internal/portal/tickets?page=2", { headers: ctx });
  assert.equal(p2.data.tickets.length, 3);
  assert.equal(p2.data.hasMore, false);
  const refs = new Set([...p1.data.tickets, ...p2.data.tickets].map((t) => t.ref));
  assert.equal(refs.size, 53, "keine Dopplung, nichts fehlt");
});

// Integrationstest "Kunde A sieht nichts von Kunde B" -- jede Portal-Route in tickets mit einem
// echten, gültig signierten Kontext des jeweils anderen Kunden.
test("Mandantengrenze: Kunde B erreicht über keine Portal-Route etwas von Kunde A (und umgekehrt)", async () => {
  const A = withContext({ customerCentralId: "cust-central-1", contactCentralId: "contact-petra", scope: "all", name: "Petra Ostermann", email: "petra@ostermann.example" });
  const B = withContext({ customerCentralId: "cust-central-2", contactCentralId: "contact-fremd", scope: "all", name: "Fritz Fremd", email: "fritz@fremd.example" });
  const aTicket = await callMultipart("POST", "/api/internal/portal/tickets", {
    fields: { title: "Nur für A", description: "A-intern", category: "Störung", priority: "normal" },
    files: [{ name: "a.txt", mime: "text/plain", content: "A" }], headers: A,
  });
  const bTicket = await callMultipart("POST", "/api/internal/portal/tickets", {
    fields: { title: "Nur für B", description: "B-intern", category: "Störung", priority: "normal" },
    files: [{ name: "b.txt", mime: "text/plain", content: "B" }], headers: B,
  });
  assert.equal(aTicket.status, 201);
  assert.equal(bTicket.status, 201);
  const aId = db.prepare("SELECT id, customer_id FROM tickets WHERE portal_ref = ?").get(aTicket.data.ref);
  const bId = db.prepare("SELECT id, customer_id FROM tickets WHERE portal_ref = ?").get(bTicket.data.ref);
  assert.notEqual(aId.customer_id, bId.customer_id, "jeder Kontext legt beim eigenen Kunden an");
  const aAtt = db.prepare("SELECT portal_ref FROM attachments WHERE ticket_id = ?").get(aId.id).portal_ref;
  const bAtt = db.prepare("SELECT portal_ref FROM attachments WHERE ticket_id = ?").get(bId.id).portal_ref;

  for (const [who, mine, foreign, foreignAtt, foreignId] of [[B, bTicket.data.ref, aTicket.data.ref, aAtt, aId.id], [A, aTicket.data.ref, bTicket.data.ref, bAtt, bId.id]]) {
    for (const state of ["offen", "erledigt"]) {
      const list = await call("GET", `/api/internal/portal/tickets?state=${state}`, { headers: who });
      assert.equal(list.status, 200);
      assert.ok(!list.data.tickets.some((t) => t.ref === foreign), `Liste (${state}) zeigt kein fremdes Ticket`);
    }
    assert.ok((await call("GET", "/api/internal/portal/tickets", { headers: who })).data.tickets.some((t) => t.ref === mine), "das eigene ist da");
    assert.equal((await call("GET", `/api/internal/portal/tickets/${foreign}`, { headers: who })).status, 404, "Detail");
    assert.equal((await call("GET", `/api/internal/portal/attachments/${foreignAtt}`, { headers: who, raw: true })).status, 404, "Anhang");
    const before = db.prepare("SELECT COUNT(*) AS n FROM ticket_comments WHERE ticket_id = ?").get(foreignId).n;
    assert.equal((await callMultipart("POST", `/api/internal/portal/tickets/${foreign}/replies`, { fields: { body: "Einschleusen" }, headers: who })).status, 404, "Antwort");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_comments WHERE ticket_id = ?").get(foreignId).n, before, "nichts angehängt");
    // Ein Kunde im Rumpf wird nie übernommen: das neue Ticket landet beim eigenen Kunden.
    const own = await callMultipart("POST", "/api/internal/portal/tickets", {
      fields: { title: "Versuch", description: "x", category: "Störung", priority: "normal", customerId: String(db.prepare("SELECT customer_id FROM tickets WHERE id = ?").get(foreignId).customer_id) },
      headers: who,
    });
    assert.equal(own.status, 201);
    const ownRow = db.prepare("SELECT customer_id FROM tickets WHERE portal_ref = ?").get(own.data.ref);
    assert.notEqual(ownRow.customer_id, db.prepare("SELECT customer_id FROM tickets WHERE id = ?").get(foreignId).customer_id);
  }
  // Kontext eines unbekannten Kunden: auch /meta ist dicht.
  const ghost = withContext({ customerCentralId: "cust-gibt-es-nicht" });
  assert.equal((await call("GET", "/api/internal/portal/meta", { headers: ghost })).status, 404);
  assert.equal((await call("GET", "/api/internal/portal/tickets", { headers: ghost })).status, 404);
});
