// Übernahme aus der lookup-Watchlist (Paket F): POST /api/internal/monitors/from-lookup.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-from-lookup-"));
process.env.INTERNAL_SECRET = "app-secret";
require("@emha/stack-core/service-auth-testkit").on("status", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "tickets");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";

const { getDb } = require("../lib/db");
const { createApp } = require("../server");
const db = getDb();

async function withApp(fn) {
  const app = createApp();
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try {
    await fn(`http://127.0.0.1:${server.address().port}`, app);
  } finally {
    server.close();
  }
}
function post(base, body, secret = "cust-secret") {
  // Standard = Dienst-Token (seit vf-w3b-auth); ein anderes Geheimnis bleibt alter Header (Negativtest).
  const authOf = (v) => (v === "cust-secret" ? require("@emha/stack-core/service-auth-testkit").headers("lookup", "status") : v ? { "X-Internal-Auth": v } : {});
  return fetch(`${base}/api/internal/monitors/from-lookup`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authOf(secret) },
    body: JSON.stringify(body),
  });
}

test("falsches Geheimnis: 404, nichts angelegt", async () => {
  await withApp(async (base) => {
    const before = db.prepare("SELECT COUNT(*) AS n FROM monitors").get().n;
    assert.equal((await post(base, { host: "example.org", type: "ssl" }, "app-secret")).status, 404);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM monitors").get().n, before);
  });
});

test("SSL-Eintrag wird tls-Monitor mit Kunde, zweiter Aufruf liefert denselben", async () => {
  const custId = db.prepare("INSERT INTO customers (name, central_id, active) VALUES ('Muster GmbH', 'c-uuid-1', 1)").run().lastInsertRowid;
  await withApp(async (base) => {
    const r1 = await post(base, { host: "Shop.Example.org", type: "ssl", customerCentralId: "c-uuid-1" });
    assert.equal(r1.status, 201);
    const j1 = await r1.json();
    const row = db.prepare("SELECT * FROM monitors WHERE id = ?").get(j1.monitor.id);
    assert.equal(row.kind, "tls");
    assert.equal(row.target, "shop.example.org");
    assert.equal(row.customer_id, custId);
    assert.equal(row.interval_seconds, 300);
    assert.ok(db.prepare("SELECT 1 FROM monitor_state WHERE monitor_id = ?").get(j1.monitor.id));
    // Dubletten gelten je Kunde (Tiefe-Runde 2026-09-26) — derselbe Kunde bekommt denselben Monitor.
    const r2 = await post(base, { host: "shop.example.org", type: "ssl", customerCentralId: "c-uuid-1" });
    assert.equal(r2.status, 200);
    const j2 = await r2.json();
    assert.equal(j2.existing, true);
    assert.equal(j2.monitor.id, j1.monitor.id);
  });
});

test("Domain-Eintrag wird domain-Monitor, unbekannter Kunde bleibt leer", async () => {
  await withApp(async (base) => {
    const r = await post(base, { host: "example.net", type: "domain", customerCentralId: "gibt-es-nicht" });
    assert.equal(r.status, 201);
    const row = db.prepare("SELECT * FROM monitors WHERE id = ?").get((await r.json()).monitor.id);
    assert.equal(row.kind, "domain");
    assert.equal(row.customer_id, null);
    assert.equal(row.interval_seconds, 24 * 3600);
  });
});

test("ungültige Eingaben: 400", async () => {
  await withApp(async (base) => {
    for (const body of [{ host: "example.org", type: "http" }, { host: "http://x.org/a", type: "ssl" }, { host: "localhost", type: "ssl" }, { host: "", type: "domain" }]) {
      assert.equal((await post(base, body)).status, 400, JSON.stringify(body));
    }
  });
});

// --- Geräteakte (doku, Paket T 2026-09-24): POST /api/internal/monitors/from-device -------------
function postDevice(base, body, secret = "cust-secret") {
  // Standard = Dienst-Token (seit vf-w3b-auth); ein anderes Geheimnis bleibt alter Header (Negativtest).
  const authOf = (v) => (v === "cust-secret" ? require("@emha/stack-core/service-auth-testkit").headers("doku", "status") : v ? { "X-Internal-Auth": v } : {});
  return fetch(`${base}/api/internal/monitors/from-device`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authOf(secret) },
    body: JSON.stringify(body),
  });
}

