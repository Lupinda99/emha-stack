// P14 chat-kanaele: Routen /api/chat (nur Administratoren), Adresse nie zurück an den Browser und nie im
// Protokoll, Anbindung an /api/internal/notify (dritter Kanal), Abschaltung mit Glocke und Mail an die
// Administratoren.
"use strict";
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup("settings-chat-api-");
const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const connector = require("../lib/connector");
const V = require("../lib/validate");
const secrets = require("../lib/secrets");

const SECRET_A = "SECRETTOKENAAAA";
const SECRET_B = "SECRETTOKENBBBB";
const URL_A = `https://hooks.slack.test/services/T000/B000/${SECRET_A}`;
const URL_B = `https://flow.beispiel.test/workflows/${SECRET_B}`;

const directory = H.fakeDirectory({
  users: {
    "a.schmidt": { username: "a.schmidt", name: "Anna Schmidt", email: "a.schmidt@example.test", isActive: true, isSuperuser: true },
    "b.keller": { username: "b.keller", name: "Ben Keller", email: "b.keller@example.test", isActive: true },
  },
  groups: { admins: ["a.schmidt"], "tool-tickets": ["a.schmidt", "b.keller"] },
});
const nm = H.fakeNodemailer();
const pushed = [];
const sent = [];
const queue = [];
let script = () => ({ ok: true, status: 200 });
const customersClient = {
  async pushInbox(body) {
    pushed.push(body);
    return { status: 200, data: { inserted: 1, ignored: 0 } };
  },
  async list() {
    return {
      status: 200,
      data: {
        customers: [
          { id: "c-100", name: "Musterbau GmbH", number: "K-1001" },
          { id: "c-200", name: "Beispiel AG", number: "K-1002" },
          { id: "c-300", name: "Gelöscht GmbH", number: "K-1003", deletedAt: 1 },
          { id: "c-400", name: "Verschmolzen", number: "K-1004", mergedInto: "c-100" },
        ],
      },
    };
  },
};
let app;
let server;
let base;
const call = H.caller(() => base);

before(async () => {
  const v = V.validateMailConfig({ kind: "smtp", smtp: { host: "smtp.firma.de", security: "tls", from: "it@firma.de" } });
  connector.saveConfig(getDb(), v.value, "test");
  app = createApp({
    directory,
    customersClient,
    deps: { lookup: H.fakeLookup, nodemailer: nm },
    chatSender: async (url, body) => {
      const payload = JSON.parse(body);
      sent.push({ url, body: payload });
      return { host: new URL(url).host, ...script({ url, body: payload }) };
    },
    chatSchedule: (fn, ms) => { queue.push({ fn, ms }); },
  });
  server = await H.listen(app);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());
beforeEach(() => {
  getDb().prepare("DELETE FROM chat_channels").run();
  getDb().prepare("DELETE FROM notify_dedupe").run();
  getDb().prepare("DELETE FROM notification_chat_defaults").run();
  getDb().prepare("DELETE FROM audit").run();
  pushed.length = 0;
  sent.length = 0;
  queue.length = 0;
  nm.sent.length = 0;
  script = () => ({ ok: true, status: 200 });
});

const body = (extra = {}) => ({ name: "Alarme", kind: "slack", url: URL_A, events: ["tickets.sla_breached", "tickets.customer_reply"], customers: [], ...extra });
async function create(extra) {
  const r = await call("POST", "/api/chat/channels", { body: body(extra) });
  assert.equal(r.status, 201, r.text);
  return r.data.channel;
}
const notifyBody = (extra = {}) => ({ app: "tickets", event: "tickets.customer_reply", subject: "[T-7] Kunde hat geantwortet", text: "Neue Antwort.", url: "https://tickets.example.test/#/t/7", recipients: { users: ["b.keller"] }, ...extra });

// --- Zugriff ----------------------------------------------------------------------------------------------
test("nur Administratoren: Mitarbeiter 403, ohne Proxy-Geheimnis 403, das interne Geheimnis öffnet /api/chat nicht", async () => {
  const c = await create();
  for (const [m, url, b] of [
    ["GET", "/api/chat"], ["GET", "/api/chat/customers"], ["PUT", "/api/chat/defaults", {}],
    ["POST", "/api/chat/channels", body()], ["PUT", `/api/chat/channels/${c.id}`, body()], ["DELETE", `/api/chat/channels/${c.id}`],
    ["POST", `/api/chat/channels/${c.id}/test`, {}], ["POST", `/api/chat/channels/${c.id}/activate`, {}], ["POST", `/api/chat/channels/${c.id}/deactivate`, {}],
  ]) {
    const user = await call(m, url, { headers: H.USER, body: b });
    assert.equal(user.status, 403, `Mitarbeiter ${m} ${url}`);
    const internal = await call(m, url, { headers: H.INTERNAL, body: b });
    assert.equal(internal.status, 403, `intern ${m} ${url}`);
    const anon = await call(m, url, { headers: { "Sec-Fetch-Site": "same-origin" }, body: b });
    assert.equal(anon.status, 403, `anonym ${m} ${url}`);
  }
  assert.equal(sent.length, 0);
});

test("ändernde Anfragen aus fremder Origin werden abgelehnt (CSRF-Schutz gilt auch hier)", async () => {
  const r = await call("POST", "/api/chat/channels", { headers: { ...H.ADMIN, "Sec-Fetch-Site": "cross-site" }, body: body() });
  assert.equal(r.status, 403);
});

// --- Liste, Anlegen, Prüfen ---------------------------------------------------------------------------------
test("GET /api/chat: Kanäle, vier Arten, wählbare Ereignisse (ohne Testereignis), Vorgaben, Schlüsselzustand", async () => {
  const r = await call("GET", "/api/chat");
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.channels, []);
  assert.deepEqual(r.data.kinds.map((k) => k.kind), ["teams", "slack", "mattermost", "discord", "ntfy", "generic", "email"]);
  assert.ok(r.data.events.length >= 23);
  assert.ok(!r.data.events.some((e) => e.event === "settings.chat_channel_test"));
  assert.ok(r.data.events.every((e) => e.appLabel && e.label));
  assert.equal(r.data.defaults["status.outage"], true);
  assert.equal(r.data.defaults["tickets.assigned"], false);
  assert.equal(r.data.keyAvailable, true);
});

