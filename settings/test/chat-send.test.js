// P14 chat-kanaele: SSRF-Schutz (nur https, keine privaten/lokalen Adressen, DNS-Pinning, keine
// Weiterleitungen, Zeitgrenze, Antwortgrenze) und die Einordnung der Antworten (dauerhaft/vorübergehend).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const H = require("./helper");

H.setup("settings-chat-send-");
const S = require("../lib/chat-send");

// --- Adresse prüfen -------------------------------------------------------------------------------------
test("checkUrl: nur https — http, ftp und Müll werden abgelehnt", () => {
  assert.match(S.checkUrl("http://hooks.example.test/x").error, /https/);
  assert.match(S.checkUrl("ftp://hooks.example.test/x").error, /https/);
  assert.match(S.checkUrl("hooks.example.test/x").error, /gültige Adresse/);
  assert.match(S.checkUrl("").error, /erforderlich/);
  assert.match(S.checkUrl(null).error, /erforderlich/);
});

test("checkUrl: private, lokale, Link-Local- und Metadaten-Adressen werden abgelehnt", () => {
  for (const host of ["127.0.0.1", "10.1.2.3", "172.16.0.9", "172.31.255.255", "192.168.1.5", "169.254.169.254", "100.64.0.1", "0.0.0.0", "[::1]", "[fe80::1]", "[fd00::5]", "[::ffff:10.0.0.1]", "[::ffff:a00:1]"]) {
    const r = S.checkUrl(`https://${host}/hook`);
    assert.match(r.error || "", /private, lokale und interne Adressen/, host);
  }
  assert.ok(S.checkUrl("https://203.0.113.5/hook").value, "öffentliche IP ist erlaubt");
});

test("checkUrl: interne Namen, einteilige Namen, Zugangsdaten, Anker und Überlänge werden abgelehnt", () => {
  for (const host of ["localhost", "LOCALHOST", "localhost.", "app.localhost", "db.internal", "nas.local", "mail.lan", "router.home.arpa", "postgresql", "caddy"]) {
    assert.ok(S.checkUrl(`https://${host}/x`).error, host);
  }
  assert.match(S.checkUrl("https://user:pw@hooks.example.test/x").error, /Zugangsdaten/);
  assert.match(S.checkUrl("https://hooks.example.test/x#frag").error, /Anker/);
  assert.match(S.checkUrl(`https://hooks.example.test/${"a".repeat(1100)}`).error, /höchstens/);
});

test("checkUrl: gültige Adresse liefert value und Host, hostHint nennt nur den Host (mit Port, ohne Pfad und Token)", () => {
  const r = S.checkUrl("https://Hooks.Example.test:8443/services/T000/B000/SECRETTOKEN?x=1");
  assert.equal(r.host, "hooks.example.test");
  assert.equal(S.hostHint("https://hooks.example.test:8443/services/T000/B000/SECRETTOKEN?x=1"), "hooks.example.test:8443");
  assert.doesNotMatch(S.hostHint("https://hooks.example.test/services/SECRETTOKEN"), /SECRETTOKEN|services/);
  assert.equal(S.hostHint("kaputt"), "");
});

// --- Zustellung mit Attrappen ---------------------------------------------------------------------------
function sender({ resolve, transport } = {}) {
  const calls = [];
  const send = S.createSender({
    resolveTarget: resolve || (async () => "203.0.113.10"),
    transport: transport || (async (o) => { calls.push(o); return { status: 200, body: "ok" }; }),
  });
  return { send, calls };
}

test("send: löst den Namen vor jedem Versuch auf und verbindet mit genau dieser Adresse (DNS-Pinning)", async () => {
  const seen = [];
  const { send, calls } = sender({ resolve: async (h) => { seen.push(h); return "203.0.113.77"; } });
  const r = await send("https://hooks.example.test/x", "{}");
  assert.equal(r.ok, true);
  assert.deepEqual(seen, ["hooks.example.test"]);
  assert.equal(calls[0].ip, "203.0.113.77");
  assert.equal(calls[0].url, "https://hooks.example.test/x");
  assert.equal(calls[0].timeoutMs, 5000);
  assert.equal(calls[0].maxResponse, 64 * 1024);
  assert.equal(calls[0].headers["Content-Type"], "application/json");
});

test("send: Name zeigt auf eine interne Adresse → abgelehnt, nie verbunden, dauerhaft (kein Wiederholen)", async () => {
  const guard = require("@emha/stack-core/ssrf-guard");
  const { send, calls } = sender({ resolve: async () => { throw new guard.BlockedTargetError(); } });
  const r = await send("https://rebind.example.test/x", "{}");
  assert.equal(r.ok, false);
  assert.equal(r.permanent, true);
  assert.match(r.error, /interne Adresse/);
  assert.equal(calls.length, 0);
});

