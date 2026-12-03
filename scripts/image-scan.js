#!/usr/bin/env node
// Prüft die Pakete aller laufenden Images gegen die öffentliche Schwachstellen-Datenbank OSV
// (https://osv.dev) — Härtung 2026-12-03. Aufgerufen von scripts/image-scan.sh; liest von stdin,
// was das Skript aus den Containern eingesammelt hat (Betriebssystem-Kennung, Paketliste von
// apk oder dpkg, package-lock.json), und fragt OSV, für welche Versionen es eine Korrektur gibt.
//
// Bewusst ohne fremden Scanner: an OSV gehen nur Paketnamen und Versionen, auf dem Server läuft
// nichts außer dieser Datei in einem Wegwerf-Container aus dem eigenen Basis-Image.
//
// Gemeldet wird nur, wofür es eine korrigierte Version gibt — alles andere ließe sich hier nicht
// beheben. Alarm (Exit 1) erst, wenn eine Korrektur länger als IMAGE_SCAN_FRIST_TAGE (Vorgabe 14)
// offen ist: die wöchentliche Auffrischung (images-auffrischen.sh) holt in selbst gebauten Images
// alles von selbst. Hersteller-Images (caddy, postgres, authentik) lassen sich hier nicht
// nachbessern, nur per Versionssprung — für sie gilt IMAGE_SCAN_FRIST_FREMD_TAGE (Vorgabe 45). Bei npm-Paketen zählen dafür nur die Stufen
// HIGH und CRITICAL. Den Zeitpunkt der ersten Sichtung merkt sich IMAGE_SCAN_STATE (JSON-Datei).
//
// Exit-Codes: 0 nichts über der Frist, 1 Korrekturen über der Frist, 2 Prüfung selbst gescheitert
// (OSV nicht erreichbar, Ökosystem unbekannt, keine Pakete gelesen). Die letzte Zeile beginnt
// immer mit „ERGEBNIS “ und ist die Meldung für den status-Monitor „Image-Prüfung“.
"use strict";

const fs = require("node:fs");

const OSV = process.env.IMAGE_SCAN_OSV || "https://api.osv.dev/v1";
const BATCH = 500;
const PARALLEL = 8;
const ALARM_STUFEN = new Set(["HIGH", "CRITICAL"]);
// Je Ökosystem eine alte Version, die sicher Treffer hat. Kommt nichts zurück, kennt OSV das
// Ökosystem (z. B. eine neue Alpine-Reihe) noch nicht und die Prüfung wäre blind, ohne es zu merken.
const PROBE = {
  Alpine: { name: "openssl", version: "1.1.1-r0" },
  Debian: { name: "openssl", version: "1.1.0-1" },
  npm: { name: "lodash", version: "4.17.0" },
};

// --- Eingabe --------------------------------------------------------------------------------

// Abschnitte: „@@ osrelease|apk|dpkg|npm <image>“, danach der rohe Inhalt bis zum nächsten „@@ “.
// „@@ eigen <image>“ (ohne Inhalt) kennzeichnet selbst gebaute Images.
function parseInput(text) {
  const images = new Map();
  let current = null;
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^@@ (osrelease|apk|dpkg|npm|eigen) (\S+)$/.exec(line);
    if (m) {
      if (!images.has(m[2])) images.set(m[2], { image: m[2], eigen: false, osrelease: [], apk: [], dpkg: [], npm: [] });
      if (m[1] === "eigen") {
        images.get(m[2]).eigen = true;
        current = null;
        continue;
      }
      current = images.get(m[2])[m[1]];
    } else if (current) {
      current.push(line);
    }
  }
  const sets = [];
  for (const raw of images.values()) {
    const ecosystem = osEcosystem(raw.osrelease.join("\n"));
    const os = ecosystem && ecosystem.startsWith("Alpine") ? parseApk(raw.apk.join("\n")) : ecosystem ? parseDpkg(raw.dpkg.join("\n")) : [];
    if (os.length) sets.push({ image: raw.image, eigen: raw.eigen, ecosystem, packages: os });
    const npm = parseLock(raw.npm.join("\n"));
    if (npm.length) sets.push({ image: raw.image, eigen: true, ecosystem: "npm", packages: npm });
  }
  return sets;
}

