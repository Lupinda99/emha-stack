"use strict";
// P9 portal-eins: Dateien im Kundenportal (Spec 2026-10-01-spec-portal-eins.md, Baustein 3).
//
// share hat keine Datenbank -- die Portal-Felder liegen wie alles andere in den Freigabe-Metadaten
// (index.json, lib/store.js):
//   portalVisible    -- „Im Kundenportal anzeigen“ (nur Freigaben der Art „send“)
//   portalCustomerId -- central_id des Kunden, für den die Freigabe im Portal erscheint
//   portalInbox      -- vom Portal erzeugter Eingang „Datei an uns senden“ (Art „request“, je Kunde
//                       einer, kein öffentlicher Link: isPubliclyServable() in server.js sperrt ihn)
//
// Interne Portal-Routen unter /api/internal/portal/*, eingehängt in server.js VOR der App-Sperre:
// PORTAL_API_SECRET UND ein von customers signierter Kontext mit Abschnitt „files“. Der Kunde kommt
// ausschließlich aus dem Kontext, nie aus der Anfrage. Jede Form von „nicht berechtigt“: 404.
//
// Router mit eingespeisten Abhängigkeiten (Store, Verzeichnisse, Prüfungen, Benachrichtigung), damit
// er ohne den ganzen server.js (feste /data-Pfade, Intervalle) getestet werden kann.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const express = require("express");
const archiver = require("archiver");
const portalContext = require("@emha/stack-core/portal-context");
const serviceAuth = require("@emha/stack-core/service-auth");
const transfer = require("./transfer");
const { createRateLimiter } = require("./ratelimit");
const { sanitizeFilename, rejectReason: defaultRejectReason, BLOCKED_EXTENSIONS } = require("./uploads");

const SECTION = "files";
const MAX_PORTAL_UPLOAD_BYTES = 50 * 1024 * 1024;
const INBOX_TTL_MS = 30 * 24 * 3600e3;
const DOWNLOADS_PER_MINUTE = 10;
const OPAQUE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MIME_RE = /^[a-z0-9][a-z0-9.+-]{0,63}\/[a-z0-9][a-z0-9.+-]{0,63}$/i;

// --- Eingaben der Mitarbeiter-Oberfläche (ablehnend, vor dem Persistieren) -------------------------

// Anlegen: `portalVisible` nur als Wahrheitswert, nur für „send“, nur mit zugeordnetem Kunden (der
// central_id aus dem Vorschlagsfeld -- ein Freitext-Kunde trifft keinen Portal-Mandanten).
function portalCreateFields(body, { kind, customerCentralId }) {
  const b = body || {};
  if (b.portalVisible === undefined || b.portalVisible === false) return { value: { portalVisible: false, portalCustomerId: null } };
  if (b.portalVisible !== true) return { error: "„Im Kundenportal anzeigen“ muss ja oder nein sein." };
  if (kind !== "send") return { error: "Im Kundenportal lassen sich nur Freigaben zum Herunterladen anzeigen." };
  if (!customerCentralId) return { error: "Für das Kundenportal bitte einen Kunden aus dem Kundenstamm wählen." };
  return { value: { portalVisible: true, portalCustomerId: customerCentralId } };
}

// Ändern: `nextCustomerCentralId` ist die Zuordnung NACH diesem PATCH. Wechselt oder entfällt der
// Kunde, verschwindet die Freigabe aus dem Portal, außer der PATCH schaltet sie für den neuen Kunden
// ausdrücklich wieder ein -- nie still beim falschen Kunden sichtbar.
function portalPatchFields(entry, body, nextCustomerCentralId) {
  const b = body || {};
  let visible = !!entry.portalVisible;
  if (b.portalVisible !== undefined) {
    if (typeof b.portalVisible !== "boolean") return { error: "„Im Kundenportal anzeigen“ muss ja oder nein sein." };
    visible = b.portalVisible;
  } else if (visible && nextCustomerCentralId !== entry.portalCustomerId) {
    visible = false;
  }
  if (visible && entry.kind !== "send") return { error: "Im Kundenportal lassen sich nur Freigaben zum Herunterladen anzeigen." };
  if (visible && entry.portalInbox) return { error: "Der Eingang aus dem Kundenportal ist keine Freigabe zum Herunterladen." };
  if (visible && !nextCustomerCentralId) return { error: "Für das Kundenportal bitte einen Kunden aus dem Kundenstamm wählen." };
  return { value: { portalVisible: visible, portalCustomerId: visible ? nextCustomerCentralId : null } };
}

