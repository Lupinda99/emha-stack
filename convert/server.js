require("@emha/stack-core/log-scrub").install(); // Log-Wächter vor allem anderen (docs/betrieb/secrets.md)
const express = require("express");
const path = require("path");
const fs = require("fs");
const fsp = fs.promises;
const crypto = require("crypto");
const { execFile } = require("child_process");
const { videoArgs } = require("./videoopts");
const multer = require("multer");
const sharp = require("sharp");
const archiver = require("archiver");
const { convertContacts } = require("./contacts");
const contacts2 = require("./contacts2");
const documents = require("./documents");
const pdftools = require("./pdftools");
const ocr = require("./ocr");
const certs = require("./certs");
const msgconvert = require("./msgconvert");
const charset = require("./charset");
const dataformats = require("./dataformats");
const imagepresets = require("./imagepresets");
const rateLimit = require("./lib/ratelimit");
const { requireDiskSpace, tmpPath, rmrf, sniffOk, childEnv, looksLikeMediaPlaylist } = require("./lib");
const { headerUtf8 } = require("@emha/stack-core/http");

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

// Unauthenticated liveness probe for Docker's healthcheck (runs from inside the container via
// localhost, never reachable from outside it) — registered before the internal-secret gate so
// it does not need X-Internal-Auth. Reveals nothing but process liveness.
app.get("/healthz", (req, res) => res.status(200).send("ok"));

// --- Interne Aufruf-Sperre ---
// Dieser Dienst hat keine eigene Anmeldung: er vertraut den X-Authentik-*-Headern, die Caddy
// nach bestandener forward_auth-Pruefung setzt. Alles im Netz `edge` (Caddy und alle Apps) kann diesen Container aber
// direkt auf Port 3000 erreichen und damit die Pruefung komplett umgehen. Caddy stempelt daher
// jeden legitimen Request mit einem gemeinsamen Geheimnis; ohne das kommt hier nichts durch.
// Fehlt das Secret in der Umgebung, lehnt der Dienst alles ab (fail-closed) statt ungeschuetzt
// zu laufen.
const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
app.use((req, res, next) => {
  const got = Buffer.from(req.header("X-Internal-Auth") || "");
  const want = Buffer.from(INTERNAL_SECRET);
  if (want.length === 0 || got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
    return res.status(403).type("text/plain").send("Forbidden");
  }
  next();
});
app.use(express.json());

// TMP_DIR, requireDiskSpace (a shared free-space gate, since every tool below writes through
// /tmp/convert-jobs too) now live in lib.js, shared by every conversion module.
const TMP_DIR = require("./lib").TMP_DIR;

function currentUser(req) {
  return headerUtf8(req, "X-Authentik-Email") || headerUtf8(req, "X-Authentik-Username") || "unbekannt";
}

// Rate-Limit-Schlüssel: der Authentik-Nutzername (stabil, auch wenn die E-Mail geändert wird).
function rateLimitKey(req) {
  return headerUtf8(req, "X-Authentik-Username") || currentUser(req);
}

// Ein Job gehört dem, der die Datei hochgeladen hat (Audit 2026-09-23, entschieden 2026-09-25):
// die Job-ID allein reichte vorher, um die Datei eines anderen Nutzers umzuwandeln und
// herunterzuladen. Ein fremder Job verhält sich wie ein unbekannter (404), damit die Antwort nicht
// verrät, dass es die ID gibt.
function jobOwner(req) {
  return headerUtf8(req, "X-Authentik-Username") || currentUser(req);
}
function ownJob(req, id) {
  const job = jobs.get(String(id));
  return job && job.owner === jobOwner(req) ? job : null;
}

// Je Nutzer und Minute; steht VOR requireDiskSpace und multer, damit eine abgelehnte Anfrage gar
// nicht erst auf die Platte geschrieben wird. Uploads sind billig (nur Speichern), die
// Konvertierungen über LibreOffice/Tesseract nicht.
const uploadLimit = rateLimit.perUser(30, "upload", rateLimitKey);
const ocrLimit = rateLimit.perUser(10, "ocr", rateLimitKey);
const documentLimit = rateLimit.perUser(10, "documents", rateLimitKey);
// A7-Audit (Ressourcen absichern): /api/pdf/* und /api/images/* hatten bisher gar kein Limit.
// perUser bremst nach Anzahl je Minute; inFlight zusätzlich nach GLEICHZEITIGEN Anfragen (ein
// gemeinsames Budget über alle Nutzer, weil es um die Auslastung des einen Containers geht) — ein
// Merge/Export mit vielen großen Dateien belastet RAM/CPU spürbar, lange bevor eine Minutengrenze
// greifen würde.
const pdfImagesLimit = rateLimit.perUser(20, "pdf-images", rateLimitKey);
const pdfImagesInFlight = rateLimit.inFlight(2, "pdf-images");
// F1: /api/data/* und /api/contacts2/convert parsen xlsx im Speicher — dieselbe Bremse.
const dataInFlight = rateLimit.inFlight(2, "data");

