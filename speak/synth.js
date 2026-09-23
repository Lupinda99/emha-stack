// Die eigentliche Sprachausgabe-Pipeline (Engine-Aufruf + Telefonanlagen-Format erzwingen +
// verifizieren) — eigenes Modul, damit server.js (HTTP-Endpunkte) und seed-demo.js (Kommandozeile,
// keine offene Portbindung) exakt dieselbe Funktion aufrufen und nie zwei leicht unterschiedliche
// Implementierungen des Formats driften.
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const elevenlabsMod = require("./elevenlabs-voices");

const PIPER_BIN = "/opt/piper/piper";
const VOICES_DIR = "/opt/voices";

function escapeXml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
}

function runPiper(text, voiceId, speed, outPath) {
  return new Promise((resolve, reject) => {
    const modelPath = path.join(VOICES_DIR, voiceId, "model.onnx");
    // User-facing "speed" is intuitive (>1 = faster); Piper's own --length-scale is the inverse
    // (it scales duration, so a smaller number means faster speech).
    const lengthScale = Number.isFinite(speed) && speed > 0 ? 1 / speed : 1;
    const child = execFile(
      PIPER_BIN,
      ["--model", modelPath, "--output_file", outPath, "--length_scale", String(lengthScale)],
      (err) => (err ? reject(err) : resolve())
    );
    child.stdin.write(text);
    child.stdin.end();
  });
}

async function synthesizeAzure(text, voiceId) {
  const key = process.env.AZURE_SPEECH_KEY;
  const region = process.env.AZURE_SPEECH_REGION;
  if (!key || !region) {
    const err = new Error("Azure Speech ist auf diesem Server nicht konfiguriert (Key/Region fehlen).");
    err.code = "NO_API_KEY";
    throw err;
  }
  // Requesting Azure's own high-quality PCM output rather than its 8kHz option deliberately —
  // the same enforcePhoneFormat() ffmpeg pass downsamples every engine's raw output uniformly,
  // so engine-specific output-format quirks never leak into the shared pipeline.
  const locale = voiceId.split("-").slice(0, 2).join("-"); // "de-DE-ConradNeural" -> "de-DE"
  // Every interpolated value gets escaped, not just the spoken text — voiceId/locale come in from
  // the request body and would otherwise be able to inject SSML markup of their own.
  const ssml = `<speak version='1.0' xml:lang='${escapeXml(locale)}'><voice xml:lang='${escapeXml(locale)}' name='${escapeXml(voiceId)}'>${escapeXml(text)}</voice></speak>`;
  let res;
  try {
    res = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: "POST",
      headers: {
        "Ocp-Apim-Subscription-Key": key,
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": "riff-24khz-16bit-mono-pcm",
        "User-Agent": `${process.env.DOMAIN || "localhost"}-speak`,
      },
      body: ssml,
    });
  } catch (err) {
    const e = new Error("Azure Speech nicht erreichbar.");
    e.code = "AZURE_ERROR";
    throw e;
  }
  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    const err = new Error(bodyText || `Azure-Fehler (${res.status})`);
    err.code = res.status === 401 || res.status === 403 ? "NO_API_KEY" : "AZURE_ERROR";
    throw err;
  }
  return Buffer.from(await res.arrayBuffer());
}

async function synthesizeElevenLabs(text, voiceId, modelKey) {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) {
    const err = new Error("ElevenLabs ist auf diesem Server nicht konfiguriert (kein API-Key hinterlegt).");
    err.code = "NO_API_KEY";
    throw err;
  }
  // Unknown/missing keys fall back to the default model inside resolveElevenLabsModel().
  const model = elevenlabsMod.resolveElevenLabsModel(modelKey);
  const body = { text, model_id: model.id };
  // language_code is rejected by eleven_multilingual_v2 ("not supported for multilingual_v2
  // models" per ElevenLabs' own API docs) but improves language enforcement/text normalization on
  // the Flash/Turbo v2.5 models — only sent when the chosen model actually accepts it.
  if (model.supportsLanguageCode) body.language_code = "de";
  let res;
  try {
    res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
      method: "POST",
      headers: { "xi-api-key": apiKey, "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify(body),
    });
  } catch (err) {
    const e = new Error("ElevenLabs nicht erreichbar.");
    e.code = "ELEVENLABS_ERROR";
    throw e;
  }
  if (!res.ok) {
    let detail = null;
    try {
      detail = await res.json();
    } catch {
      /* non-JSON error body, fall through to generic message */
    }
    const mapped = elevenlabsMod.mapElevenLabsError(res.status, detail);
    const err = new Error(mapped.message);
    err.code = mapped.code;
    throw err;
  }
  return Buffer.from(await res.arrayBuffer());
}

