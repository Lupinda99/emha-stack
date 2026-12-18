"use strict";
// Paket service-auth: /api/internal/* von settings mit Dienst-Token — Allowlist je Pfad
// (lib/internal-callers.js), customers bekommt von /users nur Kennung und Namen, strict lehnt die
// alte Geheimnis-Matrix ab, die Oberfläche bleibt am Proxy-Geheimnis.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const H = require("./helper");

function pair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return {
    priv: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    pub: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}
const KEYS = Object.fromEntries(["settings", "doku", "customers", "profile", "status", "tickets", "speak", "portal", "share", "pass", "lookup", "labels", "know"].map((a) => [a, pair()]));

H.setup("settings-service-auth-");
process.env.SERVICE_KEY_SETTINGS = KEYS.settings.priv;
process.env.SERVICE_PUBKEYS = Object.entries(KEYS).map(([a, k]) => `${a}:${k.pub}`).join(",");
const { createApp } = require("../server");
const sa = require("@emha/stack-core/service-auth");
const { createClient, createDirectory } = require("../lib/authentik");
const { createFakeAuthentik } = require("../lib/authentik/fake");
const { ROUTES } = require("../lib/internal-callers");

const T = (iss) => ({ "X-Service-Token": sa.signServiceToken({ iss, aud: "settings", env: { [`SERVICE_KEY_${iss.toUpperCase()}`]: KEYS[iss].priv } }) });

let server;
let base;
let fake;
const call = H.caller(() => base);

before(async () => {
  fake = createFakeAuthentik({ token: "t-sa" });
  await fake.listen(3533);
  const usersDirectory = createDirectory({
    client: createClient({ baseUrl: "http://127.0.0.1:3533", token: "t-sa", publicHost: "auth.example.test" }),
    cacheMs: 0,
  });
  server = await H.listen(createApp({ directory: H.fakeDirectory(), usersDirectory, deps: { lookup: H.fakeLookup, nodemailer: H.fakeNodemailer() } }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (server) server.close();
  if (fake) await fake.close();
});

test("Token öffnet nur die Pfade seines Absenders, ganz ohne Geheimnis", async () => {
  assert.equal((await call("GET", "/api/internal/mail/status", { headers: T("status") })).status, 200);
  assert.equal((await call("GET", "/api/internal/user-notifications?user=b.keller", { headers: T("profile") })).status, 200);
  // status darf keine Nutzereinstellungen lesen, tickets keine Tenants (403).
  assert.equal((await call("GET", "/api/internal/user-notifications?user=b.keller", { headers: T("status") })).status, 403);
  assert.equal((await call("GET", "/api/internal/m365/tenants", { headers: T("tickets") })).status, 403);
  // speak liest nur die Firmenangaben (Bundesland der Feiertags-Vorbelegung), sonst nichts.
  assert.equal((await call("GET", "/api/internal/company", { headers: T("speak") })).status, 200);
  assert.equal((await call("GET", "/api/internal/mail/status", { headers: T("speak") })).status, 403);
  assert.equal((await call("GET", "/api/internal/company", { headers: T("customers") })).status, 403);
  // portal liest nur seine engen Firmenpfade (Fuß: Name, Telefon, Impressum, Datenschutz), nie die ganze Firma.
  assert.equal((await call("GET", "/api/internal/company/portal-public", { headers: T("portal") })).status, 200);
  assert.equal((await call("GET", "/api/internal/company/privacy-url", { headers: T("portal") })).status, 200);
  assert.equal((await call("GET", "/api/internal/company", { headers: T("portal") })).status, 403);
  assert.equal((await call("GET", "/api/internal/company/portal-public", { headers: T("tickets") })).status, 403);
  // share und pass lesen dieselbe schmale Antwort für den Ausweg der Abrufseiten (customer-exit) — nur sie, nie die ganze Firma.
  for (const app of ["share", "pass"]) {
    assert.equal((await call("GET", "/api/internal/company/portal-public", { headers: T(app) })).status, 200, app);
    assert.equal((await call("GET", "/api/internal/company/privacy-url", { headers: T(app) })).status, 403, app);
    assert.equal((await call("GET", "/api/internal/company/logo", { headers: T(app) })).status, 403, app);
  }
  // pass bekommt dadurch nicht die ganze Firma (share liest sie seit je für die Mail-Signatur, COMPANY).
  assert.equal((await call("GET", "/api/internal/company", { headers: T("pass") })).status, 403);
  // Wer sonst nichts mit Firmendaten zu tun hat, bleibt draußen.
  for (const app of ["lookup", "labels", "know", "profile"]) assert.equal((await call("GET", "/api/internal/company/portal-public", { headers: T(app) })).status, 403, app);
  // Ein Token öffnet nie die Oberfläche.
  assert.equal((await call("GET", "/api/me", { headers: { ...H.ADMIN, "X-Internal-Auth": "", ...T("doku") } })).status, 403);
});

test("Nutzerliste: doku vollständig, customers nur Kennung und Name", async () => {
  const full = await call("GET", "/api/internal/users", { headers: T("doku") });
  assert.equal(full.status, 200);
  assert.ok(full.data.users.some((u) => "uid" in u));
  const staff = await call("GET", "/api/internal/users", { headers: T("customers") });
  assert.equal(staff.status, 200);
  for (const u of staff.data.users) assert.deepEqual(Object.keys(u).sort(), ["name", "username"]);
});

test("nur Tokens: altes Geheimnis allein → 403, Token weiter; nicht erlaubter Absender → 403", async () => {
  const warn = console.warn;
  const lines = [];
  console.warn = (m) => lines.push(String(m));
  try {
    assert.equal((await call("GET", "/api/internal/mail/status", { headers: { "X-Internal-Auth": "internal-test" } })).status, 403, "altes SETTINGS_INTERNAL_SECRET allein");
    assert.equal((await call("GET", "/api/internal/mail/status", { headers: T("status") })).status, 200);
    assert.equal((await call("GET", "/api/internal/user-notifications?user=b.keller", { headers: T("status") })).status, 403);
    // Oberfläche (Caddy) bleibt am Proxy-Geheimnis, auch unter strict.
    assert.equal((await call("GET", "/api/me", { headers: H.ADMIN })).status, 200);
  } finally {
    console.warn = warn;
  }
});

test("Allowlist deckt jede interne Route von settings ab", async () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const files = [path.join(__dirname, "..", "server.js"), path.join(__dirname, "..", "routes", "m365.js")];
  const routes = files.flatMap((f) => [...fs.readFileSync(f, "utf8").matchAll(/app\.(get|post|put|patch|delete)\("\/api\/internal([^"]*)"/g)]
    .map((m) => ({ method: m[1].toUpperCase(), rel: m[2].replace(/:[a-z]+/gi, "x").toLowerCase() })));
  assert.ok(routes.length >= 20);
  for (const r of routes) assert.ok(ROUTES.some((x) => x.methods.includes(r.method) && x.re.test(r.rel)), `${r.method} /api/internal${r.rel}`);
});
