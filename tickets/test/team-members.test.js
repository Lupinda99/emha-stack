// Gruppenmitglieder (Migration 31, Navigation Welle 3): Mitglieder setzen/lesen, in /api/me als
// teamIds sichtbar, Recht und Validierung. Ohne Netz, Kunde/Server direkt in der lokalen Tabelle.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-teammembers-"));
process.env.INTERNAL_SECRET = "test";
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
require("@emha/stack-core/service-auth-testkit").off("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const { createApp } = require("../server");
const { getDb, DEFAULT_TEAMS } = require("../lib/db");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example", "X-Authentik-Groups": "admins" };
const NO_PERM_AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Ben Keller", "X-Authentik-Email": "b@example", "X-Authentik-Groups": "tool-tickets" };

let server;
let base;
let db;

async function req(method, url, body, headers = AUTH) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
const get = (url, headers) => req("GET", url, null, headers);
const put = (url, body, headers) => req("PUT", url, body, headers);

before(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
});
after(() => server.close());

test("Mitglieder setzen und in /api/me sehen", async () => {
  assert.deepEqual(DEFAULT_TEAMS, ["Ad-hoc", "Werkstatt"]);
  const teams = await get("/api/teams");
  const werkstatt = teams.data.teams.find((t) => t.name === "Werkstatt");
  assert.deepEqual(werkstatt.members, []);
  const r = await put(`/api/teams/${werkstatt.id}/members`, { members: ["a.schmidt", "b.meier", "a.schmidt"] });
  assert.equal(r.status, 200);
  const after1 = (await get("/api/teams")).data.teams.find((t) => t.id === werkstatt.id);
  assert.deepEqual(after1.members, ["a.schmidt", "b.meier"]);
  assert.deepEqual((await get("/api/me")).data.teamIds, [werkstatt.id]);
});

test("ohne Recht 403, ungültige Namen 400, unbekanntes Team 404", async () => {
  assert.equal((await put(`/api/teams/1/members`, { members: ["x"] }, NO_PERM_AUTH)).status, 403);
  assert.equal((await put(`/api/teams/1/members`, { members: [""] })).status, 400);
  assert.equal((await put(`/api/teams/9999/members`, { members: [] })).status, 404);
});

test("Fix-Runde 1: fehlendes members-Feld ist 400, nicht still „keine Mitglieder“", async () => {
  const werkstatt = (await get("/api/teams")).data.teams.find((t) => t.name === "Werkstatt");
  await put(`/api/teams/${werkstatt.id}/members`, { members: ["a.schmidt"] });
  const r = await put(`/api/teams/${werkstatt.id}/members`, {});
  assert.equal(r.status, 400);
  // Die Mitgliedschaft von oben ist unangetastet — ein missglückter Aufruf löscht nichts still.
  const after = (await get("/api/teams")).data.teams.find((t) => t.id === werkstatt.id);
  assert.deepEqual(after.members, ["a.schmidt"]);
});

test("Mitgliedschaft in einer deaktivierten Gruppe zählt nicht für teamIds", async () => {
  const { id } = (await req("POST", "/api/teams", { name: "Auslaufmodell", sortOrder: 90, active: true })).data;
  await put(`/api/teams/${id}/members`, { members: ["a.schmidt"] });
  let me = (await get("/api/me")).data;
  assert.ok(me.teamIds.includes(id));
  await put(`/api/teams/${id}`, { name: "Auslaufmodell", sortOrder: 90, active: false });
  me = (await get("/api/me")).data;
  assert.ok(!me.teamIds.includes(id));
});

test("Array-Grenze: mehr als 200 Mitglieder wird abgelehnt", async () => {
  const werkstatt = (await get("/api/teams")).data.teams.find((t) => t.name === "Werkstatt");
  const many = Array.from({ length: 201 }, (_, i) => `user${i}`);
  assert.equal((await put(`/api/teams/${werkstatt.id}/members`, { members: many })).status, 400);
});

test("Dashboard-Kennzahl „Meine Gruppen“ (Navigation Welle 3): offene Tickets der eigenen Gruppen", async () => {
  const werkstatt = (await get("/api/teams")).data.teams.find((t) => t.name === "Werkstatt");
  await put(`/api/teams/${werkstatt.id}/members`, { members: ["a.schmidt"] });
  const customerId = db.prepare("INSERT INTO customers (name, active, created_at) VALUES (?, 1, ?)").run("Kennzahl GmbH", Date.now()).lastInsertRowid;
  const before = (await get("/api/dashboard")).data.groupsCount;
  await req("POST", "/api/tickets", { customerId, title: "Gruppenkennzahl", priority: "normal", teamId: werkstatt.id });
  const after = (await get("/api/dashboard")).data.groupsCount;
  assert.equal(after, before + 1);
});
