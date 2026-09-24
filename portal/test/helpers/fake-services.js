// Test-Doubles für customers/tickets/settings: winzige echte HTTP-Server auf einem freien Port,
// steuerbar über ein gemeinsames State-Objekt. So laufen die Tests gegen denselben Client-Code
// (lib/customers-client.js, lib/tickets-client.js, lib/stack-mail.js), der auch live läuft --
// kein separater Mock-Pfad, der von der Wirklichkeit abweichen könnte.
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

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

// state.contacts: Map(contactId -> {contactId, customerId, name, emailHash, access, customer})
// state.candidatesByEmail: Map(email -> [{contactId, customerId, customerName}])
async function startCustomers(state) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    res.setHeader("Content-Type", "application/json");
    if (req.method === "POST" && url.pathname === "/api/internal/portal/login-candidates") {
      const body = await readJson(req);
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
async function startTickets(state) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const customer = req.headers["x-portal-customer"];
    const contact = req.headers["x-portal-contact"];
    const scope = req.headers["x-portal-scope"];
    res.setHeader("Content-Type", "application/json");
    if (!customer || !contact || (scope !== "own" && scope !== "all")) {
      res.statusCode = 404;
      res.end();
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/internal/portal/tickets") {
      const all = Array.from(state.tickets.values()).filter((t) => t.customerId === customer);
      const scoped = scope === "own" ? all.filter((t) => t.contactCentralId === contact) : all;
      res.end(JSON.stringify({ tickets: scoped.map((t) => t.summary) }));
      return;
    }
    const detailMatch = url.pathname.match(/^\/api\/internal\/portal\/tickets\/(.+)$/);
    if (req.method === "GET" && detailMatch) {
      const t = state.tickets.get(decodeURIComponent(detailMatch[1]));
      if (!t || t.customerId !== customer || (scope === "own" && t.contactCentralId !== contact)) {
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
      if (!a || a.customerId !== customer) {
        res.statusCode = 404;
        res.end();
        return;
      }
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Disposition", `attachment; filename="${a.filename}"`);
      res.end(a.content);
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  const port = await listen(server);
  return { server, port, close: () => new Promise((r) => server.close(r)) };
}

// state.sentMail: Array, state.notified: Array -- Tests lesen daraus.
async function startSettings(state) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    res.setHeader("Content-Type", "application/json");
    if (req.method === "POST" && url.pathname === "/api/internal/mail/send") {
      const body = await readJson(req);
      state.sentMail.push(body);
      res.end(JSON.stringify({ messageId: "test-" + state.sentMail.length }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/internal/notify") {
      const body = await readJson(req);
      state.notified.push(body);
      res.end(JSON.stringify({ sent: 1, skipped: [] }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/internal/company/logo") {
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

module.exports = { startCustomers, startTickets, startSettings };
