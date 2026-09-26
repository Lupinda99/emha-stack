'use strict';
// Protokoll der Verwaltungsaktionen (Re-Audit R4/S4): wer hat wann eine Kundenwebsite angelegt,
// veröffentlicht, zurückgerollt, in den Papierkorb gelegt, wiederhergestellt oder endgültig
// gelöscht. JSONL neben der Registry (eine Zeile je Aktion, appendFileSync ist für einzelne kurze
// Zeilen atomar genug); über LOG_MAX_BYTES wird einmal nach audit.jsonl.1 rotiert.
const fs = require('fs');
const path = require('path');

const LOG_FILE = 'audit.jsonl';
const LOG_MAX_BYTES = 2 * 1024 * 1024;

function logPath(dataDir) {
  return path.join(dataDir, LOG_FILE);
}

// Wirft nie: ein Protokollfehler darf die eigentliche Aktion nicht scheitern lassen.
function appendLog(dataDir, { action, slug, by, detail }, now = Date.now()) {
  const line = JSON.stringify({
    ts: new Date(now).toISOString(),
    action,
    slug: slug || null,
    by: by || null,
    detail: detail || null,
  });
  try {
    const file = logPath(dataDir);
    try {
      if (fs.statSync(file).size > LOG_MAX_BYTES) fs.renameSync(file, `${file}.1`);
    } catch { /* noch keine Datei */ }
    fs.appendFileSync(file, line + '\n');
  } catch (err) {
    console.error('sites-admin: Protokoll nicht geschrieben', action, slug, err.code || err.message);
  }
}

function readLog(dataDir, { slug, limit = 200 } = {}) {
  let raw = '';
  try {
    raw = fs.readFileSync(logPath(dataDir), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const out = [];
  const lines = raw.split('\n');
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    if (!lines[i]) continue;
    let rec;
    try {
      rec = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (slug && rec.slug !== slug) continue;
    out.push(rec);
  }
  return out;
}

module.exports = { appendLog, readLog, LOG_FILE };
