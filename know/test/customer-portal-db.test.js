// Kundenportal-Anleitungen (Tiefe-Runde portal-inhalte, Audit A5 K2) gegen eine ECHTE Postgres-
// Datenbank: Kunde A sieht nie Einträge von Kunde B oder interne, nicht freigegebene bleiben
// unsichtbar -- auch per Direkt-Id, PDF- und Anhang-URL; Handbuch nur freigeschaltete Kundenkapitel.
//
// Läuft nur mit KNOW_TEST_DATABASE_URL (Wegwerf-Datenbank, z. B. eigener postgres:16-alpine-
// Container) -- ohne wird übersprungen, wie doku's TEST_DB-Tests. Die Datenbank wird geleert und
// aus schema.sql neu aufgebaut; NIE gegen eine echte know-Datenbank richten.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const express = require("express");

const DB_URL = process.env.KNOW_TEST_DATABASE_URL || "";
const skip = !DB_URL ? "KNOW_TEST_DATABASE_URL nicht gesetzt (Wegwerf-Postgres nötig)" : false;

const API = "portal-api-secret";
const CTX_SECRET = "portal-context-secret";

let pool;
let server;
let base;
let uploadDir;
const ids = {};

function headers(customerCentralId, { auth = API, secret = CTX_SECRET, scope = "own" } = {}) {
  const portalContext = require("../lib/portal-context");
  return { "X-Internal-Auth": auth, "X-Portal-Context": portalContext.sign({ contactCentralId: `k-${customerCentralId}`, customerCentralId, scope }, secret) };
}
async function get(url, h) {
  const res = await fetch(base + url, { headers: h });
  const buf = Buffer.from(await res.arrayBuffer());
  let data = null;
  try { data = JSON.parse(buf.toString("utf8")); } catch { data = null; }
  return { status: res.status, data, buf };
}

async function entry({ title, visibility, central = null, portal = false }) {
  const { rows } = await pool.query(
    `INSERT INTO entries (title, category, context, solution_steps, raw_input, created_by, visibility, customer, customer_central_id, portal_visible)
     VALUES ($1, 'Drucker', 'Beschreibung', '["Schritt eins","Schritt zwei"]', 'ROHTEXT-GEHEIM', 'm.mitarbeiter', $2, $3, $4, $5) RETURNING id`,
    [title, visibility, visibility === "kunde" ? `Kunde ${central}` : "", central, portal]
  );
  return rows[0].id;
}
async function attachment(entryId, name, portal) {
  const file = `f-${entryId}-${name}`;
  fs.writeFileSync(path.join(uploadDir, file), `Inhalt ${name}`);
  const { rows } = await pool.query(
    "INSERT INTO attachments (entry_id, filename, original_name, mime_type, size_bytes, portal_visible) VALUES ($1, $2, $3, 'text/plain', 10, $4) RETURNING id",
    [entryId, file, name, portal]
  );
  return rows[0].id;
}

before(async () => {
  if (skip) return;
  const { Pool } = require("pg");
  pool = new Pool({ connectionString: DB_URL });
  await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await pool.query("CREATE EXTENSION IF NOT EXISTS pg_trgm");
  await pool.query(fs.readFileSync(path.join(__dirname, "..", "schema.sql"), "utf8"));
  // Idempotenz: das Schema läuft bei jedem Start erneut.
  await pool.query(fs.readFileSync(path.join(__dirname, "..", "schema.sql"), "utf8"));
  uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "know-portal-"));

  ids.alle = await entry({ title: "Drucker einrichten (alle)", visibility: "alle", portal: true });
  ids.alleAus = await entry({ title: "VPN für alle, nicht freigegeben", visibility: "alle", portal: false });
  ids.a = await entry({ title: "Alpha: Scanner an der Pforte", visibility: "kunde", central: "cust-a", portal: true });
  ids.aAus = await entry({ title: "Alpha: interne Notiz Firewall", visibility: "kunde", central: "cust-a", portal: false });
  ids.b = await entry({ title: "Beta: Drucker im Lager", visibility: "kunde", central: "cust-b", portal: true });
  ids.intern = await entry({ title: "Interne Drucker-Checkliste", visibility: "intern", portal: true });
  ids.attA = await attachment(ids.a, "anleitung-alpha.txt", true);
  ids.attAhidden = await attachment(ids.a, "passwoerter-alpha.txt", false);
  ids.attB = await attachment(ids.b, "anleitung-beta.txt", true);
  await pool.query("INSERT INTO handbook_portal (slug) VALUES ('kunden-portal'), ('intern-kapitel')");

  const { createCustomerPortalRouter } = require("../lib/customer-portal");
  const handbook = {
    chapters: [
      { slug: "kunden-portal", title: "Das Kundenportal", summary: "Kurz", audience: "kunde", html: "<p>Kunde</p>" },
      { slug: "kunden-statusseite", title: "Statusseite", summary: "Kurz", audience: "kunde", html: "<p>nicht frei</p>" },
      { slug: "intern-kapitel", title: "Intern", summary: "Kurz", audience: "intern", html: "<p>intern</p>" },
    ],
  };
  const app = express();
  app.use(
    "/api/internal/portal",
    createCustomerPortalRouter({
      pool,
      handbook: () => handbook,
      uploadDir: () => uploadDir,
      streamEntryPdf: async (res, e, names) => res.type("application/pdf").send(`%PDF-test ${e.title} | ${names.join(",")}`),
      apiSecret: API,
      contextSecret: CTX_SECRET,
    })
  );
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (server) server.close();
  if (pool) await pool.end();
});

