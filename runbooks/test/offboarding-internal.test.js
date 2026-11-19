// GET /api/internal/offboarding (Paket rmm-p1-offboarding): doku listet beim Ausscheiden eines
// Technikers seine offenen Durchläufe und aktiven Zeitpläne. Nur lesend, nur mit dem
// Kundenstamm-Geheimnis, sonst 404.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("runbooks", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.RUNBOOKS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "runbooks-offboarding-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("runbooks", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "share", "sites", "speak", "status", "tickets");
process.env.DOKU_URL = "http://127.0.0.1:1";

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const db = getDb();

let server;
let base;
before(async () => {
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function get(p, secret = "central-secret") {
  // Standard = Dienst-Token (seit vf-w3b-auth); ein anderes Geheimnis bleibt alter Header (Negativtest).
  const authOf = (v) => (v === "central-secret" ? require("@emha/stack-core/service-auth-testkit").headers("doku", "runbooks") : v ? { "X-Internal-Auth": v } : {});
  const res = await fetch(base + p, { headers: authOf(secret) });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

test("offene Durchläufe und Zeitpläne des Technikers, erledigte nicht", () => {
  const now = Date.now();
  const tpl = db.prepare(`INSERT INTO templates (name, steps_json, created_at, updated_at) VALUES ('Monatswartung', '[]', ?, ?)`).run(now, now).lastInsertRowid;
  const run = db.prepare(`INSERT INTO runs (template_id, template_version, title, assignee, status, created_at) VALUES (?, 1, ?, ?, ?, ?)`);
  run.run(tpl, "Wartung Kunde A", "t.lang", "offen", now);
  run.run(tpl, "Wartung Kunde B", "T.Lang", "in_arbeit", now);
  run.run(tpl, "Wartung Kunde C", "t.lang", "erledigt", now);
  run.run(tpl, "Wartung Kunde D", "andere", "offen", now);
  db.prepare(`INSERT INTO schedules (template_id, interval, assignee, assignee_kind, active, next_run_at, created_at) VALUES (?, 'monthly', 't.lang', 'user', 1, ?, ?)`).run(tpl, now, now);
});

test("Antwort: Anzahl, Einträge mit Link, Listenlink gefiltert", async () => {
  const r = await get("/api/internal/offboarding?user=t.lang");
  assert.equal(r.status, 200);
  assert.equal(r.data.count, 3);
  const titles = r.data.items.map((i) => i.title).sort();
  assert.deepEqual(titles, ["Monatswartung", "Wartung Kunde A", "Wartung Kunde B"]);
  assert.ok(r.data.items.every((i) => /^https?:\/\//.test(i.url)));
  assert.match(r.data.listUrl, /#\/runs\?assignee=t\.lang$/);
});

test("ohne oder mit falschem Geheimnis 404, ohne Nutzer 404", async () => {
  assert.equal((await get("/api/internal/offboarding?user=t.lang", "")).status, 404);
  assert.equal((await get("/api/internal/offboarding?user=t.lang", "test")).status, 404);
  assert.equal((await get("/api/internal/offboarding")).status, 404);
});