// --- Sicht des Portals -------------------------------------------------------------------------------

function isPortalShare(entry, customerId) {
  return !!entry && entry.kind === "send" && entry.portalVisible === true && !!customerId && entry.portalCustomerId === customerId && !entry.deletedAt && !entry.disabled;
}

function portalAvailability(entry, now = Date.now()) {
  if (entry.expiresAt <= now) return "expired";
  if (entry.maxDownloads && entry.downloadCount >= entry.maxDownloads) return "expired";
  if (!entry.files.length) return "expired";
  return "available";
}
const AVAILABILITY_LABELS = { available: "verfügbar", expired: "abgelaufen" };

// Felder-Whitelist: nie Token, Passwort, Ersteller, Protokoll, Speichername, Zuordnung zu Tickets.
function portalShareList(shares, customerId, now = Date.now()) {
  return shares
    .filter((s) => isPortalShare(s, customerId))
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((s) => {
      const status = portalAvailability(s, now);
      return {
        id: s.id,
        title: s.title,
        message: s.message || "",
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
        status,
        statusLabel: AVAILABILITY_LABELS[status],
        size: s.files.reduce((sum, f) => sum + f.size, 0),
        fileCount: s.files.length,
        files: s.files.map((f) => ({ id: f.id, name: f.filename, size: f.size })),
      };
    });
}

function findInbox(shares, customerId) {
  return shares.find((s) => s.portalInbox === true && s.portalCustomerId === customerId && !s.deletedAt) || null;
}

function newInbox({ customerId, customerName, now = Date.now() }) {
  const name = String(customerName || "").trim().slice(0, 150) || "Kunde";
  return {
    id: crypto.randomUUID(),
    kind: "request",
    // Kein öffentlicher Zugang (server.js isPubliclyServable sperrt portalInbox), der Token ist nur
    // da, weil jede Freigabe einen hat.
    token: crypto.randomBytes(24).toString("base64url"),
    title: sanitizeFilename(`Kundenportal-Eingang ${name}`),
    message: "Dateien, die der Kunde im Kundenportal über „Datei an uns senden“ geschickt hat.",
    createdBy: "Kundenportal",
    createdByEmail: "",
    createdByUsername: "",
    createdByName: "Kundenportal",
    createdAt: now,
    expiresAt: now + INBOX_TTL_MS,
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
    customerCentralId: customerId,
    customerName: name,
    ticketNumber: null,
    ticketUrl: null,
    portalInbox: true,
    portalVisible: false,
    portalCustomerId: customerId,
  };
}

// Was dieser Kontakt (Umfang „own“) bzw. der Kunde (Umfang „all“) schon geschickt hat.
function portalUploadsList(shares, customerId, { contactId, scope }) {
  const inbox = findInbox(shares, customerId);
  if (!inbox) return [];
  return inbox.files
    .filter((f) => scope === "all" || f.portalContactId === contactId)
    .sort((a, b) => b.uploadedAt - a.uploadedAt)
    .slice(0, 100)
    .map((f) => ({ name: f.filename, size: f.size, uploadedAt: f.uploadedAt, by: f.uploaderName || null }));
}