// Dieselbe Gesamtgrenze für jede Memory-Storage-Route (siehe uploadMem/uploadMemMulti/
// uploadCertFields/uploadWatermarkFields unten): pdf-lib und sharp arbeiten ohnehin auf dem ganzen
// Buffer, ein Umbau auf echtes Streaming wäre ein großer Eingriff für wenig zusätzlichen Nutzen.
// Statt jede einzelne Route umzubauen, wird die GESAMTGRÖSSE der Anfrage vorab anhand von
// Content-Length gedeckelt, bevor multer überhaupt etwas puffert — das trifft vor allem
// /api/pdf/merge (bisher 100 MB × 30 Dateien = bis zu 3 GB) und /api/pdf/from-images (100 MB × 50
// = bis zu 5 GB).
const MAX_MEM_REQUEST_BYTES = 300 * 1024 * 1024;
function capRequestBytes(req, res, next) {
  const len = Number(req.headers["content-length"]);
  if (Number.isFinite(len) && len > MAX_MEM_REQUEST_BYTES) {
    return res.status(413).json({ error: `Anfrage zu groß (max. ${Math.floor(MAX_MEM_REQUEST_BYTES / 1024 / 1024)} MB insgesamt).` });
  }
  // Review (MITTEL): Content-Length ist nur eine Beschleunigung für den ehrlichen Regelfall
  // (ein Browser-FormData-Upload kennt seine Größe vorher) — ein Client ohne Content-Length
  // (chunked Transfer-Encoding) oder mit einem zu niedrig angegebenen Wert würde die Prüfung
  // oben sonst komplett umgehen. Deshalb zusätzlich im Rohstrom mitzählen: ein rein lesender
  // Beobachter auf `req` (kein pause()/resume()/read() — nur .length auslesen), der die
  // Verbindung kappt, sobald tatsächlich mehr als das Limit angekommen ist, unabhängig davon,
  // was der Client vorher behauptet hat. Mehrere "data"-Listener auf demselben Node-Stream
  // bekommen alle denselben Chunk gleichzeitig — multer/busboy liest parallel normal weiter.
  let received = 0;
  let rejected = false;
  req.on("data", (chunk) => {
    if (rejected) return;
    received += chunk.length;
    if (received > MAX_MEM_REQUEST_BYTES) {
      rejected = true;
      req.destroy();
    }
  });
  next();
}

app.get("/api/me", (req, res) => {
  const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
  res.json({
    user: currentUser(req),
    name: headerUtf8(req, "X-Authentik-Name"),
    email: headerUtf8(req, "X-Authentik-Email"),
    isAdmin: groups.includes("admins"),
  });
});

// Categorization is by extension only (no magic-byte sniffing) — kept deliberately simple since
// this is an internal, auth-gated tool, not a public upload endpoint. A mismatched/corrupt file
// just fails at the actual sharp/ffmpeg conversion step below with a clear error, rather than
// silently producing garbage.
const IMAGE_EXT = ["jpg", "jpeg", "png", "webp", "avif", "tiff", "tif", "gif", "heic", "heif"];
const AUDIO_EXT = ["mp3", "wav", "ogg", "flac", "aac", "m4a", "wma", "opus"];
const VIDEO_EXT = ["mp4", "mov", "avi", "mkv", "webm", "m4v", "wmv", "flv"];
const IMAGE_TARGETS = ["jpeg", "png", "webp", "avif", "tiff"];
const AUDIO_TARGETS = ["mp3", "wav", "ogg", "flac", "aac"];
const VIDEO_TARGETS = ["mp4", "webm", "mov", "avi"];
const AUDIO_SAMPLE_RATES = [8000, 11025, 16000, 22050, 44100, 48000];

function categoryFor(ext) {
  const e = ext.toLowerCase().replace(/^\./, "");
  if (IMAGE_EXT.includes(e)) return "image";
  if (AUDIO_EXT.includes(e)) return "audio";
  if (VIDEO_EXT.includes(e)) return "video";
  return null;
}

function targetsFor(category) {
  if (category === "image") return IMAGE_TARGETS;
  if (category === "video") return VIDEO_TARGETS;
  return AUDIO_TARGETS;
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, TMP_DIR),
    filename: (req, file, cb) => {
      const safeExt = path.extname(file.originalname).slice(0, 10).replace(/[^a-zA-Z0-9.]/g, "");
      cb(null, `${crypto.randomUUID()}${safeExt}`);
    },
  }),
  limits: { fileSize: 200 * 1024 * 1024 },
});

// Ephemeral job registry (in-memory — a restart just drops in-flight jobs, which is fine: nothing
// here is a record worth keeping, unlike doku/know). Each job is one uploaded file waiting to be
// converted; a background sweep removes anything abandoned (tab closed before choosing a target).
const jobs = new Map();
const JOB_TTL_MS = 30 * 60 * 1000;
setInterval(() => {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (now - job.createdAt > JOB_TTL_MS) {
      if (fs.existsSync(job.path)) fs.unlinkSync(job.path);
      jobs.delete(id);
    }
  }
}, 10 * 60 * 1000);

app.post("/api/upload", uploadLimit, requireDiskSpace, upload.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Keine Datei erhalten" });
  const ext = path.extname(req.file.originalname).slice(1).toLowerCase();
  const category = categoryFor(ext);
  if (!category) {
    fs.unlinkSync(req.file.path);
    return res.status(400).json({ error: `Dateityp .${ext || "?"} wird nicht unterstützt (nur Bilder oder Audio).` });
  }
  // HEIC/HEIF has no license-free decoder in sharp's bundled libvips — transparently pre-convert
  // to PNG right here so every existing image target/resize/quality option below just works on
  // it like any other source format, with no separate code path for the rest of the tool.
  if (ext === "heic" || ext === "heif") {
    try {
      const png = await imagepresets.heicToPng(await fsp.readFile(req.file.path));
      await fsp.writeFile(req.file.path, png);
    } catch (err) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: "HEIC/HEIF-Datei konnte nicht gelesen werden." });
    }
  }

  const jobId = crypto.randomUUID();
  jobs.set(jobId, {
    path: req.file.path,
    ext,
    category,
    originalName: req.file.originalname,
    owner: jobOwner(req),
    createdAt: Date.now(),
  });
  // Keep the source format itself in the list — with resize/quality (images) or
  // samplerate/channels/bit-depth (audio) now selectable, converting "into the same format" is
  // often exactly the point (e.g. re-encoding a WAV voice message to 8-bit mono WAV for 3CX).
  const targets = targetsFor(category);

  let dimensions = null;
  if (category === "image") {
    try {
      const meta = await sharp(req.file.path).metadata();
      dimensions = { width: meta.width, height: meta.height };
    } catch {
      // Not a real/decodable image despite the extension — conversion will fail cleanly later.
    }
  }
  res.json({ jobId, category, sourceExt: ext, originalName: req.file.originalname, targets, dimensions });
});

