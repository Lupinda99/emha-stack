#!/usr/bin/env node
// Tabelle der Geheimnisse für docs/betrieb/secrets.md aus scripts/secrets/manifest.json.
// Der Abschnitt zwischen <!-- manifest:start --> und <!-- manifest:end --> ist genau diese Ausgabe;
// scripts/test/secrets-manifest.test.js vergleicht beides. Nach einer Änderung am Manifest:
//   node scripts/secrets/manifest-table.js --write
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const START = "<!-- manifest:start -->";
const END = "<!-- manifest:end -->";
const cell = (s) => String(s).replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

function rotationCell(r) {
  if (r.befehl) {
    const [first, ...rest] = r.befehl.split(";");
    return `\`${cell(first)}\`${rest.length ? " …" : ""}`;
  }
  return r.art === "anbieter" ? "beim Anbieter" : "Schritte (unten)";
}

function renderTable(manifest) {
  const head = [
    "| Schlüssel | Zweck | Dienste | Erzeugt von | Rotation | Intervall | Bei Verlust |",
    "|---|---|---|---|---|---|---|",
  ];
  const rows = Object.entries(manifest.geheimnisse).map(([name, e]) => [
    `\`${name}\``,
    cell(e.zweck),
    e.dienste.length ? cell(e.dienste.join(", ")) : "–",
    cell(e.erzeugtVon),
    rotationCell(e.rotation),
    e.intervallTage == null ? "bei Verdacht" : `${e.intervallTage} Tage`,
    cell(e.verlust),
  ].join(" | ")).map((r) => `| ${r} |`);
  const steps = Object.entries(manifest.geheimnisse)
    .filter(([, e]) => !e.rotation.befehl || e.rotation.befehl.includes(";"))
    .map(([name, e]) => `- \`${name}\`: ${cell(e.rotation.befehl || e.rotation.schritte)}${e.rotation.doku ? ` (${e.rotation.doku})` : ""}`);
  const config = Object.entries(manifest.konfiguration).map(([name, z]) => `\`${name}\` (${cell(z)})`);
  return [
    ...head,
    ...rows,
    "",
    "Rotationsschritte, die kein einzelner Skriptaufruf sind:",
    "",
    ...steps,
    "",
    `Kein Geheimnis (Konfiguration, ${config.length} Schlüssel): ${config.join("; ")}.`,
  ].join("\n");
}

function block(manifest) {
  return `${START}\n${renderTable(manifest)}\n${END}`;
}

if (require.main === module) {
  const root = path.join(__dirname, "..", "..");
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "manifest.json"), "utf8"));
  if (process.argv.includes("--write")) {
    const file = path.join(root, "docs", "betrieb", "secrets.md");
    const doc = fs.readFileSync(file, "utf8");
    const i = doc.indexOf(START);
    const j = doc.indexOf(END);
    if (i < 0 || j < 0) throw new Error(`${file}: Marker ${START}/${END} fehlen`);
    fs.writeFileSync(file, doc.slice(0, i) + block(manifest) + doc.slice(j + END.length));
    console.log("docs/betrieb/secrets.md aktualisiert");
  } else {
    console.log(renderTable(manifest));
  }
}

module.exports = { renderTable, block, START, END };
