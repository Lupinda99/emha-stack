// Export-Paket der Kundenakte (Paket P13 on-offboarding, Teil B): EIN ZIP mit den Daten eines
// Kunden aus allen Apps — für Kündigung, Anbieterwechsel oder DSGVO-Herausgabe.
//
// Ablauf (POST /api/customers/:id/export-package, nur Administratoren):
//   1. Ablageort prüfen: CUSTOMERS_EXPORT_DIR muss gesetzt sein und im Volume liegen (nie im
//      Image, nie im App-Verzeichnis). Ohne → klarer Fehler, nichts wird geschrieben.
//   2. Je App GET http://<app>:3000/api/internal/export?customer=<central> (Fan-out-Geheimnis wie
//      das Cockpit, Vertrag lib/customer-export-kit.js → client/customer-export-kit.js). Nacheinander,
//      damit nur der Umschlag EINER App im Speicher liegt; jede Antwort wird vor dem Schreiben
//      geprüft (parseEnvelope: Format, App, Kunde, Pfade, Größe).
//   3. Ordner je App + kundenstamm/ (Stammdaten, Ansprechpartner, Änderungsprotokoll) +
//      manifest.json (Zeitstempel, Versionen, Prüfsumme SHA-256 je Datei, Zustand je App) +
//      LIESMICH.txt. Eine App, die nicht antwortet, bricht das Paket nicht ab — sie steht mit
//      Grund im Manifest.
//   4. <dir>/<central>-<JJJJMMTTThhmmssmmmZ>.zip, Rechte 600, atomar umbenannt; Zeile in
//      export_packages (Migration 18) mit Ablauf nach 24 h. Der Aufräumjob löscht abgelaufene und
//      verwaiste Dateien (stündlich).
"use strict";
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const KIT = require("@emha/stack-core/customer-export-kit");
const { serviceFetch } = require("@emha/stack-core/service-auth");
const { createZipWriter } = require("./zip");

const EXPORT_APPS = [
  { slug: "tickets", label: "Service Desk (tickets)" },
  { slug: "doku", label: "IT-Dokumentation (doku)" },
  { slug: "know", label: "Wissen (know)" },
  { slug: "runbooks", label: "Runbooks" },
  { slug: "emergency", label: "Notfallhandbuch (emergency)" },
  { slug: "share", label: "Dateiversand (share)" },
  { slug: "status", label: "Monitoring (status)" },
];
const TTL_MS = 24 * 3600 * 1000;
const FRESH_MS = 7 * 24 * 3600 * 1000;
const APP_TIMEOUT_MS = 180 * 1000;
const MAX_PACKAGE_BYTES = 256 * 1024 * 1024;
const FILE_RE = /^[0-9a-f-]{8,64}-\d{8}T\d{9}Z\.zip$/i;
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const APP_ROOT = path.resolve(__dirname, "..");

// Ablageort aus der Umgebung. Liefert { dir } oder { error } — nie ein stiller Ersatzpfad.
function exportDirFrom(env = process.env) {
  const raw = String(env.CUSTOMERS_EXPORT_DIR || "").trim();
  if (!raw) return { error: "Für Export-Pakete ist kein Ablageort eingerichtet (CUSTOMERS_EXPORT_DIR, ein Verzeichnis im customers-Volume). Es wurde nichts geschrieben." };
  if (!path.isAbsolute(raw)) return { error: "CUSTOMERS_EXPORT_DIR muss ein absoluter Pfad im customers-Volume sein. Es wurde nichts geschrieben." };
  const dir = path.resolve(raw);
  const rel = path.relative(APP_ROOT, dir);
  if (!rel || (!rel.startsWith("..") && !path.isAbsolute(rel))) return { error: "CUSTOMERS_EXPORT_DIR liegt im App-Verzeichnis (Image) statt im Volume. Es wurde nichts geschrieben." };
  return { dir };
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch { /* Windows */ }
}

