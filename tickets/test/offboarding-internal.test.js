// GET /api/internal/offboarding (Paket rmm-p1-offboarding): doku listet beim Ausscheiden eines
// Technikers seine offenen Tickets. Nur lesend, nur mit dem Kundenstamm-Geheimnis, sonst 404.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-offboarding-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");

let server;
let base;
before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  const db = getDb();
  const now = Date.now();
  const c = db.prepare("INSERT INTO customers (name, created_at) VALUES ('Offboarding GmbH', ?)").run(now).lastInsertRowid;
  const t = db.prepare("INSERT INTO tickets (number, customer_id, title, status, assignee, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  t.run(90001, c, "Drucker defekt", "neu", "t.lang", now, now);
  t.run(90002, c, "VPN hakt", "in_bearbeitung", "T.Lang", now, now + 1);
  t.run(90003, c, "Erledigt", "geschlossen", "t.lang", now, now);
  t.run(90004, c, "Fremd", "neu", "jemand", now, now);
});
after(() => server && server.close());

async function get(p, secret = "console-secret") {
  // Standard = Dienst-Token (seit vf-w3b-auth); ein anderes Geheimnis bleibt alter Header (Negativtest).
  const authOf = (v) => (v === "console-secret" ? require("@emha/stack-core/service-auth-testkit").headers("doku", "tickets") : v ? { "X-Internal-Auth": v } : {});
  const res = await fetch(base + p, { headers: authOf(secret) });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

test("offene Tickets des Technikers (Groß-/Kleinschreibung egal), geschlossene nicht", async () => {
  const r = await get("/api/internal/offboarding?user=t.lang");
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.items.map((i) => i.title).sort(), ["Drucker defekt", "VPN hakt"]);
  assert.equal(r.data.count, 2);
  assert.ok(r.data.items.every((i) => i.url.startsWith("https://tickets.example.test/#/tickets/")));
  assert.equal(r.data.listUrl, "https://tickets.example.test/#/tickets?assignee=t.lang");
});

test("ohne oder mit falschem Geheimnis 404, ohne Nutzer 404", async () => {
  assert.equal((await get("/api/internal/offboarding?user=t.lang", "")).status, 404);
  assert.equal((await get("/api/internal/offboarding?user=t.lang", "test")).status, 404);
  assert.equal((await get("/api/internal/offboarding")).status, 404);
});
