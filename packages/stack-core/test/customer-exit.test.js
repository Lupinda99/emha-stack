// customer-exit: Baustein „Ausweg für Endkunden“ (TX-10). Reine Funktionen und der Abruf mit
// Attrappe — nie ein Fehler, nie am Abruf hängen, alles escaped, keine Geheimnisse im Protokoll.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const kit = require("../service-auth-testkit");
const { createCustomerExit, renderExit, companyOf, portalUrlOf, SENTENCE, PATH } = require("../customer-exit");

const envFor = (extra = {}) => kit.install("share", { env: { DOMAIN: "example.test", ...extra } });
const json = (body, status = 200) => ({ ok: status < 200 || status >= 300 ? false : true, status, json: async () => body });
const settle = () => new Promise((resolve) => setImmediate(resolve));
const logger = () => { const lines = []; return { lines, warn: (m) => lines.push(String(m)), log() {} }; };

test("renderExit: ohne Firmendaten nur der Satz, kein Kontaktblock, kein Portal-Link", () => {
  const html = renderExit();
  assert.equal(html, `<div class="exit-help"><p class="exit-help-lead">${SENTENCE}</p></div>`);
  assert.equal(SENTENCE, "Bitten Sie den Absender um einen neuen Link.");
});

test("renderExit: Telefon als tel-Link (Ziffern und +), E-Mail als mailto, Firmenname, Portal-Link", () => {
  const html = renderExit({
    company: { name: "Muster IT GmbH", phone: "+49 (731) 123-45", email: "support@muster.example" },
    portalUrl: "https://portal.example.test",
  });
  assert.match(html, /href="tel:\+4973112345">\+49 \(731\) 123-45<\/a>/);
  assert.match(html, /<a href="mailto:support@muster\.example">support@muster\.example<\/a>/);
  assert.match(html, /Oder wenden Sie sich direkt an Muster IT GmbH:/);
  assert.match(html, /<a class="btn btn-ghost" href="https:\/\/portal\.example\.test">Zum Kundenportal<\/a>/);
  // Reihenfolge: Satz zuerst, dann Kontakt, dann Portal
  assert.ok(html.indexOf("exit-help-lead") < html.indexOf("exit-help-contact") && html.indexOf("exit-help-contact") < html.indexOf("exit-help-portal"));
});

test("renderExit: nur der Name ohne Kontaktwege erscheint als Zeile, nur Telefon ohne Namen als „uns“", () => {
  assert.match(renderExit({ company: { name: "Muster IT" } }), /<p class="exit-help-title">Muster IT<\/p>/);
  assert.doesNotMatch(renderExit({ company: { name: "Muster IT" } }), /exit-help-contact/);
  const phoneOnly = renderExit({ company: { phone: "0731 1234" } });
  assert.match(phoneOnly, /Oder wenden Sie sich direkt an uns:/);
  assert.doesNotMatch(phoneOnly, /mailto:/);
});

