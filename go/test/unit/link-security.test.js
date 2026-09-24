const test = require("node:test");
const assert = require("node:assert/strict");
const {
  hashPassword, verifyPassword,
  unlockToken, isUnlocked, unlockCookieName, readUnlockCookie,
  createAttemptLimiter, clickLimitReached, deviceBuckets, matchRule, sanitizeRules,
} = require("../../lib/link-security");

test("hashPassword/verifyPassword: richtiges Passwort geht durch, falsches nicht, nie Klartext im Hash", () => {
  const hash = hashPassword("hunter2!");
  assert.match(hash, /^scrypt:[0-9a-f]+:[0-9a-f]+$/);
  assert.doesNotMatch(hash, /hunter2/);
  assert.equal(verifyPassword("hunter2!", hash), true);
  assert.equal(verifyPassword("falsch", hash), false);
  assert.equal(verifyPassword("", hash), false);
});

test("verifyPassword: kaputte/leere Hashes lehnen immer ab, statt zu werfen", () => {
  assert.equal(verifyPassword("x", null), false);
  assert.equal(verifyPassword("x", ""), false);
  assert.equal(verifyPassword("x", "nicht:im:richtigen-format"), false);
  assert.equal(verifyPassword("x", "scrypt:zz:zz"), false, "ungueltiges Hex darf nicht werfen");
});

test("hashPassword: zwei Hashes desselben Passworts unterscheiden sich (eigenes Salz je Aufruf)", () => {
  assert.notEqual(hashPassword("gleich"), hashPassword("gleich"));
});

test("unlockToken/isUnlocked: nur der exakte Token zum (Link, Passwort-Hash)-Paar entsperrt", () => {
  const secret = "internal-secret";
  const hash = hashPassword("geheim");
  const token = unlockToken(secret, 42, hash);
  assert.equal(isUnlocked(secret, 42, hash, token), true);
  assert.equal(isUnlocked(secret, 43, hash, token), false, "anderer Link");
  assert.equal(isUnlocked(secret, 42, hashPassword("anderes"), token), false, "Passwort geaendert -> alter Cookie entsperrt nichts mehr");
  assert.equal(isUnlocked(secret, 42, hash, "falsch"), false);
  assert.equal(isUnlocked(secret, 42, hash, null), false);
  assert.equal(isUnlocked("", 42, hash, token), false, "ohne Secret nie entsperrt");
});

test("readUnlockCookie liest nur das zum Link gehoerende Cookie aus dem Cookie-Header", () => {
  const req = { header: () => `_gv=abc; ${unlockCookieName(7)}=${"a".repeat(64)}; other=1` };
  assert.equal(readUnlockCookie(req, 7), "a".repeat(64));
  assert.equal(readUnlockCookie(req, 8), null);
});

test("createAttemptLimiter: erlaubt N Versuche je Schluessel, dann false — andere Schluessel unberuehrt", () => {
  const limiter = createAttemptLimiter(3, 60000);
  const now = 1_000_000;
  assert.equal(limiter.allow("1.2.3.4|10", now), true);
  assert.equal(limiter.allow("1.2.3.4|10", now), true);
  assert.equal(limiter.allow("1.2.3.4|10", now), true);
  assert.equal(limiter.allow("1.2.3.4|10", now), false, "vierter Versuch im Fenster wird abgelehnt");
  assert.equal(limiter.allow("5.6.7.8|10", now), true, "andere IP, gleicher Link: eigenes Kontingent");
  assert.equal(limiter.allow("1.2.3.4|11", now), true, "gleiche IP, anderer Link: eigenes Kontingent");
  assert.equal(limiter.allow("1.2.3.4|10", now + 61000), true, "nach dem Fenster wieder erlaubt");
});

test("clickLimitReached: nur bei gesetztem positivem Limit und Zaehlerstand >= Limit", () => {
  assert.equal(clickLimitReached(null, 999), false, "kein Limit -> nie erreicht");
  assert.equal(clickLimitReached(undefined, 999), false);
  assert.equal(clickLimitReached(0, 999), false, "0 ist kein gueltiges Limit");
  assert.equal(clickLimitReached(5, 4), false, "unter dem Limit");
  assert.equal(clickLimitReached(5, 5), true, "genau am Limit -> erreicht");
  assert.equal(clickLimitReached(5, 6), true);
});