test("POST /api/chat/channels: 201, Adresse nie in der Antwort, nur Host; auch die Liste und das Protokoll kennen nur den Host", async () => {
  const r = await call("POST", "/api/chat/channels", { body: body({ customers: [{ id: "c-100", name: "Musterbau GmbH" }] }) });
  assert.equal(r.status, 201, r.text);
  const ch = r.data.channel;
  assert.deepEqual(ch.url, { set: true, hint: "hooks.slack.test", readable: true });
  assert.equal(ch.state, "aktiv");
  assert.equal(ch.createdBy, "a.schmidt");
  assert.deepEqual(ch.customers, [{ id: "c-100", name: "Musterbau GmbH" }]);
  assert.doesNotMatch(r.text, new RegExp(`${SECRET_A}|services`));
  const list = await call("GET", "/api/chat");
  assert.equal(list.data.channels.length, 1);
  assert.doesNotMatch(list.text, new RegExp(`${SECRET_A}|services`));
  const audit = await call("GET", "/api/audit?limit=20");
  const entry = audit.data.entries.find((e) => e.action === "chat.channel.create");
  assert.ok(entry, "Protokolleintrag fehlt");
  assert.match(entry.target, /Alarme/);
  assert.doesNotMatch(JSON.stringify(audit.data), new RegExp(`${SECRET_A}|services/T000`));
  assert.equal(entry.after.host, "hooks.slack.test");
  assert.equal(entry.actor, "a.schmidt");
});

test("POST: ungültige Eingaben → 400 mit Feldfehlern, ohne die Adresse zu wiederholen; nichts gespeichert", async () => {
  const cases = [
    [{ url: `http://hooks.slack.test/${SECRET_A}` }, "url"],
    [{ url: `https://10.0.0.5/${SECRET_A}` }, "url"],
    [{ url: `https://localhost/${SECRET_A}` }, "url"],
    [{ name: "" }, "name"],
    [{ kind: "irc" }, "kind"],
    [{ events: "x" }, "events"],
    [{ events: ["gibt.es.nicht"] }, "events"],
    [{ customers: [{ id: "a b" }] }, "customers"],
  ];
  for (const [extra, field] of cases) {
    const r = await call("POST", "/api/chat/channels", { body: body(extra) });
    assert.equal(r.status, 400, JSON.stringify(extra));
    assert.ok(r.data.fields[field], field);
    assert.doesNotMatch(r.text, new RegExp(SECRET_A), "Adresse wird nicht zurückgespiegelt");
  }
  assert.equal((await call("GET", "/api/chat")).data.channels.length, 0);
});

