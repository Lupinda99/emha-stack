// P14 chat-kanaele: Ablage (Verschlüsselung Hin/Rück, nie im Klartext), Prüfung, Vorgaben, Zustelllogik
// (Ereignis- und Kundenfilter, Dedupe je Kanal), Backoff, Abschaltung nach drei Fehlschlägen,
// Testnachricht, Wiederaktivierung.
"use strict";
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const H = require("./helper");

const dir = H.setup("settings-chat-core-");
const { openDb } = require("../lib/db");
const secrets = require("../lib/secrets");
const C = require("../lib/chat");

const URL_A = "https://hooks.slack.test/services/T000/B000/SECRETTOKENAAA";
const URL_B = "https://example.webhook.test/webhookb2/SECRETTOKENBBB";
const URL_C = "https://chat.beispiel.test/hooks/SECRETTOKENCCC";
const URL_D = "https://flow.beispiel.test/workflows/SECRETTOKENDDD?sig=zzz";

let n = 0;
function fresh(opts = {}) {
  n += 1;
  const db = openDb(path.join(dir, `core-${n}.sqlite`));
  const calls = [];
  const queue = [];
  const disabled = [];
  let script = opts.script || (() => ({ ok: true, status: 200, host: "x.test" }));
  const chat = C.createChat({
    db,
    sender: async (url, body) => {
      calls.push({ url, body: JSON.parse(body) });
      const r = script({ url, body: JSON.parse(body), index: calls.length });
      return { host: new URL(url).host, ...r };
    },
    schedule: (fn, ms) => { queue.push({ fn, ms }); },
    now: opts.now || (() => Date.UTC(2026, 9, 1, 12, 0, 0)),
    brand: () => "Beispiel-Stack",
    onDisabled: async (info) => { disabled.push(info); },
  });
  return { db, chat, calls, queue, disabled, setScript: (f) => { script = f; } };
}

const valid = (extra = {}) => ({ name: "Alarme", kind: "slack", url: URL_A, events: ["tickets.sla_breached", "status.outage"], customers: [], ...extra });
const note = (extra = {}) => ({ app: "tickets", event: "tickets.sla_breached", subject: "[T-1] SLA gerissen", text: "Reaktionszeit überschritten.", url: "https://tickets.example.test/#/t/1", customerId: "c-100", customerName: "Musterbau", dedupeKey: null, ...extra });

// --- Prüfung (ablehnender Schritt vor dem Speichern) ---------------------------------------------------
test("validate: gültige Eingabe wird bereinigt (Name, Ereignisse ohne Doppelte, Kunden)", () => {
  const v = C.validateChannel({ name: "  Alarme   Nacht ", kind: "teams", url: URL_B, events: ["status.outage", "status.outage", "tickets.sla_breached"], customers: [{ id: "c-1", name: "A" }, { id: "c-1", name: "A2" }] });
  assert.deepEqual(v.value, { name: "Alarme Nacht", kind: "teams", url: URL_B, events: ["status.outage", "tickets.sla_breached"], customers: [{ id: "c-1", name: "A" }] });
});

test("validate: lehnt ab — Name, Art, Adresse, Ereignisse, Kunden", () => {
  const bad = (body, field, re) => {
    const v = C.validateChannel({ ...valid(), ...body });
    assert.ok(v.errors && v.errors[field], `${field}: ${JSON.stringify(body)}`);
    if (re) assert.match(v.errors[field], re);
  };
  bad({ name: "" }, "name", /Name/);
  bad({ name: "x".repeat(81) }, "name", /80/);
  bad({ kind: "irc" }, "kind");
  bad({ kind: undefined }, "kind");
  bad({ url: "http://hooks.example.test/x" }, "url", /https/);
  bad({ url: "https://127.0.0.1/x" }, "url", /private/);
  bad({ url: "https://localhost/x" }, "url");
  bad({ url: "" }, "url", /erforderlich/);
  // Ohne Ereignis ist ein Kanal reines Ziel für App-Regeln (Welle 2 Vereinfachung).
  assert.deepEqual(C.validateChannel({ ...valid(), events: [] }).value.events, []);
  bad({ kind: "email", url: "keine-adresse" }, "url", /E-Mail/);
  bad({ events: "x" }, "events");
  bad({ events: ["tickets.gibts_nicht"] }, "events", /Unbekannt/);
  bad({ events: ["settings.chat_channel_test"] }, "events", /Unbekannt/);
  bad({ customers: "x" }, "customers");
  bad({ customers: [{ id: "a b", name: "x" }] }, "customers");
  bad({ customers: Array.from({ length: 51 }, (_, i) => ({ id: `c${i}`, name: "x" })) }, "customers", /50/);
});

