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

// Review Welle 2: weil die angekündigte Größe reserviert wird, könnte ein anonymer Anfrage-Link
// Sitzungen bis zur Gesamtgrenze ankündigen, nie etwas senden und damit 24 Stunden lang alle
// Uploads sperren. Sitzungen ohne Fortschritt verfallen deshalb nach `idleMs` (Vorgabe 30 min),
// alle nach `maxAgeMs`. Entfernt sie aus der Map und gibt sie zurück (Aufrufer löscht tmpPath).
function expireSessions(pendingUploads, { now = Date.now(), idleMs = 30 * 60e3, maxAgeMs = 24 * 3600e3 } = {}) {
  const removed = [];
  for (const [id, u] of pendingUploads) {
    if (u.busy) continue;
    const idle = now - (u.lastProgressAt || u.createdAt) > idleMs;
    if (idle || now - u.createdAt > maxAgeMs) {
      pendingUploads.delete(id);
      removed.push(u);
    }
  }
  return removed;
}

// Restplatz einer Datei-Anfrage. Offene Sitzungen derselben Anfrage zählen mit, sonst konnte ein
// Kunde mit vielen parallel gestarteten Uploads `maxFiles`/`maxTotalSize` beliebig überschreiten
// (die Prüfung sah nur fertige Dateien). `exceptUploadId` nimmt beim Abschluss die eigene Sitzung aus.
// Ohne eigenes maxTotalSize deckelt `pendingCap` die gleichzeitig reservierten Bytes EINES Links,
// damit ein einzelner anonymer Link nie den ganzen Gesamtspeicher blockieren kann.
function requestRoomLeft(entry, pendingUploads, { maxTotal, exceptUploadId, pendingCap = Infinity } = {}) {
  const usedFiles = entry.files.length + pendingCount(pendingUploads, entry.id, exceptUploadId);
  const pendingBytes = reservedBytes(pendingUploads, { shareId: entry.id, exceptUploadId });
  const usedBytes = entry.files.reduce((s, f) => s + f.size, 0) + pendingBytes;
  return {
    filesLeft: entry.maxFiles ? Math.max(0, entry.maxFiles - usedFiles) : Infinity,
    bytesLeft: entry.maxTotalSize ? Math.max(0, entry.maxTotalSize - usedBytes) : Math.max(0, Math.min(maxTotal, pendingCap - pendingBytes)),
  };
}

// Gesamtkontingent und Mindest-Freiplatz des Hosts, unabhängig vom einzelnen Link. `usedBytes` =
// aktive Freigaben + reservierte Sitzungen. `alreadyOnDisk`: die Bytes liegen schon auf derselben
// Platte (No-JS-Upload, multer hat nach tmp/ geschrieben) — dann zählt der Freiplatz so, wie er
// jetzt ist, statt sie ein zweites Mal abzuziehen. Vorher prüfte der No-JS-Upload nur den Restplatz
// des Links und füllte so das Volume über Kontingent und Mindestplatz hinaus (Audit F9, 2026-12-02).
function globalRoomOk({ usedBytes, addBytes, maxTotal, freeBytes, minFree, alreadyOnDisk = false }) {
  if (usedBytes + addBytes > maxTotal) return false;
  return alreadyOnDisk ? freeBytes >= minFree : addBytes <= freeBytes - minFree;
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
    // Erst auf 8 Gruppen expandieren: in "2001:db8::1" stehen vor "::" nur zwei Gruppen, die
    // dritte ist 0 — ohne Expansion wurde das /48 aus zu wenigen bzw. falschen Gruppen gebildet.
    const halves = raw.split("::");
    if (halves.length > 2) return "";
    const head = halves[0] ? halves[0].split(":") : [];
    const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
    const groups = halves.length === 2 ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail] : head;
    if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return "";
    return groups.slice(0, 3).map((g) => parseInt(g, 16).toString(16)).join(":") + "::/48";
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

module.exports = { reservedBytes, expireSessions, requestRoomLeft, globalRoomOk, previewType, truncateIp, uaFamily, appendEvent, sweepTmpDir, MAX_EVENTS };
