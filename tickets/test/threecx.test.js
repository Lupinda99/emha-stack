// 3CX-Anbindung: API-Schlüssel (nur Hash), Rate-Limit, Kontaktsuche, Anruf-Journal (Zuordnung,
// Modi, Dubletten), Tätigkeitsvorschlag, Kontaktanlage, Popup-Suche, XML-Vorlage.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-3cx-"));
process.env.INTERNAL_SECRET = "test";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
process.env.CUSTOMERS_PUBLIC_URL = "https://customers.example.test";
process.env.CUSTOMERS_URL = "http://127.0.0.1:3541";
process.env.BRAND_NAME = "Beispiel IT";
process.env.THREECX_FAIL_MAX = "6";
for (const k of ["TICKETS_SMTP_HOST", "TICKETS_IMAP_HOST", "CUSTOMERS_INTERNAL_SECRET"]) delete process.env[k];

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const { newApiKey, hashKey, keyHint, createLimiter, buildTemplateXml, fmtDuration, splitName } = require("../lib/threecx");

const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
const CADDY = { "X-Internal-Auth": "test" }; // so kommt ein Aufruf von 3CX durch Caddy: nur das interne Geheimnis, keine Authentik-Köpfe

let app, server, base, db;
let key; // Schlüssel der Testanlage
let systemId;
let musterbauId, praxisId;

const CONTACTS = {
  "c-musterbau": [
    { id: "k1", customerId: "c-musterbau", name: "Petra Musterfrau", email: "it@musterbau.example", phone: "0731 1234561", mobile: "0170 1234561" },
    { id: "k2", customerId: "c-musterbau", name: "Jonas Musterbauer", email: null, phone: "0731 1234562", mobile: null },
    { id: "k9", customerId: "c-musterbau", name: "Gelöscht Person", phone: "0731 7777777", deletedAt: 1 },
  ],
  "c-praxis": [{ id: "k3", customerId: "c-praxis", name: "Dr. Clara Beispiel", phone: "0821 9876540", mobile: null }],
};
const created = []; // Aufrufe an die Attrappe des Kundenstamms
const fakeCustomers = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    res.setHeader("Content-Type", "application/json");
    if (req.method === "POST" && /\/contacts$/.test(req.url)) {
      const body = JSON.parse(raw);
      created.push({ url: req.url, body, actor: req.headers["x-actor"] });
      CONTACTS["c-musterbau"].push({ id: `k${100 + created.length}`, customerId: "c-musterbau", name: body.name, phone: body.phone || null, mobile: body.mobile || null, email: body.email || null });
      res.statusCode = 201;
      return res.end(JSON.stringify({ contact: { id: "x" } }));
    }
    if (req.url.startsWith("/api/internal/customers")) return res.end(JSON.stringify({ customers: [], contacts: [], version: 1 }));
    res.statusCode = 404;
    res.end("{}");
  });
});

async function call(method, url, { body, headers = ADMIN, key: k } = {}) {
  const h = { ...headers, ...(k ? { "X-Api-Key": k } : {}), ...(body ? { "content-type": "application/json" } : {}) };
  const res = await fetch(base + url, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, text, headers: res.headers };
}
const pub = (method, url, body, k = key) => call(method, url, { body, headers: CADDY, key: k });
const journal = (extra) => pub("POST", "/api/public/3cx/journal", { callType: "Inbound", number: "+49 731 1234561", durationSeconds: 300, startedAt: Date.now(), agent: "105", agentName: "Anna Schmidt", agentEmail: "a.schmidt@example.test", ...extra });
const setMode = (patch) => call("PUT", `/api/settings/threecx/${systemId}`, { body: patch });

before(async () => {
  await new Promise((r) => fakeCustomers.listen(3541, "127.0.0.1", r));
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me");
  db.prepare("INSERT OR IGNORE INTO users_seen (username, name, email, last_seen_at) VALUES ('a.schmidt', 'Anna Schmidt', 'a.schmidt@example', 1)").run();
  musterbauId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  praxisId = (await call("POST", "/api/customers", { body: { name: "Zahnarztpraxis Dr. Beispiel" } })).data.id;
  db.prepare("UPDATE customers SET central_id = 'c-musterbau' WHERE id = ?").run(musterbauId);
  db.prepare("UPDATE customers SET central_id = 'c-praxis' WHERE id = ?").run(praxisId);
  app.customerSync.listContacts = (cid) => (CONTACTS[cid] || []).slice();
  const made = await call("POST", "/api/settings/threecx", { body: { name: "3CX Testanlage" } });
  assert.equal(made.status, 201);
  key = made.data.apiKey;
  systemId = made.data.id;
});
after(() => { server.close(); fakeCustomers.close(); });