// ffmpeg mit hartem Zeitlimit (vorher keins: eine praeparierte Datei konnte einen Prozess ewig
// halten) und ohne Geheimnisse in der Umgebung (lib.childEnv).
const FFMPEG_TIMEOUT_MS = 10 * 60 * 1000;
// `signal` bricht ffmpeg ab, wenn der Aufrufer die Verbindung schließt (F3).
function runFfmpeg(args, signal) {
  return new Promise((resolve, reject) => {
    execFile("ffmpeg", args, { timeout: FFMPEG_TIMEOUT_MS, env: childEnv(), signal }, (err) => (err ? reject(err) : resolve()));
  });
}

// F3: ffmpeg-Läufe waren weder nach Anzahl noch nach Gleichzeitigkeit begrenzt und liefen nach
// einem Verbindungsabbruch bis zu 10 Minuten weiter. Höchstens zwei gleichzeitig (für alle Nutzer
// zusammen, es geht um die CPU des Containers), Ratenlimit wie beim Hochladen, Abbruch bei
// geschlossener Verbindung.
const convertInFlight = rateLimit.inFlight(2, "convert");
const convertLimit = rateLimit.perUser(30, "convert", rateLimitKey);
const MAX_BATCH_JOBS = 20; // so viele Dateien nimmt /api/upload-batch an

function abortOnClose(req, res) {
  const ctrl = new AbortController();
  res.once("close", () => {
    if (!res.writableFinished) ctrl.abort();
  });
  return ctrl.signal;
}

// Shared by the single-file and batch endpoints — does the actual sharp/ffmpeg work for one job
// and returns the output path, or throws. Callers own cleanup of both job.path and the result.
async function runConversion(job, target, body, outPath, signal) {
  if (job.category !== "image") {
    const fd = await fsp.open(job.path, "r");
    let head;
    try {
      head = Buffer.alloc(512);
      const { bytesRead } = await fd.read(head, 0, 512, 0);
      head = head.subarray(0, bytesRead);
    } finally {
      await fd.close();
    }
    if (looksLikeMediaPlaylist(head)) throw new Error("Playlist/Manifest statt Mediendatei abgelehnt");
  }
  if (job.category === "image") {
    let pipeline = sharp(job.path);

    const width = parseInt(body.width, 10);
    const height = parseInt(body.height, 10);
    if ((Number.isInteger(width) && width > 0) || (Number.isInteger(height) && height > 0)) {
      pipeline = pipeline.resize({
        width: Number.isInteger(width) && width > 0 ? width : undefined,
        height: Number.isInteger(height) && height > 0 ? height : undefined,
        fit: "inside",
        withoutEnlargement: true,
      });
    }

    const quality = parseInt(body.quality, 10);
    const formatOpts = {};
    if (Number.isInteger(quality) && quality >= 1 && quality <= 100 && target !== "png") {
      formatOpts.quality = quality;
    }
    await pipeline.toFormat(target, formatOpts).toFile(outPath);
  } else if (job.category === "video") {
    // The uploaded file is untrusted: a crafted "video" can be a playlist/manifest (m3u8, concat)
    // that makes ffmpeg fetch other URLs or read local files while demuxing. Restricting the
    // protocols to file/pipe keeps it working on real uploads and closes that off.
    const args = ["-y", "-protocol_whitelist", "file,pipe"];
    // -ss before -i for fast input seeking; good enough accuracy for trimming a clip.
    const start = parseFloat(body.start);
    if (Number.isFinite(start) && start >= 0) args.push("-ss", String(start));
    args.push("-i", job.path);
    const duration = parseFloat(body.duration);
    if (Number.isFinite(duration) && duration > 0) args.push("-t", String(duration));
    // Verkleinern (Auflösung/Qualität/Bildrate/Ton), siehe videoopts.js.
    args.push(...videoArgs(body, target));
    args.push(outPath);
    await runFfmpeg(args, signal);
  } else {
    const args = ["-y", "-protocol_whitelist", "file,pipe", "-i", job.path];

    const sampleRate = parseInt(body.sampleRate, 10);
    if (AUDIO_SAMPLE_RATES.includes(sampleRate)) args.push("-ar", String(sampleRate));

    const channels = parseInt(body.channels, 10);
    if (channels === 1 || channels === 2) args.push("-ac", String(channels));

    if (target === "wav") {
      const bitDepth = parseInt(body.bitDepth, 10);
      args.push("-acodec", bitDepth === 8 ? "pcm_u8" : "pcm_s16le");
    }

    args.push(outPath);
    await runFfmpeg(args, signal);
  }
}

app.post("/api/convert/:jobId", convertInFlight, convertLimit, async (req, res) => {
  const job = ownJob(req, req.params.jobId);
  if (!job || !fs.existsSync(job.path)) {
    return res.status(404).json({ error: "Job nicht gefunden oder abgelaufen — bitte erneut hochladen." });
  }
  const target = String(req.body.target || "").toLowerCase();
  const allowed = targetsFor(job.category);
  if (!allowed.includes(target)) return res.status(400).json({ error: "Ungültiges Zielformat" });

  const outPath = path.join(TMP_DIR, `${req.params.jobId}-out.${target}`);
  try {
    await runConversion(job, target, req.body, outPath, abortOnClose(req, res));
  } catch (err) {
    console.error("convert error", err);
    if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
    return res.status(500).json({ error: "Umwandlung fehlgeschlagen — ist die Datei wirklich gültig?" });
  }

  const downloadName = job.originalName.replace(/\.[^./]+$/, "") + "." + target;
  // Re-Audit R4/S4: die hochgeladene Quelle bleibt nach dem Download bis zum Ablauf (JOB_TTL_MS)
  // liegen — ein abgebrochener Download oder ein zweites Zielformat braucht so kein neues
  // Hochladen. Das Ergebnis selbst wird sofort gelöscht, die Quelle räumt der Sweep oben oder
  // DELETE /api/jobs/:jobId ("Andere Datei wählen") weg.
  res.download(outPath, downloadName, () => {
    if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
  });
});

