// Öffentliche Statusseite /p/<Token>: ohne gültigen Token gibt es sie nicht (Design-Welle 4, WB-05). Unbekannt, widerrufen
// und „Kunde im Papierkorb“ antworten gleich (404 mit der gemeinsamen Seite in Sie-Form), nur ein gültiger Token liefert
// die Seite. Dazu: Anzeigenamen der festen Stack-Dienste (monitorDisplayName).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-public-404-"));
process.env.INTERNAL_SECRET = "app-secret";
process.env.CUSTOMERS_URL = "http://customers.invalid:3000";
process.env.SETTINGS_URL = "http://settings.invalid:3000";
process.env.PUBLIC_BASE_URL = "https://status.example.test";
process.env.BRAND_NAME = "Muster IT";

const { getDb } = require("../lib/db");
const { createApp } = require("../server");
const { monitorDisplayName } = require("../lib/display-name");

const db = getDb();

function insertPage({ customerId = null, revoked = false }) {
  const token = require("crypto").randomBytes(20).toString("hex");
  db.prepare("INSERT INTO public_pages (customer_id, token, title, revoked_at, created_at) VALUES (?, ?, 'Status', ?, ?)").run(customerId, token, revoked ? Date.now() : null, Date.now());
  return token;
}
const get = (base, p) => fetch(base + p, { headers: { "X-Internal-Auth": "app-secret" } });

test("/p/<Token>: gültig liefert die Seite, alles andere die 404-Seite in Sie-Form", async (t) => {
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const ok = await get(base, `/p/${insertPage({})}`);
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /id="public-main"/);

  const trashed = db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES ('Weg', 'c-weg', NULL, 0, ?)").run(Date.now()).lastInsertRowid;
  const bodies = [];
  for (const p of [`/p/does-not-exist`, `/p/${insertPage({ revoked: true })}`, `/p/${insertPage({ customerId: trashed })}`, `/p/public.html`]) {
    const r = await get(base, p);
    assert.equal(r.status, 404, p);
    assert.match(r.headers.get("content-type"), /text\/html/);
    assert.equal(r.headers.get("cache-control"), "no-store");
    const html = await r.text();
    assert.match(html, /data-formal/);
    assert.match(html, /Seite nicht gefunden/);
    assert.doesNotMatch(html, /public-main/);
    bodies.push(html);
  }
  // Kein Unterschied zwischen „nie vergeben“, „widerrufen“ und „Papierkorb“.
  assert.equal(new Set(bodies).size, 1);
});

test("monitorDisplayName: feste Stack-Dienste zeigen den Namen der App, alles andere bleibt", () => {
  assert.equal(monitorDisplayName("internal", "dashboard"), "Übersicht");
  assert.equal(monitorDisplayName("internal", "know"), "Wissen");
  assert.equal(monitorDisplayName("internal", "customers (Kundenstamm)"), "Kunden (Kundenstamm)");
  assert.equal(monitorDisplayName("internal", "settings (Rechte, Kundenkreis)"), "Einstellungen (Rechte, Kundenkreis)");
  assert.equal(monitorDisplayName("internal", "doku Befehlswarteschlange"), "Dokumentation Befehlswarteschlange");
  assert.equal(monitorDisplayName("internal", "auth (Login-UI)"), "auth (Login-UI)");
  assert.equal(monitorDisplayName("internal", "shared (Design-Tokens)"), "shared (Design-Tokens)");
  assert.equal(monitorDisplayName("http", "know"), "know", "nur feste Dienste (kind internal) werden übersetzt");
});