test("deviceBuckets: Mobile/Tablet -> mobile, Desktop -> desktop, plus iOS/Android als Zusatzbucket", () => {
  assert.deepEqual([...deviceBuckets({ device_type: "Mobile", os: "iOS" })].sort(), ["ios", "mobile"]);
  assert.deepEqual([...deviceBuckets({ device_type: "Tablet", os: "Android" })].sort(), ["android", "mobile"]);
  assert.deepEqual([...deviceBuckets({ device_type: "Desktop", os: "Windows" })], ["desktop"]);
  assert.deepEqual([...deviceBuckets({ device_type: "Sonstige", os: null })], []);
  assert.deepEqual([...deviceBuckets(undefined)], []);
});

test("matchRule: erste passende Regel gewinnt, Geraet UND Land muessen beide passen wenn beide gesetzt", () => {
  const rules = [
    { device: "ios", country: null, target_url: "https://example.test/ios" },
    { device: null, country: "DE", target_url: "https://example.test/de" },
    { device: "mobile", country: "US", target_url: "https://example.test/mobile-us" },
  ];
  assert.equal(matchRule(rules, { parsed: { device_type: "Mobile", os: "iOS" }, country: "FR" }), "https://example.test/ios");
  assert.equal(matchRule(rules, { parsed: { device_type: "Desktop", os: "Windows" }, country: "DE" }), "https://example.test/de");
  assert.equal(matchRule(rules, { parsed: { device_type: "Mobile", os: "Android" }, country: "US" }), "https://example.test/mobile-us");
  assert.equal(matchRule(rules, { parsed: { device_type: "Mobile", os: "Android" }, country: "FR" }), null, "keine Regel passt -> null");
  assert.equal(matchRule([], { parsed: {}, country: "DE" }), null);
  assert.equal(matchRule(null, {}), null);
});

test("matchRule: Laendercode wird case-insensitiv verglichen", () => {
  const rules = [{ device: null, country: "de", target_url: "https://example.test/de" }];
  assert.equal(matchRule(rules, { parsed: {}, country: "DE" }), "https://example.test/de");
});

test("sanitizeRules: leer/undefined -> leere Liste, unbekannte Felder verworfen", () => {
  assert.deepEqual(sanitizeRules(undefined), { rules: [], error: null });
  assert.deepEqual(sanitizeRules(null), { rules: [], error: null });
  assert.deepEqual(sanitizeRules([]), { rules: [], error: null });
});

test("sanitizeRules: gueltige Regel bleibt, Regel ohne Bedingung wird stillschweigend verworfen", () => {
  const { rules, error } = sanitizeRules([
    { device: "mobile", target_url: "https://example.test/m" },
    { target_url: "https://example.test/nichts" }, // weder device noch country -> raus
    { device: "unbekannt", target_url: "https://example.test/x" }, // ungueltiges device -> raus
  ]);
  assert.equal(error, null);
  assert.deepEqual(rules, [{ device: "mobile", country: null, target_url: "https://example.test/m" }]);
});

test("sanitizeRules: ungueltige Ziel-URL einer Regel lehnt ab (kein Teilspeichern)", () => {
  const { rules, error } = sanitizeRules([{ device: "mobile", target_url: "javascript:alert(1)" }]);
  assert.equal(rules, null);
  assert.match(error, /Ziel-URL/);
});

test("sanitizeRules: mehr als 20 Regeln lehnt ab", () => {
  const many = Array.from({ length: 21 }, () => ({ device: "mobile", target_url: "https://example.test/x" }));
  const { rules, error } = sanitizeRules(many);
  assert.equal(rules, null);
  assert.match(error, /Höchstens 20/);
});

test("sanitizeRules: nicht-Array -> Fehler statt stillschweigend leer", () => {
  const { rules, error } = sanitizeRules("nicht-array");
  assert.equal(rules, null);
  assert.ok(error);
});
