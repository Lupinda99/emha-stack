// Nachgebildetes settings für Rechte-Tests (Rechte-Katalog 2026-09-26). Gleiche Datei in jeder App
// mit lib/permissions.js (know, runbooks, emergency, status, lookup, go, share, pass).
//
// Beantwortet GET /api/internal/permissions?user=… aus einer Tabelle (ohne Eintrag: Standardrechte);
// down() bricht jede Verbindung ab — Ausfall ohne bekannte Antwort ist nach lib/stack-perms.js der
// gesperrte Zustand. Setzt SETTINGS_URL für diesen Testprozess (Dienst-Schlüssel kommt aus dem Testkit).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("emergency", { off: ["customers", "doku", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status", "tickets"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const fs = require("fs");
const http = require("http");

async function startFakeSettings(PERMS) {
  const state = { up: true, answers: {} };
  const server = http.createServer((req, res) => {
    if (!state.up) {
      req.socket.destroy();
      return;
    }
    const user = new URL(req.url, "http://x").searchParams.get("user");
    const perms = state.answers[user];
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(perms ? { source: "rollen", roles: ["Test"], permissions: perms } : { source: "standard", roles: [], permissions: PERMS.STANDARD_KEYS }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.SETTINGS_URL = `http://127.0.0.1:${server.address().port}`;
  require("@emha/stack-core/service-auth-testkit").off("emergency", "settings");
  require("@emha/stack-core/service-auth-testkit").on("emergency", "settings");
  return {
    set(user, perms) {
      state.answers[user] = perms;
    },
    down() {
      state.up = false;
    },
    reset() {
      state.up = true;
      state.answers = {};
      PERMS.clearCache();
    },
    close() {
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

// Führt eine Express-Middleware mit einer nachgebauten Anfrage aus: { passed, status, body, req }.
function callMiddleware(mw, { method = "GET", path, user = "t.user", groups = "" }) {
  return new Promise((resolve, reject) => {
    const headers = { "x-authentik-username": user, "x-authentik-groups": groups };
    const req = { method, path, baseUrl: "", header: (name) => headers[String(name).toLowerCase()] };
    const res = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        resolve({ passed: false, status: this.statusCode, body, req });
        return this;
      },
    };
    mw(req, res, (err) => (err ? reject(err) : resolve({ passed: true, status: 200, req })));
  });
}

// Ändernde /api-Routen (ohne /api/internal) aus den Quelldateien, Platzhalter wie :id → x1 — für
// die Prüfung „jede schreibende Route hat eine Regel“.
function writeRoutes(files) {
  const out = [];
  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    for (const m of src.matchAll(/\b(?:app|router)\.(post|put|patch|delete)\(\s*"(\/api\/[^"]+)"/g)) {
      if (m[2].startsWith("/api/internal")) continue;
      out.push({ method: m[1].toUpperCase(), path: m[2].replace(/:[A-Za-z]+/g, "x1") });
    }
  }
  return out;
}

module.exports = { startFakeSettings, callMiddleware, writeRoutes };