test("validate: beim Ändern darf die Adresse fehlen (bleibt) — beim Anlegen nicht; Art bleibt erhalten", () => {
  const existing = { name: "Alt", kind: "mattermost" };
  const v = C.validateChannel({ name: "Neu", events: ["status.outage"], customers: [] }, { existing });
  assert.equal(v.errors, undefined, JSON.stringify(v.errors));
  assert.equal(v.value.url, undefined);
  assert.equal(v.value.kind, "mattermost");
  assert.ok(C.validateChannel({ name: "Neu", kind: "slack", events: ["status.outage"] }).errors.url);
});

// --- Ablage und Verschlüsselung -----------------------------------------------------------------------------
test("create: Adresse verschlüsselt (v2, AAD je Kanal), nie im Klartext in der Datenbank; Hinweis nur Host", () => {
  const { db, chat } = fresh();
  const pub = chat.create(C.validateChannel(valid()).value, "a.schmidt");
  const row = db.prepare("SELECT * FROM chat_channels WHERE id = ?").get(pub.id);
  assert.match(row.url_enc, /^v2:[0-9a-f]{8}:/);
  const dump = JSON.stringify(db.prepare("SELECT * FROM chat_channels").all());
  assert.doesNotMatch(dump, /SECRETTOKENAAA|services\/T000/);
  assert.equal(row.url_hint, "hooks.slack.test");
  assert.equal(secrets.open(row.url_enc, C.aadOf(pub.id)), URL_A, "Rückweg: entschlüsselt ergibt die Adresse");
  assert.throws(() => secrets.open(row.url_enc, "chat_channels.url:anderer-kanal"), /Entschlüsselung/);
  assert.deepEqual(pub.url, { set: true, hint: "hooks.slack.test", readable: true });
  assert.doesNotMatch(JSON.stringify(pub), /SECRETTOKENAAA|services/);
  assert.equal(pub.createdBy, "a.schmidt");
  assert.equal(pub.state, "aktiv");
});

test("Chiffrat eines Kanals in einen anderen kopiert: nicht lesbar, Zustellung scheitert dauerhaft ohne Versand", async () => {
  const { db, chat, calls } = fresh();
  const a = chat.create(C.validateChannel(valid({ name: "A" })).value, "x");
  const b = chat.create(C.validateChannel(valid({ name: "B", url: URL_B })).value, "x");
  const encA = db.prepare("SELECT url_enc FROM chat_channels WHERE id = ?").get(a.id).url_enc;
  db.prepare("UPDATE chat_channels SET url_enc = ? WHERE id = ?").run(encA, b.id);
  assert.equal(chat.get(b.id).url.readable, false);
  const r = await chat.dispatch(note());
  assert.equal(calls.length, 1, "nur A wurde zugestellt");
  assert.equal(calls[0].url, URL_A);
  assert.match(chat.get(b.id).lastError, /nicht lesbar/);
});

test("create ohne Schlüssel: Fehler NO_KEY, nichts gespeichert", () => {
  const { db, chat } = fresh();
  const saved = process.env.SETTINGS_ENCRYPTION_KEY;
  delete process.env.SETTINGS_ENCRYPTION_KEY;
  try {
    assert.throws(() => chat.create(C.validateChannel(valid()).value, "x"), (e) => e.code === "NO_KEY");
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM chat_channels").get().c, 0);
  } finally {
    process.env.SETTINGS_ENCRYPTION_KEY = saved;
  }
});

