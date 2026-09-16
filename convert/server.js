const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { execFile } = require("child_process");
const multer = require("multer");
const sharp = require("sharp");
const archiver = require("archiver");
const { convertContacts } = require("./contacts");

const app = express();

// Unauthenticated liveness probe for Docker's healthcheck (runs from inside the container via
// localhost, never reachable from outside it) — registered before the internal-secret gate so
// it does not need X-Internal-Auth. Reveals nothing but process liveness.
app.get("/healthz", (req, res) => res.status(200).send("ok"));

// --- Interne Aufruf-Sperre ---
// Dieser Dienst hat keine eigene Anmeldung: er vertraut den X-Authentik-*-Headern, die Caddy
// nach bestandener forward_auth-Pruefung setzt. Alles im web-Netz kann diesen Container aber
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

const TMP_DIR = "/tmp/convert-jobs";
if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true });

// Jobs are ephemeral (cleaned up right after conversion, or by the 30-min sweep below), but a
// burst of large uploads/batches landing at once can still fill the disk before that cleanup
// runs. Refuse new uploads outright once free space gets tight, rather than letting the disk
// fill and take every other service on the host down with it.
const MIN_FREE_DISK = 3 * 1024 * 1024 * 1024; // 3 GB
function requireDiskSpace(req, res, next) {
  const stat = fs.statfsSync(TMP_DIR);
  if (stat.bavail * stat.bsize < MIN_FREE_DISK) {
    return res.status(507).json({ error: "Server-Speicher ist knapp — bitte später erneut versuchen." });
  }
  next();
}

// Authentik sends UTF-8 header values, but Node's http parser decodes headers as latin1 —
// re-decode to fix mangled umlauts etc. in names.
function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}

function currentUser(req) {
  return headerUtf8(req, "X-Authentik-Email") || headerUtf8(req, "X-Authentik-Username") || "unbekannt";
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
const IMAGE_EXT = ["jpg", "jpeg", "png", "webp", "avif", "tiff", "tif", "gif"];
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

app.post("/api/upload", requireDiskSpace, upload.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Keine Datei erhalten" });
  const ext = path.extname(req.file.originalname).slice(1).toLowerCase();
  const category = categoryFor(ext);
  if (!category) {
    fs.unlinkSync(req.file.path);
    return res.status(400).json({ error: `Dateityp .${ext || "?"} wird nicht unterstützt (nur Bilder oder Audio).` });
  }
  const jobId = crypto.randomUUID();
  jobs.set(jobId, {
    path: req.file.path,
    ext,
    category,
    originalName: req.file.originalname,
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

// Shared by the single-file and batch endpoints — does the actual sharp/ffmpeg work for one job
// and returns the output path, or throws. Callers own cleanup of both job.path and the result.
async function runConversion(job, target, body, outPath) {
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
    args.push(outPath);
    await new Promise((resolve, reject) => {
      execFile("ffmpeg", args, (err) => (err ? reject(err) : resolve()));
    });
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
    await new Promise((resolve, reject) => {
      execFile("ffmpeg", args, (err) => (err ? reject(err) : resolve()));
    });
  }
}

app.post("/api/convert/:jobId", async (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job || !fs.existsSync(job.path)) {
    return res.status(404).json({ error: "Job nicht gefunden oder abgelaufen — bitte erneut hochladen." });
  }
  const target = String(req.body.target || "").toLowerCase();
  const allowed = targetsFor(job.category);
  if (!allowed.includes(target)) return res.status(400).json({ error: "Ungültiges Zielformat" });

  const outPath = path.join(TMP_DIR, `${req.params.jobId}-out.${target}`);
  try {
    await runConversion(job, target, req.body, outPath);
  } catch (err) {
    console.error("convert error", err);
    if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
    return res.status(500).json({ error: "Umwandlung fehlgeschlagen — ist die Datei wirklich gültig?" });
  }

  const downloadName = job.originalName.replace(/\.[^./]+$/, "") + "." + target;
  res.download(outPath, downloadName, () => {
    if (fs.existsSync(job.path)) fs.unlinkSync(job.path);
    if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
    jobs.delete(req.params.jobId);
  });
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

app.post("/api/contacts/convert", uploadContacts.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Keine Datei erhalten" });
  const ext = path.extname(req.file.originalname).slice(1).toLowerCase();
  if (!CONTACTS_EXT.includes(ext)) {
    return res.status(400).json({ error: `Dateityp .${ext || "?"} wird nicht unterstützt (nur CSV oder Excel).` });
  }
  try {
    const result = await convertContacts(req.file.buffer, ext);
    res.json(result);
  } catch (err) {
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

app.post("/api/upload-batch", requireDiskSpace, uploadBatch.array("files", 20), (req, res) => {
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

  const batchJobs = categorized.map(({ file, ext }) => {
    const jobId = crypto.randomUUID();
    jobs.set(jobId, { path: file.path, ext, category, originalName: file.originalname, createdAt: Date.now() });
    return { jobId, originalName: file.originalname };
  });

  const targets = targetsFor(category);
  res.json({ jobs: batchJobs, category, targets });
});

app.post("/api/convert-batch", async (req, res) => {
  const jobIds = Array.isArray(req.body.jobIds) ? req.body.jobIds : [];
  const target = String(req.body.target || "").toLowerCase();
  if (jobIds.length === 0) return res.status(400).json({ error: "Keine Jobs angegeben" });

  const batchJobs = jobIds.map((id) => ({ id, job: jobs.get(id) })).filter((x) => x.job && fs.existsSync(x.job.path));
  if (batchJobs.length === 0) {
    return res.status(404).json({ error: "Jobs nicht gefunden oder abgelaufen — bitte erneut hochladen." });
  }
  const allowed = targetsFor(batchJobs[0].job.category);
  if (!allowed.includes(target)) return res.status(400).json({ error: "Ungültiges Zielformat" });

  const outPaths = [];
  const usedNames = new Set();
  try {
    for (const { id, job } of batchJobs) {
      const outPath = path.join(TMP_DIR, `${id}-out.${target}`);
      await runConversion(job, target, req.body, outPath);
      let downloadName = job.originalName.replace(/\.[^./]+$/, "") + "." + target;
      let n = 2;
      while (usedNames.has(downloadName)) {
        downloadName = job.originalName.replace(/\.[^./]+$/, "") + `-${n}.` + target;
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

app.use(express.static(path.join(__dirname, "public"), { maxAge: "5m" }));
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`convert listening on ${PORT}`));