test("from-device: falsches Geheimnis 404, nichts angelegt", async () => {
  await withApp(async (base) => {
    const before = db.prepare("SELECT COUNT(*) AS n FROM monitors").get().n;
    assert.equal((await postDevice(base, { host: "10.0.0.9" }, "app-secret")).status, 404);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM monitors").get().n, before);
  });
});

test("from-device: legt einen ping-Monitor mit Kunde an, benennt ihn nach dem Gerät, zweiter Aufruf liefert denselben", async () => {
  // Eigener Name: "Muster GmbH" gehört schon dem SSL-Test oben (customers.name ist UNIQUE).
  const custId = db.prepare("INSERT INTO customers (name, central_id, active) VALUES ('Gerätekunde GmbH', 'c-uuid-2', 1)").run().lastInsertRowid;
  await withApp(async (base) => {
    // Öffentliche Adresse: private LAN-IPs lehnt die Route seit der Tiefe-Runde ab (a6-hygiene-routes.test.js).
    const r1 = await postDevice(base, { host: "8.8.4.4", deviceName: "SRV-01", customerCentralId: "c-uuid-2" });
    assert.equal(r1.status, 201);
    const j1 = await r1.json();
    assert.equal(j1.monitor.name, "Ping SRV-01");
    const row = db.prepare("SELECT * FROM monitors WHERE id = ?").get(j1.monitor.id);
    assert.equal(row.kind, "ping");
    assert.equal(row.target, "8.8.4.4");
    assert.equal(row.customer_id, custId);
    assert.ok(db.prepare("SELECT 1 FROM monitor_state WHERE monitor_id = ?").get(j1.monitor.id));

    // Dubletten gelten je Kunde — derselbe Kunde bekommt denselben Monitor zurück.
    const r2 = await postDevice(base, { host: "8.8.4.4", deviceName: "SRV-01 (anders benannt)", customerCentralId: "c-uuid-2" });
    assert.equal(r2.status, 200);
    const j2 = await r2.json();
    assert.equal(j2.existing, true);
    assert.equal(j2.monitor.id, j1.monitor.id);
  });
});

test("from-device: ohne Gerätenamen heißt der Monitor nach dem Ziel, unbekannter Kunde bleibt leer", async () => {
  await withApp(async (base, app) => {
    app.locals.resolveTarget = async () => "8.8.8.8"; // öffentlich auflösbar, ohne Netz im Test
    const r = await postDevice(base, { host: "srv-02.example.org", customerCentralId: "gibt-es-nicht" });
    assert.equal(r.status, 201);
    const j = await r.json();
    assert.equal(j.monitor.name, "Ping srv-02.example.org");
    const row = db.prepare("SELECT * FROM monitors WHERE id = ?").get(j.monitor.id);
    assert.equal(row.customer_id, null);
  });
});

test("from-device: leeres oder zu langes Ziel ist 400", async () => {
  await withApp(async (base) => {
    assert.equal((await postDevice(base, { host: "" })).status, 400);
    assert.equal((await postDevice(base, { host: "x".repeat(300) })).status, 400);
  });
});

// --- Tiefe-Paket lookup-go-tiefe (L-1): weitere Arten aus den Ergebnisreitern -------------------
test("L-1: Blacklist (auch IPv4), Mail-Konfiguration, DNS-Änderungen mit Basis; createTicket wird übernommen", async () => {
  await withApp(async (base, app) => {
    const bl = await post(base, { host: "203.0.113.7", type: "blacklist", createTicket: true });
    assert.equal(bl.status, 201);
    const blRow = db.prepare("SELECT * FROM monitors WHERE id = ?").get((await bl.json()).monitor.id);
    assert.deepEqual([blRow.kind, blRow.target, blRow.ticket_mode, blRow.interval_seconds], ["blacklist", "203.0.113.7", "always", 6 * 3600]);

    const mail = await post(base, { host: "mail-l1.example.org", type: "emailsec" });
    assert.equal(mail.status, 201);
    const mailJ = await mail.json();
    assert.equal(mailJ.monitor.name, "Mail-Konfiguration mail-l1.example.org");
    assert.equal(db.prepare("SELECT ticket_mode FROM monitors WHERE id = ?").get(mailJ.monitor.id).ticket_mode, "inherit");

    app.locals.snapshotDns = async () => ({ A: ["203.0.113.5"], AAAA: [], MX: ["10 mx.example.org"], NS: [], TXT: [], CNAME: [] });
    const dns = await post(base, { host: "dns-l1.example.org", type: "dns" });
    assert.equal(dns.status, 201);
    const dnsRow = db.prepare("SELECT * FROM monitors WHERE id = ?").get((await dns.json()).monitor.id);
    assert.equal(dnsRow.kind, "dnsdrift");
    const cfg = JSON.parse(dnsRow.config);
    assert.deepEqual(cfg.baseline.A, ["203.0.113.5"]);
    assert.ok(cfg.baselineAt);
    // Zweiter Aufruf: derselbe Monitor, keine neue Basis.
    const again = await (await post(base, { host: "dns-l1.example.org", type: "dns" })).json();
    assert.equal(again.existing, true);
  });
});

