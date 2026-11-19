// Kundenportal, Tiefe-Runde portal-inhalte: Anleitungen, Notfall, Berichte & Nachweise, Mein
// Profil, „Problem gelöst“/Schließen und Bewertung. Das Portal entscheidet keine Sichtbarkeit --
// geprüft wird hier, dass es (1) nur mit Sitzung und bei Schreibwegen nur mit CSRF-Kopf arbeitet,
// (2) den signierten Kontext der Sitzung unverändert weiterreicht und NIE eine Kundenkennung aus der
// Anfrage übernimmt, (3) ungültige Kennungen gar nicht erst weitergibt und (4) 404/Fehler der
// Ziel-Apps korrekt abbildet. Die eigentliche Mandantentrennung testen die Ziel-Apps selbst
// (know/test/customer-portal-db, emergency/test/portal-content, runbooks/test/portal-nachweis,
// tickets/test/portal-inhalte, customers/test/portal-profile).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("portal", { off: ["doku", "go", "labels", "lookup", "pass", "profile", "sites", "speak"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.PORTAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "portal-inhalte-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").install("portal");
process.env.BRAND_NAME = "Beispiel IT";

const { getDb } = require("../lib/db");
const sessions = require("../lib/sessions");

// Ein Fake für customers/tickets/know/emergency/runbooks: dieselbe Adresse für alle, Pfade sind
// eindeutig. Jede Anfrage wird mitgeschrieben (Pfad, Methode, Kopf, Rumpf).
const seen = [];
const CONTEXT = "signierter-kontext-von-customers";
let contactAccess = "all";
let upstreamStatus = null; // erzwingt z. B. 404/500 für den nächsten Inhaltsaufruf
function send(res, status, body, type = "application/json") {
  res.statusCode = status;
  res.setHeader("Content-Type", type);
  res.end(type === "application/json" ? JSON.stringify(body) : body);
}
const fake = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const url = new URL(req.url, "http://x");
    seen.push({ method: req.method, path: url.pathname + url.search, auth: req.headers["x-service-token"], ctx: req.headers["x-portal-context"], body: raw });
    if (!require("@emha/stack-core/service-auth-testkit").accepts(req)) return send(res, 404, {});
    if (req.method === "GET" && url.pathname === "/api/internal/portal/contacts/k-1") {
      return send(res, 200, {
        contactId: "k-1", customerId: "c-1", name: "Petra Kunde", emailHash: "h", access: contactAccess, context: CONTEXT,
        profile: { email: "petra@kunde.example", phone: "0731 1", mobile: null, notify: true },
        customer: { id: "c-1", name: "Kunde GmbH", portalEnabled: true, status: "aktiv" },
      });
    }
    if (req.headers["x-portal-context"] !== CONTEXT) return send(res, 404, {});
    if (upstreamStatus) {
      const s = upstreamStatus;
      upstreamStatus = null;
      return send(res, s, {});
    }
    const p = url.pathname;
    if (req.method === "PATCH" && p === "/api/internal/portal/contacts/k-1/profile") {
      const b = JSON.parse(raw || "{}");
      if (b.phone === "abc") return send(res, 400, { error: "Telefonnummern dürfen nur Ziffern … enthalten." });
      return send(res, 200, { ok: true, changed: ["Name"], name: b.name || "Petra Kunde", profile: {} });
    }
    if (p === "/api/internal/portal/entries") return send(res, 200, { entries: [{ id: 7, title: "Drucker", category: "Drucker", forYou: false, updatedAt: 1 }] });
    if (p === "/api/internal/portal/entries/7") return send(res, 200, { id: 7, title: "Drucker", steps: ["a"], attachments: [] });
    if (p === "/api/internal/portal/entries/7/pdf") return send(res, 200, "%PDF-know", "application/pdf");
    if (p === "/api/internal/portal/attachments/9") {
      res.setHeader("Content-Disposition", 'inline; filename="x.txt"');
      return send(res, 200, "anhang", "text/plain");
    }
    if (p === "/api/internal/portal/handbuch") return send(res, 200, { chapters: [{ slug: "kunden-portal", title: "Das Kundenportal", summary: "Anmelden" }] });
    if (p === "/api/internal/portal/handbuch/kunden-portal") return send(res, 200, { slug: "kunden-portal", title: "Das Kundenportal", html: "<p>x</p>" });
    if (p === "/api/internal/portal/notfall") return send(res, 200, { available: true, versionLabel: "1.0", contacts: [] });
    if (p === "/api/internal/portal/notfall/handbuch.pdf") return send(res, 200, "%PDF-notfall", "application/pdf");
    if (p === "/api/internal/portal/reports") return send(res, 200, { reports: [{ ref: "rep-ref-123456", month: "2026-08", fileName: "x.pdf", releasedAt: 1 }] });
    if (p === "/api/internal/portal/reports/rep-ref-123456") return send(res, 200, "%PDF-monat", "application/pdf");
    if (p === "/api/internal/portal/wartung") return send(res, 200, { nachweise: [{ ref: "wart-ref-123456", title: "Monatswartung", completedAt: 1 }] });
    if (p === "/api/internal/portal/wartung/wart-ref-123456") return send(res, 200, { ref: "wart-ref-123456", title: "Monatswartung", steps: [] });
    if (p === "/api/internal/portal/wartung/wart-ref-123456/nachweis.pdf") return send(res, 200, "%PDF-wartung", "application/pdf");
    const resolution = /^\/api\/internal\/portal\/tickets\/([^/]+)\/resolution$/.exec(p);
    if (req.method === "POST" && resolution) {
      if (resolution[1] === "fremd") return send(res, 404, {});
      const b = JSON.parse(raw || "{}");
      if (b.action === "bestaetigen" && resolution[1] === "offen") return send(res, 409, { error: "Dieser Vorgang ist nicht als gelöst markiert." });
      return send(res, 200, { ok: true, status: "geschlossen" });
    }
    const rating = /^\/api\/internal\/portal\/tickets\/([^/]+)\/rating$/.exec(p);
    if (req.method === "POST" && rating) {
      const b = JSON.parse(raw || "{}");
      if (b.score !== 4) return send(res, 400, { error: "Bitte eine Bewertung von 1 bis 5 wählen." });
      return send(res, 201, { ok: true });
    }
    if (p === "/api/internal/portal/tickets") return send(res, 200, { tickets: [], page: 1, pageSize: 50, hasMore: false, statuses: [] });
    return send(res, 404, {});
  });
});

