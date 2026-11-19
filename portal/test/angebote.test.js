// Kundenportal, Welle 4: Angebote ansehen, annehmen, ablehnen. Das Portal entscheidet keine
// Sichtbarkeit -- geprüft wird hier, dass es (1) nur mit Sitzung und bei Schreibwegen nur mit CSRF-Kopf
// arbeitet, (2) den signierten Kontext unverändert weiterreicht und nie einen Kunden aus der Anfrage
// übernimmt, (3) ungültige Kennungen und Aktionen gar nicht erst weitergibt, (4) die IP-Adresse der
// Annahme mitgibt und (5) Fehler der Ziel-App (400/409/404) richtig abbildet. Die Mandantentrennung
// selbst testet tickets/test/quotes.test.js.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("portal", { off: ["doku", "go", "labels", "lookup", "pass", "profile", "sites", "speak"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.PORTAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "portal-angebote-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").install("portal");
process.env.BRAND_NAME = "Beispiel IT";

const { getDb } = require("../lib/db");
const sessions = require("../lib/sessions");

const seen = [];
const CONTEXT = "signierter-kontext-von-customers";
let upstream = null; // { status, body } für den nächsten Entscheidungsaufruf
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
    seen.push({ method: req.method, path: url.pathname, auth: req.headers["x-service-token"], ctx: req.headers["x-portal-context"], body: raw });
    if (!require("@emha/stack-core/service-auth-testkit").accepts(req)) return send(res, 404, {});
    if (req.method === "GET" && url.pathname === "/api/internal/portal/contacts/k-1") {
      return send(res, 200, {
        contactId: "k-1", customerId: "c-1", name: "Petra Kunde", emailHash: "h", access: "all", context: CONTEXT,
        profile: { email: "petra@kunde.example", phone: "0731 1", mobile: null, notify: true },
        customer: { id: "c-1", name: "Kunde GmbH", portalEnabled: true, status: "aktiv" },
      });
    }
    if (req.headers["x-portal-context"] !== CONTEXT) return send(res, 404, {});
    const p = url.pathname;
    if (p === "/api/internal/portal/quotes") return send(res, 200, { quotes: [{ ref: "qref-123456789", number: "AN-2026-0001", subject: "Firewall", status: "versendet", grossCents: 119000, canDecide: true }] });
    if (p === "/api/internal/portal/quotes/qref-123456789") return send(res, 200, { ref: "qref-123456789", number: "AN-2026-0001", version: 1, items: [], totals: {} });
    if (p === "/api/internal/portal/quotes/qref-123456789/pdf") return send(res, 200, "%PDF-angebot", "application/pdf");
    if (req.method === "POST" && p === "/api/internal/portal/quotes/qref-123456789/decision") {
      if (upstream) { const u = upstream; upstream = null; return send(res, u.status, u.body); }
      return send(res, 200, { ok: true, status: JSON.parse(raw).action === "annehmen" ? "angenommen" : "abgelehnt" });
    }
    return send(res, 404, {});
  });
});

let server;
let base;
let db;
let cookie;
let csrf;

async function call(method, url, { body, withCsrf = true, withCookie = true } = {}) {
  const h = { Accept: "application/json", "X-Internal-Auth": "test" };
  if (body !== undefined) h["Content-Type"] = "application/json";
  if (withCookie) h.Cookie = `__Host-portal_sid=${cookie}`;
  if (withCsrf && method !== "GET") h["X-Portal-CSRF"] = csrf;
  const res = await fetch(base + url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  const buf = Buffer.from(await res.arrayBuffer());
  let data = {};
  try { data = JSON.parse(buf.toString("utf8")); } catch { data = {}; }
  return { status: res.status, data, buf, headers: res.headers };
}
const upstreamCalls = () => seen.filter((s) => s.path.startsWith("/api/internal/portal/quotes"));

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
  upstream = null;
});

test("ohne Sitzung: alle Angebots-Wege 401, kein Aufruf an tickets", async () => {
  for (const [m, p] of [["GET", "/api/angebote"], ["GET", "/api/angebote/qref-123456789"], ["GET", "/api/angebote/qref-123456789/pdf"], ["POST", "/api/angebote/qref-123456789/entscheidung"]]) {
    assert.equal((await call(m, p, { withCookie: false, body: m === "POST" ? { action: "annehmen" } : undefined })).status, 401, p);
  }
  assert.deepEqual(upstreamCalls(), []);
});

