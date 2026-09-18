"use strict";

// Demo-Seed für die SSL-Watchlist (siehe
// docs/superpowers/specs/2026-09-18-whitelabel-domain-branding-design.md §6): legt für die drei
// fiktiven Demo-Kunden je einen Watchlist-Eintrag an, damit ein Kaufinteressent sofort eine
// gefüllte Watchlist sieht statt einer leeren Liste.
//
// Nutzt echte, öffentlich erreichbare Hosts (RFC 2606 / IANA) statt erfundener Kunden-Domains —
// sonst wäre die Demo sofort rot (nicht auflösbar / kein Zertifikat). Der Kundenname steht nur im
// "customer"-Label, nicht im Hostnamen. Läuft dieselbe SSRF-Prüfung (lib/ssrf-guard.js) wie die
// echte "Watchlist hinzufügen"-Route in server.js — ein blockiertes Ziel wird auch hier nicht
// angelegt.
//
// Läuft im Container: `node seed-demo.js` (bzw. `npm run seed:demo`).
// Idempotent über (host, type): ein zweiter Lauf meldet "bereits vorhanden" und legt nichts
// doppelt an. `--dry-run` zeigt nur, was angelegt würde, ohne die Watchlist-Datei zu schreiben.

const fs = require("fs");
const path = require("path");
const nodeCrypto = require("crypto");
const { resolveTarget: defaultResolveTarget } = require("./lib/ssrf-guard");

const DEFAULT_DATA_DIR = process.env.LOOKUP_DATA_DIR || "/data";

const DEMO_ENTRIES = [
  { host: "example.com", type: "ssl", customer: "Musterbau GmbH – Website" },
  { host: "example.org", type: "ssl", customer: "Zahnarztpraxis Dr. Beispiel – Website" },
  { host: "example.net", type: "ssl", customer: "Kanzlei Muster & Partner – Website" },
  { host: "iana.org", type: "domain", customer: "Kanzlei Muster & Partner – Domain-Ablauf (Beispiel)" },
];

function watchlistFile(dataDir) {
  return path.join(dataDir, "watchlist.json");
}

function readWatchlist(dataDir) {
  try {
    return JSON.parse(fs.readFileSync(watchlistFile(dataDir), "utf8"));
  } catch {
    return [];
  }
}

// Write-to-temp-then-rename, wie saveWatchlist() in server.js — ein Absturz mitten im Schreiben
// darf nie eine kaputte Datei hinterlassen.
function saveWatchlist(dataDir, list) {
  const file = watchlistFile(dataDir);
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2));
  fs.renameSync(tmp, file);
}

async function run({ dryRun = false, dataDir = DEFAULT_DATA_DIR, resolveTarget = defaultResolveTarget } = {}) {
  if (!dryRun && !fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  const list = readWatchlist(dataDir);
  const summary = { created: [], skipped: [], blocked: [] };

  for (const demo of DEMO_ENTRIES) {
    const alreadyThere = list.some((e) => e.host === demo.host && (e.type || "ssl") === demo.type);
    if (alreadyThere) {
      summary.skipped.push(demo.host);
      continue;
    }
    // Gleicher Guard wie POST /api/watchlist: ein Ziel, das die SSRF-Prüfung nicht besteht, wird
    // nicht angelegt — auch im Seed nicht.
    try {
      await resolveTarget(demo.host);
    } catch (err) {
      summary.blocked.push({ host: demo.host, error: err.message });
      continue;
    }
    summary.created.push(demo.host);
    if (dryRun) continue;
    list.push({
      id: nodeCrypto.randomUUID(),
      host: demo.host,
      type: demo.type,
      customer: demo.customer,
      addedBy: "seed-demo",
      addedAt: new Date().toISOString(),
      lastChecked: null,
      ssl: null,
      domainExpiry: null,
      error: null,
    });
  }

  if (!dryRun && summary.created.length > 0) saveWatchlist(dataDir, list);
  return summary;
}

function printHelp(dataDir) {
  console.log(`Demo-Seed für lookup — SSL-Watchlist.

Aufruf:
  node seed-demo.js            Legt fehlende Demo-Watchlist-Einträge an.
  node seed-demo.js --dry-run  Zeigt nur, was angelegt würde, schreibt nichts.
  node seed-demo.js --help     Diese Hilfe.

Datenverzeichnis: ${dataDir} (überschreibbar über LOOKUP_DATA_DIR).
`);
}

function printSummary(summary, dryRun) {
  const verb = dryRun ? "würde(n) angelegt" : "angelegt";
  if (summary.created.length) console.log(`${summary.created.length} Watchlist-Eintrag/Einträge ${verb}: ${summary.created.join(", ")}`);
  if (summary.skipped.length) console.log(`${summary.skipped.length} bereits vorhanden, übersprungen: ${summary.skipped.join(", ")}`);
  if (summary.blocked.length) {
    console.log(`${summary.blocked.length} Ziel(e) von der SSRF-Prüfung blockiert (nicht angelegt):`);
    summary.blocked.forEach((b) => console.log(`  - ${b.host}: ${b.error}`));
  }
  if (!summary.created.length && !summary.skipped.length && !summary.blocked.length) console.log("Nichts zu tun.");
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    printHelp(DEFAULT_DATA_DIR);
  } else {
    const dryRun = args.includes("--dry-run");
    run({ dryRun })
      .then((summary) => printSummary(summary, dryRun))
      .catch((err) => {
        console.error("Seed fehlgeschlagen:", err.message);
        process.exit(1);
      });
  }
}

module.exports = { run, DEMO_ENTRIES };
