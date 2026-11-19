#!/usr/bin/env node
// Demo-Seed für share (Whitelabel-Demo, siehe
// docs/superpowers/specs/2026-09-18-whitelabel-domain-branding-design.md §6): legt drei
// "send"-Freigaben (je eine für die fiktiven Demo-Kunden Musterbau/Praxis/Kanzlei) und eine
// Datei-Anfrage an, jede mit einer kleinen generierten Platzhalterdatei. Idempotent über den
// Freigabe-Titel (case-insensitiv, auch gegen bereits gelöschte/abgelaufene Einträge) -- ein
// zweiter Lauf legt nichts doppelt an.
//
// Aufruf (im Container bzw. via docker compose exec):
//   node seed-demo.js            legt fehlende Freigaben an, überspringt vorhandene (per Titel).
//   node seed-demo.js --dry-run  zeigt nur, was angelegt würde (kein Dateisystemzugriff).
//   node seed-demo.js --help     diese Hilfe.
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// Dienst-Token für den Kundenstamm (Paket service-auth).
const { serviceFetch } = require("@emha/stack-core/service-auth");
const { createStore } = require("./lib/store");

const DOMAIN = process.env.DOMAIN || "localhost";
const CREATED_BY = `demo@${DOMAIN}`;
// Same path server.js uses (see share/server.js DATA_DIR) -- the seed has to land in the same
// share_files volume the running app reads from.
const DATA_DIR = process.env.SHARE_DATA_DIR || "/data/shares";
const TTL_MS_14D = 14 * 24 * 3600e3;
const DEMO_PASSWORD = "Demo-2026!";

// Minimal-but-valid single-page PDF (no fonts/content stream, just the object skeleton every PDF
// reader needs) -- a realistic-looking but tiny placeholder, not a real customer document.
const MINIMAL_PDF = Buffer.from(
  [
    "%PDF-1.4",
    "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj",
    "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj",
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj",
    "xref",
    "0 4",
    "0000000000 65535 f ",
    "trailer<</Size 4/Root 1 0 R>>",
    "startxref",
    "0",
    "%%EOF",
    "",
  ].join("\n"),
  "utf8"
);

