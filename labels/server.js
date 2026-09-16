// labels.emha.app — printable QR/barcode asset-label generator. Stateless per request, like
// convert: nothing uploaded or generated here is kept beyond the response.
const express = require("express");
const crypto = require("crypto");
const path = require("path");
const multer = require("multer");
const QRCode = require("qrcode");
const PDFDocument = require("pdfkit");
const { parseCsvRows } = require("./lib/csvImport");
const { buildEntries, buildTextEntries, buildCableEntries } = require("./lib/labelEntries");
const { buildPatchPorts } = require("./lib/patchStrip");
const { isValidForSymbology, generateBarcodeBuffer } = require("./lib/barcode");
const { validateLogo, MAX_LOGO_BYTES } = require("./lib/logo");
const { createTemplateStore } = require("./lib/templates");
const { ALL_FORMATS, getFormat, mmToPt } = require("./lib/formats");
const {
  renderQrCell,
  renderTextCell,
  renderCable,
  renderSheetPdf,
  renderSinglePdf,
  renderTapePdf,
  renderPatchStripPdf,
  measureTapeLengthMm,
  measureTextLengthMm,
  measureCableLengthMm,
} = require("./lib/pdfRender");

const QR_TYPES = ["text", "wifi", "url", "vcard", "asset", "serial"];
const TEXT_TYPES = ["device", "socket", "shelf"];

const templateStore = createTemplateStore(process.env.TEMPLATES_FILE || "/data/templates.json");

const app = express();

app.get("/healthz", (req, res) => res.status(200).send("ok"));

const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
app.use((req, res, next) => {
  const got = Buffer.from(req.header("X-Internal-Auth") || "");
  const want = Buffer.from(INTERNAL_SECRET);
  if (want.length === 0 || got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
    return res.status(403).type("text/plain").send("Forbidden");
  }
  next();
});
app.set("trust proxy", true);
app.use(express.json());
app.use(express.static(path.join(__dirname, "public"), { maxAge: "5m" }));

