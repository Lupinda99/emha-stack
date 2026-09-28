const test = require("node:test");
const assert = require("node:assert/strict");
const { isTestDomain, checkUrl } = require("../../lib/link-health");

// Design-Runde 2, Paket d2-klein: *.example/.test/.invalid und example.com sollen als
// "nicht prüfbar" laufen statt als "! Ziel kaputt" (Demo-/Beispiel-Links sind absichtlich
// unerreichbar, kein echter Befund).
test("isTestDomain: RFC-2606-Testdomains erkannt", () => {
  assert.equal(isTestDomain("kanzlei-muster.example"), true);
  assert.equal(isTestDomain("sub.musterbau.example"), true);
  assert.equal(isTestDomain("example.com"), true);
  assert.equal(isTestDomain("www.example.com"), true);
  assert.equal(isTestDomain("praxis.test"), true);
  assert.equal(isTestDomain("nichts.invalid"), true);
});

test("isTestDomain: echte Domains bleiben unangetastet", () => {
  assert.equal(isTestDomain("emha.app"), false);
  assert.equal(isTestDomain("kunde-example.de"), false, "enthaelt 'example' nur als Teilstring");
  assert.equal(isTestDomain("staeudle.com"), false);
});

test("checkUrl: Testdomain wird nie angefragt, Ergebnis ist nicht_pruefbar (kein DNS/HTTP noetig)", async () => {
  let requestCalled = false;
  const result = await checkUrl("https://kanzlei-muster.example/beratungstermin", {
    request: async () => { requestCalled = true; return { status: 200 }; },
    resolve: async () => { throw new Error("resolve() haette hier nie aufgerufen werden duerfen"); },
  });
  assert.equal(result.status, "nicht_pruefbar");
  assert.equal(requestCalled, false);
});

test("checkUrl: eine echte, aber unaufloesbare Domain bleibt kaputt (keine Regression)", async () => {
  const err = Object.assign(new Error("nicht gefunden"), { code: "ENOTFOUND" });
  const result = await checkUrl("https://nicht-existiert-emha-test.invalid-tld-xyz/", {
    resolve: async () => { throw err; },
  });
  assert.equal(result.status, "kaputt");
});