// Smallest possible valid ZIP archive: just an End-Of-Central-Directory record with zero entries.
// Opens cleanly in any ZIP tool as an empty archive -- a placeholder, not real content.
const EMPTY_ZIP = Buffer.from([0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

// Same scheme as server.js's hashPassword() -- kept independent here so this script has no
// dependency on server.js (which does its own app setup/side effects on require).
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return { passwordHash: hash.toString("hex"), passwordSalt: salt.toString("hex") };
}

// Reine Daten, kein Store-/Dateisystemzugriff -- damit läuft `--dry-run` (und der Test) ohne
// DATA_DIR anzufassen.
function buildDemoShares() {
  return [
    {
      title: "Angebot Netzwerkerneuerung Musterbau.pdf",
      message: "Anbei unser Angebot für die Netzwerkerneuerung an Zentrale und Bauhof Neu-Ulm.",
      filename: "Angebot Netzwerkerneuerung Musterbau.pdf",
      content: MINIMAL_PDF,
      mime: "application/pdf",
      password: null,
    },
    {
      title: "Datenschutz-Info Praxis.pdf",
      message: "Datenschutzinformation zur Aushändigung an Patientinnen und Patienten.",
      filename: "Datenschutz-Info Praxis.pdf",
      content: MINIMAL_PDF,
      mime: "application/pdf",
      password: DEMO_PASSWORD,
    },
    {
      title: "Jahresabschluss-Unterlagen Kanzlei.zip",
      message: "Unterlagen zum Jahresabschluss, wie telefonisch besprochen.",
      filename: "Jahresabschluss-Unterlagen Kanzlei.zip",
      content: EMPTY_ZIP,
      mime: "application/zip",
      password: null,
    },
  ];
}

function buildDemoRequests() {
  return [
    {
      title: "Bitte Unterlagen hochladen",
      message: "Bitte laden Sie die noch fehlenden Unterlagen hier hoch.",
    },
  ];
}

function titleExists(items, title) {
  const lower = title.toLowerCase();
  return items.some((s) => s.title.toLowerCase() === lower);
}

function createSendShare(store, def, now) {
  const storedName = crypto.randomUUID();
  fs.writeFileSync(path.join(store.FILES_DIR, storedName), def.content);
  const file = {
    id: crypto.randomUUID(),
    filename: def.filename,
    storedName,
    size: def.content.length,
    mime: def.mime,
    uploadedAt: now,
    uploaderName: null,
    downloadCount: 0,
    lastDownloadAt: null,
    seenAt: now,
  };
  return {
    id: crypto.randomUUID(),
    kind: "send",
    token: crypto.randomBytes(24).toString("base64url"),
    title: def.title,
    message: def.message,
    createdBy: CREATED_BY,
    createdByEmail: CREATED_BY,
    createdByName: "Demo-Seed",
    createdAt: now,
    expiresAt: now + TTL_MS_14D,
    maxDownloads: null,
    downloadCount: 0,
    lastDownloadAt: null,
    disabled: false,
    passwordAttempts: 0,
    notifyOnDownload: false,
    notifyOnUpload: false,
    brandingLogo: null,
    maxFiles: null,
    maxTotalSize: null,
    deletedAt: null,
    files: [file],
    ...(def.password ? hashPassword(def.password) : {}),
  };
}

function createRequestShare(def, now) {
  return {
    id: crypto.randomUUID(),
    kind: "request",
    token: crypto.randomBytes(24).toString("base64url"),
    title: def.title,
    message: def.message,
    createdBy: CREATED_BY,
    createdByEmail: CREATED_BY,
    createdByName: "Demo-Seed",
    createdAt: now,
    expiresAt: now + TTL_MS_14D,
    maxDownloads: null,
    downloadCount: 0,
    lastDownloadAt: null,
    disabled: false,
    passwordAttempts: 0,
    notifyOnDownload: false,
    notifyOnUpload: false,
    brandingLogo: null,
    maxFiles: null,
    maxTotalSize: null,
    deletedAt: null,
    files: [],
  };
}

// P9 portal-eins: im Demo-Kundenportal sieht Musterbau GmbH genau diese Freigabe (Bereich „Dateien“).
const PORTAL_DEMO_TITLE = "Angebot Netzwerkerneuerung Musterbau.pdf";
const PORTAL_DEMO_CUSTOMER = "Musterbau GmbH";

// central_id des Demo-Kunden aus dem Kundenstamm -- NUR, wenn der Kunde dort vom customers-Seed
// stammt (originApp „seed-demo“). Ein echter Kunde, der zufällig genauso heißt, bekommt die
// Demo-Freigabe nie in sein Portal. Ohne Kundenstamm: null (Markierung wird übersprungen).
async function findPortalDemoCustomer({ fetchImpl = globalThis.fetch, env = process.env } = {}) {
  const secret = env.CUSTOMERS_INTERNAL_SECRET || "";
  if (!secret) return null;
  const base = String(env.CUSTOMERS_URL || "http://customers:3000").replace(/\/+$/, "");
  try {
    const res = await serviceFetch("customers", `${base}/api/internal/customers?since=0`, { fetch: fetchImpl, env, legacySecret: secret, iss: "share", headers: { accept: "application/json" }, timeoutMs: 5000 });
    if (!res.ok) return null;
    const data = await res.json();
    const hit = (Array.isArray(data.customers) ? data.customers : []).find((c) => c && c.name === PORTAL_DEMO_CUSTOMER && c.originApp === "seed-demo" && !c.deletedAt && !c.mergedInto);
    return hit ? String(hit.id) : null;
  } catch {
    return null;
  }
}

// `store` is null/unused when dryRun is true, so --dry-run never touches DATA_DIR (see main()).
function runSeed(store, { dryRun = false, portalCustomerId = null } = {}) {
  const shareDefs = buildDemoShares();
  const requestDefs = buildDemoRequests();
  const allTitles = [...shareDefs, ...requestDefs].map((d) => d.title);
  if (dryRun) {
    return { dryRun: true, titles: allTitles, portalTitle: PORTAL_DEMO_TITLE };
  }
  const items = store.loadIndex();
  const now = Date.now();
  let created = 0;
  let skipped = 0;
  for (const def of shareDefs) {
    if (titleExists(items, def.title)) {
      skipped++;
      continue;
    }
    items.push(createSendShare(store, def, now));
    created++;
  }
  for (const def of requestDefs) {
    if (titleExists(items, def.title)) {
      skipped++;
      continue;
    }
    items.push(createRequestShare(def, now));
    created++;
  }
  // Portal-Markierung (idempotent): nur die eine Demo-Freigabe, nur mit bekanntem Demo-Kunden.
  let portalMarked = 0;
  if (portalCustomerId) {
    const target = items.find((s) => s.title === PORTAL_DEMO_TITLE && s.kind === "send" && !s.deletedAt);
    if (target && !(target.portalVisible && target.portalCustomerId === portalCustomerId)) {
      Object.assign(target, { customerCentralId: portalCustomerId, customerName: PORTAL_DEMO_CUSTOMER, portalVisible: true, portalCustomerId });
      portalMarked++;
    }
  }
  store.saveIndex(items);
  return { dryRun: false, created, skipped, total: allTitles.length, portalMarked };
}

function printHelp() {
  console.log(
    [
      "Demo-Seed für share -- legt Beispiel-Freigaben und eine Datei-Anfrage an.",
      "",
      "Aufruf:",
      "  node seed-demo.js            Fehlende Freigaben anlegen, vorhandene (per Titel) überspringen.",
      "  node seed-demo.js --dry-run  Nur anzeigen, was angelegt würde (kein Dateisystemzugriff).",
      "  node seed-demo.js --help     Diese Hilfe anzeigen.",
      "",
      "Ablagepfad kommt wie beim Server selbst aus SHARE_DATA_DIR (Default /data/shares).",
      `Eine der Freigaben ist mit dem Demo-Passwort "${DEMO_PASSWORD}" geschützt.`, // log-scrub: ok öffentliches Demo-Passwort der Hilfe
      `„${PORTAL_DEMO_TITLE}“ erscheint zusätzlich im Kundenportal von ${PORTAL_DEMO_CUSTOMER} -- nur wenn`,
      "der Kundenstamm erreichbar ist und den Kunden als Demo-Kunden (customers-Seed) kennt.",
    ].join("\n")
  );
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    printHelp();
    return;
  }
  const dryRun = args.includes("--dry-run");

  if (dryRun) {
    const result = runSeed(null, { dryRun: true });
    console.log(`[dry-run] ${result.titles.length} Demo-Freigabe(n)/-Anfrage(n) würden geprüft/angelegt (bereits vorhandene Titel werden übersprungen):`);
    for (const title of result.titles) console.log(`  - ${title}`);
    console.log(`  „${result.portalTitle}“ würde im Kundenportal von ${PORTAL_DEMO_CUSTOMER} angezeigt (falls der Demo-Kunde im Kundenstamm steht).`);
    return;
  }

  // Wie server.js: Aufrufe an customers mit dem eigenen Kundenstamm-Geheimnis dieses Dienstes.
  require("@emha/stack-core/customers-caller").install({ app: "share" });
  const portalCustomerId = await findPortalDemoCustomer();
  const store = createStore(DATA_DIR);
  const result = runSeed(store, { dryRun: false, portalCustomerId });
  if (result.created === 0) {
    console.log(`share-Demo-Seed: bereits vorhanden (0 von ${result.total} neu angelegt).`);
  } else {
    console.log(`share-Demo-Seed: ${result.created} neu angelegt, ${result.skipped} bereits vorhanden (von ${result.total}).`);
  }
  if (result.portalMarked) console.log(`  „${PORTAL_DEMO_TITLE}“ jetzt im Kundenportal von ${PORTAL_DEMO_CUSTOMER} sichtbar.`);
  else if (!portalCustomerId) console.log(`  Kundenportal: Demo-Kunde ${PORTAL_DEMO_CUSTOMER} im Kundenstamm nicht gefunden -- Portal-Markierung übersprungen (erst customers-Seed laufen lassen).`);
}

module.exports = { buildDemoShares, buildDemoRequests, runSeed, findPortalDemoCustomer, DEMO_PASSWORD, PORTAL_DEMO_TITLE };

if (require.main === module) {
  main().catch((err) => {
    console.error("Demo-Seed fehlgeschlagen:", err.message);
    process.exit(1);
  });
}
