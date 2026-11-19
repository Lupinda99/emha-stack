// Nutzerentscheidung 2026-09-24 ("keine doppelte Mail"): schreibt ein Techniker die klassische
// „An Melder senden"-Mail (POST .../comments {sendMail:true}) und ist der Melder zugleich
// Portal-Kontakt mit Zugang, der das Ticket sehen darf (lib/portal-link.js), bekam er bisher ZWEI
// Mails -- die klassische Antwortmail (ohne Link) UND den separaten Portal-Hinweis (settings'
// reply-notify, ausgelöst über lib/portal-notify-mail.js). Künftig genau EINE: die klassische
// Antwortmail trägt selbst den Kundenportal-Link statt des öffentlichen Statuslinks (server.js
// contactLinkFor(), jetzt auch in sendCommentMail() -> lib/mail.js sendReply()), der separate
// Hinweis entfällt für genau diesen Fall. Antwortet der Techniker dagegen NUR im Portal/als
// Kommentar (kein sendMail), bleibt der Hinweis wie bisher der einzige Weg.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-reply-dedupe-"));
process.env.TICKETS_DATA_DIR = DATA_DIR;
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").install("tickets");
process.env.TICKETS_SMTP_HOST = "smtp.example";
process.env.TICKETS_SMTP_PORT = "587";
process.env.TICKETS_SMTP_FROM = "service@example";
delete process.env.TICKETS_IMAP_HOST;

const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const mail = require("../lib/mail");

const sent = [];
mail.setTransportFactory(() => ({
  sendMail: async (message) => {
    sent.push(message);
    return { messageId: `<gesendet-${sent.length}@example>` };
  },
}));

const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example", "X-Authentik-Groups": "admins|tool-tickets" };

let app, server, base;
let customersSvc, settingsSvc;
let notifyCalls = [];
const CONTACT = { id: "contact-portal-1", email: "petra@musterbau.example", name: "Petra Musterfrau" };
let customerCentralId;
let customerId;

// notifyPortalContactOfReply() (server.js) läuft bewusst im Hintergrund (fire-and-forget, ein
// langsamer Mailweg darf die Antwort des Technikers nicht verzögern) -- die Antwort des Servers
// kommt also zurück, bevor der Aufruf bei settings angekommen ist. Kurzes Polling statt eines
// festen Sleeps, damit der Test nicht auf einer bestimmten Zeitspanne beruht.
async function waitUntil(check, { tries = 40, delayMs = 25 } = {}) {
  for (let i = 0; i < tries; i += 1) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return check();
}

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

before(async () => {
  customerCentralId = "cust-central-dedupe-1";

  // Winziger Kundenstamm-Double: liefert den Kontakt (für den Pull, lib/customers-sync.js) UND
  // den Portal-Status (GET .../:id, lib/customer-portal-status.js) -- Stichtag=1 (weit in der
  // Vergangenheit), damit jedes neu angelegte Testticket ohne Zusatzschritt "im Portal sichtbar"
  // ist (lib/portal-link.js ticketVisibleInPortal()).
  customersSvc = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (!require("@emha/stack-core/service-auth").verifyServiceToken(String(req.headers["x-service-token"] || ""), { aud: "customers" }).ok) { res.statusCode = 403; res.end(); return; }
    const url = new URL(req.url, "http://x");
    if (req.method === "GET" && url.pathname === "/api/internal/customers") {
      res.end(JSON.stringify({
        version: 1,
        customers: [{ id: customerCentralId, name: "Musterbau GmbH", number: "K-1", version: 1, deletedAt: null, mergedInto: null }],
        contacts: [{ id: CONTACT.id, customerId: customerCentralId, name: CONTACT.name, email: CONTACT.email, deletedAt: null, portalAccess: "own" }],
      }));
      return;
    }
    if (req.method === "GET" && url.pathname === `/api/internal/customers/${customerCentralId}`) {
      res.end(JSON.stringify({ customer: { portalEnabled: true, portalEnabledAt: 1 } }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "unbekannt" }));
  });
  await new Promise((r) => customersSvc.listen(0, "127.0.0.1", r));
  process.env.CUSTOMERS_URL = `http://127.0.0.1:${customersSvc.address().port}`;

  // Winziges settings-Double: nur der enge Endpunkt, den lib/portal-notify-mail.js aufruft.
  settingsSvc = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/internal/portal/reply-notify" && req.method === "POST") {
      if (!require("@emha/stack-core/service-auth").verifyServiceToken(String(req.headers["x-service-token"] || ""), { aud: "settings" }).ok) { res.statusCode = 403; res.end(); return; }
      notifyCalls.push(JSON.parse(body || "{}"));
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((r) => settingsSvc.listen(0, "127.0.0.1", r));
  process.env.SETTINGS_URL = `http://127.0.0.1:${settingsSvc.address().port}`;

  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");

  // Kunde direkt in die Datenbank (wie test/mail-contact-match.test.js): mit
  // CUSTOMERS_INTERNAL_SECRET gesetzt würde POST /api/customers sonst versuchen, den Kunden aktiv
  // beim (Fake-)Kundenstamm anzulegen -- hier soll nur der PULL (Kontaktliste) geprüft werden.
  const db = getDb();
  // Seit dem Ansprechpartner-Fix wartet die erste API-Anfrage (/api/me oben) auf den ersten Abgleich;
  // der hat den Kunden dann schon uebernommen -- also nur anlegen, wenn er noch fehlt.
  const existing = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(customerCentralId);
  customerId = existing
    ? existing.id
    : db.prepare("INSERT INTO customers (name, central_id, active, created_at) VALUES (?, ?, 1, ?)").run("Musterbau GmbH", customerCentralId, Date.now()).lastInsertRowid;
  await app.customerSync.pull();
});
after(async () => {
  await new Promise((r) => server.close(r));
  await new Promise((r) => customersSvc.close(r));
  await new Promise((r) => settingsSvc.close(r));
});

