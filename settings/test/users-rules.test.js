// Schutzregeln, Validierung und Authentik-Client (gegen die Attrappe) — ohne Express.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

const { createClient, createDirectory, rules, modules } = require("../lib/authentik");
const { createFakeAuthentik, ALL_PERMS } = require("../lib/authentik/fake");

const PORT = 3523;
let fake;
let dir;

before(async () => {
  fake = createFakeAuthentik({ token: "t-rules" });
  await fake.listen(PORT);
  const client = createClient({ baseUrl: `http://127.0.0.1:${PORT}`, token: "t-rules", publicHost: "auth.example.test" });
  dir = createDirectory({ client });
});
after(() => fake.close());

const admin = { username: "a.schmidt", superuser: true };
const plainAdmin = { username: "x.admin", superuser: false };

test("Schutz: interne Konten sind nur lesend", () => {
  const r = rules.checkChange({ actor: admin, target: { username: "akadmin", internal: true }, action: "edit" });
  assert.equal(r.status, 403);
  assert.equal(r.code, "intern");
});

test("Schutz: Superuser nur durch Superuser änderbar", () => {
  const target = { username: "a.schmidt", superuser: true, active: true, admin: true };
  assert.equal(rules.checkChange({ actor: plainAdmin, target, action: "edit" }).code, "superuser");
  assert.equal(rules.checkChange({ actor: { username: "z.boss", superuser: true }, target, action: "edit" }), null);
});

test("Schutz: sich selbst nicht deaktivieren und nicht aus admins entfernen", () => {
  const me = { username: "A.Schmidt", superuser: true, active: true, admin: true };
  assert.equal(rules.checkChange({ actor: admin, target: me, action: "deactivate", activeAdminCount: 5 }).code, "selbst");
  assert.equal(rules.checkChange({ actor: admin, target: me, action: "access", removesAdmin: true, activeAdminCount: 5 }).code, "selbst");
  // Eigene Module ändern ohne Admin-Verlust ist erlaubt.
  assert.equal(rules.checkChange({ actor: admin, target: me, action: "access", activeAdminCount: 5 }), null);
});

test("Schutz: letzter aktiver Admin bleibt", () => {
  const other = { username: "b.boss", superuser: true, active: true, admin: true };
  assert.equal(rules.checkChange({ actor: admin, target: other, action: "deactivate", activeAdminCount: 1 }).code, "letzter-admin");
  assert.equal(rules.checkChange({ actor: admin, target: other, action: "access", removesAdmin: true, activeAdminCount: 1 }).code, "letzter-admin");
  assert.equal(rules.checkChange({ actor: admin, target: other, action: "deactivate", activeAdminCount: 2 }), null);
  // Ein inaktiver Admin zählt nicht, sein Entzug ist also nie „der letzte“.
  assert.equal(rules.checkChange({ actor: admin, target: { ...other, active: false }, action: "access", removesAdmin: true, activeAdminCount: 1 }), null);
});

test("Schutz: Administrator ernennen nur als Superuser, wenn admins Superuser verleiht", () => {
  const t = { username: "b.keller", superuser: false, active: true, admin: false };
  assert.equal(rules.checkChange({ actor: plainAdmin, target: t, action: "access", addsAdmin: true, adminGroupSuperuser: true }).code, "superuser");
  assert.equal(rules.checkChange({ actor: plainAdmin, target: t, action: "access", addsAdmin: true, adminGroupSuperuser: false }), null);
  assert.equal(rules.checkChange({ actor: admin, target: t, action: "access", addsAdmin: true, adminGroupSuperuser: true }), null);
});

test("Validierung: Anlegen lehnt fehlende/ungültige Felder und fremde Module ab", () => {
  const bad = rules.validateCreate({ name: "", username: "a b", email: "kein-at", modules: ["gibtsnicht"] }, ["tickets"]);
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.name && bad.errors.username && bad.errors.email && bad.errors.modules);
  assert.ok(rules.validateCreate({ name: "X", username: "svc-evil", email: "x@y.de" }, []).errors.username);
  const good = rules.validateCreate({ name: " Dora Neu ", username: "d.neu", email: "D.Neu@Example.de", modules: ["tickets", "tickets"], admin: true }, ["tickets"]);
  assert.deepEqual(good, { ok: true, value: { name: "Dora Neu", username: "d.neu", email: "d.neu@example.de", modules: ["tickets"], admin: true } });
  assert.equal(rules.validateEdit({}).ok, false);
  assert.equal(rules.validateEdit({ email: "x" }).ok, false);
  assert.equal(rules.validateAccess({ modules: ["tickets"] }, ["tickets"]).ok, false, "admin fehlt");
  assert.equal(rules.validateAccess({ modules: "tickets", admin: false }, ["tickets"]).ok, false);
});