// Dateiname aus dem Kopf X-File-Name (vom Portal per encodeURIComponent als UTF-8 kodiert).
function decodeFileName(raw) {
  if (typeof raw !== "string" || !raw || raw.length > 1024) return "";
  let name;
  try {
    name = decodeURIComponent(raw);
  } catch {
    return "";
  }
  const clean = sanitizeFilename(name);
  return clean === "Datei" && !String(name).trim() ? "" : clean;
}

// Schreibt den Anfragerumpf nach `tmpPath`, bricht ab, sobald mehr als `limit` Bytes kommen.
function writeLimited(req, tmpPath, limit) {
  return new Promise((resolve, reject) => {
    const ws = fs.createWriteStream(tmpPath, { flags: "wx" });
    let written = 0;
    let failed = false;
    const fail = (err) => {
      if (failed) return;
      failed = true;
      req.unpipe(ws);
      ws.destroy();
      fs.unlink(tmpPath, () => {});
      reject(err);
    };
    req.on("data", (chunk) => {
      written += chunk.length;
      if (written > limit) {
        fail({ status: 413, message: "Die Datei ist größer als angekündigt oder erlaubt." });
        req.resume();
      }
    });
    req.on("aborted", () => fail({ status: 400, message: "Übertragung abgebrochen." }));
    req.on("error", () => fail({ status: 400, message: "Übertragung abgebrochen." }));
    ws.on("error", () => fail({ status: 500, message: "Schreibfehler." }));
    ws.on("finish", () => {
      if (!failed) resolve(written);
    });
    req.pipe(ws);
  });
}

