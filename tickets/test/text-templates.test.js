// Textvorlagen (Migration 12, Bereiche seit 54): persönliche anlegt jeder, Team-Bausteine nur die
// Verwaltung; Validierung als eigener ablehnender Schritt, Filter nach Art. Bereiche, Kürzel,
// Vorschau und Zähler: d3-textbausteine.test.js.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-txt-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.TICKETS_IMAP_HOST;

const { createApp } = require("../server");

let server;
let base;
const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Groups": "admins|tool-tickets" };
const BEN = { ...ADMIN, "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Ben Keller", "X-Authentik-Groups": "tool-tickets" };
const CARLA = { ...ADMIN, "X-Authentik-Username": "c.berg", "X-Authentik-Name": "Carla Berg", "X-Authentik-Groups": "tool-tickets" };

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me", { headers: BEN });
});
after(() => server.close());

let benReply;

test("Textvorlage: jeder Nutzer darf persönliche anlegen, Team-Bausteine legt die Verwaltung an und alle sehen sie", async () => {
  const r = await call("POST", "/api/text-templates", { headers: BEN, body: { kind: "reply", title: "Rückruf vereinbart", body: "Hallo {melder},\r\nwir rufen Sie heute an.\n\nGruß {ich}" } });
  assert.equal(r.status, 201);
  assert.equal(r.data.scope, "personal", "ohne Rechte zur Verwaltung ist die Vorgabe persönlich");
  assert.equal(r.data.createdBy, "b.keller");
  assert.equal(r.data.createdByName, "Ben Keller");
  assert.equal(r.data.body, "Hallo {melder},\nwir rufen Sie heute an.\n\nGruß {ich}");
  assert.equal(r.data.canEdit, true);
  benReply = r.data.id;
  const team = await call("POST", "/api/text-templates", { body: { kind: "activity", title: "Updates", body: "Windows-Updates installiert, Neustart durchgeführt." } });
  assert.equal(team.status, 201);
  assert.equal(team.data.scope, "team", "Administratoren legen ohne Angabe wie früher einen Team-Baustein an");

  const forCarla = (await call("GET", "/api/text-templates", { headers: CARLA })).data.templates;
  assert.deepEqual(forCarla.map((t) => t.title), ["Updates"], "Carla sieht den Team-Baustein, nicht den persönlichen von Ben");
  assert.equal(forCarla[0].canEdit, false);
  assert.equal((await call("GET", "/api/text-templates")).data.templates.every((t) => t.canEdit), true, "Admin darf alle sichtbaren ändern");

  const replies = (await call("GET", "/api/text-templates?kind=reply", { headers: BEN })).data.templates;
  assert.deepEqual(replies.map((t) => t.title), ["Rückruf vereinbart"]);
  assert.equal((await call("GET", "/api/text-templates?kind=quatsch")).status, 400);
});

test("Textvorlage: persönlich ändert und löscht nur der Besitzer, Team nur die Verwaltung", async () => {
  const body = { kind: "reply", title: "Rückruf", body: "Wir melden uns." };
  assert.equal((await call("PUT", `/api/text-templates/${benReply}`, { headers: CARLA, body })).status, 404);
  assert.equal((await call("DELETE", `/api/text-templates/${benReply}`, { headers: CARLA })).status, 404);
  const own = await call("PUT", `/api/text-templates/${benReply}`, { headers: BEN, body });
  assert.equal(own.status, 200);
  assert.equal(own.data.title, "Rückruf");
  const teamId = (await call("GET", "/api/text-templates?kind=activity")).data.templates[0].id;
  assert.equal((await call("PUT", `/api/text-templates/${teamId}`, { headers: BEN, body: { kind: "activity", title: "Updates", body: "x" } })).status, 403);
  assert.equal((await call("DELETE", `/api/text-templates/${teamId}`, { headers: BEN })).status, 403);
  assert.equal((await call("PUT", `/api/text-templates/${teamId}`, { body: { kind: "activity", title: "Updates (Admin)", body: "x" } })).status, 200);
  assert.equal((await call("PUT", "/api/text-templates/99999", { body })).status, 404);
  assert.equal((await call("DELETE", `/api/text-templates/${benReply}`, { headers: BEN })).status, 200);
  assert.equal((await call("DELETE", `/api/text-templates/${benReply}`, { headers: BEN })).status, 404);
  assert.equal((await call("DELETE", `/api/text-templates/${teamId}`)).status, 200);
});

test("Textvorlage: Validierung lehnt ab", async () => {
  const bad = [
    { kind: "mail", title: "X", body: "Y" },
    { title: "X", body: "Y" },
    { kind: "reply", title: "", body: "Y" },
    { kind: "reply", title: "x".repeat(81), body: "Y" },
    { kind: "reply", title: "Tab\tim Titel", body: "Y" },
    { kind: "reply", title: "X", body: "   " },
    { kind: "reply", title: "X", body: "y".repeat(4001) },
    { kind: "activity", title: "X", body: "y".repeat(2001) },
    { kind: "reply", title: "X", body: "Null\u0000byte" },
    { kind: "reply", title: "X", body: 42 },
  ];
  for (const b of bad) {
    const r = await call("POST", "/api/text-templates", { headers: BEN, body: b });
    assert.equal(r.status, 400, `sollte abgelehnt werden: ${JSON.stringify(b).slice(0, 80)}`);
  }
  // Grenzwerte gehen durch.
  const edge = await call("POST", "/api/text-templates", { headers: BEN, body: { kind: "reply", title: "t".repeat(80), body: "b".repeat(4000) } });
  assert.equal(edge.status, 201);
  const edgeAct = await call("POST", "/api/text-templates", { headers: BEN, body: { kind: "activity", title: "u".repeat(80), body: "b".repeat(2000) } });
  assert.equal(edgeAct.status, 201);
});
