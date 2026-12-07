// Tests für den SMS-Kanal der Alarmregeln: Rufnummer, Text, Kostenbremsen, Versand (gemockter fetch),
// „nicht eingerichtet“ → übersprungen, Testversand-Route.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const sms = require("./lib/sms");
const notifier = require("./lib/alert-notifier");
const routes = require("./rmm/notification-routes");

const ENV = { SMS_GATEWAY_URL: "https://gateway.example.test/sms", SMS_GATEWAY_TOKEN: "tok-geheim-123", SMS_GATEWAY_FROM: "EMHAAlarmieung" };
const rule = (o = {}) => ({
  id: 1, enabled: true, customer_id: null, min_severity: "error", channel: "sms", recipients: "+491701234567",
  quiet_start: null, quiet_end: null, quiet_except_critical: true, repeat_minutes: 15, notify_resolved: true,
  created_at: "2026-09-24T00:00:00Z", ...o,
});
const alert = (o = {}) => ({ id: 7, customer_id: 33, severity: "critical", status: "open", opened_at: "2026-09-24T05:00:00Z", escalated_at: null, title: "Festplatte voll", device_name: "SRV-01", customer_name: "Muster GmbH", ...o });

test("Rufnummer: nur E.164, ablehnend, Schreibweise wird normalisiert", () => {
  assert.equal(sms.normalizePhone("+49 170 1234567"), "+491701234567");
  assert.equal(sms.normalizePhone("+49-170-123 4567"), "+491701234567");
  assert.equal(sms.normalizePhone("+1 (415) 555-0100"), "+14155550100");
  for (const bad of ["01701234567", "0049170123456", "+0491701234567", "+49", "+4917012", "+4917012345678901234", "+49abc1701234567", "", null, "491701234567"]) {
    assert.equal(sms.normalizePhone(bad), null, `abgelehnt: ${bad}`);
  }
  assert.deepEqual(sms.parsePhones("+491701234567, +49 171 7654321; +491701234567"), { numbers: ["+491701234567", "+491717654321"] });
  assert.match(sms.parsePhones("").error, /fehlt/);
  assert.match(sms.parsePhones("+491701234567, 0171").error, /Ungültige Rufnummer/);
  assert.match(sms.parsePhones("+491701234567,+491701234568,+491701234569,+491701234570,+491701234571,+491701234572").error, /Höchstens 5/);
  assert.equal(sms.maskPhone("+491701234567"), "+49…567");
});

test("Regel prüfen: sms braucht Rufnummern, keine Adresse, kein Token", () => {
  const ok = routes.cleanRule({ name: "Bereitschaft", channel: "sms", minSeverity: "critical", recipients: "+49 170 1234567", url: "https://x.example/", token: "t" });
  assert.equal(ok.error, undefined);
  assert.equal(ok.value.recipients, "+491701234567");
  assert.equal(ok.secret, null, "kein Geheimnis, keine Adresse");
  assert.match(routes.cleanRule({ name: "x", channel: "sms", minSeverity: "error", recipients: "0170123" }).error, /Ungültige Rufnummer/);
  assert.match(routes.cleanRule({ name: "x", channel: "sms", minSeverity: "error", recipients: "" }).error, /fehlt/);
  assert.ok(routes.CHANNELS.includes("sms"));
});

