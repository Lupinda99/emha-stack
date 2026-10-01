#!/usr/bin/env node
// Ed25519-Schlüssel für die Dienst-zu-Dienst-Tokens (lib/service-auth.js, docs/betrieb/service-auth.md).
// Aufruf über scripts/secrets/add-service-keys.sh (wählt node oder docker); nur node:crypto + node:fs.
//
//   service-keys.js <.env>                 fehlende SERVICE_KEY_<APP> anhängen, SERVICE_PUBKEYS neu bauen
//   service-keys.js <.env> --rotate <app>  neues Paar als SERVICE_KEY_<APP>_NEXT (öffentlich schon gültig)
//   service-keys.js <.env> --promote <app> NEXT wird aktiv, das bisherige bleibt als _OLD (öffentlich gültig)
//   service-keys.js <.env> --retire <app>  _OLD entfernen (sein öffentlicher Schlüssel fällt weg)
//
// SERVICE_PUBKEYS entsteht immer aus allen privaten Schlüsseln der Datei (aktiv, _NEXT, _OLD).
// Idempotent: vorhandene Schlüssel bleiben. Gibt NIE einen Schlüssel aus, nur Namen.
// Neue und beförderte Schlüssel stehen danach im Rotationsprotokoll neben der .env
// (secrets-rotation/rotation.log, docs/betrieb/secrets.md).
"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

// Alle Apps mit Internal-Auth-Routen oder Aufrufen laut Kanten-Tabelle (Inventar 2026-10-01, Punkt 1).
// "sites" ist der Dienst sites-gateway (Verzeichnis sites/).
const APPS = ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile",
  "runbooks", "settings", "share", "sites", "speak", "status", "tickets"];
const SERVICE_OF = { sites: "sites-gateway" };

const upper = (app) => app.toUpperCase().replace(/-/g, "_");
const keyVar = (app, suffix = "") => `SERVICE_KEY_${upper(app)}${suffix}`;

function generatePair() {
  const { privateKey } = crypto.generateKeyPairSync("ed25519");
  return privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
}
function publicOf(privB64, name) {
  let key;
  try {
    key = crypto.createPrivateKey({ key: Buffer.from(privB64, "base64"), format: "der", type: "pkcs8" });
  } catch {
    throw new Error(`${name} ist kein gültiger privater Schlüssel (base64 PKCS8-DER erwartet) — von Hand prüfen.`);
  }
  if (key.asymmetricKeyType !== "ed25519") throw new Error(`${name} ist kein Ed25519-Schlüssel.`);
  return crypto.createPublicKey(key).export({ format: "der", type: "spki" }).toString("base64");
}

function unquote(raw) {
  const v = raw.trim();
  if (v.length >= 2 && ((v[0] === '"' && v.at(-1) === '"') || (v[0] === "'" && v.at(-1) === "'"))) return v.slice(1, -1);
  return v;
}