app.delete("/api/jobs/:jobId", (req, res) => {
  const job = ownJob(req, req.params.jobId);
  if (job) {
    if (fs.existsSync(job.path)) fs.unlinkSync(job.path);
    jobs.delete(req.params.jobId);
  }
  res.status(204).end();
});

// --- Kontakte für 3CX ---
// Structurally different from the image/audio/video flow above: no target-format choice, no
// quality/resize options — the 3CX column layout is fixed, so this is a single-shot
// upload-and-convert rather than a two-step upload-then-pick-target job. Runs entirely in memory
// (no temp file at all) since contact lists are always small, and the CSV text is returned
// directly in the JSON response for the frontend to preview and offer as a client-side download.
const uploadContacts = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
});
const CONTACTS_EXT = ["csv", "xlsx", "xls", "xlsm"];

// Härtung Welle 2 (kleiner Fund nebenbei): diese Route parst eine hochgeladene Excel-Datei (bis
// 20 MB, echte CPU-Arbeit, kein reiner Durchreich-Upload) und hatte als einzige Konvertierungsroute
// in dieser Datei gar kein Ratenlimit — uploadLimit (derselbe Topf wie /api/upload) fehlte einfach,
// vermutlich weil diese Route älter ist als der A7-Audit-Umbau (Zeile ~580 unten) und dabei nicht
// mit angefasst wurde. requireDiskSpace bleibt bewusst aus: die Route läuft komplett im Speicher.
app.post("/api/contacts/convert", uploadLimit, uploadContacts.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Keine Datei erhalten" });
  const ext = path.extname(req.file.originalname).slice(1).toLowerCase();
  if (!CONTACTS_EXT.includes(ext)) {
    return res.status(400).json({ error: `Dateityp .${ext || "?"} wird nicht unterstützt (nur CSV oder Excel).` });
  }
  try {
    const result = await convertContacts(req.file.buffer, ext);
    res.json(result);
  } catch (err) {
    if (err && err.status === 413) return res.status(413).json({ error: err.message });
    console.error("contacts convert error", err);
    res.status(500).json({ error: "Umwandlung fehlgeschlagen — ist die Datei wirklich eine gültige Kontaktliste?" });
  }
});

// --- Batch (multiple files, one shared format+options, one zip back) ---

const uploadBatch = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, TMP_DIR),
    filename: (req, file, cb) => {
      const safeExt = path.extname(file.originalname).slice(0, 10).replace(/[^a-zA-Z0-9.]/g, "");
      cb(null, `${crypto.randomUUID()}${safeExt}`);
    },
  }),
  limits: { fileSize: 200 * 1024 * 1024, files: 20 },
});

app.post("/api/upload-batch", uploadLimit, requireDiskSpace, uploadBatch.array("files", 20), async (req, res) => {
  const files = req.files || [];
  if (files.length === 0) return res.status(400).json({ error: "Keine Dateien erhalten" });

  const categorized = files.map((f) => ({
    file: f,
    ext: path.extname(f.originalname).slice(1).toLowerCase(),
    category: categoryFor(path.extname(f.originalname).slice(1).toLowerCase()),
  }));
  const badFile = categorized.find((c) => !c.category);
  if (badFile) {
    files.forEach((f) => fs.existsSync(f.path) && fs.unlinkSync(f.path));
    return res.status(400).json({ error: `Dateityp .${badFile.ext || "?"} (${badFile.file.originalname}) wird nicht unterstützt.` });
  }
  const category = categorized[0].category;
  const mixed = categorized.find((c) => c.category !== category);
  if (mixed) {
    files.forEach((f) => fs.existsSync(f.path) && fs.unlinkSync(f.path));
    return res.status(400).json({ error: "Bitte nur Bilder ODER nur Audio-Dateien zusammen hochladen, nicht gemischt." });
  }

  try {
    for (const c of categorized) {
      if (c.ext === "heic" || c.ext === "heif") {
        const png = await imagepresets.heicToPng(await fsp.readFile(c.file.path));
        await fsp.writeFile(c.file.path, png);
      }
    }
  } catch {
    files.forEach((f) => fs.existsSync(f.path) && fs.unlinkSync(f.path));
    return res.status(400).json({ error: "Eine HEIC/HEIF-Datei konnte nicht gelesen werden." });
  }

  const batchJobs = categorized.map(({ file, ext }) => {
    const jobId = crypto.randomUUID();
    jobs.set(jobId, { path: file.path, ext, category, originalName: file.originalname, owner: jobOwner(req), createdAt: Date.now() });
    return { jobId, originalName: file.originalname };
  });

  const targets = targetsFor(category);
  res.json({ jobs: batchJobs, category, targets });
});

