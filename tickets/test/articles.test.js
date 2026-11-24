// Artikelstamm (lib/articles.js, Migration 202611241200_articles): Validierung als ablehnender
// Schritt, Rechte (Stammdaten verwalten + Preise sehen zum Schreiben, Lesen für alle, Preise fallen
// ohne „Preise sehen“ heraus), Suche über Nummer und Name, Deaktivieren statt Löschen, Eindeutigkeit
// der Artikelnummer ohne Rücksicht auf Groß-/Kleinschreibung, Demo-Seed idempotent.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status"] });
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-articles-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;

const PERMS = require("@emha/stack-core/stack-perms");
// Nachgebautes settings: Rechte je Nutzer.
const ROLES = {
  "p.pflege": ["stammdaten.verwalten", "preise.sehen"],
  "n.nurstamm": ["stammdaten.verwalten"], // ohne Preise sehen
  "t.techniker": ["tickets.anlegen", "angebote.sehen", "angebote.bearbeiten", "preise.sehen"],
  "o.ohnepreise": ["angebote.sehen"],
};
const settings = http.createServer((req, res) => {
  const user = new URL(req.url, "http://x").searchParams.get("user");
  const permissions = ROLES[user];
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(permissions ? { source: "rollen", roles: ["Test"], permissions } : { source: "standard", roles: [], permissions: PERMS.STANDARD_KEYS }));
});

const { createApp } = require("../server");
const P = require("../lib/permissions");
const A = require("../lib/articles");

const who = (username, groups = "tool-tickets") => ({
  "X-Internal-Auth": "test", "X-Authentik-Username": username, "X-Authentik-Name": username, "X-Authentik-Email": `${username}@example.test`, "X-Authentik-Groups": groups,
});
const ADMIN = who("a.schmidt", "admins");
const PFLEGE = who("p.pflege");
const NURSTAMM = who("n.nurstamm");
const TECH = who("t.techniker");
const OHNEPREISE = who("o.ohnepreise");

let server;
let base;
async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

before(async () => {
  settings.listen(0);
  await new Promise((r) => settings.once("listening", r));
  require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
  process.env.SETTINGS_URL = `http://127.0.0.1:${settings.address().port}`;
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  settings.close();
});

// --- Validierung (reine Funktion) ---------------------------------------------------------------------

test("validateArticle: Pflichtfelder, Längen, Einheit, Preis, Steuersatz, aktiv", () => {
  const ok = A.validateArticle({ articleNo: " SW-1 ", name: " Switch ", unitPriceCents: "1999", taxRateBp: 700, unit: "Stk" });
  assert.deepEqual(ok.value, { articleNo: "SW-1", name: "Switch", description: "", unit: "Stk", unitPriceCents: 1999, taxRateBp: 700, active: true });
  // Vorgaben: Einheit Stk, 19 %, aktiv, Preis offen
  assert.deepEqual(A.validateArticle({ articleNo: "X", name: "Y" }).value, { articleNo: "X", name: "Y", description: "", unit: "Stk", unitPriceCents: null, taxRateBp: 1900, active: true });
  const err = (body, re) => assert.match(A.validateArticle(body).error || "", re, JSON.stringify(body));
  err({ name: "Y" }, /Artikelnummer erforderlich/);
  err({ articleNo: "   ", name: "Y" }, /Artikelnummer erforderlich/);
  err({ articleNo: "X" }, /Bezeichnung erforderlich/);
  err({ articleNo: "X".repeat(101), name: "Y" }, /Artikelnummer höchstens/);
  err({ articleNo: "X", name: "Y".repeat(201) }, /Bezeichnung höchstens/);
  err({ articleNo: "X", name: "Y", description: "d".repeat(1001) }, /Beschreibung höchstens/);
  err({ articleNo: "X", name: "Y", unit: "Fass" }, /Einheit muss/);
  err({ articleNo: "X", name: "Y", unitPriceCents: -1 }, /Einzelpreis/);
  err({ articleNo: "X", name: "Y", unitPriceCents: 12.5 }, /Einzelpreis/);
  err({ articleNo: "X", name: "Y", unitPriceCents: "abc" }, /Einzelpreis/);
  err({ articleNo: "X", name: "Y", unitPriceCents: 100000001 }, /Einzelpreis/);
  err({ articleNo: "X", name: "Y", taxRateBp: 3001 }, /Steuersatz/);
  err({ articleNo: "X", name: "Y", taxRateBp: -5 }, /Steuersatz/);
  err({ articleNo: "X", name: "Y", active: "ja" }, /aktiv/);
  assert.equal(A.validateArticle({ articleNo: "X", name: "Y", unitPriceCents: 0 }).value.unitPriceCents, 0, "0 € ist ein gültiger Preis (inklusive Leistung)");
  assert.equal(A.validateArticle({ articleNo: "X", name: "Y", unitPriceCents: "" }).value.unitPriceCents, null);
  assert.match(A.validateArticle(null).error, /Artikelnummer/);
});

