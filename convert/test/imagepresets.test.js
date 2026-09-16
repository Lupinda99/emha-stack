const { test } = require("node:test");
const assert = require("node:assert/strict");
const sharp = require("sharp");
const { execFileSync } = require("node:child_process");
const imagepresets = require("../imagepresets");

async function bigPhoto(width = 4000, height = 3000) {
  return sharp({ create: { width, height, channels: 3, background: { r: 200, g: 50, b: 50 } } })
    .jpeg()
    .withMetadata({ exif: { IFD0: { Copyright: "Test" } }, orientation: 1 })
    .toBuffer();
}

function hasBinary(cmd) {
  try {
    execFileSync(process.platform === "win32" ? "where" : "which", [cmd], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

test("applyPreset 'email' resizes and stays under the byte limit", async () => {
  const src = await bigPhoto();
  const { buf, format } = await imagepresets.applyPreset(src, "email");
  assert.equal(format, "jpeg");
  assert.ok(buf.length <= imagepresets.PRESETS.email.maxBytes, `${buf.length} should be <= ${imagepresets.PRESETS.email.maxBytes}`);
  const meta = await sharp(buf).metadata();
  assert.ok(meta.width <= imagepresets.PRESETS.email.maxDim);
});

test("applyPreset 'web' converts to WebP within the max dimension", async () => {
  const src = await bigPhoto();
  const { buf, format } = await imagepresets.applyPreset(src, "web");
  assert.equal(format, "webp");
  const meta = await sharp(buf).metadata();
  assert.ok(meta.width <= imagepresets.PRESETS.web.maxDim);
});

test("applyPreset rejects an unknown preset name", async () => {
  const src = await bigPhoto(100, 100);
  await assert.rejects(() => imagepresets.applyPreset(src, "nope"), /Preset/);
});

test("applyPreset strips EXIF metadata as a side effect", async () => {
  const src = await bigPhoto(200, 200);
  const srcMeta = await sharp(src).metadata();
  assert.ok(srcMeta.exif, "fixture should actually carry EXIF to make this test meaningful");
  const { buf } = await imagepresets.applyPreset(src, "doku");
  const outMeta = await sharp(buf).metadata();
  assert.equal(outMeta.exif, undefined);
});

test("stripExif re-encodes without metadata, same format", async () => {
  const src = await bigPhoto(200, 200);
  const out = await imagepresets.stripExif(src, "jpeg");
  const meta = await sharp(out).metadata();
  assert.equal(meta.format, "jpeg");
  assert.equal(meta.exif, undefined);
});

test("watermarkText composites without throwing and changes pixel data", async () => {
  const src = await sharp({ create: { width: 400, height: 300, channels: 3, background: "white" } }).png().toBuffer();
  const out = await imagepresets.watermarkText(src, { text: "emha.app", position: "bottom-right", opacity: 0.7 });
  assert.notDeepEqual(out, src);
  const meta = await sharp(out).metadata();
  assert.equal(meta.width, 400);
});

test("watermarkImage composites a logo onto the base image", async () => {
  const base = await sharp({ create: { width: 400, height: 300, channels: 3, background: "white" } }).png().toBuffer();
  const logo = await sharp({ create: { width: 100, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toBuffer();
  const out = await imagepresets.watermarkImage(base, logo, { position: "top-left", scale: 0.25 });
  assert.notDeepEqual(out, base);
});

test("faviconSet produces an ico plus the expected PNG sizes and a manifest", async () => {
  const src = await sharp({ create: { width: 512, height: 512, channels: 3, background: "blue" } }).png().toBuffer();
  const set = await imagepresets.faviconSet(src);
  assert.ok(set["favicon.ico"].length > 0);
  assert.equal(set["favicon.ico"].slice(0, 4).toString("hex"), "00000100"); // ICO magic
  const meta192 = await sharp(set["icon-192.png"]).metadata();
  assert.equal(meta192.width, 192);
  const manifest = JSON.parse(set["site.webmanifest"].toString("utf8"));
  assert.equal(manifest.icons.length, 2);
});

// test/fixtures/sample.heic is copied from strukturag/libheif's own examples (LGPL-3.0).
test("heicToPng converts a real HEIC file (skipped if heif-convert is not installed)", async (t) => {
  if (!hasBinary("heif-convert")) {
    t.skip("heif-convert not available in this environment (present in the Docker image)");
    return;
  }
  const path = require("node:path");
  const src = require("node:fs").readFileSync(path.join(__dirname, "fixtures/sample.heic"));
  const png = await imagepresets.heicToPng(src);
  const meta = await sharp(png).metadata();
  assert.equal(meta.format, "png");
  assert.ok(meta.width > 0 && meta.height > 0);
});
