require("@emha/stack-core/log-scrub").install(); // Log-Wächter vor allem anderen (docs/betrieb/secrets.md)
// labels.emha.app — printable QR/barcode asset-label generator. Stateless per request, like
// convert: nothing uploaded or generated here is kept beyond the response — mit EINER bewussten
// Ausnahme, dem Druckprotokoll (lib/printLog.js, Tiefe-Audit A7/S4 "Druckprotokoll je Kunde"): es
// merkt sich WER WANN WAS (Typ + Anzahl + ein kurzer Beispielwert) gedruckt hat, nie den vollen
// Etiketteninhalt.
// Eigenes Kundenstamm-Geheimnis dieses Dienstes (Härtung 2026-09-26): muss vor allen anderen
// Modulen laufen, damit jeder fetch() an customers umgestempelt wird (lib/customers-caller.js).
require("@emha/stack-core/customers-caller").install({ app: "labels" });
// Dienst-Tokens (Paket service-auth 2026-10-01); labels nimmt nur den Aktionskatalog als
// Dienstaufruf an (vom Kundenstamm, siehe /api/internal/assistant-catalog unten).
const serviceAuth = require("@emha/stack-core/service-auth");
const express = require("express");
const crypto = require("crypto");
const path = require("path");
const multer = require("multer");
const QRCode = require("qrcode");
const PDFDocument = require("pdfkit");
const { parseCsvRows } = require("./lib/csvImport");
const { buildEntries, buildTextEntries, buildCableEntries, displayValue } = require("./lib/labelEntries");
const { buildPatchPorts } = require("./lib/patchStrip");
const { isValidForSymbology, generateBarcodeBuffer } = require("./lib/barcode");
const { validateLogo } = require("./lib/logo");
const { createTemplateStore } = require("./lib/templates");
const { createPrintLog } = require("./lib/printLog");
const { createCustomersProxy } = require("./lib/customers-proxy");
const { createDokuProxy, mayUseDoku } = require("./lib/doku-proxy");
const { TRASH_MESSAGE, isTrashed, withoutTrashed, forList } = require("./lib/customer-trash");
const { rasterizePdfToPngs } = require("./lib/rasterize");
const { buildZplDocument } = require("./lib/zpl");
const archiver = require("archiver");
const { ALL_FORMATS, getFormat, mmToPt } = require("./lib/formats");
const { RULES: PERM_RULES, guard: perms } = require("./lib/permissions");
const { headerUtf8, appLock } = require("@emha/stack-core/http");
const {
  renderQrCell,
  renderTextCell,
  renderCable,
  renderSheetPdf,
  renderSinglePdf,
  renderTapePdf,
  renderPatchStripPdf,
  fitPatchLabels,
  measureTapeLengthMm,
  measureTextLengthMm,
  measureCableLengthMm,
} = require("./lib/pdfRender");

const QR_TYPES = ["text", "wifi", "url", "vcard", "asset", "serial"];
const TEXT_TYPES = ["device", "socket", "shelf"];

const templateStore = createTemplateStore(process.env.TEMPLATES_FILE || "/data/templates.json");
const printLog = createPrintLog(process.env.PRINT_LOG_FILE || "/data/print-log.json");

const app = express();

// Pfad-Wächter: /API/… und prozentkodierte Buchstaben/Ziffern im Pfad abweisen (stack-core/http.js).

app.use(require("@emha/stack-core/http").apiPathGuard());

// CSRF-Sperre (Audit-Nachprüfung 2026-12-02, B4/B5): das SSO-Cookie gilt für die ganze Basisdomain,

// eine Kundenseite unter *.sites.<domain> ist „same-site“ und könnte sonst schreibende Anfragen mit

// dem Cookie eines Mitarbeiters auslösen. Dienst-Aufrufe ohne Browser-Kopfzeilen gehen durch.

app.use(require("@emha/stack-core/same-origin").sameOriginGuard);