test("Liste, Detail und PDF: Kontext unverändert und mit PORTAL_API_SECRET weitergereicht", async () => {
  const list = await call("GET", "/api/angebote");
  assert.equal(list.status, 200);
  assert.equal(list.data.quotes[0].number, "AN-2026-0001");
  const detail = await call("GET", "/api/angebote/qref-123456789");
  assert.equal(detail.status, 200);
  const pdf = await call("GET", "/api/angebote/qref-123456789/pdf");
  assert.equal(pdf.status, 200);
  assert.equal(pdf.buf.toString(), "%PDF-angebot");
  assert.match(pdf.headers.get("content-disposition") || "", /attachment/);
  for (const c of upstreamCalls()) {
    assert.equal(c.ctx, CONTEXT);
    assert.match(String(c.auth), /^v1\./);
  }
  assert.equal(upstreamCalls().length, 3);
  assert.ok(db.prepare("SELECT 1 FROM audit WHERE kind = 'quote_view'").get(), "Ansehen steht im Prüfprotokoll");
});

test("ungültige Kennungen und Aktionen erreichen tickets nicht", async () => {
  for (const p of ["/api/angebote/kurz", "/api/angebote/..%2F..%2Fx", "/api/angebote/a%20b%20c%20d%20e%20f%20g/pdf"]) {
    assert.equal((await call("GET", p)).status, 404, p);
  }
  assert.equal((await call("POST", "/api/angebote/kurz/entscheidung", { body: { action: "annehmen" } })).status, 404);
  assert.equal((await call("POST", "/api/angebote/qref-123456789/entscheidung", { body: { action: "loeschen" } })).status, 400);
  assert.deepEqual(upstreamCalls(), []);
});

test("Entscheidung braucht den CSRF-Kopf", async () => {
  const r = await call("POST", "/api/angebote/qref-123456789/entscheidung", { body: { action: "annehmen", name: "Petra Kunde", confirm: true }, withCsrf: false });
  assert.equal(r.status, 403);
  assert.deepEqual(upstreamCalls(), []);
});

test("Annahme: Name, Bestätigung, gewählte Positionen und IP gehen an tickets; Prüfprotokoll", async () => {
  const r = await call("POST", "/api/angebote/qref-123456789/entscheidung", {
    body: { action: "annehmen", name: "Petra Kunde", confirm: true, optional: ["opt-key-1", 5, null, "opt-key-2"], version: 2, kunde: "fremd", customerId: "c-99" },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.status, "angenommen");
  const c = upstreamCalls().pop();
  assert.equal(c.ctx, CONTEXT);
  const b = JSON.parse(c.body);
  assert.deepEqual(Object.keys(b).sort(), ["action", "confirm", "ip", "name", "optional", "reason", "version"], "keine fremden Felder, nie ein Kunde aus der Anfrage");
  assert.equal(b.action, "annehmen");
  assert.equal(b.name, "Petra Kunde");
  assert.equal(b.confirm, true);
  assert.deepEqual(b.optional, ["opt-key-1", "opt-key-2"]);
  assert.equal(b.version, 2);
  assert.match(b.ip || "", /\d|:/, "IP-Adresse des Portals wird mitgegeben");
  assert.ok(db.prepare("SELECT 1 FROM audit WHERE kind = 'quote_accepted'").get());
});

test("Ablehnung mit Grund; Fehler von tickets werden sauber abgebildet", async () => {
  const no = await call("POST", "/api/angebote/qref-123456789/entscheidung", { body: { action: "ablehnen", name: "Petra Kunde", confirm: true, reason: "Zu teuer" } });
  assert.equal(no.status, 200);
  assert.equal(JSON.parse(upstreamCalls().pop().body).reason, "Zu teuer");
  assert.ok(db.prepare("SELECT 1 FROM audit WHERE kind = 'quote_declined'").get());
  upstream = { status: 409, body: { error: "Dieses Angebot wurde bereits angenommen." } };
  const conflict = await call("POST", "/api/angebote/qref-123456789/entscheidung", { body: { action: "annehmen", name: "Petra Kunde", confirm: true } });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.error, "Dieses Angebot wurde bereits angenommen.");
  upstream = { status: 400, body: { error: "Bitte bestätigen Sie die Annahme ausdrücklich." } };
  assert.equal((await call("POST", "/api/angebote/qref-123456789/entscheidung", { body: { action: "annehmen", name: "Petra Kunde" } })).status, 400);
  upstream = { status: 404, body: {} };
  assert.equal((await call("POST", "/api/angebote/qref-123456789/entscheidung", { body: { action: "annehmen", name: "Petra Kunde", confirm: true } })).status, 404);
  upstream = { status: 500, body: {} };
  assert.equal((await call("POST", "/api/angebote/qref-123456789/entscheidung", { body: { action: "annehmen", name: "Petra Kunde", confirm: true } })).status, 503);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit WHERE kind = 'quote_accepted'").get().n, 0, "fehlgeschlagene Annahmen stehen nicht als angenommen im Protokoll");
});