test("POST ohne SETTINGS_ENCRYPTION_KEY → 503; mit unlesbaren gespeicherten Geheimnissen (falscher Schlüssel) → 409", async () => {
  const saved = process.env.SETTINGS_ENCRYPTION_KEY;
  try {
    delete process.env.SETTINGS_ENCRYPTION_KEY;
    const none = await call("POST", "/api/chat/channels", { body: body() });
    assert.equal(none.status, 503);
    assert.match(none.data.error, /SETTINGS_ENCRYPTION_KEY/);
    assert.equal((await call("GET", "/api/chat")).data.keyAvailable, false);
    process.env.SETTINGS_ENCRYPTION_KEY = saved;
    await create();
    process.env.SETTINGS_ENCRYPTION_KEY = "ab".repeat(32);
    const mismatch = await call("POST", "/api/chat/channels", { body: body({ name: "Zweiter", url: URL_B }) });
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.data.code, "key-mismatch");
    const list = await call("GET", "/api/chat");
    assert.equal(list.data.channels[0].url.readable, false, "Adresse unlesbar wird sichtbar");
  } finally {
    process.env.SETTINGS_ENCRYPTION_KEY = saved;
  }
  assert.ok(secrets.keyAvailable());
});

// --- Ändern, Löschen, Schalten --------------------------------------------------------------------------------
test("PUT: Umbenennen ohne neue Adresse behält die alte; neue Adresse ersetzt sie; unbekannt → 404; ungültig → 400", async () => {
  const c = await create();
  const keep = await call("PUT", `/api/chat/channels/${c.id}`, { body: { name: "Neu", events: ["status.outage"], customers: [{ id: "c-200", name: "Beispiel AG" }] } });
  assert.equal(keep.status, 200, keep.text);
  assert.equal(keep.data.channel.name, "Neu");
  assert.equal(keep.data.channel.kind, "slack");
  assert.deepEqual(keep.data.channel.events, ["status.outage"]);
  assert.equal(keep.data.channel.url.hint, "hooks.slack.test");
  const t = await call("POST", `/api/chat/channels/${c.id}/test`, { body: {} });
  assert.equal(sent.at(-1).url, URL_A, "die alte Adresse wird weiter benutzt");
  assert.equal(t.status, 200);
  const next = await call("PUT", `/api/chat/channels/${c.id}`, { body: { name: "Neu", url: URL_B, events: ["status.outage"], customers: [] } });
  assert.equal(next.data.channel.url.hint, "flow.beispiel.test");
  await call("POST", `/api/chat/channels/${c.id}/test`, { body: {} });
  assert.equal(sent.at(-1).url, URL_B);
  assert.doesNotMatch(next.text, new RegExp(SECRET_B));
  assert.equal((await call("PUT", "/api/chat/channels/gibt-es-nicht", { body: body() })).status, 404);
  const bad = await call("PUT", `/api/chat/channels/${c.id}`, { body: { name: "", events: [] } });
  assert.equal(bad.status, 400);
  const audit = await call("GET", "/api/audit?limit=50&action=chat.");
  assert.ok(audit.data.entries.some((e) => e.action === "chat.channel.update"));
  assert.doesNotMatch(JSON.stringify(audit.data), new RegExp(`${SECRET_A}|${SECRET_B}`));
});

test("DELETE: 204, danach weg; unbekannt → 404; geschützt vor Mitarbeitern", async () => {
  const c = await create();
  assert.equal((await call("DELETE", `/api/chat/channels/${c.id}`)).status, 204);
  assert.equal((await call("GET", "/api/chat")).data.channels.length, 0);
  assert.equal((await call("DELETE", `/api/chat/channels/${c.id}`)).status, 404);
});

test("Abschalten und Erneut aktivieren: Zustand in Worten, Fehlerserie wird zurückgesetzt", async () => {
  const c = await create();
  const off = await call("POST", `/api/chat/channels/${c.id}/deactivate`, { body: {} });
  assert.equal(off.data.channel.state, "abgeschaltet");
  getDb().prepare("UPDATE chat_channels SET fail_count = 3, last_error = 'HTTP 404 (x)' WHERE id = ?").run(c.id);
  const on = await call("POST", `/api/chat/channels/${c.id}/activate`, { body: {} });
  assert.equal(on.data.channel.state, "aktiv");
  assert.equal(on.data.channel.failCount, 0);
  assert.equal(on.data.channel.lastError, null);
  assert.equal((await call("POST", "/api/chat/channels/gibt-es-nicht/activate", { body: {} })).status, 404);
  const audit = await call("GET", "/api/audit?limit=50&action=chat.");
  const actions = audit.data.entries.map((e) => e.action);
  assert.ok(actions.includes("chat.channel.activate"));
  assert.ok(actions.includes("chat.channel.deactivate"));
});

