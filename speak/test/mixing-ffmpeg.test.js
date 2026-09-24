// Echter ffmpeg-Probelauf (kein Stub): synthetischer Ton per lavfi (kein Piper/keine Cloud-Engine
// nötig), Concat mit Stille (Pausen-Pipeline) und Musikmischung (Ducking/Vor-Nachlauf) jeweils
// wirklich ausgeführt, danach per ffprobe geprüft. Läuft nur im App-Image (ffmpeg/ffprobe
// installiert, siehe Dockerfile) — außerhalb (z. B. lokal ohne Container) überspringt sich der
// Test selbst, statt mit "ffmpeg: command not found" fehlzuschlagen.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, execFile } = require("node:child_process");
const mixing = require("../lib/mixing");
const synth = require("../synth");
const presetsMod = require("../presets");

function ffmpegAvailable() {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    execFile("ffmpeg", args, (err, stdout, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve()));
  });
}

// lavfi-Sinuston fester Länge -> WAV-Datei, ohne Piper oder eine Cloud-Engine anzufassen.
function synthTone(outPath, seconds, freq) {
  return runFfmpeg(["-y", "-loglevel", "error", "-f", "lavfi", "-i", `sine=frequency=${freq}:duration=${seconds}`, outPath]);
}

function ffprobeStream(filePath) {
  return new Promise((resolve, reject) => {
    execFile(
      "ffprobe",
      ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name,sample_rate,channels", "-show_entries", "format=duration", "-of", "json", filePath],
      (err, stdout) => (err ? reject(err) : resolve(JSON.parse(stdout)))
    );
  });
}

if (!ffmpegAvailable()) {
  test("mixing-ffmpeg: übersprungen (kein ffmpeg auf PATH, kein App-Image)", { skip: true }, () => {});
} else {
  test("buildConcatArgs, real ausgeführt: Sprache + Pause + Sprache ergibt die erwartete Gesamtlänge", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "speak-mix-concat-"));
    const a = path.join(dir, "a.wav");
    const b = path.join(dir, "b.wav");
    const out = path.join(dir, "out.wav");
    await synthTone(a, 2, 440);
    await synthTone(b, 1.5, 330);
    await runFfmpeg(
      mixing.buildConcatArgs([{ type: "audio", path: a }, { type: "silence", seconds: 1 }, { type: "audio", path: b }], out)
    );
    const info = await ffprobeStream(out);
    const duration = parseFloat(info.format.duration);
    // 2s Sprache + 1s Pause + 1.5s Sprache = 4.5s, etwas ffmpeg-Encoder-Spielraum zulassen.
    assert.ok(Math.abs(duration - 4.5) < 0.15, `Dauer war ${duration}, erwartet ~4.5s`);
    assert.equal(info.streams[0].channels, 1);
  });

  test("buildMixArgs, real ausgeführt: Musikbett wird auf leadIn+Sprache+leadOut zugeschnitten (mit Loop bei kurzem Bett)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "speak-mix-music-"));
    const speech = path.join(dir, "speech.wav");
    const music = path.join(dir, "music.wav");
    const out = path.join(dir, "mixed.wav");
    await synthTone(speech, 2, 440); // "Sprache"
    await synthTone(music, 1, 220); // kürzer als die Ziellänge -> muss per -stream_loop wiederholt werden
    const speechDurationSeconds = await synth.probeDurationSeconds(speech);
    await runFfmpeg(
      mixing.buildMixArgs({ speechPath: speech, musicPath: music, outputPath: out, speechDurationSeconds, leadIn: 1, leadOut: 1, fadeSeconds: 0.3, duckDb: -18 })
    );
    const info = await ffprobeStream(out);
    const duration = parseFloat(info.format.duration);
    // 1s Vorlauf + ~2s Sprache + 1s Nachlauf = ~4s
    assert.ok(Math.abs(duration - 4) < 0.2, `Dauer war ${duration}, erwartet ~4s`);
  });

  test("volle Pipeline (mixWithMusicBed-Äquivalent über enforcePhoneFormat): 8 kHz, mono, Länge = Sprache + Vor/Nachlauf", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "speak-mix-full-"));
    const speech = path.join(dir, "speech.wav");
    const music = path.join(dir, "music.wav");
    const mixed = path.join(dir, "mixed.wav");
    const final = path.join(dir, "final.wav");
    await synthTone(speech, 3, 440);
    await synthTone(music, 2, 220);
    const speechDurationSeconds = await synth.probeDurationSeconds(speech);
    const leadIn = 1.5;
    const leadOut = 1.5;
    await runFfmpeg(
      mixing.buildMixArgs({ speechPath: speech, musicPath: music, outputPath: mixed, speechDurationSeconds, leadIn, leadOut, fadeSeconds: 0.5, duckDb: -18 })
    );
    const preset = presetsMod.resolvePreset("generic");
    await synth.enforcePhoneFormat(mixed, final, preset, "16", 1);
    await synth.verifyPhoneFormat(final, preset, "16");
    const info = await ffprobeStream(final);
    assert.equal(info.streams[0].codec_name, "pcm_s16le");
    assert.equal(String(info.streams[0].sample_rate), "8000");
    assert.equal(info.streams[0].channels, 1);
    const duration = parseFloat(info.format.duration);
    const expected = leadIn + speechDurationSeconds + leadOut;
    assert.ok(Math.abs(duration - expected) < 0.2, `Dauer war ${duration}, erwartet ~${expected}`);
  });
}
