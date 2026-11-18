// Statische Prüfungen für scripts/ci.sh (Architektur-Review M5, 2026-11-18).
//
//   ESLint (eslint.config.cjs): Fehler BLOCKIEREN — no-undef in Node-Code, require()-Pfade ins Leere
//                               (n/no-missing-require), Syntaxfehler. Stand 2026-11-18: 0 Fehler.
//                               Warnungen (no-unused-vars, no-undef im Browser) werden nur gezählt.
//   tsc --noEmit (tsconfig.json, checkJs für shared/ und */lib/): nur gezählt, NICHT blockierend
//                               (Stand 2026-11-18: rund 2 400 Befunde). LINT_STRICT_TYPES=1 macht sie
//                               blockierend, sobald eine App sauber ist.
//
// Aufruf aus dem Repo-Wurzelverzeichnis: node scripts/lint/run.cjs   (im Image stack-lint, oder lokal
// nach `npm ci` in scripts/lint). Ausgabe knapp: Fehler vollständig, Warnungen als Zählung.
"use strict";
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { ESLint } = require("eslint");

const ROOT = path.join(__dirname, "..", "..");
const rel = (f) => path.relative(ROOT, f).split(path.sep).join("/");
const top = (f) => rel(f).split("/")[0];

function countBy(items, key) {
  const out = {};
  for (const it of items) out[key(it)] = (out[key(it)] || 0) + 1;
  return Object.entries(out).sort((a, b) => b[1] - a[1]);
}

async function eslint() {
  const engine = new ESLint({ cwd: ROOT, overrideConfigFile: path.join(__dirname, "eslint.config.cjs") });
  const results = await engine.lintFiles(["."]);
  const errors = [];
  const warnings = [];
  for (const r of results) {
    for (const m of r.messages) (m.severity === 2 || m.fatal ? errors : warnings).push({ file: r.filePath, ...m });
  }
  console.log(`ESLint: ${results.length} Dateien, ${errors.length} Fehler, ${warnings.length} Warnungen`);
  for (const e of errors) console.log(`  FEHLER ${rel(e.file)}:${e.line}:${e.column} ${e.ruleId || "Syntax"}: ${e.message}`);
  if (warnings.length) {
    console.log(`  Warnungen je Regel: ${countBy(warnings, (w) => w.ruleId || "sonstige").map(([k, n]) => `${k} ${n}`).join(", ")}`);
    console.log(`  Warnungen je App:   ${countBy(warnings, (w) => top(w.file)).map(([k, n]) => `${k} ${n}`).join(", ")}`);
  }
  return errors.length;
}

function tsc() {
  const bin = require.resolve("typescript/bin/tsc");
  const run = spawnSync(process.execPath, [bin, "-p", path.join(__dirname, "tsconfig.json"), "--pretty", "false"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const lines = `${run.stdout || ""}${run.stderr || ""}`.split("\n").filter((l) => /error TS\d+/.test(l));
  // tsc nennt die Dateien relativ zum Arbeitsverzeichnis (ROOT).
  const files = lines.map((l) => path.resolve(ROOT, l.replace(/\(\d+,\d+\).*$/, "")));
  console.log(`tsc --noEmit (shared/, */lib/): ${lines.length} Befunde${lines.length ? " — nicht blockierend" : ""}`);
  if (lines.length) console.log(`  je App: ${countBy(files, top).map(([k, n]) => `${k} ${n}`).join(", ")}`);
  if (run.status !== 0 && !lines.length) {
    console.log(`  tsc lief nicht sauber (Status ${run.status}):\n${(run.stderr || run.stdout || "").slice(0, 2000)}`);
    return 1;
  }
  return process.env.LINT_STRICT_TYPES === "1" ? lines.length : 0;
}

(async () => {
  const lintErrors = await eslint();
  const typeErrors = tsc();
  if (lintErrors || typeErrors) {
    console.log("Statische Prüfungen: ROT");
    process.exit(1);
  }
  console.log("Statische Prüfungen: grün (Warnungen und tsc-Befunde siehe oben, nicht blockierend)");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
