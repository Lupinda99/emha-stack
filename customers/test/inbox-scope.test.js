// Glocke (Posteingang) hält den Kundenkreis ein (Durchklick Phase O, Befund O5, 2026-12-08):
// - settings gibt beim Füllen `customerId` mit (zentrale Kennung oder ausdrücklich null); die Zeile
//   merkt sich mit `scoped = 1`, dass sie nach diesem Vertrag geschrieben wurde. Fehlt der Schlüssel
//   (alte settings-Version), bleibt `scoped = 0`.
// - Lesen (Liste, Zähler, /bell, Zahl nach /inbox/read): beschränkte Konten bei „on" sehen nur
//   `scoped = 1` UND (ohne Kunden ODER Kunde im Kreis). Alte Zeilen (`scoped = 0`) sind für sie
//   unsichtbar. Unbeschränkte sehen alles; bei „log" wird nie gefiltert, nur gemeldet.
// - Migration: zwei Spalten an inbox_items, läuft zweimal ohne Fehler, alte Zeilen bleiben.
require("@emha/stack-core/service-auth-testkit").install("customers");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const kit = require("@emha/stack-core/scope-testkit");
const { setup, listen } = require("./helper");

setup("customers-inbox-scope-");
process.env.DOMAIN = "beispiel.test";
process.env.CONSOLE_PROXY_SECRET = "console-geheim";
const { createApp } = require("../server");
const { getDb, openDb, migrate } = require("../lib/db");
const inbox = require("../lib/console/inbox");

const SETTINGS_ORIGIN = require("@emha/stack-core/service-auth-testkit").headers("settings", "customers");
const MODS = ["tool-tickets", "tool-customers"];
const ACC = {
  nurA: { username: kit.ACCOUNTS.nurA.username, groups: MODS },
  alle: { username: kit.ACCOUNTS.unbeschraenkt.username, groups: MODS },
  root: { username: kit.ACCOUNTS.superuser.username, groups: ["admins", ...MODS] },
};
const fakeFetch = async () => new Response(JSON.stringify({ items: [], results: [], groups: [] }), { headers: { "content-type": "application/json" } });

let server;
let base;
let stub;
const C = {};

async function http(method, url, account, { body, headers = {} } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: {
      "X-Internal-Auth": "test",
      "X-Console-Auth": "console-geheim",
      ...(account ? kit.headersFor(ACC[account]) : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* kein JSON */ }
  return { status: res.status, data };
}
const pushRaw = (body) => http("POST", "/api/internal/inbox", null, { headers: SETTINGS_ORIGIN, body });
const msg = (title, extra = {}) => ({ app: "tickets", event: "tickets.assigned", label: "Ticket mir zugewiesen", title, users: [ACC.nurA.username, ACC.alle.username], ...extra });
const titles = (r) => r.data.items.map((i) => i.title).sort();

before(async () => {
  stub = kit.settingsStub({ app: "customers", centralA: "00000000-0000-4000-8000-000000000000" });
  server = await listen(createApp({ fetch: fakeFetch, consoleTimeoutMs: 2000 }));
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.SCOPE_ENFORCE = "off";
  for (const [k, name] of [["A", "Alpha Inbox GmbH"], ["B", "Beta Inbox GmbH"]]) {
    const r = await http("POST", "/api/customers", "root", { body: { name } });
    assert.ok(r.status < 300, JSON.stringify(r.data));
    C[k] = r.data.customer;
  }
  stub.set(ACC.nurA.username, { mode: "beschraenkt", customers: [C.A.id], locations: {} });
});
after(() => {
  stub.restore();
  server.close();
  delete process.env.SCOPE_ENFORCE;
});

// --- Speichern -----------------------------------------------------------------------------------
test("POST /api/internal/inbox: customerId gespeichert, scoped nur mit Schlüssel (auch null), ungültig → 400", async () => {
  for (const bad of [42, "", "mit leerzeichen", "x'); DROP TABLE inbox_items; --", "-führt", ["a"], { id: "a" }, true, "a".repeat(129)]) {
    const r = await pushRaw(msg("Ungültig", { customerId: bad }));
    assert.equal(r.status, 400, `customerId ${JSON.stringify(bad).slice(0, 40)}`);
  }
  assert.equal((await pushRaw(msg("Meldung A", { customerId: C.A.id }))).data.inserted, 2);
  assert.equal((await pushRaw(msg("Meldung B", { customerId: C.B.id }))).data.inserted, 2);
  assert.equal((await pushRaw(msg("Meldung ohne Kunden", { customerId: null }))).data.inserted, 2);
  assert.equal((await pushRaw(msg("Alte Meldung"))).data.inserted, 2, "alte settings-Version ohne Schlüssel wird weiter angenommen");

  const rows = getDb().prepare("SELECT title, customer_id, scoped FROM inbox_items WHERE username = ? ORDER BY id").all(ACC.nurA.username);
  assert.deepEqual(rows.map((r) => ({ ...r })), [
    { title: "Meldung A", customer_id: C.A.id, scoped: 1 },
    { title: "Meldung B", customer_id: C.B.id, scoped: 1 },
    { title: "Meldung ohne Kunden", customer_id: null, scoped: 1 },
    { title: "Alte Meldung", customer_id: null, scoped: 0 },
  ]);
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM inbox_items WHERE title = 'Ungültig'").get().n, 0);
});

// --- Lesen ---------------------------------------------------------------------------------------
const ALL4 = ["Alte Meldung", "Meldung A", "Meldung B", "Meldung ohne Kunden"];

test("on: beschränktes Konto sieht nur eigenen Kunden und Meldungen ohne Kunden; Zähler, /bell gefiltert", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const r = await http("GET", "/api/console/inbox", "nurA");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(titles(r), ["Meldung A", "Meldung ohne Kunden"], "Kunde B und alte Zeilen unsichtbar");
  assert.equal(r.data.unread, 2);
  const bell = await http("GET", "/api/console/bell", "nurA");
  assert.equal(bell.data.unread, 2);
});