test("Inventur und Umschlüsselung (secrets.js) kennen die Kanal-Adressen", () => {
  const { db, chat } = fresh();
  const pub = chat.create(C.validateChannel(valid()).value, "x");
  const inv = secrets.inventory(db);
  assert.equal(inv.stores.chat.total, 1);
  assert.equal(inv.stores.chat.active, 1);
  const K2 = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
  const ring = secrets.keyring({ SETTINGS_ENCRYPTION_KEY: K2, SETTINGS_ENCRYPTION_KEYS_RETIRED: H.KEY });
  const r = secrets.rekeyAll(db, { ring });
  assert.equal(r.rekeyed, 1);
  assert.equal(r.failed, 0);
  const row = db.prepare("SELECT url_enc FROM chat_channels WHERE id = ?").get(pub.id);
  assert.equal(secrets.open(row.url_enc, C.aadOf(pub.id), ring), URL_A);
  assert.ok(secrets.dropUnreadable(db, { ring }).length === 0);
});

test("update: leere Adresse behält die alte, neue Adresse ersetzt sie und setzt die Fehlerzähler zurück", () => {
  const { db, chat } = fresh();
  const pub = chat.create(C.validateChannel(valid()).value, "x");
  db.prepare("UPDATE chat_channels SET fail_count = 2, last_error = 'HTTP 500' WHERE id = ?").run(pub.id);
  const keep = chat.update(pub.id, C.validateChannel({ name: "Umbenannt", events: ["status.outage"], customers: [{ id: "c-9", name: "Neunmal" }] }, { existing: pub }).value, "y");
  assert.equal(keep.name, "Umbenannt");
  assert.deepEqual(keep.events, ["status.outage"]);
  assert.deepEqual(keep.customers, [{ id: "c-9", name: "Neunmal" }]);
  assert.equal(keep.failCount, 2, "ohne neue Adresse bleibt der Zustand");
  assert.equal(secrets.open(db.prepare("SELECT url_enc FROM chat_channels WHERE id = ?").get(pub.id).url_enc, C.aadOf(pub.id)), URL_A);
  const next = chat.update(pub.id, C.validateChannel({ name: "Umbenannt", events: ["status.outage"], url: URL_B, customers: [] }, { existing: pub }).value, "y");
  assert.equal(next.failCount, 0);
  assert.equal(next.lastError, null);
  assert.equal(next.url.hint, "example.webhook.test");
  assert.equal(secrets.open(db.prepare("SELECT url_enc FROM chat_channels WHERE id = ?").get(pub.id).url_enc, C.aadOf(pub.id)), URL_B);
  assert.equal(chat.update("gibt-es-nicht", { name: "x", events: [], customers: [] }, "y"), null);
});

test("remove löscht; list/get liefern nie die Adresse", () => {
  const { chat } = fresh();
  const a = chat.create(C.validateChannel(valid({ name: "A" })).value, "x");
  chat.create(C.validateChannel(valid({ name: "B", url: URL_B })).value, "x");
  assert.equal(chat.list().length, 2);
  assert.doesNotMatch(JSON.stringify(chat.list()), /SECRETTOKEN|webhookb2|services/);
  assert.equal(chat.remove(a.id), true);
  assert.equal(chat.remove(a.id), false);
  assert.equal(chat.get(a.id), null);
  assert.equal(chat.list().length, 1);
});

// --- Vorgaben ---------------------------------------------------------------------------------------------
test("Vorgaben je Ereignis: aus für alle außer status.outage, tickets.sla_breached, doku.rmm_alert; änderbar", () => {
  const { chat } = fresh();
  const d = chat.defaults();
  const on = Object.entries(d).filter(([, v]) => v).map(([k]) => k).sort();
  assert.deepEqual(on, ["doku.rmm_alert", "status.outage", "tickets.sla_breached"]);
  assert.ok(!("settings.chat_channel_test" in d), "Testereignis ist nie wählbar");
  assert.ok("settings.chat_channel_disabled" in d);
  assert.equal(d["tickets.assigned"], false);
  chat.setDefaults({ "tickets.assigned": true, "status.outage": false }, "a.schmidt");
  const d2 = chat.defaults();
  assert.equal(d2["tickets.assigned"], true);
  assert.equal(d2["status.outage"], false);
  assert.deepEqual(C.validateDefaults({ "tickets.assigned": true }).value, { "tickets.assigned": true });
  assert.ok(C.validateDefaults({ "gibt.es.nicht": true }).errors);
  assert.ok(C.validateDefaults({ "status.outage": "ja" }).errors);
  assert.ok(C.validateDefaults([1]).errors);
});