app.post("/api/convert-batch", convertInFlight, convertLimit, async (req, res) => {
  // Doppelte Kennungen nur einmal umwandeln, höchstens so viele wie ein Stapel-Upload annimmt.
  const jobIds = Array.isArray(req.body.jobIds) ? [...new Set(req.body.jobIds.map(String))].slice(0, MAX_BATCH_JOBS) : [];
  const target = String(req.body.target || "").toLowerCase();
  if (jobIds.length === 0) return res.status(400).json({ error: "Keine Jobs angegeben" });

  const batchJobs = jobIds.map((id) => ({ id, job: ownJob(req, id) })).filter((x) => x.job && fs.existsSync(x.job.path));
  if (batchJobs.length === 0) {
    return res.status(404).json({ error: "Jobs nicht gefunden oder abgelaufen — bitte erneut hochladen." });
  }
  const allowed = targetsFor(batchJobs[0].job.category);
  if (!allowed.includes(target)) return res.status(400).json({ error: "Ungültiges Zielformat" });

  // Optional "Rechnung-{n}" style stapel-rename — {n} becomes the 1-based position in upload
  // order. Falls back to the original filenames when left empty.
  const renamePattern = typeof req.body.renamePattern === "string" ? req.body.renamePattern.trim() : "";
  const safeRenameBase = (s) => s.replace(/[\\/:*?"<>|]/g, "_").slice(0, 200);

  const outPaths = [];
  const usedNames = new Set();
  const signal = abortOnClose(req, res);
  try {
    for (const [index, { id, job }] of batchJobs.entries()) {
      if (signal.aborted) throw new Error("Verbindung geschlossen");
      const outPath = path.join(TMP_DIR, `${id}-out.${target}`);
      await runConversion(job, target, req.body, outPath, signal);
      const base = renamePattern && renamePattern.includes("{n}")
        ? safeRenameBase(renamePattern.replace(/\{n\}/g, String(index + 1)))
        : job.originalName.replace(/\.[^./]+$/, "");
      let downloadName = `${base}.${target}`;
      let n = 2;
      while (usedNames.has(downloadName)) {
        downloadName = `${base}-${n}.${target}`;
        n++;
      }
      usedNames.add(downloadName);
      outPaths.push({ outPath, downloadName, id });
    }
  } catch (err) {
    console.error("batch convert error", err);
    outPaths.forEach((o) => fs.existsSync(o.outPath) && fs.unlinkSync(o.outPath));
    return res.status(500).json({ error: "Umwandlung fehlgeschlagen — ist jede Datei wirklich gültig?" });
  }

  res.attachment("umgewandelt.zip");
  const archive = archiver("zip");
  archive.on("error", (err) => {
    console.error("zip error", err);
    if (!res.headersSent) res.status(500).end();
  });
  archive.pipe(res);
  for (const { outPath, downloadName } of outPaths) {
    archive.file(outPath, { name: downloadName });
  }
  await archive.finalize();

  for (const { id } of batchJobs) {
    const job = jobs.get(id);
    if (job && fs.existsSync(job.path)) fs.unlinkSync(job.path);
    jobs.delete(id);
  }
  outPaths.forEach((o) => fs.existsSync(o.outPath) && fs.unlinkSync(o.outPath));
});

// --- Neue Werkzeuge (Dokumente/PDF/OCR/Zertifikate/.msg/Zeichensatz/Datenformate/Kontakte/Bilder) ---
// Alle Endpunkte hier sind bewusst "single-shot": Datei rein, Ergebnis direkt zurück — kein
// Job-Zwischenspeicher wie beim Bild/Audio/Video-Flow oben, weil keines dieser Werkzeuge einen
// echten zweiten Schritt zwischen Hochladen und Ergebnis braucht (Seitenzahl/Metadaten holt sich
// die Oberfläche notfalls mit einem zweiten, ebenso zustandslosen Aufruf).

function userErr(msg) {
  const e = new Error(msg);
  e.userFacing = true;
  return e;
}

function asyncRoute(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch((err) => {
      if (err && err.userFacing) return res.status(err.status || 400).json({ error: err.message });
      console.error(err);
      res.status(500).json({ error: "Serverfehler bei der Umwandlung." });
    });
  };
}

function requireFile(req) {
  if (!req.file) throw userErr("Keine Datei erhalten.");
  return req.file;
}

function extOf(name) {
  return path.extname(name || "").slice(1).toLowerCase();
}

function checkMagic(ext, buf) {
  if (!sniffOk(ext, buf)) throw userErr(`Datei sieht nicht wie eine echte .${ext}-Datei aus.`);
}

function sendBuffer(res, buf, filename, mime) {
  res.set("Content-Type", mime || "application/octet-stream");
  res.set("Content-Disposition", `attachment; filename="${encodeURIComponent(filename)}"`);
  res.send(buf);
}

async function sendZipFiles(res, filename, files) {
  res.attachment(filename);
  const archive = archiver("zip");
  archive.on("error", (err) => {
    console.error("zip error", err);
    if (!res.headersSent) res.status(500).end();
  });
  archive.pipe(res);
  for (const f of files) archive.append(f.buf, { name: f.name });
  await archive.finalize();
}

// A7-Audit (Ressourcen absichern): jede Memory-Storage-Route bekommt zusätzlich zu ihrem
// multer-limits.fileSize/files-Deckel den Gesamtgrößen-Vorabcheck (capRequestBytes) vorgeschaltet
// — als kleine Builder-Hülle, damit an den ~15 Aufrufstellen unten (uploadMem.single("file") usw.)
// nichts geändert werden muss; Express fächert ein Array aus Middlewares an einer Aufrufstelle
// automatisch auf.
function memUpload(limits) {
  const instance = multer({ storage: multer.memoryStorage(), limits });
  return {
    single: (field) => [capRequestBytes, instance.single(field)],
    array: (field, maxCount) => [capRequestBytes, instance.array(field, maxCount)],
    fields: (fields) => [capRequestBytes, instance.fields(fields)],
  };
}
const uploadMem = memUpload({ fileSize: 100 * 1024 * 1024 });
const uploadMemMulti = memUpload({ fileSize: 100 * 1024 * 1024, files: 30 });
const uploadCertFields = [capRequestBytes, multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } }).fields([
  { name: "cert", maxCount: 1 },
  { name: "key", maxCount: 1 },
  { name: "chain", maxCount: 1 },
  { name: "pfx", maxCount: 1 },
])];
const uploadWatermarkFields = [capRequestBytes, multer({ storage: multer.memoryStorage(), limits: { fileSize: 30 * 1024 * 1024 } }).fields([
  { name: "file", maxCount: 1 },
  { name: "logo", maxCount: 1 },
])];

// --- Dokumente <-> PDF ---