// Express 4's router does not catch a promise rejected inside an async handler — left alone, such a
// request just hangs forever with no response ever sent, and the process-wide unhandledRejection net
// below only keeps the *process* alive, it does nothing for the *request*. Wrapping the route
// methods here, once and before any route is registered, forwards every async rejection to the
// central error middleware at the bottom of this file instead (same pattern as doku).
["get", "post", "put", "patch", "delete"].forEach((method) => {
  const original = app[method].bind(app);
  app[method] = (routePath, ...handlers) => {
    const wrapped = handlers.map((h) =>
      typeof h === "function" && h.length < 4
        ? (req, res, next) => Promise.resolve(h(req, res, next)).catch(next)
        : h
    );
    return original(routePath, ...wrapped);
  };
});

// Vorlagen-IDs sind crypto.randomUUID() (lib/templates.js) — das einzige :id in dieser Datei.
// Alles, was nicht wie eine UUID aussieht, wird vor dem Handler mit 400 abgewiesen.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
app.param("id", (req, res, next, value) => {
  if (!UUID_RE.test(String(value))) return res.status(400).json({ error: "Ungültige Vorlagen-ID" });
  next();
});

app.get("/healthz", (req, res) => res.status(200).send("ok"));

// Aktionskatalog für den Assistenten (Paket P5): customers sammelt die Kataloge aller Apps ein
// (Fan-out-Muster der übrigen Apps) — deshalb VOR der Sperre unten, die nur Caddys Geheimnis kennt.
// Seit Paket service-auth: Dienst-Token nur vom Kundenstamm (allow). Jede andere Anfrage bekommt 404.
// Der Katalog enthält nur Übergabe-Ziele (Titel, Felder, Pfad), keine Daten und keine Geheimnisse.
const ASSISTANT_CATALOG = require("./lib/assistant-catalog");
app.get(
  "/api/internal/assistant-catalog",
  serviceAuth.serviceAuth({ app: "labels", allow: ["customers"], rejectStatus: 404 }),
  (req, res) => res.json({ app: ASSISTANT_CATALOG.APP, actions: ASSISTANT_CATALOG.ACTIONS })
);