function createPortalRouter({
  store,
  filesDir,
  tmpDir,
  apiSecret = () => process.env.PORTAL_API_SECRET || "",
  contextSecret = () => process.env.PORTAL_CONTEXT_SECRET || "",
  rejectReason = defaultRejectReason,
  hasRoom = () => true,
  customerName = async () => null,
  onDownload = () => {},
  onUpload = () => {},
  maxUploadBytes = MAX_PORTAL_UPLOAD_BYTES,
  now = () => Date.now(),
  downloadLimiter = createRateLimiter({ windowMs: 60e3, max: DOWNLOADS_PER_MINUTE }),
}) {
  const router = express.Router();
  const sweep = setInterval(() => downloadLimiter.sweep(), 5 * 60e3);
  if (typeof sweep.unref === "function") sweep.unref();

  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    // Seit Paket service-auth: Dienst-Token von portal, im Übergang PORTAL_API_SECRET (immer 404).
    if (!serviceAuth.authenticateService(req, { app: "share", allow: ["portal"], legacy: apiSecret() }).ok) return res.status(404).json({ error: "Nicht gefunden" });
    const ctx = portalContext.verify(req.header("X-Portal-Context"), contextSecret());
    if (!ctx || !portalContext.hasSection(ctx, SECTION)) return res.status(404).json({ error: "Nicht gefunden" });
    req.portalCtx = ctx;
    next();
  });
  router.param("id", (req, res, next, value) => (OPAQUE_ID_RE.test(value) ? next() : res.status(404).json({ error: "Nicht gefunden" })));

  // --- Liste ------------------------------------------------------------------------------------
  router.get("/shares", (req, res) => {
    res.json({ shares: portalShareList(store.loadIndex(), req.portalCtx.customerCentralId, now()) });
  });

  // --- Download (Stream, nie gepuffert; ZIP bei mehreren Dateien ohne ?file=) -----------------------
  router.get("/shares/:id/download", async (req, res) => {
    const ctx = req.portalCtx;
    if (downloadLimiter.hit(`portal:${ctx.contactCentralId}`).limited) {
      return res.status(429).json({ error: "Zu viele Downloads in kurzer Zeit. Bitte warten Sie einen Moment." });
    }
    const fileId = typeof req.query.file === "string" && OPAQUE_ID_RE.test(req.query.file) ? req.query.file : null;
    if (req.query.file !== undefined && !fileId) return res.status(404).json({ error: "Nicht gefunden" });
    let outcome = null;
    // Prüfung UND Zählung in einem Warteschlangenschritt (wie reserveDownload in server.js): zwei
    // gleichzeitige Abrufe einer Einmal-Freigabe kommen nie beide durch.
    const entry = await store.mutate((items) => {
      const target = items.find((s) => s.id === req.params.id);
      if (!isPortalShare(target, ctx.customerCentralId)) {
        outcome = 404;
        return store.UNCHANGED;
      }
      const files = fileId ? target.files.filter((f) => f.id === fileId) : target.files;
      if (!files.length) {
        outcome = 404;
        return store.UNCHANGED;
      }
      if (portalAvailability(target, now()) !== "available") {
        outcome = 410;
        return store.UNCHANGED;
      }
      const at = now();
      target.downloadCount += 1;
      target.lastDownloadAt = at;
      for (const f of files) {
        f.downloadCount = (f.downloadCount || 0) + 1;
        f.lastDownloadAt = at;
      }
      transfer.appendEvent(target, { type: "portal-download", ip: "", ua: "Kundenportal", by: ctx.name || "Kundenportal", ...(files.length === 1 ? { file: files[0].filename } : { count: files.length }) }, { now: at });
      return { ...target, files };
    });
    if (outcome === 410) return res.status(410).json({ error: "Diese Datei ist abgelaufen." });
    if (outcome === 404 || !entry) return res.status(404).json({ error: "Nicht gefunden" });
    try {
      onDownload(entry, ctx);
    } catch {
      // Benachrichtigung darf den Download nie verhindern.
    }
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Content-Security-Policy", "sandbox; default-src 'none'");
    if (entry.files.length === 1) {
      const f = entry.files[0];
      const p = path.join(filesDir, f.storedName);
      if (!fs.existsSync(p)) return res.status(410).json({ error: "Diese Datei ist abgelaufen." });
      res.set("Content-Type", "application/octet-stream");
      return res.download(p, f.filename);
    }
    res.attachment(`${entry.title}.zip`);
    res.set("Content-Type", "application/zip");
    const archive = archiver("zip", { store: true });
    archive.on("error", () => res.end());
    archive.pipe(res);
    const used = new Set();
    for (const f of entry.files) {
      const p = path.join(filesDir, f.storedName);
      if (!fs.existsSync(p)) continue;
      let name = f.filename;
      let n = 1;
      while (used.has(name)) name = `${f.filename} (${n++})`;
      used.add(name);
      archive.file(p, { name });
    }
    archive.finalize();
  });

  // --- „Datei an uns senden“ ------------------------------------------------------------------------
  router.get("/uploads", (req, res) => {
    const ctx = req.portalCtx;
    const shares = store.loadIndex();
    const inbox = findInbox(shares, ctx.customerCentralId);
    res.json({
      open: !inbox || !inbox.disabled,
      uploads: portalUploadsList(shares, ctx.customerCentralId, { contactId: ctx.contactCentralId, scope: ctx.scope }),
      limits: { maxBytes: maxUploadBytes, blockedExtensions: [...BLOCKED_EXTENSIONS].sort() },
    });
  });

  // Rumpf = Dateiinhalt (application/octet-stream), Name im Kopf X-File-Name. Dieselben Prüfungen wie
  // jeder öffentliche Upload (lib/uploads.js rejectReason: Endungen, Magic Bytes, ZIP-Inhalt).
  router.post("/uploads", async (req, res) => {
    const ctx = req.portalCtx;
    const len = Number(req.header("content-length"));
    if (!Number.isFinite(len) || len <= 0) return res.status(411).json({ error: "Bitte wählen Sie eine Datei aus (Länge fehlt)." });
    if (len > maxUploadBytes) return res.status(413).json({ error: `Die Datei ist zu groß (höchstens ${Math.round(maxUploadBytes / (1024 * 1024))} MB).` });
    const filename = decodeFileName(req.header("X-File-Name"));
    if (!filename) return res.status(400).json({ error: "Der Dateiname fehlt oder ist ungültig." });
    const inboxNow = findInbox(store.loadIndex(), ctx.customerCentralId);
    if (inboxNow && inboxNow.disabled) return res.status(409).json({ error: "Der Versand ist gerade nicht möglich. Bitte melden Sie sich über ein Ticket bei uns." });
    if (!hasRoom(len)) return res.status(507).json({ error: "Der Speicher ist gerade voll. Bitte versuchen Sie es später erneut." });
    const tmpPath = path.join(tmpDir, crypto.randomUUID());
    let written;
    try {
      written = await writeLimited(req, tmpPath, Math.min(len, maxUploadBytes));
    } catch (e) {
      return res.status(e.status || 500).json({ error: e.message || "Upload fehlgeschlagen." });
    }
    if (written !== len) {
      fs.unlink(tmpPath, () => {});
      return res.status(400).json({ error: "Die Übertragung war unvollständig. Bitte erneut versuchen." });
    }
    const reason = rejectReason(tmpPath, filename);
    if (reason) {
      fs.unlink(tmpPath, () => {});
      return res.status(400).json({ error: reason });
    }
    const storedName = crypto.randomUUID();
    fs.renameSync(tmpPath, path.join(filesDir, storedName));
    const declaredMime = String(req.header("content-type") || "").split(";")[0].trim();
    const at = now();
    const file = {
      id: crypto.randomUUID(),
      filename,
      storedName,
      size: written,
      mime: MIME_RE.test(declaredMime) && declaredMime !== "application/octet-stream" ? declaredMime.toLowerCase() : "application/octet-stream",
      uploadedAt: at,
      uploaderName: sanitizeFilename(ctx.name || "Kundenportal"),
      portalContactId: ctx.contactCentralId,
      downloadCount: 0,
      lastDownloadAt: null,
      seenAt: null,
    };
    const name = await customerName(ctx.customerCentralId).catch(() => null);
    const outcome = await store.mutate((items) => {
      let inbox = findInbox(items, ctx.customerCentralId);
      if (inbox && inbox.disabled) return { status: 409 };
      if (!inbox) {
        inbox = newInbox({ customerId: ctx.customerCentralId, customerName: name, now: at });
        items.push(inbox);
      }
      inbox.files.push(file);
      // Gleitende Frist: ein genutzter Eingang läuft nie ab, ein ungenutzter fällt nach 30 Tagen auf
      // „abgelaufen“ und wird vom üblichen Aufräumlauf 30 Tage später entfernt (Handbuch).
      inbox.expiresAt = Math.max(inbox.expiresAt, at + INBOX_TTL_MS);
      transfer.appendEvent(inbox, { type: "portal-upload", ip: "", ua: "Kundenportal", file: file.filename, by: file.uploaderName }, { now: at });
      return { status: 201, inbox: { ...inbox } };
    });
    if (outcome.status !== 201) {
      fs.unlink(path.join(filesDir, storedName), () => {});
      return res.status(409).json({ error: "Der Versand ist gerade nicht möglich. Bitte melden Sie sich über ein Ticket bei uns." });
    }
    try {
      onUpload(outcome.inbox, file, ctx);
    } catch {
      // Benachrichtigung darf den Eingang nie verhindern.
    }
    res.status(201).json({ ok: true, file: { name: file.filename, size: file.size, uploadedAt: file.uploadedAt } });
  });

  router.use((req, res) => res.status(404).json({ error: "Nicht gefunden" }));
  return router;
}

module.exports = {
  SECTION,
  MAX_PORTAL_UPLOAD_BYTES,
  INBOX_TTL_MS,
  DOWNLOADS_PER_MINUTE,
  portalCreateFields,
  portalPatchFields,
  isPortalShare,
  portalAvailability,
  portalShareList,
  portalUploadsList,
  findInbox,
  newInbox,
  decodeFileName,
  createPortalRouter,
};
