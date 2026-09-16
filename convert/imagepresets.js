// Bild-Presets, Wasserzeichen, HEIC-Eingang, EXIF/GPS-Entfernung, Favicon-Set. Sharp verwirft
// Metadaten (EXIF inkl. GPS) bei jeder Umwandlung ohnehin, solange .withMetadata() nicht
// aufgerufen wird — das gilt für alles hier, nicht nur für den eigenen "EXIF entfernen"-Knopf.
const sharp = require("sharp");
const pngToIco = require("png-to-ico");
const path = require("path");
const fs = require("fs");
const fsp = fs.promises;
const { runProcess, tmpSubdir, rmrf } = require("./lib");

function userErr(msg) {
  const e = new Error(msg);
  e.userFacing = true;
  return e;
}

const PRESETS = {
  email: { label: "Für E-Mail", maxDim: 1600, maxBytes: 500 * 1024, format: "jpeg" },
  web: { label: "Für Web", maxDim: 1920, quality: 80, format: "webp" },
  doku: { label: "Für Doku", maxDim: 2000, quality: 85, format: "jpeg" },
};

// Binary-searches JPEG/WebP quality down until the result fits maxBytes, or gives up at quality 30
// (a hard floor beyond which the image degrades to uselessness rather than more room saved).
async function encodeUnderLimit(pipeline, format, maxBytes) {
  let lo = 30, hi = 92, best = null;
  while (lo <= hi) {
    const q = Math.round((lo + hi) / 2);
    const buf = await pipeline.clone().toFormat(format, { quality: q }).toBuffer();
    if (buf.length <= maxBytes) {
      best = buf;
      lo = q + 1;
    } else {
      hi = q - 1;
    }
  }
  return best || (await pipeline.clone().toFormat(format, { quality: 30 }).toBuffer());
}

async function applyPreset(buf, presetName) {
  const preset = PRESETS[presetName];
  if (!preset) throw userErr("Unbekanntes Preset.");
  let pipeline = sharp(buf).rotate().resize({ width: preset.maxDim, height: preset.maxDim, fit: "inside", withoutEnlargement: true });
  if (preset.maxBytes) {
    return { buf: await encodeUnderLimit(pipeline, preset.format, preset.maxBytes), format: preset.format };
  }
  const outBuf = await pipeline.toFormat(preset.format, { quality: preset.quality }).toBuffer();
  return { buf: outBuf, format: preset.format };
}

async function stripExif(buf, format) {
  // Re-encoding without .withMetadata() already drops EXIF/GPS/ICC — this is just that, explicit.
  return sharp(buf).rotate().toFormat(format).toBuffer();
}

const WATERMARK_POSITIONS = {
  "top-left": "northwest", "top-right": "northeast",
  "bottom-left": "southwest", "bottom-right": "southeast",
  center: "centre",
};

async function watermarkText(buf, { text, position, opacity }) {
  const meta = await sharp(buf).metadata();
  const w = meta.width || 800;
  const fontSize = Math.max(14, Math.round(w / 25));
  const pad = Math.round(fontSize * 0.6);
  const safe = String(text || "").slice(0, 200).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const textWidth = Math.min(w - pad * 2, safe.length * fontSize * 0.6 + pad * 2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(textWidth)}" height="${fontSize + pad}">
    <text x="${pad / 2}" y="${fontSize}" font-family="DejaVu Sans, sans-serif" font-size="${fontSize}"
      fill="white" fill-opacity="${opacity ?? 0.6}" stroke="black" stroke-opacity="${(opacity ?? 0.6) * 0.5}" stroke-width="1">${safe}</text>
  </svg>`;
  return sharp(buf).rotate().composite([{ input: Buffer.from(svg), gravity: WATERMARK_POSITIONS[position] || "southeast" }]).toBuffer();
}

async function watermarkImage(buf, logoBuf, { position, scale }) {
  const meta = await sharp(buf).metadata();
  const targetW = Math.round((meta.width || 800) * (scale || 0.2));
  const logo = await sharp(logoBuf).resize({ width: targetW }).toBuffer();
  return sharp(buf).rotate().composite([{ input: logo, gravity: WATERMARK_POSITIONS[position] || "southeast" }]).toBuffer();
}

// HEIC/HEIF has no license-free decoder in sharp's bundled libvips — shell out to libheif's own
// CLI (apt package libheif-examples) to get a PNG we can then hand to sharp like anything else.
// heif-convert silently writes "out-1.png", "out-2.png", … instead of the requested filename
// whenever the container holds more than one image — real iPhone photos routinely do this (a
// full-size image plus an embedded thumbnail) — so the plain outPath must not be assumed to exist;
// look for the first numbered variant too and use that (the primary/full-size image is always #1).
async function heicToPng(buf) {
  const dir = tmpSubdir();
  const inPath = path.join(dir, "in.heic");
  const outPath = path.join(dir, "out.png");
  await fsp.writeFile(inPath, buf);
  try {
    await runProcess("heif-convert", [inPath, outPath], { timeoutMs: 30000 });
    const actualPath = fs.existsSync(outPath) ? outPath : path.join(dir, "out-1.png");
    if (!fs.existsSync(actualPath)) throw new Error("no output produced");
    return await fsp.readFile(actualPath);
  } catch {
    throw userErr("HEIC/HEIF-Datei konnte nicht gelesen werden.");
  } finally {
    rmrf(dir);
  }
}

async function faviconSet(buf) {
  const base = sharp(buf).rotate();
  const [png16, png32, png48, png180, png192, png512] = await Promise.all(
    [16, 32, 48, 180, 192, 512].map((size) => base.clone().resize(size, size, { fit: "cover" }).png().toBuffer())
  );
  const ico = await pngToIco([png16, png32, png48]);
  const manifest = JSON.stringify(
    {
      icons: [
        { src: "icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "icon-512.png", sizes: "512x512", type: "image/png" },
      ],
    },
    null,
    2
  );
  return {
    "favicon.ico": ico,
    "apple-touch-icon.png": png180,
    "icon-192.png": png192,
    "icon-512.png": png512,
    "site.webmanifest": Buffer.from(manifest, "utf8"),
  };
}

module.exports = { PRESETS, applyPreset, stripExif, watermarkText, watermarkImage, heicToPng, faviconSet };