// App-Sperre (Caddy → labels): dauerhaft das Geheimnis INTERNAL_SECRET, kein Dienst-Token.
const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
app.use(appLock(INTERNAL_SECRET));
app.set("trust proxy", true);
// 1 MB statt der Voreinstellung 100 kB: ein Vorlagen-Export mit Logo (bis 500 kB, base64 ~670 kB)
// liess sich sonst nicht wieder importieren (413).
app.use(express.json({ limit: "1mb" }));
// HTML nie aus dem Cache: sonst laufen nach einem Deploy bis zu 5 min alte Seite + neue Skripte.
app.use(express.static(path.join(__dirname, "public"), { maxAge: "5m", setHeaders: (res, filePath) => { if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache"); } }));

// Rechte aus den Rollen der Einstellungen (lib/permissions.js, Re-Audit R4 Paket labels-1) — vor
// den Routen der Oberfläche; fail-closed: ohne Auskunft von settings (nach Cache) 503.
app.use("/api", perms.middleware(PERM_RULES));
// Kundenkreis (Spec 2026-12-07, 4.5): Konten mit eingeschränktem Kundenkreis bekommen auf /api/* 403, weil diese App noch nicht nach Kunden filtert. Ohne Wirkung bei SCOPE_ENFORCE=off (Vorgabe).
app.use(require("@emha/stack-core/stack-scope").scopeLock({ app: "labels", isAdmin: (req) => headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean).includes("admins"), username: (req) => headerUtf8(req, "X-Authentik-Username") }));

app.get("/api/me", async (req, res) => {
  const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
  res.json({
    name: headerUtf8(req, "X-Authentik-Name"),
    email: headerUtf8(req, "X-Authentik-Email"),
    isAdmin: groups.includes("admins"),
    ...(await perms.summary(req)),
  });
});

// --- Zentraler Kundenstamm (Variante B, docs/superpowers/specs/2026-09-21-kundenstamm-design.md) ---
// Kein lokaler Cache, keine Kopie der customers-sync.js-Bibliothek: nur ein Server-Proxy für die
// Kunden-Combobox der Vorlagen. Ohne Dienst-Schlüssel läuft labels unverändert weiter
// (Freitext im Kundenfeld), siehe lib/customers-proxy.js.
const customersProxy = createCustomersProxy({
  app: "labels",
  baseUrl: process.env.CUSTOMERS_URL || "http://customers:3000",
});

app.get("/api/customers", async (req, res) => {
  res.json(await customersProxy.list());
});

// --- "Aus doku übernehmen" (Paket C, docs/plans/2026-09-24-ausbau-playbook.md) --------------
// Serverseitiger Proxy zu doku (lib/doku-proxy.js), derselbe Weg wie der Kundenstamm-Proxy
// oben (Dienst-Token) — doku sichert seinen Cockpit-Endpunkt per Allowlist. labels bleibt zustandslos: nichts von dem, was hier ankommt, wird gespeichert, nur an
// den Browser weitergereicht, der es in Etikettenzeilen umsetzt.
const dokuProxy = createDokuProxy({
  baseUrl: process.env.DOKU_URL || "http://doku:3000",
});

app.get("/api/doku/devices", async (req, res) => {
  const centralId = String(req.query.customerId || "").trim();
  if (!centralId) return res.status(400).json({ error: "customerId fehlt" });
  if (!mayUseDoku(headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean))) {
    return res.json({ devices: [], available: false, noAccess: true });
  }
  res.json(await dokuProxy.devices(centralId));
});

// Kabel, Dosen und Patchfelder eines Kunden für die Etiketten (lib/doku-proxy.js cabling): dieselbe
// Rechteprüfung wie bei den Geräten, dieselben Antwortarten (noAccess, available, notFound).
app.get("/api/doku/cabling", async (req, res) => {
  const centralId = String(req.query.customerId || "").trim();
  if (!centralId) return res.status(400).json({ error: "customerId fehlt" });
  if (!mayUseDoku(headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean))) {
    return res.json({ racks: [], cables: [], outlets: [], panels: [], available: false, noAccess: true });
  }
  res.json(await dokuProxy.cabling(centralId));
});

// Just the fields the format picker needs to render itself — the full geometry (margins, pitch)
// stays server-side, the client only ever passes a formatId back.
app.get("/api/formats", (req, res) => {
  res.json(
    ALL_FORMATS.map((f) => ({
      id: f.id,
      brand: f.brand,
      name: f.name,
      kind: f.kind,
      note: f.note || null,
      approximate: !!f.approximate,
    }))
  );
});

const BARCODE_TYPES = ["code128", "code39", "ean13", "datamatrix"];

// Builds the validated {title, subtitle, qrContent} entries and attaches the actual code image
// (`codeBuffer`) — either a QR (the default) or one of the barcode symbologies. A barcode entry
// whose content doesn't fit the chosen symbology (e.g. non-numeric text picked for EAN-13) is
// dropped rather than failing the whole batch, same as any other per-row validation here.
async function codeEntriesWithBuffers(type, rawEntries, codeType) {
  const entries = buildEntries(type, rawEntries);
  if (BARCODE_TYPES.includes(codeType)) {
    const valid = [];
    let extraSkipped = 0;
    for (const e of entries) {
      if (!isValidForSymbology(codeType, e.qrContent)) {
        extraSkipped++;
        continue;
      }
      e.codeBuffer = await generateBarcodeBuffer(codeType, e.qrContent);
      valid.push(e);
    }
    // A7-Audit: eine fürs Format ungeeignete Zeile (z. B. Text bei EAN-13) fiel bisher lautlos
    // heraus — jetzt zählt sie zu .skipped, genau wie eine ungültige Zeile in buildEntries().
    valid.totalRows = entries.totalRows;
    valid.truncated = entries.truncated;
    valid.skipped = entries.skipped + extraSkipped;
    return valid;
  }
  for (const e of entries) {
    e.codeBuffer = await QRCode.toBuffer(e.qrContent, { margin: 1, width: 300 });
  }
  return entries;
}

// Clamp so a stray large value can't push labels off a real sheet — 5mm covers any printer's
// actual feed tolerance many times over, this is just a safety bound, not a normal-use limit.
function clampOffsetMm(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-5, Math.min(5, n));
}