test("renderExit: alles aus Firmendaten und Portal-Adresse wird escaped, Fremdes fällt weg", () => {
  const html = renderExit({
    company: { name: `<img src=x onerror=alert(1)> & "Co"`, phone: `0731"><script>1</script>`, email: `a"b@x.example` },
    portalUrl: `https://portal.example.test/"><script>`,
  });
  assert.doesNotMatch(html, /<script|<img|onerror=alert\(1\)>|"><script/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt; &amp; &quot;Co&quot;/);
  // Telefon und E-Mail waren ungültig → kein Kontaktblock (nur der Name als Zeile)
  assert.doesNotMatch(html, /tel:|mailto:/);
  assert.doesNotMatch(html, /<script/);
});

test("companyOf: je Feld einzeln geprüft, zu lange Nummern verworfen statt gekürzt, Name gekürzt", () => {
  assert.deepEqual(companyOf({ name: "  Muster\n IT ", phone: "0731 1234", email: "a@b.example", extra: "x" }), { name: "Muster IT", phone: "0731 1234", email: "a@b.example" });
  assert.deepEqual(companyOf({ phone: "1".repeat(61) }), { name: null, phone: null, email: null });
  assert.equal(companyOf({ phone: "0731 abc" }).phone, null);
  assert.equal(companyOf({ phone: "javascript:1" }).phone, null);
  assert.equal(companyOf({ email: "kein-mail" }).email, null);
  assert.equal(companyOf({ email: "a b@x.example" }).email, null);
  // mailto: ein „?“ im lokalen Teil hängte Kopfzeilen an — fällt weg
  assert.equal(companyOf({ email: "a?cc=x@y.example" }).email, null);
  assert.equal(companyOf({ email: "vorname.name+it@firma.example" }).email, "vorname.name+it@firma.example");
  assert.equal(companyOf({ name: "N".repeat(300) }).name.length, 120);
  for (const bad of [null, undefined, "text", 5, [], [1]]) assert.deepEqual(companyOf(bad), { name: null, phone: null, email: null });
});

test("portalUrlOf: https://portal.<DOMAIN> aus der Umgebung, ungültige DOMAIN und fremde Schemata ohne Link", () => {
  assert.equal(portalUrlOf({ env: { DOMAIN: "example.test" } }), "https://portal.example.test");
  assert.equal(portalUrlOf({ env: { DOMAIN: "evil.test/x" } }), "");
  assert.equal(portalUrlOf({ env: {} }), "");
  assert.equal(portalUrlOf({ portalUrl: "https://hilfe.example.test/", env: {} }), "https://hilfe.example.test");
  assert.equal(portalUrlOf({ portalUrl: "javascript:alert(1)", env: { DOMAIN: "example.test" } }), "");
});

test("html: holt die Firmendaten per Dienst-Token, schickt keine Geheimnisse, cached, ruft nur den engen Pfad", async () => {
  const env = envFor();
  const calls = [];
  const log = logger();
  const exit = createCustomerExit({
    app: "share", env, log,
    fetchImpl: async (url, opts) => { calls.push({ url, headers: opts.headers }); return json({ name: "Muster IT", phone: "0731 1234", email: "support@muster.example", imprintUrl: "https://x.example/impressum", vatId: "DE1" }); },
  });
  const [a, b] = await Promise.all([exit.html(), exit.html()]);
  const c = await exit.html();
  assert.equal(calls.length, 1, "gleichzeitige und spätere Aufrufe teilen einen Abruf");
  assert.equal(calls[0].url, `http://settings:3000${PATH}`);
  assert.ok(calls[0].headers["X-Service-Token"], "Dienst-Token statt Geheimnis");
  assert.equal(calls[0].headers["X-Internal-Auth"], undefined);
  for (const html of [a, b, c]) {
    assert.match(html, /href="tel:07311234"/);
    assert.match(html, /mailto:support@muster\.example/);
    assert.doesNotMatch(html, /vatId|DE1|impressum/, "nur name, phone, email werden übernommen");
    assert.match(html, /Zum Kundenportal/);
  }
  assert.deepEqual(log.lines, []);
});

test("html: nach Ablauf der Zwischenspeicherzeit wird neu geholt, mit neuem Stand", async () => {
  const env = envFor();
  let t = 1_000_000;
  let n = 0;
  const exit = createCustomerExit({
    app: "share", env, log: logger(), now: () => t, ttlMs: 1000,
    fetchImpl: async () => json({ phone: n++ === 0 ? "0731 1111" : "0731 2222" }),
  });
  assert.match(await exit.html(), /0731 1111/);
  t += 500;
  assert.match(await exit.html(), /0731 1111/);
  t += 600;
  // Abgelaufen: der alte Stand kommt sofort, der neue wird im Hintergrund geholt.
  assert.match(await exit.html(), /0731 1111/);
  await exit.refresh();
  assert.match(await exit.html(), /0731 2222/);
});

test("html: abgelaufener Stand kommt sofort, auch wenn der neue Abruf hängt; der Abruf endet trotzdem", async () => {
  const env = envFor();
  let t = 2_000_000;
  let hang = false;
  let calls = 0;
  const exit = createCustomerExit({
    app: "share", env, log: logger(), now: () => t, ttlMs: 1000, failTtlMs: 1000, timeoutMs: 30,
    fetchImpl: () => { calls++; return hang ? new Promise(() => {}) : Promise.resolve(json({ phone: "0731 1234" })); },
  });
  assert.match(await exit.html(), /0731 1234/);
  t += 2000; hang = true;
  const t0 = Date.now();
  assert.match(await exit.html(), /0731 1234/);
  assert.ok(Date.now() - t0 < 25, "wartet nicht auf den hängenden Abruf");
  // Der hängende Abruf (fetch-Ersatz überhört das Abbruchsignal) wird nach der Zeitgrenze aufgegeben …
  await exit.refresh();
  assert.equal(exit.status().lastReason, "zeitueberschreitung");
  // … und nach failTtlMs gibt es einen neuen Versuch statt eines ewig offenen.
  t += 1500; hang = false;
  await exit.html();
  await exit.refresh();
  assert.equal(calls, 3);
});

test("html: Fehlschläge (Netz, 403, 500, kaputtes JSON) → nur der Satz, kein Fehler, Protokoll nur mit Code", async () => {
  const cases = [
    ["Netzfehler", async () => { throw new Error("connect ECONNREFUSED http://settings:3000/secret-path"); }, /nicht-erreichbar/],
    ["403", async () => json({}, 403), /http-403/],
    ["500", async () => json({}, 500), /http-500/],
    ["Zeitüberschreitung", async () => { const e = new Error("The operation was aborted due to timeout"); e.name = "TimeoutError"; throw e; }, /zeitueberschreitung/],
  ];
  for (const [name, fetchImpl, code] of cases) {
    const log = logger();
    const exit = createCustomerExit({ app: "share", env: envFor(), log, fetchImpl });
    const html = await exit.html();
    assert.equal(html.includes("Telefon") || html.includes("E-Mail"), false, name);
    assert.match(html, new RegExp(SENTENCE), name);
    assert.equal(log.lines.length, 1, name);
    assert.match(log.lines[0], code, name);
    assert.doesNotMatch(log.lines[0], /settings:3000|secret-path|X-Service-Token|ECONNREFUSED/, `${name}: keine Adresse und kein Fehlertext im Protokoll`);
  }
  // kaputtes JSON bei 200: ohne Daten, ohne Fehler
  const exit = createCustomerExit({ app: "share", env: envFor(), log: logger(), fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("x"); } }) });
  assert.match(await exit.html(), new RegExp(SENTENCE));
});

