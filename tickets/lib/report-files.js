// Ablage der freigegebenen Monatsberichte als Dateien statt als BLOB in tickets.sqlite (Paket H1
// „Härtung klein“ 2026-10-02, Punkt 4).
//
// Bis Migration 55 lag jede Portal-Fassung (portal_reports.pdf) in der SQLite-Datei — sie wuchs mit
// jedem Monat und jedem Kunden, jede Sicherung schleppte alles mit. Jetzt: Datei unter
// TICKETS_REPORTS_DIR (Vorgabe <TICKETS_DATA_DIR>/reports = /data/reports, eigenes Volume
// tickets_reports im Backup-Umfang), in der Zeile nur file_path. Der Dateiname ist die zufällige
// portal_ref plus „.pdf“ — vom Server erzeugt, nie aus einer Anfrage, und beim Lesen noch einmal
// gegen ein festes Muster und das Verzeichnis geprüft (kein Traversal).
//
// moveBlobs() ist der Datenschritt zu Migration 55: beim Start verschiebt er vorhandene BLOBs in
// Dateien (Datei schreiben, gegenlesen, erst dann pdf = NULL) — mehrfach ausführbar, ein Fehler
// lässt den BLOB stehen und versucht es beim nächsten Start erneut. sweepOrphans() räumt Dateien
// ohne Zeile ab (z. B. nach dem endgültigen Löschen eines Kunden, ON DELETE CASCADE).
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const NAME_RE = /^[A-Za-z0-9_-]{16,64}\.pdf$/;
const TMP_RE = /\.pdf\.tmp-\d+-[0-9a-f]+$/;
const TMP_MAX_AGE_MS = 60 * 60 * 1000;

function reportsDir(env = process.env) {
  const configured = String(env.TICKETS_REPORTS_DIR || "").trim();
  if (configured) return configured;
  return path.join(env.TICKETS_DATA_DIR || "/data", "reports");
}

// portal_ref → Dateiname. Nur der Zeichenvorrat einer portal_ref (base64url), sonst null.
function fileNameFor(ref) {
  const name = `${String(ref || "")}.pdf`;
  return NAME_RE.test(name) ? name : null;
}

// Voller Pfad nur für einen gültigen Namen, der im Verzeichnis bleibt; sonst null.
function safePath(dir, name) {
  if (!NAME_RE.test(String(name || ""))) return null;
  const root = path.resolve(dir);
  const full = path.resolve(root, name);
  return path.dirname(full) === root ? full : null;
}

// Atomar schreiben: Zwischendatei im selben Verzeichnis, dann umbenennen. Wirft bei Fehlern.
function writeReport(dir, name, buffer) {
  const full = safePath(dir, name);
  if (!full) throw new Error("Ungültiger Dateiname für einen Bericht.");
  fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
  const tmp = `${full}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  try {
    fs.writeFileSync(tmp, buffer, { mode: 0o640 });
    fs.renameSync(tmp, full);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* nicht angelegt */ }
    throw err;
  }
  return name;
}

// Inhalt oder null (ungültiger Name, Datei fehlt).
function readReport(dir, name) {
  const full = safePath(dir, name);
  if (!full) return null;
  try {
    return fs.readFileSync(full);
  } catch (err) {
    if (err && (err.code === "ENOENT" || err.code === "EISDIR")) return null;
    throw err;
  }
}

function removeReport(dir, name) {
  const full = safePath(dir, name);
  if (!full) return false;
  try {
    fs.unlinkSync(full);
    return true;
  } catch {
    return false;
  }
}

// Datenschritt zu Migration 55: BLOBs → Dateien. Liefert { moved, failed }.
function moveBlobs(db, { dir = reportsDir(), log = console, limit = 500 } = {}) {
  const rows = db.prepare("SELECT id, portal_ref FROM portal_reports WHERE pdf IS NOT NULL AND file_path IS NULL ORDER BY id LIMIT ?").all(limit);
  const blobOf = db.prepare("SELECT pdf FROM portal_reports WHERE id = ?");
  const done = db.prepare("UPDATE portal_reports SET file_path = ?, pdf = NULL WHERE id = ? AND pdf IS NOT NULL AND file_path IS NULL");
  let moved = 0;
  let failed = 0;
  let lastError = null;
  for (const r of rows) {
    const name = fileNameFor(r.portal_ref);
    if (!name) { failed++; lastError = "ungültige Kennung"; continue; }
    try {
      const pdf = blobOf.get(r.id).pdf;
      writeReport(dir, name, pdf);
      const back = readReport(dir, name);
      if (!back || !back.equals(Buffer.from(pdf))) throw new Error("Gegenlesen fehlgeschlagen");
      done.run(name, r.id);
      moved++;
    } catch (err) {
      failed++;
      lastError = (err && err.code) || (err && err.message) || "unbekannt";
    }
  }
  if (failed && log && log.error) log.error(`tickets: ${failed} Monatsbericht(e) noch in der Datenbank (Ablage ${dir}: ${lastError}) — nächster Versuch beim nächsten Start`);
  return { moved, failed };
}

// Dateien ohne Zeile entfernen (endgültig gelöschter Kunde, abgebrochene Freigabe), halbe
// Zwischendateien erst nach einer Stunde. Liefert die Zahl entfernter Dateien.
function sweepOrphans(db, { dir = reportsDir(), now = Date.now() } = {}) {
  if (!fs.existsSync(dir)) return 0;
  const live = new Set(db.prepare("SELECT file_path FROM portal_reports WHERE file_path IS NOT NULL").all().map((r) => r.file_path));
  let removed = 0;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (NAME_RE.test(name)) {
      if (live.has(name)) continue;
    } else if (TMP_RE.test(name)) {
      let st;
      try { st = fs.statSync(full); } catch { continue; }
      if (now - st.mtimeMs < TMP_MAX_AGE_MS) continue;
    } else {
      continue; // fremde Dateien bleiben
    }
    try { fs.unlinkSync(full); removed++; } catch { /* nächster Lauf */ }
  }
  return removed;
}

module.exports = { NAME_RE, reportsDir, fileNameFor, safePath, writeReport, readReport, removeReport, moveBlobs, sweepOrphans };
