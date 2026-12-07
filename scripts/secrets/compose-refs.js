#!/usr/bin/env node
// Welche .env-Schlüssel referenziert docker-compose.yml, und welche Dienste sehen sie?
// Nur node:fs, kein YAML-Parser: liest die Zeilen, ordnet ${NAME} dem Dienst zu, in dessen Block es
// steht, und löst YAML-Anker auf (`x-branding-env: &branding-env` + `<<: *branding-env`,
// `environment: &authentik-env` + `environment: *authentik-env`). `$${NAME}` ist in compose ein
// maskiertes Dollarzeichen (Variable im Container, nicht aus .env) und zählt nicht. Kommentare zählen
// nicht. Genutzt von scripts/test/secrets-manifest.test.js und scripts/secrets/rotate-secret.js.
//
//   node scripts/secrets/compose-refs.js [docker-compose.yml]   → NAME dienst,dienst … (eine Zeile je Schlüssel)
"use strict";
const fs = require("node:fs");
const path = require("node:path");

// Nur der Anfang „${NAME" zählt: so wird auch eine verschachtelte Vorgabe gefunden
// (`${SCOPE_ENFORCE_DOKU:-${SCOPE_ENFORCE:-off}}` nennt zwei Schlüssel).
const REF_RE = /(?<!\$)\$\{([A-Z_][A-Z0-9_]*)(?=[:?+\-}])/g;

const indentOf = (line) => line.length - line.trimStart().length;
// Kommentar ab „#" am Zeilenanfang oder nach Leerraum (in compose-Werten kommt „ #" nicht vor).
const stripComment = (line) => line.replace(/(^|\s)#.*$/, "");
const refsIn = (line) => [...stripComment(line).matchAll(REF_RE)].map((m) => m[1]);
const aliasesIn = (line) => [...stripComment(line).matchAll(/\*([A-Za-z0-9_-]+)/g)].map((m) => m[1]);

function parse(text) {
  const lines = String(text).replace(/\r\n/g, "\n").split("\n");
  // Anker: Name → { refs, aliases } aus dem Block unter der Zeile mit „&name".
  const anchors = new Map();
  lines.forEach((line, i) => {
    const m = /:\s*&([A-Za-z0-9_-]+)\s*$/.exec(stripComment(line));
    if (!m) return;
    const base = indentOf(line);
    const refs = [];
    const aliases = [];
    for (let k = i + 1; k < lines.length; k++) {
      const l = lines[k];
      if (l.trim() && !l.trim().startsWith("#") && indentOf(l) <= base) break;
      refs.push(...refsIn(l));
      aliases.push(...aliasesIn(l));
    }
    anchors.set(m[1], { refs, aliases });
  });
  const expand = (name, seen = new Set()) => {
    if (seen.has(name) || !anchors.has(name)) return [];
    seen.add(name);
    const a = anchors.get(name);
    return [...a.refs, ...a.aliases.flatMap((x) => expand(x, seen))];
  };

  const refs = new Map(); // NAME → Set(dienst)
  const add = (name, svc) => {
    if (!refs.has(name)) refs.set(name, new Set());
    refs.get(name).add(svc);
  };
  const services = [];
  let top = "";
  let svc = null;
  for (const line of lines) {
    const t = /^([A-Za-z0-9_.-]+):/.exec(line);
    if (t) {
      top = t[1];
      svc = null;
      continue;
    }
    if (top === "services") {
      const s = /^ {2}([a-z0-9][a-z0-9_-]*):\s*$/.exec(line);
      if (s) {
        svc = s[1];
        services.push(svc);
        continue;
      }
    }
    if (top !== "services" || !svc) {
      // Außerhalb eines Dienstes nur Anker-Blöcke (x-…) — die zählen beim Dienst, der sie nutzt.
      // Ein ${} außerhalb von Ankern und Diensten (etwa unter volumes:) gehört allen „(compose)".
      if (!/^x-/.test(top)) for (const name of refsIn(line)) add(name, "(compose)");
      continue;
    }
    for (const name of refsIn(line)) add(name, svc);
    for (const alias of aliasesIn(line)) for (const name of expand(alias)) add(name, svc);
  }
  return { refs, services };
}

// Container-Variablen je Dienst: [{ service, name, value }] für Zeilen `NAME: wert` mit ${…}.
function containerEnv(text) {
  const out = [];
  let top = "";
  let svc = null;
  for (const line of String(text).replace(/\r\n/g, "\n").split("\n")) {
    const t = /^([A-Za-z0-9_.-]+):/.exec(line);
    if (t) {
      top = t[1];
      svc = null;
      continue;
    }
    const s = top === "services" && /^ {2}([a-z0-9][a-z0-9_-]*):\s*$/.exec(line);
    if (s) {
      svc = s[1];
      continue;
    }
    const m = svc && /^\s+([A-Za-z_][A-Za-z0-9_]*):\s*(.*\$\{.*)$/.exec(stripComment(line));
    if (m) out.push({ service: svc, name: m[1], value: m[2].trim(), refs: refsIn(m[2]) });
  }
  return out;
}

function load(file = path.join(__dirname, "..", "..", "docker-compose.yml")) {
  return parse(fs.readFileSync(file, "utf8"));
}

if (require.main === module) {
  const { refs } = load(process.argv[2]);
  for (const name of [...refs.keys()].sort()) console.log(`${name} ${[...refs.get(name)].sort().join(",")}`);
}

module.exports = { parse, load, containerEnv };