// --- Schlüssel ----------------------------------------------------------------------------------
test("Schlüssel: Format, Hash, Hinweis; Klartext steht nirgends in der Datenbank", async () => {
  const k = newApiKey();
  assert.match(k, /^tcx_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(newApiKey(), k);
  assert.match(hashKey(k), /^[0-9a-f]{64}$/);
  assert.equal(hashKey(k), hashKey(k));
  assert.match(keyHint(k), /^tcx_.{4}….{3}$/);
  assert.ok(!keyHint(k).includes(k.slice(8, 30)));
  // Datenbank: nur Hash und Hinweis
  const dump = JSON.stringify(db.prepare("SELECT * FROM threecx_systems").all());
  assert.ok(!dump.includes(key), "Klartext-Schlüssel darf nicht gespeichert sein");
  assert.ok(dump.includes(hashKey(key)));
  // Verwaltung zeigt ihn nie wieder
  const list = await call("GET", "/api/settings/threecx");
  assert.equal(list.status, 200);
  assert.ok(!list.text.includes(key));
  assert.equal(list.data.systems[0].keyHint, keyHint(key));
  assert.equal(list.data.apiUrl, "https://tickets.example.test/api/public/3cx");
  assert.equal(list.data.popupUrl, "https://tickets.example.test/anrufer?number=%CallerNumber%");
  // die Antwort beim Anlegen ist nicht zwischenspeicherbar
  const again = await call("POST", "/api/settings/threecx", { body: { name: "Zweite Anlage" } });
  assert.match(again.headers.get("cache-control"), /no-store/);
  await call("DELETE", `/api/settings/threecx/${again.data.id}`);
});

test("Schlüsselprüfung: fehlend, falsch, fremdes Präfix und Groß-/Kleinschreibung werden abgewiesen", async () => {
  assert.equal((await pub("GET", "/api/public/3cx/ping", undefined, "")).status, 401);
  assert.equal((await pub("GET", "/api/public/3cx/ping", undefined, newApiKey())).status, 401);
  assert.equal((await pub("GET", "/api/public/3cx/ping", undefined, key.toUpperCase())).status, 401);
  const ok = await pub("GET", "/api/public/3cx/ping");
  assert.equal(ok.status, 200);
  assert.equal(ok.data.system, "3CX Testanlage");
  // Bearer geht auch
  const res = await fetch(`${base}/api/public/3cx/ping`, { headers: { ...CADDY, Authorization: `Bearer ${key}` } });
  assert.equal(res.status, 200);
});

test("Ohne das interne Geheimnis von Caddy kommt gar nichts an (Bauregel 13 bleibt die erste Sperre)", async () => {
  const res = await fetch(`${base}/api/public/3cx/ping`, { headers: { "X-Api-Key": key } });
  assert.equal(res.status, 403);
});

test("Inaktive Anlage und ein erneuerter Schlüssel: der alte gilt sofort nicht mehr", async () => {
  await setMode({ active: false });
  assert.equal((await pub("GET", "/api/public/3cx/ping")).status, 401);
  await setMode({ active: true });
  assert.equal((await pub("GET", "/api/public/3cx/ping")).status, 200);
  const old = key;
  const r = await call("POST", `/api/settings/threecx/${systemId}/rotate`);
  assert.equal(r.status, 200);
  key = r.data.apiKey;
  assert.notEqual(key, old);
  assert.equal((await pub("GET", "/api/public/3cx/ping", undefined, old)).status, 401);
  assert.equal((await pub("GET", "/api/public/3cx/ping")).status, 200);
});

test("Verwaltung und Buchen nur mit Recht: ein Nutzer ohne Adminrolle wird abgewiesen", async () => {
  const user = { "X-Internal-Auth": "test", "X-Authentik-Username": "k.mitarbeiter", "X-Authentik-Groups": "tool-tickets" };
  // 403 (Recht fehlt) oder 503 (Rechteverwaltung nicht erreichbar, fail-closed) — nie 200.
  const denied = (r) => assert.ok([403, 503].includes(r.status), `Status ${r.status}`);
  denied(await call("GET", "/api/settings/threecx", { headers: user }));
  denied(await call("POST", "/api/settings/threecx", { headers: user, body: { name: "x" } }));
  denied(await call("GET", "/api/settings/threecx/template.xml", { headers: user }));
});

// --- Rate-Limit ---------------------------------------------------------------------------------
test("Rate-Limit: Festfenster je Schlüssel, danach Ablauf des Fensters", () => {
  let t = 1000;
  const l = createLimiter({ max: 3, windowMs: 60000, now: () => t });
  assert.deepEqual([l.hit("a"), l.hit("a"), l.hit("a"), l.hit("a")], [true, true, true, false]);
  assert.equal(l.hit("b"), true, "anderer Schlüssel hat sein eigenes Fenster");
  t += 60001;
  assert.equal(l.hit("a"), true, "neues Fenster");
});

// --- Kontaktsuche -------------------------------------------------------------------------------
test("Kontaktsuche: deutsche Formate liefern denselben Kontakt samt Firma, Adresse und offenen Tickets", async () => {
  const t1 = await call("POST", "/api/tickets", { body: { customerId: musterbauId, title: "Drucker offen" } });
  const t2 = await call("POST", "/api/tickets", { body: { customerId: musterbauId, title: "VPN offen" } });
  db.prepare("UPDATE tickets SET contact_central_id = 'k1' WHERE id = ?").run(t1.data.id);
  db.prepare("UPDATE tickets SET status = 'geloest' WHERE id = ?").run(t2.data.id);
  for (const n of ["0731 1234561", "+497311234561", "00497311234561", "0731/1234561", "%2B49%20731%201234561", "+49 (0) 731 1234561"]) {
    const r = await pub("GET", `/api/public/3cx/contact?number=${n.includes("%") ? n : encodeURIComponent(n)}`);
    assert.equal(r.status, 200, n);
    assert.equal(r.data.contacts.length, 1, n);
    const c = r.data.contacts[0];
    assert.equal(c.id, "k1");
    assert.equal(c.firstName, "Petra");
    assert.equal(c.lastName, "Musterfrau");
    assert.equal(c.company, "Musterbau GmbH");
    assert.equal(c.email, "it@musterbau.example");
    assert.equal(c.phoneBusiness, "+497311234561");
    assert.equal(c.phoneMobile, "+491701234561");
    assert.equal(c.url, "https://tickets.example.test/anrufer?contact=k1");
    assert.equal(c.openTickets, 1, "nur das offene Ticket dieses Kontakts");
  }
  // Mobilnummer
  assert.equal((await pub("GET", "/api/public/3cx/contact?number=0170-1234561")).data.contacts[0].id, "k1");
  // anderer Kunde
  assert.equal((await pub("GET", "/api/public/3cx/contact?number=%2B49%20821%209876540")).data.contacts[0].company, "Zahnarztpraxis Dr. Beispiel");
});

test("Kontaktsuche: unbekannt, ungültig und gelöschte Kontakte ergeben eine leere Liste (200)", async () => {
  for (const n of ["0999 1111111", "105", "abc", "", "0731 7777777"]) {
    const r = await pub("GET", `/api/public/3cx/contact?number=${encodeURIComponent(n)}`);
    assert.equal(r.status, 200, n);
    assert.deepEqual(r.data, { contacts: [] }, n);
  }
});

test("Kontaktsuche: Durchwahl der Zentrale trägt die Anrufernummer in phoneOther, damit 3CX den Treffer nicht verwirft", async () => {
  CONTACTS["c-praxis"].push({ id: "k4", customerId: "c-praxis", name: "Empfang Praxis", phone: "0821 98765", mobile: null });
  const r = await pub("GET", `/api/public/3cx/contact?number=${encodeURIComponent("+49 821 98765 42")}`);
  assert.equal(r.data.contacts.length, 1);
  assert.equal(r.data.contacts[0].id, "k4");
  assert.equal(r.data.contacts[0].phoneOther, "+4982198765" + "42");
});

test("Kontaktsuche: gekürzte Ziffern (MaxLength) treffen über die Endziffern", async () => {
  const r = await pub("GET", "/api/public/3cx/contact?number=1234562");
  assert.equal(r.data.contacts.length, 1);
  assert.equal(r.data.contacts[0].id, "k2");
});

// --- Journal ------------------------------------------------------------------------------------
test("Journal: am letzten offenen Ticket des Kontakts vermerkt, Tätigkeit nur vorgeschlagen, nichts abgerechnet", async () => {
  const open = db.prepare("SELECT id FROM tickets WHERE contact_central_id = 'k1' AND status != 'geloest'").get();
  const timeBefore = db.prepare("SELECT COUNT(*) AS n FROM time_entries").get().n;
  const r = await journal({ durationSeconds: 312, startedAt: 1_700_000_000_000 });
  assert.equal(r.status, 200);
  assert.equal(r.data.action, "angehaengt");
  assert.equal(r.data.ticketId, open.id);
  const comment = db.prepare("SELECT * FROM ticket_comments WHERE ticket_id = ? ORDER BY id DESC LIMIT 1").get(open.id);
  assert.equal(comment.internal, 1);
  assert.equal(comment.author, "3cx");
  assert.match(comment.body, /Eingehender Anruf von Petra Musterfrau \(\+497311234561\) · Dauer 05:12 · Nebenstelle 105 \(Anna Schmidt\)/);
  const call = db.prepare("SELECT * FROM phone_calls WHERE ticket_id = ?").get(open.id);
  assert.equal(call.suggested_minutes, 6);
  assert.equal(call.booked_entry_id, null);
  assert.equal(call.contact_central_id, "k1");
  assert.equal(call.direction, "eingehend");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM time_entries").get().n, timeBefore, "es darf keine Zeit gebucht werden");
  const ev = db.prepare("SELECT * FROM ticket_events WHERE ticket_id = ? AND kind = 'call'").get(open.id);
  assert.equal(JSON.parse(ev.payload).vorschlagMinuten, 6);
});

test("Journal: derselbe Bericht zweimal (3CX wiederholt) ergibt keine Doppelbuchung", async () => {
  const body = { startedAt: 1_700_000_000_000 };
  const r = await journal(body);
  assert.equal(r.data.action, "dublette");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM phone_calls WHERE dedupe_key IS NOT NULL AND started_at = 1700000000000").get().n, 1);
  // anderer Beginn = anderer Anruf
  assert.equal((await journal({ startedAt: 1_700_000_100_000 })).data.action, "angehaengt");
});

test("Journal: Kontakt ohne offenes Ticket bekommt ein neues Ticket (Quelle Telefon, Kontakt, Beschreibung)", async () => {
  const r = await journal({ number: "0731 1234562", startedAt: 1_700_000_200_000 });
  assert.equal(r.data.action, "neues-ticket");
  const t = db.prepare("SELECT * FROM tickets WHERE id = ?").get(r.data.ticketId);
  assert.equal(t.source, "telefon");
  assert.equal(t.customer_id, musterbauId);
  assert.equal(t.contact_central_id, "k2");
  assert.equal(t.title, "Anruf von Jonas Musterbauer");
  assert.equal(t.assignee, "a.schmidt", "Nebenstelle → Mitarbeiter über die E-Mail-Adresse");
  assert.match(t.description, /Eingehender Anruf von Jonas Musterbauer/);
  assert.equal(t.reporter_name, "Jonas Musterbauer");
});

test("Journal: ausgehend, Zuordnung über die von 3CX gemeldete Kontakt-Kennung, Modus „immer neues Ticket“", async () => {
  await setMode({ journalMode: "new" });
  const r = await journal({ callType: "Outbound", number: "irgendwas 0000", entityId: "k1", durationSeconds: 61, startedAt: 1_700_000_300_000 });
  assert.equal(r.data.action, "neues-ticket");
  const t = db.prepare("SELECT * FROM tickets WHERE id = ?").get(r.data.ticketId);
  assert.match(t.title, /^Anruf an Petra Musterfrau/);
  const c = db.prepare("SELECT * FROM phone_calls WHERE ticket_id = ?").get(t.id);
  assert.equal(c.direction, "ausgehend");
  assert.equal(c.suggested_minutes, 2);
  await setMode({ journalMode: "append" });
});

test("Journal: „nur anhängen“ legt nie ein Ticket an", async () => {
  await setMode({ journalMode: "append_only" });
  const before = db.prepare("SELECT COUNT(*) AS n FROM tickets").get().n;
  const r = await journal({ number: "0821 9876540", startedAt: 1_700_000_400_000 });
  assert.equal(r.data.action, "nur-journal");
  assert.equal(r.data.ticketId, null);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets").get().n, before);
  assert.ok(db.prepare("SELECT 1 FROM phone_calls WHERE started_at = 1700000400000").get(), "der Anruf steht trotzdem im Protokoll");
  await setMode({ journalMode: "append" });
});

test("Journal: unbekannte Anrufer nur ins Protokoll — oder als Ticket bei „Unzugeordnet“", async () => {
  const before = db.prepare("SELECT COUNT(*) AS n FROM tickets").get().n;
  const a = await journal({ number: "+49 999 5551234", name: "3CX-Name", startedAt: 1_700_000_500_000 });
  assert.equal(a.data.action, "nur-journal");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets").get().n, before);
  await setMode({ journalUnknown: "ticket" });
  const b = await journal({ number: "+49 999 5551235", name: "Unbekannt AG", startedAt: 1_700_000_600_000 });
  assert.equal(b.data.action, "neues-ticket");
  const t = db.prepare("SELECT t.*, c.name AS cname FROM tickets t JOIN customers c ON c.id = t.customer_id WHERE t.id = ?").get(b.data.ticketId);
  assert.equal(t.cname, "Unzugeordnet");
  assert.equal(t.title, "Anruf von Unbekannt AG");
  await setMode({ journalUnknown: "log" });
});

test("Journal: verpasste Anrufe je nach Einstellung; „aus“ ignoriert alles; ungültige Eingaben 400", async () => {
  await setMode({ journalMissed: false });
  const a = await journal({ callType: "Missed", number: "0731 1234562", durationSeconds: 0, startedAt: 1_700_000_700_000 });
  assert.equal(a.data.action, "nur-journal");
  assert.equal(db.prepare("SELECT suggested_minutes FROM phone_calls WHERE started_at = 1700000700000").get().suggested_minutes, null, "verpasst: kein Vorschlag");
  await setMode({ journalMissed: true });
  const b = await journal({ callType: "Missed", number: "0731 1234562", durationSeconds: 0, startedAt: 1_700_000_800_000 });
  assert.notEqual(b.data.action, "nur-journal");
  assert.match(db.prepare("SELECT body FROM ticket_comments WHERE ticket_id = ? ORDER BY id DESC LIMIT 1").get(b.data.ticketId).body, /Verpasster Anruf von Jonas Musterbauer/);
  await setMode({ journalMode: "off" });
  assert.equal((await journal({ startedAt: 1_700_000_900_000 })).data.action, "ignoriert");
  await setMode({ journalMode: "append" });
  assert.equal((await journal({ callType: "Bogus" })).status, 400);
  assert.equal((await pub("POST", "/api/public/3cx/journal", { callType: "Inbound", number: "" })).status, 400);
});

test("Journal: mehrdeutige Nummer (zwei Kunden) wird keinem Kunden zugeordnet", async () => {
  CONTACTS["c-praxis"].push({ id: "k5", customerId: "c-praxis", name: "Doppelt Praxis", phone: "0731 4444444" });
  CONTACTS["c-musterbau"].push({ id: "k6", customerId: "c-musterbau", name: "Doppelt Bau", phone: "0731 4444444" });
  const r = await journal({ number: "0731 4444444", startedAt: 1_700_001_000_000 });
  assert.equal(r.data.action, "nur-journal");
  assert.equal(db.prepare("SELECT customer_id FROM phone_calls WHERE started_at = 1700001000000").get().customer_id, null);
});

test("Journal: ohne startedAt 400 (sonst greift die Dublettenprüfung nie)", async () => {
  const r = await pub("POST", "/api/public/3cx/journal", { callType: "Inbound", number: "0731 1234561", durationSeconds: 5 });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /startedAt/);
  assert.equal((await pub("POST", "/api/public/3cx/journal", { callType: "Inbound", number: "0731 1234561", startedAt: 0 })).status, 400);
  assert.match(buildTemplateXml({ baseUrl: "https://x.example" }), /Key="startedAt"[^>]*>\[CallStartTimeUTCMillis\]/);
});

