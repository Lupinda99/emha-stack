"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseSetCookie, analyzeCookies, serverLeaksVersion, gradeHttpSecurity } = require("../lib/http-security-score");

test("parseSetCookie: parses all flags", () => {
  const c = parseSetCookie("sid=abc123; Path=/; Secure; HttpOnly; SameSite=Lax");
  assert.equal(c.name, "sid");
  assert.equal(c.secure, true);
  assert.equal(c.httpOnly, true);
  assert.equal(c.sameSite, "lax");
});

test("parseSetCookie: missing flags default to false/null", () => {
  const c = parseSetCookie("track=xyz; Path=/");
  assert.equal(c.secure, false);
  assert.equal(c.httpOnly, false);
  assert.equal(c.sameSite, null);
});

test("analyzeCookies: handles multiple Set-Cookie headers and empty input", () => {
  assert.equal(analyzeCookies(undefined).length, 0);
  const result = analyzeCookies(["a=1; Secure", "b=2"]);
  assert.equal(result.length, 2);
  assert.equal(result[0].secure, true);
  assert.equal(result[1].secure, false);
});

test("serverLeaksVersion: flags a version number, not a bare product name", () => {
  assert.equal(serverLeaksVersion("Apache/2.4.41 (Ubuntu)"), true);
  assert.equal(serverLeaksVersion("nginx/1.18.0"), true);
  assert.equal(serverLeaksVersion("cloudflare"), false);
  assert.equal(serverLeaksVersion(null), false);
});

test("gradeHttpSecurity: unreachable or no HTTPS redirect is always F", () => {
  assert.equal(gradeHttpSecurity({ reachable: false, redirectsToHttps: false }), "F");
  assert.equal(gradeHttpSecurity({ reachable: true, redirectsToHttps: false }), "F");
});

test("gradeHttpSecurity: all headers present is A", () => {
  const grade = gradeHttpSecurity({
    reachable: true,
    redirectsToHttps: true,
    hsts: true,
    csp: true,
    xContentTypeOptions: true,
    xFrameOptions: true,
    referrerPolicy: true,
    permissionsPolicy: true,
    serverLeaksVersion: false,
    insecureCookieFound: false,
  });
  assert.equal(grade, "A");
});

test("gradeHttpSecurity: missing HSTS and CSP drops to C (100-15-15=70)", () => {
  const grade = gradeHttpSecurity({
    reachable: true,
    redirectsToHttps: true,
    hsts: false,
    csp: false,
    xContentTypeOptions: true,
    xFrameOptions: true,
    referrerPolicy: true,
    permissionsPolicy: true,
    serverLeaksVersion: false,
    insecureCookieFound: false,
  });
  assert.equal(grade, "C");
});

test("gradeHttpSecurity: insecure cookie over HTTPS is a heavy penalty", () => {
  const grade = gradeHttpSecurity({
    reachable: true,
    redirectsToHttps: true,
    hsts: true,
    csp: true,
    xContentTypeOptions: true,
    xFrameOptions: true,
    referrerPolicy: true,
    permissionsPolicy: true,
    serverLeaksVersion: false,
    insecureCookieFound: true,
  });
  assert.equal(grade, "B");
});

test("gradeHttpSecurity: nothing present at all is F", () => {
  const grade = gradeHttpSecurity({
    reachable: true,
    redirectsToHttps: true,
    hsts: false,
    csp: false,
    xContentTypeOptions: false,
    xFrameOptions: false,
    referrerPolicy: false,
    permissionsPolicy: false,
    serverLeaksVersion: true,
    insecureCookieFound: true,
  });
  assert.equal(grade, "F");
});
