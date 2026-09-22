// Gemeinsame Hilfen der Tests. KEIN *.test.js.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

// Muss VOR dem ersten getDb() laufen. Jede Testdatei bekommt ihr eigenes Verzeichnis.
function setup(prefix = "settings-test-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.env.SETTINGS_DATA_DIR = dir;
  process.env.SETTINGS_INTERNAL_SECRET = "internal-test";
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
const INTERNAL = { "X-Internal-Auth": "internal-test" };

function caller(getBase) {
  return async function call(method, url, { body, headers = ADMIN } = {}) {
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

module.exports = { setup, caller, listen, fakeDirectory, fakeNodemailer, ADMIN, USER, INTERNAL, KEY };