// Shared by /api/labels/pdf and /api/labels/export: validates entries for the request's type and
// builds the renderItem/measureLengthMm closures those routes' rendering engines need. Throws an
// Error with `.status` set for anything that should become an HTTP error response.
async function resolveEntriesAndRenderer(req, format) {
  const offsetX = mmToPt(clampOffsetMm(req.body.offsetXMm));
  const offsetY = mmToPt(clampOffsetMm(req.body.offsetYMm));

  // Logo comes from a saved template (fetched server-side by id) rather than being re-uploaded on
  // every generate call — keeps the request body small and lets the user tweak rows/format after
  // loading a template without having to re-attach the logo file.
  let logoBuffer = null;
  if (req.body.templateId) {
    const tpl = templateStore.get(req.body.templateId);
    // Vorlage eines Kunden im zentralen Papierkorb: ihr Logo wird nicht mehr ausgegeben.
    if (tpl && isTrashed(tpl, await customersProxy.trashedIds())) {
      const err = new Error(TRASH_MESSAGE);
      err.status = 404;
      throw err;
    }
    if (tpl && tpl.logoBase64) logoBuffer = Buffer.from(tpl.logoBase64, "base64");
  }
  const renderOpts = { blackWhite: !!req.body.blackWhite, logoBuffer };

  const type = req.body.type;
  if (type === "cable") {
    if (format.kind !== "tape") {
      const err = new Error("Kabel-Etiketten benötigen ein Endlosband-Format");
      err.status = 400;
      throw err;
    }
    // Stück je Kabel (1 oder 2 = beide Enden) und "nur die Nummer" gelten für den ganzen Druck.
    const entries = buildCableEntries(req.body.entries, { copies: req.body.cableCopies, onlyNumber: req.body.cableOnlyNumber === true });
    return {
      entries,
      renderItem: (d, x, y, w, h, item) => renderCable(d, x, y, w, h, item, renderOpts),
      measureLengthMm: (measureDoc, item) => measureCableLengthMm(measureDoc, item, format.tapeWidth),
    };
  }
  if (TEXT_TYPES.includes(type)) {
    const entries = buildTextEntries(type, req.body.entries);
    return {
      entries,
      renderItem: (d, x, y, w, h, item) => renderTextCell(d, x, y, w, h, item.lines, renderOpts),
      measureLengthMm: (measureDoc, item) => measureTextLengthMm(measureDoc, item.lines, format.tapeWidth),
    };
  }
  const resolvedType = QR_TYPES.includes(type) ? type : "text";
  let entries;
  try {
    entries = await codeEntriesWithBuffers(resolvedType, req.body.entries, req.body.codeType);
  } catch (err) {
    err.status = 400;
    err.message = "Code konnte nicht erzeugt werden: " + err.message;
    throw err;
  }
  return {
    entries,
    renderItem: (d, x, y, w, h, item) => renderQrCell(d, x + offsetX, y + offsetY, w, h, item, renderOpts),
    measureLengthMm: (measureDoc, item) => measureTapeLengthMm(measureDoc, item, format.tapeWidth),
  };
}

function buildLabelDoc(format, entries, renderItem, measureLengthMm) {
  if (format.kind === "sheet") return renderSheetPdf(format, entries, renderItem);
  if (format.kind === "single") return renderSinglePdf(format, entries, renderItem);
  // Measuring text width doesn't need the actual output document — a throwaway one avoids the
  // chicken-and-egg problem of needing `doc` (for measurement) before renderTapePdf returns it.
  const measureDoc = new PDFDocument();
  return renderTapePdf(format, entries, (item) => measureLengthMm(measureDoc, item), renderItem);
}

function docToBuffer(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.end();
  });
}

// A7-Audit ("ehrliche Mengenmeldung"): resolved.entries trägt totalRows/skipped als Eigenschaften
// (siehe labelEntries.js withMeta) — hier landen sie in zwei Antwort-Headern, damit die
// Oberfläche nach dem Erzeugen sagen kann "X von Y Zeilen verarbeitet" statt stillschweigend
// weniger Etiketten zu liefern, als eingegeben wurden.
function setLabelsCountHeaders(res, entries) {
  const count = entries.length;
  const skipped = Number.isFinite(entries.skipped) ? entries.skipped : 0;
  res.setHeader("X-Labels-Count", String(count));
  res.setHeader("X-Labels-Skipped", String(skipped));
}