test("Testnachricht: Erfolg → ok + Zeitpunkt; Fehlschlag → 200 mit ok:false und Fehlertext (nur Host); jeweils im Protokoll", async () => {
  const c = await create({ kind: "generic" });
  const ok = await call("POST", `/api/chat/channels/${c.id}/test`, { body: {} });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.ok, true);
  assert.ok(ok.data.channel.lastOkAt);
  assert.equal(sent.at(-1).body.event, "settings.chat_channel_test");
  script = () => ({ ok: false, permanent: true, error: "HTTP 404" });
  const bad = await call("POST", `/api/chat/channels/${c.id}/test`, { body: {} });
  assert.equal(bad.status, 200);
  assert.equal(bad.data.ok, false);
  assert.equal(bad.data.error, "HTTP 404 (hooks.slack.test)");
  assert.doesNotMatch(bad.text, new RegExp(SECRET_A));
  assert.equal(queue.length, 0, "ein Test wird nie wiederholt");
  assert.equal((await call("POST", "/api/chat/channels/gibt-es-nicht/test", { body: {} })).status, 404);
  const audit = await call("GET", "/api/audit?limit=50&action=chat.channel.test");
  assert.equal(audit.data.entries.length, 2);
});

test("Vorgaben: PUT speichert, GET zeigt sie; ungültig → 400", async () => {
  const put = await call("PUT", "/api/chat/defaults", { body: { "tickets.assigned": true, "status.outage": false } });
  assert.equal(put.status, 200, put.text);
  assert.equal(put.data.defaults["tickets.assigned"], true);
  assert.equal(put.data.defaults["status.outage"], false);
  assert.equal((await call("GET", "/api/chat")).data.defaults["tickets.assigned"], true);
  assert.equal((await call("PUT", "/api/chat/defaults", { body: { "gibt.es.nicht": true } })).status, 400);
  assert.equal((await call("PUT", "/api/chat/defaults", { body: { "status.outage": "ja" } })).status, 400);
});

test("Kundenliste für den Filter: ohne gelöschte und zusammengeführte Kunden, sortiert", async () => {
  const r = await call("GET", "/api/chat/customers");
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.customers.map((c) => c.id), ["c-200", "c-100"]);
  assert.equal(r.data.customers[0].number, "K-1002");
  assert.equal(r.data.error, null);
});

// --- Anbindung an /api/internal/notify --------------------------------------------------------------------------
test("notify: der dritte Kanal bekommt die Meldung (Format, Link, Marke), die Antwort der Route bleibt unverändert", async () => {
  await create({ kind: "teams", url: URL_B });
  const r = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: notifyBody({ customerId: "c-100", customerName: "Musterbau GmbH", severity: "warning" }) });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(Object.keys(r.data).sort(), ["sent", "skipped"]);
  await app.settleChat();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, URL_B);
  const card = sent[0].body.attachments[0].content;
  assert.equal(card.version, "1.4");
  assert.equal(card.body[0].text, "[T-7] Kunde hat geantwortet");
  assert.equal(card.actions[0].url, "https://tickets.example.test/#/t/7");
  assert.ok(card.body.some((b) => b.type === "FactSet" && b.facts.some((f) => f.title === "Kunde" && f.value === "Musterbau GmbH")));
  assert.ok(card.body.some((b) => b.text && b.text.startsWith("Beispiel-Stack")), "Marke aus der Umgebung");
  assert.equal(nm.sent.length, 1, "die Mail an b.keller ging wie bisher");
});

test("notify: Ereignis- und Kundenfilter wirken serverseitig; Kanal ohne Treffer bekommt nichts", async () => {
  await create({ name: "Nur Musterbau", customers: [{ id: "c-100", name: "Musterbau GmbH" }] });
  await create({ name: "Andere Ereignisse", url: URL_B, events: ["tickets.assigned"] });
  await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: notifyBody({ customerId: "c-200", dedupeKey: "a" }) });
  await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: notifyBody({ dedupeKey: "b" }) });
  await app.settleChat();
  assert.equal(sent.length, 0, "falscher Kunde bzw. ohne Kundenbezug: gefilterter Kanal bleibt stumm");
  await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: notifyBody({ customerId: "c-100", dedupeKey: "c" }) });
  await app.settleChat();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, URL_A);
});