let ticketId;

test("Vorbereitung: Ticket mit Portal-Kontakt als Ansprechpartner", async () => {
  const t = await call("POST", "/api/tickets", { body: { customerId, title: "Drucker streikt", reporterEmail: CONTACT.email } });
  assert.equal(t.status, 201);
  ticketId = t.data.id;
  const patched = await call("PATCH", `/api/tickets/${ticketId}`, { body: { contactCentralId: CONTACT.id } });
  assert.equal(patched.status, 200);
  // Der Ansprechpartner steht erst in der Ticketakte (GET .../:id) -- die PATCH-Antwort selbst
  // (ticketRow()) trägt ihn nicht mit.
  const detail = await call("GET", `/api/tickets/${ticketId}`);
  assert.equal(detail.data.contactCentralId, CONTACT.id);
});

test("Klassische Antwortmail an einen Portal-Kontakt: GENAU eine Mail, mit Portal-Link statt Statuslink", async () => {
  sent.length = 0;
  notifyCalls = [];
  const r = await call("POST", `/api/tickets/${ticketId}/comments`, { body: { body: "Wir kommen morgen vorbei.", sendMail: true } });
  assert.equal(r.status, 201);
  assert.equal(r.data.mail.sent, true);
  // Genau eine Mail insgesamt -- kein zusätzlicher Portal-Hinweis über settings.
  assert.equal(sent.length, 1, "nur die klassische Antwortmail geht raus");
  assert.equal(notifyCalls.length, 0, "kein separater Portal-Hinweis für denselben Kontakt");
  assert.match(sent[0].text, /^Wir kommen morgen vorbei\./);
  assert.match(sent[0].text, /Stand jederzeit nachsehen und antworten:/);
  assert.match(sent[0].text, /\/ticket\.html\?ref=/, "Antwortmail trägt den Kundenportal-Link");
  assert.doesNotMatch(sent[0].text, /\/t\//, "kein öffentlicher Statuslink, wenn der Melder Portalzugang hat");
});

test("Antwort NUR im Portal/als Kommentar (kein sendMail): der Portal-Hinweis bleibt der einzige Weg", async () => {
  sent.length = 0;
  notifyCalls = [];
  const r = await call("POST", `/api/tickets/${ticketId}/comments`, { body: { body: "Nur im Service Desk sichtbar." } });
  assert.equal(r.status, 201);
  assert.equal(r.data.mail, null);
  assert.equal(sent.length, 0, "keine klassische Mail ohne sendMail");
  await waitUntil(() => notifyCalls.length > 0);
  assert.equal(notifyCalls.length, 1, "der Portal-Hinweis bleibt der einzige Weg");
  assert.equal(notifyCalls[0].to, CONTACT.email);
  assert.match(notifyCalls[0].link, /\/ticket\.html\?ref=/);
});

test("Interne Notiz: weder Antwortmail noch Portal-Hinweis", async () => {
  sent.length = 0;
  notifyCalls = [];
  const r = await call("POST", `/api/tickets/${ticketId}/comments`, { body: { body: "Nur intern.", internal: true } });
  assert.equal(r.status, 201);
  assert.equal(sent.length, 0);
  // Nichts läuft im Hintergrund an -- kurz warten, damit ein evtl. doch ausgelöster Hintergrund-
  // Aufruf nicht erst NACH dieser Prüfung ankäme.
  await new Promise((r2) => setTimeout(r2, 60));
  assert.equal(notifyCalls.length, 0);
});

test("Klassische Antwortmail OHNE Portal-Kontakt: Link bleibt der öffentliche Statuslink, kein Portal-Hinweis fällig", async () => {
  sent.length = 0;
  notifyCalls = [];
  const ohneKontakt = await call("POST", "/api/tickets", { body: { customerId, title: "Ohne Ansprechpartner", reporterEmail: "andere-person@musterbau.example" } });
  const r = await call("POST", `/api/tickets/${ohneKontakt.data.id}/comments`, { body: { body: "Antwort ohne Kontakt.", sendMail: true } });
  assert.equal(r.status, 201);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Stand jederzeit nachsehen und antworten:/);
  assert.match(sent[0].text, /\/t\//, "ohne passenden Portal-Kontakt bleibt der öffentliche Statuslink (contactLinkFor-Fallback)");
  await new Promise((r2) => setTimeout(r2, 60));
  assert.equal(notifyCalls.length, 0);
});