// Best-effort: ein Protokollierungsfehler (z. B. Volume kurz nicht beschreibbar) darf niemals den
// tatsächlichen Druckauftrag verhindern — nur ins Log, die Antwort läuft normal weiter.
// Kundenname nicht aus der Anfrage übernehmen, wenn der Kundenstamm den Kunden kennt (sonst
// ließe sich ins Protokoll ein beliebiger Name zur echten ID schreiben); zusammengeführte Kunden
// landen unter der Ziel-ID. Freitext ohne ID und Kundenstamm nicht erreichbar: Angabe wie gesendet.
async function logPrint(req, type, entries) {
  try {
    const user = headerUtf8(req, "X-Authentik-Username") || headerUtf8(req, "X-Authentik-Name");
    if (!user || !Array.isArray(entries) || entries.length === 0) return;
    let customerName = req.body.customerName;
    let customerCentralId = req.body.customerCentralId;
    const known = customerCentralId ? (await customersProxy.directory()).names.get(String(customerCentralId).trim()) : null;
    if (known) {
      customerCentralId = known.id;
      customerName = known.name.slice(0, 200); // printLog.record lehnt längere Namen ab
    }
    printLog.record({
      user,
      type: String(type || "text"),
      count: entries.length,
      customerName,
      customerCentralId,
      firstValue: displayValue(entries[0]),
      lastValue: displayValue(entries[entries.length - 1]),
    });
  } catch (err) {
    console.error("printLog.record fehlgeschlagen", err);
  }
}

app.post("/api/labels/pdf", async (req, res) => {
  const format = getFormat(req.body.formatId);
  if (!format) return res.status(400).json({ error: "Unbekanntes Format" });

  let resolved;
  try {
    resolved = await resolveEntriesAndRenderer(req, format);
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message });
  }
  setLabelsCountHeaders(res, resolved.entries);
  if (resolved.entries.length === 0) return res.status(400).json({ error: "Keine gültigen Einträge" });
  logPrint(req, req.body.type, resolved.entries);

  const doc = buildLabelDoc(format, resolved.entries, resolved.renderItem, resolved.measureLengthMm);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", 'attachment; filename="labels.pdf"');
  doc.pipe(res);
  doc.end();
});

// Zusätzliche Ausgabeformate für Bänder/Einzeletiketten (Bogen-Formate bleiben PDF-only — ein
// Blatt für den Etikettendrucker exportieren ergibt keinen Sinn): PNG in Bandhöhe für Brother-/
// Dymo-Beschriftungssoftware, ZPL-Text für Zebra-Drucker. Mehrere PNGs kommen als ZIP. Jedes PNG wird einzeln gerastert (Zeitlimit in
// lib/rasterize.js): mehr als MAX_PNG_LABELS auf einmal gibt es deshalb nur als PDF.
const MAX_PNG_LABELS = 400;
app.post("/api/labels/export", async (req, res) => {
  const format = getFormat(req.body.formatId);
  if (!format) return res.status(400).json({ error: "Unbekanntes Format" });
  const outputFormat = req.body.outputFormat;
  if (!["png", "zpl"].includes(outputFormat)) return res.status(400).json({ error: "Unbekanntes Ausgabeformat" });
  if (format.kind === "sheet") {
    return res.status(400).json({ error: "PNG-/ZPL-Export ist nur für Endlosband- oder Einzeletiketten-Formate verfügbar" });
  }
  // ZPL positions things in fixed dots from a fixed label origin — a "single" (die-cut, known
  // size) format fits that model directly. A tape's per-entry variable length would need the
  // same length math renderTapePdf already does, just re-derived in dots for a "simple" text
  // export that was never meant to be pixel-exact anyway, so it's out of scope here.
  if (outputFormat === "zpl" && format.kind !== "single") {
    return res.status(400).json({ error: "ZPL-Export ist nur für Einzeletiketten-Formate (feste Größe) verfügbar" });
  }

  let resolved;
  try {
    resolved = await resolveEntriesAndRenderer(req, format);
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message });
  }
  setLabelsCountHeaders(res, resolved.entries);
  if (resolved.entries.length === 0) return res.status(400).json({ error: "Keine gültigen Einträge" });
  if (outputFormat === "png" && resolved.entries.length > MAX_PNG_LABELS) {
    return res.status(400).json({ error: `Als PNG gehen höchstens ${MAX_PNG_LABELS} Etiketten auf einmal, hier wären es ${resolved.entries.length}. Nimm PDF oder teile die Liste auf.` });
  }
  logPrint(req, req.body.type, resolved.entries);

  if (outputFormat === "zpl") {
    const kind = TEXT_TYPES.includes(req.body.type) ? "text" : "code";
    const zpl = buildZplDocument(format, resolved.entries, kind, req.body.codeType);
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="labels.zpl"');
    return res.send(zpl);
  }

  // PNG: render the exact same PDF the /pdf route would, then rasterize it — same layout, same
  // bugfixes, no separate raster-drawing code path to keep in sync.
  const doc = buildLabelDoc(format, resolved.entries, resolved.renderItem, resolved.measureLengthMm);
  let pdfBuffer;
  try {
    pdfBuffer = await docToBuffer(doc);
  } catch (err) {
    return res.status(500).json({ error: "PDF konnte nicht erzeugt werden: " + err.message });
  }
  let pngBuffers;
  try {
    pngBuffers = await rasterizePdfToPngs(pdfBuffer, 300);
  } catch (err) {
    return res.status(500).json({ error: "PNG-Export fehlgeschlagen: " + err.message });
  }
  if (pngBuffers.length === 1) {
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Content-Disposition", 'attachment; filename="label.png"');
    return res.send(pngBuffers[0]);
  }
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", 'attachment; filename="labels.zip"');
  const archive = archiver("zip");
  archive.pipe(res);
  pngBuffers.forEach((buf, i) => archive.append(buf, { name: `label-${String(i + 1).padStart(3, "0")}.png` }));
  archive.finalize();
});

