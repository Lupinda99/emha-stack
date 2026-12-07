// Browser-Netz: die wichtigsten Abläufe gegen die laufende Installation (docs/betrieb/browser-netz.md).
// Meldet, blockiert nie: ohne Zugangsdaten endet der Lauf mit Exit 0 („übersprungen“), Exit 1 nur bei ROT.
import { chromium } from "playwright";
import { loadConfig } from "./lib/config.mjs";
import { runFlows } from "./lib/harness.mjs";
import { flows } from "./flows/index.mjs";

const loaded = loadConfig();
if (loaded.skip) {
  console.log(`Browser-Netz übersprungen: ${loaded.skip}`);
  process.exit(0);
}
const cfg = loaded.config;
const started = Date.now();
console.log(`Browser-Netz gegen ${cfg.domain}${cfg.customer ? "" : " (ohne Testkunde: schreibende Abläufe werden übersprungen)"}`);

const browser = await chromium.launch();
let result;
try {
  result = await runFlows(flows, { browser, cfg, sessions: {}, customer: undefined });
} finally {
  await browser.close();
}
const { ok, rot, skip } = result.counts;
console.log(`Summe: ${ok} OK, ${rot} ROT, ${skip} ÜBERSPRUNGEN (${((Date.now() - started) / 1000).toFixed(0)} s)`);
process.exit(rot ? 1 : 0);