test("validateArticle beim Ändern: nicht gesendete Felder bleiben, ein Preis lässt sich auf offen stellen", () => {
  const row = { article_no: "SW-1", name: "Switch", description: "d", unit: "m", unit_price_cents: 500, tax_rate_bp: 700, active: 1 };
  assert.deepEqual(A.validateArticle({ name: "Neu" }, { existing: row }).value, { articleNo: "SW-1", name: "Neu", description: "d", unit: "m", unitPriceCents: 500, taxRateBp: 700, active: true });
  assert.equal(A.validateArticle({ unitPriceCents: null }, { existing: row }).value.unitPriceCents, null);
  assert.equal(A.validateArticle({ active: false }, { existing: row }).value.active, false);
});

// --- Migration -----------------------------------------------------------------------------------------

test("Migration: Tabelle articles mit den Spalten des Auftrags, Artikelnummer eindeutig ohne Groß-/Kleinschreibung", () => {
  const { getDb } = require("../lib/db");
  const db = getDb();
  const cols = db.prepare("PRAGMA table_info(articles)").all().map((c) => c.name);
  assert.deepEqual(cols, ["id", "article_no", "name", "description", "unit", "unit_price_cents", "tax_rate_bp", "active", "created_at", "updated_at"]);
  const applied = db.prepare("SELECT name FROM stack_migrations").all().map((r) => r.name);
  assert.ok(applied.some((n) => n.includes("articles")), "als Migrationsdatei gebucht");
});

// --- Rechte ----------------------------------------------------------------------------------------------

test("Regeltabelle: Schreiben braucht Stammdaten verwalten und Preise sehen, Lesen kein Recht", () => {
  for (const m of ["POST", "PUT", "PATCH", "DELETE"]) assert.deepEqual(P.ruleFor(m, "/api/articles/3"), ["stammdaten.verwalten", "preise.sehen"], m);
  assert.deepEqual(P.ruleFor("POST", "/api/articles"), ["stammdaten.verwalten", "preise.sehen"]);
  assert.deepEqual(P.ruleFor("POST", "/API/Articles/"), ["stammdaten.verwalten", "preise.sehen"]);
  assert.deepEqual(P.ruleFor("GET", "/api/articles"), []);
});

let hubId;
test("POST /api/articles legt an (201), Antwort in Cent und Basispunkten", async () => {
  const r = await call("POST", "/api/articles", { headers: PFLEGE, body: { articleNo: "HW-SW24", name: "Switch 24 Port", description: "PoE+", unit: "Stk", unitPriceCents: 38900, taxRateBp: 1900 } });
  assert.equal(r.status, 201);
  assert.equal(r.data.articleNo, "HW-SW24");
  assert.equal(r.data.unitPriceCents, 38900);
  assert.equal(r.data.taxRateBp, 1900);
  assert.equal(r.data.active, true);
  hubId = r.data.id;
  assert.equal((await call("POST", "/api/articles", { body: { articleNo: "LIZ-M365", name: "Microsoft 365 Business", unit: "Pausch.", unitPriceCents: 2290 } })).status, 201);
  assert.equal((await call("POST", "/api/articles", { body: { articleNo: "PA-ANFAHRT", name: "Anfahrtspauschale" } })).data.unitPriceCents, null, "Preis offen erlaubt");
});