function osEcosystem(osRelease) {
  const feld = (name) => {
    const m = new RegExp(`^${name}=["']?([^"'\\n]*)["']?$`, "m").exec(osRelease);
    return m ? m[1].trim() : "";
  };
  const id = feld("ID");
  const version = feld("VERSION_ID");
  if (id === "alpine" && /^\d+\.\d+/.test(version)) return `Alpine:v${version.split(".").slice(0, 2).join(".")}`;
  if (id === "debian" && /^\d+/.test(version)) return `Debian:${version.split(".")[0]}`;
  return null;
}

// /lib/apk/db/installed: Blöcke mit „P:Name“, „V:Version“, „o:Quellpaket“. OSV führt Alpine
// unter dem Quellpaket (aus libssl3 wird openssl).
function parseApk(text) {
  const out = new Map();
  for (const block of text.split(/\n\s*\n/)) {
    const feld = (key) => {
      const m = new RegExp(`^${key}:(.+)$`, "m").exec(block);
      return m ? m[1].trim() : "";
    };
    const name = feld("o") || feld("P");
    const version = feld("V");
    if (name && version) out.set(`${name}\t${version}`, { name, version });
  }
  return [...out.values()];
}

// dpkg-query -W -f '${source:Package}\t${source:Version}\n'
function parseDpkg(text) {
  const out = new Map();
  for (const line of text.split("\n")) {
    const [name, version] = line.split("\t").map((s) => (s || "").trim());
    if (name && version) out.set(`${name}\t${version}`, { name, version });
  }
  return [...out.values()];
}

// package-lock.json (lockfileVersion 2/3): nur was im Image wirklich installiert ist, also ohne
// Entwicklungsabhängigkeiten und ohne Verweise auf Arbeitsbereiche.
function parseLock(text) {
  if (!text.trim()) return [];
  let lock;
  try {
    lock = JSON.parse(text);
  } catch {
    return [];
  }
  const out = new Map();
  for (const [key, entry] of Object.entries((lock && lock.packages) || {})) {
    const at = key.lastIndexOf("node_modules/");
    if (at < 0 || !entry || entry.dev || entry.link || typeof entry.version !== "string") continue;
    const name = key.slice(at + "node_modules/".length);
    out.set(`${name}\t${entry.version}`, { name, version: entry.version });
  }
  return [...out.values()];
}

// --- OSV ------------------------------------------------------------------------------------

async function httpJson(fetchImpl, url, body) {
  let last;
  for (let versuch = 0; versuch < 3; versuch++) {
    try {
      const res = await fetchImpl(url, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : undefined);
      if (res.ok) return await res.json();
      last = new Error(`HTTP ${res.status} von ${url}`);
      if (res.status < 500 && res.status !== 429) break;
    } catch (err) {
      last = err;
    }
    await new Promise((r) => setTimeout(r, 500 * (versuch + 1)));
  }
  throw last;
}

// queries: [{ecosystem, name, version}] → gleich langes Array von ID-Listen.
async function queryBatch(fetchImpl, queries) {
  const ids = queries.map(() => []);
  let offen = queries.map((q, i) => ({ i, token: null, q }));
  while (offen.length) {
    const naechste = [];
    for (let start = 0; start < offen.length; start += BATCH) {
      const teil = offen.slice(start, start + BATCH);
      const body = {
        queries: teil.map(({ q, token }) => ({ package: { name: q.name, ecosystem: q.ecosystem }, version: q.version, ...(token ? { page_token: token } : {}) })),
      };
      const res = await httpJson(fetchImpl, `${OSV}/querybatch`, body);
      const results = (res && res.results) || [];
      if (results.length !== teil.length) throw new Error("OSV-Antwort passt nicht zur Anfrage");
      results.forEach((r, k) => {
        for (const v of (r && r.vulns) || []) ids[teil[k].i].push(v.id);
        if (r && r.next_page_token) naechste.push({ ...teil[k], token: r.next_page_token });
      });
    }
    offen = naechste;
  }
  return ids;
}

async function fetchDetails(fetchImpl, idList) {
  const out = new Map();
  const queue = [...new Set(idList)];
  const arbeiter = Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => {
    while (queue.length) {
      const id = queue.pop();
      out.set(id, await httpJson(fetchImpl, `${OSV}/vulns/${encodeURIComponent(id)}`));
    }
  });
  await Promise.all(arbeiter);
  return out;
}

