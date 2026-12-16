// Sicherheitsorientierte Ende-zu-Ende-Tests für das Kundenportal: Anmeldung, Sitzungen, Lesen von
// Tickets, IDOR, CSRF, Header. Läuft gegen echte lokale HTTP-Doubles für customers/tickets/settings
// (test/helpers/fake-services.js) -- derselbe Client-Code wie live, kein separater Mock-Pfad.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("portal", { off: ["doku", "go", "labels", "lookup", "pass", "profile", "sites", "speak"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

process.env.PORTAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "portal-test-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("portal", "customers", "tickets", "settings", "know", "runbooks", "emergency", "share", "status");
// Review 2026-09-24, Befund 6: die Verwaltungs-Endpunkte (/api/internal/contacts/*, nur customers
// ruft sie auf) laufen nur per Dienst-Token von customers.
require("@emha/stack-core/service-auth-testkit").install("portal");
// Review 2026-09-24, Befund 3: das Portal darf den allgemeinen Mailversand in settings nicht öffnen -- der
// Mailversand läuft per Dienst-Token von portal an den engen Pfad in settings.
process.env.BRAND_NAME = "Beispiel IT";
process.env.PUBLIC_BASE_URL = "https://portal.example.test";

const fakeServices = require("./helpers/fake-services");
const { getDb, resetForTests } = require("../lib/db");
const { emailHash } = require("../lib/tokens");
const RL = require("../lib/ratelimit");

const state = {
  contacts: new Map(),
  candidatesByEmail: new Map(),
  tickets: new Map(),
  attachments: new Map(),
  sentMail: [],
  notified: [],
};

let customersSvc, ticketsSvc, settingsSvc;
let createApp;
let app;
let base;
let server;
let db;

function setupContact({ contactId = "contact-1", customerId = "cust-1", email = "petra@ostermann.example", name = "Petra Ostermann", customerName = "Ostermann Bau GmbH", access = "all", portalEnabledAt = 1 } = {}) {
  const eHash = emailHash(email);
  const scope = access === "all" ? "all" : "own";
  const context = fakeServices.encodeContext({ customerId, contactId, scope, portalEnabledAt });
  const contact = {
    contactId,
    customerId,
    name,
    emailHash: eHash,
    access,
    context,
    customer: { id: customerId, name: customerName, number: "K-1001", portalEnabled: true, portalEnabledAt, status: "aktiv", deleted: false, mergedInto: null },
  };
  state.contacts.set(contactId, contact);
  const list = state.candidatesByEmail.get(email.toLowerCase()) || [];
  list.push({ contactId, customerId, customerName });
  state.candidatesByEmail.set(email.toLowerCase(), list);
  return contact;
}

// Browserbindung des Anmeldelinks (Re-Audit R2, R-P1): der Test-„Browser" merkt sich die Nonce aus
// POST /api/login und schickt sie mit, wie ein echter Browser. `nonce: null` spielt einen fremden
// Browser, `nonce: "…"` einen bestimmten.
let browserNonce = null;
async function call(method, url, { body, headers = {}, cookie, raw = false, nonce } = {}) {
  // Caddy setzt X-Internal-Auth auf JEDEN Aufruf, der wirklich über den Perimeter kam (Bauregel
  // 13) -- die Tests simulieren genau das, damit sie dasselbe Gate durchlaufen wie ein echter
  // Browser über Caddy. Ein eigener Test unten prüft das Gate selbst (falsches/fehlendes Secret).
  const h = { Accept: "application/json", "X-Internal-Auth": "test", ...headers };
  if (body !== undefined) h["Content-Type"] = "application/json";
  const ln = nonce === undefined ? browserNonce : nonce;
  const cookies = [cookie ? `__Host-portal_sid=${cookie}` : null, ln ? `__Host-portal_ln=${ln}` : null].filter(Boolean);
  if (cookies.length) h.Cookie = cookies.join("; ");
  const res = await fetch(base + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: "manual" });
  const setLn = (res.headers.get("set-cookie") || "").match(/__Host-portal_ln=([^;]*)/);
  if (setLn && nonce === undefined) browserNonce = setLn[1] || null;
  if (raw) return res;
  const text = await res.text();
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    data = { text };
  }
  return { status: res.status, data, headers: res.headers };
}

function cookieFromResponse(res) {
  const set = res.headers.get("set-cookie") || "";
  const m = set.match(/__Host-portal_sid=([^;]+)/);
  return m ? m[1] : null;
}

// requestLogin() läuft NACH der 202-Antwort (setImmediate + echte fetch()-Aufrufe an die
// Fake-Dienste). Härtung 2026-09-26: statt zu pollen (2-s-Frist) bzw. fest zu schlafen (100/150 ms)
// wird auf das tatsächliche Ende der Hintergrundverarbeitung gewartet (app.whenLoginsSettled()) und
// DANN geprüft -- unter CI-Last lief die Arbeit sonst gelegentlich über die Frist hinaus bzw. in
// den nächsten Test hinein. Positive wie negative Prüfungen sind damit deterministisch.
function settled() {
  return app.whenLoginsSettled();
}
async function waitFor(predicate) {
  await settled();
  const value = predicate();
  if (!value) throw new Error("waitFor: Hintergrundverarbeitung beendet, Bedingung nicht erfüllt");
  return value;
}

async function loginFlow(email) {
  const before = state.sentMail.length;
  await call("POST", "/api/login", { body: { email } });
  await waitFor(() => state.sentMail.length > before);
  const row = db.prepare("SELECT * FROM login_tokens WHERE email_hash = ? AND used_at IS NULL ORDER BY id DESC LIMIT 1").get(emailHash(email));
  return row;
}

before(async () => {
  customersSvc = await fakeServices.startCustomers(state);
  ticketsSvc = await fakeServices.startTickets(state);
  settingsSvc = await fakeServices.startSettings(state);
  process.env.CUSTOMERS_URL = `http://127.0.0.1:${customersSvc.port}`;
  process.env.TICKETS_URL = `http://127.0.0.1:${ticketsSvc.port}`;
  process.env.SETTINGS_URL = `http://127.0.0.1:${settingsSvc.port}`;

  setupContact();

  ({ createApp } = require("../server"));
  db = getDb();
  app = createApp({ db });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((r) => server.close(r));
  await customersSvc.close();
  await ticketsSvc.close();
  await settingsSvc.close();
});

beforeEach(async () => {
  // Nichts aus dem vorigen Test darf noch im Hintergrund laufen, während hier aufgeräumt wird.
  await settled();
  db.exec("DELETE FROM rate_events; DELETE FROM login_tokens; DELETE FROM sessions; DELETE FROM audit;");
  state.sentMail.length = 0;
  state.notified.length = 0;
});

// --- Anmeldung: gleiche Antwort, Token, Hash --------------------------------------------------

test("POST /api/login: identische Antwort für bekannte und unbekannte Adresse, auch grob in der Laufzeit", async () => {
  // Härtung 2026-09-26: die alte Fassung maß die ALLERERSTE Anfrage der Datei -- Kaltstart (JIT,
  // Express-Initialisierung, erste SQLite-Statements) kostete unter CI-Last regelmäßig > 200 ms.
  // Jetzt: eine Aufwärm-Anfrage, dann der eigentliche Beleg deterministisch über die angehaltene
  // Kandidatensuche (Antwort kommt, obwohl customers noch gar nicht geantwortet hat) plus die
  // Stoppuhr als Bestwert aus drei Läufen je Adresse (ein einzelner GC-/Scheduler-Aussetzer
  // verfälscht den Bestwert nicht, eine systematische Abhängigkeit würde alle drei treffen).
  await call("POST", "/api/login", { body: { email: "aufwaermen@example.com" } });
  await settled();
  state.candidateAnswers = 0;
  state.holdCandidates = true;
  const timeKnown = [];
  const timeUnknown = [];
  try {
    for (let i = 0; i < 3; i++) {
      for (const [email, times] of [["petra@ostermann.example", timeKnown], ["niemand@example.com", timeUnknown]]) {
        const t0 = process.hrtime.bigint();
        const r = await call("POST", "/api/login", { body: { email } });
        times.push(Number(process.hrtime.bigint() - t0) / 1e6);
        assert.equal(r.status, 202);
        assert.deepEqual(r.data, { ok: true, message: "Wenn die Adresse bei uns hinterlegt ist, kommt in wenigen Minuten eine E-Mail mit einem Anmeldelink." });
      }
    }
    // Alle sechs Antworten sind da, keine einzige Kandidatensuche wurde beantwortet: die Antwort
    // hängt nachweislich nicht davon ab, ob die Adresse bekannt ist.
    assert.equal(state.candidateAnswers, 0, "POST /api/login darf nicht auf die Kandidatensuche warten");
  } finally {
    fakeServices.releaseCandidates(state);
  }
  // Die eigentliche Arbeit läuft nach der Antwort -- beide sollen daher sehr schnell und ungefähr
  // gleich schnell beantwortet werden (nicht in unterschiedlichen Größenordnungen).
  const bestKnown = Math.min(...timeKnown);
  const bestUnknown = Math.min(...timeUnknown);
  assert.ok(bestKnown < 200, `bekannt: ${timeKnown.join(" / ")} ms`);
  assert.ok(bestUnknown < 200, `unbekannt: ${timeUnknown.join(" / ")} ms`);
  // Nach der Freigabe läuft die Verarbeitung für die bekannte Adresse wirklich durch.
  await waitFor(() => state.sentMail.length > 0);
  assert.ok(state.sentMail.every((m) => m.to[0] === "petra@ostermann.example"), "an die unbekannte Adresse geht nie eine Mail");
});

