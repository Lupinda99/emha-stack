const test = require("node:test");
const assert = require("node:assert/strict");
const { isValidPrefix, parseRangeBody, createHibpLookup, createHibpHandler, UNAVAILABLE } = require("../lib/hibp");
const { rateLimiter } = require("../lib/ratelimit");

const SUFFIX_A = "A".repeat(35);
const SUFFIX_B = "B".repeat(35);
const RANGE_BODY = `${SUFFIX_A}:3\r\n${SUFFIX_B}:0\r\n${"c".repeat(35)}:12\r\nkaputt\r\n`;

function fakeFetch({ status = 200, body = RANGE_BODY, delayMs = 0 } = {}) {
  const calls = [];
  const impl = (url, opts) => {
    calls.push({ url, opts });
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => resolve({ ok: status >= 200 && status < 300, status, text: async () => body }), delayMs);
      if (opts && opts.signal) {
        opts.signal.addEventListener("abort", () => {
          clearTimeout(t);
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      }
    });
  };
  return { impl, calls };
}

function fakeRes() {
  return {
    code: 200,
    body: null,
    headers: {},
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
    type() { return this; },
    send(b) { this.body = b; return this; },
    set(k, v) { this.headers[k] = v; return this; },
  };
}
const silentLog = { warn() {} };

test("isValidPrefix: genau 5 Hex-Zeichen, Gross/Klein egal", () => {
  assert.equal(isValidPrefix("5BAA6"), true);
  assert.equal(isValidPrefix("5baa6"), true);
  assert.equal(isValidPrefix("5BAA"), false);
  assert.equal(isValidPrefix("5BAA61"), false);
  assert.equal(isValidPrefix("5BAAG"), false);
  assert.equal(isValidPrefix(""), false);
  assert.equal(isValidPrefix(undefined), false);
});

test("parseRangeBody: nur gueltige Zeilen, Padding (Zaehler 0) entfaellt, Suffix in Grossbuchstaben", () => {
  assert.deepEqual(parseRangeBody(RANGE_BODY), { [SUFFIX_A]: 3, ["C".repeat(35)]: 12 });
  assert.deepEqual(parseRangeBody(""), {});
  assert.deepEqual(parseRangeBody(undefined), {});
});

test("lookup schickt Praefix gross, Add-Padding und User-Agent an die Range-API", async () => {
  const f = fakeFetch();
  const lookup = createHibpLookup({ fetchImpl: f.impl });
  const result = await lookup("5baa6");
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, "https://api.pwnedpasswords.com/range/5BAA6");
  assert.equal(f.calls[0].opts.headers["Add-Padding"], "true");
  assert.ok(f.calls[0].opts.headers["User-Agent"]);
  assert.deepEqual(result, { [SUFFIX_A]: 3, ["C".repeat(35)]: 12 });
});

test("lookup lehnt ein ungueltiges Praefix ab, ohne fetch zu rufen", async () => {
  const f = fakeFetch();
  const lookup = createHibpLookup({ fetchImpl: f.impl });
  await assert.rejects(() => lookup("abc"), /Präfix/);
  assert.equal(f.calls.length, 0);
});

test("lookup bricht nach dem Timeout ab", async () => {
  const f = fakeFetch({ delayMs: 200 });
  const lookup = createHibpLookup({ fetchImpl: f.impl, timeoutMs: 20 });
  await assert.rejects(() => lookup("5BAA6"), (err) => err.name === "AbortError");
});

test("Handler: 200 mit Suffix-Liste und no-store", async () => {
  const f = fakeFetch();
  const handler = createHibpHandler({ lookup: createHibpLookup({ fetchImpl: f.impl }), log: silentLog });
  const res = fakeRes();
  await handler({ params: { prefix: "5baa6" } }, res);
  assert.equal(res.code, 200);
  assert.equal(res.headers["Cache-Control"], "private, no-store");
  assert.deepEqual(res.body, { prefix: "5BAA6", suffixes: { [SUFFIX_A]: 3, ["C".repeat(35)]: 12 } });
});

test("Handler: 400 bei falschem Praefix, fetch wird nicht gerufen", async () => {
  const f = fakeFetch();
  const handler = createHibpHandler({ lookup: createHibpLookup({ fetchImpl: f.impl }), log: silentLog });
  for (const bad of ["5BAA", "zzzzz", "../x", ""]) {
    const res = fakeRes();
    await handler({ params: { prefix: bad } }, res);
    assert.equal(res.code, 400, `Praefix ${JSON.stringify(bad)}`);
  }
  assert.equal(f.calls.length, 0);
});

test("Handler: Upstream-Fehler und Timeout werden zu 503 mit fester Meldung", async () => {
  const warnings = [];
  const log = { warn: (m) => warnings.push(m) };
  const down = createHibpHandler({ lookup: createHibpLookup({ fetchImpl: fakeFetch({ status: 500 }).impl }), log });
  let res = fakeRes();
  await down({ params: { prefix: "5BAA6" } }, res);
  assert.equal(res.code, 503);
  assert.deepEqual(res.body, { error: UNAVAILABLE });
  assert.equal(res.body.error, "Prüfdienst nicht erreichbar");

  const slow = createHibpHandler({ lookup: createHibpLookup({ fetchImpl: fakeFetch({ delayMs: 200 }).impl, timeoutMs: 20 }), log });
  res = fakeRes();
  await slow({ params: { prefix: "5BAA6" } }, res);
  assert.equal(res.code, 503);
  assert.deepEqual(res.body, { error: UNAVAILABLE });

  const netdown = createHibpHandler({ lookup: async () => { throw new Error("ENOTFOUND api.pwnedpasswords.com"); }, log });
  res = fakeRes();
  await netdown({ params: { prefix: "5BAA6" } }, res);
  assert.equal(res.code, 503);
  assert.doesNotMatch(JSON.stringify(res.body), /ENOTFOUND/, "keine internen Details an den Client");
  assert.equal(warnings.length, 3);
  assert.match(warnings[1], /Timeout/);
});

test("rateLimiter mit keyFn zaehlt je Nutzer, nicht je IP", () => {
  const limit = rateLimiter({ windowMs: 60000, max: 2, keyFn: (req) => req.user });
  const run = (user, ip = "10.0.0.1") => {
    const res = fakeRes();
    let passed = false;
    limit({ user, ip }, res, () => { passed = true; });
    return passed ? "ok" : res.code;
  };
  assert.equal(run("anna"), "ok");
  assert.equal(run("anna"), "ok");
  assert.equal(run("anna"), 429);
  assert.equal(run("bernd"), "ok", "anderer Nutzer hinter derselben IP bleibt frei");
  assert.equal(run("", "10.0.0.9"), "ok", "ohne Nutzer faellt der Schluessel auf die IP zurueck");
});