// Patchfeld-Streifen ist kein Satz einzelner Einträge, sondern EIN durchgehendes Band mit
// fortlaufender Portnummerierung — eigene Route statt eines weiteren /api/labels/pdf-Zweigs.
app.post("/api/labels/patch-pdf", (req, res) => {
  const format = getFormat(req.body.formatId);
  if (!format || format.kind !== "tape") {
    return res.status(400).json({ error: "Patchfeld-Streifen benötigen ein Endlosband-Format" });
  }
  const { ports, spacingMm, custom } = buildPatchPorts(req.body);
  // Eigene Aufdrucke: eine gemeinsame Schriftgröße; passt der längste Text nicht in den Portabstand,
  // wird nicht gedruckt, sondern gesagt, was nötig wäre (kürzere Texte oder mehr Abstand).
  let fontSize;
  if (custom) {
    if (!ports.some(Boolean)) return res.status(400).json({ error: "Keine Aufdrucke angegeben." });
    const fit = fitPatchLabels(format, ports, spacingMm);
    if (!fit.fits) {
      const mm = (n) => String(n).replace(".", ",");
      return res.status(400).json({
        error: `Der Aufdruck „${fit.longest}“ passt nicht in ${mm(spacingMm)} mm Portabstand. Nötig sind mindestens ${mm(fit.neededSpacingMm)} mm oder ein kürzerer Text.`,
      });
    }
    fontSize = fit.fontSize;
  }
  const doc = renderPatchStripPdf(format, ports, spacingMm, { fontSize });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", 'attachment; filename="patchfeld.pdf"');
  doc.pipe(res);
  doc.end();
});

// A print of empty cell outlines (+ a corner crosshair per cell) at the real format's geometry —
// held against an actual label sheet, any drift shows up directly as a gap instead of having to
// trust the researched manufacturer numbers blind. Sheet formats only: "single"/"tape" formats
// have no fixed grid to calibrate against a printed page.
app.get("/api/labels/calibration.pdf", (req, res) => {
  const format = getFormat(req.query.formatId);
  if (!format || format.kind !== "sheet") return res.status(400).json({ error: "Kein Bogenformat" });
  const offsetXMm = clampOffsetMm(req.query.offsetXMm);
  const offsetYMm = clampOffsetMm(req.query.offsetYMm);
  const items = Array.from({ length: format.columns * format.rows }, () => ({}));
  const doc = renderSheetPdf(format, items, (d, x, y, w, h) => {
    const ox = x + mmToPt(offsetXMm);
    const oy = y + mmToPt(offsetYMm);
    d.rect(ox, oy, w, h).strokeColor("#000").lineWidth(0.75).stroke();
    d.moveTo(ox, oy + 4).lineTo(ox, oy).lineTo(ox + 4, oy).strokeColor("#000").stroke();
  });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", 'attachment; filename="kalibrierung.pdf"');
  doc.pipe(res);
  doc.end();
});