test("send: Adresse verweist direkt auf eine private IP → abgelehnt, ohne Auflösung und Verbindung", async () => {
  let resolved = 0;
  const { send, calls } = sender({ resolve: async () => { resolved += 1; return "10.0.0.1"; } });
  const r = await send("https://10.0.0.1/x", "{}");
  assert.equal(r.ok, false);
  assert.equal(r.permanent, true);
  assert.equal(resolved, 0);
  assert.equal(calls.length, 0);
});

test("send: http:// wird abgelehnt (dauerhaft)", async () => {
  const { send, calls } = sender();
  const r = await send("http://hooks.example.test/x", "{}");
  assert.equal(r.ok, false);
  assert.equal(r.permanent, true);
  assert.equal(calls.length, 0);
});

test("send: Weiterleitung (3xx) wird nicht verfolgt und gilt als Fehler", async () => {
  const { send, calls } = sender({ transport: async (o) => ({ status: 302, body: "" }) });
  const r = await send("https://hooks.example.test/x", "{}");
  assert.equal(r.ok, false);
  assert.equal(r.permanent, true);
  assert.match(r.error, /Weiterleitung \(HTTP 302\) wird nicht verfolgt/);
  assert.equal(calls.length, 0);
});

test("send: Einordnung — 2xx ok; 4xx dauerhaft (außer 408/425/429); 5xx, 408, 429, Netzfehler vorübergehend", async () => {
  const cases = [[200, true, null], [202, true, null], [204, true, null], [400, false, true], [401, false, true], [403, false, true], [404, false, true], [410, false, true], [408, false, false], [425, false, false], [429, false, false], [500, false, false], [502, false, false], [503, false, false]];
  for (const [status, ok, permanent] of cases) {
    const { send } = sender({ transport: async () => ({ status, body: "" }) });
    const r = await send("https://hooks.example.test/x", "{}");
    assert.equal(r.ok, ok, `HTTP ${status}`);
    if (!ok) {
      assert.equal(r.permanent, permanent, `HTTP ${status}`);
      assert.match(r.error, new RegExp(`HTTP ${status}`));
    }
  }
  const net = sender({ transport: async () => ({ error: "ECONNREFUSED" }) });
  const r = await net.send("https://hooks.example.test/x", "{}");
  assert.deepEqual([r.ok, r.permanent, r.error], [false, false, "ECONNREFUSED"]);
  const unresolved = sender({ resolve: async () => { throw Object.assign(new Error("x"), { code: "EUNRESOLVED" }); } });
  const u = await unresolved.send("https://hooks.example.test/x", "{}");
  assert.deepEqual([u.ok, u.permanent, u.error], [false, false, "Hostname nicht auflösbar"]);
});

test("send: Slack-Fehlercode aus dem Antworttext wird genannt, sonstiger Antworttext nie (könnte die Adresse spiegeln)", async () => {
  const slack = sender({ transport: async () => ({ status: 404, body: "no_service" }) });
  assert.match((await slack.send("https://hooks.example.test/x", "{}")).error, /HTTP 404: no_service/);
  const echo = sender({ transport: async () => ({ status: 400, body: "Bad request for https://hooks.example.test/services/SECRETTOKEN" }) });
  const r = await echo.send("https://hooks.example.test/services/SECRETTOKEN", "{}");
  assert.equal(r.error, "HTTP 400");
  assert.doesNotMatch(JSON.stringify(r), /SECRETTOKEN/);
});

test("send: Fehlermeldungen enthalten nie die Adresse, nur den Host in r.host", async () => {
  const { send } = sender({ transport: async () => ({ status: 500, body: "" }) });
  const r = await send("https://hooks.example.test/services/SECRETTOKEN", "{}");
  assert.equal(r.host, "hooks.example.test");
  assert.doesNotMatch(JSON.stringify(r), /SECRETTOKEN|services/);
});

test("send: wirft der Transport, ist das ein vorübergehender Fehler, kein Absturz", async () => {
  const { send } = sender({ transport: async () => { throw new Error("kaputt https://hooks.example.test/geheim"); } });
  const r = await send("https://hooks.example.test/x", "{}");
  assert.equal(r.ok, false);
  assert.equal(r.permanent, false);
  assert.doesNotMatch(r.error, /geheim/);
});

// --- Echter Transport mit Attrappe für https.request ----------------------------------------------------
function fakeRequest(script) {
  const record = {};
  const request = (options, onResponse) => {
    record.options = options;
    const req = new EventEmitter();
    req.destroyed = false;
    req.destroy = () => { req.destroyed = true; record.reqDestroyed = true; };
    req.end = (payload) => { record.payload = payload; setImmediate(() => script({ req, onResponse, record })); };
    return req;
  };
  return { request, record };
}
function fakeResponse(statusCode) {
  const res = new EventEmitter();
  res.statusCode = statusCode;
  res.destroy = () => { res.destroyed = true; };
  return res;
}