function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}
app.get("/api/me", (req, res) => {
  const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
  res.json({
    name: headerUtf8(req, "X-Authentik-Name"),
    email: headerUtf8(req, "X-Authentik-Email"),
    isAdmin: groups.includes("admins"),
  });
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
    for (const e of entries) {
      if (!isValidForSymbology(codeType, e.qrContent)) continue;
      e.codeBuffer = await generateBarcodeBuffer(codeType, e.qrContent);
      valid.push(e);
    }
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

app.post("/api/labels/pdf", async (req, res) => {
  const type = req.body.type;
  const format = getFormat(req.body.formatId);
  if (!format) return res.status(400).json({ error: "Unbekanntes Format" });

  const offsetX = mmToPt(clampOffsetMm(req.body.offsetXMm));
  const offsetY = mmToPt(clampOffsetMm(req.body.offsetYMm));

  // Logo comes from a saved template (fetched server-side by id) rather than being re-uploaded on
  // every generate call — keeps the request body small and lets the user tweak rows/format after
  // loading a template without having to re-attach the logo file.
  let logoBuffer = null;
  if (req.body.templateId) {
    const tpl = templateStore.get(req.body.templateId);
    if (tpl && tpl.logoBase64) logoBuffer = Buffer.from(tpl.logoBase64, "base64");
  }
  const renderOpts = { blackWhite: !!req.body.blackWhite, logoBuffer };

  let entries, renderItem, measureLengthMm;
  if (type === "cable") {
    if (format.kind !== "tape") return res.status(400).json({ error: "Kabel-Etiketten benötigen ein Endlosband-Format" });
    entries = buildCableEntries(req.body.entries);
    renderItem = (d, x, y, w, h, item) => renderCable(d, x, y, w, h, item, renderOpts);
    measureLengthMm = (measureDoc, item) => measureCableLengthMm(measureDoc, item, format.tapeWidth);
  } else if (TEXT_TYPES.includes(type)) {
    entries = buildTextEntries(type, req.body.entries);
    renderItem = (d, x, y, w, h, item) => renderTextCell(d, x, y, w, h, item.lines, renderOpts);
    measureLengthMm = (measureDoc, item) => measureTextLengthMm(measureDoc, item.lines, format.tapeWidth);
  } else {
    const resolvedType = QR_TYPES.includes(type) ? type : "text";
    try {
      entries = await codeEntriesWithBuffers(resolvedType, req.body.entries, req.body.codeType);
    } catch (err) {
      return res.status(400).json({ error: "Code konnte nicht erzeugt werden: " + err.message });
    }
    renderItem = (d, x, y, w, h, item) => renderQrCell(d, x + offsetX, y + offsetY, w, h, item, renderOpts);
    measureLengthMm = (measureDoc, item) => measureTapeLengthMm(measureDoc, item, format.tapeWidth);
  }
  if (entries.length === 0) return res.status(400).json({ error: "Keine gültigen Einträge" });

  let doc;
  if (format.kind === "sheet") {
    doc = renderSheetPdf(format, entries, renderItem);
  } else if (format.kind === "single") {
    doc = renderSinglePdf(format, entries, renderItem);
  } else {
    // Measuring text width doesn't need the actual output document — a throwaway one avoids the
    // chicken-and-egg problem of needing `doc` (for measurement) before renderTapePdf returns it.
    const measureDoc = new PDFDocument();
    doc = renderTapePdf(format, entries, (item) => measureLengthMm(measureDoc, item), renderItem);
  }

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", 'attachment; filename="labels.pdf"');
  doc.pipe(res);
  doc.end();
});

// Patchfeld-Streifen ist kein Satz einzelner Einträge, sondern EIN durchgehendes Band mit
// fortlaufender Portnummerierung — eigene Route statt eines weiteren /api/labels/pdf-Zweigs.
app.post("/api/labels/patch-pdf", (req, res) => {
  const format = getFormat(req.body.formatId);
  if (!format || format.kind !== "tape") {
    return res.status(400).json({ error: "Patchfeld-Streifen benötigen ein Endlosband-Format" });
  }
  const { ports, spacingMm } = buildPatchPorts(req.body);
  const doc = renderPatchStripPdf(format, ports, spacingMm);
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

// --- Gespeicherte Vorlagen (Typ + Format + Layout + Logo + Kundenname) -------
app.get("/api/labels/templates", (req, res) => {
  res.json(templateStore.list());
});

app.get("/api/labels/templates/:id", (req, res) => {
  const tpl = templateStore.get(req.params.id);
  if (!tpl) return res.status(404).json({ error: "Vorlage nicht gefunden" });
  res.json(tpl);
});

app.post("/api/labels/templates", upload.single("logo"), (req, res) => {
  if (!req.body.type || !req.body.formatId) {
    return res.status(400).json({ error: "Typ und Format sind erforderlich" });
  }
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
  });
  res.json({ id: record.id });
});

app.delete("/api/labels/templates/:id", (req, res) => {
  if (!templateStore.remove(req.params.id)) return res.status(404).json({ error: "Vorlage nicht gefunden" });
  res.json({ ok: true });
});

app.post("/api/labels/templates/:id/duplicate", (req, res) => {
  const copy = templateStore.duplicate(req.params.id);
  if (!copy) return res.status(404).json({ error: "Vorlage nicht gefunden" });
  res.json({ id: copy.id });
});

// Export strips id/createdAt so importing the file elsewhere creates a genuinely new template
// instead of colliding with (or overwriting) one that happens to share the same id.
app.get("/api/labels/templates/:id/export", (req, res) => {
  const tpl = templateStore.get(req.params.id);
  if (!tpl) return res.status(404).json({ error: "Vorlage nicht gefunden" });
  const { id, createdAt, ...portable } = tpl;
  const filename = (tpl.name || "vorlage").replace(/[^a-z0-9_-]+/gi, "_").slice(0, 60) || "vorlage";
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}.json"`);
  res.send(JSON.stringify(portable, null, 2));
});

app.post("/api/labels/templates/import", (req, res) => {
  const data = req.body || {};
  if (!data.type || !data.formatId) return res.status(400).json({ error: "Ungültige Vorlagen-Datei" });
  if (data.logoBase64 && Buffer.byteLength(data.logoBase64, "base64") > MAX_LOGO_BYTES) {
    return res.status(400).json({ error: "Logo in der Datei ist zu groß" });
  }
  const record = templateStore.save(data);
  res.json({ id: record.id });
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Safety net (2026-09-12, stack-wide after the doku ambiguous-column crash): Express 4 doesn't
// catch a rejected promise inside an async route handler, so one bad query would otherwise take
// the whole process down for every request, not just the one that triggered it.
process.on("unhandledRejection", (err) => {
  console.error("Unhandled rejection (request failed, service kept running):", err);
});

const PORT = 3000;
app.listen(PORT, () => console.log(`labels listening on ${PORT}`));
