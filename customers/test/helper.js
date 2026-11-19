// Gemeinsame Hilfen der Tests. KEIN *.test.js — wird vom Testlauf nicht als Testdatei geladen.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

// Muss VOR dem require("../server") laufen: lib/db liest CUSTOMERS_DATA_DIR beim ersten getDb().
function setup(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.env.CUSTOMERS_DATA_DIR = dir;
  process.env.INTERNAL_SECRET = "test";
  process.env.UI_SECRET = "test"; // App-Sperre der Oberfläche (CUSTOMERS_UI_SECRET), kein Rückfall mehr
  return dir;
}

const AUTH = {
  "X-Internal-Auth": "test",
  "X-Authentik-Username": "a.schmidt",
  "X-Authentik-Name": "Anna Schmidt",
  "X-Authentik-Email": "a.schmidt@example",
  "X-Authentik-Groups": "admins|tool-customers",
};
const USER = { ...AUTH, "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Ben Keller", "X-Authentik-Groups": "tool-customers" };

// Liefert eine call()-Funktion, die gegen den aktuellen Server spricht. `getBase` ist eine
// Funktion, weil die Basis-URL erst im before()-Hook feststeht.
function caller(getBase) {
  return async function call(method, url, { body, headers = AUTH, raw = false, contentType } = {}) {
    const isText = typeof body === "string";
    const res = await fetch(getBase() + url, {
      method,
      headers: { ...headers, ...(body ? { "content-type": contentType || (isText ? "text/csv" : "application/json") } : {}) },
      body: body ? (isText ? body : JSON.stringify(body)) : undefined,
    });
    if (raw) return res;
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch { data = { text }; }
    return { status: res.status, data, headers: res.headers, text };
  };
}

async function listen(app) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  return server;
}

module.exports = { setup, caller, listen, AUTH, USER };