// --- Zustellung: Filter -------------------------------------------------------------------------------------
test("dispatch: nur Kanäle, die das Ereignis gewählt haben; abgeschaltete nie", async () => {
  const { chat, calls, db } = fresh();
  chat.create(C.validateChannel(valid({ name: "Alarme", events: ["tickets.sla_breached"] })).value, "x");
  chat.create(C.validateChannel(valid({ name: "Andere", url: URL_B, events: ["tickets.assigned"] })).value, "x");
  const off = chat.create(C.validateChannel(valid({ name: "Aus", url: URL_C, events: ["tickets.sla_breached"] })).value, "x");
  db.prepare("UPDATE chat_channels SET active = 0 WHERE id = ?").run(off.id);
  const r = await chat.dispatch(note());
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, URL_A);
  assert.equal(r.matched, 1);
  assert.equal(r.sent, 1);
  const none = await chat.dispatch(note({ event: "doku.rmm_alert" }));
  assert.equal(none.matched, 0);
  assert.equal(calls.length, 1);
});

test("dispatch: je Art das passende Format", async () => {
  const { chat, calls } = fresh();
  const events = ["tickets.sla_breached"];
  chat.create(C.validateChannel({ name: "T", kind: "teams", url: URL_B, events, customers: [] }).value, "x");
  chat.create(C.validateChannel({ name: "S", kind: "slack", url: URL_A, events, customers: [] }).value, "x");
  chat.create(C.validateChannel({ name: "M", kind: "mattermost", url: URL_C, events, customers: [] }).value, "x");
  chat.create(C.validateChannel({ name: "G", kind: "generic", url: URL_D, events, customers: [] }).value, "x");
  await chat.dispatch(note());
  const by = Object.fromEntries(calls.map((c) => [new URL(c.url).host, c.body]));
  assert.equal(by["example.webhook.test"].type, "message");
  assert.equal(by["example.webhook.test"].attachments[0].content.version, "1.4");
  assert.ok(Array.isArray(by["hooks.slack.test"].blocks));
  assert.ok(by["chat.beispiel.test"].text.startsWith("#### [T-1] SLA gerissen"));
  assert.deepEqual(Object.keys(by["flow.beispiel.test"]).sort(), ["at", "customer", "event", "severity", "text", "title", "url"]);
});

test("Kundenfilter (serverseitig, fail-closed): nur passende Kunden; Ereignisse ohne Kundenbezug erreichen gefilterte Kanäle nicht", async () => {
  const { chat, calls } = fresh();
  chat.create(C.validateChannel(valid({ name: "Nur Musterbau", customers: [{ id: "c-100", name: "Musterbau" }] })).value, "x");
  chat.create(C.validateChannel(valid({ name: "Alle", url: URL_B, customers: [] })).value, "x");
  await chat.dispatch(note({ customerId: "c-100" }));
  assert.deepEqual(calls.map((c) => new URL(c.url).host).sort(), ["example.webhook.test", "hooks.slack.test"]);
  calls.length = 0;
  const other = await chat.dispatch(note({ customerId: "c-200" }));
  assert.deepEqual(calls.map((c) => new URL(c.url).host), ["example.webhook.test"]);
  assert.deepEqual(other.skipped, [{ channel: other.skipped[0].channel, reason: "kundenfilter" }]);
  calls.length = 0;
  await chat.dispatch(note({ customerId: null, customerName: null }));
  assert.deepEqual(calls.map((c) => new URL(c.url).host), ["example.webhook.test"], "ohne Kundenbezug nur ungefilterte Kanäle");
});

test("Inhalt der Nachricht: Titel und höchstens 200 Zeichen Text, Geheimnisse entfernt, Link und Marke dabei", async () => {
  const { chat, calls } = fresh();
  chat.create(C.validateChannel({ name: "G", kind: "generic", url: URL_D, events: ["tickets.sla_breached"], customers: [] }).value, "x");
  await chat.dispatch(note({ subject: "Zugang: password=Geheim123!", text: `Hallo ${"lang ".repeat(100)}` }));
  const body = calls[0].body;
  assert.ok(body.text.length <= 200);
  assert.match(body.title, /password=\[entfernt\]/);
  assert.doesNotMatch(JSON.stringify(calls[0]), /Geheim123/);
  assert.equal(body.url, "https://tickets.example.test/#/t/1");
  assert.equal(body.event, "tickets.sla_breached");
  assert.equal(body.at, "2026-10-01T12:00:00.000Z");
});

