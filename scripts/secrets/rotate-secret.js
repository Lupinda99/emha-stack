#!/usr/bin/env node
// Tauscht einfache App-Geheimnisse in der .env (Paket secret-hygiene, 2026-10-01). Aufruf über
// scripts/secrets/rotate-secret.sh (wählt node oder docker, protokolliert, erzeugt die Dienste neu).
//
//   rotate-secret.js <.env> [--dry-run] NAME…
//
// Erlaubt ist nur, was scripts/secrets/manifest.json mit dem Rotationsweg
// `scripts/secrets/rotate-secret.sh <NAME>` führt: Geheimnisse ohne Datenbezug, deren neuer Wert
// sofort gilt, sobald alle Dienste laut Manifest neu erzeugt sind. Länge: rotation.bytes (Vorgabe 32)
// Zufallsbytes als Hex. Ausgabe nur Namen; letzte Zeile „dienste: a b c" für den Neustart.
"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const MANIFEST = path.join(__dirname, "manifest.json");

function rotatable(manifest, name) {
  const e = manifest.geheimnisse && Object.prototype.hasOwnProperty.call(manifest.geheimnisse, name) ? manifest.geheimnisse[name] : null;
  if (!e) return { error: `„${name}" ist kein Geheimnis laut scripts/secrets/manifest.json.` };
  if (!e.rotation || e.rotation.befehl !== `scripts/secrets/rotate-secret.sh ${name}`) {
    const weg = e.rotation && (e.rotation.befehl || e.rotation.schritte) ? ` Rotationsweg: ${e.rotation.befehl || e.rotation.schritte}` : "";
    return { error: `${name} lässt sich nicht einfach tauschen.${weg}` };
  }
  const bytes = Number.isInteger(e.rotation.bytes) ? e.rotation.bytes : 32;
  return { entry: e, bytes };
}

// Ersetzt die Zeilen NAME=… (oder hängt sie an); Kommentare und fremde Zeilen bleiben unverändert.
function rotateEnv(text, names, { manifest, random = (n) => crypto.randomBytes(n).toString("hex") } = {}) {
  const lines = text.length ? text.replace(/\r\n/g, "\n").split("\n") : [];
  if (lines.length && lines.at(-1) === "") lines.pop();
  const services = new Set();
  const rotated = [];
  const added = [];
  for (const name of names) {
    const r = rotatable(manifest, name);
    if (r.error) throw new Error(r.error);
    const value = random(r.bytes);
    // Jede Zeile des Namens: steht er doppelt in der .env, nimmt docker compose die letzte.
    let found = false;
    lines.forEach((l, i) => {
      if (l.startsWith(`${name}=`)) {
        lines[i] = `${name}=${value}`;
        found = true;
      }
    });
    if (!found) {
      lines.push(`${name}=${value}`);
      added.push(name);
    }
    rotated.push(name);
    for (const s of r.entry.dienste) services.add(s);
  }
  return { text: `${lines.join("\n")}\n`, rotated, added, services: [...services].sort() };
}

function main(argv) {
  const args = argv.filter((a) => a !== "--dry-run");
  const dry = args.length !== argv.length;
  const [file, ...names] = args;
  if (!file || !names.length) {
    console.error("Aufruf: rotate-secret.js <.env> [--dry-run] NAME…");
    return 2;
  }
  if (!fs.existsSync(file)) {
    console.error(`Keine ${file} gefunden.`);
    return 1;
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
  let result;
  try {
    result = rotateEnv(fs.readFileSync(file, "utf8"), [...new Set(names)], { manifest });
  } catch (err) {
    console.error(err.message);
    return 2;
  }
  if (dry) {
    console.log(`würde rotieren: ${result.rotated.join(" ")}`);
    console.log(`würde neu erzeugen: ${result.services.join(" ")}`);
    return 0;
  }
  const mode = fs.statSync(file).mode & 0o777;
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.rotate.${process.pid}`);
  fs.writeFileSync(tmp, result.text, { mode: mode || 0o600 });
  fs.chmodSync(tmp, mode || 0o600);
  fs.renameSync(tmp, file);
  console.log(`rotiert: ${result.rotated.join(" ")}${result.added.length ? ` (neu angelegt: ${result.added.join(" ")})` : ""}`);
  console.log(`dienste: ${result.services.join(" ")}`);
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { rotateEnv, rotatable };