test("on: unbeschränktes Konto und Superuser sehen alles", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const r = await http("GET", "/api/console/inbox", "alle");
  assert.deepEqual(titles(r), ALL4);
  assert.equal(r.data.unread, 4);
  assert.equal((await http("GET", "/api/console/bell", "alle")).data.unread, 4);
});

test("on: Seite `before` filtert ebenfalls", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const first = await http("GET", "/api/console/inbox?limit=1", "nurA");
  assert.deepEqual(first.data.items.map((i) => i.title), ["Meldung ohne Kunden"]);
  assert.equal(first.data.hasMore, true);
  const second = await http("GET", `/api/console/inbox?limit=1&before=${first.data.items[0].id}`, "nurA");
  assert.deepEqual(second.data.items.map((i) => i.title), ["Meldung A"], "Meldung B liegt dazwischen und bleibt verborgen");
  assert.equal(second.data.hasMore, false, "die alte Zeile und B zählen nicht als weitere Seite");
});

test("log: nie gefiltert, aber „würde verweigern“ gemeldet; off: alles", async () => {
  process.env.SCOPE_ENFORCE = "log";
  const warned = [];
  const orig = console.warn;
  console.warn = (...a) => { warned.push(a.join(" ")); };
  let r;
  try {
    r = await http("GET", "/api/console/inbox", "nurA");
  } finally {
    console.warn = orig;
  }
  assert.deepEqual(titles(r), ALL4);
  assert.equal(r.data.unread, 4);
  assert.ok(warned.some((w) => /stack-scope\[customers\]: würde verweigern \(log-sql\) GET \/api\/console\/inbox/.test(w)), warned.join("\n"));

  process.env.SCOPE_ENFORCE = "off";
  const off = await http("GET", "/api/console/inbox", "nurA");
  assert.deepEqual(titles(off), ALL4);
});