// --- Dedupe je Kanal ------------------------------------------------------------------------------------------
test("Dedupe: derselbe dedupeKey wird je Kanal nur einmal pro Stunde zugestellt; andere Kanäle sind unabhängig", async () => {
  let t = Date.UTC(2026, 9, 1, 12, 0, 0);
  const { chat, calls, db } = fresh({ now: () => t });
  chat.create(C.validateChannel(valid({ name: "A" })).value, "x");
  await chat.dispatch(note({ dedupeKey: "k1" }));
  const again = await chat.dispatch(note({ dedupeKey: "k1" }));
  assert.equal(calls.length, 1);
  assert.deepEqual(again.skipped.map((s) => s.reason), ["dedupe"]);
  chat.create(C.validateChannel(valid({ name: "B", url: URL_B })).value, "x");
  await chat.dispatch(note({ dedupeKey: "k1" }));
  assert.equal(calls.length, 2, "der neue Kanal bekommt sie; der erste weiterhin nicht");
  assert.equal(new URL(calls[1].url).host, "example.webhook.test");
  await chat.dispatch(note({ dedupeKey: null }));
  await chat.dispatch(note({ dedupeKey: null }));
  assert.equal(calls.length, 6, "ohne dedupeKey wird nie entdoppelt");
  assert.ok(db.prepare("SELECT COUNT(*) AS c FROM notify_dedupe").get().c >= 2);
});

test("Dedupe: Schlüssel enthält die Kanal-ID (gleiche Meldung, anderer Kanal ≠ doppelt)", async () => {
  const { chat, db } = fresh();
  const a = chat.create(C.validateChannel(valid({ name: "A" })).value, "x");
  await chat.dispatch(note({ dedupeKey: "k9" }));
  const crypto = require("crypto");
  const want = crypto.createHash("sha256").update(`chat|${a.id}|tickets|tickets.sla_breached|k9`).digest("hex");
  assert.ok(db.prepare("SELECT 1 FROM notify_dedupe WHERE key = ?").get(want));
});

// --- Backoff, Abschaltung -----------------------------------------------------------------------------------------
test("Backoff: vorübergehender Fehler wird nach 30 s, 2 min und 10 min wiederholt; Erfolg beim dritten Versuch setzt alles zurück", async () => {
  const f = fresh({ script: ({ index }) => (index < 3 ? { ok: false, permanent: false, error: "HTTP 503" } : { ok: true, status: 200 }) });
  const ch = f.chat.create(C.validateChannel(valid()).value, "x");
  const first = await f.chat.dispatch(note());
  assert.equal(first.retrying, 1);
  assert.deepEqual(f.queue.map((q) => q.ms), [30000]);
  await f.queue.shift().fn();
  assert.deepEqual(f.queue.map((q) => q.ms), [120000]);
  await f.queue.shift().fn();
  assert.equal(f.calls.length, 3);
  assert.equal(f.queue.length, 0, "dritter Versuch hat geklappt, keine weitere Wiederholung");
  const row = f.chat.get(ch.id);
  assert.equal(row.failCount, 0);
  assert.equal(row.lastError, null);
  assert.equal(row.lastOkAt, Date.UTC(2026, 9, 1, 12, 0, 0));
  assert.deepEqual(f.calls[0].body, f.calls[2].body, "dieselbe Nachricht, nicht neu gebaut");
  assert.equal(row.state, "aktiv");
});

test("Backoff: alle drei Wiederholungen (30 s, 2 min, 10 min) scheitern → eine endgültig gescheiterte Zustellung, Kanal bleibt aktiv, Zustand „fehlerhaft“", async () => {
  const f = fresh({ script: () => ({ ok: false, permanent: false, error: "HTTP 500" }) });
  const ch = f.chat.create(C.validateChannel(valid()).value, "x");
  await f.chat.dispatch(note());
  const waits = [];
  while (f.queue.length) {
    const q = f.queue.shift();
    waits.push(q.ms);
    await q.fn();
  }
  assert.deepEqual(waits, [30000, 120000, 600000]);
  assert.deepEqual([...C.BACKOFF_MS], [30000, 120000, 600000]);
  assert.equal(f.calls.length, 4, "ein Versuch plus drei Wiederholungen");
  const row = f.chat.get(ch.id);
  assert.equal(row.failCount, 1);
  assert.equal(row.active, true);
  assert.equal(row.state, "fehlerhaft");
  assert.equal(row.lastError, "HTTP 500 (hooks.slack.test)");
});

