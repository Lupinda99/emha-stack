// Paket service-auth: interne Lesepfade von profile per Dienst-Token mit Absender je Pfad
// (Profile/Abwesenheiten tickets, Mitarbeiterkontakte emergency), alter Weg nur ohne strict,
// App-Sperre am Caddy-Geheimnis; settings-Client schickt Tokens.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

function pair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return {
    priv: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    pub: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}
const APPS = ["profile", "tickets", "emergency", "doku"];
const KEYS = Object.fromEntries(APPS.map((a) => [a, pair()]));
process.env.SERVICE_KEY_PROFILE = KEYS.profile.priv;
process.env.SERVICE_PUBKEYS = APPS.map((a) => `${a}:${KEYS[a].pub}`).join(",");

const sa = require("../lib/service-auth");
const { createApp } = require("../lib/app");
const { createSettingsClient } = require("../lib/settings-client");
const T = (iss) => ({ "X-Service-Token": sa.signServiceToken({ iss, aud: "profile", env: { [`SERVICE_KEY_${iss.toUpperCase()}`]: KEYS[iss].priv } }) });

const pool = {
  async query(sql) {
    if (/notfall_freigabe/.test(sql) || /LEFT JOIN/.test(sql)) return { rows: [] };
    if (/FROM user_profiles WHERE authentik_username/.test(sql)) return { rows: [] };
    return { rows: [{ "?column?": 1 }] };
  },
};
const settings = { connected: true, async users() { return { ok: true, status: 200, data: { users: [] } }; } };

async function withServer(fn) {
  const server = createApp({ pool, internalSecret: "app-secret", customersSecret: "cust-secret", settings }).listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}
const status = async (base, url, headers) => (await fetch(base + url, { headers })).status;

test("Absender je Pfad, Übergang und strict", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    await withServer(async (base) => {
      assert.equal(await status(base, "/api/internal/profiles/jmueller", T("tickets")), 200);
      assert.equal(await status(base, "/api/internal/profiles/jmueller", T("emergency")), 404);
      assert.equal(await status(base, "/api/internal/staff-contacts", T("emergency")), 200);
      assert.equal(await status(base, "/api/internal/staff-contacts", T("doku")), 404);
      assert.equal(await status(base, "/api/internal/profiles/jmueller", { "X-Internal-Auth": "cust-secret" }), 200, "Übergang");
      process.env.SERVICE_AUTH_STRICT = "1";
      try {
        assert.equal(await status(base, "/api/internal/profiles/jmueller", { "X-Internal-Auth": "cust-secret" }), 404);
        assert.equal(await status(base, "/api/internal/profiles/jmueller", T("tickets")), 200);
        assert.equal(await status(base, "/api/me", { ...T("tickets"), "X-Authentik-Username": "a" }), 403, "Token öffnet die App-Sperre nicht");
      } finally {
        delete process.env.SERVICE_AUTH_STRICT;
      }
    });
  } finally {
    console.warn = warn;
  }
});

test("settings-Client schickt ein Token (iss profile, aud settings) und im Übergang das Geheimnis", async () => {
  let seen;
  const fetchImpl = async (url, init) => { seen = init.headers; return new Response("{}", { status: 200 }); };
  const client = createSettingsClient({ secret: "settings-secret", fetchImpl });
  await client.users();
  assert.deepEqual(sa.verifyServiceToken(seen["X-Service-Token"], { aud: "settings", env: { SERVICE_PUBKEYS: process.env.SERVICE_PUBKEYS } }), { ok: true, iss: "profile" });
  assert.equal(seen["X-Internal-Auth"], "settings-secret");
});