test("Interne Konten werden erkannt", () => {
  for (const u of [{ username: "akadmin" }, { username: "svc-settings" }, { username: "ak-outpost-abc" }, { username: "outpost-x" }, { username: "x", type: "service_account" }, { username: "y", type: "internal_service_account" }])
    assert.equal(rules.isInternalAccount(u), true, u.username);
  assert.equal(rules.isInternalAccount({ username: "akadminx", type: "internal" }), false);
  assert.equal(rules.isInternalAccount({ username: "a.schmidt", type: "internal" }), false);
});

test("Module: bekannte Reihenfolge, unbekannte tool-Gruppen hinten, andere Gruppen nicht", () => {
  const list = modules.modulesFromGroups([
    { pk: 1, name: "tool-zzz" },
    { pk: 2, name: "tool-doku" },
    { pk: 3, name: "tool-customers" },
    { pk: 4, name: "admins" },
    { pk: 5, name: "tool-Böse Gruppe" },
  ]);
  assert.deepEqual(list.map((m) => m.slug), ["customers", "doku", "zzz"]);
  assert.equal(list[0].label, "Kunden");
  assert.equal(list[0].open, true);
  assert.equal(list[2].label, "zzz");
});

test("Client: Host-Kopf auf auth.<DOMAIN>, Link auf öffentliche Adresse umgeschrieben", async () => {
  fake.state.requests.length = 0;
  const link = await dir.recoveryLink(3, "hours=24");
  assert.match(link, /^https:\/\/auth\.example\.test\/if\/flow\/stack-recovery\/\?flow_token=/);
  const req = fake.state.requests.find((r) => r.path === "/core/users/3/recovery/");
  assert.equal(req.host, "auth.example.test");
  assert.equal(req.proto, "https");
  assert.deepEqual(req.body, { token_duration: "hours=24" });
});

test("Client: Paginierung liest alle Seiten", async () => {
  for (let i = 0; i < 230; i++)
    fake.state.users.push({ pk: 1000 + i, username: `massen.${i}`, name: `M ${i}`, email: "", is_active: true, type: "internal", groups: [], last_login: null });
  const users = await dir.listUsers();
  assert.equal(users.filter((u) => u.username.startsWith("massen.")).length, 230);
  fake.state.users = fake.state.users.filter((u) => !u.username.startsWith("massen."));
});

test("Directory: Superuser-Status gecacht, Fehler → false", async () => {
  assert.equal(await dir.isSuperuser("a.schmidt"), true);
  assert.equal(await dir.isSuperuser("b.keller"), false);
  assert.equal(await dir.isSuperuser("gibtsnicht"), false);
  const n = fake.state.requests.length;
  assert.equal(await dir.isSuperuser("a.schmidt"), true);
  assert.equal(fake.state.requests.length, n, "zweiter Aufruf aus dem Cache");
  const broken = createDirectory({ client: createClient({ baseUrl: "http://127.0.0.1:3528", token: "x" }) });
  assert.equal(await broken.isSuperuser("a.schmidt"), false);
});

test("Directory: aktive Admins zählen, Gruppenmitglieder für notify ohne Dienstkonten", async () => {
  assert.equal(await dir.activeAdminCount(), 2); // akadmin + a.schmidt
  const members = await dir.usersInGroup("tool-tickets");
  assert.deepEqual(members.map((m) => m.username).sort(), ["a.schmidt", "b.keller"]);
});

test("Client ohne Token: klarer Fehler statt Anfrage", async () => {
  const c = createClient({ baseUrl: `http://127.0.0.1:${PORT}`, token: "" });
  await assert.rejects(c.request("GET", "/core/users/"), (e) => e.code === "nicht-eingerichtet" && e.status === 503);
});

test("Attrappe erzwingt die Blueprint-Rechte (fehlt enable_group_superuser → abgelehnt)", async () => {
  const limited = createFakeAuthentik({ token: "t2", perms: ALL_PERMS.filter((p) => p !== "authentik_core.enable_group_superuser") });
  await limited.listen(3524);
  try {
    const d = createDirectory({ client: createClient({ baseUrl: "http://127.0.0.1:3524", token: "t2" }) });
    await assert.rejects(d.addToGroup("g-admins", 3), (e) => e.code === "keine-berechtigung");
    await d.addToGroup("g-doku", 3);
    assert.ok(limited.state.users.find((u) => u.pk === 3).groups.includes("g-doku"));
  } finally {
    await limited.close();
  }
});