// This is a parse step, not a write anywhere, so the multer memory limit and 5MB cap are the
// only guards this needs (same "internal, trusted staff, small files" posture as the rest of
// this app). Column MEANING (which CSV column becomes which field) is decided client-side, since
// it depends on which label type the user has selected — this route only extracts raw cells.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

app.post("/api/labels/parse-csv", upload.single("file"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Keine Datei hochgeladen" });
  let text;
  try {
    text = req.file.buffer.toString("utf8");
  } catch {
    return res.status(400).json({ error: "Datei konnte nicht gelesen werden" });
  }
  let parsed;
  try {
    parsed = parseCsvRows(text);
  } catch (err) {
    return res.status(400).json({ error: "CSV konnte nicht gelesen werden: " + err.message });
  }
  if (parsed.rows.length === 0) return res.status(400).json({ error: "CSV enthält keine Zeilen" });
  res.json(parsed);
});

// --- Druckprotokoll (lib/printLog.js) — wer hat wann was gedruckt. Review-Nachbesserung: an
// labels.vorlagen gebunden (RULES in lib/permissions.js — kein neues Recht, siehe Kommentar dort)
// und Einträge von Kunden im zentralen Papierkorb werden wie bei den Vorlagen (siehe unten,
// isTrashed) herausgefiltert, statt Kunden zu zeigen, die gerade gelöscht werden. ?customer=
// <centralId> filtert zusätzlich auf einen Kunden, ?limit= begrenzt (Default 200) — beides nach
// dem Herausfiltern angewandt, damit ein Limit nicht durch ausgeblendete Kunden "verbraucht" wird.
app.get("/api/labels/print-log", async (req, res) => {
  const trashed = await customersProxy.trashedIds();
  const visible = withoutTrashed(printLog.list({ limit: 1000, customerCentralId: req.query.customer }), trashed);
  const limit = Math.max(1, Math.min(1000, Number(req.query.limit) || 200));
  res.json({ entries: visible.slice(0, limit) });
});

// --- Gespeicherte Vorlagen (Typ + Format + Layout + Logo + Kundenname) -------
// Vorlagen eines Kunden im zentralen Papierkorb erscheinen nicht (lib/customer-trash.js); sie bleiben
// gespeichert und kommen zurück, sobald der Kunde wiederhergestellt ist. Vorlagen inaktiver Kunden
// nur mit ?inactive=1; der Kundenname ist der aktuelle aus dem Kundenstamm.
app.get("/api/labels/templates", async (req, res) => {
  res.json(
    forList(templateStore.list(), await customersProxy.trashedIds(), await customersProxy.directory(), {
      includeInactive: req.query.inactive === "1",
    })
  );
});

// Direktaufruf einer Vorlage (Laden, Duplizieren, Exportieren), deren Kunde im Papierkorb liegt:
// 404 mit Hinweis statt Daten. Gibt die Vorlage zurück oder null (Antwort ist dann schon gesendet).
async function liveTemplate(id, res) {
  const tpl = templateStore.get(id);
  if (!tpl) {
    res.status(404).json({ error: "Vorlage nicht gefunden" });
    return null;
  }
  if (isTrashed(tpl, await customersProxy.trashedIds())) {
    res.status(404).json({ error: TRASH_MESSAGE });
    return null;
  }
  return tpl;
}

app.get("/api/labels/templates/:id", async (req, res) => {
  const tpl = await liveTemplate(req.params.id, res);
  if (tpl) res.json(tpl);
});

app.post("/api/labels/templates", upload.single("logo"), (req, res) => {
  if (!req.body.type || !req.body.formatId) {
    return res.status(400).json({ error: "Typ und Format sind erforderlich" });
  }
  // Durchklick 2026-12-08: ein leerer Name wurde still zu „Unbenannte Vorlage".
  if (!String(req.body.name || "").trim()) return res.status(400).json({ error: "Name fehlt." });
  let logoMime = null;
  let logoBase64 = null;
  if (req.file) {
    const result = validateLogo(req.file.buffer);
    if (!result.ok) return res.status(400).json({ error: result.error });
    logoMime = result.mime;
    logoBase64 = result.buffer.toString("base64");
  }
  const record = templateStore.save({
    name: req.body.name,
    type: req.body.type,
    formatId: req.body.formatId,
    codeType: req.body.codeType,
    blackWhite: req.body.blackWhite === "true" || req.body.blackWhite === true,
    logoMime,
    logoBase64,
    // Additiv (Variante B): Kunde, dem die Vorlage zugeordnet ist — Freitext oder ein Treffer aus
    // der Kundenstamm-Combobox (GET /api/customers, siehe public/app.js).
    customerName: req.body.customerName,
    customerCentralId: req.body.customerCentralId,
  });
  res.json({ id: record.id });
});

