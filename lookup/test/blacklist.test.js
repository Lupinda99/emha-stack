"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { classify, checkZone } = require("../lib/blacklist");

test("Ablehnungscodes 127.255.255.252–255 sind keine Listung", () => {
  for (const code of ["127.255.255.252", "127.255.255.254", "127.255.255.255"]) {
    const r = classify([code]);
    assert.equal(r.state, "skipped", code);
    assert.equal(r.listed, false);
  }
});

test("echte Listung, Wildcard-Antwort und NXDOMAIN", () => {
  assert.deepEqual(classify(["127.0.0.2"]), { state: "listed", listed: true, code: "127.0.0.2" });
  assert.equal(classify(["93.184.216.34"]).state, "ok");
  assert.equal(classify(null, Object.assign(new Error("x"), { code: "ENOTFOUND" })).state, "ok");
  assert.equal(classify(null, Object.assign(new Error("x"), { code: "ENODATA" })).state, "ok");
});

test("Zeitüberschreitung und SERVFAIL sind Fehler, nicht „sauber“", () => {
  const t = classify(null, Object.assign(new Error("x"), { code: "ETIMEOUT" }));
  assert.equal(t.state, "error");
  assert.equal(t.reason, "Zeitüberschreitung");
  assert.equal(classify(null, Object.assign(new Error("x"), { code: "ESERVFAIL" })).state, "error");
});

test("checkZone fragt <umgedrehte IP>.<Zone> ab", async () => {
  let asked = null;
  const r = await checkZone("4.3.2.1", { zone: "zen.spamhaus.org", label: "Spamhaus ZEN" }, async (name) => {
    asked = name;
    return ["127.255.255.254"];
  });
  assert.equal(asked, "4.3.2.1.zen.spamhaus.org");
  assert.equal(r.list, "zen.spamhaus.org");
  assert.equal(r.label, "Spamhaus ZEN");
  assert.equal(r.state, "skipped");
});
