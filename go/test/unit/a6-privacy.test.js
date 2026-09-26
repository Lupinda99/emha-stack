// Tiefe-Runde 2026-09-26 (Audit A6, go Paket 1 + Listen): vollständige Aufbewahrung,
// Einstellungen nur für Admins, CSV-Formelschutz, keine err.message nach außen, Seitenbildung,
// Kundenprüfung, Löschreihenfolge.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const { runRetention } = require("../../lib/retention");
const { csvEscape } = require("../../lib/stats");
const { pageParams, customerError } = require("../../routes/carriers");
const { sharedCustomersProxy } = require("../../lib/customers");

function fakePool() {
  const calls = [];
  return { calls, query: async (sql, params) => { calls.push({ sql, params }); return { rowCount: 2, rows: [] }; } };
}

test("Aufbewahrung aus (0): keine Abfrage", async () => {
  const pool = fakePool();
  const out = await runRetention({ pool, getSetting: async () => "0", log: { log() {} } });
  assert.equal(out.days, 0);
  assert.equal(pool.calls.length, 0);
});

test("Aufbewahrung 30 Tage: leert IP, Koordinaten, GPS, client und die Besucher-IPs", async () => {
  const pool = fakePool();
  const out = await runRetention({ pool, getSetting: async () => "30", log: { log() {} } });
  assert.equal(pool.calls.length, 3);
  const [hits, first, last] = pool.calls.map((c) => c.sql);
  for (const col of ["ip = NULL", "lat = NULL", "lng = NULL", "gps_lat = NULL", "gps_lng = NULL", "gps_accuracy_m = NULL", "gps_captured_at = NULL", "client = NULL"]) {
    assert.ok(hits.includes(col), col);
  }
  assert.match(first, /UPDATE visitors SET first_ip = NULL/);
  assert.match(first, /first_seen </);
  assert.match(last, /UPDATE visitors SET last_ip = NULL/);
  assert.match(last, /last_seen </);
  for (const c of pool.calls) assert.deepEqual(c.params, ["30"]);
  assert.deepEqual(out, { days: 30, hits: 2, visitorsFirst: 2, visitorsLast: 2 });
});

test("CSV: Formelanfänge werden entschärft, Zahlen bleiben", () => {
  assert.equal(csvEscape("=HYPERLINK(\"x\")"), "\"'=HYPERLINK(\"\"x\"\")\"");
  assert.equal(csvEscape("+49 170"), "'+49 170");
  assert.equal(csvEscape("-cmd"), "'-cmd");
  assert.equal(csvEscape("@SUM(A1)"), "'@SUM(A1)");
  assert.equal(csvEscape("\tx"), "'\tx");
  assert.equal(csvEscape("\rx"), "\"'\rx\"");
  assert.equal(csvEscape("-33.86"), "-33.86");
  assert.equal(csvEscape(-33.86), "-33.86");
  assert.equal(csvEscape("-2+3"), "'-2+3");
  assert.equal(csvEscape("example.org"), "example.org");
  assert.equal(csvEscape(null), "");
});

test("Statistik-Routen geben keine err.message mehr zurück", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "routes", "stats.js"), "utf8");
  assert.doesNotMatch(src, /error: String\(err\.message/);
});

test("Seitenbildung: Standard 100, Grenzen 1..500, offset ≥ 0", () => {
  assert.deepEqual(pageParams({}), { limit: 100, offset: 0 });
  assert.deepEqual(pageParams({ limit: "9999", offset: "-5" }), { limit: 500, offset: 0 });
  assert.deepEqual(pageParams({ limit: "20", offset: "40" }), { limit: 20, offset: 40 });
});

test("Listen: LEFT JOIN über alle Treffer nur noch beim Sortieren nach Treffern, sonst LATERAL je Seite", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "routes", "carriers.js"), "utf8");
  assert.match(src, /LEFT JOIN LATERAL/);
  assert.match(src, /LIMIT \$\$\{limitIdx\} OFFSET \$\$\{offsetIdx\}/);
});

test("Löschen: erst Datenbank (mit Treffern, in einer Transaktion), dann Datei", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "routes", "carriers.js"), "utf8");
  const body = src.slice(src.indexOf("async function deleteCarrier"), src.indexOf("function parseLinkExtras"));
  assert.ok(body.indexOf("DELETE FROM hits") < body.indexOf("COMMIT"));
  assert.ok(body.indexOf("COMMIT") < body.indexOf("deleteUpload("));
});

test("customerError: unbekannt, Papierkorb, Kundenstamm nicht erreichbar", async () => {
  const proxy = sharedCustomersProxy();
  const orig = { trashedIds: proxy.trashedIds, exists: proxy.exists };
  try {
    proxy.trashedIds = async () => new Set(["weg"]);
    proxy.exists = async (id) => id === "da";
    assert.equal(await customerError(null), null);
    assert.equal(await customerError("da"), null);
    assert.equal(await customerError("fremd"), "Unbekannter Kunde.");
    assert.equal(await customerError("weg"), "Kunde im Papierkorb");
    proxy.exists = async () => null; // Kundenstamm nicht erreichbar → wie bisher annehmen
    assert.equal(await customerError("fremd"), null);
  } finally {
    Object.assign(proxy, orig);
  }
});

test("PUT /api/settings: ohne Recht „go.einstellungen“ 403, bevor irgendetwas geschrieben wird", async () => {
  // Seit dem Rechte-Katalog 2026-09-26 prüft die Regeltabelle (lib/permissions.js) vor den Routen —
  // wie in server.js eingehängt. Ohne Rolle gelten die Standardrechte, und die enthalten es nicht.
  const admin = require("../../routes/admin");
  const { RULES, guard } = require("../../lib/permissions");
  const app = express();
  app.use(express.json());
  app.use("/api", guard.middleware(RULES));
  admin.mount(app);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-Authentik-Groups": "tool-go" },
      body: JSON.stringify({ ip_retention_days: "30" }),
    });
    assert.equal(res.status, 403);
  } finally {
    server.close();
  }
});

test("Mailing-Empfänger: Bereits vorhanden nur bei echter Dublette", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "routes", "mailings.js"), "utf8");
  assert.match(src, /SELECT lower\(email\) AS email FROM mailing_recipients WHERE mailing_id = \$1/);
  assert.match(src, /Konnte nicht gespeichert werden/);
});