// Review vor Ausrollen 3, Befund 3: `changed` verriet einem beschränkten Konto, ob es eine für es
// unsichtbare Meldung mit dieser ID gibt (und mit all:true ihre Anzahl), und markierte sie als gelesen.
test("on: /inbox/read trifft nur sichtbare Zeilen, unsichtbare bleiben ungelesen und ungezählt", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const db = getDb();
  const unreadHidden = () => db.prepare("SELECT COUNT(*) AS n FROM inbox_items WHERE username = ? AND read_at IS NULL AND (title = 'Meldung B' OR scoped = 0)").get(ACC.nurA.username).n;
  const hiddenBefore = unreadHidden();
  assert.equal(hiddenBefore, 2, "Meldung zu B und die alte Zeile ohne Vertrag");
  const idB = db.prepare("SELECT id FROM inbox_items WHERE username = ? AND title = 'Meldung B'").get(ACC.nurA.username).id;
  const one = await http("POST", "/api/console/inbox/read", "nurA", { body: { ids: [idB] } });
  assert.equal(one.status, 200);
  assert.equal(one.data.changed, 0, "eine unsichtbare Zeile antwortet wie eine unbekannte ID");
  const unknown = await http("POST", "/api/console/inbox/read", "nurA", { body: { ids: [999998] } });
  assert.deepEqual(one.data, unknown.data, "fremd und unbekannt nicht unterscheidbar");
  assert.equal(one.data.unread, 2, "B war nie gezählt");
  const all = await http("POST", "/api/console/inbox/read", "nurA", { body: { all: true } });
  assert.equal(all.data.changed, 2, "nur A und die Meldung ohne Kunden");
  assert.equal(all.data.unread, 0);
  assert.equal(unreadHidden(), hiddenBefore, "unsichtbare Zeilen bleiben ungelesen (erscheinen nach Erweiterung des Kreises als neu)");
  // Ein neuer Eintrag zu B zählt für das beschränkte Konto nicht.
  await pushRaw(msg("Meldung B2", { customerId: C.B.id }));
  const after = await http("POST", "/api/console/inbox/read", "nurA", { body: { ids: [999999] } });
  assert.equal(after.data.unread, 0);
  assert.equal((await http("GET", "/api/console/bell", "alle")).data.unread, 5, "das unbeschränkte Konto hat noch alles ungelesen");
});

// --- Direkte Aufrufe ohne Kreis (interne Aufrufer, alte Tests) ------------------------------------
test("inbox.list/unreadCount ohne scope filtern nicht (wie bisher)", () => {
  const db = getDb();
  assert.equal(inbox.list(db, ACC.nurA.username, { apps: ["tickets"] }).items.length, 5);
  assert.equal(inbox.unreadCount(db, ACC.alle.username, { apps: ["tickets"] }), 5);
});

// --- Migration -----------------------------------------------------------------------------------
test("Migration inbox_customer: läuft zweimal ohne Fehler, alte Zeilen bleiben (scoped 0, ohne Kunden)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "customers-inbox-mig-"));
  const db = openDb(path.join(dir, "customers.sqlite"));
  try {
    migrate(db);
    const name = db.prepare("SELECT name FROM stack_migrations WHERE name LIKE '%inbox_customer%'").get();
    assert.ok(name, "Migration ist gebucht");
    // Stand vor der Migration nachstellen: Spalten weg, Buchung weg, eine alte Zeile.
    db.exec("ALTER TABLE inbox_items DROP COLUMN scoped; ALTER TABLE inbox_items DROP COLUMN customer_id;");
    db.prepare("DELETE FROM stack_migrations WHERE name = ?").run(name.name);
    db.prepare("INSERT INTO inbox_items (username, app, event, title, created_at) VALUES ('alt', 'tickets', 'tickets.assigned', 'Vorher', ?)").run(Date.now());
    migrate(db);
    migrate(db);
    const cols = db.prepare("PRAGMA table_info(inbox_items)").all();
    const byName = Object.fromEntries(cols.map((c) => [c.name, c]));
    assert.equal(byName.customer_id.type, "TEXT");
    assert.equal(byName.customer_id.notnull, 0);
    assert.equal(byName.scoped.type, "INTEGER");
    assert.equal(byName.scoped.notnull, 1);
    assert.equal(String(byName.scoped.dflt_value), "0");
    const row = db.prepare("SELECT title, customer_id, scoped FROM inbox_items WHERE username = 'alt'").get();
    assert.deepEqual({ ...row }, { title: "Vorher", customer_id: null, scoped: 0 });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM stack_migrations WHERE name = ?").get(name.name).n, 1);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