test("Text: höchstens 160 Zeichen, Wort und Zeichen für den Zustand", () => {
  const t = sms.smsText("opened", { severity: "critical", title: "Festplatte voll", device: "SRV-01", customer: "Muster GmbH" }, { brand: "emha" });
  assert.equal(t, "[emha] ✕ kritisch: Festplatte voll – SRV-01 (Muster GmbH)");
  assert.equal(sms.smsText("resolved", { severity: "critical", title: "Festplatte voll", device: "SRV-01", customer: "Muster GmbH" }, { brand: "emha" }), "[emha] ✓ behoben: Festplatte voll – SRV-01 (Muster GmbH)");
  assert.match(sms.smsText("repeat", { severity: "error", title: "X", device: "D", customer: "K" }), /✕ fehler \(Erinnerung\): X – D \(K\)/);
  assert.match(sms.smsText("opened", { severity: "warning", title: "X", device: "D", customer: "K" }), /^\[RMM\] ! warnung: /);
  // Kürzen: erst der Titel, Gerät und Kunde bleiben.
  const long = sms.smsText("opened", { severity: "critical", title: "A".repeat(300), device: "SRV-01", customer: "Muster GmbH" }, { brand: "emha" });
  assert.ok(long.length <= 160);
  assert.match(long, /…– ?|… – SRV-01 \(Muster GmbH\)$/);
  assert.ok(long.endsWith(" – SRV-01 (Muster GmbH)"));
  // Absurd langer Kundenname: trotzdem höchstens 160.
  const huge = sms.smsText("opened", { severity: "critical", title: "T".repeat(80), device: "D".repeat(60), customer: "K".repeat(200) });
  assert.ok(huge.length <= 160);
  // Zeilenumbrüche im Titel werden zu Leerzeichen.
  assert.ok(!/\n/.test(sms.smsText("opened", { severity: "error", title: "a\nb\r\nc", device: "", customer: "" })));
});

test("Gateway-Konfiguration: ohne URL nicht eingerichtet, nur https, Absender ≤ 11 Zeichen", () => {
  assert.equal(sms.gatewayConfig({}).configured, false);
  assert.equal(sms.gatewayConfig({ SMS_GATEWAY_URL: "http://gw.example/sms" }).configured, false);
  assert.equal(sms.gatewayConfig({ SMS_GATEWAY_URL: "https://u:p@gw.example/sms" }).configured, false);
  const c = sms.gatewayConfig(ENV);
  assert.equal(c.configured, true);
  assert.equal(c.from, "EMHAAlarmie");
  assert.equal(c.from.length, 11);
  assert.equal(c.format, "json");
  assert.equal(sms.gatewayConfig({ ...ENV, SMS_GATEWAY_FORMAT: "seven" }).format, "seven");
  assert.equal(sms.dailyCap({}), 50);
  assert.equal(sms.dailyCap({ SMS_DAILY_CAP: "7" }), 7);
  assert.equal(sms.dailyCap({ SMS_DAILY_CAP: "-3" }), 50);
});

test("Versand: gemockter fetch, Bearer bzw. X-Api-Key, Rumpf { to, text, from }", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, text: async () => "100" }; };
  const detail = await sms.sendSms(["+491701234567", "+491717654321"], "Hallo", { env: ENV, fetchImpl });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, ENV.SMS_GATEWAY_URL);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Authorization, "Bearer tok-geheim-123");
  assert.deepEqual(JSON.parse(calls[0].init.body), { to: "+491701234567", text: "Hallo", from: "EMHAAlarmie" });
  assert.match(detail, /SMS an 2 Nummern/);
  assert.ok(!detail.includes("1701234567"), "volle Rufnummer nicht im Protokoll");
  const seven = [];
  await sms.sendSms(["+491701234567"], "x", { env: { ...ENV, SMS_GATEWAY_FORMAT: "seven" }, fetchImpl: async (u, i) => { seven.push(i.headers); return { ok: true, status: 200 }; } });
  assert.equal(seven[0]["X-Api-Key"], "tok-geheim-123");
  assert.equal(seven[0].Authorization, undefined);
});

test("Versand: Fehler ohne Token und ohne volle Rufnummer im Protokoll; Teilfehler wirft", async () => {
  const fetchImpl = async (url, init) => {
    if (JSON.parse(init.body).to === "+491717654321") return { ok: false, status: 401, text: async () => "Key tok-geheim-123 abgelehnt" };
    return { ok: true, status: 200, text: async () => "" };
  };
  await assert.rejects(sms.sendSms(["+491701234567", "+491717654321"], "x", { env: ENV, fetchImpl }), (err) => {
    assert.match(err.message, /1 von 2 fehlgeschlagen/);
    assert.match(err.message, /HTTP 401/);
    assert.ok(!err.message.includes("tok-geheim-123"), "Token geschwärzt");
    assert.ok(!err.message.includes("1717654321"), "Nummer maskiert");
    return true;
  });
  await assert.rejects(sms.sendSms(["+491701234567"], "x", { env: ENV, fetchImpl: async () => { throw new Error("ECONNRESET tok-geheim-123"); } }), (err) => !err.message.includes("tok-geheim-123"));
});