test("html: nach einem Fehlschlag erst nach failTtlMs wieder versuchen; der ältere Stand bleibt gültig", async () => {
  const env = envFor();
  let t = 5_000_000;
  let mode = "ok";
  let calls = 0;
  const exit = createCustomerExit({
    app: "share", env, log: logger(), now: () => t, ttlMs: 1000, failTtlMs: 5000,
    fetchImpl: async () => { calls++; if (mode === "fail") throw new Error("down"); return json({ phone: "0731 1234" }); },
  });
  assert.match(await exit.html(), /0731 1234/);
  t += 2000; mode = "fail";
  assert.match(await exit.html(), /0731 1234/, "älterer Stand bleibt bei Fehlschlag");
  assert.equal(calls, 2);
  await settle(); // der Abruf im Hintergrund ist durch
  t += 3000;
  await exit.html();
  assert.equal(calls, 2, "innerhalb von failTtlMs kein neuer Versuch");
  t += 3000; mode = "ok";
  await exit.html();
  await settle();
  assert.equal(calls, 3);
});

test("html: ein Abruf, der nie antwortet, hält die Seite nicht auf (Zeitgrenze)", async () => {
  const exit = createCustomerExit({ app: "share", env: envFor(), log: logger(), timeoutMs: 40, fetchImpl: () => new Promise(() => {}) });
  const t0 = Date.now();
  const html = await exit.html();
  assert.ok(Date.now() - t0 < 1000, "kehrt nach der Zeitgrenze zurück");
  assert.match(html, new RegExp(SENTENCE));
  assert.doesNotMatch(html, /tel:|mailto:/);
});

test("html: ohne eigenen Dienst-Schlüssel kein Abruf, nur der Satz (kein Eintrag im Protokoll)", async () => {
  let calls = 0;
  const log = logger();
  const exit = createCustomerExit({ app: "share", env: { DOMAIN: "example.test" }, log, fetchImpl: async () => { calls++; return json({}); } });
  const html = await exit.html();
  assert.equal(calls, 0);
  assert.equal(html, `<div class="exit-help"><p class="exit-help-lead">${SENTENCE}</p></div>`);
  assert.deepEqual(log.lines, []);
  assert.equal(exit.status().lastReason, "nicht-eingerichtet");
});

test("html: Portal-Link nur, wenn das Portal angebunden ist (SERVICE_OFF, fehlender Schlüssel, ungültige DOMAIN)", async () => {
  const fetchImpl = async () => json({ phone: "0731 1234" });
  const withPortal = createCustomerExit({ app: "share", env: envFor(), log: logger(), fetchImpl });
  assert.match(await withPortal.html(), /href="https:\/\/portal\.example\.test"/);
  const off = createCustomerExit({ app: "share", env: kit.install("share", { env: { DOMAIN: "example.test" }, off: ["portal"] }), log: logger(), fetchImpl });
  assert.doesNotMatch(await off.html(), /Zum Kundenportal/);
  const badDomain = createCustomerExit({ app: "share", env: envFor({ DOMAIN: "evil.test/x" }), log: logger(), fetchImpl });
  assert.doesNotMatch(await badDomain.html(), /Zum Kundenportal/);
  const explicit = createCustomerExit({ app: "share", env: envFor({ DOMAIN: "" }), portalUrl: "https://hilfe.example.test", log: logger(), fetchImpl });
  assert.match(await explicit.html(), /href="https:\/\/hilfe\.example\.test"/);
});

test("warm: holt im Hintergrund vor, ohne zu werfen", async () => {
  let calls = 0;
  const exit = createCustomerExit({ app: "pass", env: envFor(), log: logger(), fetchImpl: async () => { calls++; return json({ name: "Muster IT" }); } });
  exit.warm();
  await exit.refresh();
  assert.equal(calls, 1);
  assert.match(await exit.html(), /Muster IT/);
});
