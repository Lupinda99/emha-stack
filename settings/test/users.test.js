// Router „Benutzer & Rechte“ eigenständig: express + Authentik-Attrappe, Bausteine von server.js
// (requireAdmin, currentUser, audit, mail) hier nachgebaut wie im Vertrag Abschnitt 8.
"use strict";
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

const { createClient, createDirectory } = require("../lib/authentik");
const { createFakeAuthentik } = require("../lib/authentik/fake");
const usersRouter = require("../routes/users");

const AK_PORT = 3522;
const APP_PORT = 3521;
const base = `http://127.0.0.1:${APP_PORT}`;

let fake;
let server;
const auditLog = [];
const sent = [];
const mailState = { configured: true, fail: false };

function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}

before(async () => {
  process.env.BRAND_NAME = "Testfirma";
  process.env.DOMAIN = "example.test";
  fake = createFakeAuthentik({ token: "t-users" });
  await fake.listen(AK_PORT);
  const directory = createDirectory({
    client: createClient({ baseUrl: `http://127.0.0.1:${AK_PORT}`, token: "t-users", publicHost: "auth.example.test" }),
    cacheMs: 0,
  });
  const app = express();
  const currentUser = (req) => ({ username: headerUtf8(req, "X-Authentik-Username"), groups: headerUtf8(req, "X-Authentik-Groups").split("|") });
  const requireAdmin = (req, res, next) =>
    currentUser(req).groups.includes("admins") ? next() : res.status(403).json({ error: "nur-admins" });
  const audit = (e) => auditLog.push(e);
  const mail = {
    status: async () => ({ configured: mailState.configured }),
    send: async (msg) => {
      if (!mailState.configured) return { ok: false, error: "kein-konnektor" };
      if (mailState.fail) throw new Error("SMTP kaputt");
      sent.push(msg);
      return { ok: true, messageId: `<m${sent.length}@test>` };
    },
  };
  app.use("/api/users", usersRouter({ db: null, requireAdmin, audit, mail, currentUser, directory }));
  server = app.listen(APP_PORT, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
});
after(async () => {
  server.close();
  await fake.close();
});
beforeEach(() => {
  mailState.configured = true;
  mailState.fail = false;
});

const ANNA = { "X-Authentik-Username": "a.schmidt", "X-Authentik-Groups": "admins|tool-tickets" };
const BEN = { "X-Authentik-Username": "b.keller", "X-Authentik-Groups": "tool-tickets" };

async function call(method, path, { body, headers = ANNA } = {}) {
  const res = await fetch(base + "/api/users" + path, {
    method,
    headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : {} };
}

const userPk = (username) => fake.state.users.find((u) => u.username === username).pk;

test("Nicht-Admins bekommen 403", async () => {
  assert.equal((await call("GET", "/", { headers: BEN })).status, 403);
  assert.equal((await call("POST", "/", { headers: BEN, body: { name: "x" } })).status, 403);
});

test("Liste: interne Konten ausgeblendet, Module und Admin-Flag aufgelöst", async () => {
  const r = await call("GET", "/");
  assert.equal(r.status, 200);
  const names = r.data.users.map((u) => u.username);
  assert.deepEqual(names, ["a.schmidt", "b.keller", "c.wagner"]);
  const anna = r.data.users[0];
  assert.equal(anna.admin, true);
  assert.equal(anna.superuser, true);
  assert.deepEqual(anna.modules, ["doku", "tickets"]);
  assert.equal(r.data.me.username, "a.schmidt");
  assert.equal(r.data.me.superuser, true);
  assert.equal(r.data.mailConfigured, true);
  assert.deepEqual(r.data.adminGroup, { exists: true, superuser: true });
  assert.ok(r.data.modules.some((m) => m.slug === "tickets" && m.label === "Service Desk" && m.open === true));

  const all = await call("GET", "/?internal=1");
  const ak = all.data.users.find((u) => u.username === "akadmin");
  assert.equal(ak.readonly, true);
  assert.ok(all.data.users.some((u) => u.username === "svc-settings" && u.readonly));
});

test("Anlegen: Validierung lehnt ab, bevor Authentik gefragt wird", async () => {
  const n = fake.state.requests.filter((r) => r.method === "POST").length;
  const r = await call("POST", "/", { body: { name: "", username: "x y", email: "nope" } });
  assert.equal(r.status, 400);
  assert.ok(r.data.fields.name && r.data.fields.username && r.data.fields.email);
  assert.equal(fake.state.requests.filter((q) => q.method === "POST").length, n);
});

test("Anlegen mit Konnektor: Nutzer + Module in Authentik, Einladung per Mail, Link nicht in der Antwort", async () => {
  sent.length = 0;
  auditLog.length = 0;
  const r = await call("POST", "/", { body: { name: "Dora Neu", username: "d.neu", email: "d.neu@example.test", modules: ["tickets", "doku"] } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.user.username, "d.neu");
  assert.deepEqual(r.data.user.modules, ["doku", "tickets"]);
  assert.deepEqual(r.data.invite, { sent: true, to: "d.neu@example.test" });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].to, ["d.neu@example.test"]);
  assert.match(sent[0].subject, /Einladung zu Testfirma/);
  assert.match(sent[0].text, /https:\/\/auth\.example\.test\/if\/flow\//);
  assert.equal(sent[0].app, "settings");
  // Protokoll: angelegt + Einladung, aber nie der Link.
  assert.deepEqual(auditLog.map((e) => e.action), ["user.create", "user.invite"]);
  assert.equal(auditLog[0].actor, "a.schmidt");
  assert.equal(auditLog[0].target, "d.neu");
  assert.ok(!JSON.stringify(auditLog).includes("flow_token"));
});

test("Anlegen ohne Konnektor: Link einmalig in der Antwort", async () => {
  mailState.configured = false;
  const r = await call("POST", "/", { body: { name: "Emil Ohne", username: "e.ohne", email: "e@example.test", modules: [] } });
  assert.equal(r.status, 201);
  assert.equal(r.data.invite.sent, false);
  assert.match(r.data.invite.link, /^https:\/\/auth\.example\.test\//);
  assert.equal(r.data.invite.reason, "kein-konnektor");
  const last = auditLog[auditLog.length - 1];
  assert.equal(last.after.delivery, "link-angezeigt");
  assert.ok(!JSON.stringify(last).includes("flow_token"));
});

test("Anlegen: Mailfehler fällt auf Link zurück; doppelter Benutzername 409", async () => {
  mailState.fail = true;
  const r = await call("POST", "/", { body: { name: "Fritz", username: "f.fehl", email: "f@example.test" } });
  assert.equal(r.status, 201);
  assert.equal(r.data.invite.sent, false);
  assert.ok(r.data.invite.link);
  assert.equal((await call("POST", "/", { body: { name: "Dora", username: "d.neu", email: "d2@example.test" } })).status, 409);
});

test("Anlegen ohne Wiederherstellungs-Ablauf: Nutzer entsteht, Fehlerhinweis statt Link", async () => {
  fake.state.recoveryFlow = false;
  try {
    const r = await call("POST", "/", { body: { name: "Gina", username: "g.flow", email: "g@example.test" } });
    assert.equal(r.status, 201);
    assert.equal(r.data.invite.sent, false);
    assert.match(r.data.invite.error, /Wiederherstellungs-Ablauf/);
    assert.equal(r.data.invite.link, undefined);
    const reset = await call("POST", `/${userPk("b.keller")}/reset-password`);
    assert.equal(reset.status, 200);
    assert.match(reset.data.invite.error, /Wiederherstellungs-Ablauf/);
  } finally {
    fake.state.recoveryFlow = true;
  }
});

test("Bearbeiten: Name/E-Mail, Protokoll vorher/nachher", async () => {
  auditLog.length = 0;
  const pk = userPk("b.keller");
  const r = await call("PATCH", `/${pk}`, { body: { name: "Benjamin Keller", email: "ben@example.test" } });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.name, "Benjamin Keller");
  assert.deepEqual(auditLog[0], {
    actor: "a.schmidt",
    action: "user.update",
    target: "b.keller",
    before: { name: "Ben Keller", email: "b.keller@example.invalid" },
    after: { name: "Benjamin Keller", email: "ben@example.test" },
  });
  assert.equal((await call("PATCH", `/${pk}`, { body: { email: "kaputt" } })).status, 400);
  assert.equal((await call("PATCH", "/abc", { body: { name: "x" } })).status, 404);
  assert.equal((await call("PATCH", "/99999", { body: { name: "x" } })).status, 404);
});

test("Module ändern: fügt hinzu und entfernt nur die Differenz", async () => {
  const pk = userPk("b.keller"); // tickets, know
  fake.state.requests.length = 0;
  const r = await call("PUT", `/${pk}/access`, { body: { modules: ["tickets", "doku"], admin: false } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.user.modules, ["doku", "tickets"]);
  const writes = fake.state.requests.filter((q) => q.method === "POST").map((q) => q.path);
  assert.deepEqual(writes, ["/core/groups/g-doku/add_user/", "/core/groups/g-know/remove_user/"]);
  assert.equal((await call("PUT", `/${pk}/access`, { body: { modules: ["gibtsnicht"], admin: false } })).status, 400);
});

test("Schutz über die API: sich selbst admins entziehen / deaktivieren → 409", async () => {
  const me = userPk("a.schmidt");
  const r = await call("PUT", `/${me}/access`, { body: { modules: ["tickets"], admin: false } });
  assert.equal(r.status, 409);
  assert.equal(r.data.error, "selbst");
  assert.equal((await call("POST", `/${me}/deactivate`)).status, 409);
  assert.ok(fake.state.users.find((u) => u.username === "a.schmidt").groups.includes("g-admins"));
});

test("Schutz über die API: akadmin nur lesend", async () => {
  const r = await call("POST", `/${userPk("akadmin")}/deactivate`);
  assert.equal(r.status, 403);
  assert.equal(r.data.error, "intern");
  assert.equal((await call("POST", `/${userPk("svc-settings")}/reset-password`)).status, 403);
});

test("Schutz über die API: Superuser-Rechte und letzter aktiver Admin", async () => {
  const ben = userPk("b.keller");
  // Anna (Superuser) ernennt Ben zum Administrator und nimmt es wieder zurück.
  assert.equal((await call("PUT", `/${ben}/access`, { body: { modules: ["tickets"], admin: true } })).status, 200);
  assert.equal((await call("PUT", `/${ben}/access`, { body: { modules: ["tickets"], admin: false } })).status, 200);

  // Zoe ist per Kopfzeile Admin, in Authentik aber KEIN Superuser: darf Superuser nicht ändern
  // und niemanden zum Administrator machen (admins verleiht Superuser-Status).
  fake.state.users.push({ pk: 500, username: "z.boss", name: "Zoe Boss", email: "", is_active: true, type: "internal", groups: [], last_login: null });
  const ZOE = { "X-Authentik-Username": "z.boss", "X-Authentik-Groups": "admins" };
  assert.equal((await call("POST", `/${userPk("a.schmidt")}/deactivate`, { headers: ZOE })).data.error, "superuser");
  assert.equal((await call("PUT", `/${ben}/access`, { headers: ZOE, body: { modules: [], admin: true } })).data.error, "superuser");
  // Module eines normalen Nutzers ändern darf sie.
  assert.equal((await call("PUT", `/${ben}/access`, { headers: ZOE, body: { modules: ["tickets", "doku"], admin: false } })).status, 200);

  // akadmin verlässt admins → Anna ist die letzte aktive Administratorin. Yves ist Superuser
  // über eine andere Gruppe und versucht, sie zu deaktivieren bzw. herabzustufen.
  fake.state.users.find((u) => u.username === "akadmin").groups = [];
  fake.state.groups.push({ pk: "g-root", name: "root-ops", is_superuser: true });
  fake.state.users.push({ pk: 501, username: "y.root", name: "Yves Root", email: "", is_active: true, type: "internal", groups: ["g-root"], last_login: null });
  const YVES = { "X-Authentik-Username": "y.root", "X-Authentik-Groups": "admins" };
  const off = await call("POST", `/${userPk("a.schmidt")}/deactivate`, { headers: YVES });
  assert.equal(off.status, 409);
  assert.equal(off.data.error, "letzter-admin");
  const demote = await call("PUT", `/${userPk("a.schmidt")}/access`, { headers: YVES, body: { modules: [], admin: false } });
  assert.equal(demote.data.error, "letzter-admin");
  assert.ok(fake.state.users.find((u) => u.username === "a.schmidt").is_active);
});

test("Deaktivieren/Aktivieren mit Protokoll; Reset für Inaktive abgelehnt", async () => {
  auditLog.length = 0;
  const pk = userPk("d.neu");
  const off = await call("POST", `/${pk}/deactivate`);
  assert.equal(off.status, 200);
  assert.equal(off.data.user.active, false);
  assert.equal((await call("POST", `/${pk}/reset-password`)).status, 409);
  const on = await call("POST", `/${pk}/activate`);
  assert.equal(on.data.user.active, true);
  assert.deepEqual(auditLog.map((e) => e.action), ["user.deactivate", "user.activate"]);
  assert.deepEqual(auditLog[0].before, { active: true });
});

test("Race: zwei gleichzeitige Admin-Entzüge leeren admins nicht", async () => {
  // Genau zwei aktive Admins (Ben, Dora); handeln tut Yves (Superuser über root-ops, kein admins-Mitglied).
  const adminsBefore = fake.state.users.filter((u) => u.groups.includes("g-admins")).map((u) => u.username);
  for (const u of fake.state.users) u.groups = u.groups.filter((g) => g !== "g-admins");
  for (const name of ["b.keller", "d.neu"]) fake.state.users.find((u) => u.username === name).groups.push("g-admins");
  const YVES = { "X-Authentik-Username": "y.root", "X-Authentik-Groups": "admins" };
  try {
    const both = await Promise.all([
      call("POST", `/${userPk("b.keller")}/deactivate`, { headers: YVES }),
      call("POST", `/${userPk("d.neu")}/deactivate`, { headers: YVES }),
    ]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], JSON.stringify(both.map((r) => r.data)));
    const activeAdmins = fake.state.users.filter((u) => u.is_active && u.groups.includes("g-admins"));
    assert.equal(activeAdmins.length, 1);

    // Dasselbe über den Rechte-Entzug (Ben/Dora wieder aktiv).
    for (const name of ["b.keller", "d.neu"]) fake.state.users.find((u) => u.username === name).is_active = true;
    const both2 = await Promise.all([
      call("PUT", `/${userPk("b.keller")}/access`, { headers: YVES, body: { modules: [], admin: false } }),
      call("PUT", `/${userPk("d.neu")}/access`, { headers: YVES, body: { modules: [], admin: false } }),
    ]);
    assert.deepEqual(both2.map((r) => r.status).sort(), [200, 409]);
    assert.equal(fake.state.users.filter((u) => u.is_active && u.groups.includes("g-admins")).length, 1);
  } finally {
    for (const u of fake.state.users) {
      u.groups = u.groups.filter((g) => g !== "g-admins");
      if (adminsBefore.includes(u.username)) u.groups.push("g-admins");
      if (u.username === "b.keller" || u.username === "d.neu") u.is_active = true;
    }
  }
});

// Audit K1: nach Rechte-Entzug und Deaktivierung laufen die alten Gruppen in der Outpost-Sitzung
// weiter — deshalb beendet settings die Authentik-Sitzungen des Nutzers (best effort).
test("Rechte-Entzug beendet die Sitzungen des Nutzers; Hinzufügen und eigene Änderung nicht", async () => {
  const ben = userPk("b.keller");
  const anna = userPk("a.schmidt");
  const bulk = () => fake.state.requests.filter((q) => q.method === "DELETE" && q.path === "/core/authenticated_sessions/bulk_delete/");
  const benModules = fake.state.users.find((u) => u.pk === ben).groups.slice();
  try {
    fake.state.users.find((u) => u.pk === ben).groups = ["g-tickets"];
    fake.state.sessions = [{ uuid: "s1", user: ben }, { uuid: "s2", user: ben }, { uuid: "s3", user: anna }];
    fake.state.requests.length = 0;
    auditLog.length = 0;

    // Nur hinzufügen → Sitzungen bleiben.
    let r = await call("PUT", `/${ben}/access`, { body: { modules: ["tickets", "know"], admin: false } });
    assert.equal(r.status, 200);
    assert.equal(bulk().length, 0);
    assert.equal(fake.state.sessions.length, 3);
    assert.equal(auditLog[0].after.sessionsEnded, undefined);

    // Modul entziehen → genau Bens Sitzungen enden, Protokoll nennt die Anzahl.
    r = await call("PUT", `/${ben}/access`, { body: { modules: ["tickets"], admin: false } });
    assert.equal(r.status, 200);
    assert.equal(bulk().length, 1);
    assert.equal(bulk()[0].query, `?user_pks=${ben}`);
    assert.deepEqual(fake.state.sessions.map((s) => s.uuid), ["s3"]);
    assert.equal(auditLog[1].after.sessionsEnded, 2);
    assert.deepEqual(auditLog[1].after.removed, ["know"]);

    // Eigene Module entziehen → der handelnde Admin wird nicht abgemeldet.
    r = await call("PUT", `/${anna}/access`, { body: { modules: ["tickets"], admin: true } });
    assert.equal(r.status, 200);
    assert.equal(bulk().length, 1);
    assert.deepEqual(fake.state.sessions.map((s) => s.uuid), ["s3"]);
  } finally {
    fake.state.users.find((u) => u.pk === ben).groups = benModules;
    const a = fake.state.users.find((u) => u.pk === anna);
    if (!a.groups.includes("g-doku")) a.groups.push("g-doku");
  }
});

test("Sitzungen beenden ist best effort: fehlendes Recht → Änderung gilt trotzdem, Protokoll sagt fehler", async () => {
  const ben = userPk("b.keller");
  const benModules = fake.state.users.find((u) => u.pk === ben).groups.slice();
  fake.state.perms.delete("authentik_core.delete_authenticatedsession");
  try {
    fake.state.users.find((u) => u.pk === ben).groups = ["g-tickets", "g-know"];
    fake.state.sessions = [{ uuid: "s1", user: ben }];
    auditLog.length = 0;
    const r = await call("PUT", `/${ben}/access`, { body: { modules: ["tickets"], admin: false } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(r.data.user.modules, ["tickets"]);
    assert.equal(auditLog[0].after.sessionsEnded, "fehler");
    assert.equal(fake.state.sessions.length, 1);
  } finally {
    fake.state.perms.add("authentik_core.delete_authenticatedsession");
    fake.state.users.find((u) => u.pk === ben).groups = benModules;
  }
});

test("Deaktivieren beendet die Sitzungen (zusätzlich zu Authentik), Aktivieren nicht", async () => {
  const pk = userPk("d.neu");
  fake.state.sessions = [{ uuid: "s1", user: pk }];
  fake.state.requests.length = 0;
  auditLog.length = 0;
  const off = await call("POST", `/${pk}/deactivate`);
  assert.equal(off.status, 200);
  assert.equal(fake.state.sessions.length, 0);
  assert.equal(fake.state.requests.filter((q) => q.method === "DELETE").length, 1);
  assert.equal(typeof auditLog[0].after.sessionsEnded, "number");
  const on = await call("POST", `/${pk}/activate`);
  assert.equal(on.status, 200);
  assert.equal(fake.state.requests.filter((q) => q.method === "DELETE").length, 1);
  assert.equal(auditLog[1].after.sessionsEnded, undefined);
});

test("Passwort zurücksetzen: neuer Link per Mail (24 h)", async () => {
  sent.length = 0;
  fake.state.requests.length = 0;
  const r = await call("POST", `/${userPk("d.neu")}/reset-password`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.invite, { sent: true, to: "d.neu@example.test" });
  assert.match(sent[0].subject, /Passwort zurücksetzen/);
  const rec = fake.state.requests.find((q) => q.path.endsWith("/recovery/"));
  assert.deepEqual(rec.body, { token_duration: "hours=24" });
});

test("Authentik-Fehler werden übersetzt (fehlendes Recht, nicht erreichbar)", async () => {
  fake.state.failNext = { status: 403, body: { detail: "You do not have permission to perform this action." } };
  const r = await call("GET", "/");
  assert.equal(r.status, 502);
  assert.equal(r.data.error, "authentik-recht-fehlt");

  const app = express();
  const dead = createDirectory({ client: createClient({ baseUrl: "http://127.0.0.1:3527", token: "x" }) });
  app.use("/api/users", usersRouter({ requireAdmin: (q, s, n) => n(), currentUser: () => ({ username: "a" }), directory: dead }));
  const s = app.listen(3525, "127.0.0.1");
  await new Promise((res) => s.once("listening", res));
  try {
    const res = await fetch("http://127.0.0.1:3525/api/users/");
    assert.equal(res.status, 502);
    assert.equal((await res.json()).error, "authentik-nicht-erreichbar");
  } finally {
    s.close();
  }
});

test("Ohne Token: 503 mit Hinweis", async () => {
  const app = express();
  const none = createDirectory({ client: createClient({ baseUrl: "http://127.0.0.1:3527", token: "" }) });
  app.use("/api/users", usersRouter({ requireAdmin: (q, s, n) => n(), currentUser: () => "a", directory: none }));
  const s = app.listen(3526, "127.0.0.1");
  await new Promise((res) => s.once("listening", res));
  try {
    const res = await fetch("http://127.0.0.1:3526/api/users/");
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error, "authentik-nicht-eingerichtet");
  } finally {
    s.close();
  }
});
