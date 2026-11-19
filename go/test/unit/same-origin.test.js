const test = require("node:test");
const assert = require("node:assert/strict");
const { isCrossSite, sameOriginGuard } = require("@emha/stack-core/same-origin");

const req = (method, headers) => ({ method, get: (n) => headers[n.toLowerCase()] });
const res = () => ({ code: 0, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });

test("same-origin and user-initiated requests pass", () => {
  assert.equal(isCrossSite(req("POST", { "sec-fetch-site": "same-origin" })), false);
  assert.equal(isCrossSite(req("POST", { "sec-fetch-site": "none" })), false);
});
test("same-site and cross-site browser requests are blocked", () => {
  assert.equal(isCrossSite(req("POST", { "sec-fetch-site": "same-site" })), true);
  assert.equal(isCrossSite(req("POST", { "sec-fetch-site": "cross-site" })), true);
});
test("without Sec-Fetch-Site the Origin must match the host", () => {
  assert.equal(isCrossSite(req("POST", { origin: "https://go.example.org", host: "go.example.org" })), false);
  assert.equal(isCrossSite(req("POST", { origin: "https://evil.example.org", host: "go.example.org" })), true);
  assert.equal(isCrossSite(req("POST", { origin: "null", host: "go.example.org" })), true);
  assert.equal(isCrossSite(req("POST", { host: "go.example.org" })), false);
});
test("guard only rejects changing methods", () => {
  let passed = 0;
  sameOriginGuard(req("GET", { "sec-fetch-site": "cross-site" }), res(), () => passed++);
  const r = res();
  sameOriginGuard(req("POST", { "sec-fetch-site": "cross-site" }), r, () => passed++);
  assert.equal(passed, 1);
  assert.equal(r.code, 403);
});