test("notify: Dedupe je Kanal — dieselbe Meldung (dedupeKey) geht pro Kanal nur einmal pro Stunde in den Chat", async () => {
  await create();
  for (let i = 0; i < 3; i += 1) await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: notifyBody({ dedupeKey: "gleich" }) });
  await app.settleChat();
  assert.equal(sent.length, 1);
});

test("notify nur für die Glocke (channels: [\"inapp\"], die App mailt selbst): der Chat-Kanal bekommt die Meldung trotzdem", async () => {
  await create();
  const r = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: notifyBody({ channels: ["inapp"] }) });
  assert.equal(r.status, 200, r.text);
  await app.settleChat();
  assert.equal(sent.length, 1);
});

test("notify: ungültige Meldung (400) und unbekanntes Ereignis lösen keinen Chat aus; ohne Empfänger ist es 400 wie bisher", async () => {
  await create();
  assert.equal((await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: notifyBody({ event: "gibt.es.nicht" }) })).status, 400);
  assert.equal((await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: notifyBody({ recipients: {} }) })).status, 400);
  await app.settleChat();
  assert.equal(sent.length, 0);
});

test("notify: Kunden-/Schwere-Angaben werden geprüft — ungültige Werte entfallen, die Meldung läuft weiter", () => {
  const getEvent = require("../lib/events").getEvent;
  const ok = V.validateNotify({ app: "tickets", event: "tickets.assigned", subject: "x", text: "y", recipients: { users: ["u"] }, customerId: "c-100", customerName: "Musterbau", severity: "warn" }, getEvent);
  assert.equal(ok.errors, undefined);
  assert.equal(ok.value.customerId, "c-100");
  assert.equal(ok.value.customerName, "Musterbau");
  assert.equal(ok.value.severity, "warning");
  const bad = V.validateNotify({ app: "tickets", event: "tickets.assigned", subject: "x", text: "y", recipients: { users: ["u"] }, customerId: "a b", severity: "boom" }, getEvent);
  assert.equal(bad.errors, undefined, "kaputte Zusatzangaben kippen keine Benachrichtigung");
  assert.equal(bad.value.customerId, null);
  assert.equal(bad.value.severity, null);
  // Die Kennung geht an den Posteingang im Kundenstamm weiter (Glocke hält den Kundenkreis ein): der nimmt
  // nur die Form des Kundenkreises an (erstes Zeichen Buchstabe/Ziffer). Was er ablehnte, entfällt hier.
  const scopeForm = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
  for (const id of ["_intern", "-x", "c-100", "0b1e7c2a-6f0d-4c57-9d6e-1f2a3b4c5d6e", "a".repeat(80)]) {
    const v = V.validateNotify({ app: "tickets", event: "tickets.assigned", subject: "x", text: "y", recipients: { users: ["u"] }, customerId: id }, getEvent).value;
    if (v.customerId !== null) assert.match(v.customerId, scopeForm, id);
    assert.equal(v.customerId, /^[_-]/.test(id) ? null : id, id);
  }
});

