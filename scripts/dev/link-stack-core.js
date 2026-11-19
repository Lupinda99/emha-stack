#!/usr/bin/env node
// Lokale Entwicklung: macht @emha/stack-core (packages/stack-core) für alle Apps im Klon auffindbar,
// ohne Docker. Legt node_modules/@emha/stack-core im Repo-Wurzelverzeichnis als Verweis an
// (Windows: Junction, sonst Symlink; node_modules/ ist in .gitignore). Node sucht ein Paket von der
// Datei aus aufwärts — <app>/lib/x.js findet es so über <repo>/node_modules, und `npm ci` in einer
// App räumt den Verweis nicht weg (er liegt nicht in <app>/node_modules).
//
// Im Image kopiert das Dockerfile das Paket nach /app/node_modules/@emha/stack-core (Compose-Kontext
// „core"); scripts/ci.sh hängt es für Tests mit Repo-Mount unter NODE_PATH ein.
// Aufruf: node scripts/dev/link-stack-core.js   (idempotent)
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const target = path.join(root, "packages", "stack-core");
const link = path.join(root, "node_modules", "@emha", "stack-core");

fs.mkdirSync(path.dirname(link), { recursive: true });
let current = null;
try { current = fs.realpathSync(link); } catch { /* fehlt noch */ }
if (current === fs.realpathSync(target)) {
  console.log(`vorhanden: ${path.relative(root, link)} -> packages/stack-core`);
} else {
  let st = null;
  try { st = fs.lstatSync(link); } catch { /* nichts da */ }
  if (st && !st.isSymbolicLink()) {
    console.error(`${path.relative(root, link)} ist ein echtes Verzeichnis — bitte von Hand entfernen.`);
    process.exit(1);
  }
  if (st) fs.unlinkSync(link);
  fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
  console.log(`angelegt: ${path.relative(root, link)} -> packages/stack-core`);
}
