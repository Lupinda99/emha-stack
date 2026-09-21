"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { createApp, validatePassword, PASSWORD_MIN } = require("../../lib/app");
const { loadRegistry } = require("../../lib/registry");

const SECRET = "test-internal-secret";
let server, port, dataDir;

async function api(method, urlPath, body) {
  const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
    method,
    headers: { "X-Internal-Auth": SECRET, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 204 etc. */ }
  return { status: res.status, json, text };
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sites-admin-app-test-"));
  const app = createApp({ dataDir, siteSuffix: ".sites.test", internalSecret: SECRET });
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  port = server.address().port;
});

after(async () => {
  await new Promise((r) => server.close(r));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test("validatePassword enforces 12-200 characters", () => {
  assert.equal(PASSWORD_MIN, 12);
  assert.equal(validatePassword("a".repeat(11)), false);
  assert.equal(validatePassword("a".repeat(12)), true);
  assert.equal(validatePassword("a".repeat(200)), true);
  assert.equal(validatePassword("a".repeat(201)), false);
  assert.equal(validatePassword(1234567890123), false);
});

test("requests without the internal secret are rejected", async () => {
  const res = await fetch(`http://127.0.0.1:${port}/api/clients`);
  assert.equal(res.status, 403);
});

test("POST rejects short passwords and bad slugs, accepts >= 12 chars", async () => {
  let r = await api("POST", "/api/clients", { slug: "kunde", label: "Kunde", password: "kurz1234567" });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /12-200 Zeichen/);
  r = await api("POST", "/api/clients", { slug: "__proto__", label: "Kunde" });
  assert.equal(r.status, 400);
  r = await api("POST", "/api/clients", { slug: "a", label: "Kunde" });
  assert.equal(r.status, 400, "one-character slug is too short");
  r = await api("POST", "/api/clients", { slug: "kunde", label: "Kunde", password: "genau-zwoelf" });
  assert.equal(r.status, 201);
  assert.equal(r.json.hasPassword, true);
  r = await api("POST", "/api/clients", { slug: "offen", label: "Offen" });
  assert.equal(r.status, 201);
  assert.equal(r.json.hasPassword, false);
  r = await api("POST", "/api/clients", { slug: "kunde", label: "Nochmal" });
  assert.equal(r.status, 409);
  // "constructor" ist syntaktisch gueltig, darf aber nicht als "bereits vergeben" gelten
  r = await api("POST", "/api/clients", { slug: "constructor", label: "C" });
  assert.equal(r.status, 201);
  r = await api("DELETE", "/api/clients/constructor");
  assert.equal(r.status, 204);
});

test("PATCH: prototype keys never reach the registry; short passwords rejected; 12+ accepted", async () => {
  let r = await api("PATCH", "/api/clients/__proto__", { password: "x" });
  assert.equal(r.status, 400);
  assert.equal(({}).passwordHash, undefined, "Object.prototype must stay clean");
  r = await api("PATCH", "/api/clients/constructor", { password: "zwoelf-zeichen!" });
  assert.equal(r.status, 404);
  assert.equal(typeof Object.prototype.constructor, "function");
  assert.equal(Object.prototype.constructor.passwordHash, undefined);
  r = await api("PATCH", "/api/clients/offen", { password: "elf-zeichen" });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /12-200 Zeichen/);
  r = await api("PATCH", "/api/clients/offen", { password: "zwoelf-zeichen!" });
  assert.equal(r.status, 200);
  assert.equal(r.json.hasPassword, true);
  r = await api("PATCH", "/api/clients/offen", { password: null });
  assert.equal(r.status, 200);
  assert.equal(r.json.hasPassword, false);
  r = await api("PATCH", "/api/clients/fehlt", { password: null });
  assert.equal(r.status, 404);
});

test("GET /api/clients lists only own object entries; DELETE validates the slug", async () => {
  const registry = loadRegistry(dataDir);
  assert.deepEqual(Object.keys(registry).sort(), ["kunde", "offen"]);
  let r = await api("GET", "/api/clients");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.map((c) => c.slug).sort(), ["kunde", "offen"]);
  assert.equal(r.json.find((c) => c.slug === "kunde").hasPassword, true);
  r = await api("DELETE", "/api/clients/__proto__");
  assert.equal(r.status, 400);
  r = await api("DELETE", "/api/clients/constructor");
  assert.equal(r.status, 404);
  r = await api("DELETE", "/api/clients/kunde");
  assert.equal(r.status, 204);
  assert.equal(fs.existsSync(path.join(dataDir, "kunde")), false);
});

test("without the internal secret a malformed body is never parsed: 403, not 400", async () => {
  const res = await fetch(`http://127.0.0.1:${port}/api/clients`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{ kaputt",
  });
  assert.equal(res.status, 403);
  const ok = await fetch(`http://127.0.0.1:${port}/api/clients`, {
    method: "POST",
    headers: { "X-Internal-Auth": SECRET, "Content-Type": "application/json" },
    body: "{ kaputt",
  });
  assert.equal(ok.status, 400, "with the secret the JSON parser answers 400");
});