// Review rl-w1, Befund 10: ein Provider-Schlüssel in der Query von SMS_GATEWAY_URL steht nie in einer Meldung.
test("Versand: Query-Werte der Gateway-Adresse (Provider-Schlüssel) in jedem Fehlertext maskiert", async () => {
  const env = { ...ENV, SMS_GATEWAY_URL: "https://gateway.example.test/sms?key=qk-geheim%2B987&user=konto-4711&f=1" };
  const echo = async (url) => ({ ok: false, status: 403, text: async () => `abgelehnt: ${url} key=qk-geheim+987 user konto-4711 ${"x".repeat(150)}` });
  await assert.rejects(sms.sendSms(["+491701234567"], "x", { env, fetchImpl: echo }), (err) => {
    for (const s of ["qk-geheim", "konto-4711", "qk-geheim%2B987"]) assert.ok(!err.message.includes(s), `${s} geschwärzt: ${err.message}`);
    assert.match(err.message, /HTTP 403/);
    assert.match(err.message, /gateway\.example\.test\/sms\?key=\*\*\*&user=\*\*\*&f=\*\*\*/, "Adresse nur maskiert");
    return true;
  });
  // fetch-Fehler, der die Adresse nennt; Schlüssel am Ende eines langen Texts wird vor dem Kürzen geschwärzt.
  const boom = async (url) => { throw new Error(`${"y".repeat(110)} request to ${url} failed`); };
  await assert.rejects(sms.sendSms(["+491701234567"], "x", { env, fetchImpl: boom }), (err) => !/qk-geheim|konto-47|konto-4/.test(err.message));
  assert.equal(sms.maskUrl("https://g.example/x?key=abc&b=2"), "https://g.example/x?key=***&b=***");
  assert.equal(sms.maskUrl("https://g.example/x"), "https://g.example/x");
  const scrub = sms.scrubber(sms.gatewayConfig(env));
  assert.equal(scrub("Token tok-geheim-123 und user=konto-4711"), "Token *** und user=***");
  assert.equal(scrub("f=1 bleibt"), "f=1 bleibt", "kurze Werte sind keine Schlüssel");
});

test("Nicht eingerichtet: SmsSkip statt Fehler, nichts wird gesendet", async () => {
  let called = false;
  await assert.rejects(sms.sendSms(["+491701234567"], "x", { env: {}, fetchImpl: async () => { called = true; } }), (err) => err instanceof sms.SmsSkip && err.skipped === true && /nicht eingerichtet/.test(err.message));
  assert.equal(called, false);
  // sendTo: derselbe Weg über den Notifier
  const msg = notifier.messageFor("opened", alert(), "");
  await assert.rejects(notifier.sendTo(rule(), {}, msg, { stackMail: null, env: {} }), (err) => err.skipped === true);
  const detail = await notifier.sendTo(rule(), {}, msg, { stackMail: null, env: ENV, fetchImpl: async () => ({ ok: true, status: 200 }) });
  assert.match(detail, /SMS an 1 Nummer/);
});

test("Kostenbremse Erinnerung: SMS höchstens alle 6 Stunden, andere Kanäle nach Regel", () => {
  const sentOpen = [{ kind: "opened", ok: true, created_at: "2026-09-24T05:01:00Z" }];
  const at = (h, m = 0) => new Date(Date.UTC(2026, 8, 24, 5 + h, 1 + m));
  assert.equal(notifier.dueKind(rule(), alert(), sentOpen, at(1)), null, "nach 1 h noch keine SMS-Erinnerung trotz 15 min in der Regel");
  assert.equal(notifier.dueKind(rule(), alert(), sentOpen, at(5, 59)), null, "knapp unter 6 h");
  assert.equal(notifier.dueKind(rule(), alert(), sentOpen, at(6)), "repeat");
  assert.equal(notifier.dueKind(rule({ channel: "ntfy" }), alert(), sentOpen, at(1)), "repeat", "ntfy bleibt bei 15 min");
  assert.equal(notifier.dueKind(rule({ repeat_minutes: 0 }), alert(), sentOpen, at(8)), null, "ohne Erinnerung bleibt es dabei");
  assert.equal(sms.SMS_REPEAT_MIN_MINUTES, 360);
});

