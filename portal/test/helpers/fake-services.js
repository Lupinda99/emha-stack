// Test-Doubles für customers/tickets/settings: winzige echte HTTP-Server auf einem freien Port,
// steuerbar über ein gemeinsames State-Objekt. So laufen die Tests gegen denselben Client-Code
// (lib/customers-client.js, lib/tickets-client.js, lib/login-mail-client.js), der auch live läuft
// -- kein separater Mock-Pfad, der von der Wirklichkeit abweichen könnte.
//
// Review 2026-09-24, Befund 2: der signierte X-Portal-Context-Header wird hier NICHT mit der
// echten HMAC aus customers/lib/portal-context.js nachgebildet (das würde einen Querverweis auf
// eine andere App brauchen, den es im Docker-Image von portal nicht gibt) -- die Fake-Dienste
// benutzen stattdessen eine einfache, in sich geschlossene Kodierung (JSON, base64url). Getestet
// wird hier NUR, dass das Portal den Kontext, den "customers" ausstellt, unverändert an "tickets"
// weiterreicht und bei fehlendem/ungültigem Kontext (wie ein echtes tickets) 404 liefert. Die
// eigentliche kryptographische Prüfung (Fälschung, Ablauf, Manipulation) testet
// tickets/test/portal-internal.test.js mit dem echten lib/portal-context.js.
"use strict";
const http = require("http");

function readJson(req) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      try {
        resolve(JSON.parse(body || "{}"));
      } catch {
        resolve({});
      }
    });
  });
}

// Wie readJson(), aber ohne JSON-Erwartung -- für multipart/form-data-Anfragen (Schritt 3), deren
// Inhalt diese Fake-Dienste nicht wirklich parsen müssen (das prüft tickets' eigene Testreihe).
function readRaw(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function encodeContext({ customerId, contactId, scope, portalEnabledAt = 0 }) {
  return Buffer.from(JSON.stringify({ customerId, contactId, scope, portalEnabledAt }), "utf8").toString("base64url");
}
function decodeContext(header) {
  try {
    const obj = JSON.parse(Buffer.from(String(header || ""), "base64url").toString("utf8"));
    if (!obj || !obj.customerId || !obj.contactId || (obj.scope !== "own" && obj.scope !== "all")) return null;
    return obj;
  } catch {
    return null;
  }
}

// state.contacts: Map(contactId -> {contactId, customerId, name, emailHash, access, context, customer})
// state.candidatesByEmail: Map(email -> [{contactId, customerId, customerName}])
async function startCustomers(state) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    res.setHeader("Content-Type", "application/json");
    if (req.method === "POST" && url.pathname === "/api/internal/portal/login-candidates") {
      const body = await readJson(req);
      // state.holdCandidates (Härtung 2026-09-26): hält die Kandidatensuche an, bis der Test sie
      // freigibt (state.releaseCandidates()) -- belegt deterministisch, dass POST /api/login
      // antwortet, BEVOR die Suche fertig ist, statt das über eine Stoppuhr zu erraten.
      if (state.holdCandidates) {
        await new Promise((resolve) => (state.heldCandidates || (state.heldCandidates = [])).push(resolve));
      }
      state.candidateAnswers = (state.candidateAnswers || 0) + 1;
      const candidates = state.candidatesByEmail.get(String(body.email || "").toLowerCase()) || [];
      res.end(JSON.stringify({ candidates }));
      return;
    }
    const contactMatch = url.pathname.match(/^\/api\/internal\/portal\/contacts\/(.+)$/);
    if (req.method === "GET" && contactMatch) {
      const contact = state.contacts.get(decodeURIComponent(contactMatch[1]));
      if (!contact) {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "Nicht gefunden" }));
        return;
      }
      res.end(JSON.stringify(contact));
      return;
    }
    const logoMatch = url.pathname.match(/^\/api\/internal\/portal\/customers\/(.+)\/logo$/);
    if (req.method === "GET" && logoMatch) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "unbekannt" }));
  });
  const port = await listen(server);
  return { server, port, close: () => new Promise((r) => server.close(r)) };
}