test("Journal: unbekannte Anrufer: gleiche Nummer hängt ans offene Telefon-Ticket, verpasste nur ins Protokoll, Benachrichtigung ohne Mail an den Anrufer", async () => {
  await setMode({ journalUnknown: "ticket", journalMode: "append", journalMissed: true });
  const events = [];
  const wait = () => new Promise((r) => setTimeout(r, 60));
  const N = require("../lib/notify");
  const orig = N.sendEvent;
  N.sendEvent = (e) => { events.push(e); return orig ? orig(e) : undefined; };
  try {
    const before = db.prepare("SELECT COUNT(*) AS n FROM tickets").get().n;
    // verpasster Anruf einer unbekannten Nummer: kein Ticket
    const m = await journal({ callType: "Missed", number: "+49 999 6660001", durationSeconds: 0, startedAt: 1_700_002_000_000 });
    assert.equal(m.data.action, "nur-journal");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets").get().n, before);
    assert.ok(db.prepare("SELECT 1 FROM phone_calls WHERE started_at = 1700002000000").get(), "steht im Anrufprotokoll");
    assert.equal(events.length, 0);
    // erster angenommener Anruf: neues Ticket + interne Benachrichtigung
    const a = await journal({ number: "+49 999 6660001", startedAt: 1_700_002_100_000, agentEmail: "" });
    assert.equal(a.data.action, "neues-ticket");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets").get().n, before + 1);
    await wait();
    assert.equal(events.length, 1);
    assert.equal(events[0].ticket.id, a.data.ticketId);
    assert.ok(events[0].recipients.groups.includes("tool-tickets") && events[0].recipients.groups.includes("admins"), "interne Empfänger");
    assert.ok(!JSON.stringify(events[0]).includes("6660001@"), "keine Adresse des Anrufers");
    // zweiter Anruf (auch verpasst nach Ticket): an dasselbe Ticket, kein neues, keine neue Benachrichtigung
    const b = await journal({ number: "0049 999 6660001", startedAt: 1_700_002_200_000 });
    assert.equal(b.data.action, "angehaengt");
    assert.equal(b.data.ticketId, a.data.ticketId);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets").get().n, before + 1);
    assert.equal(events.length, 1);
    // ist das Ticket erledigt, entsteht beim nächsten Anruf ein neues
    db.prepare("UPDATE tickets SET status = 'geloest' WHERE id = ?").run(a.data.ticketId);
    const c = await journal({ number: "+49 999 6660001", startedAt: 1_700_002_300_000 });
    assert.equal(c.data.action, "neues-ticket");
    assert.notEqual(c.data.ticketId, a.data.ticketId);
  } finally {
    N.sendEvent = orig;
    await setMode({ journalUnknown: "log" });
  }
});