test("Liste: Kunde A sieht nur freigegebene 'alle'-Einträge und seine eigenen -- nie B, nie intern", { skip }, async () => {
  const r = await get("/api/internal/portal/entries", headers("cust-a"));
  assert.equal(r.status, 200);
  const got = r.data.entries.map((e) => e.id).sort((x, y) => x - y);
  assert.deepEqual(got, [ids.alle, ids.a].sort((x, y) => x - y));
  assert.deepEqual(Object.keys(r.data.entries[0]).sort(), ["category", "forYou", "id", "title", "updatedAt"]);
  const b = await get("/api/internal/portal/entries", headers("cust-b"));
  assert.deepEqual(b.data.entries.map((e) => e.id).sort((x, y) => x - y), [ids.alle, ids.b].sort((x, y) => x - y));
});

test("Suche bleibt innerhalb der Grenze", { skip }, async () => {
  const r = await get("/api/internal/portal/entries?q=Scanner", headers("cust-a"));
  assert.deepEqual(r.data.entries.map((e) => e.id), [ids.a]);
  // „Lager“ steht nur im Eintrag von Kunde B, „Checkliste“ nur im internen, „Firewall“ nur im nicht freigegebenen.
  // Platzhalter entschärft; Kundenname („Kunde cust-a“) und Kategorie werden nicht durchsucht.
  for (const q of ["Lager", "Checkliste", "Firewall", "%", "_", "Kunde cust"]) {
    assert.deepEqual((await get(`/api/internal/portal/entries?q=${encodeURIComponent(q)}`, headers("cust-a"))).data.entries, [], q);
  }
});

test("Detail: Feld-Whitelist, nur freigegebene Anhänge; fremde/interne/nicht freigegebene Ids 404", { skip }, async () => {
  const r = await get(`/api/internal/portal/entries/${ids.a}`, headers("cust-a"));
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.data).sort(), ["attachments", "category", "context", "id", "steps", "template", "title", "updatedAt"]);
  assert.deepEqual(r.data.steps, ["Schritt eins", "Schritt zwei"]);
  assert.deepEqual(r.data.attachments.map((a) => a.name), ["anleitung-alpha.txt"]);
  assert.ok(!JSON.stringify(r.data).includes("ROHTEXT"));
  assert.ok(!JSON.stringify(r.data).includes("m.mitarbeiter"));
  for (const id of [ids.b, ids.intern, ids.aAus, ids.alleAus, 999999]) {
    assert.equal((await get(`/api/internal/portal/entries/${id}`, headers("cust-a"))).status, 404, `Eintrag ${id}`);
    assert.equal((await get(`/api/internal/portal/entries/${id}/pdf`, headers("cust-a"))).status, 404, `PDF ${id}`);
  }
  assert.equal((await get("/api/internal/portal/entries/abc", headers("cust-a"))).status, 404);
});

test("PDF nennt nur freigegebene Anhänge", { skip }, async () => {
  const r = await get(`/api/internal/portal/entries/${ids.a}/pdf`, headers("cust-a"));
  assert.equal(r.status, 200);
  assert.match(r.buf.toString(), /anleitung-alpha\.txt/);
  assert.doesNotMatch(r.buf.toString(), /passwoerter/);
});

test("Anhänge: eigener Schalter UND sichtbarer Eintrag; fremde Anhang-Id 404", { skip }, async () => {
  const ok = await get(`/api/internal/portal/attachments/${ids.attA}`, headers("cust-a"));
  assert.equal(ok.status, 200);
  assert.equal(ok.buf.toString(), "Inhalt anleitung-alpha.txt");
  assert.equal((await get(`/api/internal/portal/attachments/${ids.attAhidden}`, headers("cust-a"))).status, 404);
  assert.equal((await get(`/api/internal/portal/attachments/${ids.attB}`, headers("cust-a"))).status, 404);
  // Eintrag zurückgenommen → auch der freigegebene Anhang weg.
  await pool.query("UPDATE entries SET portal_visible = false WHERE id = $1", [ids.a]);
  assert.equal((await get(`/api/internal/portal/attachments/${ids.attA}`, headers("cust-a"))).status, 404);
  assert.equal((await get(`/api/internal/portal/entries/${ids.a}`, headers("cust-a"))).status, 404);
  await pool.query("UPDATE entries SET portal_visible = true WHERE id = $1", [ids.a]);
});

test("ohne gültiges Geheimnis/Kontext: 404", { skip }, async () => {
  assert.equal((await get("/api/internal/portal/entries", headers("cust-a", { auth: "falsch" }))).status, 404);
  assert.equal((await get("/api/internal/portal/entries", headers("cust-a", { secret: "falsch" }))).status, 404);
  assert.equal((await get("/api/internal/portal/entries", { "X-Internal-Auth": API })).status, 404);
  assert.equal((await get("/api/internal/portal/handbuch", headers("cust-a", { secret: "falsch" }))).status, 404);
});

test("Handbuch: nur freigeschaltete Kapitel mit Zielgruppe Kunde", { skip }, async () => {
  const r = await get("/api/internal/portal/handbuch", headers("cust-a"));
  assert.deepEqual(r.data.chapters.map((c) => c.slug), ["kunden-portal"]);
  assert.equal((await get("/api/internal/portal/handbuch/kunden-portal", headers("cust-a"))).data.html, "<p>Kunde</p>");
  assert.equal((await get("/api/internal/portal/handbuch/kunden-statusseite", headers("cust-a"))).status, 404);
  assert.equal((await get("/api/internal/portal/handbuch/intern-kapitel", headers("cust-a"))).status, 404, "freigeschaltet, aber nicht für Kunden");
});
