// Design-Welle 5, Nachzug (status): die öffentliche Statusseite nennt Dienste mit dem Anzeigenamen der App („Übersicht“,
// „Wissen“) statt mit dem Kürzel aus der Datenbank, und fragt kein Logo an, das es nicht gibt.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["portal"] });
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-public-names-"));
process.env.INTERNAL_SECRET = "app-secret";
require("@emha/stack-core/service-auth-testkit").install("status");
process.env.CUSTOMERS_URL = "http://customers.invalid:3000";
process.env.SETTINGS_URL = "http://settings.invalid:3000";
process.env.PUBLIC_BASE_URL = "https://status.example.test";

const { getDb } = require("../lib/db");
const { createApp } = require("../server");
const db = getDb();

function insertMonitor(kind, name, target) {
  const now = Date.now();
  return db
    .prepare("INSERT INTO monitors (kind, name, target, config, interval_seconds, retries_before_down, active, locked, sort_order, created_at, updated_at) VALUES (?, ?, ?, '{}', 300, 1, 1, 0, 0, ?, ?)")
    .run(kind, name, target, now, now).lastInsertRowid;
}

test("öffentliche Statusseite: interne Kürzel werden zu Anzeigenamen, ein eigener Name der Seite gewinnt, ohne Logo keine Logo-Adresse", async (t) => {
  const app = createApp();
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const dash = insertMonitor("internal", "dashboard", "dashboard-test");
  const customers = insertMonitor("internal", "customers (Kundenstamm)", "customers-test");
  const custom = insertMonitor("internal", "know", "know-test");
  const token = require("crypto").randomBytes(20).toString("hex");
  const page = db.prepare("INSERT INTO public_pages (customer_id, token, title, show_operator_logo, created_at) VALUES (NULL, ?, 'Status', 0, ?)").run(token, Date.now());
  const link = db.prepare("INSERT INTO public_page_monitors (public_page_id, monitor_id, display_name) VALUES (?, ?, ?)");
  link.run(page.lastInsertRowid, dash, null);
  link.run(page.lastInsertRowid, customers, null);
  link.run(page.lastInsertRowid, custom, "Wissensportal");

  const r = await fetch(`${base}/api/public/${token}`, { headers: { "X-Internal-Auth": "app-secret" } }).then((x) => x.json());
  assert.deepEqual(r.monitors.map((m) => m.name).sort(), ["Kunden (Kundenstamm)", "Wissensportal", "Übersicht"].sort());
  assert.equal(r.logoUrl, null, "Seite ohne Kunden: keine Kundenlogo-Adresse");
  assert.equal(r.operatorLogoUrl, null, "IT-Logo abgeschaltet: keine Adresse");
});
