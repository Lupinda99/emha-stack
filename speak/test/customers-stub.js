// Kleiner In-Prozess-HTTP-Stub für die interne API des zentralen Kundenstamms (customers).
// customers/server.js ist im speak-Image nicht verfügbar (nur customers/client/ wird kopiert),
// darum bildet dieser Stub genau die Ausschnitte nach, die customers-sync.js aufruft: den Pull
// (GET /api/internal/customers?since=), die Übernahme (POST .../match) und das Anlegen
// (POST /api/internal/customers, inklusive 409 bei Namensdublette).
//
// KEIN *.test.js — wird vom Testlauf (`--test "test/*.test.js"`) nicht als eigene Testdatei
// geladen.
"use strict";
const http = require("http");

function normalizeName(name) {
  return String(name || "").trim().toLowerCase().replace(/\s+/g, " ");
}

function makeCustomersStub() {
  const store = new Map(); // normalisierter Name -> Kunde (Wire-Format wie customers/server.js)
  let version = 0;
  let counter = 0;

  function makeCustomer(name) {
    counter += 1;
    version += 1;
    return { id: `central-${counter}`, number: `K-${1000 + counter}`, name, version, deletedAt: null, mergedInto: null };
  }

  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      let json = {};
      try {
        json = body ? JSON.parse(body) : {};
      } catch {
        json = {};
      }
      const send = (status, payload) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      const url = new URL(req.url, "http://stub.local");

      if (req.method === "GET" && url.pathname === "/api/internal/customers") {
        const since = Math.max(0, Number(url.searchParams.get("since")) || 0);
        const customers = Array.from(store.values()).filter((c) => c.version > since);
        return send(200, { version, customers, contacts: [] });
      }
      if (req.method === "POST" && url.pathname === "/api/internal/customers/match") {
        const key = normalizeName(json.name);
        const existing = store.get(key);
        if (existing) return send(200, { customer: existing, created: false });
        const c = makeCustomer(json.name);
        store.set(key, c);
        return send(200, { customer: c, created: true });
      }
      if (req.method === "POST" && url.pathname === "/api/internal/customers") {
        const key = normalizeName(json.name);
        const existing = store.get(key);
        if (existing) return send(409, { error: "Kunde existiert bereits", existing: { id: existing.id, name: existing.name } });
        const c = makeCustomer(json.name);
        store.set(key, c);
        return send(201, { customer: c });
      }
      send(404, { error: "im Stub nicht implementiert: " + req.method + " " + url.pathname });
    });
  });

  return {
    server,
    store,
    // Legt einen Kunden direkt im Stub an, ohne HTTP-Roundtrip — für Adoptions-Tests, die einen
    // schon vorhandenen zentralen Kunden voraussetzen.
    seed(name) {
      const c = makeCustomer(name);
      store.set(normalizeName(name), c);
      return c;
    },
  };
}

module.exports = { makeCustomersStub, normalizeName };
