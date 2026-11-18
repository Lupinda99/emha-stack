// Was landet aus einem App-Ordner im Image? (Architektur-Review S3, 2026-11-18)
//
// Die App-Dockerfiles kopieren mit `COPY . .` alles, was <app>/.dockerignore nicht ausschließt.
// Diese Hilfe bildet die Docker-Regeln für .dockerignore nach (Muster relativ zum Kontext, `**`
// über beliebig viele Ordner, ein Treffer auf einen Ordner schließt alles darunter aus, `!` holt
// zurück, die letzte passende Zeile gewinnt) — ohne Docker, damit die Repo-Tests sie benutzen können.
// Nur Node-Bordmittel.
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");

function patternToRegExp(pattern) {
  let re = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const c = pattern[i];
    if (c === "*" && pattern[i + 1] === "*") {
      i += 1;
      if (pattern[i + 1] === "/") {
        re += "(?:.*/)?";
        i += 1;
      } else re += ".*";
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

function readIgnore(app) {
  const file = path.join(ROOT, app, ".dockerignore");
  if (!fs.existsSync(file)) return null;
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => {
      const neg = l.startsWith("!");
      const p = l.replace(/^!/, "").replace(/^\/+/, "").replace(/\/+$/, "");
      return { line: l, neg, re: patternToRegExp(p) };
    });
}

// true, wenn der Pfad (relativ zum App-Ordner, mit /) vom Build-Kontext ausgeschlossen ist.
function isIgnored(rules, rel) {
  const parts = rel.split("/");
  let excluded = false;
  for (const { neg, re } of rules) {
    for (let k = 1; k <= parts.length; k += 1) {
      if (re.test(parts.slice(0, k).join("/"))) {
        excluded = !neg;
        break;
      }
    }
  }
  return excluded;
}

// Kopiert das Dockerfile den ganzen Kontext (`COPY . .` bzw. `COPY . ./`)?
function copiesWholeContext(app) {
  const file = path.join(ROOT, app, "Dockerfile");
  if (!fs.existsSync(file)) return false;
  return /^COPY\s+\.\s+\.\/?\s*$/m.test(fs.readFileSync(file, "utf8"));
}

// Landet <app>/<rel> im Image? Nur bei `COPY . .` beantwortbar; sonst false.
function inImage(app, rel) {
  const rules = readIgnore(app);
  if (!rules || !copiesWholeContext(app)) return false;
  return fs.existsSync(path.join(ROOT, app, rel)) && !isIgnored(rules, rel.split(path.sep).join("/"));
}

module.exports = { ROOT, patternToRegExp, readIgnore, isIgnored, copiesWholeContext, inImage };