test("L-1: IP nur für Blacklist, createTicket nur als Wahrheitswert, leere DNS-Basis abgelehnt", async () => {
  await withApp(async (base, app) => {
    assert.equal((await post(base, { host: "203.0.113.7", type: "emailsec" })).status, 400);
    assert.equal((await post(base, { host: "x-l1.example.org", type: "blacklist", createTicket: "ja" })).status, 400);
    app.locals.snapshotDns = async () => ({ A: [], AAAA: [], MX: [], NS: [], TXT: [], CNAME: [] });
    assert.equal((await post(base, { host: "leer-l1.example.org", type: "dns" })).status, 400);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM monitors WHERE target = 'leer-l1.example.org'").get().n, 0);
  });
});

test("L-1: vorhandener Monitor übernimmt „Ticket bei Befund“ (Kundenvorgabe → immer, nie zurück)", async () => {
  await withApp(async (base) => {
    const first = await (await post(base, { host: "ticket-l1.example.org", type: "emailsec" })).json();
    assert.equal(db.prepare("SELECT ticket_mode FROM monitors WHERE id = ?").get(first.monitor.id).ticket_mode, "inherit");
    const again = await (await post(base, { host: "ticket-l1.example.org", type: "emailsec", createTicket: true })).json();
    assert.deepEqual([again.existing, again.ticketEnabled, again.monitor.id], [true, true, first.monitor.id]);
    assert.equal(db.prepare("SELECT ticket_mode FROM monitors WHERE id = ?").get(first.monitor.id).ticket_mode, "always");
    const off = await (await post(base, { host: "ticket-l1.example.org", type: "emailsec", createTicket: false })).json();
    assert.equal(off.ticketEnabled, false);
    assert.equal(db.prepare("SELECT ticket_mode FROM monitors WHERE id = ?").get(first.monitor.id).ticket_mode, "always", "bleibt immer");
  });
});

// --- Kunden-Starter (doku): erlaubter Absender, unbekannter Kunde bricht ab --------------------
function postFrom(base, from, body) {
  return fetch(`${base}/api/internal/monitors/from-lookup`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...require("@emha/stack-core/service-auth-testkit").headers(from, "status") },
    body: JSON.stringify(body),
  });
}

test("status from-lookup allows doku", async () => {
  const custId = db.prepare("INSERT INTO customers (name, central_id, active) VALUES ('Starter GmbH', 'c-starter', 1)").run().lastInsertRowid;
  await withApp(async (base) => {
    const r = await postFrom(base, "doku", { host: "starter.example.org", type: "emailsec", customerCentralId: "c-starter" });
    assert.equal(r.status, 201);
    const row = db.prepare("SELECT * FROM monitors WHERE id = ?").get((await r.json()).monitor.id);
    assert.equal(row.kind, "emailsec");
    assert.equal(row.customer_id, custId);
    assert.equal((await postFrom(base, "tickets", { host: "starter.example.org", type: "ssl" })).status, 404);
  });
});

test("status from-lookup unknown customer returns 409", async () => {
  await withApp(async (base, app) => {
    let pulls = 0;
    app.locals.sync.pull = async () => { pulls += 1; };
    const before = db.prepare("SELECT COUNT(*) AS n FROM monitors").get().n;
    const r = await postFrom(base, "doku", { host: "unbekannt.example.org", type: "ssl", customerCentralId: "c-unbekannt" });
    assert.equal(r.status, 409);
    assert.deepEqual(await r.json(), { error: "kunde_unbekannt" });
    assert.equal(pulls, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM monitors").get().n, before);
    // lookup bleibt beim bisherigen Verhalten: Monitor ohne Kunde, kein Pull.
    const l = await postFrom(base, "lookup", { host: "unbekannt.example.org", type: "ssl", customerCentralId: "c-unbekannt" });
    assert.equal(l.status, 201);
    assert.equal(pulls, 1);
  });
});
