// Design-Welle 5: Das ElevenLabs-Kontingent sieht nur die Administration. Die Entscheidung fällt auf dem Server:
// andere Konten bekommen weder Zahlen noch Tarif noch Hinweise zu API-Key-Rechten, und ElevenLabs wird für sie nicht gefragt.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.SPEAK_LIBRARY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "speak-quota-admin-"));
process.env.INTERNAL_SECRET = "test";
process.env.ELEVENLABS_API_KEY = "test-key";
require("@emha/stack-core/service-auth-testkit").off("speak", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "status", "tickets");
delete process.env.CUSTOMERS_URL;

const { app } = require("../server");
let server;
let base;
const realFetch = global.fetch;
const outbound = [];

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  global.fetch = async (url, opts) => {
    if (String(url).startsWith(base)) return realFetch(url, opts);
    outbound.push(String(url));
    return { ok: true, status: 200, json: async () => ({ tier: "creator", character_count: 10, character_limit: 100 }) };
  };
});
after(() => {
  global.fetch = realFetch;
  server.close();
});

const get = async (groups) => {
  const res = await realFetch(base + "/api/elevenlabs-quota", { headers: { "X-Internal-Auth": "test", "X-Authentik-Username": "u", "X-Authentik-Groups": groups } });
  return res.json();
};

test("Konto ohne Admin-Gruppe: keine Zahlen, kein Tarif, kein Aufruf bei ElevenLabs", async () => {
  const data = await get("techniker");
  assert.deepEqual(data, { available: false, reason: "admin_only" });
  assert.equal(outbound.length, 0);
});

test("Administration bekommt Kontingent und Tarif", async () => {
  const data = await get("techniker|admins");
  assert.equal(data.available, true);
  assert.equal(data.characterLimit, 100);
  assert.equal(outbound.length, 1);
});
