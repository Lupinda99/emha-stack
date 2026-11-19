const { test } = require("node:test");
const assert = require("node:assert/strict");
const { isCrossSite, sameOriginGuard } = require("@emha/stack-core/sameOrigin");

function fakeReq(method, headers) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { method, get: (name) => lower[name.toLowerCase()] };
}

function run(method, headers) {
  let status = null;
  let passed = false;
  const res = { status: (s) => ((status = s), { json: () => {} }) };
  sameOriginGuard()(fakeReq(method, headers), res, () => (passed = true));
  return passed ? "next" : status;
}

test("Audit 2026-09-23: ändernde Anfrage von fremder Seite wird abgelehnt", () => {
  assert.equal(run("POST", { host: "know.example.test", "sec-fetch-site": "cross-site" }), 403);
  assert.equal(run("DELETE", { host: "know.example.test", "sec-fetch-site": "same-site" }), 403);
  assert.equal(run("PATCH", { host: "know.example.test", origin: "https://boese.example" }), 403);
  assert.equal(run("POST", { host: "know.example.test", origin: "null" }), 403);
});

test("gleiche Origin, GET und Container-Aufrufe ohne Browser-Header kommen durch", () => {
  assert.equal(run("POST", { host: "know.example.test", "sec-fetch-site": "same-origin" }), "next");
  assert.equal(run("POST", { host: "know.example.test", origin: "https://know.example.test" }), "next");
  assert.equal(run("GET", { host: "know.example.test", "sec-fetch-site": "cross-site" }), "next");
  assert.equal(run("POST", { host: "know:3000" }), "next");
  assert.equal(isCrossSite(fakeReq("POST", { host: "a", "sec-fetch-site": "none" })), false);
});