app.post("/api/documents/info", requireDiskSpace, uploadMem.single("file"), asyncRoute(async (req, res) => {
  const file = requireFile(req);
  const ext = extOf(file.originalname);
  checkMagic(ext, file.buffer);
  const targets = documents.targetsFor(ext);
  if (targets.length === 0) throw userErr(`Dateityp .${ext || "?"} wird nicht unterstützt.`);
  res.json({ ext, label: documents.labelFor(ext), targets });
}));

app.post("/api/documents/convert", documentLimit, requireDiskSpace, uploadMem.single("file"), asyncRoute(async (req, res) => {
  const file = requireFile(req);
  const ext = extOf(file.originalname);
  const target = String(req.body.target || "").toLowerCase();
  checkMagic(ext, file.buffer);
  const out = await documents.convert(file.buffer, ext, target);
  sendBuffer(res, out, file.originalname.replace(/\.[^./]+$/, "") + "." + target, target === "pdf" ? "application/pdf" : undefined);
}));

// --- PDF-Werkzeuge ---

app.post("/api/pdf/info", requireDiskSpace, uploadMem.single("file"), asyncRoute(async (req, res) => {
  const file = requireFile(req);
  checkMagic("pdf", file.buffer);
  res.json(await pdftools.getInfo(file.buffer));
}));

app.post("/api/pdf/merge", requireDiskSpace, uploadMemMulti.array("files", 30), pdfImagesInFlight, pdfImagesLimit, asyncRoute(async (req, res) => {
  const files = req.files || [];
  if (files.length < 2) throw userErr("Bitte mindestens zwei PDFs hochladen.");
  files.forEach((f) => checkMagic("pdf", f.buffer));
  const out = await pdftools.mergePdfs(files.map((f) => f.buffer));
  sendBuffer(res, out, "zusammengefuehrt.pdf", "application/pdf");
}));

app.post("/api/pdf/split", requireDiskSpace, uploadMem.single("file"), pdfImagesInFlight, pdfImagesLimit, asyncRoute(async (req, res) => {
  const file = requireFile(req);
  checkMagic("pdf", file.buffer);
  const parts = await pdftools.splitPdf(file.buffer, req.body.ranges || "");
  if (parts.length === 1) return sendBuffer(res, parts[0].buf, parts[0].name, "application/pdf");
  await sendZipFiles(res, "geteilt.zip", parts.map((p) => ({ name: p.name, buf: p.buf })));
}));

app.post("/api/pdf/rotate", requireDiskSpace, uploadMem.single("file"), pdfImagesInFlight, pdfImagesLimit, asyncRoute(async (req, res) => {
  const file = requireFile(req);
  checkMagic("pdf", file.buffer);
  let rotations = {};
  try {
    rotations = JSON.parse(req.body.rotations || "{}");
  } catch {
    throw userErr("Ungültige Drehungsangabe.");
  }
  const out = await pdftools.rotatePages(file.buffer, rotations);
  sendBuffer(res, out, file.originalname.replace(/\.[^./]+$/, "") + "-gedreht.pdf", "application/pdf");
}));

app.post("/api/pdf/remove-pages", requireDiskSpace, uploadMem.single("file"), pdfImagesInFlight, pdfImagesLimit, asyncRoute(async (req, res) => {
  const file = requireFile(req);
  checkMagic("pdf", file.buffer);
  let pages = [];
  try {
    pages = JSON.parse(req.body.pages || "[]");
  } catch {
    throw userErr("Ungültige Seitenangabe.");
  }
  if (!Array.isArray(pages)) throw userErr("Ungültige Seitenangabe.");
  const out = await pdftools.removePages(file.buffer, pages.map((p) => parseInt(p, 10)));
  sendBuffer(res, out, file.originalname.replace(/\.[^./]+$/, "") + "-bearbeitet.pdf", "application/pdf");
}));

app.post("/api/pdf/compress", requireDiskSpace, uploadMem.single("file"), pdfImagesInFlight, pdfImagesLimit, asyncRoute(async (req, res) => {
  const file = requireFile(req);
  checkMagic("pdf", file.buffer);
  const out = await pdftools.compressPdf(file.buffer, req.body.level || "ebook");
  sendBuffer(res, out, file.originalname.replace(/\.[^./]+$/, "") + "-komprimiert.pdf", "application/pdf");
}));

app.post("/api/pdf/to-images", requireDiskSpace, uploadMem.single("file"), pdfImagesInFlight, pdfImagesLimit, asyncRoute(async (req, res) => {
  const file = requireFile(req);
  checkMagic("pdf", file.buffer);
  const images = await pdftools.pdfToImages(file.buffer, req.body.format || "png", req.body.dpi || 150);
  await sendZipFiles(res, "seiten.zip", images.map((im) => ({ name: im.name, buf: im.buf })));
}));

app.post("/api/pdf/from-images", requireDiskSpace, uploadMemMulti.array("files", 50), pdfImagesInFlight, pdfImagesLimit, asyncRoute(async (req, res) => {
  const files = req.files || [];
  if (files.length === 0) throw userErr("Bitte mindestens ein Bild hochladen.");
  const out = await pdftools.imagesToPdf(files.map((f) => f.buffer));
  sendBuffer(res, out, "bilder.pdf", "application/pdf");
}));

app.post("/api/pdf/metadata", requireDiskSpace, uploadMem.single("file"), asyncRoute(async (req, res) => {
  const file = requireFile(req);
  checkMagic("pdf", file.buffer);
  res.json(await pdftools.getMetadata(file.buffer));
}));

app.post("/api/pdf/metadata/set", requireDiskSpace, uploadMem.single("file"), pdfImagesInFlight, pdfImagesLimit, asyncRoute(async (req, res) => {
  const file = requireFile(req);
  checkMagic("pdf", file.buffer);
  const fields = {};
  for (const k of ["title", "author", "subject", "keywords", "creator", "producer"]) {
    if (req.body[k] !== undefined) fields[k] = String(req.body[k]);
  }
  const out = await pdftools.setMetadata(file.buffer, fields);
  sendBuffer(res, out, file.originalname, "application/pdf");
}));