app.delete("/api/labels/templates/:id", (req, res) => {
  if (!templateStore.remove(req.params.id)) return res.status(404).json({ error: "Vorlage nicht gefunden" });
  res.json({ ok: true });
});

app.post("/api/labels/templates/:id/duplicate", async (req, res) => {
  if (!(await liveTemplate(req.params.id, res))) return;
  const copy = templateStore.duplicate(req.params.id);
  if (!copy) return res.status(404).json({ error: "Vorlage nicht gefunden" });
  res.json({ id: copy.id });
});

// Export strips id/createdAt so importing the file elsewhere creates a genuinely new template
// instead of colliding with (or overwriting) one that happens to share the same id.
app.get("/api/labels/templates/:id/export", async (req, res) => {
  const tpl = await liveTemplate(req.params.id, res);
  if (!tpl) return;
  const { id, createdAt, ...portable } = tpl;
  const filename = (tpl.name || "vorlage").replace(/[^a-z0-9_-]+/gi, "_").slice(0, 60) || "vorlage";
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}.json"`);
  res.send(JSON.stringify(portable, null, 2));
});

app.post("/api/labels/templates/import", (req, res) => {
  const data = req.body || {};
  const isShortString = (v) => typeof v === "string" && v.length > 0 && v.length <= 100;
  if (!isShortString(data.type) || !isShortString(data.formatId)) return res.status(400).json({ error: "Ungültige Vorlagen-Datei" });
  if (data.codeType !== undefined && data.codeType !== null && !isShortString(data.codeType)) {
    return res.status(400).json({ error: "Ungültige Vorlagen-Datei" });
  }
  // Das Logo einer importierten Datei durchläuft dieselbe Prüfung wie ein hochgeladenes
  // (Größe + PNG/JPEG-Signatur); logoMime kommt aus der Erkennung, nie aus der Datei. Vorher
  // warf ein Nicht-String-Logo hier einen 500, und ein Nicht-Bild scheiterte erst beim Drucken.
  let logoMime = null;
  let logoBase64 = null;
  if (data.logoBase64) {
    if (typeof data.logoBase64 !== "string") return res.status(400).json({ error: "Ungültige Vorlagen-Datei" });
    const result = validateLogo(Buffer.from(data.logoBase64, "base64"));
    if (!result.ok) return res.status(400).json({ error: `Logo in der Datei: ${result.error}` });
    logoMime = result.mime;
    logoBase64 = result.buffer.toString("base64");
  }
  const record = templateStore.save({ ...data, logoMime, logoBase64 });
  res.json({ id: record.id });
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Central error handler (4-arg signature, registered last as Express requires). It never returns
// err.message: anything arriving here is by definition an error no route turned into its own clear
// message, so it carries internal detail (stack fragments, paths, library internals) that must not
// reach a client.
app.use((err, req, res, next) => {
  console.error("Unhandled route error:", err);
  if (res.headersSent) return next(err);
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
  const message = status === 500 ? "Ein interner Fehler ist aufgetreten." : "Ungültige Anfrage.";
  if (req.path.startsWith("/api") || (req.get("accept") || "").includes("application/json")) {
    return res.status(status).json({ error: message });
  }
  res.status(status).type("text/plain").send(message);
});

// Safety net (2026-09-12, stack-wide after the doku ambiguous-column crash): Express 4 doesn't
// catch a rejected promise inside an async route handler, so one bad query would otherwise take
// the whole process down for every request, not just the one that triggered it.
process.on("unhandledRejection", (err) => {
  console.error("Unhandled rejection (request failed, service kept running):", err);
});

const PORT = 3000;
app.listen(PORT, () => console.log(`labels listening on ${PORT}`));
