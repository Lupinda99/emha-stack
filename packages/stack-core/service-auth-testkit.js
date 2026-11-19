// Nur für Tests: Dienst-Schlüssel erzeugen und Dienst-Tokens ausstellen (service-auth.js).
// Seit dem Rückbau der alten Dienst-Geheimnisse (Paket vf-w3b-auth, 2026-11-19) gibt es zwischen
// den Apps nur noch Tokens — auch in Tests. Typischer Einsatz VOR dem require("../server"):
//
//   const kit = require("@emha/stack-core/service-auth-testkit");
//   kit.install("tickets");                       // eigener Schlüssel + SERVICE_PUBKEYS aller Apps
//   fetch(url, { headers: kit.headers("doku", "tickets") });   // Aufruf „von doku an tickets"
//
// Die Paare entstehen einmal je Prozess (Ed25519, node:crypto); die privaten Schlüssel der übrigen
// Apps bleiben im Speicher und landen nicht in process.env, damit currentApp() eindeutig bleibt.
"use strict";
const crypto = require("node:crypto");
const serviceAuth = require("./service-auth");

const APPS = ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile",
  "runbooks", "settings", "share", "sites", "speak", "status", "tickets"];
const keys = new Map();
const envName = (app) => app.toUpperCase().replace(/-/g, "_");

function pair(app) {
  if (!keys.has(app)) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
    keys.set(app, {
      priv: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
      pub: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
    });
  }
  return keys.get(app);
}

// Richtet `self` als eingerichtete App ein: SERVICE_KEY_<SELF>, SERVICE_APP und SERVICE_PUBKEYS
// mit allen Apps (plus `extra`). Liefert env zurück.
function install(self, { env = process.env, extra = [], off } = {}) {
  const apps = [...new Set([...APPS, ...extra, self].filter(Boolean))];
  env.SERVICE_PUBKEYS = apps.map((a) => `${a}:${pair(a).pub}`).join(",");
  if (self) {
    env[`SERVICE_KEY_${envName(self)}`] = pair(self).priv;
    env.SERVICE_APP = self;
  }
  if (off !== undefined) setOff(env, off);
  return env;
}

// Einzelne Anbindungen gezielt aus- bzw. wieder einschalten (SERVICE_OFF, serviceAuth.canCall) —
// so bilden Tests ab, dass früher nur ein Teil der Dienst-Geheimnisse gesetzt war.
function setOff(env, list) {
  const v = [...new Set([].concat(list).filter(Boolean))].sort().join(",");
  if (v) env.SERVICE_OFF = v; else delete env.SERVICE_OFF;
}
const offList = (env) => String(env.SERVICE_OFF || "").split(",").filter(Boolean);
function on(self, ...peers) {
  const env = process.env;
  // Noch nicht eingerichtet: nur die genannten Anbindungen an, alle übrigen aus.
  if (!serviceAuth.hasOwnKey(self, env)) install(self, { env, off: APPS.filter((a) => a !== self && !peers.includes(a)) });
  setOff(env, offList(env).filter((p) => !peers.includes(p)));
}
function off(self, ...peers) {
  const env = process.env;
  setOff(env, [...offList(env), ...peers]);
}

// Entfernt, was install() gesetzt hat (für Tests, die den Zustand „nicht eingerichtet" prüfen).
function uninstall(self, { env = process.env } = {}) {
  delete env.SERVICE_PUBKEYS;
  delete env.SERVICE_APP;
  delete env.SERVICE_OFF;
  if (self) delete env[`SERVICE_KEY_${envName(self)}`];
  serviceAuth._reset();
}

// Führt fn im Zustand „nicht eingerichtet" aus (ohne SERVICE_KEY_<SELF>) und richtet danach wieder
// ein — für Tests des Rückfalls „Anbindung aus". fn darf async sein.
async function without(self, fn, { env = process.env } = {}) {
  const saved = { key: env[`SERVICE_KEY_${envName(self)}`], app: env.SERVICE_APP, pub: env.SERVICE_PUBKEYS, off: env.SERVICE_OFF };
  uninstall(self, { env });
  try {
    return await fn();
  } finally {
    if (saved.key !== undefined) env[`SERVICE_KEY_${envName(self)}`] = saved.key;
    if (saved.app !== undefined) env.SERVICE_APP = saved.app;
    if (saved.pub !== undefined) env.SERVICE_PUBKEYS = saved.pub;
    if (saved.off !== undefined) env.SERVICE_OFF = saved.off;
  }
}

// Ein frisches Token von iss an aud (jedes nur einmal gültig, Wiederholsperre).
function token(iss, aud, opts = {}) {
  return serviceAuth.signServiceToken({ iss, aud, ...opts, env: { [`SERVICE_KEY_${envName(iss)}`]: pair(iss).priv } });
}

// Header-Objekt { "X-Service-Token": … } für einen Aufruf von iss an aud, optional mit weiteren Headern.
// Das Token ist ein Getter: jedes Lesen liefert ein frisches (Wiederholsperre), damit Tests ein
// Header-Objekt für mehrere Anfragen benutzen können. Ein Spread ({ ...headers() }) friert es ein.
function headers(iss, aud, more = {}) {
  const out = { ...more };
  Object.defineProperty(out, serviceAuth.TOKEN_HEADER, { enumerable: true, configurable: true, get: () => token(iss, aud) });
  return out;
}

// Für Attrappen anderer Dienste in Tests: trägt die Anfrage ein gültiges Dienst-Token (an aud, sonst an
// den im Token genannten Empfänger)? Liefert den Absender (iss) oder "". Ersetzt den früheren
// Vergleich req.headers["x-internal-auth"] === "<geheimnis>".
function accepts(req, aud) {
  const h = (req && req.headers) || {};
  const t = String(h["x-service-token"] || h["X-Service-Token"] || "");
  if (!t) return "";
  let to = aud;
  if (!to) {
    try { to = JSON.parse(Buffer.from(t.split(".")[1] || "", "base64url").toString("utf8")).aud; } catch { return ""; }
  }
  const v = serviceAuth.verifyServiceToken(t, { aud: to });
  return v.ok ? v.iss : "";
}

// Private Schlüssel weiterer Apps in die Umgebung legen — für Tests, in denen eine Bibliothek im
// selben Prozess als andere App spricht (z. B. customers-sync als tickets gegen den echten Kundenstamm).
function addKeys(...apps) {
  for (const a of apps) process.env[`SERVICE_KEY_${envName(a)}`] = pair(a).priv;
}

// Kopie eines Header-Objekts ohne Dienst-Token (für Negativtests: „nur das alte Geheimnis").
function strip(h) {
  const out = {};
  for (const [k, v] of Object.entries(h || {})) if (k.toLowerCase() !== serviceAuth.TOKEN_HEADER.toLowerCase()) out[k] = v;
  return out;
}

// Umgebung, in der `iss` selbst signieren kann (für Absender-Tests mit eigenem env-Objekt).
function envFor(iss, base = {}) {
  return { ...base, [`SERVICE_KEY_${envName(iss)}`]: pair(iss).priv, SERVICE_PUBKEYS: install(null, { env: {} }).SERVICE_PUBKEYS };
}

module.exports = { APPS, install, uninstall, on, off, without, accepts, strip, keys: addKeys, token, headers, envFor, pair };