// state.tickets: Map(portalRef -> {ticketOut..., customerId, contactCentralId, comments:[...]})
// state.lastTicketsHeaders: vom letzten Aufruf, für Tests, die die Weiterreichung des Kontexts
// selbst prüfen wollen.
async function startTickets(state) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    state.lastTicketsHeaders = req.headers;
    const ctx = decodeContext(req.headers["x-portal-context"]);
    res.setHeader("Content-Type", "application/json");
    if (!ctx) {
      res.statusCode = 404;
      res.end();
      return;
    }
    const { customerId, contactId, scope } = ctx;
    if (req.method === "GET" && url.pathname === "/api/internal/portal/tickets") {
      const all = Array.from(state.tickets.values()).filter((t) => t.customerId === customerId);
      const scoped = scope === "own" ? all.filter((t) => t.contactCentralId === contactId) : all;
      res.end(JSON.stringify({ tickets: scoped.map((t) => t.summary) }));
      return;
    }
    const detailMatch = url.pathname.match(/^\/api\/internal\/portal\/tickets\/(.+)$/);
    if (req.method === "GET" && detailMatch) {
      const t = state.tickets.get(decodeURIComponent(detailMatch[1]));
      if (!t || t.customerId !== customerId || (scope === "own" && t.contactCentralId !== contactId)) {
        res.statusCode = 404;
        res.end();
        return;
      }
      res.end(JSON.stringify({ ...t.summary, description: t.description, messages: t.messages }));
      return;
    }
    const attMatch = url.pathname.match(/^\/api\/internal\/portal\/attachments\/(.+)$/);
    if (req.method === "GET" && attMatch) {
      const a = state.attachments && state.attachments.get(decodeURIComponent(attMatch[1]));
      if (!a || a.customerId !== customerId) {
        res.statusCode = 404;
        res.end();
        return;
      }
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Disposition", `attachment; filename="${a.filename}"`);
      res.end(a.content);
      return;
    }
    // Kundenportal Schritt 3: /meta (Kategorien/Grenzen fürs Formular) -- feste Testliste, die
    // eigentliche Freigabe-Logik (categories.portal_visible) testet tickets/test/settings.test.js.
    if (req.method === "GET" && url.pathname === "/api/internal/portal/meta") {
      res.end(JSON.stringify({ categories: ["Störung"], priorities: ["normal", "hoch"], maxFiles: 5, maxBytes: 10 * 1024 * 1024, types: ["png", "pdf"] }));
      return;
    }
    // Neues Ticket / Antwort: die eigentliche Validierung/Speicherung testet
    // tickets/test/portal-internal.test.js ausführlich gegen den echten Server -- hier zählt nur,
    // dass das Portal überhaupt bis hierher durchreicht (CSRF/Mengenbremsen werden VORHER im
    // Portal selbst geprüft, siehe portal.test.js) und multipart wirklich ankommt.
    if (req.method === "POST" && url.pathname === "/api/internal/portal/tickets") {
      state.lastTicketBody = await readRaw(req);
      // Test "höchstens 2 gleichzeitige Uploads": eine künstliche Verzögerung hält den Portal-
      // Semaphor deterministisch offen, statt sich auf zufällige Event-Loop-Verschachtelung
      // mehrerer paralleler fetch()-Aufrufe zu verlassen (sonst ein flakiger Test).
      if (state.ticketCreateDelayMs) await new Promise((r) => setTimeout(r, state.ticketCreateDelayMs));
      // Review 2026-09-24, Befund 11: state.ticketCreateShouldFail lässt Tests eine von tickets
      // abgelehnte Eingabe (400) nachbilden, ohne die eigentliche Validierung hier nachzubauen --
      // geprüft wird nur, dass das Portal dafür KEIN Kontingent bucht.
      if (state.ticketCreateShouldFail) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "Bitte die Angaben prüfen." }));
        return;
      }
      (state.createdTickets || (state.createdTickets = [])).push({ customerId, contactId });
      res.statusCode = 201;
      res.end(JSON.stringify({ ref: "fake-new-ticket-ref", label: "T-9001" }));
      return;
    }
    const replyMatch = url.pathname.match(/^\/api\/internal\/portal\/tickets\/(.+)\/replies$/);
    if (req.method === "POST" && replyMatch) {
      state.lastReplyBody = await readRaw(req);
      const t = state.tickets.get(decodeURIComponent(replyMatch[1]));
      if (!t || t.customerId !== customerId || (scope === "own" && t.contactCentralId !== contactId)) {
        res.statusCode = 404;
        res.end();
        return;
      }
      // Review 2026-09-24, Befund 11: wie bei der Ticket-Anlage -- lässt Tests eine von tickets
      // abgelehnte Antwort (400) nachbilden.
      if (state.replyCreateShouldFail) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "Bitte die Angaben prüfen." }));
        return;
      }
      res.statusCode = 201;
      res.end(JSON.stringify(state.replyFollowUp ? { ok: true, followUp: true, ref: "fake-follow-up-ref", label: "T-9002" } : { ok: true }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  const port = await listen(server);
  return { server, port, close: () => new Promise((r) => server.close(r)) };
}

// state.sentMail: Array von {to, link, text} -- `text` ist hier nur eine für Tests praktische
// Nachbildung dessen, was die echte settings/lib/portal-login-mail.js baut (die läuft im Image von
// portal nicht mit). state.mailShouldFail: wenn gesetzt, antwortet die Route mit 500 (für den Test
// "die globale Mengenbremse zählt nur tatsächlich versendete Mails").
async function startSettings(state) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    res.setHeader("Content-Type", "application/json");
    if (req.method === "POST" && url.pathname === "/api/internal/portal/login-mail") {
      const body = await readJson(req);
      if (state.mailShouldFail) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: "Versand fehlgeschlagen." }));
        return;
      }
      state.sentMail.push({ to: [body.to], link: body.link, code: body.code || null, text: `Anmeldelink:\n\n${body.link}\n` });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/internal/company/logo") {
      res.statusCode = 404;
      res.end();
      return;
    }
    // Bugfix 2026-09-24: Datenschutz-Link im Fuss (/api/public-config im Portal fragt das hier
    // ab). state.privacyUrl steuert je Test, was "settings" gerade hinterlegt hat.
    // Review-Befund R1: Firmenname, Telefon, Impressum, Datenschutz fuer den Fuss. Ohne
    // state.portalPublic verhaelt sich der Fake wie ein aelterer settings-Stand: dessen Gate kennt
    // den Pfad nicht (kein Eintrag in lib/internal-callers.js) und antwortet 403 "Forbidden", bevor
    // das Routing laeuft (Review S1) -> Rueckfall auf privacy-url.
    if (req.method === "GET" && url.pathname === "/api/internal/company/portal-public") {
      if (!state.portalPublic) {
        res.statusCode = 403;
        res.setHeader("Content-Type", "text/plain");
        res.end("Forbidden");
        return;
      }
      res.end(JSON.stringify(state.portalPublic));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/internal/company/privacy-url") {
      res.end(JSON.stringify({ url: state.privacyUrl || null }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "unbekannt" }));
  });
  const port = await listen(server);
  return { server, port, close: () => new Promise((r) => server.close(r)) };
}

function releaseCandidates(state) {
  state.holdCandidates = false;
  for (const resolve of (state.heldCandidates || []).splice(0)) resolve();
}

module.exports = { releaseCandidates, startCustomers, startTickets, startSettings, encodeContext, decodeContext };