test("POST lehnt ab: Pflichtfelder (400) und doppelte Nummer in jeder Schreibweise (409)", async () => {
  const bad = await call("POST", "/api/articles", { body: { name: "Ohne Nummer" } });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Artikelnummer erforderlich/);
  assert.equal((await call("POST", "/api/articles", { body: { articleNo: "X1" } })).status, 400);
  assert.equal((await call("POST", "/api/articles", { body: { articleNo: "X1", name: "Y", unit: "Fass" } })).status, 400);
  const dup = await call("POST", "/api/articles", { body: { articleNo: "hw-sw24", name: "Doppelt" } });
  assert.equal(dup.status, 409);
  assert.match(dup.data.error, /gibt es schon/);
});

test("Rechte: ohne Stammdaten-Recht 403, ohne Preise sehen 403, mit beidem erlaubt", async () => {
  const body = { articleNo: "R-1", name: "Rechtetest" };
  const techniker = await call("POST", "/api/articles", { headers: TECH, body });
  assert.equal(techniker.status, 403);
  assert.equal(techniker.data.permission, "stammdaten.verwalten");
  const ohnePreise = await call("POST", "/api/articles", { headers: NURSTAMM, body });
  assert.equal(ohnePreise.status, 403);
  assert.equal(ohnePreise.data.permission, "preise.sehen");
  assert.equal((await call("PUT", `/api/articles/${hubId}`, { headers: TECH, body: { name: "x" } })).status, 403);
  assert.equal((await call("DELETE", `/api/articles/${hubId}`, { headers: TECH })).status, 403);
  assert.equal((await call("POST", "/api/articles", { headers: PFLEGE, body })).status, 201);
});

test("Lesen: jede angemeldete Person sieht die aktiven Artikel; ohne Preise sehen fehlen die Preise", async () => {
  const tech = await call("GET", "/api/articles", { headers: TECH });
  assert.equal(tech.status, 200);
  const sw = tech.data.articles.find((a) => a.articleNo === "HW-SW24");
  assert.equal(sw.unitPriceCents, 38900);
  const blind = await call("GET", "/api/articles", { headers: OHNEPREISE });
  assert.equal(blind.status, 200);
  const swBlind = blind.data.articles.find((a) => a.articleNo === "HW-SW24");
  assert.equal(swBlind.name, "Switch 24 Port");
  assert.equal("unitPriceCents" in swBlind, false, "Preisfeld fehlt ganz");
});

// --- Suche, Ändern, Deaktivieren ------------------------------------------------------------------------

test("GET ?q= sucht in Nummer und Name ohne Groß-/Kleinschreibung; Sonderzeichen sind wörtlich", async () => {
  const names = async (q) => (await call("GET", `/api/articles?q=${encodeURIComponent(q)}`)).data.articles.map((a) => a.articleNo);
  assert.deepEqual(await names("sw24"), ["HW-SW24"]);
  assert.deepEqual(await names("microsoft"), ["LIZ-M365"]);
  assert.deepEqual(await names("PA-"), ["PA-ANFAHRT"]);
  assert.deepEqual(await names("gibtsnicht"), []);
  assert.deepEqual(await names("%"), [], "% ist kein Platzhalter");
  assert.deepEqual(await names("_"), [], "_ ist kein Platzhalter");
  const alle = await names("");
  assert.deepEqual(alle, [...alle].sort((a, b) => a.localeCompare(b)), "nach Nummer sortiert");
});

test("PUT ändert einzelne Felder, Nummer-Konflikt gibt 409, unbekannte ID 404", async () => {
  const r = await call("PUT", `/api/articles/${hubId}`, { headers: PFLEGE, body: { unitPriceCents: 41900, name: "Switch 24 Port PoE+" } });
  assert.equal(r.status, 200);
  assert.equal(r.data.unitPriceCents, 41900);
  assert.equal(r.data.name, "Switch 24 Port PoE+");
  assert.equal(r.data.articleNo, "HW-SW24", "nicht gesendet: bleibt");
  assert.equal(r.data.unit, "Stk");
  assert.equal((await call("PUT", `/api/articles/${hubId}`, { body: { articleNo: "liz-m365" } })).status, 409);
  assert.equal((await call("PUT", `/api/articles/${hubId}`, { body: { name: "" } })).status, 400);
  assert.equal((await call("PUT", "/api/articles/999999", { body: { name: "x" } })).status, 404);
  assert.equal((await call("PUT", `/api/articles/${hubId}`, { body: { unitPriceCents: null } })).data.unitPriceCents, null);
  await call("PUT", `/api/articles/${hubId}`, { body: { unitPriceCents: 41900 } });
});

