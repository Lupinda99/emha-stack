// Reiter „Werkzeuge": Kundenstamm-Einstellungen über die interne API von customers.
// Ein kleiner Stub spielt customers und merkt sich, was ankommt (Geheimnis, Akteur, Nutzlast).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("settings"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const H = require("./helper");

H.setup("settings-tools-");
const { createApp } = require("../server");
const { createCustomersClient } = require("../lib/customers");

const directory = H.fakeDirectory({
  users: {
    "a.schmidt": { username: "a.schmidt", name: "Anna Schmidt", email: "a.schmidt@example.test", isActive: true, isSuperuser: true },
    "b.keller": { username: "b.keller", name: "Ben Keller", email: "b.keller@example.test", isActive: true },
  },
});

const seen = [];
let state = { numberPrefix: "K-", trashDays: 30 };
let tags = [{ name: "Bau", color: "grau", count: 2 }];
let fieldsList = [{ id: "f1", key: "vertragsart", label: "Vertragsart", type: "text", options: [], required: false, order: 1 }];
let stubMode = "ok";

function customersStub() {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    seen.push({ method: req.method, path: req.path, auth: req.header("x-service-token"), actor: req.header("x-actor"), app: req.header("x-origin-app"), body: req.body });
    // wie customers seit vf-w3b-auth: nur ein gültiges Dienst-Token von settings
    const v = require("@emha/stack-core/service-auth").verifyServiceToken(req.header("x-service-token") || "", { aud: "customers" });
    if (stubMode === "reject" || !v.ok || v.iss !== "settings") return res.status(401).send("Unauthorized");
    if (stubMode === "boom") return res.status(500).json({ error: "SQLITE_BUSY: interne Details" });
    next();
  });
  app.get("/api/internal/settings", (req, res) => res.json({ ...state, nextNumberExample: `${state.numberPrefix}1001`, trashDaysMin: 7, trashDaysMax: 365, tagColors: ["grau", "rot"] }));
  app.put("/api/internal/settings", (req, res) => {
    if (req.body.trashDays !== undefined && req.body.trashDays < 7) return res.status(400).json({ error: "Papierkorb-Frist zwischen 7 und 365 Tagen" });
    state = { ...state, ...req.body };
    res.json({ ...state });
  });
  app.get("/api/internal/tags", (req, res) => res.json({ tags }));
  app.post("/api/internal/tags", (req, res) => {
    if (tags.some((t) => t.name.toLowerCase() === String(req.body.name).toLowerCase())) return res.status(409).json({ error: "Diesen Tag gibt es bereits" });
    tags.push({ ...req.body, count: 0 });
    res.status(201).json({ tag: { ...req.body, count: 0 } });
  });
  app.put("/api/internal/tags/:name", (req, res) => {
    const t = tags.find((x) => x.name === req.params.name);
    if (!t) return res.status(404).json({ error: "Nicht gefunden" });
    Object.assign(t, req.body);
    res.json({ tag: { name: t.name, color: t.color } });
  });
  app.delete("/api/internal/tags/:name", (req, res) => {
    const before = tags.length;
    tags = tags.filter((x) => x.name !== req.params.name);
    if (tags.length === before) return res.status(404).json({ error: "Nicht gefunden" });
    res.json({ ok: true });
  });
  app.get("/api/internal/fields", (req, res) => res.json({ fields: fieldsList }));
  app.post("/api/internal/fields", (req, res) => {
    const row = { id: `f${fieldsList.length + 1}`, key: String(req.body.label || "").toLowerCase().replace(/\s+/g, "_"), options: [], required: false, order: 0, ...req.body };
    fieldsList.push(row);
    res.status(201).json({ field: row });
  });
  app.put("/api/internal/fields/:id", (req, res) => {
    const f = fieldsList.find((x) => x.id === req.params.id);
    if (!f) return res.status(404).json({ error: "Nicht gefunden" });
    Object.assign(f, req.body);
    res.json({ field: f });
  });
  app.delete("/api/internal/fields/:id", (req, res) => {
    const before = fieldsList.length;
    fieldsList = fieldsList.filter((x) => x.id !== req.params.id);
    if (fieldsList.length === before) return res.status(404).json({ error: "Nicht gefunden" });
    res.json({ ok: true });
  });
  return app;
}