app.post("/api/pdf/strip-metadata", requireDiskSpace, uploadMem.single("file"), pdfImagesInFlight, pdfImagesLimit, asyncRoute(async (req, res) => {
  const file = requireFile(req);
  checkMagic("pdf", file.buffer);
  const out = await pdftools.stripMetadata(file.buffer);
  sendBuffer(res, out, file.originalname.replace(/\.[^./]+$/, "") + "-ohne-metadaten.pdf", "application/pdf");
}));

app.post("/api/pdf/protect", requireDiskSpace, uploadMem.single("file"), pdfImagesInFlight, pdfImagesLimit, asyncRoute(async (req, res) => {
  const file = requireFile(req);
  checkMagic("pdf", file.buffer);
  const password = String(req.body.password || "");
  if (!password) throw userErr("Bitte ein Passwort angeben.");
  const out = await pdftools.protectPdf(file.buffer, password);
  sendBuffer(res, out, file.originalname.replace(/\.[^./]+$/, "") + "-geschuetzt.pdf", "application/pdf");
}));

app.post("/api/pdf/unprotect", requireDiskSpace, uploadMem.single("file"), pdfImagesInFlight, pdfImagesLimit, asyncRoute(async (req, res) => {
  const file = requireFile(req);
  checkMagic("pdf", file.buffer);
  const out = await pdftools.unprotectPdf(file.buffer, String(req.body.password || ""));
  sendBuffer(res, out, file.originalname.replace(/\.[^./]+$/, "") + "-entsperrt.pdf", "application/pdf");
}));

// --- OCR ---

app.post("/api/ocr", ocrLimit, requireDiskSpace, uploadMem.single("file"), asyncRoute(async (req, res) => {
  const file = requireFile(req);
  const ext = extOf(file.originalname);
  let langs = ["deu", "eng"];
  try {
    const parsed = JSON.parse(req.body.langs || "[]");
    if (Array.isArray(parsed) && parsed.length) langs = parsed;
  } catch {
    // keep default
  }
  const outputType = req.body.outputType === "text" ? "text" : "pdf";
  let result;
  if (ext === "pdf") {
    checkMagic("pdf", file.buffer);
    result = await ocr.ocrPdf(file.buffer, langs, outputType);
  } else {
    result = await ocr.ocrImage(file.buffer, ext, langs, outputType);
  }
  const mime = result.ext === "pdf" ? "application/pdf" : "text/plain; charset=utf-8";
  sendBuffer(res, result.buf, file.originalname.replace(/\.[^./]+$/, "") + "-ocr." + result.ext, mime);
}));

// --- Zertifikate ---

app.post("/api/certs/info", requireDiskSpace, uploadMem.single("file"), asyncRoute(async (req, res) => {
  const file = requireFile(req);
  res.json(await certs.certInfo(file.buffer));
}));

app.post("/api/certs/convert", requireDiskSpace, uploadMem.single("file"), asyncRoute(async (req, res) => {
  const file = requireFile(req);
  const from = String(req.body.from || "PEM").toUpperCase();
  const to = String(req.body.to || "DER").toUpperCase();
  if (!["PEM", "DER"].includes(from) || !["PEM", "DER"].includes(to)) throw userErr("Ungültiges Format.");
  const out = await certs.convertCert(file.buffer, from, to);
  sendBuffer(res, out, file.originalname.replace(/\.[^./]+$/, "") + "." + (to === "PEM" ? "pem" : "der"));
}));

app.post("/api/certs/to-pfx", requireDiskSpace, uploadCertFields, asyncRoute(async (req, res) => {
  const certFile = req.files?.cert?.[0] || null;
  const keyFile = req.files?.key?.[0] || null;
  const chainFile = req.files?.chain?.[0] || null;
  if (!certFile || !keyFile) throw userErr("Bitte Zertifikat und privaten Schlüssel hochladen.");
  const password = String(req.body.password || "");
  if (!password) throw userErr("Bitte ein Passwort für die PFX-Datei angeben.");
  const out = await certs.buildPfx(certFile.buffer, keyFile.buffer, chainFile ? chainFile.buffer : null, password, req.body.name || "cert");
  sendBuffer(res, out, "zertifikat.pfx", "application/x-pkcs12");
}));

app.post("/api/certs/from-pfx", requireDiskSpace, uploadCertFields, asyncRoute(async (req, res) => {
  const pfxFile = req.files?.pfx?.[0] || null;
  if (!pfxFile) throw userErr("Bitte eine PFX/P12-Datei hochladen.");
  const { cert, key, chain } = await certs.splitPfx(pfxFile.buffer, String(req.body.password || ""));
  const files = [
    { name: "zertifikat.pem", buf: cert },
    { name: "schluessel.pem", buf: key },
  ];
  if (chain && chain.length) files.push({ name: "kette.pem", buf: chain });
  await sendZipFiles(res, "pfx-inhalt.zip", files);
}));

// --- Outlook .msg ---

