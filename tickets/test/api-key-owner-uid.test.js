// Audit C21: API-Schlüssel hängen zusätzlich an der Authentik-uid des Besitzers (owner_uid,
// Migration 202612030900). Wird ein Benutzername neu vergeben, gilt ein alter Schlüssel nicht für das
// neue Konto. Altschlüssel ohne uid gelten weiter und bekommen die uid beim ersten Abgleich.
const kit = require("@emha/stack-core/service-auth-testkit");
kit.install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status"] });
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-apikey-uid-"));
for (const k of ["SETTINGS_INTERNAL_SECRET", "SETTINGS_PERMS_SECRET", "STACK_PERMS_STRICT", "NODE_ENV", "STACK_ENV"]) delete process.env[k];
process.env.SETTINGS_URL = "http://127.0.0.1:9";

const K = require("../lib/api-keys");

const UID_ANNA = "a".repeat(64);
const UID_NEW = "b".repeat(64);

// settings-Attrappe: Benutzername → { active, uid } (uid weglassbar = älteres settings).
function settingsFake(accounts) {
  return async (url) => {
    const user = new URL(url).searchParams.get("user");
    const a = accounts[user];
    if (!a) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ username: user, active: a.active, ...(a.uid ? { uid: a.uid } : {}) }) };
  };
}

test("check(): gleiche uid aktiv, andere uid ersetzt, ohne gespeicherte oder gelieferte uid nur „aktiv“", async () => {
  kit.on("tickets", "settings");
  try {
    let t = 0;
    const accounts = { "a.schmidt": { active: true, uid: UID_ANNA }, alt: { active: true }, aus: { active: false, uid: UID_NEW } };
    const check = K.createOwnerCheck({ fetchImpl: settingsFake(accounts), now: () => t });
    assert.deepEqual(await check.check("a.schmidt", UID_ANNA), { state: "active", uid: UID_ANNA });
    assert.deepEqual(await check.check("a.schmidt", null), { state: "active", uid: UID_ANNA });
    assert.equal((await check.check("a.schmidt", UID_NEW)).state, "replaced");
    assert.deepEqual(await check.check("alt", UID_ANNA), { state: "active", uid: null }, "settings ohne uid: wie bisher");
    assert.equal((await check.check("aus", UID_NEW)).state, "inactive");
    assert.equal((await check.check("weg", UID_ANNA)).state, "inactive");
    // Name neu vergeben: nach Ablauf des Zwischenspeichers liefert settings eine neue uid.
    accounts["a.schmidt"] = { active: true, uid: UID_NEW };
    t = 2 * 60 * 1000;
    assert.equal((await check.check("a.schmidt", UID_ANNA)).state, "replaced");
    // Die einfache Form (Webhooks) bleibt true/false/null.
    assert.equal(await check("a.schmidt"), true);
    assert.equal(await check("aus"), false);
  } finally {
    kit.off("tickets", "settings");
  }
});

test("normUid: nur plausible Kennungen, sonst null", () => {
  assert.equal(K.normUid(UID_ANNA), UID_ANNA);
  assert.equal(K.normUid(` ${UID_ANNA} `), UID_ANNA);
  assert.equal(K.normUid(""), null);
  assert.equal(K.normUid(undefined), null);
  assert.equal(K.normUid("x y"), null);
  assert.equal(K.normUid("kurz"), null);
});