let server;
let stub;
let base;
const call = H.caller(() => base);

before(async () => {
  stub = await H.listen(customersStub());
  const customersClient = createCustomersClient({ baseUrl: `http://127.0.0.1:${stub.address().port}`, secret: "cust-secret" });
  server = await H.listen(createApp({ directory, customersClient }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server && server.close();
  stub && stub.close();
});

test("nur Administratoren (frische Authentik-Auskunft), Gruppen-Header allein reicht nicht", async () => {
  const before = seen.length;
  assert.equal((await call("GET", "/api/tools/customers", { headers: H.USER })).status, 403);
  // b.keller mit gefälschter admins-Gruppe: der Server fragt Authentik, nicht den Header.
  const fake = { ...H.USER, "X-Authentik-Groups": "admins" };
  assert.equal((await call("PUT", "/api/tools/customers/settings", { headers: fake, body: { trashDays: 60 } })).status, 403);
  assert.equal((await call("POST", "/api/tools/customers/tags", { headers: fake, body: { name: "X" } })).status, 403);
  assert.equal((await call("DELETE", "/api/tools/customers/tags/Bau", { headers: fake })).status, 403);
  assert.equal((await call("POST", "/api/tools/customers/fields", { headers: fake, body: { label: "X", type: "text" } })).status, 403);
  assert.equal((await call("PUT", "/api/tools/customers/fields/f1", { headers: fake, body: { label: "X" } })).status, 403);
  assert.equal((await call("DELETE", "/api/tools/customers/fields/f1", { headers: fake })).status, 403);
  assert.equal(seen.length, before, "customers darf gar nicht erst gefragt werden");
});

test("ändernde Anfrage von fremder Seite wird abgelehnt (CSRF)", async () => {
  const foreign = { ...H.ADMIN, "Sec-Fetch-Site": "cross-site" };
  assert.equal((await call("PUT", "/api/tools/customers/settings", { headers: foreign, body: { trashDays: 60 } })).status, 403);
});

test("lesen: Einstellungen und Tags in einer Antwort", async () => {
  const r = await call("GET", "/api/tools/customers");
  assert.equal(r.status, 200);
  assert.equal(r.data.settings.numberPrefix, "K-");
  assert.deepEqual(r.data.settings.tagColors, ["grau", "rot"]);
  assert.equal(r.data.tags[0].name, "Bau");
  assert.equal(r.data.fields[0].label, "Vertragsart");
  assert.match(String(seen.at(-1).auth), /^v1\./);
  assert.equal(seen.at(-1).app, undefined, "kein alter Absendername mehr");
});

test("speichern: echter Nutzer als X-Actor, nur bekannte Felder, Protokoll in settings", async () => {
  const r = await call("PUT", "/api/tools/customers/settings", { body: { numberPrefix: "KD-", trashDays: 45, evil: "x" } });
  assert.equal(r.status, 200);
  assert.equal(r.data.numberPrefix, "KD-");
  const put = seen.filter((s) => s.method === "PUT" && s.path === "/api/internal/settings").at(-1);
  assert.equal(put.actor, "a.schmidt");
  assert.deepEqual(put.body, { numberPrefix: "KD-", trashDays: 45 });
  const audit = await call("GET", "/api/audit?action=tools.customers");
  const entry = audit.data.entries.find((e) => e.action === "tools.customers.settings");
  assert.ok(entry);
  assert.equal(entry.actor, "a.schmidt");
  assert.deepEqual(entry.before, { numberPrefix: "K-", trashDays: 30 });
  assert.deepEqual(entry.after, { numberPrefix: "KD-", trashDays: 45 });
});

test("Validierungsfehler des Kundenstamms kommen mit Text durch, ohne Protokolleintrag", async () => {
  const before = (await call("GET", "/api/audit?action=tools.customers")).data.entries.length;
  const r = await call("PUT", "/api/tools/customers/settings", { body: { trashDays: 3 } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Papierkorb-Frist/);
  assert.equal((await call("GET", "/api/audit?action=tools.customers")).data.entries.length, before);
});

test("Tags: anlegen, doppelt 409, umbenennen, löschen, unbekannt 404", async () => {
  assert.equal((await call("POST", "/api/tools/customers/tags", { body: { name: "Wartung", color: "rot" } })).status, 201);
  assert.equal((await call("POST", "/api/tools/customers/tags", { body: { name: "wartung" } })).status, 409);
  assert.equal((await call("PUT", "/api/tools/customers/tags/Wartung", { body: { name: "Wartungsvertrag" } })).status, 200);
  assert.equal((await call("DELETE", "/api/tools/customers/tags/Wartungsvertrag")).status, 200);
  assert.equal((await call("DELETE", "/api/tools/customers/tags/Gibtsnicht")).status, 404);
  const actions = (await call("GET", "/api/audit?action=tools.customers.tag")).data.entries.map((e) => e.action);
  assert.deepEqual(actions, ["tools.customers.tag.delete", "tools.customers.tag.update", "tools.customers.tag.create"]);
});

test("Zusatzfelder: anlegen, ändern, löschen, unbekannt 404, nur bekannte Felder weitergereicht", async () => {
  const created = await call("POST", "/api/tools/customers/fields", { body: { label: "Vertragsende", type: "date", required: true, order: 2, evil: "x" } });
  assert.equal(created.status, 201);
  const post = seen.filter((s) => s.method === "POST" && s.path === "/api/internal/fields").at(-1);
  assert.equal(post.actor, "a.schmidt");
  assert.deepEqual(post.body, { label: "Vertragsende", type: "date", required: true, order: 2 });

  assert.equal((await call("PUT", "/api/tools/customers/fields/f1", { body: { label: "Vertragsart (aktualisiert)" } })).status, 200);
  assert.equal((await call("DELETE", "/api/tools/customers/fields/f1")).status, 200);
  assert.equal((await call("DELETE", "/api/tools/customers/fields/gibtsnicht")).status, 404);

  const actions = (await call("GET", "/api/audit?action=tools.customers.field")).data.entries.map((e) => e.action);
  assert.deepEqual(actions, ["tools.customers.field.delete", "tools.customers.field.update", "tools.customers.field.create"]);
});

test("Umlaute im Benutzernamen kommen heil als X-Actor an", async () => {
  const umlaut = { ...H.ADMIN, "X-Authentik-Username": Buffer.from("jörg.müller", "utf8").toString("latin1") };
  const d = H.fakeDirectory({ users: { "jörg.müller": { username: "jörg.müller", isActive: true, isSuperuser: true } } });
  const app = createApp({ directory: d, customersClient: createCustomersClient({ baseUrl: `http://127.0.0.1:${stub.address().port}`, secret: "cust-secret" }) });
  const srv = await H.listen(app);
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/tools/customers/settings`, {
      method: "PUT",
      headers: { ...umlaut, "content-type": "application/json" },
      body: JSON.stringify({ trashDays: 30 }),
    });
    assert.equal(res.status, 200);
    const put = seen.filter((s) => s.method === "PUT" && s.path === "/api/internal/settings").at(-1);
    assert.equal(Buffer.from(put.actor, "latin1").toString("utf8"), "jörg.müller");
  } finally {
    srv.close();
  }
});

test("Fehler im Kundenstamm: 502 ohne interne Details; abgelehntes Token und fehlende Anbindung klar benannt", async () => {
  stubMode = "boom";
  try {
    const r = await call("GET", "/api/tools/customers");
    assert.equal(r.status, 502);
    assert.ok(!/SQLITE/.test(r.text));
  } finally {
    stubMode = "ok";
  }
  stubMode = "reject";
  try {
    const w = await createCustomersClient({ baseUrl: `http://127.0.0.1:${stub.address().port}` }).settings();
    assert.equal(w.status, 502);
    assert.match(w.data.error, /Dienst-Token ungültig/);
  } finally {
    stubMode = "ok";
  }
  const none = await require("@emha/stack-core/service-auth-testkit").without("settings", () => createCustomersClient({ baseUrl: "http://127.0.0.1:1" }).settings());
  assert.equal(none.status, 503);
  assert.match(none.data.error, /SERVICE_KEY_SETTINGS/);
  const down = await createCustomersClient({ baseUrl: "http://127.0.0.1:1", timeoutMs: 500 }).settings();
  assert.equal(down.status, 502);
});