// Zielformat ist je Preset (Telefonanlagen-Presets, presets.js) unterschiedlich — der
// "generic"-Preset ist das bisherige Verhalten (8 kHz/mono/PCM, 8- oder 16-bit per Checkbox),
// alle anderen legen Samplerate/Codec fest nach Herstellervorgabe vor.
function buildAudioFilter(volume) {
  const v = parseFloat(volume);
  const filters = ["loudnorm=I=-16:TP=-1.5:LRA=11"];
  if (Number.isFinite(v) && v > 0 && Math.abs(v - 1) > 0.01) filters.push(`volume=${v}`);
  return filters.join(",");
}

function codecForPreset(preset, bitDepth) {
  if (preset.id === "generic") return bitDepth === "8" ? "pcm_u8" : "pcm_s16le";
  return preset.codec;
}

function enforcePhoneFormat(inputPath, outputPath, preset, bitDepth, volume) {
  const codec = codecForPreset(preset, bitDepth);
  const af = buildAudioFilter(volume);
  return new Promise((resolve, reject) => {
    execFile(
      "ffmpeg",
      ["-y", "-loglevel", "error", "-i", inputPath, "-ar", String(preset.sampleRate), "-ac", String(preset.channels), "-acodec", codec, "-af", af, outputPath],
      (err) => (err ? reject(err) : resolve())
    );
  });
}

function verifyPhoneFormat(filePath, preset, bitDepth) {
  const expectedCodec = codecForPreset(preset, bitDepth);
  return new Promise((resolve, reject) => {
    execFile(
      "ffprobe",
      ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name,sample_rate,channels", "-of", "json", filePath],
      (err, stdout) => {
        if (err) return reject(new Error("ffprobe fehlgeschlagen"));
        let info;
        try {
          info = JSON.parse(stdout).streams[0];
        } catch {
          return reject(new Error("ffprobe-Ausgabe unlesbar"));
        }
        if (
          !info ||
          info.codec_name !== expectedCodec ||
          String(info.sample_rate) !== String(preset.sampleRate) ||
          info.channels !== preset.channels
        ) {
          return reject(
            new Error(
              `Format-Verifikation fehlgeschlagen: ${info ? `${info.codec_name}, ${info.sample_rate} Hz, ${info.channels} Kanal/Kanäle` : "keine Audiospur"}`
            )
          );
        }
        resolve(info);
      }
    );
  });
}

// Shared by the live-preview endpoint, the "save to library" endpoint and seed-demo.js, so what
// you hear during preview is exactly what gets stored and exactly what the demo seed produces —
// same principle as the pre-rebuild version, now spanning three possible source engines that all
// funnel through the same format-enforcement step.
const ENGINES = ["azure", "elevenlabs", "piper"];
function resolveEngine(body) {
  return ENGINES.includes(body.engine) ? body.engine : "azure";
}

async function synthesizePhoneAnnouncement(opts, finalPath) {
  const { engine, text, voice, speed, volume, preset, bitDepth, model } = opts;
  const rawPath = finalPath + (engine === "elevenlabs" ? ".raw.mp3" : ".raw.wav");
  // finally: scheitert ffmpeg/ffprobe, blieb die Rohdatei vorher liegen — bei der Bibliothek
  // dauerhaft im Volume (LIBRARY_DIR wird von keinem Aufräumjob erfasst).
  try {
    if (engine === "azure") {
      fs.writeFileSync(rawPath, await synthesizeAzure(text, voice));
    } else if (engine === "elevenlabs") {
      fs.writeFileSync(rawPath, await synthesizeElevenLabs(text, voice, model));
    } else {
      await runPiper(text, voice, speed, rawPath);
    }
    await enforcePhoneFormat(rawPath, finalPath, preset, bitDepth, volume);
    return await verifyPhoneFormat(finalPath, preset, bitDepth);
  } finally {
    if (fs.existsSync(rawPath)) fs.unlinkSync(rawPath);
  }
}

module.exports = {
  PIPER_BIN,
  VOICES_DIR,
  escapeXml,
  runPiper,
  synthesizeAzure,
  synthesizeElevenLabs,
  buildAudioFilter,
  codecForPreset,
  enforcePhoneFormat,
  verifyPhoneFormat,
  ENGINES,
  resolveEngine,
  synthesizePhoneAnnouncement,
};