test("Transport: POST an Host mit festem lookup (DNS-Pinning), ohne Agent, mit Content-Length", async () => {
  const { request, record } = fakeRequest(({ onResponse }) => {
    const res = fakeResponse(200);
    onResponse(res);
    res.emit("data", Buffer.from("ok"));
    res.emit("end");
  });
  const t = S.createTransport({ request });
  const r = await t({ url: "https://Hooks.Example.test:8443/a/b?c=1", ip: "203.0.113.9", headers: { "Content-Type": "application/json" }, body: "{\"x\":\"ü\"}", timeoutMs: 5000, maxResponse: 65536 });
  assert.deepEqual(r, { status: 200, body: "ok" });
  const o = record.options;
  assert.equal(o.protocol, "https:");
  assert.equal(o.hostname, "hooks.example.test", "TLS prüft weiter den Namen");
  assert.equal(o.port, "8443");
  assert.equal(o.path, "/a/b?c=1");
  assert.equal(o.method, "POST");
  assert.equal(o.agent, false);
  assert.equal(o.headers["Content-Length"], String(Buffer.byteLength("{\"x\":\"ü\"}")));
  assert.equal(o.timeout, 5000);
  await new Promise((resolve) => o.lookup("hooks.example.test", {}, (err, address, family) => { assert.equal(err, null); assert.equal(address, "203.0.113.9"); assert.equal(family, 4); resolve(); }));
  await new Promise((resolve) => o.lookup("hooks.example.test", { all: true }, (err, list) => { assert.deepEqual(list, [{ address: "203.0.113.9", family: 4 }]); resolve(); }));
  assert.equal(record.payload.toString("utf8"), "{\"x\":\"ü\"}");
});

test("Transport: Antwort über 64 KB wird abgeschnitten und abgebrochen; der Status zählt", async () => {
  const { request } = fakeRequest(({ onResponse }) => {
    const res = fakeResponse(200);
    onResponse(res);
    res.emit("data", Buffer.alloc(40 * 1024, 97));
    res.emit("data", Buffer.alloc(40 * 1024, 98));
    res.emit("data", Buffer.alloc(40 * 1024, 99));
    res.emit("end");
  });
  const t = S.createTransport({ request });
  const r = await t({ url: "https://hooks.example.test/x", ip: "203.0.113.9", headers: {}, body: "{}", timeoutMs: 5000, maxResponse: 64 * 1024 });
  assert.equal(r.status, 200);
  assert.equal(r.truncated, true);
  assert.equal(r.body, undefined, "abgeschnittene Antwort wird nicht ausgewertet");
});

test("Transport: Zeitüberschreitung (keine Antwort) bricht ab und meldet es", async () => {
  const { request, record } = fakeRequest(() => { /* antwortet nie */ });
  const t = S.createTransport({ request });
  const r = await t({ url: "https://hooks.example.test/x", ip: "203.0.113.9", headers: {}, body: "{}", timeoutMs: 30, maxResponse: 65536 });
  assert.match(r.error, /Zeitüberschreitung/);
  assert.equal(record.reqDestroyed, true);
});

test("Transport: Socket-Timeout-Ereignis und Verbindungsfehler werden zu kurzen Meldungen ohne Adresse", async () => {
  const a = S.createTransport({ request: fakeRequest(({ req }) => req.emit("timeout")).request });
  assert.match((await a({ url: "https://hooks.example.test/x", ip: "203.0.113.9", headers: {}, body: "{}", timeoutMs: 5000, maxResponse: 1024 })).error, /Zeitüberschreitung/);
  const b = S.createTransport({ request: fakeRequest(({ req }) => req.emit("error", Object.assign(new Error("connect ECONNREFUSED https://hooks.example.test/geheim"), { code: "ECONNREFUSED" }))).request });
  const r = await b({ url: "https://hooks.example.test/geheim", ip: "203.0.113.9", headers: {}, body: "{}", timeoutMs: 5000, maxResponse: 1024 });
  assert.equal(r.error, "ECONNREFUSED");
  const c = S.createTransport({ request: fakeRequest(({ req }) => req.emit("error", new Error("irgendwas mit https://hooks.example.test/geheim"))).request });
  assert.equal((await c({ url: "https://hooks.example.test/geheim", ip: "203.0.113.9", headers: {}, body: "{}", timeoutMs: 5000, maxResponse: 1024 })).error, "Verbindungsfehler");
});

test("Transport: Weiterleitung wird nicht verfolgt — der 302 kommt als Status zurück, es gibt keine zweite Anfrage", async () => {
  let requests = 0;
  const { request } = fakeRequest(({ onResponse }) => {
    requests += 1;
    const res = fakeResponse(302);
    res.headers = { location: "https://169.254.169.254/latest/meta-data/" };
    onResponse(res);
    res.emit("end");
  });
  const r = await S.createTransport({ request })({ url: "https://hooks.example.test/x", ip: "203.0.113.9", headers: {}, body: "{}", timeoutMs: 5000, maxResponse: 1024 });
  assert.equal(r.status, 302);
  assert.equal(requests, 1);
});