// --- Tätigkeit buchen -------------------------------------------------------------------------------
test("Tätigkeit aus Anruf buchen: erst auf Knopfdruck, genau einmal, mit Verlauf; Ticketakte zeigt Anrufe und Telefon-Links", async () => {
  const c = db.prepare("SELECT * FROM phone_calls WHERE started_at = 1700000000000").get();
  const ticketId = c.ticket_id;
  const detail = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.ok(detail.calls.length >= 2);
  const shown = detail.calls.find((x) => x.id === c.id);
  assert.equal(shown.suggestedMinutes, 6);
  assert.equal(shown.booked, false);
  assert.equal(detail.contactPhones.phone, "0731 1234561");
  assert.equal(detail.contactPhones.phoneHref, "tel:+497311234561");
  assert.equal(detail.contactPhones.mobileHref, "tel:+491701234561");

  const r = await call("POST", `/api/tickets/${ticketId}/calls/${c.id}/book`, { body: {} });
  assert.equal(r.status, 201, r.text);
  const entry = db.prepare("SELECT * FROM time_entries WHERE ticket_id = ?").get(ticketId);
  assert.equal(entry.minutes, 6);
  assert.match(entry.description, /Telefonat \(eingehend\) mit Petra Musterfrau/);
  assert.equal(db.prepare("SELECT booked_entry_id FROM phone_calls WHERE id = ?").get(c.id).booked_entry_id, entry.id);
  assert.ok(db.prepare("SELECT 1 FROM ticket_events WHERE ticket_id = ? AND kind = 'call_booked'").get(ticketId));
  assert.equal((await call("POST", `/api/tickets/${ticketId}/calls/${c.id}/book`, { body: {} })).status, 409);
  // fremdes Ticket / unbekannter Anruf
  const other = db.prepare("SELECT id FROM tickets WHERE id != ? LIMIT 1").get(ticketId).id;
  assert.equal((await call("POST", `/api/tickets/${other}/calls/${c.id}/book`, { body: {} })).status, 404);
  // Anruf ohne Vorschlag braucht eine Dauer
  const missed = db.prepare("SELECT * FROM phone_calls WHERE suggested_minutes IS NULL AND ticket_id IS NOT NULL").get();
  const nb = await call("POST", `/api/tickets/${missed.ticket_id}/calls/${missed.id}/book`, { body: {} });
  assert.equal(nb.status, 400);
  assert.equal((await call("POST", `/api/tickets/${missed.ticket_id}/calls/${missed.id}/book`, { body: { minutes: 3 } })).status, 201);
});

