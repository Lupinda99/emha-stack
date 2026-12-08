// Kundenkreis-Entscheidungen A2 (2026-12-08): Kalender-Abo für beschränkte Konten.
//
// Entscheidung des Betreibers: Beschränkte bekommen ein gefiltertes Abo — nur Termine aus ihrem
// Kundenkreis. Dieser Test beweist (SCOPE_ENFORCE=on, settings über settingsStub, echter Weg durch
// stack-perms und stack-scope):
//   1. Beschränkte legen ihren Link an, sehen, erneuern und löschen ihn — nur den eigenen.
//   2. Der Feed eines beschränkten Besitzers zeigt nur Termine zu Kunden im Kreis (Titel, Ort und
//      Beschreibung tragen nichts Fremdes); Termine anderer Personen erscheinen nie.
//   3. Der Kreis wird bei jedem Abruf frisch bestimmt: Kreiswechsel, nachträgliche Beschränkung,
//      gelöschtes oder ersetztes Konto, settings nicht erreichbar (nie mehr als nötig).
//   4. Schalter off (wie bisher), log (nur melden), on (durchsetzen).
//   5. Die scope-map ordnet die Verwaltung als „persoenlich" und den Feed als „oeffentlich" ein.
"use strict";
const svcKit = require("@emha/stack-core/service-auth-testkit");
svcKit.install("tickets", { off: ["portal"] });
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-kke-ical-"));
process.env.INTERNAL_SECRET = "test";
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.SETTINGS_URL = "http://settings.scope.test";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
process.env.DOMAIN = "example.test";
process.env.TICKETS_WEBHOOK_KEY = "test-webhook-key";
process.env.SCOPE_ENFORCE = "on";
process.env.ICAL_RATE_MAX = "100000";
process.env.ICAL_FAIL_MAX = "100000";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const kit = require("@emha/stack-core/scope-testkit");
const perms = require("@emha/stack-core/stack-perms");
const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const ICAL = require("../lib/ical");

const CENTRAL_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const CENTRAL_B = "bbbbbbbb-0000-4000-8000-00000000000b";
const MARK_A = kit.marker("A");
const MARK_B = kit.marker("B");
const ACC = kit.ACCOUNTS;
const UIDS = { [ACC.leer.username]: "uid-leer-0000000000", [ACC.nurA.username]: "uid-nur-a-00000000", [ACC.unbeschraenkt.username]: "uid-alle-00000000" };

// Besitzerprüfung (settings/user-security): Zustand je Konto steuerbar.
const ownerState = {};
const ownerActive = async (u) => !!u && (ownerState[u] || "active") === "active";
// Heutige uid je Konto (Test kann den Namen „neu vergeben“, indem er die uid tauscht; null = settings liefert keine).
const uidNow = {};
const currentUid = (u) => (Object.prototype.hasOwnProperty.call(uidNow, u) ? uidNow[u] : UIDS[u] || null);
ownerActive.check = async (u, expectedUid) => {
  if (!u) return { state: "inactive", uid: null };
  const state = ownerState[u] || "active";
  const cur = currentUid(u);
  if (state === "active" && expectedUid && cur && expectedUid !== cur) return { state: "replaced", uid: cur };
  return { state, uid: cur };
};