test("POST /api/login: legt für eine bekannte Adresse genau einen gültigen Token an (Hash gespeichert, Klartext nur in der Mail)", async () => {
  const row = await loginFlow("petra@ostermann.example");
  assert.ok(row, "kein Token angelegt");
  assert.equal(row.hash.length, 64, "SHA-256 als Hex");
  assert.notEqual(row.hash, row.id);
  assert.equal(state.sentMail.length, 1);
  const mailText = state.sentMail[0].text;
  const tokenInMail = mailText.match(/#t=([A-Za-z0-9_-]+)/);
  assert.ok(tokenInMail, "Mail enthält keinen Link");
  const hashed = crypto.createHash("sha256").update(tokenInMail[1], "utf8").digest("hex");
  assert.equal(hashed, row.hash, "gespeicherter Hash passt nicht zum verschickten Token");
  // Token-Länge: 32 Byte base64url sind 43 Zeichen (kein Padding).
  assert.equal(tokenInMail[1].length, 43);
});

test("Token: einmalig -- Einlösen verbraucht ihn, ein zweiter Versuch schlägt fehl", async () => {
  const row = await loginFlow("petra@ostermann.example");
  const token = state.sentMail[0].text.match(/#t=([A-Za-z0-9_-]+)/)[1];
  const first = await call("POST", "/api/session", { body: { token } });
  assert.equal(first.status, 200);
  const second = await call("POST", "/api/session", { body: { token } });
  assert.equal(second.status, 401);
  assert.equal(second.data.error, "Der Link ist abgelaufen oder wurde schon benutzt.");
});

test("Token: abgelaufen wird abgelehnt", async () => {
  await loginFlow("petra@ostermann.example");
  db.prepare("UPDATE login_tokens SET expires_at = ? WHERE email_hash = ?").run(Date.now() - 1000, emailHash("petra@ostermann.example"));
  const token = state.sentMail[0].text.match(/#t=([A-Za-z0-9_-]+)/)[1];
  const r = await call("POST", "/api/session", { body: { token } });
  assert.equal(r.status, 401);
});

test("Token: nur der jüngste gilt -- ein zweiter Login entwertet den ersten", async () => {
  await loginFlow("petra@ostermann.example");
  const firstToken = state.sentMail[0].text.match(/#t=([A-Za-z0-9_-]+)/)[1];
  await loginFlow("petra@ostermann.example");
  const secondToken = state.sentMail[1].text.match(/#t=([A-Za-z0-9_-]+)/)[1];
  assert.notEqual(firstToken, secondToken);
  const oldAttempt = await call("POST", "/api/session", { body: { token: firstToken } });
  assert.equal(oldAttempt.status, 401);
  const newAttempt = await call("POST", "/api/session", { body: { token: secondToken } });
  assert.equal(newAttempt.status, 200);
});

test("GET auf /anmelden verbraucht nichts -- der Token steht nie in einer URL/einem Query-Parameter", async () => {
  const row = await loginFlow("petra@ostermann.example");
  const before = db.prepare("SELECT used_at FROM login_tokens WHERE id = ?").get(row.id);
  await call("GET", "/anmelden?t=irgendwas");
  const after = db.prepare("SELECT used_at FROM login_tokens WHERE id = ?").get(row.id);
  assert.equal(before.used_at, after.used_at);
});

// Review 2026-09-24, Befund B0: die Anmeldemail verlinkt "/anmelden" ohne ".html" -- ohne
// `extensions:["html"]` bei express.static lieferte das ein 404, der Link aus JEDER Anmeldemail
// führte ins Leere. Vorher rot: dieser Test schlug mit status 404 fehl.
test("GET /anmelden liefert 200 (die Anmeldemail verlinkt ohne .html)", async () => {
  const r = await call("GET", "/anmelden", { raw: true });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") || "", /text\/html/);
});

// --- Sitzung -------------------------------------------------------------------------------------

test("Sitzungs-Cookie: __Host-Präfix korrekt, Secure/HttpOnly/SameSite=Lax/Path=/, kein Domain-Attribut", async () => {
  const row = await loginFlow("petra@ostermann.example");
  const token = state.sentMail[0].text.match(/#t=([A-Za-z0-9_-]+)/)[1];
  const res = await call("POST", "/api/session", { body: { token }, raw: true });
  const setCookie = res.headers.get("set-cookie") || "";
  assert.match(setCookie, /^__Host-portal_sid=/);
  assert.match(setCookie, /Secure/i);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  assert.match(setCookie, /Path=\//);
  assert.doesNotMatch(setCookie, /Domain=/i);
});

test("Rotation: eine erneute Anmeldung mit vorhandenem Sitzungs-Cookie löscht die alte Sitzung", async () => {
  const email = "rotation@ostermann.example";
  setupContact({ contactId: "c-rotation", email, name: "Rotation" });

  await loginFlow(email);
  const token1 = state.sentMail[0].text.match(/#t=([A-Za-z0-9_-]+)/)[1];
  const res1 = await call("POST", "/api/session", { body: { token: token1 }, raw: true });
  const oldCookie = cookieFromResponse(res1);

  // Zweite Anmeldung DESSELBEN Browsers -- der Browser schickt seinen bisherigen Cookie mit.
  db.prepare("UPDATE login_tokens SET used_at = NULL, expires_at = ? WHERE contact_id = ?").run(Date.now() + 900000, "c-rotation");
  await loginFlow(email);
  const token2 = state.sentMail[1].text.match(/#t=([A-Za-z0-9_-]+)/)[1];
  const res2 = await call("POST", "/api/session", { body: { token: token2 }, cookie: oldCookie, raw: true });
  const newCookie = cookieFromResponse(res2);

  assert.notEqual(oldCookie, newCookie);
  assert.equal((await call("GET", "/api/me", { cookie: oldCookie })).status, 401, "die alte Sitzung muss beim erneuten Login gelöscht worden sein");
  assert.equal((await call("GET", "/api/me", { cookie: newCookie })).status, 200);
});

test("Abmelden (diese Sitzung)", async () => {
  const email = "abmelde1@ostermann.example";
  setupContact({ contactId: "c-logout-1", email, name: "Log Out" });
  const row = await loginFlow(email);
  const token = state.sentMail[0].text.match(/#t=([A-Za-z0-9_-]+)/)[1];
  const res = await call("POST", "/api/session", { body: { token }, raw: true });
  const cookie = cookieFromResponse(res);
  const me = await call("GET", "/api/me", { cookie });
  const out = await call("POST", "/api/logout", { cookie, headers: { "X-Portal-CSRF": me.data.csrfToken } });
  assert.equal(out.status, 200);
  const after = await call("GET", "/api/me", { cookie });
  assert.equal(after.status, 401);
});

test("Auf allen Geräten abmelden: löscht auch die Sitzung eines anderen Geräts sofort", async () => {
  const email = "zwei-geraete@ostermann.example";
  setupContact({ contactId: "c-two-devices", email, name: "Zwei Geräte" });
  await loginFlow(email);
  const tokenA = state.sentMail[0].text.match(/#t=([A-Za-z0-9_-]+)/)[1];
  const resA = await call("POST", "/api/session", { body: { token: tokenA }, raw: true });
  const cookieA = cookieFromResponse(resA);

  db.prepare("UPDATE login_tokens SET used_at = NULL, expires_at = ? WHERE contact_id = ?").run(Date.now() + 900000, "c-two-devices");
  await loginFlow(email);
  const tokenB = state.sentMail[1].text.match(/#t=([A-Za-z0-9_-]+)/)[1];
  const resB = await call("POST", "/api/session", { body: { token: tokenB }, raw: true });
  const cookieB = cookieFromResponse(resB);

  const meB = await call("GET", "/api/me", { cookie: cookieB });
  await call("POST", "/api/logout-all", { cookie: cookieB, headers: { "X-Portal-CSRF": meB.data.csrfToken } });

  const checkA = await call("GET", "/api/me", { cookie: cookieA });
  assert.equal(checkA.status, 401, "Gerät A muss durch 'überall abmelden' von Gerät B sofort ausgeloggt sein");
});

test("sofortige Sperre: Kontakt verliert Zugang -> nächste Anfrage 401, Sitzung gelöscht", async () => {
  const email = "sperre@ostermann.example";
  const contact = setupContact({ contactId: "c-sperre", email, name: "Wird gesperrt" });
  await loginFlow(email);
  const token = state.sentMail[0].text.match(/#t=([A-Za-z0-9_-]+)/)[1];
  const res = await call("POST", "/api/session", { body: { token }, raw: true });
  const cookie = cookieFromResponse(res);
  assert.equal((await call("GET", "/api/me", { cookie })).status, 200);

  contact.access = "none";
  // "none" ist beim Kundenstamm intern gleichbedeutend mit "Kontakt nicht mehr berechtigt" -> 404.
  state.contacts.delete("c-sperre");
  const after = await call("GET", "/api/me", { cookie });
  assert.equal(after.status, 401);
  const again = await call("GET", "/api/me", { cookie });
  assert.equal(again.status, 401, "die Sitzung muss beim ersten Fehlschlag gelöscht worden sein");
});

test("customers nicht erreichbar -> 503, niemals durchgewunken", async () => {
  const email = "downtime@ostermann.example";
  setupContact({ contactId: "c-downtime", email, name: "Downtime" });
  await loginFlow(email);
  const token = state.sentMail[0].text.match(/#t=([A-Za-z0-9_-]+)/)[1];
  const res = await call("POST", "/api/session", { body: { token }, raw: true });
  const cookie = cookieFromResponse(res);

  const savedUrl = process.env.CUSTOMERS_URL;
  process.env.CUSTOMERS_URL = "http://127.0.0.1:1"; // nichts hört hier
  try {
    const r = await call("GET", "/api/me", { cookie });
    assert.equal(r.status, 503);
  } finally {
    process.env.CUSTOMERS_URL = savedUrl;
  }
  // Nach der Wiederherstellung muss die Sitzung noch gültig sein (503 darf nicht heimlich gelöscht haben).
  assert.equal((await call("GET", "/api/me", { cookie })).status, 200);
});

// Review 2026-09-24, Befund 6: der Live-Check schlägt beim EINLÖSEN (nicht erst bei "/api/me")
// fehl, weil customers gerade nicht erreichbar ist -- der Token darf dadurch NICHT verbrannt
// werden, sonst verliert ein Kunde einen an sich gültigen Link nur wegen eines kurzen Ausfalls.
test("Einlösen: ist customers beim Live-Check gerade nicht erreichbar, bleibt der Token gültig (kein Verbrauch)", async () => {
  const email = "einloesung-ausfall@ostermann.example";
  setupContact({ contactId: "c-einloesung-ausfall", email, name: "Einlösung Ausfall" });
  const row = await loginFlow(email);
  const token = state.sentMail[0].text.match(/#t=([A-Za-z0-9_-]+)/)[1];

  const savedUrl = process.env.CUSTOMERS_URL;
  process.env.CUSTOMERS_URL = "http://127.0.0.1:1"; // nichts hört hier
  try {
    const r = await call("POST", "/api/session", { body: { token } });
    assert.equal(r.status, 503);
  } finally {
    process.env.CUSTOMERS_URL = savedUrl;
  }
  // Der Token darf in der DB NICHT als verbraucht markiert sein.
  const afterFail = db.prepare("SELECT used_at FROM login_tokens WHERE id = ?").get(row.id);
  assert.equal(afterFail.used_at, null, "ein 503 beim Live-Check darf den Token nicht verbrauchen");

  // Und lässt sich danach ganz normal einlösen.
  const ok = await call("POST", "/api/session", { body: { token } });
  assert.equal(ok.status, 200);
  const afterOk = db.prepare("SELECT used_at FROM login_tokens WHERE id = ?").get(row.id);
  assert.ok(afterOk.used_at, "nach erfolgreichem Live-Check ist der Token verbraucht");

  // Und ist danach wirklich nur einmal einlösbar (bleibt atomar).
  const again = await call("POST", "/api/session", { body: { token } });
  assert.equal(again.status, 401);
});

// --- Tickets: IDOR, Whitelist -------------------------------------------------------------------

function authedCookie() {
  return loginFlow("petra@ostermann.example").then(async () => {
    const token = state.sentMail[state.sentMail.length - 1].text.match(/#t=([A-Za-z0-9_-]+)/)[1];
    const res = await call("POST", "/api/session", { body: { token }, raw: true });
    return cookieFromResponse(res);
  });
}

// Review 2026-09-24, Befund 2: tickets bekommt keinen Klartext-Header mehr, sondern GENAU den
// signierten Kontext, den customers beim Live-Check ausgestellt hat -- unverändert durchgereicht,
// keine X-Portal-Customer/-Contact/-Scope-Header mehr im Spiel.
test("Tickets-Aufruf: das Portal reicht X-Portal-Context unverändert durch, keine Klartext-Header mehr", async () => {
  const cookie = await authedCookie();
  await call("GET", "/api/tickets", { cookie });
  const headers = state.lastTicketsHeaders;
  assert.ok(headers["x-portal-context"], "X-Portal-Context muss gesetzt sein");
  assert.equal(headers["x-portal-customer"], undefined, "kein Klartext-Header X-Portal-Customer mehr");
  assert.equal(headers["x-portal-contact"], undefined, "kein Klartext-Header X-Portal-Contact mehr");
  assert.equal(headers["x-portal-scope"], undefined, "kein Klartext-Header X-Portal-Scope mehr");
  const expected = state.contacts.get("contact-1").context;
  assert.equal(headers["x-portal-context"], expected, "der Kontext muss genau der von customers ausgestellte sein");
});

test("GET /api/tickets/:ref: fremde Kennung (anderer Kunde) -> 404 (IDOR)", async () => {
  const cookie = await authedCookie();
  state.tickets.set("foreign-ref", {
    customerId: "cust-fremd",
    contactCentralId: "wer-auch-immer",
    summary: { ref: "foreign-ref", label: "T-9999", title: "Fremdes Ticket", status: "offen", statusWord: "Offen", priorityWord: "Normal", category: null, createdAt: 1, updatedAt: 1, reporterName: "X", mine: false },
    description: "geheim",
    messages: [],
  });
  const r = await call("GET", "/api/tickets/foreign-ref", { cookie });
  assert.equal(r.status, 404);
});

test("GET /api/tickets/:ref: eigene Kennung liefert Whitelist-Felder, keine internen Schlüssel im JSON", async () => {
  const cookie = await authedCookie();
  state.tickets.set("own-ref", {
    customerId: "cust-1",
    contactCentralId: "contact-1",
    summary: { ref: "own-ref", label: "T-1001", title: "Drucker", status: "offen", statusWord: "Offen", priorityWord: "Normal", category: "Störung", createdAt: 1, updatedAt: 2, reporterName: "Petra Ostermann", mine: true },
    description: "Druckt nicht mehr",
    messages: [{ von: "Beispiel IT", body: "Wir schauen uns das an.", createdAt: 3, attachments: [] }],
  });
  const r = await call("GET", "/api/tickets/own-ref", { cookie });
  assert.equal(r.status, 200);
  const forbidden = ["customer_id", "assignee", "team_id", "created_by", "reporter_email", "public_token", "know_entry", "contract_id", "source", "device_ref_json", "internal"];
  const body = JSON.stringify(r.data);
  for (const f of forbidden) assert.ok(!body.includes(f), `Feld "${f}" darf nie in der Antwort stehen: ${body}`);
});

test("Anhänge: Download hat Content-Disposition attachment und X-Content-Type-Options nosniff", async () => {
  const cookie = await authedCookie();
  state.attachments.set("att-1", { customerId: "cust-1", filename: "bericht.txt", content: Buffer.from("Inhalt") });
  const r = await call("GET", "/api/attachments/att-1", { cookie, raw: true });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-disposition") || "", /attachment/);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
});

// --- Schreiben (Schritt 3): neues Ticket, Antworten, Mengenbremsen, Uploads -----------------------

async function multipartCall(url, { fields, files, cookie, csrfToken, raw = false } = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields || {})) if (v != null) form.append(k, String(v));
  for (const f of files || []) form.append("files", new Blob([f.content], { type: f.mime }), f.name);
  const headers = { "X-Internal-Auth": "test" };
  if (cookie) headers.Cookie = `__Host-portal_sid=${cookie}`;
  if (csrfToken) headers["X-Portal-CSRF"] = csrfToken;
  const res = await fetch(base + url, { method: "POST", headers, body: form, redirect: "manual" });
  if (raw) return res;
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, headers: res.headers };
}
async function authedSession() {
  const cookie = await authedCookie();
  const me = await call("GET", "/api/me", { cookie });
  return { cookie, csrfToken: me.data.csrfToken };
}

test("POST /api/tickets: ohne X-Portal-CSRF -> 403, kein Aufruf bei tickets", async () => {
  const { cookie } = await authedSession();
  const before = (state.createdTickets || []).length;
  const r = await multipartCall("/api/tickets", { fields: { title: "x", description: "y", category: "Störung", priority: "normal" }, cookie });
  assert.equal(r.status, 403);
  assert.equal((state.createdTickets || []).length, before, "ohne gültiges CSRF darf tickets nie erreicht werden");
});

test("POST /api/tickets: fremder Origin -> 403", async () => {
  const { cookie, csrfToken } = await authedSession();
  const res = await fetch(base + "/api/tickets", {
    method: "POST",
    headers: { "X-Internal-Auth": "test", Cookie: `__Host-portal_sid=${cookie}`, "X-Portal-CSRF": csrfToken, Origin: "https://boese-seite.example", "Sec-Fetch-Site": "cross-site" },
    body: new FormData(),
  });
  assert.equal(res.status, 403);
});

test("POST /api/tickets: legt ein Ticket an (leitet an tickets weiter) und protokolliert die Anlage", async () => {
  const { cookie, csrfToken } = await authedSession();
  const r = await multipartCall("/api/tickets", { fields: { title: "Neues Anliegen", description: "Beschreibung", category: "Störung", priority: "hoch" }, cookie, csrfToken });
  assert.equal(r.status, 201);
  assert.equal(r.data.ref, "fake-new-ticket-ref");
  const audit = db.prepare("SELECT * FROM audit WHERE kind = 'ticket_created' ORDER BY id DESC LIMIT 1").get();
  assert.ok(audit, "die Anlage steht im Prüfprotokoll");
});

test("POST /api/tickets: Mengenbremse 10 neue Vorgänge je Stunde und Kontakt", async () => {
  const { cookie, csrfToken } = await authedSession();
  let last;
  for (let i = 0; i < 11; i++) {
    last = await multipartCall("/api/tickets", { fields: { title: `Ticket ${i}`, description: "y", category: "Störung", priority: "normal" }, cookie, csrfToken });
  }
  assert.equal(last.status, 429);
});

test("Uploads: Tagesgrenze 50 MB je Kunde -> 413, wenn schon fast ausgeschöpft", async () => {
  const { cookie, csrfToken } = await authedSession();
  db.prepare("INSERT INTO rate_events (bucket, ts, value) VALUES (?, ?, ?)").run("portal-upload:cust-1", Date.now(), 50 * 1024 * 1024 - 10);
  const r = await multipartCall("/api/tickets", {
    fields: { title: "Mit großem Anhang", description: "y", category: "Störung", priority: "normal" },
    files: [{ name: "datei.png", mime: "image/png", content: "x".repeat(1000) }],
    cookie, csrfToken,
  });
  assert.equal(r.status, 413);
});

// Review 2026-09-24, Befund 1 (Speicher-DoS über Uploads): multer puffert im Arbeitsspeicher
// (memoryStorage) -- ohne eigene Grenzen an Feldern/Feldgröße/Anfragegröße könnte eine böswillige
// Anfrage den Prozess unabhängig von der eigentlichen Dateigröße aufblähen. Vor diesem Befund gab
// es weder das Content-Length-Vorab-Budget noch fields/fieldSize/parts-Grenzen -- die drei Tests
// unten wären alle rot gewesen (die Anfragen wären bis zu multer/tickets durchgereicht worden).
// Review 2026-09-24, Befund 11: eine von tickets abgelehnte Eingabe (400) darf das Kontingent
// "neue Vorgänge" NICHT verbrauchen -- vorher zählte JEDER Versuch, auch ein ungültiger. Wer sich
// zehnmal vertippt hätte, hätte danach eine Stunde lang gar kein Ticket mehr anlegen können, obwohl
// noch keines entstanden ist.
test("Kontingent 'neue Vorgänge': eine von tickets abgelehnte Eingabe (400) verbraucht KEINEN Versuch", async () => {
  setupContact({ contactId: "contact-quota", customerId: "cust-1", email: "quota@ostermann.example", name: "Quota Test", access: "all", portalEnabledAt: 1 });
  const cookie = await loginFlow("quota@ostermann.example").then(async () => {
    const token = state.sentMail[state.sentMail.length - 1].text.match(/#t=([A-Za-z0-9_-]+)/)[1];
    const res = await call("POST", "/api/session", { body: { token }, raw: true });
    return cookieFromResponse(res);
  });
  const csrfToken = (await call("GET", "/api/me", { cookie })).data.csrfToken;
  const fields = { title: "x", description: "y", category: "Störung", priority: "normal" };

  state.ticketCreateShouldFail = true;
  try {
    for (let i = 0; i < 15; i++) {
      const r = await multipartCall("/api/tickets", { fields, cookie, csrfToken });
      assert.equal(r.status, 400, `Versuch ${i} sollte an tickets abgelehnt werden, nicht am Kontingent scheitern`);
    }
  } finally {
    state.ticketCreateShouldFail = false;
  }
  // Nach 15 abgelehnten Versuchen ist das Kontingent (10/Stunde) unangetastet -- ein jetzt
  // GÜLTIGER Versuch muss noch durchgehen.
  const ok = await multipartCall("/api/tickets", { fields, cookie, csrfToken });
  assert.equal(ok.status, 201, "nach lauter abgelehnten Versuchen muss ein gueltiger Versuch noch moeglich sein");
});

test("Kontingent 'Antworten': eine von tickets abgelehnte Eingabe (400) verbraucht KEINEN Versuch", async () => {
  setupContact({ contactId: "contact-quota-reply", customerId: "cust-1", email: "quota-reply@ostermann.example", name: "Quota Reply Test", access: "all", portalEnabledAt: 1 });
  state.tickets.set("quota-reply-ref", {
    customerId: "cust-1", contactCentralId: "contact-quota-reply",
    summary: { ref: "quota-reply-ref", label: "T-3001", title: "x", status: "offen", statusWord: "Offen", priorityWord: "Normal", category: "Störung", createdAt: 1, updatedAt: 1, reporterName: "Quota Reply Test", mine: true },
    description: "y", messages: [],
  });
  const cookie = await loginFlow("quota-reply@ostermann.example").then(async () => {
    const token = state.sentMail[state.sentMail.length - 1].text.match(/#t=([A-Za-z0-9_-]+)/)[1];
    const res = await call("POST", "/api/session", { body: { token }, raw: true });
    return cookieFromResponse(res);
  });
  const csrfToken = (await call("GET", "/api/me", { cookie })).data.csrfToken;

  state.replyCreateShouldFail = true;
  try {
    for (let i = 0; i < 35; i++) {
      const r = await multipartCall("/api/tickets/quota-reply-ref/replies", { fields: { body: `Antwort ${i}` }, cookie, csrfToken });
      assert.equal(r.status, 400);
    }
  } finally {
    state.replyCreateShouldFail = false;
  }
  const ok = await multipartCall("/api/tickets/quota-reply-ref/replies", { fields: { body: "Jetzt gueltig" }, cookie, csrfToken });
  assert.equal(ok.status, 201, "nach lauter abgelehnten Antworten muss eine gueltige Antwort noch moeglich sein");
});

test("Upload-DoS: sehr viele Formularfelder -> 400, BEVOR tickets erreicht wird", async () => {
  const { cookie, csrfToken } = await authedSession();
  const before = (state.createdTickets || []).length;
  const fields = { title: "x", description: "y", category: "Störung", priority: "normal" };
  // Grenze ist 10 Felder je Anfrage -- 20 zusätzliche Felder überschreiten sie klar.
  for (let i = 0; i < 20; i++) fields[`zusatzfeld_${i}`] = "wert";
  const r = await multipartCall("/api/tickets", { fields, cookie, csrfToken });
  assert.equal(r.status, 400);
  assert.equal((state.createdTickets || []).length, before, "bei zu vielen Feldern darf tickets nie erreicht werden");
});

test("Upload-DoS: ein einzelnes, sehr großes Formularfeld (> 64 KB) -> 400", async () => {
  const { cookie, csrfToken } = await authedSession();
  const r = await multipartCall("/api/tickets", {
    fields: { title: "x", description: "y".repeat(70 * 1024), category: "Störung", priority: "normal" },
    cookie, csrfToken,
  });
  assert.equal(r.status, 400);
});

test("Upload-DoS: Content-Length weit über dem Budget -> 413, BEVOR tickets erreicht wird (kein Warten auf multer)", async () => {
  const { cookie, csrfToken } = await authedSession();
  const before = (state.createdTickets || []).length;
  // 52 MB Anhang -- über dem Anfrage-Budget (MAX_FILES_PER_REQUEST * MAX_FILE_BYTES + Overhead,
  // knapp unter Caddys request_body max_size 55 MB). checkUploadBudget() liest dafür NUR den
  // Content-Length-Header, bevor multer auch nur ein Byte des Rumpfs liest.
  const r = await multipartCall("/api/tickets", {
    fields: { title: "Riesenanhang", description: "y", category: "Störung", priority: "normal" },
    files: [{ name: "riesig.bin", mime: "application/octet-stream", content: Buffer.alloc(52 * 1024 * 1024, 1) }],
    cookie, csrfToken,
  });
  assert.equal(r.status, 413);
  assert.equal((state.createdTickets || []).length, before, "bei überschrittenem Budget darf tickets nie erreicht werden");
});

test("Upload-DoS: höchstens 2 gleichzeitige Uploads je Sitzung, weitere -> 429", async () => {
  // Eigener, frischer Kontakt -- die Mengenbremse "10 neue Vorgänge/Stunde" von contact-1 ist durch
  // einen früheren Test schon ausgeschöpft; ohne einen frischen Kontakt könnte JEDE der drei
  // Anfragen aus DIESEM Grund 429 bekommen und der Test würde den Semaphor gar nicht prüfen.
  setupContact({ contactId: "contact-conc", customerId: "cust-1", email: "conc@ostermann.example", name: "Conc Contact", access: "all", portalEnabledAt: 1 });
  const cookie = await loginFlow("conc@ostermann.example").then(async () => {
    const token = state.sentMail[state.sentMail.length - 1].text.match(/#t=([A-Za-z0-9_-]+)/)[1];
    const res = await call("POST", "/api/session", { body: { token }, raw: true });
    return cookieFromResponse(res);
  });
  const csrfToken = (await call("GET", "/api/me", { cookie })).data.csrfToken;
  const fields = { title: "Parallel", description: "y", category: "Störung", priority: "normal" };
  // Künstliche Verzögerung bei tickets hält den Semaphor deterministisch offen, während alle drei
  // Anfragen unterwegs sind -- ohne sie könnten drei sehr schnelle, sequenziell abgearbeitete
  // Anfragen den Semaphor nie gleichzeitig auslasten (flakiger Test).
  state.ticketCreateDelayMs = 150;
  let results;
  try {
    results = await Promise.all([
      multipartCall("/api/tickets", { fields: { ...fields, title: "A" }, cookie, csrfToken }),
      multipartCall("/api/tickets", { fields: { ...fields, title: "B" }, cookie, csrfToken }),
      multipartCall("/api/tickets", { fields: { ...fields, title: "C" }, cookie, csrfToken }),
    ]);
  } finally {
    state.ticketCreateDelayMs = 0;
  }
  assert.ok(results.some((r) => r.status === 429), "bei 3 gleichzeitigen Anfragen derselben Sitzung muss mindestens eine mit 429 abgelehnt werden");
  assert.ok(results.filter((r) => r.status === 201).length <= 2, "höchstens 2 gleichzeitige Uploads je Sitzung dürfen durchgehen");
});

// Review 2026-09-24, Befund 5: busboy dekodiert Datei-/Feldnamen ohne `defParamCharset: "utf8"`
// als Latin-1 -- ein per UTF-8 gesendeter Dateiname wie "Übersicht ä.txt" käme im Portal schon
// falsch an (f.originalname mojibake) und würde beim Weiterreichen an tickets NOCH EINMAL falsch
// kodiert (doppelt kaputt, tickets' eigener Latin1→UTF-8-Rückfall kann das nicht mehr reparieren).
test("Upload: Dateiname mit Umlauten (\"Übersicht ä.txt\") kommt bei tickets unverändert als UTF-8 an", async () => {
  const { cookie, csrfToken } = await authedSession();
  const r = await multipartCall("/api/tickets", {
    fields: { title: "Mit Umlaut-Datei", description: "y", category: "Störung", priority: "normal" },
    files: [{ name: "Übersicht ä.txt", mime: "text/plain", content: "Inhalt" }],
    cookie, csrfToken,
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.ok(state.lastTicketBody, "das Portal muss die Datei an tickets weitergereicht haben");
  const raw = state.lastTicketBody.toString("utf8");
  assert.ok(raw.includes("Übersicht ä.txt"), "der Dateiname muss unverändert (korrektes UTF-8) bei tickets ankommen");
});

test("POST /api/tickets/:ref/replies: ohne CSRF -> 403; fremdes Ticket -> 404; Mengenbremse 30/Stunde", async () => {
  const { cookie, csrfToken } = await authedSession();
  state.tickets.set("reply-ref", {
    customerId: "cust-1", contactCentralId: "contact-1",
    summary: { ref: "reply-ref", label: "T-2001", title: "x", status: "offen", statusWord: "Offen", priorityWord: "Normal", category: "Störung", createdAt: 1, updatedAt: 1, reporterName: "Petra", mine: true },
    description: "y", messages: [],
  });
  const noCsrf = await multipartCall("/api/tickets/reply-ref/replies", { fields: { body: "Antwort" }, cookie });
  assert.equal(noCsrf.status, 403);

  const foreign = await multipartCall("/api/tickets/foreign-ref/replies", { fields: { body: "Antwort" }, cookie, csrfToken });
  assert.equal(foreign.status, 404);

  let last;
  for (let i = 0; i < 31; i++) {
    last = await multipartCall("/api/tickets/reply-ref/replies", { fields: { body: `Antwort ${i}` }, cookie, csrfToken });
  }
  assert.equal(last.status, 429);
});

// --- CSRF, Header, Header-Vortäuschung ------------------------------------------------------------

test("CSRF: fremder Origin -> 403", async () => {
  const cookie = await authedCookie();
  const r = await call("POST", "/api/logout", { cookie, headers: { Origin: "https://boese-seite.example", "Sec-Fetch-Site": "cross-site" } });
  assert.equal(r.status, 403);
});

test("CSRF: fehlender X-Portal-CSRF-Header -> 403", async () => {
  const cookie = await authedCookie();
  const r = await call("POST", "/api/logout", { cookie });
  assert.equal(r.status, 403);
});

test("CSP/Referrer-Policy/X-Frame-Options/COOP/CORP/no-store gesetzt", async () => {
  const r = await call("GET", "/api/me", { raw: true });
  assert.match(r.headers.get("content-security-policy") || "", /default-src 'none'/);
  assert.match(r.headers.get("content-security-policy") || "", /script-src 'self'/);
  assert.ok(!/unsafe-inline/.test(r.headers.get("content-security-policy") || ""));
  assert.equal(r.headers.get("x-frame-options"), "DENY");
  assert.equal(r.headers.get("referrer-policy"), "no-referrer");
  assert.equal(r.headers.get("cross-origin-opener-policy"), "same-origin");
  assert.equal(r.headers.get("cross-origin-resource-policy"), "same-origin");
  assert.equal(r.headers.get("cache-control"), "no-store");
});

test("gefälschte X-Authentik-*-Header sind wirkungslos (Portal kennt kein Authentik)", async () => {
  const cookie = await authedCookie();
  const r = await call("GET", "/api/me", { cookie, headers: { "X-Authentik-Username": "admin", "X-Authentik-Groups": "admins|tool-portal" } });
  assert.equal(r.status, 200);
  assert.ok(!JSON.stringify(r.data).toLowerCase().includes("admin"));
});

test("kein Zugriff auf /api/internal/* über die App selbst", async () => {
  const r = await call("GET", "/api/internal/irgendwas");
  assert.equal(r.status, 404);
});

test("Internal-Auth-Gate: /healthz ohne Secret erreichbar, alles andere braucht das richtige Secret", async () => {
  const health = await fetch(base + "/healthz");
  assert.equal(health.status, 200, "/healthz ist ohne Secret erreichbar (Docker-Healthcheck)");
  const missing = await fetch(base + "/api/me", { headers: { Accept: "application/json" } });
  assert.equal(missing.status, 403);
  const wrong = await fetch(base + "/api/me", { headers: { Accept: "application/json", "X-Internal-Auth": "falsch" } });
  assert.equal(wrong.status, 403);
});

// --- Kundenportal Schritt 4: enge Verwaltungs-Endpunkte für customers -----------------------------

async function internalAdminCall(method, url, { body, secret = "portal-admin-secret" } = {}) {
  // Standard = Dienst-Token (seit vf-w3b-auth); ein anderes Geheimnis bleibt alter Header (Negativtest).
  const authOf = (v) => (v === "portal-admin-secret" ? require("@emha/stack-core/service-auth-testkit").headers("customers", "portal") : v ? { "X-Internal-Auth": v } : {});
  const headers = { Accept: "application/json", ...authOf(secret) };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(base + url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

test("Verwaltungs-Endpunkte: ohne/mit falschem Geheimnis -> 404 (nicht 403 -- wie jeder andere Portal-interne Pfad)", async () => {
  await require("@emha/stack-core/service-auth-testkit").without("portal", async () => { assert.equal((await internalAdminCall("POST", "/api/internal/contacts/contact-1/revoke", { secret: "" })).status, 404); });
  assert.equal((await internalAdminCall("POST", "/api/internal/contacts/contact-1/revoke", { secret: "falsch" })).status, 404);
  assert.equal((await internalAdminCall("GET", "/api/internal/contacts/contact-1/activity", { secret: "test" })).status, 404, "das App-Gate-Secret öffnet diesen Pfad nicht");
  // Review 2026-09-24, Befund 6: das alte Portal-Geheimnis öffnete diese Verwaltungs-Endpunkte vorher --
  // heute öffnet nur das Dienst-Token von customers sie (ein kompromittiertes tickets/settings
  // soll hier nie durchkommen).
  assert.equal((await internalAdminCall("GET", "/api/internal/contacts/contact-1/activity", { secret: "portal-api-secret" })).status, 404, "PORTAL_API_SECRET darf die Verwaltungs-Endpunkte nicht mehr öffnen");
});

test("POST /api/internal/contacts/:id/invite-link: mintet einen frischen Anmelde-Token, entwertet vorherige", async () => {
  setupContact({ contactId: "c-invite", email: "invite@ostermann.example", name: "Invite Test" });
  const first = await internalAdminCall("POST", "/api/internal/contacts/c-invite/invite-link");
  assert.equal(first.status, 200);
  assert.match(first.data.link, /^https:\/\/portal\.example\.test\/anmelden#t=[A-Za-z0-9_-]{43}$/);
  const firstToken = first.data.link.split("#t=")[1];

  const second = await internalAdminCall("POST", "/api/internal/contacts/c-invite/invite-link");
  const secondToken = second.data.link.split("#t=")[1];
  assert.notEqual(firstToken, secondToken);

  // Der erste Token ist entwertet -- Einlösen scheitert.
  const redeemed = await call("POST", "/api/session", { body: { token: firstToken } });
  assert.equal(redeemed.status, 401);
});

test("POST /api/internal/contacts/:id/revoke: löscht Sitzungen und offene Token sofort", async () => {
  setupContact({ contactId: "c-revoke", email: "revoke@ostermann.example", name: "Revoke Test" });
  const cookie = await loginFlow("revoke@ostermann.example").then(async () => {
    const token = state.sentMail[state.sentMail.length - 1].text.match(/#t=([A-Za-z0-9_-]+)/)[1];
    const res = await call("POST", "/api/session", { body: { token }, raw: true });
    return cookieFromResponse(res);
  });
  assert.equal((await call("GET", "/api/me", { cookie })).status, 200, "Sitzung ist zunächst gültig");
  const r = await internalAdminCall("POST", "/api/internal/contacts/c-revoke/revoke");
  assert.equal(r.status, 200);
  assert.equal((await call("GET", "/api/me", { cookie })).status, 401, "die Sitzung wirkt sofort nicht mehr");
});

test("GET /api/internal/contacts/:id/activity: liefert lastLoginAt und Ereignisliste", async () => {
  const cookie = await authedCookie();
  await call("GET", "/api/me", { cookie }); // erzeugt keinen eigenen Audit-Eintrag, nur zur Sicherheit
  const r = await internalAdminCall("GET", "/api/internal/contacts/contact-1/activity");
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.data.events));
  assert.ok(r.data.events.some((e) => e.kind === "login"));
});

test("POST /api/internal/contacts/:id/purge: löscht Sitzungen/Token und pseudonymisiert das Prüfprotokoll (DSGVO)", async () => {
  setupContact({ contactId: "c-purge", email: "purge@ostermann.example", name: "Purge Test" });
  await loginFlow("purge@ostermann.example");
  const token = state.sentMail[state.sentMail.length - 1].text.match(/#t=([A-Za-z0-9_-]+)/)[1];
  await call("POST", "/api/session", { body: { token } }); // erzeugt den Audit-Eintrag "login"
  const before = db.prepare("SELECT COUNT(*) AS n FROM audit WHERE contact_id = ?").get("c-purge").n;
  assert.ok(before > 0, "vor dem Purge steht mindestens ein Audit-Eintrag unter der echten Kennung");
  // Review 2026-09-24, Befund 9: Mengenbremsen-Zähler dieses Kontakts müssen mit weg, sonst bliebe
  // ein personenbezogener Bucket-Schlüssel bis zu 2 Tage stehen (§6.4 Aufbewahrung).
  db.prepare("INSERT INTO rate_events (bucket, ts, value) VALUES (?, ?, 1)").run("portal-ticket:c-purge", Date.now());
  db.prepare("INSERT INTO rate_events (bucket, ts, value) VALUES (?, ?, 1)").run("portal-reply:c-purge", Date.now());
  const r = await internalAdminCall("POST", "/api/internal/contacts/c-purge/purge");
  assert.equal(r.status, 200);
  const stillOwn = db.prepare("SELECT COUNT(*) AS n FROM audit WHERE contact_id = ?").get("c-purge").n;
  assert.equal(stillOwn, 0, "kein Audit-Eintrag trägt danach noch die echte Kontakt-Kennung");
  const pseudonymized = db.prepare("SELECT COUNT(*) AS n FROM audit WHERE contact_id = 'geloescht'").get().n;
  assert.ok(pseudonymized >= before, "die Einträge bleiben erhalten, nur pseudonymisiert -- nicht gelöscht");
  // Befund 9: login_tokens-Zeilen dieses Kontakts sind vollständig WEG (nicht nur als verbraucht
  // markiert) und die Mengenbremsen-Zähler sind gelöscht.
  const remainingTokens = db.prepare("SELECT COUNT(*) AS n FROM login_tokens WHERE contact_id = ?").get("c-purge").n;
  assert.equal(remainingTokens, 0, "login_tokens-Zeilen des Kontakts müssen vollständig gelöscht sein, nicht nur 'verbraucht'");
  const remainingRateEvents = db.prepare("SELECT COUNT(*) AS n FROM rate_events WHERE bucket IN (?, ?)").get("portal-ticket:c-purge", "portal-reply:c-purge").n;
  assert.equal(remainingRateEvents, 0, "Mengenbremsen-Zähler des Kontakts müssen gelöscht sein");
});

// --- Logs enthalten weder Adresse noch Token ------------------------------------------------------

test("Logs (console.log/warn/error) während Anmeldung und Einlösen enthalten weder die Adresse noch den Token im Klartext", async () => {
  const captured = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  ["log", "warn", "error"].forEach((k) => {
    console[k] = (...args) => captured.push(args.map(String).join(" "));
  });
  try {
    const email = "geheim-in-logs@ostermann.example";
    setupContact({ contactId: "c-logs", email, name: "Log Test" });
    await loginFlow(email);
    const token = state.sentMail[state.sentMail.length - 1].text.match(/#t=([A-Za-z0-9_-]+)/)[1];
    await call("POST", "/api/session/preview", { body: { token } });
    await call("POST", "/api/session", { body: { token } });
    const joined = captured.join("\n");
    assert.ok(!joined.includes(email), "die E-Mail-Adresse darf nie geloggt werden");
    assert.ok(!joined.includes(token), "der Token darf nie geloggt werden");
  } finally {
    console.log = orig.log;
    console.warn = orig.warn;
    console.error = orig.error;
  }
});

// --- Rate-Limits ----------------------------------------------------------------------------------

test("Rate-Limit: 3 Anmeldemails je Adresse in 15 Minuten, danach still (weiterhin 202, aber keine Mail)", async () => {
  const email = "rate@ostermann.example";
  setupContact({ contactId: "c-rate", email, name: "Rate Limit" });
  for (let i = 0; i < 3; i += 1) {
    const before = state.sentMail.length;
    await call("POST", "/api/login", { body: { email } });
    await waitFor(() => state.sentMail.length > before);
  }
  assert.equal(state.sentMail.length, 3);
  const fourth = await call("POST", "/api/login", { body: { email } });
  assert.equal(fourth.status, 202);
  // Kein waitFor auf eine neue Mail möglich (es soll ja gerade KEINE geben) -- stattdessen bis zum
  // Ende der Hintergrundverarbeitung warten; eine fälschlich verschickte vierte Mail wäre dann da.
  await settled();
  assert.equal(state.sentMail.length, 3, "die vierte Mail innerhalb von 15 Minuten darf nicht rausgehen");
});

// Review 2026-09-24, Befund 4: die GLOBALE Mengenbremse (200/Stunde) darf nur tatsächlich
// versendete Mails zählen. Vorher zählte jeder Versuch, egal ob die Mail wirklich rausging --
// dieser Test lässt den Versand einmal fehlschlagen und prüft, dass danach trotzdem noch normal
// weiterversendet werden kann (der fehlgeschlagene Versuch hat das globale Fenster nicht verbraucht).
test("globale Mengenbremse zählt nur tatsächlich versendete Mails, nicht jeden Versuch", async () => {
  const email = "globale-bremse@ostermann.example";
  setupContact({ contactId: "c-globale-bremse", email, name: "Globale Bremse" });
  const countGlobal = () => db.prepare("SELECT COUNT(*) AS n FROM rate_events WHERE bucket = 'login-global'").get().n;
  const before = countGlobal();

  state.mailShouldFail = true;
  try {
    await call("POST", "/api/login", { body: { email } });
    // Kein waitFor auf eine neue Mail möglich (soll ja fehlschlagen) -- warten, bis die
    // Hintergrundverarbeitung durchgelaufen ist (vorher 150 ms fest: unter Last lief der Versand
    // danach erst mit zurückgesetztem mailShouldFail und verfälschte den Zähler).
    await settled();
    assert.equal(state.sentMail.length, 0, "der fehlgeschlagene Versand darf nichts in sentMail hinterlassen");
  } finally {
    state.mailShouldFail = false;
  }
  assert.equal(countGlobal(), before, "ein fehlgeschlagener Versandversuch darf das globale Fenster nicht verbrauchen");

  // Und ein tatsächlich erfolgreicher Versand verbraucht genau EIN Stück davon -- nicht mehr, nicht
  // weniger.
  await loginFlow(email);
  assert.equal(countGlobal(), before + 1, "ein tatsächlich versendeter Login-Versuch verbraucht genau EIN Stück vom globalen Fenster");
});

test("Rate-Limit Token-Einlösungen je IP: 20/15min, danach 429", async () => {
  for (let i = 0; i < 20; i += 1) {
    await call("POST", "/api/session/preview", { body: { token: "falsch" } });
  }
  const r = await call("POST", "/api/session/preview", { body: { token: "falsch" } });
  assert.equal(r.status, 429);
});

// --- kein innerHTML im Frontend --------------------------------------------------------------------

test("kein innerHTML in portal/public (Ticketinhalte nur als Text)", () => {
  const dir = path.join(__dirname, "..", "public");
  const bad = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".js")) continue;
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    if (/\.innerHTML\s*=/.test(src)) bad.push(f);
  }
  assert.deepEqual(bad, []);
});

// --- Bugfix 2026-09-24: Datenschutz-Link im Fuss ------------------------------------------------

test("GET /api/public-config: ohne hinterlegte Angaben alles null, ohne Anmeldung erreichbar", async () => {
  state.privacyUrl = "";
  const r = await call("GET", "/api/public-config");
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { name: null, phone: null, imprintUrl: null, privacyUrl: null });
});

test("GET /api/public-config: liefert die von settings hinterlegte URL", async () => {
  state.privacyUrl = "https://www.muster.de/datenschutz";
  app.clearPublicConfigCache();
  try {
    const r = await call("GET", "/api/public-config");
    assert.equal(r.status, 200);
    // Aelterer settings-Stand ohne portal-public (sein Gate antwortet 403, Review S1): nur der
    // Datenschutz-Link ueber den alten Pfad.
    assert.deepEqual(r.data, { name: null, phone: null, imprintUrl: null, privacyUrl: "https://www.muster.de/datenschutz" });
  } finally {
    state.privacyUrl = "";
  }
});

test("GET /api/public-config: Firmenname, Telefon, Impressum und Datenschutz aus portal-public", async () => {
  state.portalPublic = {
    name: "Muster IT GmbH", phone: "+49 731 123456", imprintUrl: "https://www.muster.de/impressum", privacyUrl: "https://www.muster.de/datenschutz",
  };
  app.clearPublicConfigCache();
  try {
    const r = await call("GET", "/api/public-config");
    assert.equal(r.status, 200);
    assert.deepEqual(r.data, state.portalPublic);
  } finally {
    state.portalPublic = null;
    app.clearPublicConfigCache();
  }
});

// Review S2: portal nimmt jede Nummer an, die settings zulaesst (Vorwahl in Klammern, bis 60
// Zeichen), und verwirft zu lange Werte statt sie zu kuerzen.
test("GET /api/public-config: Telefon wie in settings, zu lange Werte verworfen statt gekuerzt", async () => {
  const cases = [
    ["(0731) 12345", "(0731) 12345"],
    ["+49 (0) 731 / 123-45.6", "+49 (0) 731 / 123-45.6"],
    ["0".repeat(60), "0".repeat(60)],
    ["0".repeat(61), null],
  ];
  try {
    for (const [phone, want] of cases) {
      state.portalPublic = { name: "Muster IT", phone, imprintUrl: "https://www.muster.de/" + "a".repeat(300), privacyUrl: null };
      app.clearPublicConfigCache();
      const r = await call("GET", "/api/public-config");
      assert.equal(r.data.phone, want, `Telefon ${phone}`);
      assert.equal(r.data.imprintUrl, null, "URL ueber 300 Zeichen wird verworfen, nicht gekuerzt");
    }
  } finally {
    state.portalPublic = null;
    app.clearPublicConfigCache();
  }
});

test("GET /api/public-config: ungueltige Angaben aus settings werden einzeln verworfen (kein javascript:-Link, kein Markup im Telefon)", async () => {
  state.portalPublic = {
    name: "  Muster\nIT  ", phone: "<b>0731</b>", imprintUrl: "javascript:alert(1)", privacyUrl: "https://www.muster.de/datenschutz", extra: "geheim",
  };
  app.clearPublicConfigCache();
  try {
    const r = await call("GET", "/api/public-config");
    assert.deepEqual(r.data, { name: "Muster IT", phone: null, imprintUrl: null, privacyUrl: "https://www.muster.de/datenschutz" });
  } finally {
    state.portalPublic = null;
    app.clearPublicConfigCache();
  }
});

// --- Bugfix 2026-09-24, Punkt 6: Seitenkopf "Neues Ticket" -------------------------------------
// Nur eine Markup-Pruefung (kein Browser-Rendering noetig): `.view-header` ist eine
// Flex-ZEILE (shared/tokens.css) -- Krume, H1 und Einleitung muessen darum EIN gemeinsames
// Kind sein, sonst stehen Krume und H1 als eigene Flex-Elemente nebeneinander statt
// untereinander.
test("neues-ticket.html: Krume, H1 und Einleitung stehen als EIN Block in .view-header (nicht als eigene Flex-Elemente nebeneinander)", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "neues-ticket.html"), "utf8");
  const headerMatch = html.match(/<div class="view-header">([\s\S]*?)<\/div>\s*\n\s*<form/);
  assert.ok(headerMatch, "view-header vor dem Formular gefunden");
  const inner = headerMatch[1];
  // Krume und H1 muessen SELBST wieder innerhalb eines <div> liegen -- der Aussen-Container hat
  // sonst mehrere direkte Kind-Elemente (Krume, H1, Einleitung), die als eigene Flex-Elemente
  // nebeneinander landen wuerden.
  assert.match(inner.trim(), /^<div>/, "Krume/H1/Einleitung liegen in einer gemeinsamen Huelle");
  const crumbIdx = inner.indexOf("Meine Vorgänge");
  const h1Idx = inner.indexOf("<h1>Neues Ticket</h1>");
  const introIdx = inner.indexOf("worum es geht");
  assert.ok(crumbIdx > -1 && h1Idx > -1 && introIdx > -1, "alle drei Teile vorhanden");
  assert.ok(crumbIdx < h1Idx && h1Idx < introIdx, "Reihenfolge: Link oben, H1 darunter, Einleitung darunter");
});

// --- Zusatz: Datenschutz-Link im Fuss (Markup) --------------------------------------------------

test("alle fuenf Seiten laden footer.js und tragen das Fuss-Geruest (#app-footer, hidden)", () => {
  const dir = path.join(__dirname, "..", "public");
  for (const f of ["anmelden.html", "index.html", "neues-ticket.html", "ticket.html", "tickets.html"]) {
    const html = fs.readFileSync(path.join(dir, f), "utf8");
    assert.ok(html.includes('<script src="/footer.js"></script>'), `${f} laedt footer.js`);
    assert.ok(html.includes('id="app-footer"') && html.includes("hidden"), `${f} hat das ausgeblendete Fuss-Geruest`);
    assert.ok(html.includes('id="app-footer-privacy"'), `${f} hat den Datenschutz-Link`);
  }
});

// --- Tiefe-Audit A4 (portal) -------------------------------------------------------------------

test("GET /api/public-config: 60 s zwischengespeichert -- eine Änderung in settings stößt keinen neuen Abruf an", async () => {
  app.clearPublicConfigCache();
  state.privacyUrl = "https://www.muster.de/alt";
  assert.deepEqual((await call("GET", "/api/public-config")).data, { name: null, phone: null, imprintUrl: null, privacyUrl: "https://www.muster.de/alt" });
  state.privacyUrl = "https://www.muster.de/neu";
  assert.deepEqual((await call("GET", "/api/public-config")).data, { name: null, phone: null, imprintUrl: null, privacyUrl: "https://www.muster.de/alt" }, "aus dem Zwischenspeicher");
  state.privacyUrl = "";
  app.clearPublicConfigCache();
});

test("Anmeldung: eine unbekannte Adresse verbraucht kein Adress-Kontingent", async () => {
  await call("POST", "/api/login", { body: { email: "unbekannt@nirgends.example" } });
  await settled();
  const n = db.prepare("SELECT COUNT(*) AS n FROM rate_events WHERE bucket = ?").get(`login-email:${emailHash("unbekannt@nirgends.example")}`).n;
  assert.equal(n, 0);
});

test("Uploads: ein von tickets abgelehnter Upload verbraucht kein Tagesbudget", async () => {
  const { cookie, csrfToken } = await authedSession();
  state.ticketCreateShouldFail = true;
  try {
    const r = await multipartCall("/api/tickets", {
      fields: { title: "x", description: "y", category: "Störung", priority: "normal" },
      files: [{ name: "datei.png", mime: "image/png", content: "x".repeat(1000) }],
      cookie, csrfToken,
    });
    assert.equal(r.status, 400);
  } finally {
    state.ticketCreateShouldFail = false;
  }
  const used = db.prepare("SELECT COALESCE(SUM(value), 0) AS n FROM rate_events WHERE bucket = 'portal-upload:cust-1'").get().n;
  assert.equal(used, 0);
  const ok = await multipartCall("/api/tickets", {
    fields: { title: "x", description: "y", category: "Störung", priority: "normal" },
    files: [{ name: "datei.png", mime: "image/png", content: "x".repeat(1000) }],
    cookie, csrfToken,
  });
  assert.equal(ok.status, 201);
  assert.ok(db.prepare("SELECT COALESCE(SUM(value), 0) AS n FROM rate_events WHERE bucket = 'portal-upload:cust-1'").get().n >= 1000, "erst der angenommene Upload bucht");
});

// Integrationstest "Kunde A sieht nichts von Kunde B" über ALLE Portal-Routen: jede Sitzung trägt
// nur den Kontext ihres eigenen Kunden; weder Pfad noch Rumpf können einen anderen Kunden wählen.
test("Mandantengrenze: Kunde A erreicht über keine Portal-Route Vorgänge, Anhänge oder das Logo von Kunde B", async () => {
  setupContact({ contactId: "contact-b", customerId: "cust-b", email: "bernd@fremdfirma.example", name: "Bernd Fremd", customerName: "Fremdfirma GmbH", access: "all" });
  const summary = (ref, title) => ({ ref, label: "T-1", title, status: "offen", statusWord: "Offen", priorityWord: "Normal", category: null, createdAt: 1, updatedAt: 1, reporterName: "X", mine: false });
  state.tickets.set("ref-a", { customerId: "cust-1", contactCentralId: "contact-1", summary: summary("ref-a", "Ticket A"), description: "A", messages: [] });
  state.tickets.set("ref-b", { customerId: "cust-b", contactCentralId: "contact-b", summary: summary("ref-b", "Ticket B"), description: "B", messages: [] });
  state.attachments.set("att-a", { customerId: "cust-1", filename: "a.txt", content: Buffer.from("A") });
  state.attachments.set("att-b", { customerId: "cust-b", filename: "b.txt", content: Buffer.from("B") });

  const sessionFor = async (email) => {
    await loginFlow(email);
    const token = state.sentMail[state.sentMail.length - 1].text.match(/#t=([A-Za-z0-9_-]+)/)[1];
    const cookie = cookieFromResponse(await call("POST", "/api/session", { body: { token }, raw: true }));
    const csrfToken = (await call("GET", "/api/me", { cookie })).data.csrfToken;
    return { cookie, csrfToken };
  };
  const A = await sessionFor("petra@ostermann.example");
  const B = await sessionFor("bernd@fremdfirma.example");

  for (const [who, own, foreign, foreignAtt, ownCustomer] of [[A, "ref-a", "ref-b", "att-b", "cust-1"], [B, "ref-b", "ref-a", "att-a", "cust-b"]]) {
    const me = await call("GET", "/api/me", { cookie: who.cookie });
    assert.notEqual(me.data.customerName, undefined);
    const list = await call("GET", "/api/tickets", { cookie: who.cookie });
    const refs = list.data.tickets.map((t) => t.ref);
    assert.ok(refs.includes(own) && !refs.includes(foreign), "Liste nur mit eigenen Vorgängen");
    assert.equal((await call("GET", "/api/tickets?state=erledigt", { cookie: who.cookie })).data.tickets.some((t) => t.ref === foreign), false);
    assert.equal((await call("GET", `/api/tickets/${foreign}`, { cookie: who.cookie })).status, 404, "Detail");
    assert.equal((await call("GET", `/api/attachments/${foreignAtt}`, { cookie: who.cookie, raw: true })).status, 404, "Anhang");
    assert.equal((await multipartCall(`/api/tickets/${foreign}/replies`, { fields: { body: "Einschleusen" }, cookie: who.cookie, csrfToken: who.csrfToken })).status, 404, "Antwort");
    // Neues Ticket: ein Kunde im Rumpf wird nie übernommen, der Kontext bestimmt den Kunden.
    state.createdTickets = [];
    const created = await multipartCall("/api/tickets", {
      fields: { title: "x", description: "y", category: "Störung", priority: "normal", customerId: ownCustomer === "cust-1" ? "cust-b" : "cust-1" },
      cookie: who.cookie, csrfToken: who.csrfToken,
    });
    assert.equal(created.status, 201);
    assert.equal(state.createdTickets[0].customerId, ownCustomer);
    // Fremde Sitzung mit eigenem CSRF-Token des anderen: abgelehnt.
    const other = who === A ? B : A;
    assert.equal((await multipartCall(`/api/tickets/${own}/replies`, { fields: { body: "x" }, cookie: who.cookie, csrfToken: other.csrfToken })).status, 403, "CSRF-Token ist an die Sitzung gebunden");
  }
  // Das Kundenlogo kommt nur aus der eigenen Sitzung, einen Kunden-Parameter gibt es nicht.
  // 204 statt 404 (UX-Tiefe-Runde 2026-09-26): kein Logo ist kein Fehler.
  assert.equal((await call("GET", "/logo/kunde?customer=cust-b", { cookie: A.cookie, raw: true })).status, 204);
  state.tickets.delete("ref-a");
  state.tickets.delete("ref-b");
});

test("Antwort, die bei tickets einen Folgevorgang anlegt, zählt auch als neuer Vorgang", async () => {
  const { cookie, csrfToken } = await authedSession();
  state.tickets.set("closed-ref", { customerId: "cust-1", contactCentralId: "contact-1", summary: { ref: "closed-ref" }, description: "", messages: [] });
  state.replyFollowUp = true;
  try {
    const r = await multipartCall("/api/tickets/closed-ref/replies", { fields: { body: "wieder kaputt" }, cookie, csrfToken });
    assert.equal(r.status, 201);
    assert.equal(r.data.followUp, true);
  } finally {
    state.replyFollowUp = false;
    state.tickets.delete("closed-ref");
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM rate_events WHERE bucket = 'portal-ticket:contact-1'").get().n, 1);
});

// --- Re-Audit R2, Paket R-P1: Browserbindung und security.txt ---------------------------------

test("Anmeldelink gilt nur im anfragenden Browser; ein fremder Browser verbraucht ihn nicht", async () => {
  const login = await call("POST", "/api/login", { body: { email: "petra@ostermann.example" }, raw: true });
  const set = login.headers.get("set-cookie") || "";
  assert.match(set, /__Host-portal_ln=[A-Za-z0-9_-]{32,}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=900/);
  const mine = set.match(/__Host-portal_ln=([^;]+)/)[1];
  await waitFor(() => state.sentMail.length > 0);
  const link = state.sentMail[state.sentMail.length - 1].link;
  const token = decodeURIComponent(link.split("#t=")[1]);
  const row = db.prepare("SELECT browser_hash FROM login_tokens WHERE used_at IS NULL ORDER BY id DESC LIMIT 1").get();
  assert.equal(row.browser_hash, crypto.createHash("sha256").update(mine).digest("hex"));
  for (const other of [null, "x".repeat(43)]) {
    const p = await call("POST", "/api/session/preview", { body: { token }, nonce: other });
    assert.equal(p.status, 401);
    assert.equal(p.data.code, "anderer-browser");
    assert.ok(!JSON.stringify(p.data).includes("Petra"), "fremder Browser sieht keinen Namen");
    const s = await call("POST", "/api/session", { body: { token }, nonce: other });
    assert.equal(s.status, 401);
    assert.equal(s.data.code, "anderer-browser");
  }
  // Im richtigen Browser geht der Link weiterhin (er wurde nicht verbraucht), die Nonce wird gelöscht.
  assert.equal((await call("POST", "/api/session/preview", { body: { token }, nonce: mine })).data.name, "Petra Ostermann");
  const ok = await call("POST", "/api/session", { body: { token }, nonce: mine, raw: true });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("set-cookie") || "", /__Host-portal_ln=; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=0/);
});

// Nahtstellen R3 (S2-Audit Bug 6): Link am Handy geöffnet, Anmeldung am PC angefordert → den Code
// aus derselben Mail am PC eingeben.
test("Code statt Link: nur im anfragenden Browser, genau einmal, Link und Code verbrauchen sich gegenseitig", async () => {
  db.exec("DELETE FROM rate_events");
  const before = state.sentMail.length;
  const login = await call("POST", "/api/login", { body: { email: "petra@ostermann.example" }, raw: true });
  const mine = (login.headers.get("set-cookie") || "").match(/__Host-portal_ln=([^;]+)/)[1];
  await waitFor(() => state.sentMail.length > before);
  const mail = state.sentMail[state.sentMail.length - 1];
  assert.match(mail.code, /^\d{6}$/, "die Mail trägt einen 6-stelligen Code");
  const row = db.prepare("SELECT code_hash FROM login_tokens WHERE used_at IS NULL ORDER BY id DESC LIMIT 1").get();
  assert.ok(row.code_hash && !row.code_hash.includes(mail.code), "nur der Hash steht in der Datenbank");

  // Fremder Browser (keine oder andere Nonce): nichts, und der Code bleibt gültig.
  assert.equal((await call("POST", "/api/session/code", { body: { code: mail.code }, nonce: null })).status, 401);
  assert.equal((await call("POST", "/api/session/code", { body: { code: mail.code }, nonce: "y".repeat(43) })).status, 401);
  assert.equal((await call("POST", "/api/session/code", { body: { code: "12ab" }, nonce: mine })).status, 400);
  const wrong = String((Number(mail.code) + 1) % 1000000).padStart(6, "0");
  assert.equal((await call("POST", "/api/session/code", { body: { code: wrong }, nonce: mine })).status, 401);

  // Im anfragenden Browser, mit Leerzeichen wie aus der Mail abgetippt: angemeldet.
  const spaced = `${mail.code.slice(0, 3)} ${mail.code.slice(3)}`;
  const ok = await call("POST", "/api/session/code", { body: { code: spaced }, nonce: mine, raw: true });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("set-cookie") || "", /__Host-portal_sid=[^;]+/);
  // Einmalig: derselbe Code und der Link aus derselben Mail gehen danach nicht mehr.
  assert.equal((await call("POST", "/api/session/code", { body: { code: mail.code }, nonce: mine })).status, 401);
  const token = decodeURIComponent(mail.link.split("#t=")[1]);
  assert.equal((await call("POST", "/api/session", { body: { token }, nonce: mine })).status, 401);
});

test("Code statt Link: nach 5 Versuchen je Browser 429, die offenen Links dieses Browsers verfallen", async () => {
  db.exec("DELETE FROM rate_events");
  const before = state.sentMail.length;
  const login = await call("POST", "/api/login", { body: { email: "petra@ostermann.example" }, raw: true });
  const mine = (login.headers.get("set-cookie") || "").match(/__Host-portal_ln=([^;]+)/)[1];
  await waitFor(() => state.sentMail.length > before);
  const mail = state.sentMail[state.sentMail.length - 1];
  const wrong = String((Number(mail.code) + 7) % 1000000).padStart(6, "0");
  for (let i = 0; i < 5; i++) assert.equal((await call("POST", "/api/session/code", { body: { code: wrong }, nonce: mine })).status, 401);
  const blocked = await call("POST", "/api/session/code", { body: { code: mail.code }, nonce: mine });
  assert.equal(blocked.status, 429);
  assert.match(blocked.data.error, /neuen Anmeldelink/);
  const token = decodeURIComponent(mail.link.split("#t=")[1]);
  assert.equal((await call("POST", "/api/session", { body: { token }, nonce: mine })).status, 401, "auch der Link ist verbraucht");
});

test("Code statt Link: Fehlversuche zählen auch je Adresse (10 am Tag), danach verfallen alle Links der Adresse", async () => {
  db.exec("DELETE FROM rate_events");
  const before = state.sentMail.length;
  const login = await call("POST", "/api/login", { body: { email: "petra@ostermann.example" }, raw: true });
  const mine = (login.headers.get("set-cookie") || "").match(/__Host-portal_ln=([^;]+)/)[1];
  await waitFor(() => state.sentMail.length > before);
  const mail = state.sentMail[state.sentMail.length - 1];
  const eh = emailHash("petra@ostermann.example");
  // Ein weiterer offener Token derselben Adresse in einem anderen Browser (Einladung o. Ä.).
  const otherToken = "andere-" + crypto.randomBytes(16).toString("hex");
  db.prepare("INSERT INTO login_tokens (hash, contact_id, customer_id, email_hash, created_at, expires_at, used_at, browser_hash) VALUES (?, 'contact-1', 'cust-1', ?, ?, ?, NULL, NULL)")
    .run(crypto.createHash("sha256").update(otherToken).digest("hex"), eh, Date.now(), Date.now() + 60000);
  // Zehn Fehlversuche aus anderen Browsern liegen schon vor (Bremse je Adresse, nicht je Browser).
  const ins = db.prepare("INSERT INTO rate_events (bucket, ts, value) VALUES (?, ?, 1)");
  for (let i = 0; i < 10; i++) ins.run(`login-code-email:${eh}`, Date.now());
  const wrong = String((Number(mail.code) + 3) % 1000000).padStart(6, "0");
  const r = await call("POST", "/api/session/code", { body: { code: wrong }, nonce: mine });
  // Audit E10 (2026-12-02): dieselbe Antwort wie bei einem falschen Code (vorher 429 nur für
  // bekannte Adressen — ein Orakel); verbrannt wird trotzdem.
  assert.equal(r.status, 401);
  assert.match(r.data.error, /Code stimmt nicht/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM login_tokens WHERE email_hash = ? AND used_at IS NULL").get(eh).n, 0, "alle Links der Adresse verbrannt");
  assert.equal((await call("POST", "/api/session/code", { body: { code: mail.code }, nonce: mine })).status, 401);
  db.exec("DELETE FROM rate_events");
});

test("Unbekannte Adresse bekommt dieselbe Nonce-Antwort (verrät nichts); ungebundene Einladungslinks gelten weiter", async () => {
  const unknown = await call("POST", "/api/login", { body: { email: "niemand@example.com" }, raw: true, nonce: null });
  assert.equal(unknown.status, 202);
  assert.match(unknown.headers.get("set-cookie") || "", /__Host-portal_ln=/);
  // Token ohne browser_hash (Einladung aus dem Kundenstamm): in jedem Browser einlösbar.
  const token = "einladung-" + crypto.randomBytes(16).toString("hex");
  db.prepare("INSERT INTO login_tokens (hash, contact_id, customer_id, email_hash, created_at, expires_at, used_at, browser_hash) VALUES (?, 'contact-1', 'cust-1', ?, ?, ?, NULL, NULL)")
    .run(crypto.createHash("sha256").update(token).digest("hex"), emailHash("petra@ostermann.example"), Date.now(), Date.now() + 60000);
  assert.equal((await call("POST", "/api/session", { body: { token }, nonce: null })).status, 200);
});

test("/.well-known/security.txt: RFC 9116 mit Contact, Expires in der Zukunft, Canonical", async () => {
  const res = await call("GET", "/.well-known/security.txt", { raw: true });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /^text\/plain/);
  const text = await res.text();
  assert.match(text, /^Contact: (mailto:|https:\/\/)\S+$/m);
  const exp = new Date(text.match(/^Expires: (.+)$/m)[1]);
  assert.ok(exp.getTime() > Date.now() + 30 * 24 * 3600 * 1000 && exp.getTime() < Date.now() + 366 * 24 * 3600 * 1000, "Expires höchstens ein Jahr (RFC 9116)");
  assert.match(text, /^Canonical: https:\/\/portal\.example\.test\/\.well-known\/security\.txt$/m);
  assert.match(text, /^Preferred-Languages: de, en$/m);
  assert.equal((await call("GET", "/.well-known/security.txt", { raw: true, headers: { "X-Internal-Auth": "falsch" } })).status, 403, "nur über Caddy");
});

test("ZAP-Baseline-Befunde behoben: kein X-Powered-By, Permissions-Policy, robots.txt sperrt Indexierung", async () => {
  for (const url of ["/", "/api/public-config", "/robots.txt"]) {
    const res = await call("GET", url, { raw: true });
    assert.equal(res.headers.get("x-powered-by"), null, url);
    assert.match(res.headers.get("permissions-policy") || "", /camera=\(\)/, url);
  }
  const robots = await (await call("GET", "/robots.txt", { raw: true })).text();
  assert.equal(robots, "User-agent: *\nDisallow: /\n");
});

// Durchklick-Rest 2026-09-30 (w0d): unbekannte Adresse im Browser -> freundliche 404-Seite in Sie-Form;
// API, Fetch und curl (Accept */*) bekommen weiter JSON.
test("unbekannte Adresse im Browser: 404-Seite im Portal-Layout, API bleibt JSON", async () => {
  const html = await call("GET", "/gibt-es-nicht", { raw: true, headers: { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" } });
  assert.equal(html.status, 404);
  assert.match(html.headers.get("content-type"), /text\/html/);
  const body = await html.text();
  assert.match(body, /Seite nicht gefunden/);
  assert.match(body, /Sie/);
  assert.doesNotMatch(body, /Cannot GET|"error"/);
  const api = await call("GET", "/api/gibt-es-nicht");
  assert.equal(api.status, 404);
  assert.equal(api.data.error, "Nicht gefunden");
  const curl = await call("GET", "/gibt-es-nicht", { headers: { Accept: "*/*" } });
  assert.equal(curl.status, 404);
  assert.equal(curl.data.error, "Nicht gefunden");
});

test("Anmeldeseite: der lange Code-Knopf bricht um, statt die Seite zu weiten (kein Querscroll bei 375 px)", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "public", "portal.css"), "utf8");
  assert.match(css, /#code-toggle \{ white-space: normal;/);
});

// --- Audit 2026-12-02 (E9/E10) ------------------------------------------------------------------

test("E9: Anfragen eines Fremden verbrauchen weder das Adressbudget des Kontakts noch entwerten sie seinen Link", async () => {
  db.exec("DELETE FROM rate_events");
  const email = "e9@ostermann.example";
  setupContact({ contactId: "c-e9", email, name: "E9 Kontakt" });
  const victimIp = { "X-Forwarded-For": "198.51.100.20" };
  const attackerIp = { "X-Forwarded-For": "203.0.113.50" };
  let before = state.sentMail.length;
  const own = await call("POST", "/api/login", { body: { email }, headers: victimIp, raw: true, nonce: null });
  const victimNonce = (own.headers.get("set-cookie") || "").match(/__Host-portal_ln=([^;]+)/)[1];
  await waitFor(() => state.sentMail.length > before);
  const victimToken = decodeURIComponent(state.sentMail[state.sentMail.length - 1].link.split("#t=")[1]);
  // Der Fremde schöpft „sein“ Adressbudget aus (3 je 15 min), jedes Mal mit frischer Nonce.
  for (let i = 0; i < 4; i++) await call("POST", "/api/login", { body: { email }, headers: attackerIp, nonce: null });
  await settled();
  before = state.sentMail.length;
  // Der Link des Kontakts gilt weiter …
  assert.equal((await call("POST", "/api/session", { body: { token: victimToken }, nonce: victimNonce, headers: victimIp })).status, 200);
  // … und er bekommt auch einen neuen.
  await call("POST", "/api/login", { body: { email }, headers: victimIp, nonce: victimNonce });
  await waitFor(() => state.sentMail.length > before);
  db.exec("DELETE FROM rate_events");
});

test("E10: verbrannte bekannte Adresse und unbekannte Adresse antworten gleich (401, gleicher Text)", async () => {
  db.exec("DELETE FROM rate_events");
  const before = state.sentMail.length;
  const login = await call("POST", "/api/login", { body: { email: "petra@ostermann.example" }, raw: true, nonce: null });
  const known = (login.headers.get("set-cookie") || "").match(/__Host-portal_ln=([^;]+)/)[1];
  await waitFor(() => state.sentMail.length > before);
  const mail = state.sentMail[state.sentMail.length - 1];
  const eh = emailHash("petra@ostermann.example");
  const ins = db.prepare("INSERT INTO rate_events (bucket, ts, value) VALUES (?, ?, 1)");
  for (let i = 0; i < 10; i++) ins.run(`login-code-email:${eh}`, Date.now());
  const wrong = String((Number(mail.code) + 5) % 1000000).padStart(6, "0");
  const burned = await call("POST", "/api/session/code", { body: { code: wrong }, nonce: known });
  const unk = await call("POST", "/api/login", { body: { email: "niemand-e10@example.com" }, raw: true, nonce: null });
  const unknownNonce = (unk.headers.get("set-cookie") || "").match(/__Host-portal_ln=([^;]+)/)[1];
  await settled();
  const unknown = await call("POST", "/api/session/code", { body: { code: wrong }, nonce: unknownNonce });
  assert.equal(burned.status, unknown.status);
  assert.equal(burned.status, 401);
  assert.deepEqual(burned.data, unknown.data);
  db.exec("DELETE FROM rate_events");
});