// Korrigierte Versionen, die der Eintrag für genau dieses Paket nennt; leer = (noch) keine Korrektur.
function fixedVersions(vuln, ecosystem, name) {
  const out = new Set();
  for (const a of (vuln && vuln.affected) || []) {
    const p = a.package || {};
    if (p.name !== name || p.ecosystem !== ecosystem) continue; // andere Reihe (Alpine:v3.20) zählt nicht
    for (const r of a.ranges || []) for (const e of r.events || []) if (e.fixed) out.add(e.fixed);
  }
  return [...out];
}

function severityOf(vuln) {
  const s = vuln && vuln.database_specific && vuln.database_specific.severity;
  return typeof s === "string" ? s.toUpperCase() : "";
}

// Die Nummer, unter der man den Befund nachschlägt: CVE, wenn es eine gibt.
function displayId(vuln) {
  const alle = [vuln.id, ...((vuln && vuln.aliases) || []), ...((vuln && vuln.upstream) || [])];
  return alle.find((x) => /^CVE-/.test(x)) || vuln.id;
}

// --- Auswertung -----------------------------------------------------------------------------

// Fasst gleiche Befunde über alle Images zusammen (20 Apps teilen sich ein Basis-Image) und hängt
// das Alter aus dem Merkzettel an. Gibt { findings, state, unfixed } zurück.
function evaluate(sets, idsBySet, details, prevState, now, fristTage, fristFremdTage = fristTage) {
  const state = {};
  const byKey = new Map();
  let unfixed = 0;
  sets.forEach((set, s) => {
    set.packages.forEach((pkg, p) => {
      const gesehen = new Set();
      for (const id of idsBySet[s][p]) {
        const vuln = details.get(id);
        if (!vuln) continue;
        const fixed = fixedVersions(vuln, set.ecosystem, pkg.name);
        if (!fixed.length) {
          unfixed++;
          continue;
        }
        const shown = displayId(vuln);
        if (gesehen.has(shown)) continue; // derselbe CVE unter zwei Nummern (Debian: DSA + CVE)
        gesehen.add(shown);
        const stateKey = `${set.image}|${set.ecosystem}|${pkg.name}|${shown}`;
        const first = (prevState && prevState[stateKey]) || new Date(now).toISOString();
        state[stateKey] = first;
        const days = Math.max(0, Math.floor((now - Date.parse(first)) / 86400000));
        const key = `${set.ecosystem}|${pkg.name}|${pkg.version}|${shown}`;
        if (!byKey.has(key)) byKey.set(key, { ecosystem: set.ecosystem, name: pkg.name, version: pkg.version, id: shown, fixed, severity: severityOf(vuln), days: 0, overdue: false, images: [] });
        const f = byKey.get(key);
        f.days = Math.max(f.days, days);
        if (days >= (set.eigen ? fristTage : fristFremdTage)) f.overdue = true;
        f.images.push(set.image);
      }
    });
  });
  const findings = [...byKey.values()].map((f) => ({
    ...f,
    alarm: f.overdue && (f.ecosystem !== "npm" || ALARM_STUFEN.has(f.severity)),
  }));
  findings.sort((a, b) => Number(b.alarm) - Number(a.alarm) || a.ecosystem.localeCompare(b.ecosystem) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return { findings, state, unfixed };
}

function report(sets, result, fristTage, fristFremdTage = fristTage) {
  const fristen = `${fristTage} Tage, Hersteller-Images ${fristFremdTage}`;
  const lines = [];
  const images = new Set(sets.map((s) => s.image));
  const pakete = sets.reduce((n, s) => n + s.packages.length, 0);
  lines.push(`${images.size} Images, ${pakete} Paketstände geprüft (${[...new Set(sets.map((s) => s.ecosystem))].sort().join(", ")})`);
  // Eine Zeile je Paketstand: ein Update behebt meist viele Nummern auf einmal.
  const zeilen = new Map();
  for (const f of result.findings) {
    const key = `${f.ecosystem}|${f.name}|${f.version}`;
    if (!zeilen.has(key)) zeilen.set(key, { ...f, fixed: new Set(), ids: [], images: new Set(), stufen: new Set(), alarm: false, days: 0 });
    const z = zeilen.get(key);
    f.fixed.forEach((v) => z.fixed.add(v));
    f.images.forEach((i) => z.images.add(i));
    if (f.severity) z.stufen.add(f.severity);
    z.ids.push(f.id);
    z.alarm = z.alarm || f.alarm;
    z.days = Math.max(z.days, f.days);
  }
  for (const z of [...zeilen.values()].sort((a, b) => Number(b.alarm) - Number(a.alarm))) {
    const images = [...z.images];
    const wo = images.length > 3 ? `${images.slice(0, 3).join(", ")} und ${images.length - 3} weitere` : images.join(", ");
    const ids = z.ids.length > 3 ? `${z.ids.slice(0, 3).join(", ")} und ${z.ids.length - 3} weitere` : z.ids.join(", ");
    const stufe = z.stufen.size ? ` [${[...z.stufen].join("/")}]` : "";
    lines.push(`  ${z.alarm ? "ÜBER FRIST" : "offen"}: ${z.ecosystem} ${z.name} ${z.version} → ${[...z.fixed].join(" / ")}  ${ids}${stufe}  seit ${z.days} T  (${wo})`);
  }
  if (result.unfixed) lines.push(`  dazu ${result.unfixed} Einträge ohne verfügbare Korrektur (nicht gemeldet)`);
  const alarm = result.findings.filter((f) => f.alarm).length;
  const offen = result.findings.length - alarm;
  const summary = alarm
    ? `${alarm} Korrekturen über der Frist (${fristen}), ${offen} weitere jünger`
    : `${pakete} Paketstände in ${images.size} Images, ${offen} offene Korrekturen, keine über der Frist (${fristen})`;
  lines.push(`ERGEBNIS ${alarm ? "ALARM" : "OK"}: ${summary}`);
  return { text: lines.join("\n"), alarm };
}

async function scan(inputText, { fetchImpl = fetch, prevState = {}, now = Date.now(), fristTage = 14, fristFremdTage = 45 } = {}) {
  const sets = parseInput(inputText);
  if (!sets.some((s) => s.ecosystem !== "npm")) throw new Error("keine Betriebssystem-Pakete gelesen — laufen die Container?");
  const ecosystems = [...new Set(sets.map((s) => s.ecosystem))];
  const proben = ecosystems.map((eco) => ({ ecosystem: eco, ...PROBE[eco.split(":")[0]] }));
  const probeIds = await queryBatch(fetchImpl, proben);
  const blind = proben.filter((_, i) => !probeIds[i].length).map((p) => p.ecosystem);
  if (blind.length) throw new Error(`OSV liefert für ${blind.join(", ")} keine Daten — Prüfung wäre blind`);

  const flat = [];
  sets.forEach((set) => set.packages.forEach((pkg) => flat.push({ ecosystem: set.ecosystem, name: pkg.name, version: pkg.version })));
  // Gleiche Paketstände nur einmal fragen.
  const unique = new Map();
  for (const q of flat) unique.set(`${q.ecosystem}|${q.name}|${q.version}`, q);
  const keys = [...unique.keys()];
  const answers = await queryBatch(fetchImpl, [...unique.values()]);
  const byKey = new Map(keys.map((k, i) => [k, answers[i]]));
  const idsBySet = sets.map((set) => set.packages.map((pkg) => byKey.get(`${set.ecosystem}|${pkg.name}|${pkg.version}`) || []));
  const details = await fetchDetails(fetchImpl, answers.flat());
  const result = evaluate(sets, idsBySet, details, prevState, now, fristTage, fristFremdTage);
  return { sets, ...result, ...report(sets, result, fristTage, fristFremdTage) };
}

async function main() {
  const stateFile = process.env.IMAGE_SCAN_STATE || "";
  const tage = (name, vorgabe) => (Number(process.env[name]) > 0 ? Number(process.env[name]) : vorgabe);
  const fristTage = tage("IMAGE_SCAN_FRIST_TAGE", 14);
  const fristFremdTage = tage("IMAGE_SCAN_FRIST_FREMD_TAGE", 45);
  let prevState = {};
  if (stateFile) {
    try {
      prevState = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    } catch {
      prevState = {};
    }
  }
  try {
    const out = await scan(fs.readFileSync(0, "utf8"), { prevState, fristTage, fristFremdTage });
    if (stateFile) fs.writeFileSync(stateFile, JSON.stringify(out.state, null, 1));
    console.log(out.text);
    process.exitCode = out.alarm ? 1 : 0;
  } catch (err) {
    console.log(`ERGEBNIS FEHLER: Prüfung gescheitert — ${String((err && err.message) || err).slice(0, 150)}`);
    process.exitCode = 2;
  }
}

if (require.main === module) main();

module.exports = { parseInput, osEcosystem, parseApk, parseDpkg, parseLock, queryBatch, fixedVersions, severityOf, displayId, evaluate, report, scan };