// 2026-10-01T12:00:00.123Z → 20261001T120000123Z (Millisekunden: zwei Pakete in derselben Sekunde
// bekommen verschiedene Namen).
function stamp(ts) {
  return new Date(ts).toISOString().replace(/[-:.]/g, "");
}

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}
// Prüfsumme einer Datei in Blöcken — das Paket kann groß sein, es soll nicht ganz in den Speicher.
function sha256File(file) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

async function fetchAppExport(app, centralId, { fetchImpl, secret, timeoutMs = APP_TIMEOUT_MS }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Dienst-Token (aud = App, iss customers), im Übergang zusätzlich das Fan-out-Geheimnis.
    const res = await serviceFetch(app.slug, `http://${app.slug}:3000/api/internal/export?customer=${encodeURIComponent(centralId)}`, {
      fetch: fetchImpl,
      iss: "customers",
      legacySecret: secret || "",
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (res.status === 429) return { ok: false, reason: "zu viele Exporte in der letzten Stunde — später erneut versuchen" };
    if (res.status === 404) return { ok: false, reason: "nicht erreichbar oder Export dort noch nicht verfügbar" };
    if (!res.ok) return { ok: false, reason: `Fehler ${res.status}` };
    const body = await res.json();
    const parsed = KIT.parseEnvelope(body, { app: app.slug, customer: centralId });
    if (parsed.error) return { ok: false, reason: `Antwort abgelehnt: ${parsed.error}` };
    return { ok: true, value: parsed.value };
  } catch (err) {
    const aborted = controller.signal.aborted;
    return { ok: false, reason: aborted ? "Zeitüberschreitung" : `nicht erreichbar (${String((err && err.message) || err).slice(0, 80)})` };
  } finally {
    clearTimeout(timer);
  }
}

function readme(customer, createdAt, appsOut) {
  const lines = [
    `Export-Paket ${customer.name}${customer.number ? ` (${customer.number})` : ""}`,
    `Erstellt: ${new Date(createdAt).toISOString()}`,
    "",
    "Aufbau:",
    "  manifest.json   Zeitstempel, Versionen, Zustand je App und SHA-256-Prüfsumme jeder Datei",
    "  kundenstamm/    Stammdaten, Ansprechpartner (JSON + CSV), Änderungsprotokoll",
  ];
  for (const a of appsOut) lines.push(`  ${a.app}/${" ".repeat(Math.max(1, 14 - a.app.length))}${a.label} — ${a.statusWord}${a.reason ? `: ${a.reason}` : ""}`);
  lines.push("", "Hinweise:", "  - Zugangsdaten-Klartexte sind aus Tickets, Wissen und Runbooks entfernt („[entfernt]“).");
  lines.push("  - Die IT-Dokumentation ist ohne Passwörter enthalten; Passwörter übergibt doku „Alles exportieren“.");
  lines.push("  - CSV-Dateien: UTF-8 mit BOM, Trennzeichen Semikolon (Excel-tauglich).");
  for (const a of appsOut) for (const n of a.notes) lines.push(`  - ${a.app}: ${n}`);
  return lines.join("\r\n") + "\r\n";
}

const CONTACT_CSV = [
  ["name", "Name"], ["role", "Funktion"], ["email", "E-Mail"], ["phone", "Telefon"], ["mobile", "Mobil"],
  [(k) => (k.isPrimary ? "ja" : ""), "Hauptkontakt"], [(k) => (k.roles || []).join(", "), "Rollen"], ["portalAccess", "Portalzugang"],
];

async function buildExportPackage({ customer, customerData, contacts, changes, actor, dir, fetchImpl, secret, version = "", apps = EXPORT_APPS, now = Date.now(), log = console, timeoutMs }) {
  ensureDir(dir);
  const file = `${customer.id}-${stamp(now)}.zip`;
  const target = path.join(dir, file);
  if (fs.existsSync(target)) throw Object.assign(new Error("Gerade eben entstand schon ein Paket — bitte erneut versuchen."), { status: 409 });
  const zip = createZipWriter(target, { mode: 0o600, date: new Date(now) });
  const listed = [];
  let total = 0;
  const put = (name, buf, type) => {
    zip.add(name, buf);
    total += buf.length;
    listed.push({ path: name, bytes: buf.length, sha256: sha256(buf), type });
  };
  const appsOut = [];
  try {
    put("kundenstamm/kunde.json", Buffer.from(JSON.stringify(customerData, null, 2)), "application/json");
    put("kundenstamm/ansprechpartner.json", Buffer.from(JSON.stringify(contacts, null, 2)), "application/json");
    put("kundenstamm/ansprechpartner.csv", Buffer.from(KIT.toCsv(contacts, CONTACT_CSV)), "text/csv");
    put("kundenstamm/aenderungen.json", Buffer.from(JSON.stringify(changes, null, 2)), "application/json");

    for (const app of apps) {
      const r = await fetchAppExport(app, customer.id, { fetchImpl, secret, timeoutMs });
      const entry = { app: app.slug, label: app.label, status: "fehler", statusWord: "✕ fehlt", reason: null, version: null, generatedAt: null, files: 0, bytes: 0, skipped: [], notes: [] };
      if (!r.ok) {
        entry.reason = r.reason;
        appsOut.push(entry);
        continue;
      }
      const v = r.value;
      Object.assign(entry, { version: v.version, generatedAt: v.generatedAt, skipped: v.skipped, notes: v.notes });
      if (!v.found) {
        Object.assign(entry, { status: "leer", statusWord: "– keine Daten", reason: "Kunde in dieser App nicht vorhanden" });
        appsOut.push(entry);
        continue;
      }
      for (const f of v.files) {
        const name = `${app.slug}/${f.path}`;
        if (total + f.buffer.length > MAX_PACKAGE_BYTES) {
          entry.skipped.push({ path: f.path, reason: "Paketgrenze (256 MB) erreicht" });
          continue;
        }
        put(name, f.buffer, f.type);
        entry.files += 1;
        entry.bytes += f.buffer.length;
      }
      Object.assign(entry, { status: "ok", statusWord: entry.skipped.length ? "✓ enthalten (teilweise)" : "✓ enthalten" });
      appsOut.push(entry);
    }

    const manifest = {
      format: "stack.export-package/1",
      kunde: { id: customer.id, nummer: customer.number || null, name: customer.name },
      erstellt: new Date(now).toISOString(),
      erstelltVon: actor || null,
      gueltigBis: new Date(now + TTL_MS).toISOString(),
      versionen: { customers: version, ...Object.fromEntries(appsOut.map((a) => [a.app, a.version])) },
      apps: appsOut.map(({ statusWord, ...rest }) => ({ ...rest, zustand: statusWord })),
      dateien: listed.map(({ path: p, bytes, sha256: h }) => ({ path: p, bytes, sha256: h })),
    };
    const readmeBuf = Buffer.from(readme(customer, now, appsOut), "utf8");
    zip.add("LIESMICH.txt", readmeBuf);
    manifest.dateien.push({ path: "LIESMICH.txt", bytes: readmeBuf.length, sha256: sha256(readmeBuf) });
    zip.add("manifest.json", Buffer.from(JSON.stringify(manifest, null, 2)));
    const done = zip.finish();
    const zipHash = sha256File(target);
    return { file, path: target, bytes: done.bytes, sha256: zipHash, manifest, apps: appsOut, createdAt: now, expiresAt: now + TTL_MS };
  } catch (err) {
    zip.abort();
    if (log && log.error) log.error(`customers: Export-Paket für ${customer.id} fehlgeschlagen: ${err && err.message}`);
    throw err;
  }
}

// --- Ablage und Aufräumen ---------------------------------------------------------------------------
function packageOut(row) {
  let apps = [];
  try {
    const m = row.manifest_json ? JSON.parse(row.manifest_json) : null;
    apps = m && Array.isArray(m.apps) ? m.apps.map((a) => ({ app: a.app, label: a.label, status: a.status, zustand: a.zustand, reason: a.reason || null, files: a.files || 0 })) : [];
  } catch { apps = []; }
  return {
    file: row.file, bytes: row.bytes, sha256: row.sha256, createdAt: row.created_at, createdBy: row.created_by,
    expiresAt: row.expires_at, deletedAt: row.deleted_at, downloads: row.downloads || 0, apps,
    available: !row.deleted_at && row.expires_at > Date.now(),
  };
}

// Aufbewahrung (Paket H1, docs/betrieb/aufbewahrung.md): die ZIP-Datei liegt TTL_MS (24 h) zum
// Herunterladen bereit, der Nachweis darüber (Zeile in export_packages: wer, wann, welche Apps,
// Prüfsumme) 90 Tage. Danach verschwindet auch die Zeile.
const RECORD_KEEP_DAYS = 90;
const RECORD_KEEP_MS = RECORD_KEEP_DAYS * 24 * 3600 * 1000;

function cleanupExports(db, dir, { now = Date.now(), log = console } = {}) {
  let removed = 0;
  const expired = db.prepare("SELECT id, file FROM export_packages WHERE deleted_at IS NULL AND expires_at <= ?").all(now);
  const mark = db.prepare("UPDATE export_packages SET deleted_at = ? WHERE id = ?");
  for (const r of expired) {
    if (dir) {
      try { fs.unlinkSync(path.join(dir, r.file)); removed += 1; } catch (err) { if (err && err.code !== "ENOENT" && log && log.warn) log.warn(`customers: Export-Paket ${r.file} nicht löschbar: ${err.message}`); }
    }
    mark.run(now, r.id);
  }
  // Nachweise älter als 90 Tage: die Datei ist längst weg (abgelaufen oben), jetzt auch die Zeile.
  db.prepare("DELETE FROM export_packages WHERE deleted_at IS NOT NULL AND created_at < ?").run(now - RECORD_KEEP_MS);
  if (dir && fs.existsSync(dir)) {
    const live = new Set(db.prepare("SELECT file FROM export_packages WHERE deleted_at IS NULL").all().map((r) => r.file));
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const isPackage = FILE_RE.test(name);
      const isTmp = /\.zip\.tmp-\d+-\d+$/.test(name);
      if (!isPackage && !isTmp) continue;
      if (isPackage && live.has(name)) continue;
      let st;
      try { st = fs.statSync(full); } catch { continue; }
      // Verwaiste Pakete (Zeile gelöscht, etwa nach endgültigem Löschen des Kunden) sofort, halbe
      // Zwischendateien erst nach einer Stunde (ein laufender Export schreibt gerade hinein).
      if (isTmp && now - st.mtimeMs < CLEANUP_INTERVAL_MS) continue;
      try { fs.unlinkSync(full); removed += 1; } catch { /* nächster Lauf */ }
    }
  }
  return removed;
}

function scheduleExportCleanup(db, { env = process.env, log = console, intervalMs = CLEANUP_INTERVAL_MS } = {}) {
  const run = () => {
    const d = exportDirFrom(env);
    try {
      cleanupExports(db, d.dir || null, { log });
    } catch (err) {
      if (log && log.error) log.error("customers: Aufräumen der Export-Pakete fehlgeschlagen:", err && err.message);
    }
  };
  run();
  const timer = setInterval(run, intervalMs);
  if (timer.unref) timer.unref();
  return timer;
}

module.exports = {
  EXPORT_APPS, TTL_MS, FRESH_MS, FILE_RE, MAX_PACKAGE_BYTES, RECORD_KEEP_DAYS,
  exportDirFrom, buildExportPackage, fetchAppExport, cleanupExports, scheduleExportCleanup, packageOut, stamp,
};
