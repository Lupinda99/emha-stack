// Gemeinsame Hilfen der Tests. KEIN *.test.js.
"use strict";
if (!process.env.SERVICE_KEY_SETTINGS) require("@emha/stack-core/service-auth-testkit").install("settings"); // Dienst-Schlüssel (vf-w3b-auth); eine Testdatei darf vorher eigene Einstellungen setzen
const fs = require("fs");
const os = require("os");
const path = require("path");

const KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

// Muss VOR dem ersten getDb() laufen. Jede Testdatei bekommt ihr eigenes Verzeichnis.
function setup(prefix = "settings-test-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.env.SETTINGS_DATA_DIR = dir;
  require("@emha/stack-core/service-auth-testkit").install("settings");
  process.env.SETTINGS_PROXY_SECRET = "proxy-test";
  process.env.SETTINGS_ENCRYPTION_KEY = KEY;
  process.env.DOMAIN = "example.test";
  process.env.BRAND_NAME = "Beispiel-Stack";
  delete process.env.TICKETS_IMAP_HOST;
  process.env.SETTINGS_CHECK_TICKETS = "0";
  return dir;
}

const ADMIN = {
  "X-Internal-Auth": "proxy-test",
  "X-Authentik-Username": "a.schmidt",
  "X-Authentik-Name": "Anna Schmidt",
  "X-Authentik-Email": "a.schmidt@example.test",
  "X-Authentik-Groups": "admins|tool-tickets",
  // Browser senden das bei jeder Anfrage aus derselben Origin (CSRF-Schutz, server.js).
  "Sec-Fetch-Site": "same-origin",
};
const USER = { ...ADMIN, "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Ben Keller", "X-Authentik-Email": "b.keller@example.test", "X-Authentik-Groups": "tool-tickets" };
// Allgemeiner Dienst-Aufrufer (früher SETTINGS_INTERNAL_SECRET): call() setzt dafür je Pfad ein Token
// eines Dienstes, den lib/internal-callers.js für diesen Pfad zulässt (bevorzugt tickets).
const INTERNAL = Object.freeze({ __internal: true });

function internalHeaders(method, url) {
  const { matchInternal } = require("../lib/internal-callers");
  const p = String(url).split("?")[0].toLowerCase().replace(/^\/api\/internal/, "") || "/";
  const route = matchInternal(method, p);
  const apps = route ? route.apps : ["tickets"];
  const iss = apps.includes("tickets") ? "tickets" : apps[0];
  return require("@emha/stack-core/service-auth-testkit").headers(iss, "settings");
}

function caller(getBase) {
  return async function call(method, url, { body, headers = ADMIN } = {}) {
    if (headers === INTERNAL) headers = internalHeaders(method, url);
    const res = await fetch(getBase() + url, {
      method,
      headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = { text };
    }
    return { status: res.status, data, text };
  };
}

async function listen(app) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  return server;
}

// Attrappe des Authentik-Verzeichnisses (lib/directory.js).
function fakeDirectory({ users = {}, groups = {} } = {}) {
  return {
    available: () => true,
    async user(username) {
      return users[username] || null;
    },
    async groupMembers(name) {
      return (groups[name] || []).map((u) => users[u]).filter(Boolean);
    },
    async isSuperuser(username) {
      return !!(users[username] && users[username].isSuperuser);
    },
    clear() {},
  };
}

// Attrappe von nodemailer: merkt sich Optionen und gesendete Nachrichten.
function fakeNodemailer({ fail = null } = {}) {
  const sent = [];
  const created = [];
  return {
    sent,
    created,
    createTransport(opts) {
      created.push(opts);
      return {
        async verify() {
          if (fail) throw new Error(fail);
          return true;
        },
        async sendMail(msg) {
          if (fail) throw new Error(fail);
          sent.push(msg);
          return { messageId: `<fake-${sent.length}@test>` };
        },
      };
    },
  };
}

// Attrappe des Resolvers für die Mailserver-Prüfung (lib/smtp.js): seit dem Folgeauftrag
// 2026-09-26 ist ein nicht auflösbarer Name ein Fehler — Tests sollen nicht vom echten DNS
// abhängen. Jeder Name außer den Stack-Diensten zeigt auf eine öffentliche Doku-Adresse.
async function fakeLookup(name) {
  const { STACK_SERVICES } = require("../lib/validate");
  if (STACK_SERVICES.has(String(name))) return [{ address: "172.31.255.7", family: 4 }];
  // Basisdomain = der Server selbst (wird gesperrt), darf nicht auf die Mailserver-Adresse zeigen.
  if (process.env.DOMAIN && name === process.env.DOMAIN) return [{ address: "198.51.100.200", family: 4 }];
  return [{ address: "203.0.113.25", family: 4 }];
}

module.exports = { fakeLookup, setup, caller, listen, fakeDirectory, fakeNodemailer, ADMIN, USER, INTERNAL, KEY };