test("Übersprungen ist endgültig je Art, zählt aber nicht als Fehlversuch und meldet kein Behoben", () => {
  const skippedOpen = [{ kind: "opened", ok: false, skipped: true, created_at: "2026-09-24T05:01:00Z" }];
  const now = new Date("2026-09-24T07:00:00Z");
  assert.equal(notifier.dueKind(rule(), alert(), skippedOpen, now), null, "nicht jede Minute neu versuchen");
  assert.equal(notifier.dueKind(rule(), alert({ status: "resolved" }), skippedOpen, now), null, "nie gemeldet → kein Behoben");
  // Eskalation danach darf trotzdem raus (Tagesdeckel kann inzwischen frei sein).
  assert.equal(notifier.dueKind(rule(), alert({ escalated_at: "2026-09-24T06:00:00Z" }), skippedOpen, now), "escalated");
  // Übersprungene Erinnerung zählt für den Takt von 6 h.
  const log = [{ kind: "opened", ok: true, created_at: "2026-09-24T05:01:00Z" }, { kind: "repeat", ok: false, skipped: true, created_at: "2026-09-24T11:05:00Z" }];
  assert.equal(notifier.dueKind(rule(), alert(), log, new Date("2026-09-24T12:00:00Z")), null);
  assert.equal(notifier.dueKind(rule(), alert(), log, new Date("2026-09-24T17:06:00Z")), "repeat");
});

test("Tagesdeckel: Zähler heute (Berliner Tag in SQL), Grund im Protokoll", async () => {
  let sql = "";
  const db = (n) => ({ query: async (s) => { sql = s; return { rows: [{ n }] }; } });
  assert.equal(await sms.skipReason(db(3), rule(), { env: { ...ENV, SMS_DAILY_CAP: "5" } }), null);
  const why = await sms.skipReason(db(5), rule(), { env: { ...ENV, SMS_DAILY_CAP: "5" } });
  assert.match(why, /Tagesdeckel erreicht \(5 /);
  assert.match(sql, /Europe\/Berlin/);
  assert.match(sql, /\bok\b/);
  assert.equal(await sms.skipReason(db(0), rule(), { env: {} }), "SMS-Gateway nicht eingerichtet");
});

// --- Testversand-Route mit gefälschtem Express und Pool -------------------------------------------
const withScope = (h) => (req, ...rest) => h(Object.assign(req, { scope: req.scope || require("@emha/stack-core/stack-scope").SYSTEM }), ...rest); // Kundenkreis: unbeschränkt (ohne Riegel)
function fakeApp() {
  const handlers = {};
  const reg = (m) => (p, fn) => { handlers[`${m} ${p}`] = withScope(fn); };
  return { handlers, get: reg("GET"), post: reg("POST"), put: reg("PUT"), delete: reg("DELETE") };
}
function fakeRes() {
  const r = { code: 200, body: null, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; } };
  return r;
}