test("Abschaltung: nach 3 endgültigen Fehlschlägen in Folge active = 0, last_error gesetzt, Meldung an die Verwaltung genau einmal", async () => {
  const f = fresh({ script: () => ({ ok: false, permanent: true, error: "HTTP 404" }) });
  const ch = f.chat.create(C.validateChannel(valid()).value, "x");
  for (let i = 1; i <= 3; i += 1) {
    await f.chat.dispatch(note({ dedupeKey: `k${i}` }));
    assert.equal(f.queue.length, 0, "dauerhafter Fehler: keine Wiederholung");
    assert.equal(f.chat.get(ch.id).failCount, i);
  }
  const row = f.chat.get(ch.id);
  assert.equal(row.active, false);
  assert.equal(row.state, "abgeschaltet");
  assert.equal(row.lastError, "HTTP 404 (hooks.slack.test)");
  assert.equal(f.disabled.length, 1);
  assert.equal(f.disabled[0].channel.id, ch.id);
  assert.equal(f.disabled[0].channel.name, "Alarme");
  assert.equal(f.disabled[0].error, "HTTP 404 (hooks.slack.test)");
  assert.equal(f.disabled[0].failCount, 3);
  assert.doesNotMatch(JSON.stringify(f.disabled), /SECRETTOKEN|services/);
  const calls = f.calls.length;
  await f.chat.dispatch(note({ dedupeKey: "k4" }));
  assert.equal(f.calls.length, calls, "abgeschaltet: nichts mehr gesendet");
});

test("Erfolg dazwischen: die Fehlerserie zählt nur Fehlschläge in Folge", async () => {
  let ok = false;
  const f = fresh({ script: () => (ok ? { ok: true, status: 200 } : { ok: false, permanent: true, error: "HTTP 404" }) });
  const ch = f.chat.create(C.validateChannel(valid()).value, "x");
  await f.chat.dispatch(note({ dedupeKey: "a" }));
  await f.chat.dispatch(note({ dedupeKey: "b" }));
  assert.equal(f.chat.get(ch.id).failCount, 2);
  ok = true;
  await f.chat.dispatch(note({ dedupeKey: "c" }));
  assert.equal(f.chat.get(ch.id).failCount, 0);
  assert.equal(f.chat.get(ch.id).lastError, null);
  ok = false;
  await f.chat.dispatch(note({ dedupeKey: "d" }));
  await f.chat.dispatch(note({ dedupeKey: "e" }));
  assert.equal(f.chat.get(ch.id).active, true, "nur zwei in Folge");
  assert.equal(f.disabled.length, 0);
});

test("Fehlgeschlagene Zustellung gibt die Dedupe-Reservierung frei (spätere Wiederholung der App kommt durch)", async () => {
  let ok = false;
  const f = fresh({ script: () => (ok ? { ok: true, status: 200 } : { ok: false, permanent: true, error: "HTTP 400" }) });
  f.chat.create(C.validateChannel(valid()).value, "x");
  await f.chat.dispatch(note({ dedupeKey: "same" }));
  assert.equal(f.calls.length, 1);
  ok = true;
  await f.chat.dispatch(note({ dedupeKey: "same" }));
  assert.equal(f.calls.length, 2);
});

test("Wiederholung stoppt, wenn der Kanal inzwischen gelöscht oder abgeschaltet wurde", async () => {
  const f = fresh({ script: () => ({ ok: false, permanent: false, error: "HTTP 503" }) });
  const a = f.chat.create(C.validateChannel(valid({ name: "A" })).value, "x");
  const b = f.chat.create(C.validateChannel(valid({ name: "B", url: URL_B })).value, "x");
  await f.chat.dispatch(note({ dedupeKey: "w" }));
  assert.equal(f.queue.length, 2);
  f.chat.remove(a.id);
  f.chat.setActive(b.id, false, "x");
  const before = f.calls.length;
  while (f.queue.length) await f.queue.shift().fn();
  assert.equal(f.calls.length, before, "keine weiteren Versuche");
  const again = await f.chat.dispatch(note({ dedupeKey: "w" }));
  assert.equal(again.matched, 0);
});