// Arbeitet auf den Zeilen der .env; Kommentare und fremde Zeilen bleiben unverändert.
function processEnv(text, { mode = "", app = "" } = {}) {
  const lines = text.length ? text.replace(/\r\n/g, "\n").split("\n") : [];
  if (lines.length && lines.at(-1) === "") lines.pop();
  const indexOf = (name) => lines.findIndex((l) => l.startsWith(`${name}=`));
  const get = (name) => {
    const i = indexOf(name);
    return i < 0 ? "" : unquote(lines[i].slice(name.length + 1));
  };
  const set = (name, value) => {
    const i = indexOf(name);
    if (i < 0) lines.push(`${name}=${value}`);
    else lines[i] = `${name}=${value}`;
  };
  const remove = (name) => {
    const i = indexOf(name);
    if (i >= 0) lines.splice(i, 1);
  };
  const changed = [];

  if (mode) {
    if (!APPS.includes(app)) throw new Error(`Unbekannte App „${app}" (bekannt: ${APPS.join(" ")}).`);
    if (!get(keyVar(app))) throw new Error(`${keyVar(app)} fehlt — erst ohne Option aufrufen.`);
    if (mode === "--rotate") {
      if (get(keyVar(app, "_NEXT"))) throw new Error(`${keyVar(app, "_NEXT")} gibt es schon — erst --promote ${app}.`);
      set(keyVar(app, "_NEXT"), generatePair());
      changed.push(keyVar(app, "_NEXT"));
    } else if (mode === "--promote") {
      const next = get(keyVar(app, "_NEXT"));
      if (!next) throw new Error(`${keyVar(app, "_NEXT")} fehlt — erst --rotate ${app}.`);
      if (get(keyVar(app, "_OLD"))) throw new Error(`${keyVar(app, "_OLD")} gibt es noch — erst --retire ${app}.`);
      set(keyVar(app, "_OLD"), get(keyVar(app)));
      set(keyVar(app), next);
      remove(keyVar(app, "_NEXT"));
      changed.push(keyVar(app), keyVar(app, "_OLD"));
    } else if (mode === "--retire") {
      if (!get(keyVar(app, "_OLD"))) throw new Error(`${keyVar(app, "_OLD")} gibt es nicht.`);
      remove(keyVar(app, "_OLD"));
      changed.push(`-${keyVar(app, "_OLD")}`);
    } else {
      throw new Error(`Unbekannte Option ${mode} (--rotate|--promote|--retire <app>).`);
    }
  } else {
    for (const a of APPS) {
      if (get(keyVar(a))) continue;
      set(keyVar(a), generatePair());
      changed.push(keyVar(a));
    }
  }

  const pubs = [];
  for (const a of APPS) {
    for (const suffix of ["", "_NEXT", "_OLD"]) {
      const priv = get(keyVar(a, suffix));
      if (priv) pubs.push(`${a}:${publicOf(priv, keyVar(a, suffix))}`);
    }
  }
  const pubLine = pubs.join(",");
  // In Anführungszeichen: so lesen docker compose UND `source .env` denselben Wert.
  if (get("SERVICE_PUBKEYS") !== pubLine) {
    set("SERVICE_PUBKEYS", `"${pubLine}"`);
    changed.push("SERVICE_PUBKEYS");
  }
  return { text: `${lines.join("\n")}\n`, changed };
}

function main(argv) {
  const [file, mode, app] = argv;
  if (!file || (mode && !app)) {
    console.error("Aufruf: service-keys.js <.env> [--rotate|--promote|--retire <app>]");
    return 2;
  }
  if (!fs.existsSync(file)) {
    console.error(`Keine ${file} gefunden.`);
    return 1;
  }
  const before = fs.readFileSync(file, "utf8");
  let result;
  try {
    result = processEnv(before, { mode, app: String(app || "").toLowerCase() });
  } catch (err) {
    console.error(err.message);
    return 1;
  }
  if (!result.changed.length) {
    console.log("nichts zu tun — alle Dienstschlüssel vorhanden, SERVICE_PUBKEYS aktuell.");
    return 0;
  }
  const mode0 = fs.statSync(file).mode & 0o777;
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.service-keys.${process.pid}`);
  fs.writeFileSync(tmp, result.text, { mode: mode0 || 0o600 });
  fs.chmodSync(tmp, mode0 || 0o600);
  fs.renameSync(tmp, file);
  console.log(`geändert: ${result.changed.join(" ")}`);
  logRotation(file, result.changed);
  return 0;
}

// Rotationsprotokoll (Paket secret-hygiene, scripts/secrets/rotation-log.sh): neu erzeugte und
// beförderte aktive Schlüssel. _NEXT/_OLD und SERVICE_PUBKEYS (öffentlich) zählen nicht.
function logRotation(file, changed) {
  const names = changed.filter((n) => /^SERVICE_KEY_[A-Z0-9]+$/.test(n));
  if (!names.length) return;
  const log = process.env.SECRETS_ROTATION_LOG || path.join(path.dirname(path.resolve(file)), "secrets-rotation", "rotation.log");
  const day = new Date().toISOString().slice(0, 10);
  try {
    fs.mkdirSync(path.dirname(log), { recursive: true, mode: 0o755 });
    fs.appendFileSync(log, names.map((n) => `${day} ${n}\n`).join(""), { mode: 0o644 });
  } catch (err) {
    console.error(`Hinweis: Rotationsprotokoll nicht geschrieben (${err.code || err.message}).`);
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { APPS, SERVICE_OF, processEnv, publicOf, keyVar };