app.post("/api/msg/convert", requireDiskSpace, uploadMem.single("file"), asyncRoute(async (req, res) => {
  const file = requireFile(req);
  checkMagic("msg", file.buffer);
  const result = await msgconvert.convertMsg(file.buffer);
  const safeName = result.subject.replace(/[\\/:*?"<>|]/g, "_").slice(0, 100) || "nachricht";
  const files = [
    { name: `${safeName}.eml`, buf: Buffer.from(result.eml, "utf8") },
    { name: `${safeName}.pdf`, buf: result.pdf },
  ];
  result.attachments.forEach((a) => files.push({ name: `Anhaenge/${a.name}`, buf: a.content }));
  await sendZipFiles(res, `${safeName}.zip`, files);
}));

// --- Zeichensatz / Zeilenenden ---

app.post("/api/text/detect", requireDiskSpace, uploadMem.single("file"), asyncRoute(async (req, res) => {
  const file = requireFile(req);
  res.json(charset.detect(file.buffer));
}));

app.post("/api/text/convert", requireDiskSpace, uploadMem.single("file"), asyncRoute(async (req, res) => {
  const file = requireFile(req);
  const out = charset.convert(file.buffer, {
    fromEncoding: req.body.fromEncoding || undefined,
    toEncoding: req.body.toEncoding || "utf-8",
    toLineEnding: req.body.toLineEnding || "lf",
    addBom: req.body.addBom === "true" || req.body.addBom === true,
  });
  sendBuffer(res, out, file.originalname);
}));

// --- Datenformate ---

app.post("/api/data/parse", requireDiskSpace, uploadMem.single("file"), dataInFlight, uploadLimit, asyncRoute(async (req, res) => {
  const file = requireFile(req);
  const { rows } = await dataformats.parseInput(file.buffer, extOf(file.originalname));
  res.json({ columns: dataformats.columnsOf(rows), rowCount: rows.length, preview: rows.slice(0, 20) });
}));

app.post("/api/data/convert", requireDiskSpace, uploadMem.single("file"), dataInFlight, uploadLimit, asyncRoute(async (req, res) => {
  const file = requireFile(req);
  const target = String(req.body.target || "").toLowerCase();
  let columns;
  try {
    columns = req.body.columns ? JSON.parse(req.body.columns) : undefined;
  } catch {
    columns = undefined;
  }
  const { rows } = await dataformats.parseInput(file.buffer, extOf(file.originalname));
  const out = await dataformats.buildOutput(rows, target, { columns });
  const mime = target === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : undefined;
  sendBuffer(res, out, file.originalname.replace(/\.[^./]+$/, "") + "." + target, mime);
}));

// --- Kontakte (allgemein: vCard/LDIF/Google-CSV/Outlook-CSV/XLSX) ---

app.post("/api/contacts2/convert", requireDiskSpace, uploadMem.single("file"), dataInFlight, uploadLimit, asyncRoute(async (req, res) => {
  const file = requireFile(req);
  const target = String(req.body.target || "vcard");
  let records = await contacts2.parseToRecords(file.buffer, extOf(file.originalname));
  let mergedCount = 0;
  if (req.body.dedupe === "true" || req.body.dedupe === true) {
    const result = contacts2.dedupeRecords(records);
    records = result.records;
    mergedCount = result.mergedCount;
  }
  const { buf, ext: outExt } = await contacts2.buildFromRecords(records, target, { version: req.body.vcardVersion });
  res.json({
    count: records.length,
    mergedCount,
    preview: records.slice(0, 5),
    filename: file.originalname.replace(/\.[^./]+$/, "") + "." + outExt,
    fileBase64: buf.toString("base64"),
  });
}));

// --- Bild-Presets, Wasserzeichen, Favicon-Set ---

app.post("/api/images/preset", requireDiskSpace, uploadMem.single("file"), pdfImagesInFlight, pdfImagesLimit, asyncRoute(async (req, res) => {
  const file = requireFile(req);
  const { buf, format } = await imagepresets.applyPreset(file.buffer, req.body.preset || "web");
  sendBuffer(res, buf, file.originalname.replace(/\.[^./]+$/, "") + "." + format, "image/" + format);
}));

app.post("/api/images/strip-exif", requireDiskSpace, uploadMem.single("file"), pdfImagesInFlight, pdfImagesLimit, asyncRoute(async (req, res) => {
  const file = requireFile(req);
  const ext = extOf(file.originalname);
  const format = ext === "jpg" ? "jpeg" : ["jpeg", "png", "webp", "tiff", "avif"].includes(ext) ? ext : "jpeg";
  const out = await imagepresets.stripExif(file.buffer, format);
  sendBuffer(res, out, file.originalname, "image/" + format);
}));

app.post("/api/images/watermark", requireDiskSpace, uploadWatermarkFields, pdfImagesInFlight, pdfImagesLimit, asyncRoute(async (req, res) => {
  const file = req.files?.file?.[0] || null;
  if (!file) throw userErr("Keine Datei erhalten.");
  let out;
  if (req.body.type === "image") {
    const logo = req.files?.logo?.[0] || null;
    if (!logo) throw userErr("Bitte ein Logo-Bild hochladen.");
    out = await imagepresets.watermarkImage(file.buffer, logo.buffer, { position: req.body.position, scale: parseFloat(req.body.scale) || 0.2 });
  } else {
    if (!String(req.body.text || "").trim()) throw userErr("Bitte einen Text für das Wasserzeichen eingeben.");
    out = await imagepresets.watermarkText(file.buffer, { text: req.body.text || "", position: req.body.position, opacity: parseFloat(req.body.opacity) });
  }
  const meta = await sharp(out).metadata();
  sendBuffer(res, out, file.originalname, "image/" + meta.format);
}));

app.post("/api/images/favicon-set", requireDiskSpace, uploadMem.single("file"), pdfImagesInFlight, pdfImagesLimit, asyncRoute(async (req, res) => {
  const file = requireFile(req);
  const set = await imagepresets.faviconSet(file.buffer);
  await sendZipFiles(res, "favicon-set.zip", Object.entries(set).map(([name, buf]) => ({ name, buf })));
}));

// HTML nie aus dem Cache: sonst laufen nach einem Deploy bis zu 5 min alte Seite + neue Skripte.
app.use(express.static(path.join(__dirname, "public"), { maxAge: "5m", setHeaders: (res, filePath) => { if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache"); } }));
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

// Safety net: under Node >= 15 an unhandled rejection terminates the process outright. The error
// middleware above covers the request path; this only catches a rejection genuinely outside any
// request (a background job, a stray promise).
process.on("unhandledRejection", (err) => {
  console.error("Unhandled rejection (outside any request, service kept running):", err);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`convert listening on ${PORT}`));
