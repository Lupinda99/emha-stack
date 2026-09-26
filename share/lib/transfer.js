"use strict";
// Reine Helfer für Upload-Kontingente, Vorschau, Protokoll und Temp-Aufräumen (Härtung Welle 2,
// 2026-09-26). Kein Express, kein Index-Zugriff — server.js reicht die Daten herein, damit jede
// Regel hier ohne laufenden Server getestet werden kann (test/unit/transfer.test.js).
const fs = require("fs");
const path = require("path");
const { sniffImage } = require("./uploads");

// --- Kontingente ------------------------------------------------------------------------------
// Laufende Chunk-Sitzungen zählen mit ihrer ANGEKÜNDIGTEN Größe, nicht mit dem bisher Empfangenen:
// sonst passierten beliebig viele gleichzeitig gestartete 10-GB-Sitzungen die Speicherprüfung
// (jede stand bei 0 Byte) und füllten danach gemeinsam die Platte.
function reservedBytes(pendingUploads, { shareId, exceptUploadId } = {}) {
  let sum = 0;
  for (const [id, u] of pendingUploads) {
    if (id === exceptUploadId) continue;
    if (shareId && u.shareId !== shareId) continue;
    sum += u.declaredSize;
  }
  return sum;
}

function pendingCount(pendingUploads, shareId, exceptUploadId) {
  let n = 0;
  for (const [id, u] of pendingUploads) if (u.shareId === shareId && id !== exceptUploadId) n++;
  return n;
}

// Restplatz einer Datei-Anfrage. Offene Sitzungen derselben Anfrage zählen mit, sonst konnte ein
// Kunde mit vielen parallel gestarteten Uploads `maxFiles`/`maxTotalSize` beliebig überschreiten
// (die Prüfung sah nur fertige Dateien). `exceptUploadId` nimmt beim Abschluss die eigene Sitzung aus.
function requestRoomLeft(entry, pendingUploads, { maxTotal, exceptUploadId } = {}) {
  const usedFiles = entry.files.length + pendingCount(pendingUploads, entry.id, exceptUploadId);
  const usedBytes = entry.files.reduce((s, f) => s + f.size, 0) + reservedBytes(pendingUploads, { shareId: entry.id, exceptUploadId });
  return {
    filesLeft: entry.maxFiles ? Math.max(0, entry.maxFiles - usedFiles) : Infinity,
    bytesLeft: entry.maxTotalSize ? Math.max(0, entry.maxTotalSize - usedBytes) : maxTotal,
  };
}

// --- Vorschau ---------------------------------------------------------------------------------
// Der gespeicherte MIME-Typ stammt vom Client (Upload-Formular bzw. Chunk-Init) und ist damit frei
// wählbar. Inline ausgeliefert wird deshalb nur, was die Kopfbytes bestätigen: Bilder über
// sniffImage, PDF über "%PDF-". Text geht immer als text/plain. Alles andere: keine Vorschau.
function previewType(declaredMime, head) {
  const mime = declaredMime || "";
  if (/^text\//.test(mime)) return "text/plain; charset=utf-8";
  if (/^image\/(png|jpeg|gif|webp)$/.test(mime)) {
    const sniffed = sniffImage(head);
    return sniffed ? sniffed.mime : null;
  }
  if (mime === "application/pdf") return head.subarray(0, 5).toString("latin1") === "%PDF-" ? "application/pdf" : null;
  return null;
}

// --- Protokoll --------------------------------------------------------------------------------
const MAX_EVENTS = 200;

// IP gekürzt (Datenschutz): IPv4 auf /24, IPv6 auf /48. Reicht für "aus dem Firmennetz des
// Kunden oder von woanders", identifiziert aber keinen einzelnen Anschluss.
function truncateIp(ip) {
  const raw = String(ip || "").replace(/^::ffff:/, "");
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(raw)) return raw.split(".").slice(0, 3).join(".") + ".0/24";
  if (raw.includes(":")) {
    const parts = raw.split("::")[0].split(":").filter(Boolean).slice(0, 3);
    return parts.length ? parts.join(":") + "::/48" : "";
  }
  return "";
}

function uaFamily(ua) {
  const s = String(ua || "");
  if (/Edg\//.test(s)) return "Edge";
  if (/Firefox\//.test(s)) return "Firefox";
  if (/Chrome\//.test(s)) return "Chrome";
  if (/Safari\//.test(s)) return "Safari";
  if (/curl|wget|python|Go-http|node/i.test(s)) return "Skript";
  return s ? "Sonstige" : "";
}

// Hängt ein Ereignis an und kappt auf die letzten MAX_EVENTS. `event.file` ist der Anzeigename.
function appendEvent(entry, event, { now = Date.now(), max = MAX_EVENTS } = {}) {
  if (!Array.isArray(entry.events)) entry.events = [];
  entry.events.push({ at: now, ...event });
  if (entry.events.length > max) entry.events.splice(0, entry.events.length - max);
}

// --- Temp-Verzeichnis -------------------------------------------------------------------------
// Chunk-Sitzungen leben nur im Speicher: nach einem Neustart blieben ihre Teildateien (und
// abgebrochene Multipart-Uploads) für immer in tmp/ liegen. Entfernt alles, was keiner aktiven
// Sitzung gehört und älter als `minAgeMs` ist (beim Start 0: dann gehört nichts mehr jemandem).
function sweepTmpDir(dir, activePaths, { minAgeMs = 0, now = Date.now() } = {}) {
  let removed = 0;
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    const p = path.join(dir, name);
    if (activePaths.has(p)) continue;
    try {
      const st = fs.statSync(p);
      if (!st.isFile() || now - st.mtimeMs < minAgeMs) continue;
      fs.unlinkSync(p);
      removed++;
    } catch {
      // parallel entfernt oder nicht lesbar — nächster Lauf
    }
  }
  return removed;
}

module.exports = { reservedBytes, requestRoomLeft, previewType, truncateIp, uaFamily, appendEvent, sweepTmpDir, MAX_EVENTS };