// --- Abschaltung: Protokoll, Glocke und Mail an die Administratoren ------------------------------------------------
test("3 endgültige Fehlschläge in Folge: Kanal abgeschaltet, last_error gesetzt, Protokoll, Glocke und Mail an Administratoren, Wiederholungen eingeplant", async () => {
  const c = await create();
  script = () => ({ ok: false, permanent: true, error: "HTTP 404" });
  for (let i = 1; i <= 3; i += 1) {
    const r = await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: notifyBody({ dedupeKey: `k${i}` }) });
    assert.equal(r.status, 200);
    await app.settleChat();
  }
  await app.settleInbox();
  const list = await call("GET", "/api/chat");
  const ch = list.data.channels[0];
  assert.equal(ch.id, c.id);
  assert.equal(ch.active, false);
  assert.equal(ch.state, "abgeschaltet");
  assert.equal(ch.failCount, 3);
  assert.equal(ch.lastError, "HTTP 404 (hooks.slack.test)");
  // Glocke: Posteingang der Administratoren
  const bell = pushed.find((p) => p.event === "settings.chat_channel_disabled");
  assert.ok(bell, "Glockenmeldung fehlt");
  assert.deepEqual(bell.users, ["a.schmidt"]);
  assert.equal(bell.app, "settings");
  assert.match(bell.title, /Alarme/);
  assert.match(bell.url, /\/#\/chat$/);
  assert.match(bell.dedupeKey, new RegExp(`^chat-disabled:${c.id}:\\d+$`));
  assert.doesNotMatch(JSON.stringify(bell), new RegExp(`${SECRET_A}|services`));
  // Mail an die Administratoren (Katalog: Mail an)
  const mail = nm.sent.find((m) => /abgeschaltet/.test(m.subject));
  assert.ok(mail, "Mail fehlt");
  assert.ok(JSON.stringify(mail.to).includes("a.schmidt@example.test"));
  assert.match(mail.text, /HTTP 404 \(hooks\.slack\.test\)/);
  assert.doesNotMatch(mail.text, new RegExp(`${SECRET_A}|services`));
  // Protokoll
  const audit = await call("GET", "/api/audit?limit=50&action=chat.channel.disabled");
  assert.equal(audit.data.entries.length, 1);
  assert.equal(audit.data.entries[0].actor, "system");
  assert.doesNotMatch(JSON.stringify(audit.data), new RegExp(`${SECRET_A}|services/T000`));
  // danach: nichts mehr gesendet
  const calls = sent.length;
  await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: notifyBody({ dedupeKey: "k9" }) });
  await app.settleChat();
  assert.equal(sent.length, calls);
});

test("vorübergehende Fehler: Wiederholung wird mit 30 s / 2 min / 10 min eingeplant, Kanal bleibt zunächst aktiv", async () => {
  await create();
  script = () => ({ ok: false, permanent: false, error: "HTTP 503" });
  await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: notifyBody({ dedupeKey: "t1" }) });
  await app.settleChat();
  assert.deepEqual(queue.map((q) => q.ms), [30000]);
  const ch = (await call("GET", "/api/chat")).data.channels[0];
  assert.equal(ch.state, "aktiv");
  while (queue.length) await queue.shift().fn();
  const after = (await call("GET", "/api/chat")).data.channels[0];
  assert.equal(after.state, "fehlerhaft");
  assert.equal(after.active, true);
  assert.equal(sent.length, 4);
});

test("die Abschalt-Meldung geht in andere Chat-Kanäle, die sie gewählt haben — nie in den abgeschalteten", async () => {
  const a = await create({ name: "Kaputt", events: ["tickets.customer_reply"] });
  await create({ name: "Admin-Chat", url: URL_B, events: ["settings.chat_channel_disabled"] });
  script = ({ url }) => (url === URL_A ? { ok: false, permanent: true, error: "HTTP 410" } : { ok: true, status: 200 });
  for (let i = 1; i <= 3; i += 1) {
    await call("POST", "/api/internal/notify", { headers: H.INTERNAL, body: notifyBody({ dedupeKey: `d${i}` }) });
    await app.settleChat();
  }
  const toAdminChat = sent.filter((s) => s.url === URL_B);
  assert.equal(toAdminChat.length, 1);
  assert.match(toAdminChat[0].body.attachments ? JSON.stringify(toAdminChat[0].body) : JSON.stringify(toAdminChat[0].body), /Kaputt/);
  assert.equal(sent.filter((s) => s.url === URL_A).length, 3, "der abgeschaltete Kanal bekam nur seine drei Versuche");
  assert.equal((await call("GET", "/api/chat")).data.channels.find((c) => c.id === a.id).state, "abgeschaltet");
});

// --- Mein Konto und Vorgaben zeigen das Testereignis nicht --------------------------------------------------------
test("Mein Konto und Vorgaben der Benachrichtigungen zeigen settings.chat_channel_test nicht, wohl aber die Abschalt-Meldung", async () => {
  const mine = await call("GET", "/api/me/notifications", { headers: H.USER });
  assert.ok(!mine.data.events.some((e) => e.event === "settings.chat_channel_test"));
  assert.ok(mine.data.events.some((e) => e.event === "settings.chat_channel_disabled"));
  const defaults = await call("GET", "/api/notifications/defaults");
  assert.ok(!defaults.data.events.some((e) => e.event === "settings.chat_channel_test"));
  assert.ok(defaults.data.events.some((e) => e.event === "settings.chat_channel_disabled" && e.mail === true && e.inapp === true));
});