// Ab hier mit SQLite (better-sqlite3; läuft in der CI im Image).
test("öffentliche API: Schlüssel eines früheren Kontos → 403 owner_replaced; Altschlüssel bekommen die uid nachgetragen", async () => {
  const express = require("express");
  const { getDb } = require("../lib/db");
  const VIS = require("../lib/visibility");
  const PERMISSIONS = require("../lib/permissions");
  const PUBLIC_API = require("../lib/public-api");
  const db = getDb();
  const cols = db.prepare("PRAGMA table_info(api_keys)").all().map((c) => c.name);
  assert.ok(cols.includes("owner_uid"), "Migration legt owner_uid an");

  kit.on("tickets", "settings");
  let t = 0;
  const accounts = { "a.schmidt": { active: true, uid: UID_ANNA }, "b.alt": { active: true, uid: UID_ANNA.replace(/a/g, "c") } };
  const ownerActive = K.createOwnerCheck({ fetchImpl: settingsFake(accounts), now: () => t });
  const app = express();
  app.set("trust proxy", true);
  app.use(express.json());
  const api = PUBLIC_API.install(app, {
    db, VIS, PERMISSIONS, sync: null, baseUrl: "https://tickets.example.test", internalSecret: "x",
    dokuUrl: "http://doku.test", rateMax: 100, failMax: 50, ownerActive,
  });
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const me = async (k) => {
    const r = await fetch(`${base}/api/public/v1/me`, { headers: { Authorization: `Bearer ${k}` } });
    return { status: r.status, data: await r.json() };
  };
  try {
    const bound = api.store.create({ name: "Gebunden", scopes: ["tickets:read"], expiresAt: null, ipAllowlist: [] }, { username: "a.schmidt", uid: UID_ANNA });
    const legacy = api.store.create({ name: "Alt", scopes: ["tickets:read"], expiresAt: null, ipAllowlist: [] }, { username: "b.alt" });
    assert.equal(db.prepare("SELECT owner_uid FROM api_keys WHERE id = ?").get(bound.id).owner_uid, UID_ANNA);
    assert.equal(db.prepare("SELECT owner_uid FROM api_keys WHERE id = ?").get(legacy.id).owner_uid, null);

    assert.equal((await me(bound.apiKey)).status, 200);
    // Altschlüssel: gilt wie bisher, uid wird beim erfolgreichen Abgleich nachgetragen.
    assert.equal((await me(legacy.apiKey)).status, 200);
    assert.equal(db.prepare("SELECT owner_uid FROM api_keys WHERE id = ?").get(legacy.id).owner_uid, accounts["b.alt"].uid);

    // Beide Konten gelöscht, Namen neu vergeben → andere uid.
    accounts["a.schmidt"] = { active: true, uid: UID_NEW };
    accounts["b.alt"] = { active: true, uid: UID_NEW };
    t = 2 * 60 * 1000;
    for (const k of [bound.apiKey, legacy.apiKey]) {
      const r = await me(k);
      assert.equal(r.status, 403);
      assert.equal(r.data.error.code, "owner_replaced");
    }
    // Nachtragen überschreibt nie eine gespeicherte uid.
    assert.equal(api.store.setOwnerUid(bound.id, UID_NEW), false);
    assert.equal(db.prepare("SELECT owner_uid FROM api_keys WHERE id = ?").get(bound.id).owner_uid, UID_ANNA);
    // Ein neuer Schlüssel des neuen Kontos gilt.
    const fresh = api.store.create({ name: "Neu", scopes: ["tickets:read"], expiresAt: null, ipAllowlist: [] }, { username: "a.schmidt", uid: UID_NEW });
    assert.equal((await me(fresh.apiKey)).status, 200);
  } finally {
    server.close();
    api.dispatcher.close();
    kit.off("tickets", "settings");
  }
});

test("Verwaltung: neuer Schlüssel übernimmt X-Authentik-Uid des Anlegenden", async () => {
  const express = require("express");
  const { getDb } = require("../lib/db");
  const ADMIN = require("../lib/api-admin");
  const db = getDb();
  const store = K.createStore(db);
  const app = express();
  app.use(express.json());
  ADMIN.install(app, {
    authUser: (req) => ({ username: req.header("X-Authentik-Username"), name: "Anna" }),
    store,
    webhooks: { list: () => [], adminLog: () => [], keyReady: () => true },
    baseUrl: "https://tickets.example.test",
  });
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/settings/api-keys`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Authentik-Username": "a.schmidt", "X-Authentik-Uid": UID_ANNA },
      body: JSON.stringify({ name: "Mit uid", scopes: ["tickets:read"] }),
    });
    assert.equal(r.status, 201);
    const { id } = await r.json();
    assert.equal(db.prepare("SELECT owner_uid FROM api_keys WHERE id = ?").get(id).owner_uid, UID_ANNA);
  } finally {
    server.close();
  }
});