let app;
let server;
let base;
let stub;
const ids = { A: {}, B: {} };
const own = { A: null, B: null }; // Termin-IDs
// Wie Authentik: Name, Gruppen und die uid des Kontos (die uid des Anfragenden, nicht die „heutige" im Besitzer-Check).
const userHdr = (account) => ({ "X-Internal-Auth": "test", "X-Authentik-Name": "Test", ...kit.headersFor(account), ...(UIDS[ACC[account].username] ? { "X-Authentik-Uid": UIDS[ACC[account].username] } : {}) });
async function call(method, url, account, body) {
  const res = await fetch(base + url, {
    method,
    headers: { ...userHdr(account), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, text };
}
const keyOf = (r) => r.data.url.split("/").pop().replace(/\.ics$/, "");
async function feed(key) {
  const r = await fetch(`${base}/api/public/ical/${key}.ics`, { headers: { "X-Internal-Auth": "test" } });
  return { status: r.status, text: await r.text() };
}
const setMode = (mode) => { process.env.SCOPE_ENFORCE = mode; perms.clearCache(); };

async function seed(key, central, mark) {
  const db = getDb();
  const id = Number(db.prepare("INSERT INTO customers (name, created_at, central_id) VALUES (?, ?, ?)").run(`Kunde ${mark}`, Date.now(), central).lastInsertRowid);
  ids[key].customer = id;
  const r = await call("POST", "/api/tickets", "superuser", { customerId: id, title: `Drucker ${mark}`, priority: "normal", category: "Störung" });
  assert.equal(r.status, 201, r.text);
  ids[key].ticket = r.data.id;
}
// Termin am Ticket des Kunden `k` für die Person `username`.
function appt(k, username, offsetH = 1) {
  const now = Date.now();
  return Number(getDb().prepare("INSERT INTO ticket_appointments (ticket_id, username, starts_at, ends_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(ids[k].ticket, username, now + offsetH * 3600000, now + (offsetH + 1) * 3600000, now, now).lastInsertRowid);
}
const clearAppts = () => getDb().prepare("DELETE FROM ticket_appointments").run();
const clearFeeds = () => getDb().prepare("DELETE FROM ical_feeds").run();
const resetScopes = () => {
  for (const a of ["leer", "nurA", "unbeschraenkt"]) { delete ownerState[ACC[a].username]; delete uidNow[ACC[a].username]; }
  const t = kit.accountScopes(CENTRAL_A);
  for (const a of ["leer", "nurA", "unbeschraenkt"]) stub.set(ACC[a].username, t[ACC[a].username]);
};

before(async () => {
  stub = kit.settingsStub({ app: "tickets", centralA: CENTRAL_A });
  app = createApp({ apiOwnerActive: ownerActive, webhookTransport: async () => ({ status: 200 }), webhookResolve: async () => "203.0.113.10" });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me", "superuser");
  await seed("A", CENTRAL_A, MARK_A);
  await seed("B", CENTRAL_B, MARK_B);
});
after(async () => {
  if (app && app.settleFollowUps) await app.settleFollowUps().catch(() => {});
  if (app && app.publicApi) app.publicApi.dispatcher.close();
  if (server) server.close();
  if (stub) stub.restore();
});

// --- 1. Link verwalten ------------------------------------------------------------------------------
test("Beschränkte legen ihren Abo-Link an, sehen, erneuern und löschen ihn", async () => {
  setMode("on");
  resetScopes();
  clearFeeds();
  for (const account of ["nurA", "leer"]) {
    const none = await call("GET", "/api/ical/feed", account);
    assert.equal(none.status, 200, `${account}: ${none.text}`);
    assert.equal(none.data.exists, false);
    const made = await call("POST", "/api/ical/feed", account);
    assert.equal(made.status, 201, `${account}: ${made.text}`);
    assert.match(made.data.url, /\/api\/public\/ical\/ics_[A-Za-z0-9_-]{43}\.ics$/);
    const st = await call("GET", "/api/ical/feed", account);
    assert.equal(st.data.exists, true);
    assert.equal(st.data.hint, made.data.hint);
    const again = await call("POST", "/api/ical/feed", account);
    assert.equal(again.status, 201);
    assert.notEqual(again.data.url, made.data.url, "erneuern ersetzt den Link");
    assert.equal((await feed(keyOf(made))).status, 404, "der alte Link ist ungültig");
    assert.equal((await feed(keyOf(again))).status, 200);
    const del = await call("DELETE", "/api/ical/feed", account);
    assert.equal(del.status, 200, del.text);
    assert.deepEqual(del.data, { ok: true, revoked: true });
    assert.equal((await feed(keyOf(again))).status, 404, "widerrufen: Feed weg");
    assert.equal((await call("GET", "/api/ical/feed", account)).data.exists, false);
  }
});

test("Fremder Link nicht verwaltbar: jedes Konto sieht, erneuert und löscht nur den eigenen", async () => {
  setMode("on");
  resetScopes();
  clearFeeds();
  const alle = await call("POST", "/api/ical/feed", "unbeschraenkt");
  const mine = await call("POST", "/api/ical/feed", "nurA");
  // Kein Parameter benennt ein anderes Konto: Abfrage, Rumpf und Pfad werden ignoriert.
  const peek = await call("GET", `/api/ical/feed?username=${ACC.unbeschraenkt.username}`, "nurA");
  assert.equal(peek.data.hint, mine.data.hint, "nurA sieht den eigenen Link");
  assert.notEqual(peek.data.hint, alle.data.hint);
  const victim = await call("DELETE", `/api/ical/feed?username=${ACC.unbeschraenkt.username}`, "nurA", { username: ACC.unbeschraenkt.username });
  assert.equal(victim.status, 200);
  const rot = await call("POST", `/api/ical/feed?username=${ACC.unbeschraenkt.username}`, "leer", { username: ACC.unbeschraenkt.username });
  assert.equal(rot.status, 201);
  const rows = getDb().prepare("SELECT username FROM ical_feeds ORDER BY username").all().map((r) => r.username);
  assert.deepEqual(rows, [ACC.leer.username, ACC.unbeschraenkt.username].sort(), "Link des Unbeschränkten bleibt; nurA hat seinen gelöscht; leer hat einen neuen");
  assert.equal((await feed(keyOf(alle))).status, 200, "Link des Unbeschränkten unberührt");
  assert.equal((await feed(keyOf(mine))).status, 404);
});

test("Verwaltung meldet beschränkten Konten den Kreis (für den Hinweis in der Oberfläche)", async () => {
  setMode("on");
  resetScopes();
  assert.equal((await call("GET", "/api/ical/feed", "nurA")).data.scopeRestricted, true);
  assert.equal((await call("GET", "/api/ical/feed", "leer")).data.scopeRestricted, true);
  assert.equal((await call("GET", "/api/ical/feed", "unbeschraenkt")).data.scopeRestricted, false);
  assert.equal((await call("GET", "/api/ical/feed", "superuser")).data.scopeRestricted, false);
  setMode("off");
  assert.equal((await call("GET", "/api/ical/feed", "nurA")).data.scopeRestricted, false, "off: kein Hinweis, alles wie bisher");
  setMode("log");
  assert.equal((await call("GET", "/api/ical/feed", "nurA")).data.scopeRestricted, false, "log: Feed ungefiltert, also kein Hinweis");
  setMode("on");
});

// --- 2. Inhalt des Feeds -----------------------------------------------------------------------------
test("Feed eines beschränkten Besitzers: nur Termine bei Kunden im Kreis, nur eigene", async () => {
  setMode("on");
  resetScopes();
  clearAppts();
  clearFeeds();
  appt("A", ACC.nurA.username, 1);
  appt("B", ACC.nurA.username, 2); // eigener Termin, aber Kunde außerhalb des Kreises
  appt("A", "techniker.x", 3); // Termin einer anderen Person bei Kunde A
  appt("B", "techniker.x", 4);
  const key = keyOf(await call("POST", "/api/ical/feed", "nurA"));
  const r = await feed(key);
  assert.equal(r.status, 200);
  assert.ok(r.text.includes(MARK_A), "Termin bei A");
  assert.ok(!r.text.includes(MARK_B), "nichts von B: weder Ticket, Kunde, Ort noch Beschreibung");
  assert.equal((r.text.match(/BEGIN:VEVENT/g) || []).length, 1, "genau der eigene Termin bei A");
  assert.ok(!r.text.includes("Ticket: https://tickets.example.test/#/tickets/" + ids.B.ticket), "kein Link auf das Ticket von B");
  const leer = await feed(keyOf(await call("POST", "/api/ical/feed", "leer")));
  assert.equal(leer.status, 200);
  assert.equal((leer.text.match(/BEGIN:VEVENT/g) || []).length, 0, "leerer Kreis: leerer Kalender");
  assert.ok(leer.text.includes("BEGIN:VCALENDAR") && leer.text.includes("END:VCALENDAR"));
});

test("Feed eines unbeschränkten Besitzers bleibt unverändert: alle eigenen Termine", async () => {
  setMode("on");
  resetScopes();
  clearAppts();
  clearFeeds();
  appt("A", ACC.unbeschraenkt.username, 1);
  appt("B", ACC.unbeschraenkt.username, 2);
  appt("A", "techniker.x", 3);
  const r = await feed(keyOf(await call("POST", "/api/ical/feed", "unbeschraenkt")));
  assert.equal(r.status, 200);
  assert.ok(r.text.includes(MARK_A) && r.text.includes(MARK_B));
  assert.equal((r.text.match(/BEGIN:VEVENT/g) || []).length, 2);
});

test("Ticket wandert zu einem Kunden außerhalb des Kreises: der Termin verschwindet beim nächsten Abruf", async () => {
  setMode("on");
  resetScopes();
  clearAppts();
  clearFeeds();
  const t = await call("POST", "/api/tickets", "superuser", { customerId: ids.A.customer, title: `Wanderer ${MARK_A}`, priority: "normal", category: "Störung" });
  assert.equal(t.status, 201, t.text);
  const now = Date.now();
  getDb().prepare("INSERT INTO ticket_appointments (ticket_id, username, starts_at, ends_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(t.data.id, ACC.nurA.username, now + 3600000, now + 7200000, now, now);
  const key = keyOf(await call("POST", "/api/ical/feed", "nurA"));
  assert.ok((await feed(key)).text.includes("Wanderer"));
  getDb().prepare("UPDATE tickets SET customer_id = ? WHERE id = ?").run(ids.B.customer, t.data.id);
  const after = await feed(key);
  assert.ok(!after.text.includes("Wanderer") && !after.text.includes(MARK_B));
  getDb().prepare("DELETE FROM tickets WHERE id = ?").run(t.data.id);
});

// --- 3. Kreis frisch bei jedem Abruf ------------------------------------------------------------------
test("Kreis geändert nach dem Anlegen des Links: der nächste Abruf folgt dem neuen Kreis", async () => {
  setMode("on");
  resetScopes();
  clearAppts();
  clearFeeds();
  appt("A", ACC.nurA.username, 1);
  appt("B", ACC.nurA.username, 2);
  const key = keyOf(await call("POST", "/api/ical/feed", "nurA"));
  let r = await feed(key);
  assert.ok(r.text.includes(MARK_A) && !r.text.includes(MARK_B));
  stub.set(ACC.nurA.username, { mode: "beschraenkt", customers: [CENTRAL_B], locations: {} });
  r = await feed(key);
  assert.ok(!r.text.includes(MARK_A) && r.text.includes(MARK_B), "Kreis wechselt von A auf B");
  stub.set(ACC.nurA.username, { mode: "beschraenkt", customers: [CENTRAL_A, CENTRAL_B], locations: {} });
  r = await feed(key);
  assert.ok(r.text.includes(MARK_A) && r.text.includes(MARK_B), "Kreis erweitert");
  stub.set(ACC.nurA.username, { mode: "beschraenkt", customers: [], locations: {} });
  r = await feed(key);
  assert.equal(r.status, 200);
  assert.ok(!r.text.includes(MARK_A) && !r.text.includes(MARK_B), "Kreis geleert");
});

test("Konto nachträglich beschränkt: ein früher angelegter Link filtert ab dem nächsten Abruf", async () => {
  setMode("on");
  resetScopes();
  clearAppts();
  clearFeeds();
  appt("A", ACC.unbeschraenkt.username, 1);
  appt("B", ACC.unbeschraenkt.username, 2);
  const key = keyOf(await call("POST", "/api/ical/feed", "unbeschraenkt"));
  let r = await feed(key);
  assert.ok(r.text.includes(MARK_A) && r.text.includes(MARK_B));
  stub.set(ACC.unbeschraenkt.username, { mode: "beschraenkt", customers: [CENTRAL_A], locations: {} });
  r = await feed(key);
  assert.equal(r.status, 200);
  assert.ok(r.text.includes(MARK_A) && !r.text.includes(MARK_B), "nur noch A");
  stub.set(ACC.unbeschraenkt.username, { mode: "alle", customers: [], locations: {} });
  r = await feed(key);
  assert.ok(r.text.includes(MARK_B), "wieder unbeschränkt: wieder alles");
});

test("Gelöschtes, deaktiviertes oder ersetztes Konto: 404, nie ein Kalender", async () => {
  setMode("on");
  resetScopes();
  clearAppts();
  clearFeeds();
  appt("A", ACC.nurA.username, 1);
  appt("A", ACC.unbeschraenkt.username, 1);
  const kNur = keyOf(await call("POST", "/api/ical/feed", "nurA"));
  const kAlle = keyOf(await call("POST", "/api/ical/feed", "unbeschraenkt"));
  const both = (state) => { ownerState[ACC.nurA.username] = state; ownerState[ACC.unbeschraenkt.username] = state; };
  both("inactive");
  assert.equal((await feed(kNur)).status, 404, "beschränkt, inactive");
  assert.equal((await feed(kAlle)).status, 404, "unbeschränkt, inactive");
  both(undefined);
  assert.equal((await feed(kNur)).status, 200, "Konto wieder aktiv: Feed wieder da (deaktiviert ist nicht endgültig)");
  both("replaced");
  assert.equal((await feed(kNur)).status, 404, "beschränkt, replaced");
  assert.equal((await feed(kAlle)).status, 404, "unbeschränkt, replaced");
  both(undefined);
  assert.equal((await feed(kNur)).status, 404, "ersetzt: der Link ist endgültig entfernt");
});

test("Konto unbekannt (settings kann das Konto gerade nicht prüfen): leerer Kalender, nie mehr", async () => {
  setMode("on");
  resetScopes();
  clearAppts();
  clearFeeds();
  appt("A", ACC.nurA.username, 1);
  appt("B", ACC.nurA.username, 2);
  const key = keyOf(await call("POST", "/api/ical/feed", "nurA"));
  ownerState[ACC.nurA.username] = "unknown";
  const r = await feed(key);
  assert.ok(r.status === 404 || r.status === 200, String(r.status));
  assert.ok(!r.text.includes(MARK_A) && !r.text.includes(MARK_B), "kein Kunde im Feed");
  delete ownerState[ACC.nurA.username];
});

test("Rechteauskunft fehlt oder ist ungültig (scopeFallback): kein Termin mit Kunde", async () => {
  setMode("on");
  resetScopes();
  clearAppts();
  clearFeeds();
  appt("A", ACC.nurA.username, 1);
  appt("B", ACC.nurA.username, 2);
  const key = keyOf(await call("POST", "/api/ical/feed", "nurA"));
  assert.ok((await feed(key)).text.includes(MARK_A));
  stub.set(ACC.nurA.username, undefined); // settings antwortet ohne Kundenkreis → „beschränkt, leer"
  let r = await feed(key);
  assert.ok(!r.text.includes(MARK_A) && !r.text.includes(MARK_B), "Feld fehlt");
  stub.set(ACC.nurA.username, { mode: "kaputt" });
  r = await feed(key);
  assert.ok(!r.text.includes(MARK_A) && !r.text.includes(MARK_B), "Feld ungültig");
});

test("settings nicht erreichbar: weder A noch B im Feed, auch ohne Zwischenspeicher", async () => {
  setMode("on");
  resetScopes();
  clearAppts();
  clearFeeds();
  appt("A", ACC.nurA.username, 1);
  appt("B", ACC.nurA.username, 2);
  appt("A", ACC.unbeschraenkt.username, 1);
  const key = keyOf(await call("POST", "/api/ical/feed", "nurA"));
  const keyAll = keyOf(await call("POST", "/api/ical/feed", "unbeschraenkt"));
  const real = globalThis.fetch;
  perms.clearCache();
  globalThis.fetch = async (url, init) => {
    if (/\/api\/internal\/(permissions|user-security)/.test(String(url && url.url ? url.url : url))) throw new Error("settings down");
    return real(url, init);
  };
  try {
    for (const k of [key, keyAll]) {
      const r = await feed(k);
      assert.ok(r.status === 404 || r.status === 200, String(r.status));
      assert.ok(!r.text.includes(MARK_A) && !r.text.includes(MARK_B), `Ausfall: kein Kunde im Feed (${r.status})`);
    }
  } finally {
    globalThis.fetch = real;
    perms.clearCache();
  }
});

// --- 4. Schalter -------------------------------------------------------------------------------------
test("Schalter: off wie bisher, log nur melden, on durchsetzen", async () => {
  resetScopes();
  clearAppts();
  clearFeeds();
  appt("A", ACC.nurA.username, 1);
  appt("B", ACC.nurA.username, 2);
  const warn = console.warn;
  const warnings = [];
  console.warn = (...a) => { warnings.push(a.join(" ")); };
  try {
    setMode("off");
    const key = keyOf(await call("POST", "/api/ical/feed", "nurA"));
    let r = await feed(key);
    assert.ok(r.text.includes(MARK_A) && r.text.includes(MARK_B), "off: ungefiltert wie bisher");
    setMode("log");
    warnings.length = 0;
    r = await feed(key);
    assert.ok(r.text.includes(MARK_A) && r.text.includes(MARK_B), "log: nichts verweigert");
    assert.ok(warnings.some((w) => /stack-scope\[tickets\].*würde verweigern/.test(w)), `log: meldet, was bei on gefiltert würde (${warnings.join(" | ")})`);
    setMode("on");
    r = await feed(key);
    assert.ok(r.text.includes(MARK_A) && !r.text.includes(MARK_B), "on: gefiltert");
  } finally {
    console.warn = warn;
    setMode("on");
  }
});

test("Schalter off: Konto deaktiviert ändert nichts am Verhalten wie bisher (Feed bleibt, keine zusätzliche Prüfung)", async () => {
  resetScopes();
  clearAppts();
  clearFeeds();
  appt("A", ACC.unbeschraenkt.username, 1);
  setMode("off");
  try {
    const key = keyOf(await call("POST", "/api/ical/feed", "unbeschraenkt"));
    ownerState[ACC.unbeschraenkt.username] = "inactive";
    const r = await feed(key);
    assert.equal(r.status, 200, "off: wie vor dem Kundenkreis");
    assert.ok(r.text.includes(MARK_A));
  } finally {
    delete ownerState[ACC.unbeschraenkt.username];
    setMode("on");
  }
});

// --- 5. scope-map ------------------------------------------------------------------------------------
test("scope-map: Link-Verwaltung ist persönlich, der Feed öffentlich (Token)", () => {
  const guard = app.scopeGuard;
  for (const method of ["GET", "POST", "DELETE"]) {
    const hit = guard.classify(method, "/api/ical/feed");
    assert.ok(hit, `${method} /api/ical/feed fehlt in der scope-map`);
    assert.equal(hit.cls, "persoenlich", method);
  }
  assert.equal(guard.classify("GET", "/api/public/ical/ics_x.ics").cls, "oeffentlich");
  assert.ok(ICAL.KEY_RE.test(ICAL.newKey()));
});

// --- 6. Oberfläche -----------------------------------------------------------------------------------
test("Dialog „Kalender abonnieren“: Hinweis nur für Beschränkte, Knopf für alle sichtbar", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "public", "dispatch.js"), "utf8");
  assert.match(src, /st\.scopeRestricted \?[^\n]*nur deine Termine bei diesen Kunden/, "Satz hängt an scopeRestricted");
  assert.ok(/id="disp-feed"/.test(src), "Knopf vorhanden");
  const before = src.slice(0, src.indexOf('id="disp-feed"'));
  assert.ok(!/scopeRestricted|restricted/.test(before.slice(-400)), "Knopf selbst ist nicht an den Kreis gebunden");
});

// --- 7. Bindung an die Authentik-uid (Review Nr. 1) ---------------------------------------------------
const legacyLink = (account) => ICAL.createFeed(getDb(), ACC[account].username, Date.now()); // wie vor der Migration: ohne uid

test("Link trägt die uid des Besitzers; Besitzer unverändert: Feed geht weiter", async () => {
  setMode("on");
  resetScopes();
  clearAppts();
  clearFeeds();
  appt("A", ACC.nurA.username, 1);
  const made = await call("POST", "/api/ical/feed", "nurA");
  const row = getDb().prepare("SELECT owner_uid FROM ical_feeds WHERE username = ?").get(ACC.nurA.username);
  assert.equal(row.owner_uid, UIDS[ACC.nurA.username], "uid beim Anlegen gespeichert");
  for (let i = 0; i < 3; i++) assert.ok((await feed(keyOf(made))).text.includes(MARK_A), "Besitzer unverändert");
  const st = await call("GET", "/api/ical/feed", "nurA");
  assert.equal(st.data.exists, true);
  assert.equal(st.data.bound, true);
  const again = await call("POST", "/api/ical/feed", "nurA");
  assert.equal(getDb().prepare("SELECT owner_uid FROM ical_feeds WHERE username = ?").get(ACC.nurA.username).owner_uid, UIDS[ACC.nurA.username], "Erneuern behält die Bindung");
  assert.ok((await feed(keyOf(again))).text.includes(MARK_A));
});

test("Name neu vergeben: die alte Person bekommt 404, die neue sieht keinen fremden Link", async () => {
  setMode("on");
  resetScopes();
  clearAppts();
  clearFeeds();
  appt("A", ACC.nurA.username, 1);
  appt("B", ACC.unbeschraenkt.username, 1);
  const kNur = keyOf(await call("POST", "/api/ical/feed", "nurA"));
  const kAlle = keyOf(await call("POST", "/api/ical/feed", "unbeschraenkt"));
  uidNow[ACC.nurA.username] = "uid-neue-person-0000"; // neue Person trägt jetzt den Namen
  uidNow[ACC.unbeschraenkt.username] = "uid-neue-person-1111";
  const neueNur = { ...userHdr("nurA"), "X-Authentik-Uid": "uid-neue-person-0000" };
  const st = await fetch(base + "/api/ical/feed", { headers: neueNur }).then((r) => r.json());
  assert.equal(st.exists, false, "die neue Person sieht „Abo aktiv“ nicht");
  for (const k of [kNur, kAlle]) {
    const r = await feed(k);
    assert.equal(r.status, 404);
    assert.ok(!r.text.includes(MARK_A) && !r.text.includes(MARK_B));
  }
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM ical_feeds").get().n, 0, "toter Link wird entfernt");
  // Die neue Person legt ihren eigenen Link an: gebunden an ihre uid, funktioniert.
  const made = await fetch(base + "/api/ical/feed", { method: "POST", headers: neueNur }).then((r) => r.json());
  assert.equal(getDb().prepare("SELECT owner_uid FROM ical_feeds").get().owner_uid, "uid-neue-person-0000");
  assert.ok((await feed(made.url.split("/").pop().replace(/\.ics$/, ""))).text.includes(MARK_A));
});

test("Name neu vergeben, Schalter: log meldet nur und liefert wie bisher, off wie bisher", async () => {
  resetScopes();
  clearAppts();
  clearFeeds();
  appt("A", ACC.nurA.username, 1);
  const warn = console.warn;
  const warnings = [];
  console.warn = (...a) => { warnings.push(a.join(" ")); };
  try {
    setMode("on");
    const key = keyOf(await call("POST", "/api/ical/feed", "nurA"));
    uidNow[ACC.nurA.username] = "uid-neue-person-0000";
    setMode("off");
    assert.equal((await feed(key)).status, 200, "off: wie bisher");
    setMode("log");
    warnings.length = 0;
    const r = await feed(key);
    assert.equal(r.status, 200, "log: nichts verweigert");
    assert.ok(r.text.includes(MARK_A));
    assert.ok(warnings.some((w) => /würde verweigern \(konto-replaced\)/.test(w)), warnings.join(" | "));
    assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM ical_feeds").get().n, 1, "log/off löschen nichts");
    setMode("on");
    assert.equal((await feed(key)).status, 404, "on: durchgesetzt");
  } finally {
    console.warn = warn;
    delete uidNow[ACC.nurA.username];
    setMode("on");
  }
});

test("Altlink ohne uid: bei on kein Termin mit Kunde, nur ein Hinweis; Erneuern durch den Besitzer bindet", async () => {
  setMode("on");
  resetScopes();
  clearAppts();
  clearFeeds();
  appt("A", ACC.nurA.username, 1);
  appt("A", ACC.unbeschraenkt.username, 1);
  appt("B", ACC.unbeschraenkt.username, 2);
  for (const account of ["nurA", "unbeschraenkt"]) {
    const key = legacyLink(account);
    const r = await feed(key);
    assert.equal(r.status, 200);
    assert.ok(!r.text.includes(MARK_A) && !r.text.includes(MARK_B), `${account}: kein Kunde`);
    assert.equal((r.text.match(/BEGIN:VEVENT/g) || []).length, 1, "ein Hinweis-Termin");
    assert.ok(r.text.includes("Kalender-Abo bitte neu erzeugen"));
    const st = await call("GET", "/api/ical/feed", account);
    assert.equal(st.data.exists, true);
    assert.equal(st.data.bound, false, "Dialog kann den Altlink erkennen");
    // Nur Erneuern bindet: der Besitzer legt (mit seiner Sitzung) einen neuen Link an.
    const made = await call("POST", "/api/ical/feed", account);
    assert.equal((await feed(key)).status, 404, "Altlink ungültig");
    const fresh = await feed(keyOf(made));
    assert.ok(fresh.text.includes(MARK_A), `${account}: neuer Link liefert`);
    assert.ok(!fresh.text.includes("bitte neu erzeugen"));
  }
});

test("Altlink ohne uid und Schalter: off wie bisher, log nur melden", async () => {
  resetScopes();
  clearAppts();
  clearFeeds();
  appt("A", ACC.unbeschraenkt.username, 1);
  const key = legacyLink("unbeschraenkt");
  const warn = console.warn;
  const warnings = [];
  console.warn = (...a) => { warnings.push(a.join(" ")); };
  try {
    setMode("off");
    assert.ok((await feed(key)).text.includes(MARK_A), "off: wie bisher");
    setMode("log");
    warnings.length = 0;
    const r = await feed(key);
    assert.ok(r.text.includes(MARK_A), "log: liefert");
    assert.ok(warnings.some((w) => /würde verweigern \(link-ohne-kennung\)/.test(w)), warnings.join(" | "));
    setMode("on");
    assert.ok(!(await feed(key)).text.includes(MARK_A), "on: keine Termine mit Kunde");
  } finally {
    console.warn = warn;
    setMode("on");
  }
});

test("Link mit uid, settings liefert aber keine uid für das Konto: nicht verifizierbar, leer", async () => {
  setMode("on");
  resetScopes();
  clearAppts();
  clearFeeds();
  appt("A", ACC.nurA.username, 1);
  const key = keyOf(await call("POST", "/api/ical/feed", "nurA"));
  uidNow[ACC.nurA.username] = null;
  const r = await feed(key);
  assert.equal(r.status, 200);
  assert.ok(!r.text.includes(MARK_A), "nie auf Verdacht ausliefern");
  delete uidNow[ACC.nurA.username];
  assert.ok((await feed(key)).text.includes(MARK_A));
});