test("DELETE deaktiviert nur: fehlt in der Standardliste, bleibt für Verwaltung mit active=all, lässt sich reaktivieren", async () => {
  const del = await call("DELETE", `/api/articles/${hubId}`, { headers: PFLEGE });
  assert.equal(del.status, 200);
  assert.equal(del.data.deactivated, true);
  assert.equal(del.data.article.active, false);
  const std = (await call("GET", "/api/articles", { headers: TECH })).data.articles.map((a) => a.articleNo);
  assert.ok(!std.includes("HW-SW24"), "Standard: nur aktive");
  const techAll = (await call("GET", "/api/articles?active=all", { headers: TECH })).data.articles.map((a) => a.articleNo);
  assert.ok(!techAll.includes("HW-SW24"), "active=all nur für Verwaltung");
  const mgmtAll = (await call("GET", "/api/articles?active=all", { headers: PFLEGE })).data.articles;
  const row = mgmtAll.find((a) => a.articleNo === "HW-SW24");
  assert.ok(row && row.active === false, "Verwaltung sieht den inaktiven Artikel");
  assert.equal((await call("GET", "/api/articles?q=sw24")).data.articles.length, 0, "Suche: nur aktive");
  assert.equal((await call("GET", "/api/articles?q=sw24&active=all")).data.articles.length, 1);
  // Zeile ist noch da (nicht gelöscht) und lässt sich wieder aktivieren
  const back = await call("PUT", `/api/articles/${hubId}`, { body: { active: true } });
  assert.equal(back.status, 200);
  assert.equal(back.data.active, true);
  assert.equal((await call("DELETE", "/api/articles/999999")).status, 404);
});

test("Kopie statt Kopplung: Angebotsposition mit Werten aus dem Stamm bleibt nach Preisänderung im Stamm unverändert", async () => {
  const customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  const art = (await call("GET", "/api/articles?q=sw24")).data.articles[0];
  const item = { name: art.name, articleNo: art.articleNo, description: art.description, quantity: 1, unit: art.unit, unitPriceCents: art.unitPriceCents, taxRateBp: art.taxRateBp };
  const q = await call("POST", "/api/quotes", { body: { customerId, subject: "Netzwerk", items: [item] } });
  assert.equal(q.status, 201, JSON.stringify(q.data));
  await call("PUT", `/api/articles/${art.id}`, { body: { unitPriceCents: 99900 } });
  const after = (await call("GET", `/api/quotes/${q.data.id}`)).data;
  assert.equal(after.version.items[0].unitPriceCents, art.unitPriceCents, "Angebot behält den Preis von damals");
  assert.equal(after.version.items[0].articleNo, "HW-SW24");
});

// --- Demo-Seed -----------------------------------------------------------------------------------------------

test("seed-demo: Beispielartikel idempotent, --dry-run schreibt nichts", () => {
  const { getDb } = require("../lib/db");
  const db = getDb();
  const seed = require("../seed-demo");
  const count = () => db.prepare("SELECT COUNT(*) AS n FROM articles WHERE article_no LIKE 'HW-%' OR article_no LIKE 'LIZ-%' OR article_no LIKE 'PA-%'").get().n;
  assert.equal(typeof seed.seedArticles, "function");
  const before = count();
  const dry = { articlesCreated: 0 };
  seed.seedArticles(db, Date.now(), true, dry);
  assert.equal(count(), before, "Trockenlauf schreibt nichts");
  const first = {};
  seed.seedArticles(db, Date.now(), false, first);
  const afterFirst = count();
  const second = {};
  seed.seedArticles(db, Date.now(), false, second);
  assert.equal(second.articlesCreated, 0, "zweiter Lauf legt nichts an");
  assert.equal(count(), afterFirst);
  assert.ok(seed.DEMO_ARTICLES.length >= 4 && seed.DEMO_ARTICLES.length <= 5);
  for (const a of seed.DEMO_ARTICLES) assert.ok(db.prepare("SELECT 1 FROM articles WHERE article_no = ?").get(a.articleNo), a.articleNo);
});