let server;
let base;
let db;
let cookie;
let csrf;

async function call(method, url, { body, headers = {}, withCsrf = true, withCookie = true } = {}) {
  const h = { Accept: "application/json", "X-Internal-Auth": "test", ...headers };
  if (body !== undefined) h["Content-Type"] = "application/json";
  if (withCookie) h.Cookie = `__Host-portal_sid=${cookie}`;
  if (withCsrf && method !== "GET") h["X-Portal-CSRF"] = csrf;
  const res = await fetch(base + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  const buf = Buffer.from(await res.arrayBuffer());
  let data = {};
  try { data = JSON.parse(buf.toString("utf8")); } catch { data = {}; }
  return { status: res.status, data, buf, headers: res.headers };
}
const last = () => seen[seen.length - 1];
const contentCalls = () => seen.filter((s) => !s.path.startsWith("/api/internal/portal/contacts/k-1") || s.method !== "GET");

before(async () => {
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${fake.address().port}`;
  for (const k of ["CUSTOMERS_URL", "TICKETS_URL", "KNOW_URL", "EMERGENCY_URL", "RUNBOOKS_URL", "SETTINGS_URL"]) process.env[k] = url;
  const { createApp } = require("../server");
  db = getDb();
  server = createApp({ db }).listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  await new Promise((r) => fake.close(r));
});
beforeEach(() => {
  db.exec("DELETE FROM rate_events; DELETE FROM sessions; DELETE FROM audit;");
  const s = sessions.createSession(db, { contactId: "k-1", customerId: "c-1", emailHash: "h" });
  cookie = s.cookie;
  csrf = s.csrfToken;
  seen.length = 0;
  contactAccess = "all";
  upstreamStatus = null;
});

test("ohne Sitzung: alle neuen Bereiche 401, kein Aufruf an eine Ziel-App", async () => {
  for (const p of ["/api/anleitungen", "/api/anleitungen/7", "/api/anleitungen/7/pdf", "/api/anleitungen-anhang/9", "/api/handbuch/kunden-portal", "/api/notfall", "/api/notfall/handbuch.pdf", "/api/berichte", "/api/berichte/monat/rep-ref-123456", "/api/wartung/wart-ref-123456", "/api/wartung/wart-ref-123456/pdf", "/api/profil"]) {
    assert.equal((await call("GET", p, { withCookie: false })).status, 401, p);
  }
  assert.equal(seen.length, 0);
});

test("Kontext der Sitzung wird unverändert weitergereicht, mit PORTAL_API_SECRET", async () => {
  const r = await call("GET", "/api/anleitungen?q=Drucker");
  assert.equal(r.status, 200);
  assert.equal(r.data.entries.length, 1);
  assert.deepEqual(r.data.chapters, [], "Kapitel werden nach der Suche gefiltert");
  assert.deepEqual((await call("GET", "/api/anleitungen?q=anmelden")).data.chapters.map((c) => c.slug), ["kunden-portal"]);
  const calls = contentCalls();
  assert.ok(calls.length >= 2);
  for (const c of calls) {
    assert.equal(c.ctx, CONTEXT);
    assert.match(String(c.auth), /^v1\./);
  }
  assert.ok(calls.some((c) => c.path === "/api/internal/portal/entries?q=Drucker"));
});

test("ungültige Kennungen erreichen die Ziel-App nicht (404 im Portal)", async () => {
  for (const p of ["/api/anleitungen/abc", "/api/anleitungen/..%2F..%2Fx/pdf", "/api/anleitungen-anhang/-1", "/api/handbuch/..%2Fetc", "/api/berichte/monat/kurz", "/api/wartung/a%20b%20c%20d%20e%20f", "/api/wartung/x/pdf"]) {
    seen.length = 0;
    const r = await call("GET", p);
    assert.equal(r.status, 404, p);
    assert.deepEqual(contentCalls(), [], `${p} darf nicht weitergereicht werden`);
  }
});

test("Downloads: immer als Anhang (auch wenn die Ziel-App inline sagt), Prüfprotokoll", async () => {
  const pdf = await call("GET", "/api/anleitungen/7/pdf");
  assert.equal(pdf.status, 200);
  assert.equal(pdf.buf.toString(), "%PDF-know");
  const att = await call("GET", "/api/anleitungen-anhang/9");
  assert.match(att.headers.get("content-disposition"), /^attachment/);
  assert.equal(att.headers.get("x-content-type-options"), "nosniff");
  for (const p of ["/api/notfall/handbuch.pdf", "/api/berichte/monat/rep-ref-123456", "/api/wartung/wart-ref-123456/pdf"]) {
    const r = await call("GET", p);
    assert.equal(r.status, 200, p);
    assert.match(r.buf.toString(), /^%PDF/);
  }
  const kinds = db.prepare("SELECT kind FROM audit").all().map((a) => a.kind);
  assert.equal(kinds.filter((k) => k === "document_download").length, 5);
});

test("404 der Ziel-App → 404 mit freundlichem Text; Fehler → 503", async () => {
  upstreamStatus = 404;
  const nf = await call("GET", "/api/anleitungen/7");
  assert.equal(nf.status, 404);
  assert.match(nf.data.error, /nicht freigegeben/);
  upstreamStatus = 500;
  assert.equal((await call("GET", "/api/notfall")).status, 503);
  upstreamStatus = 404;
  assert.equal((await call("GET", "/api/wartung/wart-ref-123456/pdf")).status, 404);
});

test("Berichte: beide Listen zusammengeführt", async () => {
  const r = await call("GET", "/api/berichte");
  assert.equal(r.status, 200);
  assert.equal(r.data.reports.length, 1);
  assert.equal(r.data.nachweise.length, 1);
  assert.equal(r.data.partial, false);
});

test("Problem gelöst/Schließen/Bewertung: CSRF Pflicht, Fehlertexte von tickets, Prüfprotokoll", async () => {
  assert.equal((await call("POST", "/api/tickets/geloest/resolution", { body: { action: "bestaetigen" }, withCsrf: false })).status, 403);
  assert.equal((await call("POST", "/api/tickets/geloest/resolution", { body: { action: "loeschen" } })).status, 400);
  const ok = await call("POST", "/api/tickets/geloest/resolution", { body: { action: "bestaetigen" } });
  assert.equal(ok.status, 200);
  assert.equal(last().ctx, CONTEXT);
  const conflict = await call("POST", "/api/tickets/offen/resolution", { body: { action: "bestaetigen" } });
  assert.equal(conflict.status, 409);
  assert.match(conflict.data.error, /nicht als gelöst/);
  assert.equal((await call("POST", "/api/tickets/fremd/resolution", { body: { action: "schliessen" } })).status, 404);
  assert.equal((await call("POST", "/api/tickets/geloest/rating", { body: { score: 4 }, withCsrf: false })).status, 403);
  assert.equal((await call("POST", "/api/tickets/geloest/rating", { body: { score: 9 } })).status, 400);
  assert.equal((await call("POST", "/api/tickets/geloest/rating", { body: { score: 4, comment: "gut" } })).status, 201);
  const kinds = db.prepare("SELECT kind FROM audit").all().map((a) => a.kind).sort();
  assert.deepEqual(kinds, ["ticket_confirmed", "ticket_rated"]);
});

test("Bewertung: Kommentar über 500 Zeichen wird im Portal abgewiesen (Sie-Form), ohne tickets zu fragen; genau 500 gehen durch", async () => {
  // Der Live-Check der Sitzung (Kontakt bei customers) ist ein anderer Aufruf -- gezählt wird nur Bewerten.
  const ratingCalls = () => seen.filter((x) => x.method === "POST" && x.path.endsWith("/rating")).length;
  const before = ratingCalls();
  const tooLong = await call("POST", "/api/tickets/geloest/rating", { body: { score: 4, comment: "x".repeat(501) } });
  assert.equal(tooLong.status, 400);
  assert.match(tooLong.data.error, /Bitte fassen Sie Ihren Kommentar auf höchstens 500 Zeichen zusammen/);
  assert.equal(ratingCalls(), before, "kein Aufruf an tickets");
  // Leerraum am Rand zählt nicht mit (tickets schneidet ihn ab)
  const ok = await call("POST", "/api/tickets/geloest/rating", { body: { score: 4, comment: `  ${"y".repeat(500)}  ` } });
  assert.equal(ok.status, 201);
  assert.equal(ratingCalls(), before + 1);
});

test("Mein Profil: Lesen aus dem Live-Check, Ändern nur mit CSRF, nur erlaubte Felder, Kontakt aus der Sitzung", async () => {
  const p = await call("GET", "/api/profil");
  assert.deepEqual(p.data, { name: "Petra Kunde", customerName: "Kunde GmbH", access: "all", email: "petra@kunde.example", phone: "0731 1", mobile: "", notify: true });
  assert.equal((await call("PATCH", "/api/profil", { body: { name: "X" }, withCsrf: false })).status, 403);
  const ok = await call("PATCH", "/api/profil", { body: { name: "Petra Neu", email: "boese@example.test", contactId: "k-2", notify: false, portalAccess: "all" } });
  assert.equal(ok.status, 200);
  const sent = seen.find((s) => s.method === "PATCH");
  assert.equal(sent.path, "/api/internal/portal/contacts/k-1/profile", "Kontakt kommt aus der Sitzung, nie aus dem Rumpf");
  assert.equal(sent.ctx, CONTEXT);
  assert.deepEqual(JSON.parse(sent.body), { name: "Petra Neu", notify: false });
  const bad = await call("PATCH", "/api/profil", { body: { phone: "abc" } });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Telefonnummern/);
});

test("Ticketliste reicht Suche/Filter/Sortierung als Wunsch weiter", async () => {
  await call("GET", "/api/tickets?state=alle&q=Drucker&status=geloest&mine=1&sort=created&customerId=fremd");
  const listCall = seen.find((s) => s.path.startsWith("/api/internal/portal/tickets?"));
  const qs = new URL(listCall.path, "http://x").searchParams;
  assert.equal(qs.get("state"), "alle");
  assert.equal(qs.get("q"), "Drucker");
  assert.equal(qs.get("status"), "geloest");
  assert.equal(qs.get("mine"), "1");
  assert.equal(qs.get("sort"), "created");
  assert.equal(qs.get("customerId"), null, "Kundenkennung aus der Anfrage wird nie weitergereicht");
});