test("Testversand-Route: sms ohne Gateway → 409 und Protokoll „übersprungen“; mit Gateway → ok", async () => {
  const logged = [];
  const row = rule({ id: 9, name: "Bereitschaft" });
  const pool = {
    query: async (sql, params) => {
      if (/FROM rmm_notification_rules WHERE id/.test(sql)) return { rows: [row] };
      if (/INSERT INTO rmm_notification_log/.test(sql)) { logged.push({ sql, params }); return { rows: [] }; }
      if (/count\(\*\)/.test(sql)) return { rows: [{ n: 0 }] };
      return { rows: [] };
    },
  };
  const app = fakeApp();
  const calls = [];
  routes.register(app, {
    pool, requirePermission: () => true, logAudit: async () => {}, currentUser: () => "tester", env: {},
    smsFetch: async (u, i) => { calls.push(i); return { ok: true, status: 200 }; },
  });
  const handler = app.handlers["POST /api/rmm/notification-rules/:id/test"];
  const res1 = fakeRes();
  await handler({ params: { id: "9" }, body: {} }, res1);
  assert.equal(res1.code, 409);
  assert.match(res1.body.error, /nicht eingerichtet/);
  assert.equal(calls.length, 0);
  assert.match(logged[0].sql, /skipped/);
  assert.equal(logged[0].params.includes(true), true);

  const app2 = fakeApp();
  const logged2 = [];
  routes.register(app2, {
    pool: { query: async (sql, params) => { if (/FROM rmm_notification_rules WHERE id/.test(sql)) return { rows: [row] }; if (/INSERT INTO rmm_notification_log/.test(sql)) logged2.push(params); if (/count\(\*\)/.test(sql)) return { rows: [{ n: 0 }] }; return { rows: [] }; } },
    requirePermission: () => true, logAudit: async () => {}, currentUser: () => "tester", env: ENV,
    smsFetch: async (u, i) => { calls.push(JSON.parse(i.body)); return { ok: true, status: 200 }; },
  });
  const res2 = fakeRes();
  await app2.handlers["POST /api/rmm/notification-rules/:id/test"]({ params: { id: "9" }, body: {} }, res2);
  assert.equal(res2.code, 200);
  assert.match(res2.body.detail, /SMS an 1 Nummer/);
  const sent = calls.find((c) => c && c.to);
  assert.equal(sent.to, "+491701234567");
  assert.ok(sent.text.length <= 160);
  assert.match(sent.text, /Testnachricht/);
});

test("Regelliste: SMS-Status (Gateway, Tagesdeckel) als Wort, ohne Rufnummer-Leck in Adressfeldern", async () => {
  const row = { ...rule({ id: 4, name: "SMS" }), customer_name: null, target_secret: "", created_by: "x", created_at: "2026-09-24T00:00:00Z" };
  const pool = {
    query: async (sql) => {
      if (/FROM rmm_notification_rules r/.test(sql)) return { rows: [row] };
      if (/FROM rmm_notification_log/.test(sql) && /GROUP BY/.test(sql)) return { rows: [{ rule_id: 4, n: 50 }] };
      return { rows: [] };
    },
  };
  const app = fakeApp();
  routes.register(app, { pool, requirePermission: () => true, logAudit: async () => {}, currentUser: () => "t", env: ENV });
  const res = fakeRes();
  await app.handlers["GET /api/rmm/notification-rules"]({}, res);
  assert.equal(res.body.smsConfigured, true);
  assert.equal(res.body.smsDailyCap, 50);
  assert.equal(res.body.items[0].sms_today, 50);
  assert.equal(res.body.items[0].sms_cap_reached, true);
  assert.equal(res.body.items[0].target_host, "");
  const app2 = fakeApp();
  routes.register(app2, { pool, requirePermission: () => true, logAudit: async () => {}, currentUser: () => "t", env: {} });
  const res2 = fakeRes();
  await app2.handlers["GET /api/rmm/notification-rules"]({}, res2);
  assert.equal(res2.body.smsConfigured, false);
});

test("Oberfläche (rmm-notify-ui.js): SMS als Wort, nicht eingerichtet, Tagesdeckel und übersprungen mit Text", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "public", "rmm-notify-ui.js"), "utf8");
  for (const word of ['sms: "SMS"', "nicht eingerichtet", "Tagesdeckel erreicht", "übersprungen", "Rufnummern", "alle 6 Stunden", "+491701234567"]) {
    assert.ok(src.includes(word), `fehlt in der Oberfläche: ${word}`);
  }
  assert.ok(!/alert\(|confirm\(\s*["'`]/.test(src.replace(/stackDialog\.confirm/g, "")), "kein natives alert/confirm");
});