// --- Popup ------------------------------------------------------------------------------------------
test("Anrufer-Popup: Kontakt, Kundenakte-Link, offene Tickets; unbekannte Nummer; nur mit Anmeldung", async () => {
  const r = await call("GET", `/api/calls/lookup?number=${encodeURIComponent("+49 731 1234561")}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.contacts.length, 1);
  const c = r.data.contacts[0];
  assert.equal(c.name, "Petra Musterfrau");
  assert.equal(c.customerName, "Musterbau GmbH");
  assert.equal(c.customerUrl, "https://customers.example.test/#/kunden/c-musterbau");
  assert.ok(c.openTicketsCustomer >= 1);
  assert.ok(r.data.tickets.length >= 1);
  assert.ok(r.data.tickets.every((t) => !["geloest", "geschlossen"].includes(t.status)));
  // ein "+" ohne Kodierung wird vom Browser zum Leerzeichen — der Treffer bleibt
  assert.equal((await call("GET", "/api/calls/lookup?number=+497311234561")).data.contacts.length, 1);
  assert.equal((await call("GET", "/api/calls/lookup?contact=k3")).data.contacts[0].name, "Dr. Clara Beispiel");
  const none = await call("GET", "/api/calls/lookup?number=0999%201111111");
  assert.deepEqual(none.data.contacts, []);
  // die Seite selbst
  const page = await fetch(`${base}/anrufer?number=0731`, { headers: ADMIN });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /anrufer\.js/);
  // ohne Authentik-Kopf und ohne Geheimnis nichts
  assert.equal((await fetch(`${base}/api/calls/lookup?number=0731`)).status, 403);
});

// --- Kontaktanlage ----------------------------------------------------------------------------------
test("Kontakt aus 3CX anlegen: standardmäßig verboten; erlaubt braucht Kunden; vorhandene Nummer legt nichts doppelt an", async () => {
  const body = { firstName: "Neu", lastName: "Anrufer", number: "+49 731 5550001", company: "Musterbau GmbH", email: "neu@musterbau.example" };
  assert.equal((await pub("POST", "/api/public/3cx/contact", body)).status, 403);
  await setMode({ createContacts: true });
  // Firma passt nicht und kein Standardkunde → 422
  assert.equal((await pub("POST", "/api/public/3cx/contact", { ...body, company: "Unbekannte Firma" })).status, 422);
  assert.equal((await pub("POST", "/api/public/3cx/contact", { ...body, number: "" })).status, 400);
  assert.equal((await pub("POST", "/api/public/3cx/contact", { ...body, firstName: "", lastName: "" })).status, 400);
  const r = await pub("POST", "/api/public/3cx/contact", body);
  assert.equal(r.status, 201, r.text);
  assert.equal(r.data.created, true);
  assert.equal(r.data.contacts[0].lastName, "Anrufer");
  assert.equal(created.length, 1);
  assert.equal(created[0].url, "/api/internal/customers/c-musterbau/contacts");
  assert.deepEqual(created[0].body, { name: "Neu Anrufer", phone: "+497315550001", email: "neu@musterbau.example" });
  assert.equal(created[0].actor, "3cx");
  // dieselbe Nummer nochmal: kein zweiter Kontakt
  const again = await pub("POST", "/api/public/3cx/contact", body);
  assert.equal(again.data.created, false);
  assert.equal(created.length, 1);
  // Mobilnummer landet im Feld mobile; Standardkunde greift
  await setMode({ defaultCustomerId: praxisId });
  const m = await pub("POST", "/api/public/3cx/contact", { firstName: "Mobil", lastName: "Person", number: "0171 5550002", company: "" });
  assert.equal(m.status, 201);
  assert.equal(created[1].url, "/api/internal/customers/c-praxis/contacts");
  assert.deepEqual(created[1].body, { name: "Mobil Person", mobile: "+491715550002" });
  await setMode({ createContacts: false });
});

// --- Vorlage ----------------------------------------------------------------------------------------
// Kleiner Wohlgeformtheits-Prüfer: passende Tags, gequotete Attribute, nur erlaubte Entitäten.
function checkWellFormed(xml) {
  const body = xml.replace(/^<\?xml[^>]*\?>\s*/, "").replace(/<!--[\s\S]*?-->/g, "");
  assert.ok(!/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(body), "unerlaubte Entität");
  const stack = [];
  let root = 0;
  const re = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[A-Za-z_][\w.:-]*="[^"<]*")*)\s*(\/?)>|<[^>]*>/g;
  let m;
  let last = 0;
  while ((m = re.exec(body))) {
    assert.ok(m[2], `kaputtes Tag: ${m[0].slice(0, 80)}`);
    const between = body.slice(last, m.index);
    assert.ok(!between.includes("<"), "loses <");
    last = re.lastIndex;
    if (m[1]) {
      assert.equal(stack.pop(), m[2], `schließendes ${m[2]} passt nicht`);
    } else if (!m[4]) {
      if (!stack.length) root++;
      stack.push(m[2]);
    } else if (!stack.length) root++;
  }
  assert.deepEqual(stack, [], "offene Tags");
  assert.equal(root, 1, "genau ein Wurzelelement");
  assert.ok(!body.slice(last).trim(), "Text nach dem Wurzelelement");
}

test("XML-Vorlage: wohlgeformt, mit Adresse aus der Umgebung (nie fest), drei Szenarien, ohne Schlüssel", async () => {
  const r = await call("GET", "/api/settings/threecx/template.xml");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /application\/xml/);
  assert.match(r.headers.get("content-disposition"), /attachment; filename="service-desk-3cx-crm\.xml"/);
  checkWellFormed(r.text);
  assert.ok(r.text.includes("https://tickets.example.test/api/public/3cx/contact?number="));
  assert.ok(r.text.includes("https://tickets.example.test/api/public/3cx/journal"));
  assert.ok(!/emha\.app/.test(r.text), "keine feste Domain");
  assert.ok(!r.text.includes(key) && !/tcx_[A-Za-z0-9_-]{20}/.test(r.text));
  assert.match(r.text, /Scenario Id="" Type="REST"/);
  assert.match(r.text, /Scenario Id="CreateContactRecordFromClient"/);
  assert.match(r.text, /Scenario Id="ReportCall"/);
  assert.match(r.text, /<Value Key="X-Api-Key">\[ApiKey\]<\/Value>/);
  assert.match(r.text, /Name="ApiKey" Type="Password"/);
  assert.match(r.text, /Output Type="ContactUrl"/);
  assert.match(r.text, /Output Type="EntityId"/);
  assert.match(r.text, /Name="Beispiel IT Service Desk"/);
});

test("XML-Vorlage: Sonderzeichen im Markennamen und in der Adresse bleiben wohlgeformt", () => {
  const xml = buildTemplateXml({ baseUrl: "https://tickets.a-b.example/", brand: 'Müller & Söhne <IT> "Profis"' });
  checkWellFormed(xml);
  assert.ok(xml.includes("https://tickets.a-b.example/api/public/3cx/journal"), "kein doppelter Schrägstrich");
  assert.ok(!xml.includes("//api/"));
});

test("Hilfsfunktionen: Dauer und Namensteilung", () => {
  assert.equal(fmtDuration(0), "00:00");
  assert.equal(fmtDuration(312), "05:12");
  assert.equal(fmtDuration(3725), "1:02:05");
  assert.deepEqual(splitName("Petra Musterfrau"), { firstName: "Petra", lastName: "Musterfrau" });
  assert.deepEqual(splitName("Dr. Clara Beispiel"), { firstName: "Dr. Clara", lastName: "Beispiel" });
  assert.deepEqual(splitName("Cher"), { firstName: "", lastName: "Cher" });
});

// --- DSGVO: Kontakt anonymisieren ---------------------------------------------------------------------
test("DSGVO-Löschung eines Kontakts entfernt Name und Rufnummer aus dem Anrufprotokoll, den 3CX-Kommentaren und dem Verlauf", () => {
  const { scrubContact } = require("../lib/contact-scrub");
  const before = db.prepare("SELECT * FROM phone_calls WHERE contact_central_id = 'k2'").all();
  assert.ok(before.length >= 1);
  const t = db.prepare("SELECT * FROM tickets WHERE source = 'telefon' AND contact_central_id = 'k2'").get();
  assert.match(t.title, /Jonas Musterbauer/);
  const res = scrubContact(db, { contactId: "k2" });
  assert.ok(res.calls >= 1);
  for (const c of db.prepare("SELECT * FROM phone_calls WHERE contact_central_id = 'k2'").all()) {
    assert.equal(c.contact_name, "Ehemaliger Kontakt");
    assert.equal(c.number_raw, "(gelöscht)");
    assert.equal(c.number_e164, null);
  }
  const after = db.prepare("SELECT * FROM tickets WHERE id = ?").get(t.id);
  assert.ok(!/Jonas|1234562/.test(after.title + after.description));
  const bodies = db.prepare("SELECT body FROM ticket_comments WHERE ticket_id = ? AND author = '3cx'").all(t.id).map((r) => r.body).join(" ");
  assert.ok(!/Jonas|1234562/.test(bodies));
  const events = db.prepare("SELECT payload FROM ticket_events WHERE ticket_id = ? AND kind = 'call'").all(t.id).map((r) => r.payload).join(" ");
  assert.ok(!/1234562/.test(events));
  // Richtung, Zeit und Dauer bleiben
  assert.equal(db.prepare("SELECT duration_s FROM phone_calls WHERE contact_central_id = 'k2' ORDER BY id LIMIT 1").get().duration_s, before[0].duration_s);
  // idempotent
  assert.equal(scrubContact(db, { contactId: "k2" }).calls, 0 + db.prepare("SELECT COUNT(*) AS n FROM phone_calls WHERE contact_central_id = 'k2'").get().n);
});

// --- Fehlversuche (zuletzt: sperrt die IP im Fenster) --------------------------------------------------------
test("Rate-Limit: Fehlversuche je IP werden gedrosselt (429 mit Retry-After), ein gültiger Schlüssel bleibt nutzbar", async () => {
  let limited = null;
  for (let i = 0; i < 12 && !limited; i++) {
    const r = await call("GET", "/api/public/3cx/ping", { headers: CADDY, key: newApiKey() });
    if (r.status === 429) limited = r;
    else assert.equal(r.status, 401);
  }
  assert.ok(limited, "irgendwann 429");
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal((await pub("GET", "/api/public/3cx/ping")).status, 200);
});