test("Fehlertext enthält nur den Host, nie Pfad oder Token der Adresse", async () => {
  const f = fresh({ script: () => ({ ok: false, permanent: true, error: "HTTP 404" }) });
  const ch = f.chat.create(C.validateChannel(valid()).value, "x");
  await f.chat.dispatch(note());
  assert.doesNotMatch(JSON.stringify(f.chat.get(ch.id)), /SECRETTOKEN|services/);
});

// --- Testnachricht, Wiederaktivierung ---------------------------------------------------------------------------
test("Testnachricht: genau ein Versuch, Ereignis settings.chat_channel_test, Erfolg setzt last_ok_at und löscht den Fehler", async () => {
  const f = fresh();
  const ch = f.chat.create(C.validateChannel(valid({ kind: "generic", url: URL_D })).value, "x");
  f.db.prepare("UPDATE chat_channels SET fail_count = 2, last_error = 'HTTP 500' WHERE id = ?").run(ch.id);
  const r = await f.chat.sendTest(ch.id);
  assert.equal(r.ok, true);
  assert.equal(f.calls.length, 1);
  assert.equal(f.queue.length, 0);
  assert.equal(f.calls[0].body.event, "settings.chat_channel_test");
  assert.match(f.calls[0].body.title, /Testnachricht/);
  assert.match(f.calls[0].body.url, /\/#\/chat$/);
  const row = f.chat.get(ch.id);
  assert.equal(row.failCount, 0);
  assert.equal(row.lastError, null);
  assert.equal(row.lastOkAt, Date.UTC(2026, 9, 1, 12, 0, 0));
});

test("Testnachricht: Fehlschlag meldet den Fehler, zählt aber nicht zur Fehlerserie, keine Wiederholung; geht auch bei abgeschaltetem Kanal und schaltet ihn nicht ein", async () => {
  const f = fresh({ script: () => ({ ok: false, permanent: false, error: "HTTP 503" }) });
  const ch = f.chat.create(C.validateChannel(valid()).value, "x");
  f.db.prepare("UPDATE chat_channels SET active = 0, fail_count = 3 WHERE id = ?").run(ch.id);
  const r = await f.chat.sendTest(ch.id);
  assert.equal(r.ok, false);
  assert.equal(r.error, "HTTP 503 (hooks.slack.test)");
  assert.equal(f.queue.length, 0);
  const row = f.chat.get(ch.id);
  assert.equal(row.failCount, 3, "Zähler unverändert");
  assert.equal(row.active, false);
  assert.equal(row.lastError, "HTTP 503 (hooks.slack.test)");
  assert.equal(await f.chat.sendTest("gibt-es-nicht"), null);
});

test("Erneut aktivieren: setzt active = 1, Zähler und Fehler zurück; Abschalten von Hand lässt den Fehler stehen", () => {
  const f = fresh();
  const ch = f.chat.create(C.validateChannel(valid()).value, "x");
  f.db.prepare("UPDATE chat_channels SET active = 0, fail_count = 3, last_error = 'HTTP 404 (x)' WHERE id = ?").run(ch.id);
  const on = f.chat.setActive(ch.id, true, "a.schmidt");
  assert.equal(on.active, true);
  assert.equal(on.failCount, 0);
  assert.equal(on.lastError, null);
  assert.equal(on.state, "aktiv");
  const off = f.chat.setActive(ch.id, false, "a.schmidt");
  assert.equal(off.active, false);
  assert.equal(off.state, "abgeschaltet");
  assert.equal(f.chat.setActive("gibt-es-nicht", true, "x"), null);
});

test("Wählbare Ereignisse: alle außer dem Testereignis, gruppierbar nach App", () => {
  const { chat } = fresh();
  const list = chat.selectableEvents();
  assert.ok(list.length >= 23);
  assert.ok(!list.some((e) => e.event === "settings.chat_channel_test"));
  assert.ok(list.find((e) => e.event === "tickets.sla_breached" && e.appLabel === "Service Desk" && e.label));
});

beforeEach(() => {
  // Jede Datei bleibt auf ihrem Verzeichnis; die Datenbanken je Test sind getrennt.
  assert.ok(fs.existsSync(dir));
});
